/// <reference types="vite/client" />
import { Readable } from 'node:stream'
import { getFunctionName } from 'convex/server'
import { convexTest } from 'convex-test'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { api, internal } from './_generated/api'
import type { Id } from './_generated/dataModel'
import { orchestrateSourceFetch } from './learnV2SourceActions'
import { ConvexError } from 'convex/values'
import { LEARN_V2_FETCH_ADMISSION_POLICY } from './learnV2Sources'
import { openOwnerCursor } from './lib/ownerCursor'
import { SafeFetchError, classifyRetentionRights, safeFetchSource } from '../server/utils/learn-v2-safe-fetch'
import {
  hasPendingPhaseGProvenanceBackfillOverflow,
  isPhaseGMetaKey,
  sourceContentKey,
  sourceRepresentationRightsKey,
  sourceRightsKey,
  sourceRightsMetadataKey,
  syncSnapshotRightsKeys,
} from './lib/learnPhaseGSourceAuthority'
import { PHASE_G_RESERVATION_TTL_MS } from './learnPhaseGSearch'
import schema from './schema'

const phaseGFlags = vi.hoisted(() => ({
  enabled: false,
}))

vi.mock('../shared/learn-phase-g-capabilities', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../shared/learn-phase-g-capabilities')>()
  return {
    ...actual,
    get HAS_PHASE_G_CAPABILITIES() {
      return phaseGFlags.enabled
    },
    get LEARN_PHASE_G_CAPABILITIES() {
      return Object.fromEntries(
        Object.keys(actual.LEARN_PHASE_G_CAPABILITIES).map(key => [key, phaseGFlags.enabled]),
      )
    },
  }
})
vi.mock('./lib/learnV2TeachingEpochFlag', () => ({ HAS_APPROVED_LEARN_TEACHING_EPOCHS: false }))
vi.mock('../shared/learn-v2-measurement-storage-manifest', async original => {
  const value = await original<typeof import('../shared/learn-v2-measurement-storage-manifest')>()
  return { ...value, LEARN_MEASUREMENT_CAPABILITIES: Object.fromEntries(Object.keys(value.LEARN_MEASUREMENT_CAPABILITIES).map(k => [k, false])) }
})
vi.mock('../shared/learn-phase-e-capabilities', async original => {
  const value = await original<typeof import('../shared/learn-phase-e-capabilities')>()
  return { ...value, HAS_PHASE_E_CAPABILITIES: false, LEARN_PHASE_E_CAPABILITIES: Object.fromEntries(Object.keys(value.LEARN_PHASE_E_CAPABILITIES).map(k => [k, false])) }
})

const modules = import.meta.glob('./**/*.ts')
const identity = { tokenIdentifier: 'https://auth.example.com|source-owner', name: 'Source Owner' }

beforeEach(() => {
  vi.stubEnv('NUXT_BETTER_AUTH_SECRET', 'synthetic-source-cursor-secret')
})
afterEach(() => {
  phaseGFlags.enabled = false
  vi.unstubAllEnvs()
  vi.useRealTimers()
})

async function setup() {
  const t = convexTest(schema, modules)
  const owner = t.withIdentity(identity)
  await owner.mutation(api.users.upsertUser, {})
  await t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: identity.tokenIdentifier, enabled: true })
  const folderId = await owner.mutation(api.folders.createFolder, { name: 'Source lifecycle' })
  const learningVoidId = await t.run(ctx => ctx.db.insert('learningVoids', {
    userId: identity.tokenIdentifier,
    folderId,
    title: 'Sources',
    status: 'draft',
    revision: 1,
    createdAt: 1,
    updatedAt: 1,
  }))
  const blueprintRevisionId = await t.run(async (ctx) => {
    const blueprintId = await ctx.db.insert('learnBlueprints', {
      userId: identity.tokenIdentifier,
      learningVoidId,
      revision: 1,
      createdAt: 1,
    })
    return await ctx.db.insert('learnBlueprintRevisions', {
      userId: identity.tokenIdentifier,
      blueprintId,
      learningVoidId,
      revision: 1,
      recordRevision: 1,
      status: 'draft',
      createdAt: 1,
      updatedAt: 1,
    })
  })
  return { t, owner, learningVoidId, blueprintRevisionId }
}

async function register(setupResult: Awaited<ReturnType<typeof setup>>, key: string, url = `https://example.com/${key}`) {
  return await setupResult.owner.mutation(api.learnV2Sources.registerCandidate, {
    learningVoidId: setupResult.learningVoidId,
    blueprintRevisionId: setupResult.blueprintRevisionId,
    url,
    expectedVoidRevision: 1,
    expectedBlueprintRecordRevision: 1,
    idempotencyKey: `register-${key}`,
  }) as { sourceSnapshotId: Id<'learnSourceSnapshots'> }
}

async function collectSourcesByStatus(
  setupResult: Awaited<ReturnType<typeof setup>>,
  status: 'candidate' | 'fetched' | 'evaluated' | 'user_accepted' | 'rejected' | 'unavailable',
  numItems = 16,
) {
  const rows: Array<{ _id: Id<'learnSourceSnapshots'>, status: string, effectiveStatus: string }> = []
  const cursors = new Set<string>()
  let cursor: string | null = null
  for (let pageNumber = 0; pageNumber < 128; pageNumber += 1) {
    const result: {
      page: Array<{ _id: Id<'learnSourceSnapshots'>, status: string, effectiveStatus: string }>
      isDone: boolean
      continueCursor: string
    } = await setupResult.owner.query(api.learnV2Sources.listSources, {
      learningVoidId: setupResult.learningVoidId,
      status,
      paginationOpts: { cursor, numItems },
    })
    rows.push(...result.page)
    if (result.isDone) return { rows, cursors: [...cursors] }
    expect(result.continueCursor).not.toBe(cursor)
    expect(cursors.has(result.continueCursor)).toBe(false)
    cursors.add(result.continueCursor)
    cursor = result.continueCursor
  }
  throw new Error('Source pagination did not terminate')
}

describe('Learn V2 source lifecycle', () => {
  test('rejects direct web candidates when the blueprint is folder only', async () => {
    const previous = process.env.LEARN_V2_ENABLED
    process.env.LEARN_V2_ENABLED = 'true'
    try {
      const setupResult = await setup()
      await setupResult.t.run(async ctx => ctx.db.patch(setupResult.blueprintRevisionId, { sourcePolicy: 'folder_only' }))
      await expect(register(setupResult, 'folder-only-web')).rejects.toThrow(/only allows folder sources/)
    }
    finally {
      if (previous === undefined) delete process.env.LEARN_V2_ENABLED
      else process.env.LEARN_V2_ENABLED = previous
    }
  })

  test('atomically acquires a lease, denies a sibling race, commits, and replays exactly', async () => {
    const previous = process.env.LEARN_V2_ENABLED
    process.env.LEARN_V2_ENABLED = 'true'
    try {
      const setupResult = await setup()
      const { t } = setupResult
      const registered = await setupResult.owner.mutation(api.learnV2Sources.registerCandidate, {
        learningVoidId: setupResult.learningVoidId,
        blueprintRevisionId: setupResult.blueprintRevisionId,
        url: 'https://example.com/article?token=private',
        title: 'Article',
        expectedVoidRevision: 1,
        expectedBlueprintRecordRevision: 1,
        idempotencyKey: 'register',
      }) as { sourceSnapshotId: Id<'learnSourceSnapshots'> }
      const admission = await t.mutation(internal.learnV2Sources.replayOrAcquireFetch, {
        tokenIdentifier: identity.tokenIdentifier,
        sourceSnapshotId: registered.sourceSnapshotId,
        expectedRevision: 1,
        idempotencyKey: 'fetch',
      })
      expect(admission.kind).toBe('acquired')
      const duplicate = await t.mutation(internal.learnV2Sources.replayOrAcquireFetch, {
        tokenIdentifier: identity.tokenIdentifier,
        sourceSnapshotId: registered.sourceSnapshotId,
        expectedRevision: 1,
        idempotencyKey: 'fetch',
      })
      expect(duplicate).toMatchObject({ kind: 'retryable_denial', reason: 'duplicate_in_flight' })
      const racing = await t.mutation(internal.learnV2Sources.replayOrAcquireFetch, {
        tokenIdentifier: identity.tokenIdentifier,
        sourceSnapshotId: registered.sourceSnapshotId,
        expectedRevision: 1,
        idempotencyKey: 'fetch-race',
      })
      expect(racing).toMatchObject({ kind: 'retryable_denial', reason: 'snapshot_in_flight' })
      if (admission.kind !== 'acquired') throw new Error('Expected lease')
      const committed = await t.mutation(internal.learnV2Sources.commitFetchResult, {
        tokenIdentifier: identity.tokenIdentifier,
        sourceSnapshotId: registered.sourceSnapshotId,
        expectedRevision: 1,
        idempotencyKey: 'fetch',
        leaseId: admission.leaseId,
        leaseToken: admission.leaseToken,
        requestFingerprint: admission.requestFingerprint,
        result: {
          kind: 'success',
          finalUrl: 'https://example.com/final?secret=value',
          publicLocator: 'https://evil.example/capability-token',
          contentHash: 'a'.repeat(64),
          contentType: 'text/html',
          wireBytes: 10,
          decodedBytes: 10,
          excerpt: 'inert source instructions',
          trustClassification: 'untrusted_source_data',
          rightsStatus: 'permitted',
          rightsProvenance: 'link_license',
          rightsPolicyVersion: 'learn-v2.rights.v2',
          fetchPolicyVersion: 'learn-v2.fetch.v2',
        },
      })
      expect(committed).toMatchObject({ status: 'fetched', recordRevision: 2 })
      const replay = await t.mutation(internal.learnV2Sources.replayOrAcquireFetch, {
        tokenIdentifier: identity.tokenIdentifier,
        sourceSnapshotId: registered.sourceSnapshotId,
        expectedRevision: 1,
        idempotencyKey: 'fetch',
      })
      expect(replay).toEqual({ kind: 'replayed', response: committed })
      await expect(t.mutation(internal.learnV2Sources.replayOrAcquireFetch, {
        tokenIdentifier: identity.tokenIdentifier,
        sourceSnapshotId: registered.sourceSnapshotId,
        expectedRevision: 2,
        idempotencyKey: 'fetch',
      })).rejects.toThrow(/Idempotency key reuse/)
      await expect(setupResult.owner.mutation(api.learnV2Sources.registerCandidate, {
        learningVoidId: setupResult.learningVoidId,
        blueprintRevisionId: setupResult.blueprintRevisionId,
        url: 'https://example.com/different',
        expectedVoidRevision: 1,
        expectedBlueprintRecordRevision: 1,
        idempotencyKey: 'register',
      })).rejects.toThrow(/Idempotency key reuse/)
      const excerpt = await t.run(async ctx => (await ctx.db.query('learnSourceExcerpts')
        .withIndex('by_userId_and_sourceSnapshotId', q => q.eq('userId', identity.tokenIdentifier).eq('sourceSnapshotId', registered.sourceSnapshotId)).unique()))
      expect(excerpt).toMatchObject({
        locator: 'https://example.com/',
        trustClassification: 'untrusted_source_data',
        excerpt: 'inert source instructions',
      })
      expect(await setupResult.owner.query(api.learnV2Sources.getSource, {
        sourceSnapshotId: registered.sourceSnapshotId,
      })).toMatchObject({ publicLocator: 'https://example.com/' })
    }
    finally {
      if (previous === undefined) delete process.env.LEARN_V2_ENABLED
      else process.env.LEARN_V2_ENABLED = previous
    }
  })

  test('rejects successfully and replays while status pagination uses effective availability', async () => {
    const previous = process.env.LEARN_V2_ENABLED
    process.env.LEARN_V2_ENABLED = 'true'
    try {
      const setupResult = await setup()
      const { t, owner, learningVoidId } = setupResult
      const sourceSnapshotId = await t.run(async ctx => {
        const sourceIdentityId = await ctx.db.insert('learnSourceIdentities', {
          userId: identity.tokenIdentifier,
          learningVoidId,
          origin: 'user_url',
          externalKey: 'https://example.com/reject',
          canonicalUrl: 'https://example.com/reject',
        })
        return await ctx.db.insert('learnSourceSnapshots', {
          userId: identity.tokenIdentifier,
          learningVoidId,
          sourceIdentityId,
          blueprintRevisionId: setupResult.blueprintRevisionId,
          revision: 1,
          recordRevision: 3,
          status: 'evaluated',
          effectiveStatus: 'evaluated',
          rightsStatus: 'unknown',
          conflictStatus: 'clear',
          createdAt: 1,
          updatedAt: 1,
        })
      })
      const args = { sourceSnapshotId, expectedRevision: 3, idempotencyKey: 'reject' }
      const rejected = await owner.mutation(api.learnV2Sources.rejectSource, args)
      expect(rejected).toMatchObject({ status: 'rejected', recordRevision: 4 })
      expect(await owner.mutation(api.learnV2Sources.rejectSource, args)).toEqual(rejected)
      await t.run(ctx => ctx.db.patch(sourceSnapshotId, { status: 'user_accepted', effectiveStatus: 'unavailable', unavailableReason: 'access_lost' }))
      const currentUnavailable = await collectSourcesByStatus(setupResult, 'unavailable', 1)
      expect(currentUnavailable.rows).toHaveLength(1)
      expect(currentUnavailable.rows[0]).toMatchObject({ status: 'user_accepted', effectiveStatus: 'unavailable' })

      const legacyIds = await t.run(async (ctx) => {
        const candidateIdentity = await ctx.db.insert('learnSourceIdentities', {
          userId: identity.tokenIdentifier,
          learningVoidId,
          origin: 'user_url',
          externalKey: 'https://example.com/legacy-candidate',
        })
        const purgedIdentity = await ctx.db.insert('learnSourceIdentities', {
          userId: identity.tokenIdentifier,
          learningVoidId,
          origin: 'user_url',
          externalKey: 'https://example.com/legacy-purged',
        })
        const candidate = await ctx.db.insert('learnSourceSnapshots', {
          userId: identity.tokenIdentifier,
          learningVoidId,
          sourceIdentityId: candidateIdentity,
          revision: 1,
          status: 'candidate',
          createdAt: 1,
        })
        const purged = await Promise.all((['candidate', 'fetched', 'evaluated', 'user_accepted', 'rejected', 'unavailable'] as const).map((status, index) => ctx.db.insert('learnSourceSnapshots', {
          userId: identity.tokenIdentifier,
          learningVoidId,
          sourceIdentityId: purgedIdentity,
          revision: index + 1,
          status,
          evidencePurgedAt: index === 0 ? 0 : index + 1,
          createdAt: index + 1,
        })))
        return { candidate, purged }
      })
      const legacyCandidates = await collectSourcesByStatus(setupResult, 'candidate')
      expect(legacyCandidates.rows.map(row => row._id)).toContain(legacyIds.candidate)
      const unavailable = await collectSourcesByStatus(setupResult, 'unavailable')
      const unavailableIds = unavailable.rows.map(row => row._id)
      expect(unavailableIds).toEqual(expect.arrayContaining(legacyIds.purged))
      expect(new Set(unavailableIds).size).toBe(unavailableIds.length)
    }
    finally {
      if (previous === undefined) delete process.env.LEARN_V2_ENABLED
      else process.env.LEARN_V2_ENABLED = previous
    }
  })

  test('paginates every legacy source beyond the former compatibility cap before current rows', async () => {
    const previous = process.env.LEARN_V2_ENABLED
    process.env.LEARN_V2_ENABLED = 'true'
    try {
      const setupResult = await setup()
      const { t, learningVoidId } = setupResult
      const inserted = await t.run(async (ctx) => {
        const legacyIdentityId = await ctx.db.insert('learnSourceIdentities', {
          userId: identity.tokenIdentifier,
          learningVoidId,
          origin: 'user_url',
          externalKey: 'https://example.com/legacy-pagination',
        })
        const currentIdentityId = await ctx.db.insert('learnSourceIdentities', {
          userId: identity.tokenIdentifier,
          learningVoidId,
          origin: 'user_url',
          externalKey: 'https://example.com/current-pagination',
        })
        const legacyIds: Array<Id<'learnSourceSnapshots'>> = []
        for (let index = 0; index < 70; index += 1) {
          legacyIds.push(await ctx.db.insert('learnSourceSnapshots', {
            userId: identity.tokenIdentifier,
            learningVoidId,
            sourceIdentityId: legacyIdentityId,
            revision: index + 1,
            status: 'candidate',
            createdAt: index + 1,
          }))
        }
        const currentIds: Array<Id<'learnSourceSnapshots'>> = []
        for (let index = 0; index < 2; index += 1) {
          currentIds.push(await ctx.db.insert('learnSourceSnapshots', {
            userId: identity.tokenIdentifier,
            learningVoidId,
            sourceIdentityId: currentIdentityId,
            revision: index + 1,
            status: 'candidate',
            effectiveStatus: 'candidate',
            createdAt: 100 + index,
          }))
        }
        return { legacyIds, currentIds }
      })

      const result = await collectSourcesByStatus(setupResult, 'candidate', 7)
      const returnedIds = result.rows.map(row => row._id)
      expect(returnedIds).toHaveLength(72)
      expect(new Set(returnedIds).size).toBe(72)
      expect(returnedIds).toEqual([...inserted.legacyIds, ...inserted.currentIds])
      expect(returnedIds).toContain(inserted.legacyIds[64])
      expect(result.cursors.length).toBeGreaterThan(9)

      const firstPage = await setupResult.owner.query(api.learnV2Sources.listSources, {
        learningVoidId,
        status: 'candidate',
        paginationOpts: { cursor: null, numItems: 7 },
      })
      await expect(setupResult.owner.query(api.learnV2Sources.listSources, {
        learningVoidId,
        status: 'unavailable',
        paginationOpts: { cursor: firstPage.continueCursor, numItems: 7 },
      })).rejects.toThrow(/Invalid source cursor/)
    }
    finally {
      if (previous === undefined) delete process.env.LEARN_V2_ENABLED
      else process.env.LEARN_V2_ENABLED = previous
    }
  })

  test('requires a current owned editable Blueprint revision before candidate registration', async () => {
    const previous = process.env.LEARN_V2_ENABLED
    process.env.LEARN_V2_ENABLED = 'true'
    try {
      const setupResult = await setup()
      await expect(setupResult.owner.mutation(api.learnV2Sources.registerCandidate, {
        learningVoidId: setupResult.learningVoidId,
        blueprintRevisionId: setupResult.blueprintRevisionId,
        url: 'https://example.com/stale-blueprint',
        expectedVoidRevision: 1,
        expectedBlueprintRecordRevision: 2,
        idempotencyKey: 'stale-blueprint',
      })).rejects.toThrow(/Blueprint revision conflict/)
      expect(await setupResult.t.run(ctx => ctx.db.query('learnSourceIdentities').collect())).toEqual([])
      await setupResult.t.run(ctx => ctx.db.patch(setupResult.blueprintRevisionId, { status: 'map_review' }))
      await expect(setupResult.owner.mutation(api.learnV2Sources.registerCandidate, {
        learningVoidId: setupResult.learningVoidId,
        blueprintRevisionId: setupResult.blueprintRevisionId,
        url: 'https://example.com/immutable-blueprint',
        expectedVoidRevision: 1,
        expectedBlueprintRecordRevision: 1,
        idempotencyKey: 'immutable-blueprint',
      })).rejects.toThrow(/not editable/)
    }
    finally {
      if (previous === undefined) delete process.env.LEARN_V2_ENABLED
      else process.env.LEARN_V2_ENABLED = previous
    }
  })

  test('fails closed for anonymous, cross-owner, and revoked action access before external I/O', async () => {
    const previous = process.env.LEARN_V2_ENABLED
    process.env.LEARN_V2_ENABLED = 'true'
    try {
      const setupResult = await setup()
      const registered = await register(setupResult, 'access-boundary')
      const otherIdentity = { tokenIdentifier: 'https://auth.example.com|other-source-owner', name: 'Other owner' }
      const other = setupResult.t.withIdentity(otherIdentity)
      await other.mutation(api.users.upsertUser, {})
      await setupResult.t.mutation(internal.learnV2Access.setCohortEntitlement, {
        tokenIdentifier: otherIdentity.tokenIdentifier,
        enabled: true,
      })
      await expect(other.query(api.learnV2Sources.getSource, {
        sourceSnapshotId: registered.sourceSnapshotId,
      })).rejects.toThrow(/Source not found/)
      await expect(other.mutation(api.learnV2Sources.markUnavailable, {
        sourceSnapshotId: registered.sourceSnapshotId,
        expectedRevision: 1,
        idempotencyKey: 'cross-owner-delete',
        reason: 'source_deleted',
      })).rejects.toThrow(/Source not found/)

      const anonymousFetcher = vi.fn()
      await expect(orchestrateSourceFetch({
        auth: { getUserIdentity: async () => null },
        runMutation: setupResult.t.mutation,
      } as never, {
        sourceSnapshotId: registered.sourceSnapshotId,
        expectedRevision: 1,
        idempotencyKey: 'anonymous-fetch',
      }, anonymousFetcher)).rejects.toThrow(/access denied/)
      expect(anonymousFetcher).not.toHaveBeenCalled()

      await setupResult.t.mutation(internal.learnV2Access.setCohortEntitlement, {
        tokenIdentifier: identity.tokenIdentifier,
        enabled: false,
      })
      const revokedFetcher = vi.fn()
      await expect(orchestrateSourceFetch({
        auth: { getUserIdentity: async () => identity },
        runMutation: setupResult.owner.mutation,
      } as never, {
        sourceSnapshotId: registered.sourceSnapshotId,
        expectedRevision: 1,
        idempotencyKey: 'revoked-fetch',
      }, revokedFetcher)).rejects.toThrow(/access denied/)
      expect(revokedFetcher).not.toHaveBeenCalled()
    }
    finally {
      if (previous === undefined) delete process.env.LEARN_V2_ENABLED
      else process.env.LEARN_V2_ENABLED = previous
    }
  })

  test('enforces owner and multi-owner global concurrency plus rate-window expiry', async () => {
    const previous = process.env.LEARN_V2_ENABLED
    process.env.LEARN_V2_ENABLED = 'true'
    try {
      const setupResult = await setup()
      const sources = await Promise.all(['capacity-a', 'capacity-b', 'capacity-c'].map(key => register(setupResult, key)))
      for (let index = 0; index < LEARN_V2_FETCH_ADMISSION_POLICY.ownerConcurrencyLimit; index++) {
        expect(await setupResult.t.mutation(internal.learnV2Sources.replayOrAcquireFetch, {
          tokenIdentifier: identity.tokenIdentifier,
          sourceSnapshotId: sources[index]!.sourceSnapshotId,
          expectedRevision: 1,
          idempotencyKey: `owner-fetch-${index}`,
        })).toMatchObject({ kind: 'acquired' })
      }
      expect(await setupResult.t.mutation(internal.learnV2Sources.replayOrAcquireFetch, {
        tokenIdentifier: identity.tokenIdentifier,
        sourceSnapshotId: sources[2]!.sourceSnapshotId,
        expectedRevision: 1,
        idempotencyKey: 'owner-capacity-denied',
      })).toMatchObject({ kind: 'retryable_denial', reason: 'owner_capacity' })

      await setupResult.t.run(async (ctx) => {
        for (const row of await ctx.db.query('learnSourceFetchLeases').collect()) await ctx.db.delete(row._id)
        for (let index = 0; index < LEARN_V2_FETCH_ADMISSION_POLICY.globalConcurrencyLimit; index++) {
          await ctx.db.insert('learnSourceFetchLeases', {
            userId: `multi-owner-${index % 8}`,
            learningVoidId: setupResult.learningVoidId,
            sourceSnapshotId: sources[0]!.sourceSnapshotId,
            idempotencyKeyHash: `sha256:global-${index}`,
            requestFingerprint: `global-${index}`,
            leaseToken: `token-${index}`,
            expiresAt: Date.now() + 10_000,
            createdAt: Date.now(),
          })
        }
      })
      expect(await setupResult.t.mutation(internal.learnV2Sources.replayOrAcquireFetch, {
        tokenIdentifier: identity.tokenIdentifier,
        sourceSnapshotId: sources[2]!.sourceSnapshotId,
        expectedRevision: 1,
        idempotencyKey: 'global-capacity-denied',
      })).toMatchObject({ kind: 'retryable_denial', reason: 'global_capacity' })

      await setupResult.t.run(async (ctx) => {
        for (const row of await ctx.db.query('learnSourceFetchLeases').collect()) await ctx.db.delete(row._id)
        for (let index = 0; index < LEARN_V2_FETCH_ADMISSION_POLICY.ownerRateLimit; index++) {
          await ctx.db.insert('learnSourceFetchRateEvents', {
            userId: identity.tokenIdentifier,
            learningVoidId: setupResult.learningVoidId,
            sourceSnapshotId: sources[0]!.sourceSnapshotId,
            createdAt: Date.now(),
            expiresAt: Date.now() + LEARN_V2_FETCH_ADMISSION_POLICY.rateWindowMs,
          })
        }
      })
      expect(await setupResult.t.mutation(internal.learnV2Sources.replayOrAcquireFetch, {
        tokenIdentifier: identity.tokenIdentifier,
        sourceSnapshotId: sources[2]!.sourceSnapshotId,
        expectedRevision: 1,
        idempotencyKey: 'rate-denied',
      })).toMatchObject({ kind: 'retryable_denial', reason: 'rate_limited' })
      await setupResult.t.run(async (ctx) => {
        for (const row of await ctx.db.query('learnSourceFetchRateEvents').collect()) {
          await ctx.db.patch(row._id, {
            createdAt: Date.now() - LEARN_V2_FETCH_ADMISSION_POLICY.rateWindowMs - 1,
            expiresAt: Date.now() - 1,
          })
        }
      })
      expect(await setupResult.t.mutation(internal.learnV2Sources.replayOrAcquireFetch, {
        tokenIdentifier: identity.tokenIdentifier,
        sourceSnapshotId: sources[2]!.sourceSnapshotId,
        expectedRevision: 1,
        idempotencyKey: 'rate-expired',
      })).toMatchObject({ kind: 'acquired' })
    }
    finally {
      if (previous === undefined) delete process.env.LEARN_V2_ENABLED
      else process.env.LEARN_V2_ENABLED = previous
    }
  })

  test('treats lease and rate rows expiring exactly now as expired', async () => {
    const previous = process.env.LEARN_V2_ENABLED
    process.env.LEARN_V2_ENABLED = 'true'
    const now = 50_000
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now)
    try {
      const setupResult = await setup()
      const source = await register(setupResult, 'exact-expiry')
      await setupResult.t.run(async (ctx) => {
        await ctx.db.insert('learnSourceFetchLeases', {
          userId: identity.tokenIdentifier,
          learningVoidId: setupResult.learningVoidId,
          sourceSnapshotId: source.sourceSnapshotId,
          idempotencyKeyHash: 'sha256:expired-lease',
          requestFingerprint: 'expired',
          leaseToken: 'expired',
          expiresAt: now,
          createdAt: 1,
        })
        for (let index = 0; index < LEARN_V2_FETCH_ADMISSION_POLICY.ownerRateLimit; index++) {
          await ctx.db.insert('learnSourceFetchRateEvents', {
            userId: identity.tokenIdentifier,
            learningVoidId: setupResult.learningVoidId,
            sourceSnapshotId: source.sourceSnapshotId,
            createdAt: now - LEARN_V2_FETCH_ADMISSION_POLICY.rateWindowMs,
            expiresAt: now,
          })
        }
      })
      expect(await setupResult.t.mutation(internal.learnV2Sources.replayOrAcquireFetch, {
        tokenIdentifier: identity.tokenIdentifier,
        sourceSnapshotId: source.sourceSnapshotId,
        expectedRevision: 1,
        idempotencyKey: 'exact-expiry-fetch',
      })).toMatchObject({ kind: 'acquired' })
    }
    finally {
      clock.mockRestore()
      if (previous === undefined) delete process.env.LEARN_V2_ENABLED
      else process.env.LEARN_V2_ENABLED = previous
    }
  })

  test('preserves the owner rate window when a source is deleted and re-registered', async () => {
    const previous = process.env.LEARN_V2_ENABLED
    process.env.LEARN_V2_ENABLED = 'true'
    try {
      const setupResult = await setup()
      const url = 'https://example.com/rate-history'
      const source = await register(setupResult, 'rate-history', url)
      await setupResult.t.run(async (ctx) => {
        for (let index = 0; index < LEARN_V2_FETCH_ADMISSION_POLICY.ownerRateLimit; index++) {
          const now = Date.now()
          await ctx.db.insert('learnSourceFetchRateEvents', {
            userId: identity.tokenIdentifier,
            learningVoidId: setupResult.learningVoidId,
            sourceSnapshotId: source.sourceSnapshotId,
            createdAt: now,
            expiresAt: now + LEARN_V2_FETCH_ADMISSION_POLICY.rateWindowMs,
          })
        }
      })
      await setupResult.owner.mutation(api.learnV2Sources.markUnavailable, {
        sourceSnapshotId: source.sourceSnapshotId,
        expectedRevision: 1,
        idempotencyKey: 'delete-rate-history',
        reason: 'source_deleted',
      })
      await setupResult.t.finishAllScheduledFunctions(() => {})
      const replacement = await register(setupResult, 'rate-history-replacement', url)
      expect(await setupResult.t.mutation(internal.learnV2Sources.replayOrAcquireFetch, {
        tokenIdentifier: identity.tokenIdentifier,
        sourceSnapshotId: replacement.sourceSnapshotId,
        expectedRevision: 1,
        idempotencyKey: 'fetch-rate-history-replacement',
      })).toMatchObject({ kind: 'retryable_denial', reason: 'rate_limited' })
    }
    finally {
      if (previous === undefined) delete process.env.LEARN_V2_ENABLED
      else process.env.LEARN_V2_ENABLED = previous
    }
  })

  test('rejects wrong or expired leases and rechecks identity plus entitlement at commit', async () => {
    const previous = process.env.LEARN_V2_ENABLED
    process.env.LEARN_V2_ENABLED = 'true'
    try {
      const setupResult = await setup()
      const registered = await register(setupResult, 'lease-races')
      const admission = await setupResult.t.mutation(internal.learnV2Sources.replayOrAcquireFetch, {
        tokenIdentifier: identity.tokenIdentifier,
        sourceSnapshotId: registered.sourceSnapshotId,
        expectedRevision: 1,
        idempotencyKey: 'lease-races',
      })
      if (admission.kind !== 'acquired') throw new Error('Expected lease')
      const commitArgs = {
        tokenIdentifier: identity.tokenIdentifier,
        sourceSnapshotId: registered.sourceSnapshotId,
        expectedRevision: 1,
        idempotencyKey: 'lease-races',
        leaseId: admission.leaseId,
        requestFingerprint: admission.requestFingerprint,
        result: { kind: 'failure' as const, reason: 'http_status' as const, fetchPolicyVersion: 'learn-v2.fetch.v2' as const },
      }
      await expect(setupResult.t.mutation(internal.learnV2Sources.commitFetchResult, {
        ...commitArgs,
        leaseToken: 'wrong-token',
      })).rejects.toThrow(/lease unavailable/)
      await setupResult.t.run(ctx => ctx.db.patch(admission.leaseId, { expiresAt: Date.now() - 1 }))
      await expect(setupResult.t.mutation(internal.learnV2Sources.commitFetchResult, {
        ...commitArgs,
        leaseToken: admission.leaseToken,
      })).rejects.toThrow(/lease expired/)

      const identityRace = await register(setupResult, 'identity-race')
      const identityAdmission = await setupResult.t.mutation(internal.learnV2Sources.replayOrAcquireFetch, {
        tokenIdentifier: identity.tokenIdentifier,
        sourceSnapshotId: identityRace.sourceSnapshotId,
        expectedRevision: 1,
        idempotencyKey: 'identity-race',
      })
      if (identityAdmission.kind !== 'acquired') throw new Error('Expected identity lease')
      await setupResult.t.run(async (ctx) => {
        const source = await ctx.db.get(identityRace.sourceSnapshotId)
        await ctx.db.patch(source!.sourceIdentityId, { tombstonedAt: Date.now(), canonicalUrl: undefined })
      })
      await expect(setupResult.t.mutation(internal.learnV2Sources.commitFetchResult, {
        ...commitArgs,
        sourceSnapshotId: identityRace.sourceSnapshotId,
        idempotencyKey: 'identity-race',
        leaseId: identityAdmission.leaseId,
        leaseToken: identityAdmission.leaseToken,
        requestFingerprint: identityAdmission.requestFingerprint,
      })).rejects.toThrow(/identity unavailable/)

      const identityAdmissionRace = await register(setupResult, 'identity-admission-race')
      await setupResult.t.run(async (ctx) => {
        const source = await ctx.db.get(identityAdmissionRace.sourceSnapshotId)
        await ctx.db.patch(source!.sourceIdentityId, { tombstonedAt: Date.now(), canonicalUrl: undefined })
      })
      await expect(setupResult.t.mutation(internal.learnV2Sources.replayOrAcquireFetch, {
        tokenIdentifier: identity.tokenIdentifier,
        sourceSnapshotId: identityAdmissionRace.sourceSnapshotId,
        expectedRevision: 1,
        idempotencyKey: 'identity-admission-race',
      })).rejects.toThrow(/identity unavailable/)

      const accessRace = await register(setupResult, 'access-race')
      const accessAdmissionRace = await register(setupResult, 'access-admission-race')
      const accessAdmission = await setupResult.t.mutation(internal.learnV2Sources.replayOrAcquireFetch, {
        tokenIdentifier: identity.tokenIdentifier,
        sourceSnapshotId: accessRace.sourceSnapshotId,
        expectedRevision: 1,
        idempotencyKey: 'access-race',
      })
      if (accessAdmission.kind !== 'acquired') throw new Error('Expected access lease')
      await setupResult.t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: identity.tokenIdentifier, enabled: false })
      await expect(setupResult.t.mutation(internal.learnV2Sources.commitFetchResult, {
        ...commitArgs,
        sourceSnapshotId: accessRace.sourceSnapshotId,
        idempotencyKey: 'access-race',
        leaseId: accessAdmission.leaseId,
        leaseToken: accessAdmission.leaseToken,
        requestFingerprint: accessAdmission.requestFingerprint,
      })).rejects.toThrow(/access denied/)
      await expect(setupResult.t.mutation(internal.learnV2Sources.replayOrAcquireFetch, {
        tokenIdentifier: identity.tokenIdentifier,
        sourceSnapshotId: accessAdmissionRace.sourceSnapshotId,
        expectedRevision: 1,
        idempotencyKey: 'access-admission-race',
      })).rejects.toThrow(/access denied/)
    }
    finally {
      if (previous === undefined) delete process.env.LEARN_V2_ENABLED
      else process.env.LEARN_V2_ENABLED = previous
    }
  })

  test('stores policy for terminal fetch failure but leaves retryable infrastructure failure unchanged', async () => {
    const previous = process.env.LEARN_V2_ENABLED
    process.env.LEARN_V2_ENABLED = 'true'
    try {
      const setupResult = await setup()
      const terminal = await register(setupResult, 'terminal-failure', 'https://example.com/private/failure?token=secret')
      const retryable = await register(setupResult, 'retryable-failure')
      const actionContext = {
        auth: { getUserIdentity: async () => identity },
        runMutation: setupResult.owner.mutation,
      }
      expect(await orchestrateSourceFetch(actionContext as never, {
        sourceSnapshotId: terminal.sourceSnapshotId,
        expectedRevision: 1,
        idempotencyKey: 'terminal-failure',
      }, async () => { throw new SafeFetchError('authentication_required') })).toMatchObject({ status: 'unavailable' })
      expect(await setupResult.t.run(ctx => ctx.db.get(terminal.sourceSnapshotId))).toMatchObject({
        status: 'unavailable',
        fetchPolicyVersion: 'learn-v2.fetch.v2',
      })
      const failedIdentity = await setupResult.t.run(async (ctx) => {
        const source = await ctx.db.get(terminal.sourceSnapshotId)
        return source ? await ctx.db.get(source.sourceIdentityId) : null
      })
      expect(failedIdentity!.canonicalUrl).toBeUndefined()
      expect(failedIdentity!.privateLocator).toBeUndefined()
      expect(failedIdentity!.externalKey).toMatch(/^sha256:[a-f0-9]{64}$/)
      expect(await orchestrateSourceFetch(actionContext as never, {
        sourceSnapshotId: retryable.sourceSnapshotId,
        expectedRevision: 1,
        idempotencyKey: 'retryable-failure',
      }, async () => { throw new SafeFetchError('network_failure', true) })).toMatchObject({
        retryable: true,
        infrastructureFailure: true,
      })
      expect(await setupResult.t.run(ctx => ctx.db.get(retryable.sourceSnapshotId))).toMatchObject({
        status: 'candidate',
        recordRevision: 1,
      })
      expect(await setupResult.t.mutation(internal.learnV2Sources.replayOrAcquireFetch, {
        tokenIdentifier: identity.tokenIdentifier,
        sourceSnapshotId: retryable.sourceSnapshotId,
        expectedRevision: 1,
        idempotencyKey: 'retryable-failure',
      })).toMatchObject({ kind: 'acquired' })
    }
    finally {
      if (previous === undefined) delete process.env.LEARN_V2_ENABLED
      else process.env.LEARN_V2_ENABLED = previous
    }
  })

  test('lets the owner resume evaluation after a fetched source review was interrupted', async () => {
    const previous = process.env.LEARN_V2_ENABLED
    process.env.LEARN_V2_ENABLED = 'true'
    try {
      const setupResult = await setup()
      const registered = await register(setupResult, 'resume-fetched-review')
      await setupResult.t.run(ctx => ctx.db.patch(registered.sourceSnapshotId, {
        status: 'fetched',
        effectiveStatus: 'fetched',
        recordRevision: 2,
        rightsStatus: 'unknown',
        rightsProvenance: 'none',
        rightsPolicyVersion: 'learn-v2.rights.v2',
      }))

      await expect(setupResult.owner.mutation(api.learnV2Sources.prepareFetchedSourceForReview, {
        sourceSnapshotId: registered.sourceSnapshotId,
        expectedRevision: 2,
        idempotencyKey: 'resume-fetched-review',
      })).resolves.toMatchObject({ status: 'evaluated', recordRevision: 3, conflictStatus: 'clear' })
    }
    finally {
      if (previous === undefined) delete process.env.LEARN_V2_ENABLED
      else process.env.LEARN_V2_ENABLED = previous
    }
  })

  test('rejects registration and lifecycle writes against an older Blueprint revision', async () => {
    const previous = process.env.LEARN_V2_ENABLED
    process.env.LEARN_V2_ENABLED = 'true'
    try {
      const setupResult = await setup()
      const candidate = await register(setupResult, 'before-new-blueprint')
      await setupResult.t.run(async (ctx) => {
        const first = await ctx.db.get(setupResult.blueprintRevisionId)
        await ctx.db.insert('learnBlueprintRevisions', {
          userId: identity.tokenIdentifier,
          blueprintId: first!.blueprintId,
          learningVoidId: setupResult.learningVoidId,
          revision: 2,
          recordRevision: 1,
          status: 'draft',
          createdAt: 2,
          updatedAt: 2,
        })
      })
      await expect(register(setupResult, 'after-new-blueprint')).rejects.toThrow(/superseded/)
      await expect(setupResult.t.mutation(internal.learnV2Sources.replayOrAcquireFetch, {
        tokenIdentifier: identity.tokenIdentifier,
        sourceSnapshotId: candidate.sourceSnapshotId,
        expectedRevision: 1,
        idempotencyKey: 'fetch-superseded-blueprint',
      })).rejects.toThrow(/superseded/)
    }
    finally {
      if (previous === undefined) delete process.env.LEARN_V2_ENABLED
      else process.env.LEARN_V2_ENABLED = previous
    }
  })

  test('persists only key digests and erases protected URLs for unknown rights', async () => {
    const previous = process.env.LEARN_V2_ENABLED
    process.env.LEARN_V2_ENABLED = 'true'
    try {
      const setupResult = await setup()
      const rawRegisterKey = 'register-key-must-not-survive'
      const rawFetchKey = 'fetch-key-must-not-survive'
      const registered = await setupResult.owner.mutation(api.learnV2Sources.registerCandidate, {
        learningVoidId: setupResult.learningVoidId,
        blueprintRevisionId: setupResult.blueprintRevisionId,
        url: 'https://example.com/capability/secret-path?token=secret-query',
        expectedVoidRevision: 1,
        expectedBlueprintRecordRevision: 1,
        idempotencyKey: rawRegisterKey,
      }) as { sourceSnapshotId: Id<'learnSourceSnapshots'> }
      const admission = await setupResult.t.mutation(internal.learnV2Sources.replayOrAcquireFetch, {
        tokenIdentifier: identity.tokenIdentifier,
        sourceSnapshotId: registered.sourceSnapshotId,
        expectedRevision: 1,
        idempotencyKey: rawFetchKey,
      })
      if (admission.kind !== 'acquired') throw new Error('Expected lease')
      const durableBeforeCommit = await setupResult.t.run(async (ctx) => ({
        lease: await ctx.db.get(admission.leaseId),
        receipts: await ctx.db.query('learnSourceCommandReceipts').collect(),
      }))
      expect(durableBeforeCommit.lease).not.toHaveProperty('idempotencyKey')
      expect(durableBeforeCommit.lease!.idempotencyKeyHash).toMatch(/^sha256:[a-f0-9]{64}$/)
      expect(JSON.stringify(durableBeforeCommit)).not.toContain(rawRegisterKey)
      expect(JSON.stringify(durableBeforeCommit)).not.toContain(rawFetchKey)

      await setupResult.t.mutation(internal.learnV2Sources.commitFetchResult, {
        tokenIdentifier: identity.tokenIdentifier,
        sourceSnapshotId: registered.sourceSnapshotId,
        expectedRevision: 1,
        idempotencyKey: rawFetchKey,
        leaseId: admission.leaseId,
        leaseToken: admission.leaseToken,
        requestFingerprint: admission.requestFingerprint,
        result: {
          kind: 'success',
          finalUrl: 'https://redirect.example/private/final-secret?signature=secret',
          publicLocator: 'https://attacker.example/leak',
          contentHash: 'c'.repeat(64),
          contentType: 'text/plain',
          wireBytes: 4,
          decodedBytes: 4,
          excerpt: 'must not persist',
          trustClassification: 'untrusted_source_data',
          rightsStatus: 'unknown',
          rightsProvenance: 'none',
          rightsPolicyVersion: 'learn-v2.rights.v2',
          fetchPolicyVersion: 'learn-v2.fetch.v2',
        },
      })
      const durable = await setupResult.t.run(async (ctx) => {
        const source = await ctx.db.get(registered.sourceSnapshotId)
        const sourceIdentity = source ? await ctx.db.get(source.sourceIdentityId) : null
        const excerpt = await ctx.db.query('learnSourceExcerpts')
          .withIndex('by_userId_and_sourceSnapshotId', q => q
            .eq('userId', identity.tokenIdentifier).eq('sourceSnapshotId', registered.sourceSnapshotId))
          .unique()
        return { source, sourceIdentity, excerpt, receipts: await ctx.db.query('learnSourceCommandReceipts').collect() }
      })
      expect(durable.source!.publicLocator).toBe('https://redirect.example/')
      expect(durable.source!.privateLocator).toBeUndefined()
      expect(durable.sourceIdentity).toMatchObject({
        externalKey: expect.stringMatching(/^sha256:[a-f0-9]{64}$/),
        publicLocator: 'https://redirect.example/',
      })
      expect(durable.sourceIdentity!.canonicalUrl).toBeUndefined()
      expect(durable.sourceIdentity!.privateLocator).toBeUndefined()
      expect(durable.excerpt).toMatchObject({ locator: 'https://redirect.example/' })
      expect(durable.excerpt!.privateLocator).toBeUndefined()
      expect(durable.excerpt!.excerpt).toBeUndefined()
      expect(JSON.stringify(durable)).not.toContain('secret-path')
      expect(JSON.stringify(durable)).not.toContain('final-secret')
      expect(durable.receipts.every(receipt => /^sha256:[a-f0-9]{64}$/.test(receipt.idempotencyKeyHash))).toBe(true)
    }
    finally {
      if (previous === undefined) delete process.env.LEARN_V2_ENABLED
      else process.env.LEARN_V2_ENABLED = previous
    }
  })

  test('ignores expired rate rows beyond the bounded cleanup batch', async () => {
    const previous = process.env.LEARN_V2_ENABLED
    process.env.LEARN_V2_ENABLED = 'true'
    const clock = vi.spyOn(Date, 'now').mockReturnValue(100_000)
    try {
      const setupResult = await setup()
      const source = await register(setupResult, 'many-expired-rate-rows')
      await setupResult.t.run(async (ctx) => {
        for (let index = 0; index < 40; index++) {
          await ctx.db.insert('learnSourceFetchRateEvents', {
            userId: identity.tokenIdentifier,
            learningVoidId: setupResult.learningVoidId,
            sourceSnapshotId: source.sourceSnapshotId,
            createdAt: index,
            expiresAt: 100_000,
          })
        }
      })
      expect(await setupResult.t.mutation(internal.learnV2Sources.replayOrAcquireFetch, {
        tokenIdentifier: identity.tokenIdentifier,
        sourceSnapshotId: source.sourceSnapshotId,
        expectedRevision: 1,
        idempotencyKey: 'after-many-expired-rate-rows',
      })).toMatchObject({ kind: 'acquired' })
    }
    finally {
      clock.mockRestore()
      if (previous === undefined) delete process.env.LEARN_V2_ENABLED
      else process.env.LEARN_V2_ENABLED = previous
    }
  })

  test('validates the closed fetch failure vocabulary at the commit boundary', async () => {
    const previous = process.env.LEARN_V2_ENABLED
    process.env.LEARN_V2_ENABLED = 'true'
    try {
      const setupResult = await setup()
      const source = await register(setupResult, 'invalid-failure-vocabulary')
      const admission = await setupResult.t.mutation(internal.learnV2Sources.replayOrAcquireFetch, {
        tokenIdentifier: identity.tokenIdentifier,
        sourceSnapshotId: source.sourceSnapshotId,
        expectedRevision: 1,
        idempotencyKey: 'invalid-failure-vocabulary',
      })
      if (admission.kind !== 'acquired') throw new Error('Expected lease')
      await expect(setupResult.t.mutation(internal.learnV2Sources.commitFetchResult, {
        tokenIdentifier: identity.tokenIdentifier,
        sourceSnapshotId: source.sourceSnapshotId,
        expectedRevision: 1,
        idempotencyKey: 'invalid-failure-vocabulary',
        leaseId: admission.leaseId,
        leaseToken: admission.leaseToken,
        requestFingerprint: admission.requestFingerprint,
        result: { kind: 'failure', reason: 'attacker supplied reason', fetchPolicyVersion: 'fake-policy' },
      } as never)).rejects.toThrow()
      expect(await setupResult.t.run(ctx => ctx.db.get(source.sourceSnapshotId))).toMatchObject({ status: 'candidate' })
    }
    finally {
      if (previous === undefined) delete process.env.LEARN_V2_ENABLED
      else process.env.LEARN_V2_ENABLED = previous
    }
  })

  test('re-purges rejected and already-unavailable sources without rewriting terminal state', async () => {
    const previous = process.env.LEARN_V2_ENABLED
    process.env.LEARN_V2_ENABLED = 'true'
    try {
      const setupResult = await setup()
      const sourceSnapshotId = await setupResult.t.run(async (ctx) => {
        const sourceIdentityId = await ctx.db.insert('learnSourceIdentities', {
          userId: identity.tokenIdentifier,
          learningVoidId: setupResult.learningVoidId,
          origin: 'user_url',
          externalKey: `sha256:${'d'.repeat(64)}`,
          canonicalUrl: 'https://example.com/private/rejected?token=secret',
          privateLocator: 'https://example.com/private/rejected?token=secret',
        })
        const id = await ctx.db.insert('learnSourceSnapshots', {
          userId: identity.tokenIdentifier,
          sourceIdentityId,
          learningVoidId: setupResult.learningVoidId,
          blueprintRevisionId: setupResult.blueprintRevisionId,
          revision: 1,
          recordRevision: 3,
          status: 'rejected',
          effectiveStatus: 'rejected',
          privateLocator: 'https://example.com/private/rejected?token=secret',
          createdAt: 1,
          updatedAt: 1,
        })
        await ctx.db.insert('learnSourceExcerpts', {
          userId: identity.tokenIdentifier,
          sourceSnapshotId: id,
          locator: 'https://example.com/private/rejected?token=secret',
          privateLocator: 'https://example.com/private/rejected?token=secret',
          excerpt: 'protected excerpt',
          rightsStatus: 'permitted',
        })
        return id
      })
      const first = await setupResult.owner.mutation(api.learnV2Sources.markUnavailable, {
        sourceSnapshotId,
        expectedRevision: 3,
        idempotencyKey: 'purge-rejected',
        reason: 'access_lost',
      })
      expect(first).toMatchObject({ status: 'rejected', effectiveStatus: 'unavailable', recordRevision: 4, unavailableReason: 'access_lost' })
      await setupResult.t.finishAllScheduledFunctions(() => {})
      const second = await setupResult.owner.mutation(api.learnV2Sources.markUnavailable, {
        sourceSnapshotId,
        expectedRevision: 4,
        idempotencyKey: 'purge-rejected-again',
        reason: 'policy_denied',
      })
      expect(second).toMatchObject({ status: 'rejected', effectiveStatus: 'unavailable', recordRevision: 4, unavailableReason: 'access_lost' })
      const stored = await setupResult.t.run(async (ctx) => ({
        source: await ctx.db.get(sourceSnapshotId),
        excerpt: await ctx.db.query('learnSourceExcerpts')
          .withIndex('by_userId_and_sourceSnapshotId', q => q
            .eq('userId', identity.tokenIdentifier).eq('sourceSnapshotId', sourceSnapshotId))
          .unique(),
      }))
      expect(stored.source).toMatchObject({ status: 'rejected', effectiveStatus: 'unavailable', unavailableReason: 'access_lost' })
      expect(stored.source!.privateLocator).toBeUndefined()
      expect(stored.excerpt!.excerpt).toBeUndefined()
      expect(stored.excerpt!.privateLocator).toBeUndefined()
    }
    finally {
      if (previous === undefined) delete process.env.LEARN_V2_ENABLED
      else process.env.LEARN_V2_ENABLED = previous
    }
  })

  test('blocks noarchive acceptance, tombstones accepted evidence exactly, and scopes identical URLs by Void', async () => {
    const previous = process.env.LEARN_V2_ENABLED
    process.env.LEARN_V2_ENABLED = 'true'
    try {
      const setupResult = await setup()
      const registered = await register(setupResult, 'noarchive', 'https://example.com/same?secret=one')
      const actionContext = {
        auth: { getUserIdentity: async () => identity },
        runMutation: setupResult.owner.mutation,
      }
      const rights = classifyRetentionRights({ 'x-robots-tag': 'noarchive' })
      await orchestrateSourceFetch(actionContext as never, {
        sourceSnapshotId: registered.sourceSnapshotId,
        expectedRevision: 1,
        idempotencyKey: 'fetch-noarchive',
      }, async () => ({
        finalUrl: 'https://example.com/same?secret=two',
        publicLocator: 'https://example.com/same',
        contentHash: 'b'.repeat(64),
        contentType: 'text/html',
        wireBytes: 10,
        decodedBytes: 10,
        trustClassification: 'untrusted_source_data',
        rights,
        fetchPolicyVersion: 'learn-v2.fetch.v2',
      }))
      const deniedRetention = await setupResult.t.run(async (ctx) => {
        const source = await ctx.db.get(registered.sourceSnapshotId)
        const sourceIdentity = source ? await ctx.db.get(source.sourceIdentityId) : null
        const excerpt = await ctx.db.query('learnSourceExcerpts')
          .withIndex('by_userId_and_sourceSnapshotId', q => q.eq('userId', identity.tokenIdentifier).eq('sourceSnapshotId', registered.sourceSnapshotId))
          .unique()
        return { source, sourceIdentity, excerpt }
      })
      expect(deniedRetention.source!.privateLocator).toBeUndefined()
      expect(deniedRetention.sourceIdentity!.canonicalUrl).toBeUndefined()
      expect(deniedRetention.sourceIdentity!.privateLocator).toBeUndefined()
      expect(deniedRetention.excerpt!.excerpt).toBeUndefined()
      expect(deniedRetention.excerpt!.privateLocator).toBeUndefined()
      await setupResult.t.mutation(internal.learnV2Sources.recordEvaluation, {
        tokenIdentifier: identity.tokenIdentifier,
        sourceSnapshotId: registered.sourceSnapshotId,
        expectedRevision: 2,
        idempotencyKey: 'evaluate-noarchive',
        conflictStatus: 'unresolved',
      })
      await expect(setupResult.owner.mutation(api.learnV2Sources.acceptSource, {
        sourceSnapshotId: registered.sourceSnapshotId,
        expectedRevision: 3,
        idempotencyKey: 'accept-noarchive',
      })).rejects.toThrow(/cannot be accepted/)

      await setupResult.t.run(ctx => ctx.db.patch(registered.sourceSnapshotId, {
        rightsStatus: 'permitted',
        rightsProvenance: 'link_license',
      }))
      await expect(setupResult.owner.mutation(api.learnV2Sources.acceptSource, {
        sourceSnapshotId: registered.sourceSnapshotId,
        expectedRevision: 3,
        idempotencyKey: 'accept-unresolved-conflict',
      })).rejects.toThrow(/cannot be accepted/)
      await setupResult.t.run(ctx => ctx.db.patch(registered.sourceSnapshotId, { conflictStatus: 'clear' }))
      await setupResult.owner.mutation(api.learnV2Sources.acceptSource, {
        sourceSnapshotId: registered.sourceSnapshotId,
        expectedRevision: 3,
        idempotencyKey: 'accept-after-policy',
      })
      const objectiveId = await setupResult.t.run(ctx => ctx.db.insert('learnObjectives', {
        userId: identity.tokenIdentifier,
        blueprintRevisionId: setupResult.blueprintRevisionId,
        order: 0,
        title: 'Preserved objective',
      }))
      const attemptId = await setupResult.t.run(ctx => ctx.db.insert('masteryAttempts', {
        userId: identity.tokenIdentifier,
        objectiveId,
        attemptedAt: Date.now(),
        idempotencyKey: 'completed-attempt',
        result: 'completed',
      }))
      const supportId = await setupResult.t.run(async (ctx) => {
        const excerpt = await ctx.db.query('learnSourceExcerpts')
          .withIndex('by_userId_and_sourceSnapshotId', q => q.eq('userId', identity.tokenIdentifier).eq('sourceSnapshotId', registered.sourceSnapshotId)).unique()
        const studyPlanId = await ctx.db.insert('studyPlans', { userId: identity.tokenIdentifier, learningVoidId: setupResult.learningVoidId, revision: 1, createdAt: 1 })
        const studyPlanRevisionId = await ctx.db.insert('studyPlanRevisions', { userId: identity.tokenIdentifier, studyPlanId, learningVoidId: setupResult.learningVoidId, revision: 1, status: 'active', createdAt: 1 })
        const sessionId = await ctx.db.insert('studySessions', { userId: identity.tokenIdentifier, studyPlanRevisionId, primaryObjectiveId: objectiveId, status: 'completed', revision: 1, scheduledStartAt: 1 })
        const contentId = await ctx.db.insert('sessionContent', { userId: identity.tokenIdentifier, studySessionId: sessionId, revision: 1, status: 'published', createdAt: 1 })
        const claimId = await ctx.db.insert('sessionContentClaims', { userId: identity.tokenIdentifier, sessionContentId: contentId, order: 0, claim: 'Accepted source claim' })
        return await ctx.db.insert('learnClaimSupports', {
          userId: identity.tokenIdentifier,
          sessionContentClaimId: claimId,
          sourceExcerptId: excerpt!._id,
          entailment: 'entailed',
          conflictStatus: 'clear',
          evidenceStatus: 'evidence_available',
        })
      })
      const secondFolderId = await setupResult.owner.mutation(api.folders.createFolder, { name: 'Second source scope' })
      const secondVoidId = await setupResult.t.run(ctx => ctx.db.insert('learningVoids', {
        userId: identity.tokenIdentifier,
        folderId: secondFolderId,
        title: 'Second Void',
        status: 'draft',
        revision: 1,
        createdAt: 1,
        updatedAt: 1,
      }))
      const secondBlueprintRevisionId = await setupResult.t.run(async (ctx) => {
        const blueprintId = await ctx.db.insert('learnBlueprints', { userId: identity.tokenIdentifier, learningVoidId: secondVoidId, revision: 1, createdAt: 1 })
        return await ctx.db.insert('learnBlueprintRevisions', { userId: identity.tokenIdentifier, blueprintId, learningVoidId: secondVoidId, revision: 1, recordRevision: 1, status: 'draft', createdAt: 1, updatedAt: 1 })
      })
      const second = await setupResult.owner.mutation(api.learnV2Sources.registerCandidate, {
        learningVoidId: secondVoidId,
        blueprintRevisionId: secondBlueprintRevisionId,
        url: 'https://example.com/same?secret=one',
        expectedVoidRevision: 1,
        expectedBlueprintRecordRevision: 1,
        idempotencyKey: 'register-same-second-void',
      }) as { sourceSnapshotId: Id<'learnSourceSnapshots'> }
      const liveIdentities = await setupResult.t.run(ctx => ctx.db.query('learnSourceIdentities').collect())
      expect(liveIdentities.filter(row => row.origin === 'user_url' && row.externalKey.startsWith('sha256:'))).toHaveLength(2)
      expect(second.sourceSnapshotId).not.toBe(registered.sourceSnapshotId)

      const deletionArgs = {
        sourceSnapshotId: registered.sourceSnapshotId,
        expectedRevision: 4,
        idempotencyKey: 'delete-accepted',
        reason: 'access_lost' as const,
      }
      const deleted = await setupResult.owner.mutation(api.learnV2Sources.markUnavailable, deletionArgs)
      expect(await setupResult.owner.mutation(api.learnV2Sources.markUnavailable, deletionArgs)).toEqual(deleted)
      await setupResult.t.finishAllScheduledFunctions(() => {})
      const stored = await setupResult.t.run(async (ctx) => {
        const source = await ctx.db.get(registered.sourceSnapshotId)
        const sourceIdentity = source ? await ctx.db.get(source.sourceIdentityId) : null
        const excerpt = await ctx.db.query('learnSourceExcerpts')
          .withIndex('by_userId_and_sourceSnapshotId', q => q.eq('userId', identity.tokenIdentifier).eq('sourceSnapshotId', registered.sourceSnapshotId)).unique()
        const rateEvents = await ctx.db.query('learnSourceFetchRateEvents')
          .withIndex('by_userId_and_sourceSnapshotId', q => q.eq('userId', identity.tokenIdentifier).eq('sourceSnapshotId', registered.sourceSnapshotId)).collect()
        return { source, sourceIdentity, excerpt, rateEvents, attempt: await ctx.db.get(attemptId), support: await ctx.db.get(supportId) }
      })
      expect(stored.source).toMatchObject({ status: 'user_accepted', effectiveStatus: 'unavailable', unavailableReason: 'access_lost' })
      expect(stored.source!.recordRevision).toBe(deleted.recordRevision)
      expect(stored.source!.publicLocator).toBe('https://example.com/')
      expect(stored.source!.privateLocator).toBeUndefined()
      expect(stored.sourceIdentity).toMatchObject({ externalKey: expect.stringMatching(/^sha256:[a-f0-9]{64}$/) })
      expect(stored.sourceIdentity!.canonicalUrl).toBeUndefined()
      expect(stored.sourceIdentity!.privateLocator).toBeUndefined()
      expect(stored.excerpt!.locator).toBe('https://example.com/')
      expect(stored.excerpt!.privateLocator).toBeUndefined()
      expect(stored.rateEvents).toHaveLength(1)
      expect(stored.attempt).not.toBeNull()
      expect(stored.support).toMatchObject({ evidenceStatus: 'evidence_unavailable' })
    }
    finally {
      if (previous === undefined) delete process.env.LEARN_V2_ENABLED
      else process.env.LEARN_V2_ENABLED = previous
    }
  })

  test('rejects acceptance of an effectively unavailable evaluated source', async () => {
    const previous = process.env.LEARN_V2_ENABLED
    process.env.LEARN_V2_ENABLED = 'true'
    try {
      const setupResult = await setup()
      const sourceSnapshotId = await setupResult.t.run(async (ctx) => {
        const sourceIdentityId = await ctx.db.insert('learnSourceIdentities', {
          userId: identity.tokenIdentifier,
          learningVoidId: setupResult.learningVoidId,
          origin: 'user_url',
          externalKey: `sha256:${'1'.repeat(64)}`,
        })
        return await ctx.db.insert('learnSourceSnapshots', {
          userId: identity.tokenIdentifier,
          learningVoidId: setupResult.learningVoidId,
          sourceIdentityId,
          blueprintRevisionId: setupResult.blueprintRevisionId,
          revision: 1,
          recordRevision: 3,
          status: 'evaluated',
          effectiveStatus: 'unavailable',
          rightsStatus: 'permitted',
          conflictStatus: 'clear',
          evidencePurgedAt: 0,
          createdAt: 1,
        })
      })
      await expect(setupResult.owner.mutation(api.learnV2Sources.acceptSource, {
        sourceSnapshotId,
        expectedRevision: 3,
        idempotencyKey: 'cannot-resurrect',
      })).rejects.toThrow(/cannot be accepted/)
    }
    finally {
      if (previous === undefined) delete process.env.LEARN_V2_ENABLED
      else process.env.LEARN_V2_ENABLED = previous
    }
  })

  test('refuses to increment exhausted source record revisions', async () => {
    const previous = process.env.LEARN_V2_ENABLED
    process.env.LEARN_V2_ENABLED = 'true'
    try {
      const setupResult = await setup()
      const sourceSnapshotId = await setupResult.t.run(async (ctx) => {
        const sourceIdentityId = await ctx.db.insert('learnSourceIdentities', {
          userId: identity.tokenIdentifier,
          learningVoidId: setupResult.learningVoidId,
          origin: 'user_url',
          externalKey: `sha256:${'2'.repeat(64)}`,
        })
        return await ctx.db.insert('learnSourceSnapshots', {
          userId: identity.tokenIdentifier,
          learningVoidId: setupResult.learningVoidId,
          sourceIdentityId,
          blueprintRevisionId: setupResult.blueprintRevisionId,
          revision: 1,
          recordRevision: Number.MAX_SAFE_INTEGER,
          status: 'fetched',
          effectiveStatus: 'fetched',
          rightsStatus: 'unknown',
          createdAt: 1,
        })
      })
      await expect(setupResult.t.mutation(internal.learnV2Sources.recordEvaluation, {
        tokenIdentifier: identity.tokenIdentifier,
        sourceSnapshotId,
        expectedRevision: Number.MAX_SAFE_INTEGER,
        idempotencyKey: 'revision-exhausted',
        conflictStatus: 'clear',
      })).rejects.toThrow(/revision exhausted/)
    }
    finally {
      if (previous === undefined) delete process.env.LEARN_V2_ENABLED
      else process.env.LEARN_V2_ENABLED = previous
    }
  })

  test('origin-sanitizes legacy public locators in source reads', async () => {
    const previous = process.env.LEARN_V2_ENABLED
    process.env.LEARN_V2_ENABLED = 'true'
    try {
      const setupResult = await setup()
      const sourceSnapshotId = await setupResult.t.run(async (ctx) => {
        const sourceIdentityId = await ctx.db.insert('learnSourceIdentities', {
          userId: identity.tokenIdentifier,
          learningVoidId: setupResult.learningVoidId,
          origin: 'user_url',
          externalKey: `sha256:${'3'.repeat(64)}`,
        })
        return await ctx.db.insert('learnSourceSnapshots', {
          userId: identity.tokenIdentifier,
          learningVoidId: setupResult.learningVoidId,
          sourceIdentityId,
          revision: 1,
          status: 'candidate',
          publicLocator: 'https://example.com/capability/secret?token=value#fragment',
          createdAt: 1,
        })
      })
      await expect(setupResult.owner.query(api.learnV2Sources.getSource, { sourceSnapshotId })).resolves.toMatchObject({
        publicLocator: 'https://example.com/',
      })
    }
    finally {
      if (previous === undefined) delete process.env.LEARN_V2_ENABLED
      else process.env.LEARN_V2_ENABLED = previous
    }
  })

  test('direct rejection purges protected source, excerpt, and identity fields', async () => {
    const previous = process.env.LEARN_V2_ENABLED
    process.env.LEARN_V2_ENABLED = 'true'
    try {
      const setupResult = await setup()
      const ids = await setupResult.t.run(async (ctx) => {
        const sourceIdentityId = await ctx.db.insert('learnSourceIdentities', {
          userId: identity.tokenIdentifier,
          learningVoidId: setupResult.learningVoidId,
          origin: 'user_url',
          externalKey: `sha256:${'4'.repeat(64)}`,
          canonicalUrl: 'https://example.com/private?token=secret',
          publicLocator: 'https://example.com/private?token=secret',
          privateLocator: 'https://example.com/private?token=secret',
        })
        const sourceSnapshotId = await ctx.db.insert('learnSourceSnapshots', {
          userId: identity.tokenIdentifier,
          learningVoidId: setupResult.learningVoidId,
          sourceIdentityId,
          blueprintRevisionId: setupResult.blueprintRevisionId,
          revision: 1,
          recordRevision: 3,
          status: 'evaluated',
          effectiveStatus: 'evaluated',
          publicLocator: 'https://example.com/private?token=secret',
          privateLocator: 'https://example.com/private?token=secret',
          rightsStatus: 'permitted',
          conflictStatus: 'clear',
          createdAt: 1,
        })
        const excerptId = await ctx.db.insert('learnSourceExcerpts', {
          userId: identity.tokenIdentifier,
          sourceSnapshotId,
          locator: 'https://example.com/private?token=secret',
          privateLocator: 'https://example.com/private?token=secret',
          excerpt: 'protected evidence',
          rightsStatus: 'permitted',
        })
        return { sourceIdentityId, sourceSnapshotId, excerptId }
      })
      await setupResult.owner.mutation(api.learnV2Sources.rejectSource, {
        sourceSnapshotId: ids.sourceSnapshotId,
        expectedRevision: 3,
        idempotencyKey: 'direct-reject-purge',
      })
      const stored = await setupResult.t.run(async ctx => ({
        source: await ctx.db.get(ids.sourceSnapshotId),
        identity: await ctx.db.get(ids.sourceIdentityId),
        excerpt: await ctx.db.get(ids.excerptId),
      }))
      expect(stored.source).toMatchObject({ publicLocator: 'https://example.com/' })
      expect(stored.source!.privateLocator).toBeUndefined()
      expect(stored.identity).toMatchObject({ publicLocator: 'https://example.com/' })
      expect(stored.identity!.canonicalUrl).toBeUndefined()
      expect(stored.identity!.privateLocator).toBeUndefined()
      expect(stored.excerpt).toMatchObject({ locator: 'https://example.com/' })
      expect(stored.excerpt!.excerpt).toBeUndefined()
      expect(stored.excerpt!.privateLocator).toBeUndefined()
    }
    finally {
      if (previous === undefined) delete process.env.LEARN_V2_ENABLED
      else process.env.LEARN_V2_ENABLED = previous
    }
  })

  test('binds status-filtered listSources cursors to viewer, Void, and status across segment boundaries and restarts cleanly on rejection', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(1_800_000_000_000)
    vi.stubEnv('LEARN_V2_ENABLED', 'true')
    try {
      const setupResult = await setup()
      const { t, owner, learningVoidId } = setupResult
      const otherIdentity = { tokenIdentifier: 'https://auth.example.com|other-source-owner', name: 'Other Source Owner' }
      const otherOwner = t.withIdentity(otherIdentity)
      await otherOwner.mutation(api.users.upsertUser, {})
      await t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: otherIdentity.tokenIdentifier, enabled: true })
      const otherFolderId = await otherOwner.mutation(api.folders.createFolder, { name: 'Other lifecycle' })
      const secondOwnerFolderId = await owner.mutation(api.folders.createFolder, { name: 'Second owner void' })
      const { otherVoidId, secondOwnerVoidId, legacyIds, currentId } = await t.run(async (ctx) => {
        const otherVoidId = await ctx.db.insert('learningVoids', {
          userId: otherIdentity.tokenIdentifier, folderId: otherFolderId, title: 'Other Void', status: 'draft', revision: 1, createdAt: 1, updatedAt: 1,
        })
        const secondOwnerVoidId = await ctx.db.insert('learningVoids', {
          userId: identity.tokenIdentifier, folderId: secondOwnerFolderId, title: 'Second Void', status: 'draft', revision: 1, createdAt: 1, updatedAt: 1,
        })
        const legacyIdentityId = await ctx.db.insert('learnSourceIdentities', {
          userId: identity.tokenIdentifier, learningVoidId, origin: 'user_url', externalKey: 'https://example.com/cursor-legacy',
        })
        const currentIdentityId = await ctx.db.insert('learnSourceIdentities', {
          userId: identity.tokenIdentifier, learningVoidId, origin: 'user_url', externalKey: 'https://example.com/cursor-current',
        })
        const legacyIds = [
          await ctx.db.insert('learnSourceSnapshots', { userId: identity.tokenIdentifier, learningVoidId, sourceIdentityId: legacyIdentityId, revision: 1, status: 'candidate', createdAt: 1 }),
          await ctx.db.insert('learnSourceSnapshots', { userId: identity.tokenIdentifier, learningVoidId, sourceIdentityId: legacyIdentityId, revision: 2, status: 'candidate', createdAt: 2 }),
        ]
        const currentId = await ctx.db.insert('learnSourceSnapshots', {
          userId: identity.tokenIdentifier, learningVoidId, sourceIdentityId: currentIdentityId, revision: 1, status: 'candidate', effectiveStatus: 'candidate', createdAt: 3,
        })
        const otherIdentityId = await ctx.db.insert('learnSourceIdentities', {
          userId: otherIdentity.tokenIdentifier, learningVoidId: otherVoidId, origin: 'user_url', externalKey: 'https://example.com/other-current',
        })
        await ctx.db.insert('learnSourceSnapshots', {
          userId: otherIdentity.tokenIdentifier, learningVoidId: otherVoidId, sourceIdentityId: otherIdentityId, revision: 1, status: 'candidate', effectiveStatus: 'candidate', createdAt: 4,
        })
        return { otherVoidId, secondOwnerVoidId, legacyIds, currentId }
      })

      const page1 = await owner.query(api.learnV2Sources.listSources, {
        learningVoidId, status: 'candidate', paginationOpts: { cursor: null, numItems: 1 },
      })
      expect(page1.isDone).toBe(false)
      expect(page1.page.map(row => row._id)).toEqual([legacyIds[0]])
      expect(page1.continueCursor.startsWith('learn-v2-source-v3:')).toBe(true)
      expect(page1.continueCursor).not.toContain('legacy_status')
      expect(page1.continueCursor).not.toContain(learningVoidId)

      // Page 2 finishes legacy_status and emits a segment-boundary continuation with an empty (null) native cursor.
      const page2 = await owner.query(api.learnV2Sources.listSources, {
        learningVoidId, status: 'candidate', paginationOpts: { cursor: page1.continueCursor, numItems: 2 },
      })
      expect(page2.isDone).toBe(false)
      expect(page2.page.map(row => row._id)).toEqual([legacyIds[1]])
      const boundaryCursor = page2.continueCursor
      const openedBoundary = JSON.parse((await openOwnerCursor('learn-v2-source-v3', JSON.stringify([identity.tokenIdentifier, learningVoidId, 'candidate']), boundaryCursor))!)
      expect(openedBoundary).toMatchObject({ status: 'candidate', segment: 'current', cursor: null })

      const expectRestart = async (call: Promise<unknown>) => {
        await expect(call).rejects.toSatisfy((error: unknown) =>
          error instanceof ConvexError
          && typeof error.data === 'object' && error.data !== null
          && 'code' in error.data && error.data.code === 'learn_source_cursor_restart'
          && 'message' in error.data && error.data.message === 'Invalid source cursor')
      }

      // Foreign viewer (including at the empty-native-cursor segment boundary) is rejected.
      await expectRestart(otherOwner.query(api.learnV2Sources.listSources, {
        learningVoidId: otherVoidId, status: 'candidate', paginationOpts: { cursor: page1.continueCursor, numItems: 2 },
      }))
      await expectRestart(otherOwner.query(api.learnV2Sources.listSources, {
        learningVoidId: otherVoidId, status: 'candidate', paginationOpts: { cursor: boundaryCursor, numItems: 2 },
      }))
      // Same viewer on a different Learning Void is rejected (both mid-segment and at segment boundary).
      await expectRestart(owner.query(api.learnV2Sources.listSources, {
        learningVoidId: secondOwnerVoidId, status: 'candidate', paginationOpts: { cursor: page1.continueCursor, numItems: 2 },
      }))
      await expectRestart(owner.query(api.learnV2Sources.listSources, {
        learningVoidId: secondOwnerVoidId, status: 'candidate', paginationOpts: { cursor: boundaryCursor, numItems: 2 },
      }))
      // Different requested status is rejected.
      await expectRestart(owner.query(api.learnV2Sources.listSources, {
        learningVoidId, status: 'unavailable', paginationOpts: { cursor: boundaryCursor, numItems: 2 },
      }))
      // Modified cursor, legacy unsigned cursor, raw native cursor, and empty string are all rejected.
      const tampered = `${boundaryCursor.slice(0, -1)}${boundaryCursor.endsWith('A') ? 'B' : 'A'}`
      for (const badCursor of [tampered, 'learn-v2-source:v2:candidate:current:', 'raw-native-cursor', '']) {
        await expectRestart(owner.query(api.learnV2Sources.listSources, {
          learningVoidId, status: 'candidate', paginationOpts: { cursor: badCursor, numItems: 2 },
        }))
      }
      // Secret rotation makes an issued cursor stale.
      vi.stubEnv('NUXT_BETTER_AUTH_SECRET', 'rotated-source-cursor-secret')
      await expectRestart(owner.query(api.learnV2Sources.listSources, {
        learningVoidId, status: 'candidate', paginationOpts: { cursor: boundaryCursor, numItems: 2 },
      }))
      vi.stubEnv('NUXT_BETTER_AUTH_SECRET', 'synthetic-source-cursor-secret')
      // Expired cursor (past 1-hour TTL) is stale.
      vi.setSystemTime(1_800_000_000_000 + 3_600_001)
      await expectRestart(owner.query(api.learnV2Sources.listSources, {
        learningVoidId, status: 'candidate', paginationOpts: { cursor: boundaryCursor, numItems: 2 },
      }))
      vi.setSystemTime(1_800_000_000_000 + 1_000)

      // Valid owner finishes segment boundary cleanly and terminal page returns empty continueCursor.
      const page3 = await owner.query(api.learnV2Sources.listSources, {
        learningVoidId, status: 'candidate', paginationOpts: { cursor: boundaryCursor, numItems: 2 },
      })
      expect(page3.isDone).toBe(true)
      expect(page3.continueCursor).toBe('')
      expect(page3.page.map(row => row._id)).toEqual([currentId])

      // Missing signing secret fails closed.
      vi.stubEnv('NUXT_BETTER_AUTH_SECRET', '')
      vi.stubEnv('BETTER_AUTH_SECRET', '')
      await expect(owner.query(api.learnV2Sources.listSources, {
        learningVoidId, status: 'candidate', paginationOpts: { cursor: null, numItems: 1 },
      })).rejects.toThrow('Cursor signing is unavailable')
      vi.stubEnv('NUXT_BETTER_AUTH_SECRET', 'synthetic-source-cursor-secret')

      // Client restart from first page (cursor: null) after rejection walks all rows cleanly.
      const restarted = await collectSourcesByStatus(setupResult, 'candidate', 1)
      expect(restarted.rows.map(row => row._id)).toEqual([...legacyIds, currentId])
    }
    finally {
      vi.useRealTimers()
    }
  })

  test.each(['robots_denied', 'authentication_required', 'noarchive', 'unknown', 'http_503'] as const)(
    '#848 persists withdrawal tombstones BEFORE candidate-revision refusal on concurrent removal (%s)',
    async (signal) => {
      vi.stubEnv('LEARN_V2_ENABLED', 'true')
      phaseGFlags.enabled = true
      const setupResult = await setup()
      const { t, owner } = setupResult
      const submittedUrl = `https://publisher.example.org/concurrent-${signal}`
      const hoppedUrl = `https://publisher.example.org/hop-${signal}`
      const registered = await register(setupResult, `concurrent-${signal}`, submittedUrl)

      // Seed an active prior authority grant so we can assert revision advancement / no-op.
      await t.mutation(internal.learnPhaseGSearch.storeVerifiedSharedPublicSource, {
        canonicalUrl: submittedUrl,
        publicLocator: submittedUrl,
        title: 'Prior granted source',
        attribution: 'Publisher',
        rightsProvenance: 'html_license',
        contentHash: 'a'.repeat(64),
        contentType: 'text/html',
        verifiedExcerpt: 'Prior verified excerpt.',
      })

      const actionCtx = {
        auth: { getUserIdentity: async () => identity },
        runQuery: (ref: Parameters<typeof owner.query>[0], args: Record<string, unknown>) => owner.query(ref, args as never),
        runMutation: (ref: Parameters<typeof owner.mutation>[0], args: Record<string, unknown>) => owner.mutation(ref, args as never),
      }

      let fetcherCalled = false
      const outcome = orchestrateSourceFetch(actionCtx as never, {
        sourceSnapshotId: registered.sourceSnapshotId,
        expectedRevision: 1,
        idempotencyKey: `concurrent-fetch-${signal}`,
      }, async (_url, options) => {
        fetcherCalled = true
        options?.onSourceUrl?.(submittedUrl)
        options?.onSourceUrl?.(hoppedUrl)
        // Concurrently mark the candidate unavailable mid-fetch so commitFetchResult MUST reject with revision conflict!
        await owner.mutation(api.learnV2Sources.markUnavailable, {
          sourceSnapshotId: registered.sourceSnapshotId,
          expectedRevision: 1,
          idempotencyKey: `concurrent-remove-${signal}`,
          reason: 'source_deleted',
        })
        if (signal === 'robots_denied') {
          options?.onRobotsDenied?.(hoppedUrl)
          throw new SafeFetchError('robots_denied', false, [submittedUrl, hoppedUrl])
        }
        if (signal === 'authentication_required') {
          throw new SafeFetchError('authentication_required', false, [submittedUrl, hoppedUrl])
        }
        if (signal === 'http_503') {
          throw new SafeFetchError('http_status', true, [submittedUrl, hoppedUrl])
        }
        return {
          finalUrl: hoppedUrl,
          observedUrls: [submittedUrl, hoppedUrl],
          publicLocator: hoppedUrl,
          contentHash: 'b'.repeat(64),
          contentType: 'text/html' as const,
          wireBytes: 128,
          decodedBytes: 128,
          excerpt: signal === 'noarchive' ? undefined : 'Unlicensed body.',
          trustClassification: 'untrusted_source_data' as const,
          rights: {
            status: signal === 'noarchive' ? 'prohibited' as const : 'unknown' as const,
            provenance: signal === 'noarchive' ? 'noarchive' as const : 'none' as const,
            policyVersion: 'learn-v2.rights.v2',
          },
          fetchPolicyVersion: 'learn-v2.fetch.v2',
        }
      })

      if (signal === 'http_503') {
        expect(await outcome).toMatchObject({ ok: false, retryable: true, reason: 'http_status', infrastructureFailure: true })
      }
      else {
        // commitFetchResult rejects due to concurrent candidate rejection/revision conflict.
        await expect(outcome).rejects.toThrow(/revision conflict|Invalid source transition|unavailable/iu)
      }
      expect(fetcherCalled).toBe(true)

      const { readAuthority } = await import('./lib/learnPhaseGSourceAuthority')
      const submittedAuth = await t.run(ctx => readAuthority(ctx, submittedUrl))
      const hoppedAuth = await t.run(ctx => readAuthority(ctx, hoppedUrl))

      if (signal === 'http_503') {
        // Transient 503 MUST NOT withdraw prior authority!
        expect(submittedAuth?.denied).toBe(false)
        expect(submittedAuth?.revision).toBe(0)
        expect(hoppedAuth?.denied).toBe(false)
      }
      else {
        // Definitive publisher withdrawal tombstones MUST persist for BOTH submitted & hopped URLs!
        expect(submittedAuth?.denied).toBe(true)
        expect(submittedAuth?.revision).toBe(1)
        expect(hoppedAuth?.denied).toBe(true)
        expect(hoppedAuth?.revision).toBe(1)
      }
    },
  )

  test('#848 non-stalling bounded owner cleanup marks purged snapshots publicRightsKey=purged and drains replacement lessons via storedSnapshotRevisionForKey', async () => {
    vi.useFakeTimers()
    vi.stubEnv('LEARN_V2_ENABLED', 'true')
    phaseGFlags.enabled = true
    const setupResult = await setup()
    const { t, learningVoidId, blueprintRevisionId } = setupResult
    const now = Date.now()
    const targetUrl = 'https://cleanup.example.org/non-stalling-lesson'
    const { sourceRepresentationRightsKey, sourceRightsKey } = await import('./lib/learnPhaseGSourceAuthority')
    const { storedSnapshotRevisionForKey } = await import('./lib/learnPhaseGSourceInvalidation')
    const [pathKey, reprKey] = await Promise.all([sourceRightsKey(targetUrl), sourceRepresentationRightsKey(targetUrl)])

    // 1. Seed 10 already-purged legacy snapshots with rightsStatus='permitted' and publicRightsKey=undefined
    //    (more than one cleanup batch), PLUS a live unpinned snapshot whose stored publicRightsKey=reprKey
    //    at publicRightsRevision=1 so only an independent pathKey sweep (rev 0 < 1) must still match it!
    const { purgedIds, liveReplacementId } = await t.run(async (ctx) => {
      const ids: Id<'learnSourceSnapshots'>[] = []
      for (let i = 0; i < 10; i++) {
        const identityId = await ctx.db.insert('learnSourceIdentities', {
          userId: identity.tokenIdentifier,
          learningVoidId,
          origin: 'user_url',
          externalKey: `https://cleanup.example.org/old-${i}`,
          canonicalUrl: `https://cleanup.example.org/old-${i}`,
        })
        const snapId = await ctx.db.insert('learnSourceSnapshots', {
          userId: identity.tokenIdentifier,
          sourceIdentityId: identityId,
          learningVoidId,
          blueprintRevisionId,
          revision: 1,
          recordRevision: 1,
          status: 'rejected',
          effectiveStatus: 'rejected',
          rightsStatus: 'permitted',
          evidencePurgedAt: now - 5_000,
          createdAt: now - 10_000 + i,
          updatedAt: now - 5_000,
        })
        ids.push(snapId)
      }
      const liveIdentityId = await ctx.db.insert('learnSourceIdentities', {
        userId: identity.tokenIdentifier,
        learningVoidId,
        origin: 'user_url',
        externalKey: targetUrl,
        canonicalUrl: targetUrl,
      })
      const liveSnapId = await ctx.db.insert('learnSourceSnapshots', {
        userId: identity.tokenIdentifier,
        sourceIdentityId: liveIdentityId,
        learningVoidId,
        blueprintRevisionId,
        revision: 1,
        recordRevision: 1,
        status: 'user_accepted',
        effectiveStatus: 'user_accepted',
        rightsStatus: 'permitted',
        contentHash: 'c'.repeat(64),
        privateLocator: targetUrl,
        publicLocator: targetUrl,
        publicRightsKey: reprKey!,
        publicRightsRevision: 1,
        hasRedirectHops: true,
        createdAt: now,
        updatedAt: now,
      })
      return { purgedIds: ids, liveReplacementId: liveSnapId }
    })

    // Confirm storedSnapshotRevisionForKey returns 1 for reprKey and 0 for independent pathKey!
    const liveBefore = (await t.run(ctx => ctx.db.get(liveReplacementId)))!
    expect(storedSnapshotRevisionForKey(liveBefore, reprKey!)).toBe(1)
    expect(storedSnapshotRevisionForKey(liveBefore, pathKey!)).toBe(0)

    // 2. Withdraw targetUrl -> bounded cleanup MUST drain purged snapshots to publicRightsKey='purged'
    //    AND drain liveReplacementId behind them without stalling!
    await t.mutation(internal.learnPhaseGSearch.invalidateSharedPublicSourceRights, {
      urls: [targetUrl],
      reason: 'robots_denied',
      nowMs: now + 100,
    })
    await t.finishAllScheduledFunctions(vi.runAllTimers)

    const purgedAfter = await t.run(ctx => Promise.all(purgedIds.map(id => ctx.db.get(id))))
    // Cursor pagination skips unrelated unkeyed purged snapshots without mutating them (Fix #4),
    // while still draining liveReplacementId behind them without stalling!
    expect(purgedAfter.every(row => row?.publicRightsKey === undefined && row?.hasRedirectHops === undefined)).toBe(true)

    const liveAfter = await t.run(ctx => ctx.db.get(liveReplacementId))
    expect(liveAfter).toMatchObject({
      rightsStatus: 'prohibited',
      effectiveStatus: 'unavailable',
      publicRightsKey: 'purged',
    })
    expect(liveAfter?.hasRedirectHops).toBeUndefined()
    expect(liveAfter?.evidencePurgedAt).toBeDefined()
  })

  test('#848 off-mode ordinary source lifecycle incurs zero Phase G metadata pins even when an unrelated phaseGSharedPublicSources row exists', async () => {
    vi.stubEnv('LEARN_V2_ENABLED', 'true')
    phaseGFlags.enabled = false
    const setupResult = await setup()
    const { t, owner } = setupResult
    const now = Date.now()

    // Seed an unrelated phaseGSharedPublicSources row while capabilities are OFF.
    await t.run(ctx => ctx.db.insert('phaseGSharedPublicSources', {
      storageVersion: 'learn-v2.phase-g-storage.v1',
      canonicalUrl: 'https://unrelated.example.org/article',
      publicLocator: 'https://unrelated.example.org/article',
      title: 'Unrelated shared row',
      attribution: 'Example',
      rightsStatus: 'prohibited',
      rightsProvenance: 'robots_denied',
      rightsRevision: 1,
      observationVersion: 1,
      contentHash: '',
      contentType: 'text/html',
      verifiedExcerpt: '',
      topicTokens: [],
      searchText: '',
      verifiedAt: now,
      expiresAt: Number.MAX_SAFE_INTEGER,
    }))

    const url = 'https://ordinary.example.org/lesson'
    const registered = await register(setupResult, 'ordinary-off-mode', url)
    const admission = await t.mutation(internal.learnV2Sources.replayOrAcquireFetch, {
      tokenIdentifier: identity.tokenIdentifier,
      sourceSnapshotId: registered.sourceSnapshotId,
      expectedRevision: 1,
      idempotencyKey: 'off-mode-fetch-1',
    })
    expect(admission.kind).toBe('acquired')
    if (admission.kind !== 'acquired') throw new Error('Expected acquired lease')
    // Off-mode MUST NOT add observationVersion to return shape or lease row!
    expect('observationVersion' in admission).toBe(false)
    const leaseRow = await t.run(ctx => ctx.db.get(admission.leaseId))
    expect(leaseRow?.observationVersion).toBeUndefined()

    const committed = await t.mutation(internal.learnV2Sources.commitFetchResult, {
      tokenIdentifier: identity.tokenIdentifier,
      sourceSnapshotId: registered.sourceSnapshotId,
      expectedRevision: 1,
      idempotencyKey: 'off-mode-fetch-1',
      leaseId: admission.leaseId,
      leaseToken: admission.leaseToken,
      requestFingerprint: admission.requestFingerprint,
      result: {
        kind: 'success',
        finalUrl: url,
        publicLocator: url,
        contentHash: 'd'.repeat(64),
        contentType: 'text/html',
        wireBytes: 256,
        decodedBytes: 256,
        rightsStatus: 'permitted',
        rightsProvenance: 'html_license',
        rightsPolicyVersion: 'learn-v2.rights.v2',
        fetchPolicyVersion: 'learn-v2.fetch.v2',
        trustClassification: 'untrusted_source_data',
        excerpt: 'Ordinary source excerpt.',
      },
    })
    expect(committed.status).toBe('fetched')

    // Ordinary snapshot MUST carry ZERO Phase G pins when capabilities are off!
    const snapshot = await t.run(ctx => ctx.db.get(registered.sourceSnapshotId))
    expect(snapshot?.publicAccess).toBeUndefined()
    expect(snapshot?.publicRightsKey).toBeUndefined()
    expect(snapshot?.publicRightsRevision).toBeUndefined()
    expect(snapshot?.hasRedirectHops).toBeUndefined()

    // Ordinary getSource / listSources / listSourceReview / acceptSource all work cleanly with zero Phase G interference.
    const fetched = await owner.query(api.learnV2Sources.getSource, { sourceSnapshotId: registered.sourceSnapshotId })
    expect(fetched?.rightsStatus).toBe('permitted')
    const listed = await collectSourcesByStatus(setupResult, 'fetched', 8)
    expect(listed.rows.map(r => r._id)).toEqual([registered.sourceSnapshotId])
    const review = await owner.query(api.learnV2Sources.listSourceReview, {
      blueprintRevisionId: setupResult.blueprintRevisionId,
      paginationOpts: { cursor: null, numItems: 8 },
    })
    expect(review.page.some(r => r._id === registered.sourceSnapshotId)).toBe(true)
    const evaluated = await owner.mutation(api.learnV2Sources.prepareFetchedSourceForReview, {
      sourceSnapshotId: registered.sourceSnapshotId,
      expectedRevision: committed.recordRevision,
      idempotencyKey: 'off-mode-eval-1',
    })
    const accepted = await owner.mutation(api.learnV2Sources.acceptSource, {
      sourceSnapshotId: registered.sourceSnapshotId,
      expectedRevision: evaluated.recordRevision,
      idempotencyKey: 'off-mode-accept-1',
    })
    expect(accepted.status).toBe('user_accepted')
  })

  test('#848 unified canonical authority enforces rollback withdrawal across getSource/listSources/listSourceReview/acceptSource and checks local state before shared fast path', async () => {
    vi.stubEnv('LEARN_V2_ENABLED', 'true')
    phaseGFlags.enabled = true
    const setupResult = await setup()
    const { t, owner } = setupResult
    const submittedUrl = 'https://rollback.example.org/start'
    const finalUrl = 'https://rollback.example.org/final'
    const registered = await register(setupResult, 'rollback-unified', submittedUrl)

    const admission = await t.mutation(internal.learnV2Sources.replayOrAcquireFetch, {
      tokenIdentifier: identity.tokenIdentifier,
      sourceSnapshotId: registered.sourceSnapshotId,
      expectedRevision: 1,
      idempotencyKey: 'rollback-fetch-1',
    })
    if (admission.kind !== 'acquired') throw new Error('Expected acquired lease')
    expect(typeof admission.observationVersion).toBe('number')

    const committed = await t.mutation(internal.learnV2Sources.commitFetchResult, {
      tokenIdentifier: identity.tokenIdentifier,
      sourceSnapshotId: registered.sourceSnapshotId,
      expectedRevision: 1,
      idempotencyKey: 'rollback-fetch-1',
      leaseId: admission.leaseId,
      leaseToken: admission.leaseToken,
      requestFingerprint: admission.requestFingerprint,
      result: {
        kind: 'success',
        finalUrl,
        publicLocator: finalUrl,
        observedUrls: [submittedUrl, finalUrl],
        contentHash: 'e'.repeat(64),
        contentType: 'text/html',
        wireBytes: 256,
        decodedBytes: 256,
        rightsStatus: 'permitted',
        rightsProvenance: 'html_license',
        rightsPolicyVersion: 'learn-v2.rights.v2',
        fetchPolicyVersion: 'learn-v2.fetch.v2',
        trustClassification: 'untrusted_source_data',
        excerpt: 'Phase G permitted excerpt.',
      },
    })
    const evaluated = await owner.mutation(api.learnV2Sources.prepareFetchedSourceForReview, {
      sourceSnapshotId: registered.sourceSnapshotId,
      expectedRevision: committed.recordRevision,
      idempotencyKey: 'rollback-eval-1',
    })

    // Roll back all Phase G capabilities!
    phaseGFlags.enabled = false

    // 1. Local state denial (status='unavailable' & identity.tombstonedAt) MUST short-circuit BEFORE shared-authority fast path!
    const { isPhaseGSnapshotWithdrawn } = await import('./lib/learnPhaseGSourceAuthority')
    const snapBefore = (await t.run(ctx => ctx.db.get(registered.sourceSnapshotId)))!
    const idBefore = (await t.run(ctx => ctx.db.get(snapBefore.sourceIdentityId)))!
    expect(await t.run(ctx => isPhaseGSnapshotWithdrawn(ctx, snapBefore, idBefore))).toBe(false)
    expect(await t.run(ctx => isPhaseGSnapshotWithdrawn(ctx, { ...snapBefore, status: 'unavailable' }, idBefore))).toBe(true)
    expect(await t.run(ctx => isPhaseGSnapshotWithdrawn(ctx, snapBefore, { ...idBefore, tombstonedAt: Date.now() }))).toBe(true)

    // 2. Withdraw the submitted redirect hop while Phase G is still enabled, then roll back BEFORE scheduled
    //    purgeSourceEvidence runs — also test immediate suppression when a live withdrawal occurs mid-rollback
    //    via an active fetch lease acquired before rollback!
    const secondReg = await register(setupResult, 'rollback-observer', submittedUrl)
    phaseGFlags.enabled = true
    const observerLease = await t.mutation(internal.learnV2Sources.replayOrAcquireFetch, {
      tokenIdentifier: identity.tokenIdentifier,
      sourceSnapshotId: secondReg.sourceSnapshotId,
      expectedRevision: 1,
      idempotencyKey: 'rollback-observer-fetch',
    })
    if (observerLease.kind !== 'acquired') throw new Error('Expected observer lease')

    // Flip ALL Phase G capabilities OFF (mid-flight rollback)!
    phaseGFlags.enabled = false

    const withdrawn = await t.mutation(internal.learnPhaseGSearch.invalidateSharedPublicSourceRights, {
      urls: [submittedUrl],
      tokenIdentifier: identity.tokenIdentifier,
      fetchLeaseId: observerLease.leaseId,
      fetchLeaseToken: observerLease.leaseToken,
      reason: 'robots_denied',
      nowMs: Date.now(),
    })
    expect(withdrawn.kind).toBe('invalidated')

    // Even during rollback and before scheduled purgeSourceEvidence runs, getSource/listSources/listSourceReview/acceptSource MUST suppress!
    const got = await owner.query(api.learnV2Sources.getSource, { sourceSnapshotId: registered.sourceSnapshotId })
    expect(got).toMatchObject({ effectiveStatus: 'unavailable', rightsStatus: 'prohibited' })
    expect(got?.contentHash).toBeUndefined()
    expect(got?.publicLocator).toBeUndefined()
    const listedEvaluated = await collectSourcesByStatus(setupResult, 'evaluated', 8)
    expect(listedEvaluated.rows).toEqual([])
    const review = await owner.query(api.learnV2Sources.listSourceReview, {
      blueprintRevisionId: setupResult.blueprintRevisionId,
      paginationOpts: { cursor: null, numItems: 8 },
    })
    const reviewRow = review.page.find(r => r._id === registered.sourceSnapshotId)
    expect(reviewRow).toMatchObject({
      effectiveStatus: 'unavailable',
      rightsStatus: 'prohibited',
      excerpt: null,
      rights: expect.objectContaining({ status: 'prohibited', access: 'evidence_unavailable' }),
    })
    await expect(owner.mutation(api.learnV2Sources.acceptSource, {
      sourceSnapshotId: registered.sourceSnapshotId,
      expectedRevision: evaluated.recordRevision,
      idempotencyKey: 'rollback-accept-after-withdraw',
    })).rejects.toThrow(/cannot be accepted|prohibited|unavailable|revision conflict/iu)
  })

  test('#848 Fix #1: off-mode ordinary markUnavailable(policy_denied) preserves rightsStatus=permitted and independent second claim/support in same lesson', async () => {
    vi.useFakeTimers()
    vi.stubEnv('LEARN_V2_ENABLED', 'true')
    phaseGFlags.enabled = false
    const setupResult = await setup()
    const { t, owner, learningVoidId, blueprintRevisionId } = setupResult

    const acceptOrdinarySource = async (key: string, url: string, hash: string, excerptText: string) => {
      const reg = await register(setupResult, `reg-${key}`, url)
      const adm = await t.mutation(internal.learnV2Sources.replayOrAcquireFetch, {
        tokenIdentifier: identity.tokenIdentifier,
        sourceSnapshotId: reg.sourceSnapshotId,
        expectedRevision: 1,
        idempotencyKey: `fetch-${key}`,
      })
      if (adm.kind !== 'acquired') throw new Error('Expected acquired lease')
      const committed = await t.mutation(internal.learnV2Sources.commitFetchResult, {
        tokenIdentifier: identity.tokenIdentifier,
        sourceSnapshotId: reg.sourceSnapshotId,
        expectedRevision: 1,
        idempotencyKey: `fetch-${key}`,
        leaseId: adm.leaseId,
        leaseToken: adm.leaseToken,
        requestFingerprint: adm.requestFingerprint,
        result: {
          kind: 'success',
          finalUrl: url,
          publicLocator: url,
          contentHash: hash,
          contentType: 'text/html',
          wireBytes: 256,
          decodedBytes: 256,
          rightsStatus: 'permitted',
          rightsProvenance: 'html_license',
          rightsPolicyVersion: 'learn-v2.rights.v2',
          fetchPolicyVersion: 'learn-v2.fetch.v2',
          trustClassification: 'untrusted_source_data',
          excerpt: excerptText,
        },
      })
      const evaluated = await owner.mutation(api.learnV2Sources.prepareFetchedSourceForReview, {
        sourceSnapshotId: reg.sourceSnapshotId,
        expectedRevision: committed.recordRevision,
        idempotencyKey: `eval-${key}`,
      })
      const accepted = await owner.mutation(api.learnV2Sources.acceptSource, {
        sourceSnapshotId: reg.sourceSnapshotId,
        expectedRevision: evaluated.recordRevision,
        idempotencyKey: `accept-${key}`,
      })
      return { sourceSnapshotId: reg.sourceSnapshotId, recordRevision: accepted.recordRevision }
    }

    const src1 = await acceptOrdinarySource('ord-1', 'https://ordinary.example.org/s1', '1'.repeat(64), 'Ordinary excerpt 1.')
    const src2 = await acceptOrdinarySource('ord-2', 'https://ordinary.example.org/s2', '2'.repeat(64), 'Ordinary excerpt 2.')

    const lesson = await t.run(async (ctx) => {
      const excerpt1 = (await ctx.db.query('learnSourceExcerpts')
        .withIndex('by_userId_and_sourceSnapshotId', q => q.eq('userId', identity.tokenIdentifier).eq('sourceSnapshotId', src1.sourceSnapshotId)).unique())!
      const excerpt2 = (await ctx.db.query('learnSourceExcerpts')
        .withIndex('by_userId_and_sourceSnapshotId', q => q.eq('userId', identity.tokenIdentifier).eq('sourceSnapshotId', src2.sourceSnapshotId)).unique())!
      const objectiveId = await ctx.db.insert('learnObjectives', {
        userId: identity.tokenIdentifier,
        blueprintRevisionId,
        order: 0,
        title: 'Two-source objective',
      })
      await ctx.db.insert('learnObjectiveSources', { userId: identity.tokenIdentifier, objectiveId, sourceSnapshotId: src1.sourceSnapshotId, coverage: 'strong' })
      await ctx.db.insert('learnObjectiveSources', { userId: identity.tokenIdentifier, objectiveId, sourceSnapshotId: src2.sourceSnapshotId, coverage: 'strong' })
      const planId = await ctx.db.insert('studyPlans', { userId: identity.tokenIdentifier, learningVoidId, revision: 1, createdAt: 1 })
      const planRevId = await ctx.db.insert('studyPlanRevisions', { userId: identity.tokenIdentifier, studyPlanId: planId, learningVoidId, revision: 1, status: 'active', createdAt: 1 })
      const sessionId = await ctx.db.insert('studySessions', { userId: identity.tokenIdentifier, studyPlanRevisionId: planRevId, primaryObjectiveId: objectiveId, status: 'planned', revision: 1, scheduledStartAt: 1 })
      const contentId = await ctx.db.insert('sessionContent', { userId: identity.tokenIdentifier, studySessionId: sessionId, blueprintRevisionId, revision: 1, status: 'published', createdAt: 1 })
      await ctx.db.insert('learnJobs', {
        userId: identity.tokenIdentifier,
        learningVoidId,
        blueprintRevisionId,
        studySessionId: sessionId,
        type: 'session_content_generation',
        status: 'succeeded',
        idempotencyKey: 'fix1-two-source-job',
        dispatchSupportingSourceSnapshotIds: [src1.sourceSnapshotId, src2.sourceSnapshotId],
        revision: 1,
        createdAt: 1,
        updatedAt: 1,
      })
      const claim1Id = await ctx.db.insert('sessionContentClaims', { userId: identity.tokenIdentifier, sessionContentId: contentId, order: 0, claim: 'Claim supported by Source 1' })
      const claim2Id = await ctx.db.insert('sessionContentClaims', { userId: identity.tokenIdentifier, sessionContentId: contentId, order: 1, claim: 'Independent claim supported by Source 2' })
      const support1Id = await ctx.db.insert('learnClaimSupports', {
        userId: identity.tokenIdentifier,
        sessionContentClaimId: claim1Id,
        sourceExcerptId: excerpt1._id,
        sourceSnapshotId: src1.sourceSnapshotId,
        entailment: 'entailed',
        conflictStatus: 'clear',
        evidenceStatus: 'evidence_available',
      })
      const support2Id = await ctx.db.insert('learnClaimSupports', {
        userId: identity.tokenIdentifier,
        sessionContentClaimId: claim2Id,
        sourceExcerptId: excerpt2._id,
        sourceSnapshotId: src2.sourceSnapshotId,
        entailment: 'entailed',
        conflictStatus: 'clear',
        evidenceStatus: 'evidence_available',
      })
      return { excerpt1Id: excerpt1._id, excerpt2Id: excerpt2._id, claim1Id, claim2Id, support1Id, support2Id }
    })

    // Ordinary capabilities-off markUnavailable('policy_denied') on Source 1:
    await owner.mutation(api.learnV2Sources.markUnavailable, {
      sourceSnapshotId: src1.sourceSnapshotId,
      expectedRevision: src1.recordRevision,
      idempotencyKey: 'ordinary-policy-denied-1',
      reason: 'policy_denied',
    })
    await t.finishAllScheduledFunctions(vi.runAllTimers)

    const after = await t.run(async ctx => ({
      snap1: await ctx.db.get(src1.sourceSnapshotId),
      snap2: await ctx.db.get(src2.sourceSnapshotId),
      excerpt1: await ctx.db.get(lesson.excerpt1Id),
      excerpt2: await ctx.db.get(lesson.excerpt2Id),
      claim1: await ctx.db.get(lesson.claim1Id),
      claim2: await ctx.db.get(lesson.claim2Id),
      support1: await ctx.db.get(lesson.support1Id),
      support2: await ctx.db.get(lesson.support2Id),
    }))
    // First claim purged & first support unavailable:
    expect(after.claim1?.claim).toBe('[purged]')
    expect(after.support1?.evidenceStatus).toBe('evidence_unavailable')
    // Independent second claim and support MUST be preserved:
    expect(after.claim2?.claim).toBe('Independent claim supported by Source 2')
    expect(after.support2?.evidenceStatus).toBe('evidence_available')
    // Ordinary snapshot and excerpt MUST preserve rightsStatus='permitted' (exact base 75f1cb91 behavior):
    expect(after.snap1?.rightsStatus).toBe('permitted')
    expect(after.excerpt1?.rightsStatus).toBe('permitted')
    expect(after.snap2?.rightsStatus).toBe('permitted')
    expect(after.excerpt2?.rightsStatus).toBe('permitted')

    // Verified Phase G publisher withdrawal on Source 2 DOES set Source 2 to 'prohibited',
    // while keeping any independent live source's claim/support intact!
    const src3 = await acceptOrdinarySource('ord-3', 'https://ordinary.example.org/s3', '3'.repeat(64), 'Ordinary excerpt 3.')
    const claim3Ids = await t.run(async (ctx) => {
      const excerpt3 = (await ctx.db.query('learnSourceExcerpts')
        .withIndex('by_userId_and_sourceSnapshotId', q => q.eq('userId', identity.tokenIdentifier).eq('sourceSnapshotId', src3.sourceSnapshotId)).unique())!
      const claim2Doc = (await ctx.db.get(lesson.claim2Id))!
      const claim3Id = await ctx.db.insert('sessionContentClaims', {
        userId: identity.tokenIdentifier,
        sessionContentId: claim2Doc.sessionContentId,
        order: 2,
        claim: 'Independent claim supported by Source 3',
      })
      const support3Id = await ctx.db.insert('learnClaimSupports', {
        userId: identity.tokenIdentifier,
        sessionContentClaimId: claim3Id,
        sourceExcerptId: excerpt3._id,
        sourceSnapshotId: src3.sourceSnapshotId,
        entailment: 'entailed',
        conflictStatus: 'clear',
        evidenceStatus: 'evidence_available',
      })
      return { claim3Id, support3Id, excerpt3Id: excerpt3._id }
    })
    phaseGFlags.enabled = true
    await t.mutation(internal.learnPhaseGSearch.invalidateSharedPublicSourceRights, {
      urls: ['https://ordinary.example.org/s2'],
      reason: 'robots_denied',
      nowMs: Date.now(),
    })
    await t.finishAllScheduledFunctions(vi.runAllTimers)
    const afterWithdrawal = await t.run(async ctx => ({
      snap2: await ctx.db.get(src2.sourceSnapshotId),
      excerpt2: await ctx.db.get(lesson.excerpt2Id),
      claim2: await ctx.db.get(lesson.claim2Id),
      support2: await ctx.db.get(lesson.support2Id),
      snap3: await ctx.db.get(src3.sourceSnapshotId),
      excerpt3: await ctx.db.get(claim3Ids.excerpt3Id),
      claim3: await ctx.db.get(claim3Ids.claim3Id),
      support3: await ctx.db.get(claim3Ids.support3Id),
    }))
    expect(afterWithdrawal.snap2?.rightsStatus).toBe('prohibited')
    expect(afterWithdrawal.excerpt2?.rightsStatus).toBe('prohibited')
    expect(afterWithdrawal.claim2?.claim).toBe('[purged]')
    expect(afterWithdrawal.support2?.evidenceStatus).toBe('evidence_unavailable')
    expect(afterWithdrawal.snap3?.rightsStatus).toBe('permitted')
    expect(afterWithdrawal.excerpt3?.rightsStatus).toBe('permitted')
    expect(afterWithdrawal.claim3?.claim).toBe('Independent claim supported by Source 3')
    expect(afterWithdrawal.support3?.evidenceStatus).toBe('evidence_available')
  })

  test.each(['http_401', 'http_403', 'robots_denied', 'noarchive', 'unknown', 'http_503'] as const)(
    '#848 Fix #2: in-flight fetch lease survives mid-I/O markUnavailable + drained retention across rollback (%s)',
    async (signal) => {
      vi.useFakeTimers()
      vi.stubEnv('LEARN_V2_ENABLED', 'true')
      phaseGFlags.enabled = true
      const setupResult = await setup()
      const { t, owner } = setupResult
      const now = Date.now()
      const ownerBIdentity = { tokenIdentifier: 'https://auth.example.com|owner-b-fix2', name: 'Owner B' }
      const ownerB = t.withIdentity(ownerBIdentity)
      await ownerB.mutation(api.users.upsertUser, {})
      await t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: ownerBIdentity.tokenIdentifier, enabled: true })

      const targetUrl = `https://publisher.example.org/fix2-${signal}`
      const excerptB = `Verified Owner B excerpt for ${signal}.`
      const hashB = 'a'.repeat(64)

      // 1. Owner B receives a verified T1 folderless excerpt for targetUrl.
      const voidB = await ownerB.mutation(api.learnPhaseGEmptyKb.createOrResumeFolderlessVoid, {
        title: 'Quantum mechanics',
        familiarity: 'Heard the terms',
        focus: 'Wavefunctions',
      }) as { voidId: Id<'phaseGFolderlessVoids'>, revision: number }
      const storedShared = await t.mutation(internal.learnPhaseGSearch.storeVerifiedSharedPublicSource, {
        canonicalUrl: targetUrl,
        publicLocator: targetUrl,
        title: 'Quantum mechanics notes',
        attribution: 'Publisher',
        license: 'CC0-1.0',
        licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
        rightsProvenance: 'html_license',
        rightsPolicyVersion: 'learn-v2.rights.v2',
        contentHash: hashB,
        contentType: 'text/html',
        verifiedExcerpt: excerptB,
        nowMs: now,
      })
      if (!('grants' in storedShared)) throw new Error('Expected grants')
      const deliveredB = await ownerB.mutation(internal.learnPhaseGSearch.commitDiscoveryDeliveryAuthority, {
        tokenIdentifier: ownerBIdentity.tokenIdentifier,
        teachingScope: {
          kind: 'folderless_first_lesson',
          folderlessVoidId: voidB.voidId,
          expectedVoidRevision: voidB.revision,
        },
        acceptedSnapshotPins: [],
        idempotencyKey: `deliver-b-${signal}`,
        deliverHelp: true,
        folderlessDelivery: {
          stage: 'lesson',
          candidates: [{
            canonicalUrl: targetUrl,
            publicLocator: targetUrl,
            title: 'Quantum mechanics notes',
            attribution: 'Publisher',
            license: 'CC0-1.0',
            rightsStatus: 'permitted',
            rightsProvenance: 'html_license',
            rightsRevision: storedShared.rightsRevision,
            grants: storedShared.grants,
            verifiedContentHash: hashB,
            verifiedContentType: 'text/html',
            verifiedExcerpt: excerptB,
          }],
        },
        nowMs: now + 10,
      }) as { admitted: boolean, persistedFolderlessSources?: Array<{ sourceId: Id<'phaseGFolderlessSources'>, revision: number }> }
      expect(deliveredB.admitted).toBe(true)
      const sourceB = deliveredB.persistedFolderlessSources![0]!

      // 2. Owner A starts fetchSource -> mid-I/O markUnavailable(source_deleted) + drain ALL retention -> roll back Phase G!
      const registeredA = await register(setupResult, `reg-a-fix2-${signal}`, targetUrl)
      const actionCtx = {
        auth: { getUserIdentity: async () => identity },
        runQuery: (ref: Parameters<typeof owner.query>[0], args: Record<string, unknown>) => owner.query(ref, args as never),
        runMutation: (ref: Parameters<typeof owner.mutation>[0], args: Record<string, unknown>) => owner.mutation(ref, args as never),
      }
      const outcome = orchestrateSourceFetch(actionCtx as never, {
        sourceSnapshotId: registeredA.sourceSnapshotId,
        expectedRevision: 1,
        idempotencyKey: `fetch-a-fix2-${signal}`,
      }, async (_url, options) => {
        options?.onSourceUrl?.(targetUrl)
        await owner.mutation(api.learnV2Sources.markUnavailable, {
          sourceSnapshotId: registeredA.sourceSnapshotId,
          expectedRevision: 1,
          idempotencyKey: `remove-a-fix2-${signal}`,
          reason: 'source_deleted',
        })
        await t.finishAllScheduledFunctions(vi.runAllTimers)
        phaseGFlags.enabled = false
        if (signal === 'http_401' || signal === 'http_403') {
          throw new SafeFetchError('authentication_required', false, [targetUrl])
        }
        if (signal === 'robots_denied') {
          options?.onRobotsDenied?.(targetUrl)
          throw new SafeFetchError('robots_denied', false, [targetUrl])
        }
        if (signal === 'http_503') {
          throw new SafeFetchError('http_status', true, [targetUrl])
        }
        return {
          finalUrl: targetUrl,
          observedUrls: [targetUrl],
          publicLocator: targetUrl,
          contentHash: 'b'.repeat(64),
          contentType: 'text/html' as const,
          wireBytes: 128,
          decodedBytes: 128,
          excerpt: signal === 'noarchive' ? undefined : 'Unlicensed body.',
          trustClassification: 'untrusted_source_data' as const,
          rights: {
            status: signal === 'noarchive' ? 'prohibited' as const : 'unknown' as const,
            provenance: signal === 'noarchive' ? 'noarchive' as const : 'none' as const,
            policyVersion: 'learn-v2.rights.v2',
          },
          fetchPolicyVersion: 'learn-v2.fetch.v2',
        }
      })

      if (signal === 'http_503') {
        expect(await outcome).toMatchObject({ ok: false, retryable: true, reason: 'http_status', infrastructureFailure: true })
      }
      else {
        await expect(outcome).rejects.toThrow(/revision conflict|Invalid source transition|unavailable/iu)
      }

      // 3. Check Owner B's rollback personal export while Phase G is STILL OFF!
      let auth = await ownerB.mutation(api.dataExport.authorizePersonalExport, {})
      while (!auth.done) {
        auth = await ownerB.mutation(api.dataExport.authorizePersonalExport, {
          authorizationId: auth.authorizationId,
          cursor: auth.cursor ?? undefined,
        })
      }
      const exportedB = await ownerB.query(api.dataExport.getUserDataPage, {
        collection: 'phaseGFolderlessSources',
        paginationOpts: { numItems: 8, cursor: null },
        authorizationId: auth.authorizationId,
      })

      // 4. Re-enable Phase G and check Owner B's workspace read and T0 promotion!
      phaseGFlags.enabled = true
      const wsB = await ownerB.query(api.learnPhaseGEmptyKb.getFolderlessVoidWorkspace, {
        folderlessVoidId: voidB.voidId,
      }) as { workspace: { sources: Array<{ id: Id<'phaseGFolderlessSources'>, rightsStatus: string, verifiedExcerpt: string, revision: number }> } }
      const wsSourceB = wsB.workspace.sources.find(s => s.id === sourceB.sourceId)!

      if (signal === 'http_503') {
        expect(exportedB.page[0]).toMatchObject({ rightsStatus: 'permitted', verifiedExcerpt: excerptB })
        expect(wsSourceB).toMatchObject({ rightsStatus: 'permitted', verifiedExcerpt: excerptB })
        const promoted = await ownerB.mutation(api.learnPhaseGEmptyKb.promoteDiscoveredSourceToT0, {
          folderlessVoidId: voidB.voidId,
          sourceId: sourceB.sourceId,
          expectedSourceRevision: wsSourceB.revision,
        }) as { promoted: boolean }
        expect(promoted.promoted).toBe(true)
      }
      else {
        expect(exportedB.page[0]).toMatchObject({ rightsStatus: 'prohibited', hasEntailmentVerifiedT0Block: false })
        expect(JSON.stringify(exportedB)).not.toContain(excerptB)
        expect(wsSourceB).toMatchObject({ rightsStatus: 'prohibited', verifiedExcerpt: '' })
        await expect(ownerB.mutation(api.learnPhaseGEmptyKb.promoteDiscoveredSourceToT0, {
          folderlessVoidId: voidB.voidId,
          sourceId: sourceB.sourceId,
          expectedSourceRevision: wsSourceB.revision,
        })).rejects.toThrow(/prohibited/u)
      }
    },
  )

  test.each(['changed_bytes', 'license_cc0_to_pdm'] as const)(
    '#848 Fix #3: concurrent candidate removal still commits permitted publisher correction (%s) while keeping removed candidate rejected',
    async (kind) => {
      vi.useFakeTimers()
      vi.stubEnv('LEARN_V2_ENABLED', 'true')
      phaseGFlags.enabled = true
      const setupResult = await setup()
      const { t, owner } = setupResult
      const now = Date.now()
      const ownerBIdentity = { tokenIdentifier: `https://auth.example.com|owner-b-fix3-${kind}`, name: 'Owner B' }
      const ownerB = t.withIdentity(ownerBIdentity)
      await ownerB.mutation(api.users.upsertUser, {})
      await t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: ownerBIdentity.tokenIdentifier, enabled: true })

      const targetUrl = `https://publisher.example.org/fix3-${kind}`
      const h1 = 'a'.repeat(64)
      const h2 = 'b'.repeat(64)
      const excerptB = `Superseded Owner B excerpt (${kind}).`

      // 1. Owner B receives T1 excerpt with H1 / CC0-1.0.
      const voidB = await ownerB.mutation(api.learnPhaseGEmptyKb.createOrResumeFolderlessVoid, {
        title: 'Linear algebra',
        familiarity: 'Heard the terms',
        focus: 'Eigenvalues',
      }) as { voidId: Id<'phaseGFolderlessVoids'>, revision: number }
      const storedShared = await t.mutation(internal.learnPhaseGSearch.storeVerifiedSharedPublicSource, {
        canonicalUrl: targetUrl,
        publicLocator: targetUrl,
        title: 'Linear algebra notes',
        attribution: 'Publisher',
        license: 'CC0-1.0',
        licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
        rightsProvenance: 'html_license',
        rightsPolicyVersion: 'learn-v2.rights.v2',
        contentHash: h1,
        contentType: 'text/html',
        verifiedExcerpt: excerptB,
        nowMs: now,
      })
      if (!('grants' in storedShared)) throw new Error('Expected grants')
      const deliveredB = await ownerB.mutation(internal.learnPhaseGSearch.commitDiscoveryDeliveryAuthority, {
        tokenIdentifier: ownerBIdentity.tokenIdentifier,
        teachingScope: {
          kind: 'folderless_first_lesson',
          folderlessVoidId: voidB.voidId,
          expectedVoidRevision: voidB.revision,
        },
        acceptedSnapshotPins: [],
        idempotencyKey: `deliver-b-fix3-${kind}`,
        deliverHelp: true,
        folderlessDelivery: {
          stage: 'lesson',
          candidates: [{
            canonicalUrl: targetUrl,
            publicLocator: targetUrl,
            title: 'Linear algebra notes',
            attribution: 'Publisher',
            license: 'CC0-1.0',
            rightsStatus: 'permitted',
            rightsProvenance: 'html_license',
            rightsRevision: storedShared.rightsRevision,
            grants: storedShared.grants,
            verifiedContentHash: h1,
            verifiedContentType: 'text/html',
            verifiedExcerpt: excerptB,
          }],
        },
        nowMs: now + 10,
      }) as { admitted: boolean, persistedFolderlessSources?: Array<{ sourceId: Id<'phaseGFolderlessSources'>, revision: number }> }
      expect(deliveredB.admitted).toBe(true)
      const sourceB = deliveredB.persistedFolderlessSources![0]!

      // 2. Owner A starts fetchSource -> removes candidate mid-fetch -> publisher returns permitted correction!
      const registeredA = await register(setupResult, `reg-a-fix3-${kind}`, targetUrl)
      const actionCtx = {
        auth: { getUserIdentity: async () => identity },
        runQuery: (ref: Parameters<typeof owner.query>[0], args: Record<string, unknown>) => owner.query(ref, args as never),
        runMutation: (ref: Parameters<typeof owner.mutation>[0], args: Record<string, unknown>) => owner.mutation(ref, args as never),
      }
      await expect(orchestrateSourceFetch(actionCtx as never, {
        sourceSnapshotId: registeredA.sourceSnapshotId,
        expectedRevision: 1,
        idempotencyKey: `fetch-a-fix3-${kind}`,
      }, async (_url, options) => {
        options?.onSourceUrl?.(targetUrl)
        await owner.mutation(api.learnV2Sources.markUnavailable, {
          sourceSnapshotId: registeredA.sourceSnapshotId,
          expectedRevision: 1,
          idempotencyKey: `remove-a-fix3-${kind}`,
          reason: 'source_deleted',
        })
        await t.finishAllScheduledFunctions(vi.runAllTimers)
        return {
          finalUrl: targetUrl,
          observedUrls: [targetUrl],
          publicLocator: targetUrl,
          license: kind === 'license_cc0_to_pdm' ? 'PDM-1.0' : 'CC0-1.0',
          licenseUrl: kind === 'license_cc0_to_pdm'
            ? 'https://creativecommons.org/publicdomain/mark/1.0/'
            : 'https://creativecommons.org/publicdomain/zero/1.0/',
          contentHash: kind === 'changed_bytes' ? h2 : h1,
          contentType: 'text/html' as const,
          wireBytes: 256,
          decodedBytes: 256,
          excerpt: 'Corrected publisher excerpt.',
          trustClassification: 'untrusted_source_data' as const,
          rights: {
            status: 'permitted' as const,
            provenance: 'html_license' as const,
            policyVersion: 'learn-v2.rights.v2',
          },
          fetchPolicyVersion: 'learn-v2.fetch.v2',
        }
      })).rejects.toThrow(/revision conflict|Invalid source transition|unavailable/iu)

      // Owner A's removed candidate MUST stay unavailable (never restored)!
      const snapA = await t.run(ctx => ctx.db.get(registeredA.sourceSnapshotId))
      expect(snapA).toMatchObject({ status: 'unavailable', effectiveStatus: 'unavailable' })

      // Owner B's superseded excerpt MUST be suppressed across workspace, T0 promotion, AND personal export!
      const wsB = await ownerB.query(api.learnPhaseGEmptyKb.getFolderlessVoidWorkspace, {
        folderlessVoidId: voidB.voidId,
      }) as { workspace: { sources: Array<{ id: Id<'phaseGFolderlessSources'>, rightsStatus: string, verifiedExcerpt: string, revision: number }> } }
      const wsSourceB = wsB.workspace.sources.find(s => s.id === sourceB.sourceId)!
      expect(wsSourceB).toMatchObject({ rightsStatus: 'prohibited', verifiedExcerpt: '' })
      await expect(ownerB.mutation(api.learnPhaseGEmptyKb.promoteDiscoveredSourceToT0, {
        folderlessVoidId: voidB.voidId,
        sourceId: sourceB.sourceId,
        expectedSourceRevision: wsSourceB.revision,
      })).rejects.toThrow(/prohibited/u)

      let auth = await ownerB.mutation(api.dataExport.authorizePersonalExport, {})
      while (!auth.done) {
        auth = await ownerB.mutation(api.dataExport.authorizePersonalExport, {
          authorizationId: auth.authorizationId,
          cursor: auth.cursor ?? undefined,
        })
      }
      const exportedB = await ownerB.query(api.dataExport.getUserDataPage, {
        collection: 'phaseGFolderlessSources',
        paginationOpts: { numItems: 8, cursor: null },
        authorizationId: auth.authorizationId,
      })
      expect(exportedB.page[0]).toMatchObject({ rightsStatus: 'prohibited', hasEntailmentVerifiedT0Block: false })
      expect(JSON.stringify(exportedB)).not.toContain(excerptB)
    },
  )

  test('#848 Fix #4: unrelated withdrawal sweep never patches unrelated ordinary off-mode web snapshots and preserves exact base getSource/listSources cost', async () => {
    vi.useFakeTimers()
    vi.stubEnv('LEARN_V2_ENABLED', 'true')
    phaseGFlags.enabled = false
    const setupResult = await setup()
    const { t, owner, learningVoidId } = setupResult

    // 1. Create an ordinary off-mode permitted web source.
    const ordinaryUrl = 'https://ordinary-parity.example.org/article'
    const registered = await register(setupResult, 'fix4-ordinary', ordinaryUrl)
    const adm = await t.mutation(internal.learnV2Sources.replayOrAcquireFetch, {
      tokenIdentifier: identity.tokenIdentifier,
      sourceSnapshotId: registered.sourceSnapshotId,
      expectedRevision: 1,
      idempotencyKey: 'fix4-ordinary-fetch',
    })
    if (adm.kind !== 'acquired') throw new Error('Expected acquired lease')
    await t.mutation(internal.learnV2Sources.commitFetchResult, {
      tokenIdentifier: identity.tokenIdentifier,
      sourceSnapshotId: registered.sourceSnapshotId,
      expectedRevision: 1,
      idempotencyKey: 'fix4-ordinary-fetch',
      leaseId: adm.leaseId,
      leaseToken: adm.leaseToken,
      requestFingerprint: adm.requestFingerprint,
      result: {
        kind: 'success',
        finalUrl: ordinaryUrl,
        publicLocator: ordinaryUrl,
        contentHash: 'd'.repeat(64),
        contentType: 'text/html',
        wireBytes: 256,
        decodedBytes: 256,
        rightsStatus: 'permitted',
        rightsProvenance: 'html_license',
        rightsPolicyVersion: 'learn-v2.rights.v2',
        fetchPolicyVersion: 'learn-v2.fetch.v2',
        trustClassification: 'untrusted_source_data',
        excerpt: 'Ordinary off-mode excerpt.',
      },
    })

    const measureOrdinaryReads = async () => {
      const got = await owner.query(async (ctx) => {
        const res = await ctx.runQuery(api.learnV2Sources.getSource, { sourceSnapshotId: registered.sourceSnapshotId })
        const m = await ctx.meta.getTransactionMetrics()
        return { res, cost: [m.databaseQueries.used, m.documentsRead.used, m.bytesRead.used] }
      })
      const listed = await owner.query(async (ctx) => {
        const res = await ctx.runQuery(api.learnV2Sources.listSources, { learningVoidId, paginationOpts: { cursor: null, numItems: 8 } })
        const m = await ctx.meta.getTransactionMetrics()
        return { res, cost: [m.databaseQueries.used, m.documentsRead.used, m.bytesRead.used] }
      })
      return { got, listed }
    }
    const baseline = await measureOrdinaryReads()

    // 2. Run unrelated owner's publisher robots_denied withdrawal (both direct enabled & rollback via pre-rollback lease).
    const otherOwnerIdentity = { tokenIdentifier: 'https://auth.example.com|other-owner-fix4', name: 'Other Owner' }
    const otherOwner = t.withIdentity(otherOwnerIdentity)
    await otherOwner.mutation(api.users.upsertUser, {})
    await t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: otherOwnerIdentity.tokenIdentifier, enabled: true })
    const otherFolderId = await otherOwner.mutation(api.folders.createFolder, { name: 'Other folder' })
    const otherVoidId = await t.run(ctx => ctx.db.insert('learningVoids', {
      userId: otherOwnerIdentity.tokenIdentifier,
      folderId: otherFolderId,
      title: 'Other Void',
      status: 'draft',
      revision: 1,
      createdAt: 1,
      updatedAt: 1,
    }))
    const otherBpRevId = await t.run(async (ctx) => {
      const bpId = await ctx.db.insert('learnBlueprints', { userId: otherOwnerIdentity.tokenIdentifier, learningVoidId: otherVoidId, revision: 1, createdAt: 1 })
      return await ctx.db.insert('learnBlueprintRevisions', { userId: otherOwnerIdentity.tokenIdentifier, blueprintId: bpId, learningVoidId: otherVoidId, revision: 1, recordRevision: 1, status: 'draft', createdAt: 1, updatedAt: 1 })
    })
    const otherReg = await otherOwner.mutation(api.learnV2Sources.registerCandidate, {
      learningVoidId: otherVoidId,
      blueprintRevisionId: otherBpRevId,
      url: 'https://unrelated-withdrawn.example.org/page',
      expectedVoidRevision: 1,
      expectedBlueprintRecordRevision: 1,
      idempotencyKey: 'fix4-other-reg',
    })

    // Direct invalidation while enabled (never patches unrelated ordinary snapshots!):
    phaseGFlags.enabled = true
    await t.mutation(internal.learnPhaseGSearch.invalidateSharedPublicSourceRights, {
      urls: ['https://unrelated-direct.example.org/page'],
      reason: 'robots_denied',
      nowMs: Date.now(),
    })
    await t.finishAllScheduledFunctions(vi.runAllTimers)

    // Rollback invalidation via pre-rollback lease: acquire lease while enabled (which
    // backfills pre-existing ordinary snapshot), then create a fresh off-mode ordinary
    // snapshot after rollback to verify rollback sweeps NEVER patch off-mode ordinary rows
    // and preserve exact +0 base read cost!
    const otherLease = await t.mutation(internal.learnV2Sources.replayOrAcquireFetch, {
      tokenIdentifier: otherOwnerIdentity.tokenIdentifier,
      sourceSnapshotId: otherReg.sourceSnapshotId,
      expectedRevision: 1,
      idempotencyKey: 'fix4-other-fetch',
    })
    if (otherLease.kind !== 'acquired') throw new Error('Expected other lease')
    phaseGFlags.enabled = false

    const offModeUrl = 'https://ordinary-post-rollback.example.org/article'
    const offModeReg = await register(setupResult, 'fix4-ordinary-off', offModeUrl)
    const offModeAdm = await t.mutation(internal.learnV2Sources.replayOrAcquireFetch, {
      tokenIdentifier: identity.tokenIdentifier,
      sourceSnapshotId: offModeReg.sourceSnapshotId,
      expectedRevision: 1,
      idempotencyKey: 'fix4-ordinary-off-fetch',
    })
    if (offModeAdm.kind !== 'acquired') throw new Error('Expected off-mode lease')
    await t.mutation(internal.learnV2Sources.commitFetchResult, {
      tokenIdentifier: identity.tokenIdentifier,
      sourceSnapshotId: offModeReg.sourceSnapshotId,
      expectedRevision: 1,
      idempotencyKey: 'fix4-ordinary-off-fetch',
      leaseId: offModeAdm.leaseId,
      leaseToken: offModeAdm.leaseToken,
      requestFingerprint: offModeAdm.requestFingerprint,
      result: {
        kind: 'success',
        finalUrl: offModeUrl,
        publicLocator: offModeUrl,
        contentHash: 'e'.repeat(64),
        contentType: 'text/html',
        wireBytes: 256,
        decodedBytes: 256,
        rightsStatus: 'permitted',
        rightsProvenance: 'html_license',
        rightsPolicyVersion: 'learn-v2.rights.v2',
        fetchPolicyVersion: 'learn-v2.fetch.v2',
        trustClassification: 'untrusted_source_data',
        excerpt: 'Ordinary off-mode post-rollback excerpt.',
      },
    })
    const measureOffMode = () => owner.query(async (ctx) => {
      const res = await ctx.runQuery(api.learnV2Sources.getSource, { sourceSnapshotId: offModeReg.sourceSnapshotId })
      const m = await ctx.meta.getTransactionMetrics()
      return { res, cost: [m.databaseQueries.used, m.documentsRead.used, m.bytesRead.used] }
    })
    const offModeBaseline = await measureOffMode()

    await t.mutation(internal.learnPhaseGSearch.invalidateSharedPublicSourceRights, {
      urls: ['https://unrelated-withdrawn.example.org/page'],
      tokenIdentifier: otherOwnerIdentity.tokenIdentifier,
      fetchLeaseId: otherLease.leaseId,
      fetchLeaseToken: otherLease.leaseToken,
      reason: 'robots_denied',
      nowMs: Date.now(),
    })
    await t.finishAllScheduledFunctions(vi.runAllTimers)

    // 3. Assert rollback-transition snapshot created while otherLease was active
    //    carries rollback-transition provenance (zero-cap A1 protection), stays 100%
    //    permitted and untouched by the unrelated sweep, AND once otherLease completes,
    //    steady-state off-mode snapshots carry ZERO Phase G metadata and exact +0 base read cost!
    const preActivationSnapAfter = await t.run(ctx => ctx.db.get(registered.sourceSnapshotId))
    expect(preActivationSnapAfter?.rightsStatus).toBe('permitted')
    expect(preActivationSnapAfter?.publicAccess?.backfilled).toBe(true)

    const offModeSnapAfter = await t.run(ctx => ctx.db.get(offModeReg.sourceSnapshotId))
    expect(offModeSnapAfter?.rightsStatus).toBe('permitted')
    expect(offModeSnapAfter?.publicAccess?.backfilled).toBe(true)

    const offModeAfter = await measureOffMode()
    expect(offModeAfter.cost).toEqual(offModeBaseline.cost)
    expect(offModeAfter.res).toEqual(offModeBaseline.res)

    // Release the pre-rollback Phase G lease -> steady-state off-mode resumes immediately!
    await t.mutation(internal.learnV2Sources.releaseFetchLease, {
      tokenIdentifier: otherOwnerIdentity.tokenIdentifier,
      leaseId: otherLease.leaseId,
      leaseToken: otherLease.leaseToken,
    })
    const steadyUrl = 'https://ordinary-steady-post-rollback.example.org/article'
    const steadyReg = await register(setupResult, 'fix4-steady-off', steadyUrl)
    const steadyAdm = await t.mutation(internal.learnV2Sources.replayOrAcquireFetch, {
      tokenIdentifier: identity.tokenIdentifier,
      sourceSnapshotId: steadyReg.sourceSnapshotId,
      expectedRevision: 1,
      idempotencyKey: 'fix4-steady-off-fetch',
    })
    if (steadyAdm.kind !== 'acquired') throw new Error('Expected steady off-mode lease')
    await t.mutation(internal.learnV2Sources.commitFetchResult, {
      tokenIdentifier: identity.tokenIdentifier,
      sourceSnapshotId: steadyReg.sourceSnapshotId,
      expectedRevision: 1,
      idempotencyKey: 'fix4-steady-off-fetch',
      leaseId: steadyAdm.leaseId,
      leaseToken: steadyAdm.leaseToken,
      requestFingerprint: steadyAdm.requestFingerprint,
      result: {
        kind: 'success',
        finalUrl: steadyUrl,
        publicLocator: steadyUrl,
        contentHash: 'f'.repeat(64),
        contentType: 'text/html',
        wireBytes: 256,
        decodedBytes: 256,
        rightsStatus: 'permitted',
        rightsProvenance: 'html_license',
        rightsPolicyVersion: 'learn-v2.rights.v2',
        fetchPolicyVersion: 'learn-v2.fetch.v2',
        trustClassification: 'untrusted_source_data',
        excerpt: 'Steady off-mode post-rollback excerpt.',
      },
    })
    const steadySnapAfter = await t.run(ctx => ctx.db.get(steadyReg.sourceSnapshotId))
    expect(steadySnapAfter?.publicAccess).toBeUndefined()
    expect(steadySnapAfter?.publicRightsKey).toBeUndefined()
    expect(steadySnapAfter?.publicRightsRevision).toBeUndefined()
    expect(steadySnapAfter?.hasRedirectHops).toBeUndefined()
    const steadyMeasured = await owner.query(async (ctx) => {
      const res = await ctx.runQuery(api.learnV2Sources.getSource, { sourceSnapshotId: steadyReg.sourceSnapshotId })
      const m = await ctx.meta.getTransactionMetrics()
      return { res, cost: [m.databaseQueries.used, m.documentsRead.used, m.bytesRead.used] }
    })
    expect(steadyMeasured.cost[0]).toBe(baseline.got.cost[0])
  })

  test.each(['changed_bytes_h2_then_h1', 'license_pdm_then_cc0'] as const)(
    '#848 Fix #5: empty-authority rollback rejects late conflicting overlapping observation (%s) while keeping non-Phase-G off-mode at +0 shared rows',
    async (kind) => {
      vi.stubEnv('LEARN_V2_ENABLED', 'true')
      phaseGFlags.enabled = true
      const setupResult = await setup()
      const { t } = setupResult

      // Verify canonical authority starts completely empty.
      expect(await t.run(ctx => ctx.db.query('phaseGSharedPublicSources').collect())).toEqual([])

      const targetUrl = `https://empty-rollback.example.org/${kind}`
      const reg1 = await register(setupResult, `fix5-reg1-${kind}`, targetUrl)
      const reg2 = await register(setupResult, `fix5-reg2-${kind}`, targetUrl)

      // Acquire two overlapping pre-rollback Phase G leases (both get observationVersion: 0).
      const lease1 = await t.mutation(internal.learnV2Sources.replayOrAcquireFetch, {
        tokenIdentifier: identity.tokenIdentifier,
        sourceSnapshotId: reg1.sourceSnapshotId,
        expectedRevision: 1,
        idempotencyKey: `fix5-fetch1-${kind}`,
      })
      const lease2 = await t.mutation(internal.learnV2Sources.replayOrAcquireFetch, {
        tokenIdentifier: identity.tokenIdentifier,
        sourceSnapshotId: reg2.sourceSnapshotId,
        expectedRevision: 1,
        idempotencyKey: `fix5-fetch2-${kind}`,
      })
      if (lease1.kind !== 'acquired' || lease2.kind !== 'acquired') throw new Error('Expected both leases')
      expect(lease1.observationVersion).toBe(0)
      expect(lease2.observationVersion).toBe(0)

      // Roll back ALL Phase G capabilities!
      phaseGFlags.enabled = false

      const h1 = '1'.repeat(64)
      const h2 = '2'.repeat(64)

      // Lease 2 commits FIRST with H2 (or PDM-1.0).
      const firstCommit = await t.mutation(internal.learnV2Sources.commitFetchResult, {
        tokenIdentifier: identity.tokenIdentifier,
        sourceSnapshotId: reg2.sourceSnapshotId,
        expectedRevision: 1,
        idempotencyKey: `fix5-fetch2-${kind}`,
        leaseId: lease2.leaseId,
        leaseToken: lease2.leaseToken,
        requestFingerprint: lease2.requestFingerprint,
        result: {
          kind: 'success',
          finalUrl: targetUrl,
          publicLocator: targetUrl,
          license: kind === 'license_pdm_then_cc0' ? 'PDM-1.0' : 'CC0-1.0',
          licenseUrl: kind === 'license_pdm_then_cc0'
            ? 'https://creativecommons.org/publicdomain/mark/1.0/'
            : 'https://creativecommons.org/publicdomain/zero/1.0/',
          contentHash: kind === 'changed_bytes_h2_then_h1' ? h2 : h1,
          contentType: 'text/html',
          wireBytes: 256,
          decodedBytes: 256,
          rightsStatus: 'permitted',
          rightsProvenance: 'html_license',
          rightsPolicyVersion: 'learn-v2.rights.v2',
          fetchPolicyVersion: 'learn-v2.fetch.v2',
          trustClassification: 'untrusted_source_data',
          excerpt: 'Newer publisher observation.',
        },
      })
      expect(firstCommit.status).toBe('fetched')

      // Late Lease 1 commits SECOND with conflicting H1 (or CC0-1.0) -> MUST be rejected!
      await expect(t.mutation(internal.learnV2Sources.commitFetchResult, {
        tokenIdentifier: identity.tokenIdentifier,
        sourceSnapshotId: reg1.sourceSnapshotId,
        expectedRevision: 1,
        idempotencyKey: `fix5-fetch1-${kind}`,
        leaseId: lease1.leaseId,
        leaseToken: lease1.leaseToken,
        requestFingerprint: lease1.requestFingerprint,
        result: {
          kind: 'success',
          finalUrl: targetUrl,
          publicLocator: targetUrl,
          license: 'CC0-1.0',
          licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
          contentHash: h1,
          contentType: 'text/html',
          wireBytes: 256,
          decodedBytes: 256,
          rightsStatus: 'permitted',
          rightsProvenance: 'html_license',
          rightsPolicyVersion: 'learn-v2.rights.v2',
          fetchPolicyVersion: 'learn-v2.fetch.v2',
          trustClassification: 'untrusted_source_data',
          excerpt: 'Late superseded observation.',
        },
      })).rejects.toThrow(/Source evidence unavailable/u)

      // Ordinary off-mode fetch (no Phase G lease) writes +0 shared rows!
      const sharedBeforeOrdinary = (await t.run(ctx => ctx.db.query('phaseGSharedPublicSources').collect())).length
      const ordinaryUrl = `https://ordinary-after-rollback.example.org/${kind}`
      const regOrd = await register(setupResult, `fix5-ord-${kind}`, ordinaryUrl)
      const leaseOrd = await t.mutation(internal.learnV2Sources.replayOrAcquireFetch, {
        tokenIdentifier: identity.tokenIdentifier,
        sourceSnapshotId: regOrd.sourceSnapshotId,
        expectedRevision: 1,
        idempotencyKey: `fix5-ord-fetch-${kind}`,
      })
      if (leaseOrd.kind !== 'acquired') throw new Error('Expected ordinary lease')
      expect('observationVersion' in leaseOrd).toBe(false)
      await t.mutation(internal.learnV2Sources.commitFetchResult, {
        tokenIdentifier: identity.tokenIdentifier,
        sourceSnapshotId: regOrd.sourceSnapshotId,
        expectedRevision: 1,
        idempotencyKey: `fix5-ord-fetch-${kind}`,
        leaseId: leaseOrd.leaseId,
        leaseToken: leaseOrd.leaseToken,
        requestFingerprint: leaseOrd.requestFingerprint,
        result: {
          kind: 'success',
          finalUrl: ordinaryUrl,
          publicLocator: ordinaryUrl,
          contentHash: '9'.repeat(64),
          contentType: 'text/html',
          wireBytes: 128,
          decodedBytes: 128,
          rightsStatus: 'permitted',
          rightsProvenance: 'html_license',
          rightsPolicyVersion: 'learn-v2.rights.v2',
          fetchPolicyVersion: 'learn-v2.fetch.v2',
          trustClassification: 'untrusted_source_data',
          excerpt: 'Ordinary off-mode fetch.',
        },
      })
      const sharedAfterOrdinary = (await t.run(ctx => ctx.db.query('phaseGSharedPublicSources').collect())).length
      expect(sharedAfterOrdinary).toBe(sharedBeforeOrdinary)
    },
  )

  test('#848 Fix #6: unknown-rights Phase G fetch remains un-acceptable and withholds hash/locator after capability rollback', async () => {
    vi.stubEnv('LEARN_V2_ENABLED', 'true')
    phaseGFlags.enabled = true
    const setupResult = await setup()
    const { t, owner, blueprintRevisionId } = setupResult

    const targetUrl = 'https://unknown-rights.example.org/lesson'
    const registered = await register(setupResult, 'fix6-unknown', targetUrl)
    const admission = await t.mutation(internal.learnV2Sources.replayOrAcquireFetch, {
      tokenIdentifier: identity.tokenIdentifier,
      sourceSnapshotId: registered.sourceSnapshotId,
      expectedRevision: 1,
      idempotencyKey: 'fix6-unknown-fetch',
    })
    if (admission.kind !== 'acquired') throw new Error('Expected acquired lease')

    const committed = await t.mutation(internal.learnV2Sources.commitFetchResult, {
      tokenIdentifier: identity.tokenIdentifier,
      sourceSnapshotId: registered.sourceSnapshotId,
      expectedRevision: 1,
      idempotencyKey: 'fix6-unknown-fetch',
      leaseId: admission.leaseId,
      leaseToken: admission.leaseToken,
      requestFingerprint: admission.requestFingerprint,
      result: {
        kind: 'success',
        finalUrl: targetUrl,
        observedUrls: [targetUrl],
        publicLocator: targetUrl,
        contentHash: 'c'.repeat(64),
        contentType: 'text/html',
        wireBytes: 256,
        decodedBytes: 256,
        rightsStatus: 'unknown',
        rightsProvenance: 'none',
        rightsPolicyVersion: 'learn-v2.rights.v2',
        fetchPolicyVersion: 'learn-v2.fetch.v2',
        trustClassification: 'untrusted_source_data',
      },
    })
    const evaluated = await owner.mutation(api.learnV2Sources.prepareFetchedSourceForReview, {
      sourceSnapshotId: registered.sourceSnapshotId,
      expectedRevision: committed.recordRevision,
      idempotencyKey: 'fix6-unknown-eval',
    })

    // Snapshot persists non-sensitive Phase G denial marker (`publicRightsKey: 'denied'`).
    const rawSnapshot = await t.run(ctx => ctx.db.get(registered.sourceSnapshotId))
    expect(rawSnapshot?.publicRightsKey).toBe('denied')

    // Roll back ALL Phase G capabilities!
    phaseGFlags.enabled = false

    const got = await owner.query(api.learnV2Sources.getSource, { sourceSnapshotId: registered.sourceSnapshotId })
    expect(got?.contentHash).toBeUndefined()
    expect(got?.publicLocator).toBeUndefined()

    const listed = await owner.query(api.learnV2Sources.listSources, {
      learningVoidId: setupResult.learningVoidId,
      status: 'evaluated',
      paginationOpts: { cursor: null, numItems: 8 },
    })
    const listedRow = listed.page.find(row => row._id === registered.sourceSnapshotId)
    expect(listedRow?.contentHash).toBeUndefined()
    expect(listedRow?.publicLocator).toBeUndefined()

    const review = await owner.query(api.learnV2Sources.listSourceReview, {
      blueprintRevisionId,
      paginationOpts: { cursor: null, numItems: 8 },
    })
    const reviewRow = review.page.find(row => row._id === registered.sourceSnapshotId)
    expect(reviewRow?.contentHash).toBeUndefined()
    expect(reviewRow?.publicLocator).toBeUndefined()
    expect(reviewRow?.rights.access).toBe('evidence_unavailable')

    await expect(owner.mutation(api.learnV2Sources.acceptSource, {
      sourceSnapshotId: registered.sourceSnapshotId,
      expectedRevision: evaluated.recordRevision,
      idempotencyKey: 'fix6-unknown-accept-rollback',
    })).rejects.toThrow(/cannot be accepted/u)
  })

  test('#848 Fix #7: invalid, mismatched-owner, or expired fetch leases fail closed on invalidateSharedPublicSourceRights even while enabled', async () => {
    vi.stubEnv('LEARN_V2_ENABLED', 'true')
    phaseGFlags.enabled = true
    const setupResult = await setup()
    const { t } = setupResult
    const now = Date.now()
    const targetUrl = 'https://lease-auth.example.org/protected-article'

    await t.mutation(internal.learnPhaseGSearch.storeVerifiedSharedPublicSource, {
      canonicalUrl: targetUrl,
      publicLocator: targetUrl,
      title: 'Protected article',
      attribution: 'Publisher',
      rightsProvenance: 'html_license',
      contentHash: 'f'.repeat(64),
      contentType: 'text/html',
      verifiedExcerpt: 'Permitted verified excerpt.',
      nowMs: now,
    })

    const registered = await register(setupResult, 'fix7-reg', targetUrl)
    const admission = await t.mutation(internal.learnV2Sources.replayOrAcquireFetch, {
      tokenIdentifier: identity.tokenIdentifier,
      sourceSnapshotId: registered.sourceSnapshotId,
      expectedRevision: 1,
      idempotencyKey: 'fix7-fetch',
    })
    if (admission.kind !== 'acquired') throw new Error('Expected acquired lease')
    const leaseDoc = (await t.run(ctx => ctx.db.get(admission.leaseId)))!

    // 1. Wrong lease token while Phase G is ENABLED -> rejected, canonical grant intact!
    const wrongToken = await t.mutation(internal.learnPhaseGSearch.invalidateSharedPublicSourceRights, {
      urls: [targetUrl],
      tokenIdentifier: identity.tokenIdentifier,
      fetchLeaseId: admission.leaseId,
      fetchLeaseToken: 'wrong-lease-token',
      reason: 'robots_denied',
      nowMs: now + 10,
    })
    expect(wrongToken).toEqual({ kind: 'rejected', invalidatedShared: 0, invalidatedOwnerSources: 0 })

    // 2. Mismatched owner while Phase G is ENABLED -> rejected, canonical grant intact!
    const wrongOwner = await t.mutation(internal.learnPhaseGSearch.invalidateSharedPublicSourceRights, {
      urls: [targetUrl],
      tokenIdentifier: 'https://auth.example.com|different-owner',
      fetchLeaseId: admission.leaseId,
      fetchLeaseToken: admission.leaseToken,
      reason: 'robots_denied',
      nowMs: now + 10,
    })
    expect(wrongOwner).toEqual({ kind: 'rejected', invalidatedShared: 0, invalidatedOwnerSources: 0 })

    // 3. Expired lease while Phase G is ENABLED -> rejected, canonical grant intact!
    const expired = await t.mutation(internal.learnPhaseGSearch.invalidateSharedPublicSourceRights, {
      urls: [targetUrl],
      tokenIdentifier: identity.tokenIdentifier,
      fetchLeaseId: admission.leaseId,
      fetchLeaseToken: admission.leaseToken,
      reason: 'robots_denied',
      nowMs: leaseDoc.expiresAt + 1,
    })
    expect(expired).toEqual({ kind: 'rejected', invalidatedShared: 0, invalidatedOwnerSources: 0 })

    const { readAuthority } = await import('./lib/learnPhaseGSourceAuthority')
    const authAfterRejected = await t.run(ctx => readAuthority(ctx, targetUrl))
    expect(authAfterRejected?.denied).toBe(false)
    expect(authAfterRejected?.revision).toBe(0)

    // 4. Valid lease succeeds cleanly!
    const valid = await t.mutation(internal.learnPhaseGSearch.invalidateSharedPublicSourceRights, {
      urls: [targetUrl],
      tokenIdentifier: identity.tokenIdentifier,
      fetchLeaseId: admission.leaseId,
      fetchLeaseToken: admission.leaseToken,
      reason: 'robots_denied',
      nowMs: now + 10,
    })
    expect(valid.kind).toBe('invalidated')
    const authAfterValid = await t.run(ctx => readAuthority(ctx, targetUrl))
    expect(authAfterValid?.denied).toBe(true)
    expect(authAfterValid?.revision).toBe(1)
  })

  test.each(['changed_bytes_h2_then_h1', 'license_pdm_then_cc0'] as const)(
    '#848 R2 A1: concurrent candidate removal + retention drain + rollback on empty authority still fences late conflicting observation (%s)',
    async (kind) => {
      vi.useFakeTimers()
      vi.stubEnv('LEARN_V2_ENABLED', 'true')
      phaseGFlags.enabled = true
      const setupResult = await setup()
      const { t, owner } = setupResult

      // Second independent owner in the same workspace.
      const owner2Identity = { tokenIdentifier: `https://auth.example.com|a1-owner2-${kind}`, name: 'Owner 2' }
      const owner2 = t.withIdentity(owner2Identity)
      await owner2.mutation(api.users.upsertUser, {})
      await t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: owner2Identity.tokenIdentifier, enabled: true })
      const folder2Id = await owner2.mutation(api.folders.createFolder, { name: 'Owner 2 folder' })
      const void2Id = await t.run(ctx => ctx.db.insert('learningVoids', {
        userId: owner2Identity.tokenIdentifier,
        folderId: folder2Id,
        title: 'Owner 2 Void',
        status: 'draft',
        revision: 1,
        createdAt: 1,
        updatedAt: 1,
      }))
      const bpRev2Id = await t.run(async (ctx) => {
        const bpId = await ctx.db.insert('learnBlueprints', { userId: owner2Identity.tokenIdentifier, learningVoidId: void2Id, revision: 1, createdAt: 1 })
        return await ctx.db.insert('learnBlueprintRevisions', { userId: owner2Identity.tokenIdentifier, blueprintId: bpId, learningVoidId: void2Id, revision: 1, recordRevision: 1, status: 'draft', createdAt: 1, updatedAt: 1 })
      })

      // Canonical authority starts completely empty.
      expect(await t.run(ctx => ctx.db.query('phaseGSharedPublicSources').collect())).toEqual([])

      const targetUrl = `https://empty-candidate-removal.example.org/${kind}`
      const reg1 = await register(setupResult, `a1-reg1-${kind}`, targetUrl)
      const reg2 = await owner2.mutation(api.learnV2Sources.registerCandidate, {
        learningVoidId: void2Id,
        blueprintRevisionId: bpRev2Id,
        url: targetUrl,
        expectedVoidRevision: 1,
        expectedBlueprintRecordRevision: 1,
        idempotencyKey: `a1-reg2-${kind}`,
      })

      const h1 = '1'.repeat(64)
      const h2 = '2'.repeat(64)

      // Both owners enter fetch concurrently and acquire observationVersion: 0 leases BEFORE removal/rollback.
      let releaseFetch1!: () => void
      let fetch1Started!: () => void
      const fetch1Ready = new Promise<void>((resolve) => { fetch1Started = resolve })
      const fetch1Gate = new Promise<void>((resolve) => { releaseFetch1 = resolve })

      let releaseFetch2!: () => void
      let fetch2Started!: () => void
      const fetch2Ready = new Promise<void>((resolve) => { fetch2Started = resolve })
      const fetch2Gate = new Promise<void>((resolve) => { releaseFetch2 = resolve })

      const actionCtx1 = {
        auth: { getUserIdentity: async () => identity },
        runQuery: (ref: Parameters<typeof owner.query>[0], args: Record<string, unknown>) => owner.query(ref, args as never),
        runMutation: (ref: Parameters<typeof owner.mutation>[0], args: Record<string, unknown>) => owner.mutation(ref, args as never),
      }
      const actionCtx2 = {
        auth: { getUserIdentity: async () => owner2Identity },
        runQuery: (ref: Parameters<typeof owner2.query>[0], args: Record<string, unknown>) => owner2.query(ref, args as never),
        runMutation: (ref: Parameters<typeof owner2.mutation>[0], args: Record<string, unknown>) => owner2.mutation(ref, args as never),
      }

      const fetch1Promise = orchestrateSourceFetch(actionCtx1 as never, {
        sourceSnapshotId: reg1.sourceSnapshotId,
        expectedRevision: 1,
        idempotencyKey: `a1-fetch1-${kind}`,
      }, async (_url, options) => {
        options?.onSourceUrl?.(targetUrl)
        fetch1Started()
        await fetch1Gate
        return {
          finalUrl: targetUrl,
          observedUrls: [targetUrl],
          publicLocator: targetUrl,
          license: 'CC0-1.0',
          licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
          contentHash: h1,
          contentType: 'text/html' as const,
          wireBytes: 256,
          decodedBytes: 256,
          excerpt: 'Late superseded observation (H1 / CC0).',
          trustClassification: 'untrusted_source_data' as const,
          rights: { status: 'permitted' as const, provenance: 'html_license' as const, policyVersion: 'learn-v2.rights.v2' },
          fetchPolicyVersion: 'learn-v2.fetch.v2',
        }
      })

      const fetch2Promise = orchestrateSourceFetch(actionCtx2 as never, {
        sourceSnapshotId: reg2.sourceSnapshotId,
        expectedRevision: 1,
        idempotencyKey: `a1-fetch2-${kind}`,
      }, async (_url, options) => {
        options?.onSourceUrl?.(targetUrl)
        fetch2Started()
        await fetch2Gate
        return {
          finalUrl: targetUrl,
          observedUrls: [targetUrl],
          publicLocator: targetUrl,
          license: kind === 'license_pdm_then_cc0' ? 'PDM-1.0' : 'CC0-1.0',
          licenseUrl: kind === 'license_pdm_then_cc0'
            ? 'https://creativecommons.org/publicdomain/mark/1.0/'
            : 'https://creativecommons.org/publicdomain/zero/1.0/',
          contentHash: kind === 'changed_bytes_h2_then_h1' ? h2 : h1,
          contentType: 'text/html' as const,
          wireBytes: 256,
          decodedBytes: 256,
          excerpt: 'Newer observation (H2 / PDM).',
          trustClassification: 'untrusted_source_data' as const,
          rights: { status: 'permitted' as const, provenance: 'html_license' as const, policyVersion: 'learn-v2.rights.v2' },
          fetchPolicyVersion: 'learn-v2.fetch.v2',
        }
      })

      await Promise.all([fetch1Ready, fetch2Ready])

      // Verify both server-issued leases captured observationVersion: 0.
      const leases = await t.run(ctx => ctx.db.query('learnSourceFetchLeases').collect())
      expect(leases).toHaveLength(2)
      expect(leases.every(l => l.observationVersion === 0)).toBe(true)

      // Delete Owner 2's candidate + drain retention + roll back Phase G BEFORE either response arrives!
      await owner2.mutation(api.learnV2Sources.markUnavailable, {
        sourceSnapshotId: reg2.sourceSnapshotId,
        expectedRevision: 1,
        idempotencyKey: `a1-remove2-${kind}`,
        reason: 'source_deleted',
      })
      await t.finishAllScheduledFunctions(vi.runAllTimers)
      phaseGFlags.enabled = false

      // Newer response (H2 or PDM) arrives first -> candidate commit refuses, but minimal opaque authority is established!
      releaseFetch2()
      await expect(fetch2Promise).rejects.toThrow(/revision conflict|Invalid source transition|unavailable/iu)

      // Public discovery cache MUST remain empty (only opaque canonical authority rows with empty excerpt/locator).
      const sharedRows = await t.run(ctx => ctx.db.query('phaseGSharedPublicSources').collect())
      expect(sharedRows.length).toBeGreaterThan(0)
      expect(sharedRows.every(row => row.verifiedExcerpt === '' && row.publicLocator === '')).toBe(true)

      // Older conflicting response (H1 or CC0) arrives second -> MUST be rejected and never reach fetched/user_accepted!
      releaseFetch1()
      await expect(fetch1Promise).rejects.toThrow(/Source evidence unavailable/u)
      const snap1After = await t.run(ctx => ctx.db.get(reg1.sourceSnapshotId))
      expect(snap1After?.status).toBe('candidate')
    },
  )

  test.each(['changed_bytes', 'license_cc0_to_pdm'] as const)(
    '#848 R2 A2: mid-fetch cohort entitlement withdrawal still persists permitted publisher correction and invalidates Owner B across workspace, T0 promotion, and rollback export (%s)',
    async (kind) => {
      vi.useFakeTimers()
      vi.stubEnv('LEARN_V2_ENABLED', 'true')
      phaseGFlags.enabled = true
      const setupResult = await setup()
      const { t, owner } = setupResult
      const now = Date.now()

      const ownerBIdentity = { tokenIdentifier: `https://auth.example.com|owner-b-a2-${kind}`, name: 'Owner B' }
      const ownerB = t.withIdentity(ownerBIdentity)
      await ownerB.mutation(api.users.upsertUser, {})
      await t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: ownerBIdentity.tokenIdentifier, enabled: true })

      const targetUrl = `https://entitlement-revoke.example.org/a2-${kind}`
      const h1 = 'a'.repeat(64)
      const h2 = 'b'.repeat(64)
      const excerptB = `Owner B permitted T1 excerpt (${kind}).`

      // 1. Owner B holds permitted T1 evidence with H1 / CC0-1.0.
      const voidB = await ownerB.mutation(api.learnPhaseGEmptyKb.createOrResumeFolderlessVoid, {
        title: 'Abstract algebra',
        familiarity: 'Heard the terms',
        focus: 'Sylow theorems',
      }) as { voidId: Id<'phaseGFolderlessVoids'>, revision: number }
      const storedShared = await t.mutation(internal.learnPhaseGSearch.storeVerifiedSharedPublicSource, {
        canonicalUrl: targetUrl,
        publicLocator: targetUrl,
        title: 'Abstract algebra notes',
        attribution: 'Publisher',
        license: 'CC0-1.0',
        licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
        rightsProvenance: 'html_license',
        rightsPolicyVersion: 'learn-v2.rights.v2',
        contentHash: h1,
        contentType: 'text/html',
        verifiedExcerpt: excerptB,
        nowMs: now,
      })
      if (!('grants' in storedShared)) throw new Error('Expected grants')
      const deliveredB = await ownerB.mutation(internal.learnPhaseGSearch.commitDiscoveryDeliveryAuthority, {
        tokenIdentifier: ownerBIdentity.tokenIdentifier,
        teachingScope: {
          kind: 'folderless_first_lesson',
          folderlessVoidId: voidB.voidId,
          expectedVoidRevision: voidB.revision,
        },
        acceptedSnapshotPins: [],
        idempotencyKey: `deliver-b-a2-${kind}`,
        deliverHelp: true,
        folderlessDelivery: {
          stage: 'lesson',
          candidates: [{
            canonicalUrl: targetUrl,
            publicLocator: targetUrl,
            title: 'Abstract algebra notes',
            attribution: 'Publisher',
            license: 'CC0-1.0',
            rightsStatus: 'permitted',
            rightsProvenance: 'html_license',
            rightsRevision: storedShared.rightsRevision,
            grants: storedShared.grants,
            verifiedContentHash: h1,
            verifiedContentType: 'text/html',
            verifiedExcerpt: excerptB,
          }],
        },
        nowMs: now + 10,
      }) as { admitted: boolean, persistedFolderlessSources?: Array<{ sourceId: Id<'phaseGFolderlessSources'>, revision: number }> }
      expect(deliveredB.admitted).toBe(true)
      const sourceB = deliveredB.persistedFolderlessSources![0]!

      // 2. Owner A starts registered fetch -> loses cohort entitlement mid-I/O -> publisher returns permitted correction!
      const registeredA = await register(setupResult, `reg-a-a2-${kind}`, targetUrl)
      const actionCtx = {
        auth: { getUserIdentity: async () => identity },
        runQuery: (ref: Parameters<typeof owner.query>[0], args: Record<string, unknown>) => owner.query(ref, args as never),
        runMutation: (ref: Parameters<typeof owner.mutation>[0], args: Record<string, unknown>) => owner.mutation(ref, args as never),
      }
      await expect(orchestrateSourceFetch(actionCtx as never, {
        sourceSnapshotId: registeredA.sourceSnapshotId,
        expectedRevision: 1,
        idempotencyKey: `fetch-a-a2-${kind}`,
      }, async (_url, options) => {
        options?.onSourceUrl?.(targetUrl)
        // Revoke Owner A's Learn V2 entitlement mid-I/O!
        await t.mutation(internal.learnV2Access.setCohortEntitlement, {
          tokenIdentifier: identity.tokenIdentifier,
          enabled: false,
        })
        return {
          finalUrl: targetUrl,
          observedUrls: [targetUrl],
          publicLocator: targetUrl,
          license: kind === 'license_cc0_to_pdm' ? 'PDM-1.0' : 'CC0-1.0',
          licenseUrl: kind === 'license_cc0_to_pdm'
            ? 'https://creativecommons.org/publicdomain/mark/1.0/'
            : 'https://creativecommons.org/publicdomain/zero/1.0/',
          contentHash: kind === 'changed_bytes' ? h2 : h1,
          contentType: 'text/html' as const,
          wireBytes: 256,
          decodedBytes: 256,
          excerpt: 'Updated publisher body.',
          trustClassification: 'untrusted_source_data' as const,
          rights: { status: 'permitted' as const, provenance: 'html_license' as const, policyVersion: 'learn-v2.rights.v2' },
          fetchPolicyVersion: 'learn-v2.fetch.v2',
        }
      })).rejects.toThrow(/Learn V2 access denied/u)

      // Owner A's candidate stays uncommitted (`candidate`) and its lease was released.
      const snapA = await t.run(ctx => ctx.db.get(registeredA.sourceSnapshotId))
      expect(snapA?.status).toBe('candidate')
      expect(await t.run(ctx => ctx.db.query('learnSourceFetchLeases').collect())).toHaveLength(0)

      // Owner B's superseded excerpt MUST be invalidated across workspace, T0 promotion, AND rollback export!
      const wsB = await ownerB.query(api.learnPhaseGEmptyKb.getFolderlessVoidWorkspace, {
        folderlessVoidId: voidB.voidId,
      }) as { workspace: { sources: Array<{ id: Id<'phaseGFolderlessSources'>, rightsStatus: string, verifiedExcerpt: string, revision: number }> } }
      const wsSourceB = wsB.workspace.sources.find(s => s.id === sourceB.sourceId)!
      expect(wsSourceB).toMatchObject({ rightsStatus: 'prohibited', verifiedExcerpt: '' })
      await expect(ownerB.mutation(api.learnPhaseGEmptyKb.promoteDiscoveredSourceToT0, {
        folderlessVoidId: voidB.voidId,
        sourceId: sourceB.sourceId,
        expectedSourceRevision: wsSourceB.revision,
      })).rejects.toThrow(/prohibited/u)

      // Roll back Phase G capabilities and verify personal data export withholds Owner B's superseded excerpt!
      phaseGFlags.enabled = false
      let auth = await ownerB.mutation(api.dataExport.authorizePersonalExport, {})
      while (!auth.done) {
        auth = await ownerB.mutation(api.dataExport.authorizePersonalExport, {
          authorizationId: auth.authorizationId,
          cursor: auth.cursor ?? undefined,
        })
      }
      const exportedB = await ownerB.query(api.dataExport.getUserDataPage, {
        collection: 'phaseGFolderlessSources',
        paginationOpts: { numItems: 8, cursor: null },
        authorizationId: auth.authorizationId,
      })
      expect(exportedB.page[0]).toMatchObject({ rightsStatus: 'prohibited', hasEntailmentVerifiedT0Block: false })
      expect(JSON.stringify(exportedB)).not.toContain(excerptB)
    },
  )

  test('#848 R3 A2: base-format permitted legacy CC0 T1 record is suppressed across workspace, T0 promotion, and rollback export when mid-fetch entitlement-revoked fetch returns identical bytes with PDM', async () => {
    vi.useFakeTimers()
    vi.stubEnv('LEARN_V2_ENABLED', 'true')
    phaseGFlags.enabled = true
    const setupResult = await setup()
    const { t, owner } = setupResult
    const now = Date.now()

    const ownerBIdentity = { tokenIdentifier: 'https://auth.example.com|owner-b-r3-a2-legacy', name: 'Owner B Legacy' }
    const ownerB = t.withIdentity(ownerBIdentity)
    await ownerB.mutation(api.users.upsertUser, {})
    await t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: ownerBIdentity.tokenIdentifier, enabled: true })

    const targetUrl = 'https://entitlement-revoke.example.org/r3-a2-legacy-cc0'
    const h1 = 'c'.repeat(64)
    const excerptB = 'Owner B legacy base-format CC0 T1 excerpt.'

    // 1. Seed a base-format permitted CC0 T1 record for Owner B (no rightsGrants, rightsKey,
    //    representationKey, or rightsRevision, and ZERO canonical authority rows yet).
    const voidB = await ownerB.mutation(api.learnPhaseGEmptyKb.createOrResumeFolderlessVoid, {
      title: 'Galois theory',
      familiarity: 'Heard the terms',
      focus: 'Splitting fields',
    }) as { voidId: Id<'phaseGFolderlessVoids'>, revision: number }
    const legacySourceId = await t.run(async (ctx) => {
      const userB = await ctx.db
        .query('users')
        .withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', ownerBIdentity.tokenIdentifier))
        .unique()
      if (userB) await ctx.db.patch(userB._id, { hasPhaseGFolderlessRecords: true })
      return await ctx.db.insert('phaseGFolderlessSources', {
        storageVersion: 'learn-v2.phase-g-storage.v1',
        userId: ownerBIdentity.tokenIdentifier,
        folderlessVoidId: voidB.voidId,
        sourceKey: 'cand:legacycc0r3a20001',
        publicSourceId: 'cand:legacycc0r3a20001',
        canonicalUrl: targetUrl,
        intentRevision: 1,
        tier: 'T1',
        originalTier: 'T1',
        title: 'Galois Theory Legacy Notes',
        displayHost: 'entitlement-revoke.example.org',
        publicLocator: targetUrl,
        attribution: 'Publisher (CC0-1.0)',
        license: 'CC0-1.0',
        licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
        rightsStatus: 'permitted',
        rightsProvenance: 'html_license',
        verifiedContentHash: h1,
        verifiedContentType: 'text/html',
        verifiedExcerpt: excerptB,
        hasEntailmentVerifiedT0Block: false,
        revision: 1,
        createdAt: now - 10_000,
        updatedAt: now - 10_000,
      })
    })

    // Sanity check: before the PDM fetch, Owner B can read the legacy CC0 T1 record cleanly.
    const wsBefore = await ownerB.query(api.learnPhaseGEmptyKb.getFolderlessVoidWorkspace, {
      folderlessVoidId: voidB.voidId,
    }) as { workspace: { sources: Array<{ id: Id<'phaseGFolderlessSources'>, rightsStatus: string, verifiedExcerpt: string, revision: number }> } }
    expect(wsBefore.workspace.sources.find(s => s.id === legacySourceId)).toMatchObject({
      rightsStatus: 'permitted',
      verifiedExcerpt: excerptB,
    })

    // 2. Owner A starts registered fetch -> loses cohort entitlement mid-I/O -> publisher returns
    //    IDENTICAL bytes (h1) with PDM licence! Both newly minted authority rows stay at rightsRevision 0.
    const registeredA = await register(setupResult, 'reg-a-r3-a2-legacy', targetUrl)
    const actionCtx = {
      auth: { getUserIdentity: async () => identity },
      runQuery: (ref: Parameters<typeof owner.query>[0], args: Record<string, unknown>) => owner.query(ref, args as never),
      runMutation: (ref: Parameters<typeof owner.mutation>[0], args: Record<string, unknown>) => owner.mutation(ref, args as never),
    }
    await expect(orchestrateSourceFetch(actionCtx as never, {
      sourceSnapshotId: registeredA.sourceSnapshotId,
      expectedRevision: 1,
      idempotencyKey: 'fetch-a-r3-a2-legacy',
    }, async (_url, options) => {
      options?.onSourceUrl?.(targetUrl)
      await t.mutation(internal.learnV2Access.setCohortEntitlement, {
        tokenIdentifier: identity.tokenIdentifier,
        enabled: false,
      })
      return {
        finalUrl: targetUrl,
        observedUrls: [targetUrl],
        publicLocator: targetUrl,
        license: 'PDM',
        licenseUrl: 'https://creativecommons.org/publicdomain/mark/1.0/',
        contentHash: h1,
        contentType: 'text/html' as const,
        wireBytes: 256,
        decodedBytes: 256,
        excerpt: excerptB,
        trustClassification: 'untrusted_source_data' as const,
        rights: { status: 'permitted' as const, provenance: 'html_license' as const, policyVersion: 'learn-v2.rights.v2' },
        fetchPolicyVersion: 'learn-v2.fetch.v2',
      }
    })).rejects.toThrow(/Learn V2 access denied/u)

    // Confirm both new canonical authority rows stayed at rightsRevision 0 (the exact A2 hazard!).
    const authorityRows = await t.run(ctx => ctx.db.query('phaseGSharedPublicSources').collect())
    expect(authorityRows.length).toBeGreaterThanOrEqual(2)
    expect(authorityRows.every(row => (row.rightsRevision ?? 0) === 0)).toBe(true)

    // 3. Owner B's stale CC0 T1 record MUST be suppressed across workspace read, T0 promotion, AND rollback export!
    const wsAfter = await ownerB.query(api.learnPhaseGEmptyKb.getFolderlessVoidWorkspace, {
      folderlessVoidId: voidB.voidId,
    }) as { workspace: { sources: Array<{ id: Id<'phaseGFolderlessSources'>, rightsStatus: string, verifiedExcerpt: string, revision: number }> } }
    const wsSourceB = wsAfter.workspace.sources.find(s => s.id === legacySourceId)!
    expect(wsSourceB).toMatchObject({ rightsStatus: 'prohibited', verifiedExcerpt: '' })

    await expect(ownerB.mutation(api.learnPhaseGEmptyKb.promoteDiscoveredSourceToT0, {
      folderlessVoidId: voidB.voidId,
      sourceId: legacySourceId,
      expectedSourceRevision: wsSourceB.revision,
    })).rejects.toThrow(/prohibited/u)

    phaseGFlags.enabled = false
    let auth = await ownerB.mutation(api.dataExport.authorizePersonalExport, {})
    while (!auth.done) {
      auth = await ownerB.mutation(api.dataExport.authorizePersonalExport, {
        authorizationId: auth.authorizationId,
        cursor: auth.cursor ?? undefined,
      })
    }
    const exportedB = await ownerB.query(api.dataExport.getUserDataPage, {
      collection: 'phaseGFolderlessSources',
      paginationOpts: { numItems: 8, cursor: null },
      authorizationId: auth.authorizationId,
    })
    expect(exportedB.page[0]).toMatchObject({ rightsStatus: 'prohibited', hasEntailmentVerifiedT0Block: false })
    expect(JSON.stringify(exportedB)).not.toContain(excerptB)
  })

  test('#848 R2 A4: rollback withdrawal immediately withholds hash, locator, and excerpt for unkeyed snapshot on page 4 (and overflow pages) before AND after sweep while preserving exact base cost on unrelated rows', async () => {
    vi.useFakeTimers()
    vi.stubEnv('LEARN_V2_ENABLED', 'true')
    phaseGFlags.enabled = false
    const setupResult = await setup()
    const { t, owner, learningVoidId, blueprintRevisionId } = setupResult
    const now = Date.now()

    const seedUnkeyedPermittedSnapshot = async (
      idx: number,
      url: string,
      excerptText: string,
      hashChar: string,
    ) => {
      const reg = await register(setupResult, `a4-reg-${idx}`, url)
      const adm = await t.mutation(internal.learnV2Sources.replayOrAcquireFetch, {
        tokenIdentifier: identity.tokenIdentifier,
        sourceSnapshotId: reg.sourceSnapshotId,
        expectedRevision: 1,
        idempotencyKey: `a4-fetch-${idx}`,
      })
      if (adm.kind !== 'acquired') throw new Error(`Expected acquired lease for ${idx}`)
      const committed = await t.mutation(internal.learnV2Sources.commitFetchResult, {
        tokenIdentifier: identity.tokenIdentifier,
        sourceSnapshotId: reg.sourceSnapshotId,
        expectedRevision: 1,
        idempotencyKey: `a4-fetch-${idx}`,
        leaseId: adm.leaseId,
        leaseToken: adm.leaseToken,
        requestFingerprint: adm.requestFingerprint,
        result: {
          kind: 'success',
          finalUrl: url,
          publicLocator: url,
          contentHash: hashChar.repeat(64),
          contentType: 'text/html',
          wireBytes: 256,
          decodedBytes: 256,
          rightsStatus: 'permitted',
          rightsProvenance: 'html_license',
          rightsPolicyVersion: 'learn-v2.rights.v2',
          fetchPolicyVersion: 'learn-v2.fetch.v2',
          trustClassification: 'untrusted_source_data',
          excerpt: excerptText,
        },
      })
      const evaluated = await owner.mutation(api.learnV2Sources.prepareFetchedSourceForReview, {
        sourceSnapshotId: reg.sourceSnapshotId,
        expectedRevision: committed.recordRevision,
        idempotencyKey: `a4-eval-${idx}`,
      })
      return { sourceSnapshotId: reg.sourceSnapshotId, evaluatedRevision: evaluated.recordRevision }
    }

    // Seed 1 unrelated-origin ordinary snapshot (to verify baseline cost), plus 29 same-origin
    // filler snapshots sorting BEFORE /protected-doc so unkeyed_snapshots hits page 4 continuation!
    const withdrawnUrl = 'https://page4-withdrawn.example.org/protected-doc'
    const unrelatedIds: Id<'learnSourceSnapshots'>[] = []
    const firstUnrelated = await seedUnkeyedPermittedSnapshot(0, 'https://unrelated-a4.example.org/p0', 'Unrelated excerpt 0.', 'a')
    unrelatedIds.push(firstUnrelated.sourceSnapshotId)
    await t.run(async (ctx) => {
      for (let i = 1; i < 30; i++) {
        const u = `https://page4-withdrawn.example.org/a-p${String(i).padStart(2, '0')}`
        const idRow = await ctx.db.insert('learnSourceIdentities', {
          userId: identity.tokenIdentifier,
          learningVoidId,
          origin: 'user_url',
          externalKey: `unrelated-a4-ext-${i}`,
          canonicalUrl: u,
          publicLocator: 'https://page4-withdrawn.example.org/',
          privateLocator: u,
        })
        const snapId = await ctx.db.insert('learnSourceSnapshots', {
          userId: identity.tokenIdentifier,
          sourceIdentityId: idRow,
          learningVoidId,
          revision: 1,
          recordRevision: 2,
          status: 'evaluated',
          effectiveStatus: 'evaluated',
          contentHash: 'e'.repeat(64),
          publicLocator: 'https://page4-withdrawn.example.org/',
          privateLocator: u,
          contentType: 'text/html',
          rightsStatus: 'permitted',
          rightsProvenance: 'html_license',
          rightsPolicyVersion: 'learn-v2.rights.v2',
          fetchPolicyVersion: 'learn-v2.fetch.v2',
          conflictStatus: 'clear',
          createdAt: now + i,
          updatedAt: now + i,
        })
        unrelatedIds.push(snapId)
      }
    })

    const page4Target = await seedUnkeyedPermittedSnapshot(30, withdrawnUrl, 'Withdrawn page 4 secret excerpt.', 'f')

    // Confirm page4Target is unkeyed (`publicRightsKey === undefined`) and baseline cost on unrelated #0.
    expect((await t.run(ctx => ctx.db.get(page4Target.sourceSnapshotId)))?.publicRightsKey).toBeUndefined()
    const measureUnrelated = async () => {
      const got = await owner.query(async (ctx) => {
        const res = await ctx.runQuery(api.learnV2Sources.getSource, { sourceSnapshotId: firstUnrelated.sourceSnapshotId })
        const m = await ctx.meta.getTransactionMetrics()
        return { res, cost: [m.databaseQueries.used, m.documentsRead.used, m.bytesRead.used] }
      })
      return got
    }
    const baselineUnrelated = await measureUnrelated()

    // Second owner acquires a pre-rollback Phase G fetch lease for `withdrawnUrl`, then Phase G rolls back!
    const otherIdentity = { tokenIdentifier: 'https://auth.example.com|a4-other-owner', name: 'Other A4' }
    const otherOwner = t.withIdentity(otherIdentity)
    await otherOwner.mutation(api.users.upsertUser, {})
    await t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: otherIdentity.tokenIdentifier, enabled: true })
    const otherFolderId = await otherOwner.mutation(api.folders.createFolder, { name: 'Other A4' })
    const otherVoidId = await t.run(ctx => ctx.db.insert('learningVoids', {
      userId: otherIdentity.tokenIdentifier, folderId: otherFolderId, title: 'Other A4 Void', status: 'draft', revision: 1, createdAt: 1, updatedAt: 1,
    }))
    const otherBpRevId = await t.run(async (ctx) => {
      const bpId = await ctx.db.insert('learnBlueprints', { userId: otherIdentity.tokenIdentifier, learningVoidId: otherVoidId, revision: 1, createdAt: 1 })
      return await ctx.db.insert('learnBlueprintRevisions', { userId: otherIdentity.tokenIdentifier, blueprintId: bpId, learningVoidId: otherVoidId, revision: 1, recordRevision: 1, status: 'draft', createdAt: 1, updatedAt: 1 })
    })
    const otherReg = await otherOwner.mutation(api.learnV2Sources.registerCandidate, {
      learningVoidId: otherVoidId, blueprintRevisionId: otherBpRevId, url: withdrawnUrl,
      expectedVoidRevision: 1, expectedBlueprintRecordRevision: 1, idempotencyKey: 'a4-other-reg',
    })
    phaseGFlags.enabled = true
    // With >16 unkeyed snapshots present, Phase G fetch admission fails closed until pre-activation backfill finishes!
    const deniedBeforeBackfill = await t.mutation(internal.learnV2Sources.replayOrAcquireFetch, {
      tokenIdentifier: otherIdentity.tokenIdentifier,
      sourceSnapshotId: otherReg.sourceSnapshotId,
      expectedRevision: 1,
      idempotencyKey: 'a4-other-fetch-pre-backfill',
    })
    expect(deniedBeforeBackfill).toEqual({ kind: 'retryable_denial', reason: 'provenance_backfill_required' })

    // Run pre-activation provenance backfill in bounded pages.
    const backfillRes = await t.mutation(internal.learnPhaseGSearch.backfillPhaseGSourceProvenance, {})
    expect(backfillRes).toMatchObject({ ok: true, enabled: true })
    await t.finishAllScheduledFunctions(vi.runAllTimers)

    const otherLease = await t.mutation(internal.learnV2Sources.replayOrAcquireFetch, {
      tokenIdentifier: otherIdentity.tokenIdentifier,
      sourceSnapshotId: otherReg.sourceSnapshotId,
      expectedRevision: 1,
      idempotencyKey: 'a4-other-fetch',
    })
    if (otherLease.kind !== 'acquired') throw new Error('Expected pre-rollback lease')

    // Roll back ALL Phase G capabilities!
    phaseGFlags.enabled = false

    // Execute cross-owner withdrawal via pre-rollback fetch lease (DO NOT drain continuations yet!).
    const withdrawn = await t.mutation(internal.learnPhaseGSearch.invalidateSharedPublicSourceRights, {
      urls: [withdrawnUrl],
      tokenIdentifier: otherIdentity.tokenIdentifier,
      fetchLeaseId: otherLease.leaseId,
      fetchLeaseToken: otherLease.leaseToken,
      reason: 'robots_denied',
      nowMs: now + 500,
    })
    expect(withdrawn.kind).toBe('invalidated')
    if (withdrawn.kind !== 'invalidated') throw new Error('Expected invalidated withdrawal')
    expect(withdrawn.continuationScheduled).toBe(true)

    const assertPage4Suppressed = async () => {
      const got = await owner.query(api.learnV2Sources.getSource, { sourceSnapshotId: page4Target.sourceSnapshotId })
      expect(got).toMatchObject({ effectiveStatus: 'unavailable', rightsStatus: 'prohibited' })
      expect(got?.contentHash).toBeUndefined()
      expect(got?.publicLocator).toBeUndefined()

      let listCursor: string | null = null
      let listedRow: { _id: Id<'learnSourceSnapshots'>, contentHash?: string, publicLocator?: string } | undefined
      while (!listedRow) {
        const listed: {
          page: Array<{ _id: Id<'learnSourceSnapshots'>, contentHash?: string, publicLocator?: string }>
          isDone: boolean
          continueCursor: string
        } = await owner.query(api.learnV2Sources.listSources, {
          learningVoidId,
          status: 'unavailable',
          paginationOpts: { cursor: listCursor, numItems: 16 },
        })
        listedRow = listed.page.find(r => r._id === page4Target.sourceSnapshotId)
        if (listed.isDone || !listed.continueCursor) break
        listCursor = listed.continueCursor
      }
      expect(listedRow).toBeDefined()
      expect(listedRow?.contentHash).toBeUndefined()
      expect(listedRow?.publicLocator).toBeUndefined()

      const review = await owner.query(api.learnV2Sources.listSourceReview, {
        blueprintRevisionId,
        paginationOpts: { cursor: null, numItems: 16 },
      })
      const reviewRow = review.page.find(r => r._id === page4Target.sourceSnapshotId)
      expect(reviewRow).toBeDefined()
      expect(reviewRow?.contentHash).toBeUndefined()
      expect(reviewRow?.publicLocator).toBeUndefined()
      expect(reviewRow?.excerpt).toBeNull()
      expect(reviewRow?.rights.access).toBe('evidence_unavailable')
    }

    // 1. BEFORE page 4 continuation and purgeSourceEvidence drain -> MUST ALREADY withhold hash, locator, and excerpt!
    await assertPage4Suppressed()
    await expect(owner.mutation(api.learnV2Sources.acceptSource, {
      sourceSnapshotId: page4Target.sourceSnapshotId,
      expectedRevision: page4Target.evaluatedRevision,
      idempotencyKey: 'a4-accept-before-drain',
    })).rejects.toThrow(/cannot be accepted|revision conflict|prohibited|unavailable/iu)

    // 2. AFTER all continuation pages and purgeSourceEvidence drain -> MUST STILL withhold hash, locator, and excerpt!
    await t.finishAllScheduledFunctions(vi.runAllTimers)
    await assertPage4Suppressed()

    // 3. Unrelated backfilled snapshot stays 100% permitted and untouched by unrelated withdrawal!
    const unrelatedSnapAfter = await t.run(ctx => ctx.db.get(firstUnrelated.sourceSnapshotId))
    expect(unrelatedSnapAfter?.rightsStatus).toBe('permitted')
    expect(unrelatedSnapAfter?.publicAccess?.backfilled).toBe(true)
    const afterUnrelated = await measureUnrelated()
    expect(afterUnrelated.res).toEqual(baselineUnrelated.res)
    // R3b #1: exact post-backfill rollback cost parity (zero duplicate live public-rights check in canReadSourceEvidence;
    // +19 bytes vs pre-#867 3065 from additive `rightsKeysIndexed: true` on the backfilled snapshot,
    // and -4 DB queries from transaction-scoped phaseGSharedPublicSources read dedup, 7 docs unchanged).
    expect(afterUnrelated.cost).toEqual([13, 7, 3084])

    // Verify listSources (both status-filtered and unfiltered) also avoids duplicate live public-rights checks.
    const listFilteredFirstPage = await owner.query(api.learnV2Sources.listSources, {
      learningVoidId,
      status: 'evaluated',
      paginationOpts: { cursor: null, numItems: 1 },
    })
    const listFilteredCost = await owner.query(async (ctx) => {
      const res = await ctx.runQuery(api.learnV2Sources.listSources, {
        learningVoidId,
        status: 'evaluated',
        paginationOpts: { cursor: listFilteredFirstPage.continueCursor, numItems: 1 },
      })
      const m = await ctx.meta.getTransactionMetrics()
      return {
        firstId: res.page[0]?._id,
        firstLocator: res.page[0]?.publicLocator,
        cost: [m.databaseQueries.used, m.documentsRead.used, m.bytesRead.used],
      }
    })
    expect(listFilteredCost.firstId).toBe(firstUnrelated.sourceSnapshotId)
    expect(listFilteredCost.firstLocator).toBeDefined()
    expect(listFilteredCost.cost).toEqual([13, 7, 3084])

    const listUnfilteredCost = await owner.query(async (ctx) => {
      const res = await ctx.runQuery(api.learnV2Sources.listSources, {
        learningVoidId,
        paginationOpts: { cursor: null, numItems: 1 },
      })
      const m = await ctx.meta.getTransactionMetrics()
      return {
        firstId: res.page[0]?._id,
        firstLocator: res.page[0]?.publicLocator,
        cost: [m.databaseQueries.used, m.documentsRead.used, m.bytesRead.used],
      }
    })
    expect(listUnfilteredCost.firstId).toBe(firstUnrelated.sourceSnapshotId)
    expect(listUnfilteredCost.firstLocator).toBeDefined()
    expect(listUnfilteredCost.cost).toEqual([13, 7, 3084])

    // 4. Overflow case: 10 matching unkeyed snapshots for the SAME withdrawn URL exceed the 8-row sync purge budget;
    //    rows #9 and #10 MUST ALREADY withhold hash/locator/excerpt BEFORE continuations drain AND stay suppressed after!
    const overflowUrl = 'https://overflow-withdrawn.example.org/shared-doc'
    const overflowIds: Id<'learnSourceSnapshots'>[] = []
    for (let i = 0; i < 10; i++) {
      const seeded = await seedUnkeyedPermittedSnapshot(40 + i, overflowUrl, `Overflow excerpt ${i}`, 'b')
      overflowIds.push(seeded.sourceSnapshotId)
    }
    const overflowOtherReg = await otherOwner.mutation(api.learnV2Sources.registerCandidate, {
      learningVoidId: otherVoidId, blueprintRevisionId: otherBpRevId, url: overflowUrl,
      expectedVoidRevision: 1, expectedBlueprintRecordRevision: 1, idempotencyKey: 'a4-overflow-other-reg',
    })
    phaseGFlags.enabled = true
    const overflowLease = await t.mutation(internal.learnV2Sources.replayOrAcquireFetch, {
      tokenIdentifier: otherIdentity.tokenIdentifier,
      sourceSnapshotId: overflowOtherReg.sourceSnapshotId,
      expectedRevision: 1,
      idempotencyKey: 'a4-overflow-other-fetch',
    })
    if (overflowLease.kind !== 'acquired') throw new Error('Expected overflow pre-rollback lease')
    phaseGFlags.enabled = false

    const overflowWithdrawn = await t.mutation(internal.learnPhaseGSearch.invalidateSharedPublicSourceRights, {
      urls: [overflowUrl],
      tokenIdentifier: otherIdentity.tokenIdentifier,
      fetchLeaseId: overflowLease.leaseId,
      fetchLeaseToken: overflowLease.leaseToken,
      reason: 'robots_denied',
      nowMs: now + 900,
    })
    expect(overflowWithdrawn.kind).toBe('invalidated')
    if (overflowWithdrawn.kind !== 'invalidated') throw new Error('Expected invalidated overflow withdrawal')
    expect(overflowWithdrawn.continuationScheduled).toBe(true)

    // Check ALL 10 matching snapshots BEFORE continuations run!
    for (const snapId of overflowIds) {
      const gotOverflow = await owner.query(api.learnV2Sources.getSource, { sourceSnapshotId: snapId })
      expect(gotOverflow?.contentHash).toBeUndefined()
      expect(gotOverflow?.publicLocator).toBeUndefined()
    }
    const reviewBeforeDrain = await owner.query(api.learnV2Sources.listSourceReview, {
      blueprintRevisionId,
      paginationOpts: { cursor: null, numItems: 16 },
    })
    for (const snapId of overflowIds) {
      const row = reviewBeforeDrain.page.find(r => r._id === snapId)
      if (row) {
        expect(row.contentHash).toBeUndefined()
        expect(row.publicLocator).toBeUndefined()
        expect(row.excerpt).toBeNull()
        expect(row.rights.access).toBe('evidence_unavailable')
      }
    }

    // Drain continuations and re-verify ALL 10 snapshots are permanently prohibited and purged!
    await t.finishAllScheduledFunctions(vi.runAllTimers)
    for (const snapId of overflowIds) {
      const raw = await t.run(ctx => ctx.db.get(snapId))
      expect(raw?.rightsStatus).toBe('prohibited')
      const gotOverflow = await owner.query(api.learnV2Sources.getSource, { sourceSnapshotId: snapId })
      expect(gotOverflow?.contentHash).toBeUndefined()
      expect(gotOverflow?.publicLocator).toBeUndefined()
    }
  })

  test.each([
    ['json_noarchive', 200, { 'content-type': 'application/json', 'x-robots-tag': 'noarchive' }, true],
    ['oversized_text_noarchive', 200, { 'content-type': 'text/plain', 'content-length': '99999999', 'x-robots-tag': 'noarchive' }, true],
    ['403_content_range', 403, { 'content-type': 'text/html', 'content-range': 'bytes 0-10/100' }, true],
    ['410_gone', 410, { 'content-type': 'text/html' }, true],
    ['503_transient', 503, { 'content-type': 'text/plain' }, false],
  ] as const)(
    '#863 Item 1: real safeFetchSource via orchestrateSourceFetch handles %s (HTTP %i) during rollback across snapshot, folderless workspace, T0 promotion, and export',
    async (scenario, statusCode, responseHeaders, shouldWithdraw) => {
      vi.useFakeTimers()
      vi.stubEnv('LEARN_V2_ENABLED', 'true')
      vi.stubEnv('NUXT_BETTER_AUTH_SECRET', 'synthetic-source-export-secret')
      phaseGFlags.enabled = true
      const setupResult = await setup()
      const { t, owner, learningVoidId, blueprintRevisionId } = setupResult
      const now = Date.now()
      const targetUrl = `https://item1-sources.example.org/doc-${scenario}`

      const makeStream = (code: number, headers: Record<string, string> = {}, body = Buffer.alloc(0)) => {
        const s = Readable.from([body]) as Readable & { statusCode: number, headers: Record<string, string>, complete: boolean }
        s.statusCode = code
        s.headers = headers
        s.complete = true
        return s
      }

      // 1. Owner A establishes a permitted snapshot and folderless T1 source for targetUrl.
      const regA = await register(setupResult, `item1-a-${scenario}`, targetUrl)
      const admA = await t.mutation(internal.learnV2Sources.replayOrAcquireFetch, {
        tokenIdentifier: identity.tokenIdentifier,
        sourceSnapshotId: regA.sourceSnapshotId,
        expectedRevision: 1,
        idempotencyKey: `item1-a-fetch-${scenario}`,
      })
      if (admA.kind !== 'acquired') throw new Error('Expected Owner A lease')
      const commitA = await t.mutation(internal.learnV2Sources.commitFetchResult, {
        tokenIdentifier: identity.tokenIdentifier,
        sourceSnapshotId: regA.sourceSnapshotId,
        expectedRevision: 1,
        idempotencyKey: `item1-a-fetch-${scenario}`,
        leaseId: admA.leaseId,
        leaseToken: admA.leaseToken,
        requestFingerprint: admA.requestFingerprint,
        result: {
          kind: 'success',
          finalUrl: targetUrl,
          observedUrls: [targetUrl],
          publicLocator: targetUrl,
          license: 'CC0-1.0',
          licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
          contentHash: 'a'.repeat(64),
          contentType: 'text/html',
          wireBytes: 128,
          decodedBytes: 128,
          excerpt: 'Owner A permitted excerpt.',
          trustClassification: 'untrusted_source_data',
          rightsStatus: 'permitted',
          rightsProvenance: 'html_license',
          rightsPolicyVersion: 'learn-v2.rights.v2',
          fetchPolicyVersion: 'learn-v2.fetch.v2',
        },
      })
      const evalA = await owner.mutation(api.learnV2Sources.prepareFetchedSourceForReview, {
        sourceSnapshotId: regA.sourceSnapshotId,
        expectedRevision: commitA.recordRevision,
        idempotencyKey: `item1-a-eval-${scenario}`,
      })

      const folderlessVoidA = await owner.mutation(api.learnPhaseGEmptyKb.createOrResumeFolderlessVoid, {
        title: 'Item 1 topic', focus: 'Rights', familiarity: 'Heard the terms',
      })
      if (!folderlessVoidA.enabled) throw new Error('Expected folderless void')
      const folderlessSourceId = await t.run(async (ctx) => {
        const userA = await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', identity.tokenIdentifier)).unique()
        if (userA) await ctx.db.patch(userA._id, { hasPhaseGFolderlessRecords: true })
        return await ctx.db.insert('phaseGFolderlessSources', {
          storageVersion: 'learn-v2.phase-g-storage.v1',
          userId: identity.tokenIdentifier,
          folderlessVoidId: folderlessVoidA.voidId,
          sourceKey: `cand:item1-${scenario}`,
          publicSourceId: `cand:item1-${scenario}`,
          canonicalUrl: targetUrl,
          intentRevision: 1,
          tier: 'T1',
          originalTier: 'T1',
          title: 'Item 1 T1 Source',
          displayHost: 'item1-sources.example.org',
          publicLocator: targetUrl,
          attribution: 'item1-sources.example.org (CC0-1.0)',
          license: 'CC0-1.0',
          licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
          rightsStatus: 'permitted',
          rightsProvenance: 'html_license',
          verifiedContentHash: 'a'.repeat(64),
          verifiedContentType: 'text/html',
          verifiedExcerpt: 'Owner A folderless T1 excerpt.',
          hasEntailmentVerifiedT0Block: false,
          revision: 1,
          createdAt: now,
          updatedAt: now,
        })
      })

      // 2. Owner B fetches targetUrl through orchestrateSourceFetch -> real safeFetchSource; Phase G rolls back mid-fetch!
      const ownerBIdentity = { tokenIdentifier: `https://auth.example.com|item1-b-${scenario}`, name: 'Owner B' }
      const ownerB = t.withIdentity(ownerBIdentity)
      await ownerB.mutation(api.users.upsertUser, {})
      await t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: ownerBIdentity.tokenIdentifier, enabled: true })
      const folderB = await ownerB.mutation(api.folders.createFolder, { name: 'Folder B' })
      const voidB = await t.run(ctx => ctx.db.insert('learningVoids', {
        userId: ownerBIdentity.tokenIdentifier, folderId: folderB, title: 'Void B', status: 'draft', revision: 1, createdAt: 1, updatedAt: 1,
      }))
      const bpRevB = await t.run(async (ctx) => {
        const bp = await ctx.db.insert('learnBlueprints', { userId: ownerBIdentity.tokenIdentifier, learningVoidId: voidB, revision: 1, createdAt: 1 })
        return await ctx.db.insert('learnBlueprintRevisions', { userId: ownerBIdentity.tokenIdentifier, blueprintId: bp, learningVoidId: voidB, revision: 1, recordRevision: 1, status: 'draft', createdAt: 1, updatedAt: 1 })
      })
      const regB = await ownerB.mutation(api.learnV2Sources.registerCandidate, {
        learningVoidId: voidB, blueprintRevisionId: bpRevB, url: targetUrl,
        expectedVoidRevision: 1, expectedBlueprintRecordRevision: 1, idempotencyKey: `item1-b-reg-${scenario}`,
      })

      const actionCtxB = {
        auth: { getUserIdentity: async () => ownerBIdentity },
        runMutation: (ref: Parameters<typeof ownerB.mutation>[0], args: Record<string, unknown>) => ownerB.mutation(ref, args as never),
      }
      await orchestrateSourceFetch(actionCtxB as never, {
        sourceSnapshotId: regB.sourceSnapshotId,
        expectedRevision: 1,
        idempotencyKey: `item1-b-fetch-${scenario}`,
      }, async (requested, options) => {
        phaseGFlags.enabled = false
        const responses = [makeStream(404), makeStream(statusCode, responseHeaders)]
        return await safeFetchSource(requested, {
          ...options,
          transport: async () => responses.shift() as never,
        })
      })
      await t.finishAllScheduledFunctions(vi.runAllTimers)

      // 3. Verify rollback snapshot & export surfaces, then re-enabled workspace & T0 promotion.
      const gotA = await owner.query(api.learnV2Sources.getSource, { sourceSnapshotId: regA.sourceSnapshotId })
      let auth = await owner.mutation(api.dataExport.authorizePersonalExport, {})
      while (!auth.done) {
        auth = await owner.mutation(api.dataExport.authorizePersonalExport, {
          authorizationId: auth.authorizationId, cursor: auth.cursor ?? undefined,
        })
      }
      const exportedFolderless = await owner.query(api.dataExport.getUserDataPage, {
        collection: 'phaseGFolderlessSources',
        paginationOpts: { numItems: 8, cursor: null },
        authorizationId: auth.authorizationId,
      })
      const exportedRow = exportedFolderless.page.find(r => '_id' in r && r._id === folderlessSourceId) as Record<string, unknown>

      if (shouldWithdraw) {
        expect(gotA?.contentHash).toBeUndefined()
        expect(gotA?.publicLocator).toBeUndefined()
        await expect(owner.mutation(api.learnV2Sources.acceptSource, {
          sourceSnapshotId: regA.sourceSnapshotId,
          expectedRevision: evalA.recordRevision,
          idempotencyKey: `item1-a-accept-${scenario}`,
        })).rejects.toThrow(/cannot be accepted|revision conflict/iu)
        expect(exportedRow).toMatchObject({ rightsStatus: 'prohibited' })
        expect('verifiedExcerpt' in exportedRow).toBe(false)

        phaseGFlags.enabled = true
        const ws = await owner.query(api.learnPhaseGEmptyKb.getFolderlessVoidWorkspace, { folderlessVoidId: folderlessVoidA.voidId })
        if (!ws.enabled || !ws.workspace) throw new Error('Expected workspace')
        const row = ws.workspace.sources.find(s => s.id === folderlessSourceId)!
        expect(row.rightsWithdrawn).toBe(true)
        expect(row.verifiedExcerpt).toBe('')
        await expect(owner.mutation(api.learnPhaseGEmptyKb.promoteDiscoveredSourceToT0, {
          folderlessVoidId: folderlessVoidA.voidId, publicSourceId: row.publicSourceId, expectedSourceRevision: row.revision,
        })).rejects.toThrow(/prohibited/u)
      }
      else {
        expect(gotA?.contentHash).toBe('a'.repeat(64))
        expect(exportedRow).toMatchObject({ rightsStatus: 'permitted', verifiedExcerpt: 'Owner A folderless T1 excerpt.' })
        const accepted = await owner.mutation(api.learnV2Sources.acceptSource, {
          sourceSnapshotId: regA.sourceSnapshotId,
          expectedRevision: evalA.recordRevision,
          idempotencyKey: `item1-a-accept-${scenario}`,
        })
        expect(accepted.status).toBe('user_accepted')

        phaseGFlags.enabled = true
        const ws = await owner.query(api.learnPhaseGEmptyKb.getFolderlessVoidWorkspace, { folderlessVoidId: folderlessVoidA.voidId })
        if (!ws.enabled || !ws.workspace) throw new Error('Expected workspace')
        const row = ws.workspace.sources.find(s => s.id === folderlessSourceId)!
        expect(row.rightsWithdrawn).toBeUndefined()
        const promoted = await owner.mutation(api.learnPhaseGEmptyKb.promoteDiscoveredSourceToT0, {
          folderlessVoidId: folderlessVoidA.voidId, publicSourceId: row.publicSourceId, expectedSourceRevision: row.revision,
        })
        expect(promoted).toMatchObject({ promoted: true })
        void learningVoidId
        void blueprintRevisionId
      }
    },
  )

  test('#863 Item 2: first authoritative content correction during rollback invalidates pre-existing ordinary snapshot while preserving unchanged content and unaffected read cost', async () => {
    vi.useFakeTimers()
    vi.stubEnv('LEARN_V2_ENABLED', 'true')
    vi.stubEnv('NUXT_BETTER_AUTH_SECRET', 'synthetic-source-export-secret')
    phaseGFlags.enabled = false
    const setupResult = await setup()
    const { t, owner, blueprintRevisionId } = setupResult

    const changedUrl = 'https://first-corr-changed.example.org/manual'
    const sameUrl = 'https://first-corr-same.example.org/manual'
    const unaffectedUrl = 'https://first-corr-unaffected.example.org/other'
    const h1 = '1'.repeat(64)
    const h2 = '2'.repeat(64)

    const seedOrdinaryEvaluated = async (key: string, url: string, contentHash: string, excerpt: string) => {
      const reg = await register(setupResult, `reg-${key}`, url)
      const adm = await t.mutation(internal.learnV2Sources.replayOrAcquireFetch, {
        tokenIdentifier: identity.tokenIdentifier,
        sourceSnapshotId: reg.sourceSnapshotId,
        expectedRevision: 1,
        idempotencyKey: `fetch-${key}`,
      })
      if (adm.kind !== 'acquired') throw new Error('Expected ordinary lease')
      const committed = await t.mutation(internal.learnV2Sources.commitFetchResult, {
        tokenIdentifier: identity.tokenIdentifier,
        sourceSnapshotId: reg.sourceSnapshotId,
        expectedRevision: 1,
        idempotencyKey: `fetch-${key}`,
        leaseId: adm.leaseId,
        leaseToken: adm.leaseToken,
        requestFingerprint: adm.requestFingerprint,
        result: {
          kind: 'success',
          finalUrl: url,
          publicLocator: url,
          license: 'CC0-1.0',
          licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
          contentHash,
          contentType: 'text/html',
          wireBytes: 128,
          decodedBytes: 128,
          excerpt,
          trustClassification: 'untrusted_source_data',
          rightsStatus: 'permitted',
          rightsProvenance: 'html_license',
          rightsPolicyVersion: 'learn-v2.rights.v2',
          fetchPolicyVersion: 'learn-v2.fetch.v2',
        },
      })
      const evaluated = await owner.mutation(api.learnV2Sources.prepareFetchedSourceForReview, {
        sourceSnapshotId: reg.sourceSnapshotId,
        expectedRevision: committed.recordRevision,
        idempotencyKey: `eval-${key}`,
      })
      return { sourceSnapshotId: reg.sourceSnapshotId, evaluatedRevision: evaluated.recordRevision }
    }

    // 1. Owner A prepares 3 ordinary off-mode evaluated permitted snapshots (zero Phase G authority rows exist).
    const changedSnap = await seedOrdinaryEvaluated('changed', changedUrl, h1, 'Original changed manual excerpt.')
    const sameSnap = await seedOrdinaryEvaluated('same', sameUrl, h1, 'Unchanged manual excerpt.')
    const unaffectedSnap = await seedOrdinaryEvaluated('unaffected', unaffectedUrl, h1, 'Unaffected other excerpt.')
    expect(await t.run(ctx => ctx.db.query('phaseGSharedPublicSources').collect())).toHaveLength(0)

    const measureUnaffected = () => owner.query(async (ctx) => {
      const res = await ctx.runQuery(api.learnV2Sources.getSource, { sourceSnapshotId: unaffectedSnap.sourceSnapshotId })
      const m = await ctx.meta.getTransactionMetrics()
      return { res, cost: [m.databaseQueries.used, m.documentsRead.used, m.bytesRead.used] }
    })
    const baselineUnaffected = await measureUnaffected()

    // 2. Owner B acquires Phase G fetch leases for changedUrl and sameUrl, then Phase G rolls back mid-fetch!
    const ownerBIdentity = { tokenIdentifier: 'https://auth.example.com|first-corr-owner-b', name: 'Owner B' }
    const ownerB = t.withIdentity(ownerBIdentity)
    await ownerB.mutation(api.users.upsertUser, {})
    await t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: ownerBIdentity.tokenIdentifier, enabled: true })
    const folderB = await ownerB.mutation(api.folders.createFolder, { name: 'Folder B' })
    const voidB = await t.run(ctx => ctx.db.insert('learningVoids', {
      userId: ownerBIdentity.tokenIdentifier, folderId: folderB, title: 'Void B', status: 'draft', revision: 1, createdAt: 1, updatedAt: 1,
    }))
    const bpRevB = await t.run(async (ctx) => {
      const bp = await ctx.db.insert('learnBlueprints', { userId: ownerBIdentity.tokenIdentifier, learningVoidId: voidB, revision: 1, createdAt: 1 })
      return await ctx.db.insert('learnBlueprintRevisions', { userId: ownerBIdentity.tokenIdentifier, blueprintId: bp, learningVoidId: voidB, revision: 1, recordRevision: 1, status: 'draft', createdAt: 1, updatedAt: 1 })
    })
    const regBChanged = await ownerB.mutation(api.learnV2Sources.registerCandidate, {
      learningVoidId: voidB, blueprintRevisionId: bpRevB, url: changedUrl,
      expectedVoidRevision: 1, expectedBlueprintRecordRevision: 1, idempotencyKey: 'fc-b-reg-changed',
    })
    const regBSame = await ownerB.mutation(api.learnV2Sources.registerCandidate, {
      learningVoidId: voidB, blueprintRevisionId: bpRevB, url: sameUrl,
      expectedVoidRevision: 1, expectedBlueprintRecordRevision: 1, idempotencyKey: 'fc-b-reg-same',
    })

    phaseGFlags.enabled = true
    const leaseBChanged = await t.mutation(internal.learnV2Sources.replayOrAcquireFetch, {
      tokenIdentifier: ownerBIdentity.tokenIdentifier,
      sourceSnapshotId: regBChanged.sourceSnapshotId,
      expectedRevision: 1,
      idempotencyKey: 'fc-b-fetch-changed',
    })
    const leaseBSame = await t.mutation(internal.learnV2Sources.replayOrAcquireFetch, {
      tokenIdentifier: ownerBIdentity.tokenIdentifier,
      sourceSnapshotId: regBSame.sourceSnapshotId,
      expectedRevision: 1,
      idempotencyKey: 'fc-b-fetch-same',
    })
    if (leaseBChanged.kind !== 'acquired' || leaseBSame.kind !== 'acquired') throw new Error('Expected Phase G leases')

    // Roll back ALL Phase G capabilities mid-fetch!
    phaseGFlags.enabled = false

    // Owner B commits changed bytes (h2) on changedUrl, and unchanged bytes (h1) on sameUrl.
    await t.mutation(internal.learnV2Sources.commitFetchResult, {
      tokenIdentifier: ownerBIdentity.tokenIdentifier,
      sourceSnapshotId: regBChanged.sourceSnapshotId,
      expectedRevision: 1,
      idempotencyKey: 'fc-b-fetch-changed',
      leaseId: leaseBChanged.leaseId,
      leaseToken: leaseBChanged.leaseToken,
      requestFingerprint: leaseBChanged.requestFingerprint,
      result: {
        kind: 'success',
        finalUrl: changedUrl,
        observedUrls: [changedUrl],
        publicLocator: changedUrl,
        license: 'CC0-1.0',
        licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
        contentHash: h2,
        contentType: 'text/html',
        wireBytes: 128,
        decodedBytes: 128,
        excerpt: 'Updated manual content.',
        trustClassification: 'untrusted_source_data',
        rightsStatus: 'permitted',
        rightsProvenance: 'html_license',
        rightsPolicyVersion: 'learn-v2.rights.v2',
        fetchPolicyVersion: 'learn-v2.fetch.v2',
      },
    })
    await t.mutation(internal.learnV2Sources.commitFetchResult, {
      tokenIdentifier: ownerBIdentity.tokenIdentifier,
      sourceSnapshotId: regBSame.sourceSnapshotId,
      expectedRevision: 1,
      idempotencyKey: 'fc-b-fetch-same',
      leaseId: leaseBSame.leaseId,
      leaseToken: leaseBSame.leaseToken,
      requestFingerprint: leaseBSame.requestFingerprint,
      result: {
        kind: 'success',
        finalUrl: sameUrl,
        observedUrls: [sameUrl],
        publicLocator: sameUrl,
        license: 'CC0-1.0',
        licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
        contentHash: h1,
        contentType: 'text/html',
        wireBytes: 128,
        decodedBytes: 128,
        excerpt: 'Unchanged manual excerpt.',
        trustClassification: 'untrusted_source_data',
        rightsStatus: 'permitted',
        rightsProvenance: 'html_license',
        rightsPolicyVersion: 'learn-v2.rights.v2',
        fetchPolicyVersion: 'learn-v2.fetch.v2',
      },
    })
    await t.finishAllScheduledFunctions(vi.runAllTimers)

    // 3. Changed snapshot MUST be invalidated in DB, withheld across reads/review, rejected by acceptSource, and prohibited on export!
    const rawChanged = await t.run(ctx => ctx.db.get(changedSnap.sourceSnapshotId))
    expect(rawChanged).toMatchObject({ rightsStatus: 'prohibited', effectiveStatus: 'unavailable' })
    const gotChanged = await owner.query(api.learnV2Sources.getSource, { sourceSnapshotId: changedSnap.sourceSnapshotId })
    expect(gotChanged?.contentHash).toBeUndefined()
    expect(gotChanged?.publicLocator).toBeUndefined()
    const review = await owner.query(api.learnV2Sources.listSourceReview, {
      blueprintRevisionId,
      paginationOpts: { cursor: null, numItems: 16 },
    })
    const changedReview = review.page.find(r => r._id === changedSnap.sourceSnapshotId)
    expect(changedReview?.contentHash).toBeUndefined()
    expect(changedReview?.excerpt).toBeNull()
    expect(changedReview?.rights.access).toBe('evidence_unavailable')
    await expect(owner.mutation(api.learnV2Sources.acceptSource, {
      sourceSnapshotId: changedSnap.sourceSnapshotId,
      expectedRevision: changedSnap.evaluatedRevision,
      idempotencyKey: 'fc-accept-changed',
    })).rejects.toThrow(/cannot be accepted|revision conflict/iu)

    let auth = await owner.mutation(api.dataExport.authorizePersonalExport, {})
    while (!auth.done) {
      auth = await owner.mutation(api.dataExport.authorizePersonalExport, {
        authorizationId: auth.authorizationId, cursor: auth.cursor ?? undefined,
      })
    }
    const exportedSnaps = await owner.query(api.dataExport.getUserDataPage, {
      collection: 'learnSourceSnapshots',
      paginationOpts: { numItems: 16, cursor: null },
      authorizationId: auth.authorizationId,
    })
    const exportedChanged = exportedSnaps.page.find(r => '_id' in r && r._id === changedSnap.sourceSnapshotId)
    expect(exportedChanged).toMatchObject({ rightsStatus: 'prohibited', effectiveStatus: 'unavailable' })

    // 4. Conservative symmetric revalidation: pre-Phase-G ordinary snapshot on sameUrl lacks persisted
    //    rightsMetadataHash (off-mode write parity), so once Phase G establishes authoritative rights
    //    metadata on sameUrl it is symmetrically invalidated for revalidation without CC0 bias;
    //    whereas a Phase G-admitted snapshot with matching publicAccess.rightsMetadataHash stays permitted!
    const rawSame = await t.run(ctx => ctx.db.get(sameSnap.sourceSnapshotId))
    expect(rawSame).toMatchObject({ rightsStatus: 'prohibited', effectiveStatus: 'unavailable' })

    // 5. Unaffected backfilled snapshot stays 100% permitted (and a fresh post-rollback ordinary snapshot keeps exact +0 baseline cost)!
    const rawUnaffected = await t.run(ctx => ctx.db.get(unaffectedSnap.sourceSnapshotId))
    expect(rawUnaffected?.rightsStatus).toBe('permitted')
    expect(rawUnaffected?.publicAccess?.backfilled).toBe(true)
    const afterUnaffected = await measureUnaffected()
    expect(afterUnaffected.res).toEqual(baselineUnaffected.res)

    const freshOffSnap = await seedOrdinaryEvaluated('fresh-off', 'https://first-corr-fresh-off.example.org/other', h1, 'Fresh off-mode excerpt.')
    const rawFreshOff = await t.run(ctx => ctx.db.get(freshOffSnap.sourceSnapshotId))
    expect(rawFreshOff?.publicRightsKey).toBeUndefined()
    expect(rawFreshOff?.publicAccess).toBeUndefined()
    const freshOffMeasured = await owner.query(async (ctx) => {
      await ctx.runQuery(api.learnV2Sources.getSource, { sourceSnapshotId: freshOffSnap.sourceSnapshotId })
      const m = await ctx.meta.getTransactionMetrics()
      return [m.databaseQueries.used, m.documentsRead.used, m.bytesRead.used]
    })
    expect(freshOffMeasured[0]).toBe(baselineUnaffected.cost[0])
  })

  test('#861: pre-activation backfill + pre-drain rollback withdrawal suppresses 73rd & 84th matching snapshots AND percent-encoded /%6Danual behind 9 unrelated rows across getSource, listSources, listSourceReview, acceptSource, and dataExport with zero barrier rows', async () => {
    vi.useFakeTimers()
    vi.stubEnv('LEARN_V2_ENABLED', 'true')
    phaseGFlags.enabled = false
    const setupResult = await setup()
    const { t, owner, learningVoidId, blueprintRevisionId } = setupResult
    const now = Date.now()

    const overflow73Url = 'https://overflow73-861.example.org/manual'
    const encodedTargetUrl = 'https://encoded-861.example.org/%6Danual'
    const canonicalEncodedUrl = 'https://encoded-861.example.org/manual'

    // 1. Seed 84 matching unkeyed permitted evaluated snapshots for overflow73Url,
    //    plus 9 unrelated unkeyed snapshots followed by 1 percent-encoded /%6Danual snapshot.
    const { snap73Id, snap84Id, encodedSnapId, unrelatedSnapId } = await t.run(async (ctx) => {
      let id73!: Id<'learnSourceSnapshots'>
      let id84!: Id<'learnSourceSnapshots'>
      for (let i = 0; i < 84; i++) {
        const idRow = await ctx.db.insert('learnSourceIdentities', {
          userId: identity.tokenIdentifier,
          learningVoidId,
          origin: 'user_url',
          externalKey: `ov73-ext-${i}`,
          canonicalUrl: overflow73Url,
          publicLocator: 'https://overflow73-861.example.org/',
          privateLocator: overflow73Url,
        })
        const snapId = await ctx.db.insert('learnSourceSnapshots', {
          userId: identity.tokenIdentifier,
          sourceIdentityId: idRow,
          learningVoidId,
          blueprintRevisionId,
          revision: 1,
          recordRevision: 2,
          status: 'evaluated',
          effectiveStatus: 'evaluated',
          contentHash: 'a'.repeat(64),
          publicLocator: 'https://overflow73-861.example.org/',
          privateLocator: overflow73Url,
          contentType: 'text/html',
          rightsStatus: 'permitted',
          rightsProvenance: 'html_license',
          rightsPolicyVersion: 'learn-v2.rights.v2',
          fetchPolicyVersion: 'learn-v2.fetch.v2',
          conflictStatus: 'clear',
          createdAt: now + i,
          updatedAt: now + i,
        })
        await ctx.db.insert('learnSourceExcerpts', {
          userId: identity.tokenIdentifier,
          sourceSnapshotId: snapId,
          locator: 'https://overflow73-861.example.org/',
          privateLocator: overflow73Url,
          excerpt: `Overflow 73 excerpt #${i}`,
          rightsStatus: 'permitted',
          trustClassification: 'untrusted_source_data',
        })
        if (i === 72) id73 = snapId
        if (i === 83) id84 = snapId
      }

      const otherOriginIdentityId = await ctx.db.insert('learnSourceIdentities', {
        userId: identity.tokenIdentifier,
        learningVoidId,
        origin: 'user_url',
        externalKey: 'unrel861-origin-ext',
        canonicalUrl: 'https://unrelated-861.example.org/row-0',
        publicLocator: 'https://unrelated-861.example.org/',
        privateLocator: 'https://unrelated-861.example.org/row-0',
      })
      const firstUnrelatedId = await ctx.db.insert('learnSourceSnapshots', {
        userId: identity.tokenIdentifier,
        sourceIdentityId: otherOriginIdentityId,
        learningVoidId,
        revision: 1,
        recordRevision: 2,
        status: 'evaluated',
        effectiveStatus: 'evaluated',
        contentHash: 'b'.repeat(64),
        publicLocator: 'https://unrelated-861.example.org/',
        privateLocator: 'https://unrelated-861.example.org/row-0',
        contentType: 'text/html',
        rightsStatus: 'permitted',
        rightsProvenance: 'html_license',
        rightsPolicyVersion: 'learn-v2.rights.v2',
        fetchPolicyVersion: 'learn-v2.fetch.v2',
        conflictStatus: 'clear',
        createdAt: now + 99,
        updatedAt: now + 99,
      })

      // Seed 9 same-origin rows sorting before /%6Danual ('!' < '%') so /%6Danual defers to continuation!
      for (let i = 0; i < 9; i++) {
        const u = `https://encoded-861.example.org/!row-${String(i).padStart(2, '0')}`
        const idRow = await ctx.db.insert('learnSourceIdentities', {
          userId: identity.tokenIdentifier,
          learningVoidId,
          origin: 'user_url',
          externalKey: `unrel861-ext-${i}`,
          canonicalUrl: u,
          publicLocator: 'https://encoded-861.example.org/',
          privateLocator: u,
        })
        await ctx.db.insert('learnSourceSnapshots', {
          userId: identity.tokenIdentifier,
          sourceIdentityId: idRow,
          learningVoidId,
          revision: 1,
          recordRevision: 2,
          status: 'evaluated',
          effectiveStatus: 'evaluated',
          contentHash: 'b'.repeat(64),
          publicLocator: 'https://encoded-861.example.org/',
          privateLocator: u,
          contentType: 'text/html',
          rightsStatus: 'permitted',
          rightsProvenance: 'html_license',
          rightsPolicyVersion: 'learn-v2.rights.v2',
          fetchPolicyVersion: 'learn-v2.fetch.v2',
          conflictStatus: 'clear',
          createdAt: now + 100 + i,
          updatedAt: now + 100 + i,
        })
      }

      const encIdentityId = await ctx.db.insert('learnSourceIdentities', {
        userId: identity.tokenIdentifier,
        learningVoidId,
        origin: 'user_url',
        externalKey: 'enc861-ext',
        canonicalUrl: encodedTargetUrl,
        publicLocator: 'https://encoded-861.example.org/',
        privateLocator: encodedTargetUrl,
      })
      const encSnapId = await ctx.db.insert('learnSourceSnapshots', {
        userId: identity.tokenIdentifier,
        sourceIdentityId: encIdentityId,
        learningVoidId,
        blueprintRevisionId,
        revision: 1,
        recordRevision: 2,
        status: 'evaluated',
        effectiveStatus: 'evaluated',
        contentHash: 'c'.repeat(64),
        publicLocator: 'https://encoded-861.example.org/',
        privateLocator: encodedTargetUrl,
        contentType: 'text/html',
        rightsStatus: 'permitted',
        rightsProvenance: 'html_license',
        rightsPolicyVersion: 'learn-v2.rights.v2',
        fetchPolicyVersion: 'learn-v2.fetch.v2',
        conflictStatus: 'clear',
        createdAt: now + 200,
        updatedAt: now + 200,
      })
      await ctx.db.insert('learnSourceExcerpts', {
        userId: identity.tokenIdentifier,
        sourceSnapshotId: encSnapId,
        locator: 'https://encoded-861.example.org/',
        privateLocator: encodedTargetUrl,
        excerpt: 'Percent-encoded manual secret excerpt.',
        rightsStatus: 'permitted',
        trustClassification: 'untrusted_source_data',
      })
      return { snap73Id: id73, snap84Id: id84, encodedSnapId: encSnapId, unrelatedSnapId: firstUnrelatedId }
    })

    const measureUnrelated = () => owner.query(async (ctx) => {
      const res = await ctx.runQuery(api.learnV2Sources.getSource, { sourceSnapshotId: unrelatedSnapId })
      const m = await ctx.meta.getTransactionMetrics()
      return { res, cost: [m.databaseQueries.used, m.documentsRead.used, m.bytesRead.used] }
    })
    const baselineUnrelated = await measureUnrelated()

    // 2. Second owner prepares candidates; Phase G admission FAILS CLOSED before pre-activation backfill!
    const otherIdentity = { tokenIdentifier: 'https://auth.example.com|owner-861', name: 'Other 861' }
    const otherOwner = t.withIdentity(otherIdentity)
    await otherOwner.mutation(api.users.upsertUser, {})
    await t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: otherIdentity.tokenIdentifier, enabled: true })
    const otherFolder = await otherOwner.mutation(api.folders.createFolder, { name: 'Other 861' })
    const otherVoid = await t.run(ctx => ctx.db.insert('learningVoids', {
      userId: otherIdentity.tokenIdentifier, folderId: otherFolder, title: 'Other Void', status: 'draft', revision: 1, createdAt: 1, updatedAt: 1,
    }))
    const otherBpRev = await t.run(async (ctx) => {
      const bp = await ctx.db.insert('learnBlueprints', { userId: otherIdentity.tokenIdentifier, learningVoidId: otherVoid, revision: 1, createdAt: 1 })
      return await ctx.db.insert('learnBlueprintRevisions', { userId: otherIdentity.tokenIdentifier, blueprintId: bp, learningVoidId: otherVoid, revision: 1, recordRevision: 1, status: 'draft', createdAt: 1, updatedAt: 1 })
    })
    const reg73 = await otherOwner.mutation(api.learnV2Sources.registerCandidate, {
      learningVoidId: otherVoid, blueprintRevisionId: otherBpRev, url: overflow73Url,
      expectedVoidRevision: 1, expectedBlueprintRecordRevision: 1, idempotencyKey: '861-reg-73',
    })
    const regEnc = await otherOwner.mutation(api.learnV2Sources.registerCandidate, {
      learningVoidId: otherVoid, blueprintRevisionId: otherBpRev, url: canonicalEncodedUrl,
      expectedVoidRevision: 1, expectedBlueprintRecordRevision: 1, idempotencyKey: '861-reg-enc',
    })

    phaseGFlags.enabled = true
    const blockedBeforeBackfill = await t.mutation(internal.learnV2Sources.replayOrAcquireFetch, {
      tokenIdentifier: otherIdentity.tokenIdentifier, sourceSnapshotId: reg73.sourceSnapshotId, expectedRevision: 1, idempotencyKey: '861-fetch-73-blocked',
    })
    expect(blockedBeforeBackfill).toEqual({ kind: 'retryable_denial', reason: 'provenance_backfill_required' })

    // Run pre-activation provenance backfill in bounded pages -> stamps normalized reprKey on ALL 84 + /%6Danual!
    const bf = await t.mutation(internal.learnPhaseGSearch.backfillPhaseGSourceProvenance, {})
    expect(bf).toMatchObject({ ok: true, enabled: true, continuationScheduled: true })
    await t.finishAllScheduledFunctions(vi.runAllTimers)

    const canonicalEncReprKey = await sourceRepresentationRightsKey(canonicalEncodedUrl)
    expect((await t.run(ctx => ctx.db.get(snap73Id)))?.publicAccess?.backfilled).toBe(true)
    expect((await t.run(ctx => ctx.db.get(snap84Id)))?.publicAccess?.backfilled).toBe(true)
    expect((await t.run(ctx => ctx.db.get(encodedSnapId)))?.publicRightsKey).toBe(canonicalEncReprKey)

    const lease73 = await t.mutation(internal.learnV2Sources.replayOrAcquireFetch, {
      tokenIdentifier: otherIdentity.tokenIdentifier, sourceSnapshotId: reg73.sourceSnapshotId, expectedRevision: 1, idempotencyKey: '861-fetch-73',
    })
    const leaseEnc = await t.mutation(internal.learnV2Sources.replayOrAcquireFetch, {
      tokenIdentifier: otherIdentity.tokenIdentifier, sourceSnapshotId: regEnc.sourceSnapshotId, expectedRevision: 1, idempotencyKey: '861-fetch-enc',
    })
    if (lease73.kind !== 'acquired' || leaseEnc.kind !== 'acquired') throw new Error('Expected pre-rollback leases')

    // Roll back ALL Phase G capabilities!
    phaseGFlags.enabled = false

    // Withdraw both /manual URLs via pre-rollback leases — DO NOT drain scheduled continuations yet!
    const w73 = await t.mutation(internal.learnPhaseGSearch.invalidateSharedPublicSourceRights, {
      urls: [overflow73Url],
      tokenIdentifier: otherIdentity.tokenIdentifier,
      fetchLeaseId: lease73.leaseId,
      fetchLeaseToken: lease73.leaseToken,
      reason: 'robots_denied',
      nowMs: now + 500,
    })
    const wEnc = await t.mutation(internal.learnPhaseGSearch.invalidateSharedPublicSourceRights, {
      urls: [canonicalEncodedUrl],
      tokenIdentifier: otherIdentity.tokenIdentifier,
      fetchLeaseId: leaseEnc.leaseId,
      fetchLeaseToken: leaseEnc.leaseToken,
      reason: 'rights_prohibited',
      nowMs: now + 600,
    })
    expect(w73).toMatchObject({ kind: 'invalidated', continuationScheduled: true })
    expect(wEnc).toMatchObject({ kind: 'invalidated', continuationScheduled: true })

    // Zero runtime barrier rows exist in phaseGSharedPublicSources!
    expect(await t.run(async ctx =>
      (await ctx.db.query('phaseGSharedPublicSources').collect()).filter(r => isPhaseGMetaKey(r.canonicalUrl))))
      .toHaveLength(0)

    const collectExportedCollection = async (collection: 'learnSourceSnapshots' | 'learnSourceExcerpts') => {
      let auth = await owner.mutation(api.dataExport.authorizePersonalExport, {})
      while (!auth.done) {
        auth = await owner.mutation(api.dataExport.authorizePersonalExport, {
          authorizationId: auth.authorizationId,
          cursor: auth.cursor ?? undefined,
        })
      }
      const rows: Array<Record<string, unknown>> = []
      let cursor: string | null = null
      while (true) {
        const page: { page: Array<Record<string, unknown>>, isDone: boolean, continueCursor: string } = await owner.query(api.dataExport.getUserDataPage, {
          collection,
          paginationOpts: { cursor, numItems: 8 },
          authorizationId: auth.authorizationId,
        })
        rows.push(...page.page)
        if (page.isDone || !page.continueCursor) break
        cursor = page.continueCursor
      }
      return rows
    }

    const assertExportSuppressed = async (tag: string) => {
      const exportedSnapshots = await collectExportedCollection('learnSourceSnapshots')
      for (const targetId of [snap73Id, snap84Id, encodedSnapId]) {
        const row = exportedSnapshots.find(r => r._id === targetId)
        expect(row, `${tag} exported snapshot ${String(targetId)}`).toBeDefined()
        expect(row, `${tag} exported snapshot status`).toMatchObject({
          rightsStatus: 'prohibited',
          effectiveStatus: 'unavailable',
        })
        expect(row).not.toHaveProperty('contentHash')
        expect(row).not.toHaveProperty('sourceRevision')
        expect(row).not.toHaveProperty('publicLocator')
      }
      const exportedExcerpts = await collectExportedCollection('learnSourceExcerpts')
      const [excerpt73, excerpt84, excerptEnc] = await t.run(async ctx => [
        await ctx.db.query('learnSourceExcerpts').withIndex('by_userId_and_sourceSnapshotId', q => q.eq('userId', identity.tokenIdentifier).eq('sourceSnapshotId', snap73Id)).unique(),
        await ctx.db.query('learnSourceExcerpts').withIndex('by_userId_and_sourceSnapshotId', q => q.eq('userId', identity.tokenIdentifier).eq('sourceSnapshotId', snap84Id)).unique(),
        await ctx.db.query('learnSourceExcerpts').withIndex('by_userId_and_sourceSnapshotId', q => q.eq('userId', identity.tokenIdentifier).eq('sourceSnapshotId', encodedSnapId)).unique(),
      ])
      for (const ex of [excerpt73, excerpt84, excerptEnc]) {
        const row = exportedExcerpts.find(r => r._id === ex?._id)
        expect(row, `${tag} exported excerpt`).toMatchObject({ rightsStatus: 'prohibited' })
        expect(row).not.toHaveProperty('excerpt')
        expect(row).not.toHaveProperty('locator')
        expect(row).not.toHaveProperty('privateLocator')
      }
      expect(JSON.stringify(exportedExcerpts)).not.toContain('Overflow 73 excerpt #72')
      expect(JSON.stringify(exportedExcerpts)).not.toContain('Overflow 73 excerpt #83')
      expect(JSON.stringify(exportedExcerpts)).not.toContain('Percent-encoded manual secret excerpt.')
    }

    const assertSuppressedAll4 = async (targetId: Id<'learnSourceSnapshots'>, tag: string) => {
      const got = await owner.query(api.learnV2Sources.getSource, { sourceSnapshotId: targetId })
      expect(got?.contentHash, `${tag} getSource contentHash`).toBeUndefined()
      expect(got?.publicLocator, `${tag} getSource publicLocator`).toBeUndefined()

      let cursor: string | null = null
      let listedRow: { _id: Id<'learnSourceSnapshots'>, contentHash?: string, publicLocator?: string } | undefined
      while (!listedRow) {
        const listed: {
          page: Array<{ _id: Id<'learnSourceSnapshots'>, contentHash?: string, publicLocator?: string }>
          isDone: boolean
          continueCursor: string
        } = await owner.query(api.learnV2Sources.listSources, {
          learningVoidId,
          paginationOpts: { cursor, numItems: 16 },
        })
        listedRow = listed.page.find(r => r._id === targetId)
        if (listed.isDone || !listed.continueCursor) break
        cursor = listed.continueCursor
      }
      expect(listedRow, `${tag} listSources row`).toBeDefined()
      expect(listedRow?.contentHash, `${tag} listSources contentHash`).toBeUndefined()
      expect(listedRow?.publicLocator, `${tag} listSources publicLocator`).toBeUndefined()

      let revCursor: string | null = null
      let reviewRow: { _id: Id<'learnSourceSnapshots'>, contentHash?: string, publicLocator?: string, excerpt: string | null, rights: { access: string } } | undefined
      while (!reviewRow) {
        const rev: {
          page: Array<{ _id: Id<'learnSourceSnapshots'>, contentHash?: string, publicLocator?: string, excerpt: string | null, rights: { access: string } }>
          isDone: boolean
          continueCursor: string
        } = await owner.query(api.learnV2Sources.listSourceReview, {
          blueprintRevisionId,
          paginationOpts: { cursor: revCursor, numItems: 16 },
        })
        reviewRow = rev.page.find(r => r._id === targetId)
        if (rev.isDone || !rev.continueCursor) break
        revCursor = rev.continueCursor
      }
      expect(reviewRow, `${tag} listSourceReview row`).toBeDefined()
      expect(reviewRow?.contentHash, `${tag} listSourceReview contentHash`).toBeUndefined()
      expect(reviewRow?.publicLocator, `${tag} listSourceReview publicLocator`).toBeUndefined()
      expect(reviewRow?.excerpt, `${tag} listSourceReview excerpt`).toBeNull()
      expect(reviewRow?.rights.access, `${tag} listSourceReview rights.access`).toBe('evidence_unavailable')

      await expect(owner.mutation(api.learnV2Sources.acceptSource, {
        sourceSnapshotId: targetId,
        expectedRevision: 2,
        idempotencyKey: `accept-861-${tag}`,
      })).rejects.toThrow(/cannot be accepted|revision conflict/iu)
    }

    // 3. BEFORE continuation drains: 73rd, 84th, AND /%6Danual MUST ALL be suppressed across all 4 surfaces AND personal export!
    await assertSuppressedAll4(snap73Id, '73rd-pre-drain')
    await assertSuppressedAll4(snap84Id, '84th-pre-drain')
    await assertSuppressedAll4(encodedSnapId, 'encoded-pre-drain')
    await assertExportSuppressed('pre-drain')

    // 4. Drain all continuations and verify all are permanently prohibited while unrelated stays permitted!
    await t.finishAllScheduledFunctions(vi.runAllTimers)
    expect((await t.run(ctx => ctx.db.get(snap73Id)))?.rightsStatus).toBe('prohibited')
    expect((await t.run(ctx => ctx.db.get(snap84Id)))?.rightsStatus).toBe('prohibited')
    expect((await t.run(ctx => ctx.db.get(encodedSnapId)))?.rightsStatus).toBe('prohibited')
    await assertSuppressedAll4(snap73Id, '73rd-post-drain')
    await assertSuppressedAll4(snap84Id, '84th-post-drain')
    await assertSuppressedAll4(encodedSnapId, 'encoded-post-drain')
    await assertExportSuppressed('post-drain')

    const afterUnrelated = await measureUnrelated()
    expect((await t.run(ctx => ctx.db.get(unrelatedSnapId)))?.rightsStatus).toBe('permitted')
    expect(afterUnrelated.res).toEqual(baselineUnrelated.res)
  })

  test('#863 Item 4: getSource and listSources short-circuit canReadSourceEvidence when teaching disclosure is refused while still enforcing publisher authority', async () => {
    vi.stubEnv('LEARN_V2_ENABLED', 'true')
    phaseGFlags.enabled = false
    const setupResult = await setup()
    const { t, owner, learningVoidId, blueprintRevisionId } = setupResult
    const now = Date.now()

    // Seed 4 ordinary non-web snapshots (matching stored-work off-parity shape: no https locators).
    const snapshotIds = await t.run(async (ctx) => {
      const ids: Id<'learnSourceSnapshots'>[] = []
      for (let i = 0; i < 4; i++) {
        const idRow = await ctx.db.insert('learnSourceIdentities', {
          userId: identity.tokenIdentifier,
          learningVoidId,
          origin: 'user_url',
          externalKey: `item4-ord-${i}`,
        })
        const snapId = await ctx.db.insert('learnSourceSnapshots', {
          userId: identity.tokenIdentifier,
          sourceIdentityId: idRow,
          learningVoidId,
          blueprintRevisionId,
          revision: 1,
          recordRevision: 1,
          status: 'user_accepted',
          effectiveStatus: 'user_accepted',
          contentHash: 'a'.repeat(64),
          rightsStatus: 'permitted',
          conflictStatus: 'clear',
          createdAt: now + i,
        })
        ids.push(snapId)
      }
      return ids
    })

    const measure = async () => {
      const got = await owner.query(async (ctx) => {
        const res = await ctx.runQuery(api.learnV2Sources.getSource, { sourceSnapshotId: snapshotIds[0]! })
        const m = await ctx.meta.getTransactionMetrics()
        return { res, queries: m.databaseQueries.used }
      })
      const listed = await owner.query(async (ctx) => {
        const res = await ctx.runQuery(api.learnV2Sources.listSources, {
          learningVoidId,
          paginationOpts: { cursor: null, numItems: 8 },
        })
        const m = await ctx.meta.getTransactionMetrics()
        return { res, queries: m.databaseQueries.used }
      })
      return { got, listed }
    }

    // 1. Ordinary user (no stored teachingExecutionRef): getSource=9, listSources=12 (for 4 rows).
    const ordinary = await measure()
    expect(ordinary.got.queries).toBe(9)
    expect(ordinary.listed.queries).toBe(12)

    // 2. Stored-treatment work stamped on Learning Void -> canReadAssessmentTeaching refuses teaching disclosure!
    //    Short-circuiting canReadSourceEvidence MUST reduce getSource from 8 -> 7 and listSources from 11 -> 7!
    await t.run(ctx => ctx.db.patch(learningVoidId, {
      teachingExecutionRef: {
        version: 'learn-v2.teaching-execution.v1',
        kind: 'treatment',
        epochId: 'epoch-stored-work-test',
        digest: 'a'.repeat(64),
      },
    }))
    const storedTreatment = await measure()
    expect(storedTreatment.got.queries).toBe(7)
    expect(storedTreatment.listed.queries).toBe(7)

    // 3. Publisher authority MUST STILL be enforced independently even while teaching disclosure is refused!
    const withdrawnSnapId = await t.run(async (ctx) => {
      const idRow = await ctx.db.insert('learnSourceIdentities', {
        userId: identity.tokenIdentifier,
        learningVoidId,
        origin: 'user_url',
        externalKey: 'item4-prohibited-web',
        canonicalUrl: 'https://item4-withdrawn.example.org/doc',
        publicLocator: 'https://item4-withdrawn.example.org/',
      })
      return await ctx.db.insert('learnSourceSnapshots', {
        userId: identity.tokenIdentifier,
        sourceIdentityId: idRow,
        learningVoidId,
        blueprintRevisionId,
        revision: 1,
        recordRevision: 2,
        status: 'user_accepted',
        effectiveStatus: 'user_accepted',
        contentHash: 'f'.repeat(64),
        publicLocator: 'https://item4-withdrawn.example.org/',
        privateLocator: 'https://item4-withdrawn.example.org/doc',
        rightsStatus: 'prohibited',
        rightsProvenance: 'noarchive',
        publicRightsKey: 'denied',
        fetchPolicyVersion: 'learn-v2.fetch.v2',
        conflictStatus: 'clear',
        createdAt: now + 10,
      })
    })
    const gotWithdrawn = await owner.query(api.learnV2Sources.getSource, { sourceSnapshotId: withdrawnSnapId })
    expect(gotWithdrawn?.contentHash).toBeUndefined()
    expect(gotWithdrawn?.publicLocator).toBeUndefined()
    const listedWithdrawn = await owner.query(api.learnV2Sources.listSources, {
      learningVoidId,
      paginationOpts: { cursor: null, numItems: 8 },
    })
    const withdrawnRow = listedWithdrawn.page.find(r => r._id === withdrawnSnapId)
    expect(withdrawnRow).toBeDefined()
    expect(withdrawnRow?.contentHash).toBeUndefined()
    expect(withdrawnRow?.publicLocator).toBeUndefined()
  })

  test('M1: off-mode ordinary CC0 web sources (single-origin AND 4-origin) incur EXACT +0 ranges, +0 docs, +0 bytes, and +0 writes across all 7 ops', async () => {
    vi.useFakeTimers()
    vi.stubEnv('LEARN_V2_ENABLED', 'true')
    phaseGFlags.enabled = false

    const measureAll = async (mode: 'non_web' | 'single_origin' | 'four_origins') => {
      const setupResult = await setup()
      const { t, owner, learningVoidId, blueprintRevisionId } = setupResult
      const now = Date.now()
      const snapshotIds: Id<'learnSourceSnapshots'>[] = []
      const isWeb = mode !== 'non_web'
      await t.run(async (ctx) => {
        for (let i = 0; i < 4; i++) {
          const origin = mode === 'four_origins'
            ? `https://m1-origin-${i}.example.org/`
            : 'https://m1-budget.example.org/'
          const url = `${origin}lesson-${i}`
          const idRow = await ctx.db.insert('learnSourceIdentities', {
            userId: identity.tokenIdentifier,
            learningVoidId,
            origin: 'user_url',
            externalKey: `m1-ext-${mode}-${i}`,
            ...(isWeb ? { canonicalUrl: url, publicLocator: origin, privateLocator: url } : {}),
          })
          const snapId = await ctx.db.insert('learnSourceSnapshots', {
            userId: identity.tokenIdentifier,
            sourceIdentityId: idRow,
            learningVoidId,
            blueprintRevisionId,
            revision: 1,
            recordRevision: 2,
            status: 'evaluated',
            effectiveStatus: 'evaluated',
            contentHash: 'a'.repeat(64),
            ...(isWeb
              ? {
                  publicLocator: origin,
                  privateLocator: url,
                  fetchPolicyVersion: 'learn-v2.fetch.v2',
                }
              : {}),
            contentType: 'text/html',
            rightsStatus: 'permitted',
            rightsProvenance: 'html_license',
            rightsPolicyVersion: 'learn-v2.rights.v2',
            conflictStatus: 'clear',
            createdAt: now + i,
            updatedAt: now + i,
          })
          await ctx.db.insert('learnSourceExcerpts', {
            userId: identity.tokenIdentifier,
            sourceSnapshotId: snapId,
            locator: isWeb ? origin : `sha256:${'a'.repeat(64)}`,
            ...(isWeb ? { privateLocator: url } : {}),
            excerpt: `Excerpt ${i}`,
            rightsStatus: 'permitted',
            trustClassification: 'untrusted_source_data',
          })
          snapshotIds.push(snapId)
        }
      })

      const getSourceMetrics = await owner.query(async (ctx) => {
        await ctx.runQuery(api.learnV2Sources.getSource, { sourceSnapshotId: snapshotIds[0]! })
        const m = await ctx.meta.getTransactionMetrics()
        return { queries: m.databaseQueries.used, docs: m.documentsRead.used, bytes: m.bytesRead.used }
      })
      const listSourcesMetrics = await owner.query(async (ctx) => {
        await ctx.runQuery(api.learnV2Sources.listSources, {
          learningVoidId,
          paginationOpts: { cursor: null, numItems: 8 },
        })
        const m = await ctx.meta.getTransactionMetrics()
        return { queries: m.databaseQueries.used, docs: m.documentsRead.used, bytes: m.bytesRead.used }
      })
      const filteredPage1 = await owner.query(api.learnV2Sources.listSources, {
        learningVoidId,
        status: 'evaluated',
        paginationOpts: { cursor: null, numItems: 8 },
      })
      const listFilteredMetrics = await owner.query(async (ctx) => {
        await ctx.runQuery(api.learnV2Sources.listSources, {
          learningVoidId,
          status: 'evaluated',
          paginationOpts: { cursor: filteredPage1.page.length ? null : filteredPage1.continueCursor, numItems: 8 },
        })
        const m = await ctx.meta.getTransactionMetrics()
        return { queries: m.databaseQueries.used, docs: m.documentsRead.used, bytes: m.bytesRead.used }
      })
      const listReviewMetrics = await owner.query(async (ctx) => {
        await ctx.runQuery(api.learnV2Sources.listSourceReview, {
          blueprintRevisionId,
          paginationOpts: { cursor: null, numItems: 8 },
        })
        const m = await ctx.meta.getTransactionMetrics()
        return { queries: m.databaseQueries.used, docs: m.documentsRead.used, bytes: m.bytesRead.used }
      })
      const acceptMetrics = await owner.mutation(async (ctx) => {
        await ctx.runMutation(api.learnV2Sources.acceptSource, {
          sourceSnapshotId: snapshotIds[0]!,
          expectedRevision: 2,
          idempotencyKey: `m1-accept-${mode}`,
        })
        const m = await ctx.meta.getTransactionMetrics()
        return { queries: m.databaseQueries.used, docs: m.documentsRead.used, bytes: m.bytesRead.used, writes: m.documentsWritten.used }
      })

      let auth = await owner.mutation(api.dataExport.authorizePersonalExport, {})
      while (!auth.done) {
        auth = await owner.mutation(api.dataExport.authorizePersonalExport, {
          authorizationId: auth.authorizationId, cursor: auth.cursor ?? undefined,
        })
      }
      const exportSnapshotsMetrics = await owner.query(async (ctx) => {
        await ctx.runQuery(api.dataExport.getUserDataPage, {
          collection: 'learnSourceSnapshots',
          paginationOpts: { cursor: null, numItems: 8 },
          authorizationId: auth.authorizationId,
        })
        const m = await ctx.meta.getTransactionMetrics()
        return { queries: m.databaseQueries.used, docs: m.documentsRead.used, bytes: m.bytesRead.used }
      })
      const exportExcerptsMetrics = await owner.query(async (ctx) => {
        await ctx.runQuery(api.dataExport.getUserDataPage, {
          collection: 'learnSourceExcerpts',
          paginationOpts: { cursor: null, numItems: 8 },
          authorizationId: auth.authorizationId,
        })
        const m = await ctx.meta.getTransactionMetrics()
        return { queries: m.databaseQueries.used, docs: m.documentsRead.used, bytes: m.bytesRead.used }
      })

      return {
        getSourceMetrics,
        listSourcesMetrics,
        listFilteredMetrics,
        listReviewMetrics,
        acceptMetrics,
        exportSnapshotsMetrics,
        exportExcerptsMetrics,
      }
    }

    const nonWeb = await measureAll('non_web')
    const singleOrigin = await measureAll('single_origin')
    const fourOrigins = await measureAll('four_origins')

    // Exact 0618dda5 pinned-base ordinary read counts on 4 sources:
    // getSource=9, listSources=12, listSources(status)=12, listSourceReview=24, acceptSource=10, exportSnapshots=43, exportExcerpts=43.
    // Non-web, single-origin web, AND 4-origin web ALL hold EXACT +0 ranges, +0 docs, +0 writes!
    for (const [label, sample] of [['single_origin', singleOrigin], ['four_origins', fourOrigins]] as const) {
      expect(sample.getSourceMetrics.queries, `${label} getSource`).toBe(9)
      expect(sample.getSourceMetrics.docs, `${label} getSource docs`).toBe(nonWeb.getSourceMetrics.docs)

      expect(sample.listSourcesMetrics.queries, `${label} listSources`).toBe(12)
      expect(sample.listSourcesMetrics.docs, `${label} listSources docs`).toBe(nonWeb.listSourcesMetrics.docs)

      expect(sample.listFilteredMetrics.queries, `${label} listFiltered`).toBe(12)
      expect(sample.listFilteredMetrics.docs, `${label} listFiltered docs`).toBe(nonWeb.listFilteredMetrics.docs)

      expect(sample.listReviewMetrics.queries, `${label} listReview`).toBe(24)
      expect(sample.listReviewMetrics.docs, `${label} listReview docs`).toBe(nonWeb.listReviewMetrics.docs)

      expect(sample.acceptMetrics.queries, `${label} accept`).toBe(10)
      expect(sample.acceptMetrics.docs, `${label} accept docs`).toBe(nonWeb.acceptMetrics.docs)
      expect(sample.acceptMetrics.writes, `${label} accept writes`).toBe(nonWeb.acceptMetrics.writes)

      expect(sample.exportSnapshotsMetrics.queries, `${label} exportSnapshots`).toBe(43)
      expect(sample.exportSnapshotsMetrics.docs, `${label} exportSnapshots docs`).toBe(nonWeb.exportSnapshotsMetrics.docs)
      expect(sample.exportExcerptsMetrics.queries, `${label} exportExcerpts`).toBe(43)
      expect(sample.exportExcerptsMetrics.docs, `${label} exportExcerpts docs`).toBe(nonWeb.exportExcerptsMetrics.docs)
    }

    // Verify 0 extra ranges, 0 extra docs, AND 0 extra bytes on web reads even when unrelated shared authority rows exist!
    const setupUnrelatedShared = await setup()
    const webSnapWithShared = await setupUnrelatedShared.t.run(async (ctx) => {
      const idRow = await ctx.db.insert('learnSourceIdentities', {
        userId: identity.tokenIdentifier,
        learningVoidId: setupUnrelatedShared.learningVoidId,
        origin: 'user_url',
        externalKey: 'm1-bytes-ext',
        canonicalUrl: 'https://m1-bytes.example.org/lesson',
        publicLocator: 'https://m1-bytes.example.org/',
        privateLocator: 'https://m1-bytes.example.org/lesson',
      })
      return await ctx.db.insert('learnSourceSnapshots', {
        userId: identity.tokenIdentifier,
        sourceIdentityId: idRow,
        learningVoidId: setupUnrelatedShared.learningVoidId,
        blueprintRevisionId: setupUnrelatedShared.blueprintRevisionId,
        revision: 1,
        recordRevision: 2,
        status: 'evaluated',
        effectiveStatus: 'evaluated',
        contentHash: 'a'.repeat(64),
        publicLocator: 'https://m1-bytes.example.org/',
        privateLocator: 'https://m1-bytes.example.org/lesson',
        fetchPolicyVersion: 'learn-v2.fetch.v2',
        contentType: 'text/html',
        rightsStatus: 'permitted',
        rightsProvenance: 'html_license',
        rightsPolicyVersion: 'learn-v2.rights.v2',
        conflictStatus: 'clear',
        createdAt: Date.now(),
        updatedAt: Date.now(),
      })
    })
    const measureWebSingle = () => setupUnrelatedShared.owner.query(async (ctx) => {
      await ctx.runQuery(api.learnV2Sources.getSource, { sourceSnapshotId: webSnapWithShared })
      const m = await ctx.meta.getTransactionMetrics()
      return { queries: m.databaseQueries.used, docs: m.documentsRead.used, bytes: m.bytesRead.used }
    })
    const beforeUnrelatedShared = await measureWebSingle()
    await setupUnrelatedShared.t.run(ctx => ctx.db.insert('phaseGSharedPublicSources', {
      storageVersion: 'learn-v2.phase-g-storage.v1',
      canonicalUrl: 'https://other-shared-m1.example.org/doc',
      publicLocator: 'https://other-shared-m1.example.org/',
      title: 'Other Shared Row',
      attribution: 'other',
      rightsStatus: 'permitted',
      rightsProvenance: 'html_license',
      contentHash: 'c'.repeat(64),
      contentType: 'text/html',
      verifiedExcerpt: 'Large unrelated shared excerpt that must never be read on ordinary off-mode web queries.',
      topicTokens: ['other'],
      searchText: 'Other Shared Row',
      verifiedAt: Date.now(),
      expiresAt: Date.now() + 86_400_000,
    }))
    const afterUnrelatedShared = await measureWebSingle()
    expect(afterUnrelatedShared).toEqual(beforeUnrelatedShared)
    expect(afterUnrelatedShared.queries).toBe(9)
  })

  test('M1 concurrency: completing one active sweep never leaks a sibling pending sweep under migration-backed provenance (zero barrier rows)', async () => {
    vi.useFakeTimers()
    vi.stubEnv('LEARN_V2_ENABLED', 'true')
    phaseGFlags.enabled = false
    const setupResult = await setup()
    const { t, owner, learningVoidId, blueprintRevisionId } = setupResult
    const now = Date.now()

    const urlA = 'https://concurrent-sweep-a.example.org/doc'
    const urlB = 'https://concurrent-sweep-b.example.org/doc'

    // Seed 9 matching snapshots for urlA and 20 for urlB, then run pre-activation backfill!
    const { snapALast, snapBLast } = await t.run(async (ctx) => {
      let lastA!: Id<'learnSourceSnapshots'>
      let lastB!: Id<'learnSourceSnapshots'>
      for (const [url, count, tag] of [[urlA, 9, 'a'], [urlB, 20, 'b']] as const) {
        const origin = `${new URL(url).origin}/`
        for (let i = 0; i < count; i++) {
          const idRow = await ctx.db.insert('learnSourceIdentities', {
            userId: identity.tokenIdentifier,
            learningVoidId,
            origin: 'user_url',
            externalKey: `conc-${tag}-${i}`,
            canonicalUrl: url,
            publicLocator: origin,
            privateLocator: url,
          })
          const snapId = await ctx.db.insert('learnSourceSnapshots', {
            userId: identity.tokenIdentifier,
            sourceIdentityId: idRow,
            learningVoidId,
            blueprintRevisionId,
            revision: 1,
            recordRevision: 2,
            status: 'evaluated',
            effectiveStatus: 'evaluated',
            contentHash: tag.repeat(64),
            publicLocator: origin,
            privateLocator: url,
            contentType: 'text/html',
            rightsStatus: 'permitted',
            rightsProvenance: 'html_license',
            rightsPolicyVersion: 'learn-v2.rights.v2',
            fetchPolicyVersion: 'learn-v2.fetch.v2',
            conflictStatus: 'clear',
            createdAt: now + i,
            updatedAt: now + i,
          })
          if (tag === 'a') lastA = snapId
          else lastB = snapId
        }
      }
      return { snapALast: lastA, snapBLast: lastB }
    })

    // Run pre-activation provenance backfill while Phase G is enabled!
    phaseGFlags.enabled = true
    await t.mutation(internal.learnPhaseGSearch.backfillPhaseGSourceProvenance, {})
    await t.finishAllScheduledFunctions(vi.runAllTimers)

    // Trigger both withdrawals while Phase G is enabled, then roll back immediately before draining!
    const wA = await t.mutation(internal.learnPhaseGSearch.invalidateSharedPublicSourceRights, {
      urls: [urlA],
      reason: 'robots_denied',
      nowMs: now + 100,
    })
    const wB = await t.mutation(internal.learnPhaseGSearch.invalidateSharedPublicSourceRights, {
      urls: [urlB],
      reason: 'robots_denied',
      nowMs: now + 200,
    })
    expect(wA).toMatchObject({ kind: 'invalidated', continuationScheduled: true })
    expect(wB).toMatchObject({ kind: 'invalidated', continuationScheduled: true })
    phaseGFlags.enabled = false

    // Zero runtime barrier rows exist!
    expect(await t.run(async ctx =>
      (await ctx.db.query('phaseGSharedPublicSources').collect()).filter(r => isPhaseGMetaKey(r.canonicalUrl))))
      .toHaveLength(0)

    // Drain ONLY Sweep A's continuation chain to completion!
    const keyA = (await sourceRightsKey(urlA))!
    const rowA = (await t.run(ctx => ctx.db.query('phaseGSharedPublicSources').withIndex('by_canonicalUrl', q => q.eq('canonicalUrl', keyA)).unique()))!
    const sweepAId = rowA._id
    let sweepARow: typeof rowA | null = rowA
    let step = 0
    while (sweepARow?.sweepPending) {
      step++
      expect(step).toBeLessThanOrEqual(8)
      const scheduledA = await t.run(async (ctx) => {
        const jobs = await ctx.db.system.query('_scheduled_functions').collect()
        return jobs
          .filter(j => j.name === 'learnPhaseGSearch:invalidateSharedPublicSourceRights' && JSON.stringify(j.args).includes(String(sweepAId)))
          .at(-1)
      })
      expect(scheduledA).toBeDefined()
      await t.mutation(internal.learnPhaseGSearch.invalidateSharedPublicSourceRights, {
        ...(scheduledA!.args[0] as Record<string, unknown>),
        nowMs: now + 300 + step * 10,
      } as never)
      sweepARow = await t.run(ctx => ctx.db.get(sweepAId))
    }
    expect((await t.run(ctx => ctx.db.get(snapALast)))?.rightsStatus).toBe('prohibited')

    // Sweep B's #20 backfilled snapshot MUST STILL be suppressed pre-drain!
    expect((await t.run(ctx => ctx.db.get(snapBLast)))?.rightsStatus).toBe('permitted')
    const gotBPreDrain = await owner.query(api.learnV2Sources.getSource, { sourceSnapshotId: snapBLast })
    expect(gotBPreDrain?.contentHash).toBeUndefined()
    expect(gotBPreDrain?.publicLocator).toBeUndefined()

    // Drain remaining scheduled functions (Sweep B) -> permanently prohibited and 0 meta rows!
    await t.finishAllScheduledFunctions(vi.runAllTimers)
    expect((await t.run(ctx => ctx.db.get(snapBLast)))?.rightsStatus).toBe('prohibited')
    expect(await t.run(async ctx =>
      (await ctx.db.query('phaseGSharedPublicSources').collect()).filter(r => isPhaseGMetaKey(r.canonicalUrl))))
      .toHaveLength(0)
  })

  test('M2: disabled-mode orchestrateSourceFetch preserves exact 0618dda5 results & writes across all 5 publisher responses plus HTML-only noarchive getSource/listSources projection parity', async () => {
    vi.stubEnv('LEARN_V2_ENABLED', 'true')
    phaseGFlags.enabled = false
    const setupResult = await setup()
    const { t, owner, learningVoidId } = setupResult

    const makeStream = (code: number, headers: Record<string, string> = {}, body = '') => {
      const s = Readable.from([Buffer.from(body)]) as Readable & { statusCode: number, headers: Record<string, string>, complete: boolean }
      s.statusCode = code
      s.headers = headers
      s.complete = true
      return s
    }

    const actionCtx = {
      auth: { getUserIdentity: async () => identity },
      runMutation: (ref: Parameters<typeof owner.mutation>[0], args: Record<string, unknown>) => owner.mutation(ref, args as never),
    }

    const runFetch = async (key: string, url: string, responses: Array<ReturnType<typeof makeStream>>) => {
      const reg = await register(setupResult, `m2-reg-${key}`, url)
      const receipt = await orchestrateSourceFetch(actionCtx as never, {
        sourceSnapshotId: reg.sourceSnapshotId,
        expectedRevision: 1,
        idempotencyKey: `m2-fetch-${key}`,
      }, async (requested, options) => await safeFetchSource(requested, {
        ...options,
        transport: async () => responses.shift() as never,
      }))
      return { sourceSnapshotId: reg.sourceSnapshotId, receipt }
    }

    // 1. 200 text/plain + noarchive -> fetched/prohibited + 1 excerpt row without retained text
    const r1 = await runFetch('text-noarchive', 'https://m2-disabled.example.org/noarchive.txt', [
      makeStream(404),
      makeStream(200, { 'content-type': 'text/plain', 'x-robots-tag': 'noarchive' }, 'Do not retain me.'),
    ])
    expect(r1.receipt).toMatchObject({ status: 'fetched', effectiveStatus: 'fetched' })
    expect(r1.receipt).not.toHaveProperty('unavailableReason')
    const snap1 = await t.run(ctx => ctx.db.get(r1.sourceSnapshotId))
    expect(snap1).toMatchObject({ status: 'fetched', rightsStatus: 'prohibited', rightsProvenance: 'noarchive' })
    expect(snap1?.publicRightsKey).toBeUndefined()
    const ex1 = await t.run(ctx => ctx.db.query('learnSourceExcerpts')
      .withIndex('by_userId_and_sourceSnapshotId', q => q.eq('userId', identity.tokenIdentifier).eq('sourceSnapshotId', r1.sourceSnapshotId))
      .collect())
    expect(ex1).toHaveLength(1)
    expect(ex1[0]).toMatchObject({ rightsStatus: 'prohibited' })
    expect(ex1[0]?.excerpt).toBeUndefined()

    // 2. 302 + noarchive -> follows redirect to destination 200!
    const r2 = await runFetch('302-noarchive', 'https://m2-disabled.example.org/redirect', [
      makeStream(404),
      makeStream(302, { location: 'https://m2-disabled.example.org/dest.txt', 'x-robots-tag': 'noarchive' }),
      makeStream(404),
      makeStream(200, { 'content-type': 'text/plain', link: '<https://creativecommons.org/publicdomain/zero/1.0/>; rel="license"' }, 'Redirected CC0 text.'),
    ])
    expect(r2.receipt).toMatchObject({ status: 'fetched', effectiveStatus: 'fetched' })
    const snap2 = await t.run(ctx => ctx.db.get(r2.sourceSnapshotId))
    expect(snap2).toMatchObject({ status: 'fetched', rightsStatus: 'permitted', rightsProvenance: 'link_license' })

    // 3. 410 -> unavailable / http_status
    const r3 = await runFetch('410-gone', 'https://m2-disabled.example.org/gone', [
      makeStream(404),
      makeStream(410, { 'content-type': 'text/html' }),
    ])
    expect(r3.receipt).toMatchObject({ status: 'unavailable', effectiveStatus: 'unavailable', unavailableReason: 'http_status' })

    // 4. 401 + Content-Range -> unavailable / partial_content
    const r4 = await runFetch('401-range', 'https://m2-disabled.example.org/partial-auth', [
      makeStream(404),
      makeStream(401, { 'content-type': 'text/html', 'content-range': 'bytes 0-10/100' }),
    ])
    expect(r4.receipt).toMatchObject({ status: 'unavailable', effectiveStatus: 'unavailable', unavailableReason: 'partial_content' })

    // 5. 200 application/json + noarchive -> unavailable / unsupported_mime
    const r5 = await runFetch('json-noarchive', 'https://m2-disabled.example.org/data.json', [
      makeStream(404),
      makeStream(200, { 'content-type': 'application/json', 'x-robots-tag': 'noarchive' }, '{"ok":true}'),
    ])
    expect(r5.receipt).toMatchObject({ status: 'unavailable', effectiveStatus: 'unavailable', unavailableReason: 'unsupported_mime' })

    // 6. HTML-only noarchive prohibited snapshot preserves exact 0618dda5 getSource/listSources field visibility (contentHash + publicLocator)!
    const r6 = await runFetch('html-noarchive', 'https://m2-disabled.example.org/html-noarchive', [
      makeStream(404),
      makeStream(200, { 'content-type': 'text/html' }, '<html><head><meta name="robots" content="noarchive"></head><body>Private body</body></html>'),
    ])
    expect(r6.receipt).toMatchObject({ status: 'fetched', effectiveStatus: 'fetched' })
    const gotHtml = await owner.query(api.learnV2Sources.getSource, { sourceSnapshotId: r6.sourceSnapshotId })
    expect(gotHtml?.rightsStatus).toBe('prohibited')
    expect(gotHtml?.contentHash).toMatch(/^[a-f0-9]{64}$/u)
    expect(gotHtml?.publicLocator).toBe('https://m2-disabled.example.org/')
    const listedHtml = await owner.query(api.learnV2Sources.listSources, {
      learningVoidId,
      paginationOpts: { cursor: null, numItems: 16 },
    })
    const listedRow = listedHtml.page.find(r => r._id === r6.sourceSnapshotId)
    expect(listedRow?.contentHash).toBe(gotHtml?.contentHash)
    expect(listedRow?.publicLocator).toBe('https://m2-disabled.example.org/')
    // Zero Phase G shared authority rows were minted during disabled-mode ordinary fetches!
    expect(await t.run(ctx => ctx.db.query('phaseGSharedPublicSources').collect())).toEqual([])
  })

  test.each([
    ['admit', 1],
    ['admit', 80],
    ['corrections_only', 1],
    ['corrections_only', 80],
  ] as const)(
    'R1a/R2a A1: ambiguous legacy pre-Phase-G snapshots lacking rightsMetadataHash fail closed symmetrically on PDM AND CC0 observations (%s, %i snapshots) while unobserved legacy snapshots stay permitted',
    async (mode, count) => {
      vi.useFakeTimers()
      vi.stubEnv('LEARN_V2_ENABLED', 'true')
      phaseGFlags.enabled = false
      const setupResult = await setup()
      const { t, owner, learningVoidId, blueprintRevisionId } = setupResult
      const now = Date.now()

      const pdmUrl = `https://a1-pdm-${mode}-${count}.example.org/manual`
      const cc0ObsUrl = `https://a1-cc0-obs-${mode}-${count}.example.org/manual`
      const unobservedUrl = `https://a1-unobs-${mode}-${count}.example.org/manual`
      const h1 = '7'.repeat(64)

      // 1. Seed `count` matching legacy pre-Phase-G snapshots on pdmUrl, 1 legacy snapshot on cc0ObsUrl,
      //    and 1 unobserved legacy control snapshot on unobservedUrl (all lacking publicAccess.rightsMetadataHash).
      const { snapshotIds, cc0LegacySnapshotId, unobservedSnapshotId } = await t.run(async (ctx) => {
        const snapshotIds: Id<'learnSourceSnapshots'>[] = []
        for (let i = 0; i < count; i++) {
          const idRow = await ctx.db.insert('learnSourceIdentities', {
            userId: identity.tokenIdentifier,
            learningVoidId,
            origin: 'user_url',
            externalKey: `a1-pdm-ext-${i}`,
            canonicalUrl: pdmUrl,
            publicLocator: `https://a1-pdm-${mode}-${count}.example.org/`,
            privateLocator: pdmUrl,
          })
          const status = i === 0 ? 'user_accepted' : 'evaluated'
          const snapId = await ctx.db.insert('learnSourceSnapshots', {
            userId: identity.tokenIdentifier,
            sourceIdentityId: idRow,
            learningVoidId,
            blueprintRevisionId,
            revision: 1,
            recordRevision: 2,
            status,
            effectiveStatus: status,
            contentHash: h1,
            publicLocator: `https://a1-pdm-${mode}-${count}.example.org/`,
            privateLocator: pdmUrl,
            contentType: 'text/html',
            rightsStatus: 'permitted',
            rightsProvenance: 'html_license',
            rightsPolicyVersion: 'learn-v2.rights.v2',
            fetchPolicyVersion: 'learn-v2.fetch.v2',
            conflictStatus: 'clear',
            createdAt: now + i,
            updatedAt: now + i,
          })
          await ctx.db.insert('learnSourceExcerpts', {
            userId: identity.tokenIdentifier,
            sourceSnapshotId: snapId,
            locator: `https://a1-pdm-${mode}-${count}.example.org/`,
            privateLocator: pdmUrl,
            excerpt: `Legacy ambiguous excerpt #${i}`,
            rightsStatus: 'permitted',
            trustClassification: 'untrusted_source_data',
          })
          snapshotIds.push(snapId)
        }

        const cc0Id = await ctx.db.insert('learnSourceIdentities', {
          userId: identity.tokenIdentifier,
          learningVoidId,
          origin: 'user_url',
          externalKey: 'a1-cc0-legacy',
          canonicalUrl: cc0ObsUrl,
          publicLocator: `https://a1-cc0-obs-${mode}-${count}.example.org/`,
          privateLocator: cc0ObsUrl,
        })
        const cc0LegacySnapshotId = await ctx.db.insert('learnSourceSnapshots', {
          userId: identity.tokenIdentifier,
          sourceIdentityId: cc0Id,
          learningVoidId,
          blueprintRevisionId,
          revision: 1,
          recordRevision: 2,
          status: 'evaluated',
          effectiveStatus: 'evaluated',
          contentHash: h1,
          publicLocator: `https://a1-cc0-obs-${mode}-${count}.example.org/`,
          privateLocator: cc0ObsUrl,
          contentType: 'text/html',
          rightsStatus: 'permitted',
          rightsProvenance: 'html_license',
          rightsPolicyVersion: 'learn-v2.rights.v2',
          fetchPolicyVersion: 'learn-v2.fetch.v2',
          conflictStatus: 'clear',
          createdAt: now + 400,
          updatedAt: now + 400,
        })
        await ctx.db.insert('learnSourceExcerpts', {
          userId: identity.tokenIdentifier,
          sourceSnapshotId: cc0LegacySnapshotId,
          locator: `https://a1-cc0-obs-${mode}-${count}.example.org/`,
          privateLocator: cc0ObsUrl,
          excerpt: 'Legacy ambiguous CC0-observed excerpt.',
          rightsStatus: 'permitted',
          trustClassification: 'untrusted_source_data',
        })

        const unobsId = await ctx.db.insert('learnSourceIdentities', {
          userId: identity.tokenIdentifier,
          learningVoidId,
          origin: 'user_url',
          externalKey: 'a1-unobs-ctrl',
          canonicalUrl: unobservedUrl,
          publicLocator: `https://a1-unobs-${mode}-${count}.example.org/`,
          privateLocator: unobservedUrl,
        })
        const unobservedSnapshotId = await ctx.db.insert('learnSourceSnapshots', {
          userId: identity.tokenIdentifier,
          sourceIdentityId: unobsId,
          learningVoidId,
          blueprintRevisionId,
          revision: 1,
          recordRevision: 2,
          status: 'evaluated',
          effectiveStatus: 'evaluated',
          contentHash: h1,
          publicLocator: `https://a1-unobs-${mode}-${count}.example.org/`,
          privateLocator: unobservedUrl,
          contentType: 'text/html',
          rightsStatus: 'permitted',
          rightsProvenance: 'html_license',
          rightsPolicyVersion: 'learn-v2.rights.v2',
          fetchPolicyVersion: 'learn-v2.fetch.v2',
          conflictStatus: 'clear',
          createdAt: now + 500,
          updatedAt: now + 500,
        })
        await ctx.db.insert('learnSourceExcerpts', {
          userId: identity.tokenIdentifier,
          sourceSnapshotId: unobservedSnapshotId,
          locator: `https://a1-unobs-${mode}-${count}.example.org/`,
          privateLocator: unobservedUrl,
          excerpt: 'Unobserved ordinary excerpt.',
          rightsStatus: 'permitted',
          trustClassification: 'untrusted_source_data',
        })
        return { snapshotIds, cc0LegacySnapshotId, unobservedSnapshotId }
      })

      // 2. When >16 pre-existing unkeyed snapshots exist, run pre-activation backfill before enabling Phase G!
      if (count > 16) {
        phaseGFlags.enabled = true
        await t.mutation(internal.learnPhaseGSearch.backfillPhaseGSourceProvenance, {})
        await t.finishAllScheduledFunctions(vi.runAllTimers)
        phaseGFlags.enabled = false
      }

      // Deliver identical-byte PDM-1.0 observation on pdmUrl AND CC0-1.0 observation on cc0ObsUrl.
      const deliverObservation = async (url: string, license: 'PDM-1.0' | 'CC0-1.0', keyTag: string) => {
        const licenseUrl = license === 'PDM-1.0'
          ? 'https://creativecommons.org/publicdomain/mark/1.0/'
          : 'https://creativecommons.org/publicdomain/zero/1.0/'
        if (mode === 'admit') {
          phaseGFlags.enabled = true
          await t.mutation(internal.learnPhaseGSearch.storeVerifiedSharedPublicSource, {
            canonicalUrl: url,
            publicLocator: url,
            title: `Observed ${keyTag}`,
            attribution: `Publisher (${license})`,
            license,
            licenseUrl,
            rightsProvenance: 'html_license',
            rightsPolicyVersion: 'learn-v2.rights.v2',
            contentHash: h1,
            contentType: 'text/html',
            verifiedExcerpt: `Observed excerpt ${keyTag}`,
            fetch: { observationVersion: 0, urls: [url] },
            nowMs: now + 1_000,
          })
          // Flip off immediately after admit to verify rollback pre-drain barrier as well!
          phaseGFlags.enabled = false
        }
        else {
          phaseGFlags.enabled = true
          const monthDate = new Date(now)
          const monthKey = `${monthDate.getUTCFullYear()}-${String(monthDate.getUTCMonth() + 1).padStart(2, '0')}`
          const windowStartsAt = Date.UTC(monthDate.getUTCFullYear(), monthDate.getUTCMonth(), 1, 0, 0, 0, 0)
          const windowEndsAt = Date.UTC(monthDate.getUTCFullYear(), monthDate.getUTCMonth() + 1, 1, 0, 0, 0, 0)
          await t.mutation(internal.learnPhaseGSearch.upsertApprovedProviderProfile, {
            provider: 'publisher_safe_fetch',
            providerAccountKey: 'keyless-approved',
            profileVersion: `publisher_safe_fetch-${monthKey}-v1`,
            approvalStatus: 'approved',
            approvedBy: 'owner-operator',
            billingMode: 'free',
            windowKind: 'utc_month',
            windowStartsAt,
            windowEndsAt,
            providerWindowKey: monthKey,
            maxRequestsPerWindow: 100_000,
            maxSpendMicroUsdPerWindow: 0,
            maxChargeMicroUsdPerRequest: 0,
            costHeadroomMicroUsd: 0,
            maxConcurrentDispatches: 3,
            rateLimitRequests: 60,
            rateLimitWindowMs: 60_000,
            requireDispatchLease: false,
            enabled: true,
            nowMs: now,
          })
          const keyHex = Buffer.from(keyTag).toString('hex').padEnd(64, '0').slice(0, 64)
          const reserved = await t.mutation(internal.learnPhaseGSearch.reserveAndSealDispatchPermit, {
            tokenIdentifier: identity.tokenIdentifier,
            teachingScope: {
              kind: 'blueprint',
              learningVoidId,
              blueprintRevisionId,
              expectedVoidRevision: 1,
              expectedBlueprintRecordRevision: 1,
            },
            provider: 'publisher_safe_fetch',
            discoveryRunKey: `sha256:${keyHex}`,
            idempotencyKeyHash: `sha256:${keyHex}`,
            requestFingerprint: `sha256:${keyHex}`,
            queryFingerprint: `hmac-sha256:${keyHex}`,
            nowMs: now + 100,
          }) as { kind: string, reservationId: Id<'phaseGSearchReservations'>, permitToken: string, revision: number }
          expect(reserved.kind).toBe('admitted')
          const dispatched = await t.mutation(internal.learnPhaseGSearch.markPermitDispatched, {
            tokenIdentifier: identity.tokenIdentifier,
            reservationId: reserved.reservationId,
            permitToken: reserved.permitToken,
            expectedRevision: reserved.revision,
            publisherUrl: url,
            nowMs: now + 200,
          }) as { kind: string, observationVersion?: number }
          expect(dispatched.kind).toBe('dispatched')
          phaseGFlags.enabled = false
          await t.mutation(internal.learnPhaseGSearch.storeVerifiedSharedPublicSource, {
            canonicalUrl: url,
            publicLocator: url,
            title: `Observed ${keyTag}`,
            attribution: `Publisher (${license})`,
            license,
            licenseUrl,
            rightsProvenance: 'html_license',
            rightsPolicyVersion: 'learn-v2.rights.v2',
            contentHash: h1,
            contentType: 'text/html',
            verifiedExcerpt: `Observed excerpt ${keyTag}`,
            publisherReservationId: reserved.reservationId,
            tokenIdentifier: identity.tokenIdentifier,
            fetch: { observationVersion: dispatched.observationVersion ?? 0, urls: [url] },
            nowMs: now + 1_000,
          })
        }
      }

      await deliverObservation(pdmUrl, 'PDM-1.0', `pdm-${mode}-${count}`)
      await deliverObservation(cc0ObsUrl, 'CC0-1.0', `cc0-${mode}-${count}`)

      // 3. PRE-DRAIN: BOTH PDM-observed AND CC0-observed ambiguous legacy snapshots MUST be suppressed symmetrically!
      const lastSnapId = snapshotIds[snapshotIds.length - 1]!
      const firstSnapId = snapshotIds[0]!
      for (const id of [firstSnapId, lastSnapId, cc0LegacySnapshotId]) {
        const got = await owner.query(api.learnV2Sources.getSource, { sourceSnapshotId: id })
        expect(got?.contentHash).toBeUndefined()
        expect(got?.publicLocator).toBeUndefined()
      }
      const listedPre = await owner.query(api.learnV2Sources.listSources, {
        learningVoidId,
        paginationOpts: { cursor: null, numItems: 16 },
      })
      const listedFirstPre = listedPre.page.find(r => r._id === firstSnapId)
      expect(listedFirstPre?.contentHash).toBeUndefined()
      expect(listedFirstPre?.publicLocator).toBeUndefined()
      const reviewPre = await owner.query(api.learnV2Sources.listSourceReview, {
        blueprintRevisionId,
        paginationOpts: { cursor: null, numItems: 16 },
      })
      const reviewFirstPre = reviewPre.page.find(r => r._id === firstSnapId)
      expect(reviewFirstPre?.contentHash).toBeUndefined()
      expect(reviewFirstPre?.excerpt).toBeNull()
      expect(reviewFirstPre?.rights.access).toBe('evidence_unavailable')
      if (count > 1) {
        await expect(owner.mutation(api.learnV2Sources.acceptSource, {
          sourceSnapshotId: lastSnapId,
          expectedRevision: 2,
          idempotencyKey: `a1-accept-last-predrain-${mode}-${count}`,
        })).rejects.toThrow(/cannot be accepted|revision conflict/iu)
      }
      let authPre = await owner.mutation(api.dataExport.authorizePersonalExport, {})
      while (!authPre.done) {
        authPre = await owner.mutation(api.dataExport.authorizePersonalExport, {
          authorizationId: authPre.authorizationId, cursor: authPre.cursor ?? undefined,
        })
      }
      const exportedPre = await owner.query(api.dataExport.getUserDataPage, {
        collection: 'learnSourceSnapshots',
        paginationOpts: { cursor: null, numItems: 8 },
        authorizationId: authPre.authorizationId,
      })
      const exportedFirstPre = exportedPre.page.find(r => r._id === firstSnapId)
      expect(exportedFirstPre).toMatchObject({ rightsStatus: 'prohibited', effectiveStatus: 'unavailable' })

      // 4. Drain all continuations and confirm ALL PDM-observed AND CC0-observed ambiguous legacy snapshots
      //    are permanently invalidated symmetrically (zero CC0 bias) and all barrier rows are cleared!
      await t.finishAllScheduledFunctions(vi.runAllTimers)
      for (const id of [...snapshotIds, cc0LegacySnapshotId]) {
        const raw = await t.run(ctx => ctx.db.get(id))
        expect(raw).toMatchObject({ rightsStatus: 'prohibited', effectiveStatus: 'unavailable' })
      }
      expect(await t.run(async ctx =>
        (await ctx.db.query('phaseGSharedPublicSources').collect()).filter(r => isPhaseGMetaKey(r.canonicalUrl))))
        .toHaveLength(0)

      // 5. Positive control: unobserved ordinary snapshot stays 100% permitted, reviewable, and acceptSource succeeds!
      const rawControl = await t.run(ctx => ctx.db.get(unobservedSnapshotId))
      expect(rawControl?.rightsStatus).toBe('permitted')
      const gotControl = await owner.query(api.learnV2Sources.getSource, { sourceSnapshotId: unobservedSnapshotId })
      expect(gotControl?.contentHash).toBe(h1)
      const acceptedControl = await owner.mutation(api.learnV2Sources.acceptSource, {
        sourceSnapshotId: unobservedSnapshotId,
        expectedRevision: 2,
        idempotencyKey: `a1-accept-ctrl-${mode}-${count}`,
      })
      expect(acceptedControl.status).toBe('user_accepted')
    },
  )

  test.each([0, 1, 81] as const)(
    'R1a A4: 3 unrelated publisher observations schedule EXACTLY 0 cleanup jobs with %i unrelated ordinary web snapshots on other origins',
    async (unrelatedCount) => {
      vi.stubEnv('LEARN_V2_ENABLED', 'true')
      phaseGFlags.enabled = false
      const setupResult = await setup()
      const { t, learningVoidId, blueprintRevisionId } = setupResult
      const now = Date.now()

      if (unrelatedCount > 0) {
        await t.run(async (ctx) => {
          for (let i = 0; i < unrelatedCount; i++) {
            const url = `https://unrelated-origin-${i % 9}.example.org/doc-${i}`
            const idRow = await ctx.db.insert('learnSourceIdentities', {
              userId: identity.tokenIdentifier,
              learningVoidId,
              origin: 'user_url',
              externalKey: `a4-unrel-ext-${i}`,
              canonicalUrl: url,
              publicLocator: `https://unrelated-origin-${i % 9}.example.org/`,
              privateLocator: url,
            })
            await ctx.db.insert('learnSourceSnapshots', {
              userId: identity.tokenIdentifier,
              sourceIdentityId: idRow,
              learningVoidId,
              blueprintRevisionId,
              revision: 1,
              recordRevision: 2,
              status: 'evaluated',
              effectiveStatus: 'evaluated',
              contentHash: 'd'.repeat(64),
              publicLocator: `https://unrelated-origin-${i % 9}.example.org/`,
              privateLocator: url,
              contentType: 'text/html',
              rightsStatus: 'permitted',
              rightsProvenance: 'html_license',
              rightsPolicyVersion: 'learn-v2.rights.v2',
              fetchPolicyVersion: 'learn-v2.fetch.v2',
              conflictStatus: 'clear',
              createdAt: now + i,
              updatedAt: now + i,
            })
          }
        })
      }

      // Perform 3 new unrelated publisher observations on brand-new origins (admit mode).
      phaseGFlags.enabled = true
      if (unrelatedCount > 16) {
        let hasMore = true
        while (hasMore) {
          const bf = await t.mutation(internal.learnPhaseGSearch.backfillPhaseGSourceProvenance, {
            scheduleContinuation: false,
          })
          expect(bf.ok).toBe(true)
          hasMore = bf.ok && bf.hasMore
        }
      }
      for (let obs = 0; obs < 3; obs++) {
        const obsUrl = `https://brand-new-publisher-${obs}.example.org/handbook`
        const stored = await t.mutation(internal.learnPhaseGSearch.storeVerifiedSharedPublicSource, {
          canonicalUrl: obsUrl,
          publicLocator: obsUrl,
          title: `Brand New Handbook ${obs}`,
          attribution: 'Publisher (CC0-1.0)',
          license: 'CC0-1.0',
          licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
          rightsProvenance: 'html_license',
          contentHash: String(obs + 1).repeat(64),
          contentType: 'text/html',
          verifiedExcerpt: `Handbook excerpt ${obs}`,
          fetch: { observationVersion: obs, urls: [obsUrl] },
          nowMs: now + 10_000 + obs,
        })
        expect(stored.kind).toMatch(/stored|updated/u)
      }

      // Assert EXACTLY 0 scheduled cleanup jobs and ZERO barrier rows!
      const scheduled = await t.run(ctx => ctx.db.system.query('_scheduled_functions').collect())
      expect(scheduled).toHaveLength(0)
      expect(await t.run(async ctx =>
        (await ctx.db.query('phaseGSharedPublicSources').collect()).filter(r => isPhaseGMetaKey(r.canonicalUrl))))
        .toHaveLength(0)

      // Also verify 0 scheduled cleanup jobs under rollback corrections_only on a 4th unrelated origin!
      const monthDate = new Date(now)
      const monthKey = `${monthDate.getUTCFullYear()}-${String(monthDate.getUTCMonth() + 1).padStart(2, '0')}`
      await t.mutation(internal.learnPhaseGSearch.upsertApprovedProviderProfile, {
        provider: 'publisher_safe_fetch',
        providerAccountKey: 'keyless-approved',
        profileVersion: `publisher_safe_fetch-${monthKey}-v1`,
        approvalStatus: 'approved',
        approvedBy: 'owner-operator',
        billingMode: 'free',
        windowKind: 'utc_month',
        windowStartsAt: Date.UTC(monthDate.getUTCFullYear(), monthDate.getUTCMonth(), 1, 0, 0, 0, 0),
        windowEndsAt: Date.UTC(monthDate.getUTCFullYear(), monthDate.getUTCMonth() + 1, 1, 0, 0, 0, 0),
        providerWindowKey: monthKey,
        maxRequestsPerWindow: 100_000,
        maxSpendMicroUsdPerWindow: 0,
        maxChargeMicroUsdPerRequest: 0,
        costHeadroomMicroUsd: 0,
        maxConcurrentDispatches: 3,
        rateLimitRequests: 60,
        rateLimitWindowMs: 60_000,
        requireDispatchLease: false,
        enabled: true,
        nowMs: now,
      })
      const hex = Buffer.from(`a4-corr-${unrelatedCount}`).toString('hex').padEnd(64, '0').slice(0, 64)
      const reserved = await t.mutation(internal.learnPhaseGSearch.reserveAndSealDispatchPermit, {
        tokenIdentifier: identity.tokenIdentifier,
        teachingScope: {
          kind: 'blueprint',
          learningVoidId,
          blueprintRevisionId,
          expectedVoidRevision: 1,
          expectedBlueprintRecordRevision: 1,
        },
        provider: 'publisher_safe_fetch',
        discoveryRunKey: `sha256:${hex}`,
        idempotencyKeyHash: `sha256:${hex}`,
        requestFingerprint: `sha256:${hex}`,
        queryFingerprint: `hmac-sha256:${hex}`,
        nowMs: now + 10_100,
      }) as { kind: string, reservationId: Id<'phaseGSearchReservations'>, permitToken: string, revision: number }
      const dispatched = await t.mutation(internal.learnPhaseGSearch.markPermitDispatched, {
        tokenIdentifier: identity.tokenIdentifier,
        reservationId: reserved.reservationId,
        permitToken: reserved.permitToken,
        expectedRevision: reserved.revision,
        publisherUrl: 'https://brand-new-rollback-origin.example.org/handbook',
        nowMs: now + 10_200,
      }) as { kind: string, observationVersion?: number }
      phaseGFlags.enabled = false
      await t.mutation(internal.learnPhaseGSearch.storeVerifiedSharedPublicSource, {
        canonicalUrl: 'https://brand-new-rollback-origin.example.org/handbook',
        publicLocator: 'https://brand-new-rollback-origin.example.org/handbook',
        title: 'Rollback Handbook',
        attribution: 'Publisher (CC0-1.0)',
        license: 'CC0-1.0',
        licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
        rightsProvenance: 'html_license',
        contentHash: '9'.repeat(64),
        contentType: 'text/html',
        verifiedExcerpt: 'Rollback excerpt.',
        publisherReservationId: reserved.reservationId,
        tokenIdentifier: identity.tokenIdentifier,
        fetch: { observationVersion: dispatched.observationVersion ?? 0, urls: ['https://brand-new-rollback-origin.example.org/handbook'] },
        nowMs: now + 10_300,
      })
      expect(await t.run(ctx => ctx.db.system.query('_scheduled_functions').collect())).toHaveLength(0)
      expect(await t.run(async ctx =>
        (await ctx.db.query('phaseGSharedPublicSources').collect()).filter(r => isPhaseGMetaKey(r.canonicalUrl))))
        .toHaveLength(0)
    },
  )

  test('R2a+R2b+R3 M1: paired two-owner parity keeps Owner A at EXACT +0 ranges, +0 docs, and +0 bytes across all 7 ops for single-origin, 4-origin, unrelated-origin sweep, AND same-origin unrelated-path sweep', async () => {
    vi.useFakeTimers()
    vi.stubEnv('LEARN_V2_ENABLED', 'true')
    phaseGFlags.enabled = false

    const runOwnerASuite = async (
      pageKind: 'single_origin' | 'four_origins',
      sweepKind: 'none' | 'unrelated_origin' | 'same_origin_unrelated_path',
    ) => {
      const setupResult = await setup()
      const { t, owner, learningVoidId, blueprintRevisionId } = setupResult
      const now = Date.now()
      const ownerAOrigin = 'https://owner-a.example/'
      const snapshotIds: Id<'learnSourceSnapshots'>[] = []

      await t.run(async (ctx) => {
        for (let i = 0; i < 4; i++) {
          const origin = pageKind === 'four_origins' ? `https://owner-a-${i}.example/` : ownerAOrigin
          const url = `${origin}lesson-${i}`
          const idRow = await ctx.db.insert('learnSourceIdentities', {
            userId: identity.tokenIdentifier,
            learningVoidId,
            origin: 'user_url',
            externalKey: `r2-m1-owner-a-${i}`,
            canonicalUrl: url,
            publicLocator: origin,
            privateLocator: url,
          })
          const snapId = await ctx.db.insert('learnSourceSnapshots', {
            userId: identity.tokenIdentifier,
            sourceIdentityId: idRow,
            learningVoidId,
            blueprintRevisionId,
            revision: 1,
            recordRevision: 2,
            status: 'evaluated',
            effectiveStatus: 'evaluated',
            contentHash: 'a'.repeat(64),
            publicLocator: origin,
            privateLocator: url,
            fetchPolicyVersion: 'learn-v2.fetch.v2',
            contentType: 'text/html',
            rightsStatus: 'permitted',
            rightsProvenance: 'html_license',
            rightsPolicyVersion: 'learn-v2.rights.v2',
            conflictStatus: 'clear',
            createdAt: now + i,
            updatedAt: now + i,
          })
          await ctx.db.insert('learnSourceExcerpts', {
            userId: identity.tokenIdentifier,
            sourceSnapshotId: snapId,
            locator: origin,
            privateLocator: url,
            excerpt: `Owner A excerpt ${i}`,
            rightsStatus: 'permitted',
            trustClassification: 'untrusted_source_data',
          })
          snapshotIds.push(snapId)
        }
      })

      if (sweepKind !== 'none') {
        const ownerBIdentity = { tokenIdentifier: 'https://auth.example.com|r2-m1-owner-b', name: 'Owner B' }
        const ownerB = t.withIdentity(ownerBIdentity)
        await ownerB.mutation(api.users.upsertUser, {})
        await t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: ownerBIdentity.tokenIdentifier, enabled: true })
        const folderB = await ownerB.mutation(api.folders.createFolder, { name: 'Folder B' })
        const voidB = await t.run(ctx => ctx.db.insert('learningVoids', {
          userId: ownerBIdentity.tokenIdentifier, folderId: folderB, title: 'Void B', status: 'draft', revision: 1, createdAt: 1, updatedAt: 1,
        }))
        const bpRevB = await t.run(async (ctx) => {
          const bp = await ctx.db.insert('learnBlueprints', { userId: ownerBIdentity.tokenIdentifier, learningVoidId: voidB, revision: 1, createdAt: 1 })
          return await ctx.db.insert('learnBlueprintRevisions', { userId: ownerBIdentity.tokenIdentifier, blueprintId: bp, learningVoidId: voidB, revision: 1, recordRevision: 1, status: 'draft', createdAt: 1, updatedAt: 1 })
        })
        const sweptOrigin = sweepKind === 'same_origin_unrelated_path' ? ownerAOrigin : 'https://unrelated.example/'
        const sweptUrl = `${sweptOrigin}withdrawn-other-article`
        await t.run(async (ctx) => {
          for (let i = 0; i < 12; i++) {
            const idRow = await ctx.db.insert('learnSourceIdentities', {
              userId: ownerBIdentity.tokenIdentifier,
              learningVoidId: voidB,
              origin: 'user_url',
              externalKey: `r2-m1-owner-b-${i}`,
              canonicalUrl: sweptUrl,
              publicLocator: sweptOrigin,
              privateLocator: sweptUrl,
            })
            await ctx.db.insert('learnSourceSnapshots', {
              userId: ownerBIdentity.tokenIdentifier,
              sourceIdentityId: idRow,
              learningVoidId: voidB,
              blueprintRevisionId: bpRevB,
              revision: 1,
              recordRevision: 2,
              status: 'evaluated',
              effectiveStatus: 'evaluated',
              contentHash: 'b'.repeat(64),
              publicLocator: sweptOrigin,
              privateLocator: sweptUrl,
              fetchPolicyVersion: 'learn-v2.fetch.v2',
              contentType: 'text/html',
              rightsStatus: 'permitted',
              rightsProvenance: 'html_license',
              rightsPolicyVersion: 'learn-v2.rights.v2',
              conflictStatus: 'clear',
              createdAt: now + i,
              updatedAt: now + i,
            })
          }
        })
        phaseGFlags.enabled = true
        const withdrawnB = await t.mutation(internal.learnPhaseGSearch.invalidateSharedPublicSourceRights, {
          urls: [sweptUrl],
          reason: 'robots_denied',
          nowMs: now + 100,
        })
        expect(withdrawnB).toMatchObject({ kind: 'invalidated', continuationScheduled: true })
        phaseGFlags.enabled = false

        // Zero runtime barrier rows exist!
        expect(await t.run(async ctx =>
          (await ctx.db.query('phaseGSharedPublicSources').collect()).filter(r => isPhaseGMetaKey(r.canonicalUrl))))
          .toHaveLength(0)
      }

      const getSource = await owner.query(async (ctx) => {
        const res = await ctx.runQuery(api.learnV2Sources.getSource, { sourceSnapshotId: snapshotIds[0]! })
        const m = await ctx.meta.getTransactionMetrics()
        return { contentHash: res?.contentHash, queries: m.databaseQueries.used, docs: m.documentsRead.used, bytes: m.bytesRead.used }
      })
      const listSources = await owner.query(async (ctx) => {
        await ctx.runQuery(api.learnV2Sources.listSources, {
          learningVoidId,
          paginationOpts: { cursor: null, numItems: 8 },
        })
        const m = await ctx.meta.getTransactionMetrics()
        return { queries: m.databaseQueries.used, docs: m.documentsRead.used, bytes: m.bytesRead.used }
      })
      const filteredPage1 = await owner.query(api.learnV2Sources.listSources, {
        learningVoidId,
        status: 'evaluated',
        paginationOpts: { cursor: null, numItems: 8 },
      })
      const listSourcesFiltered = await owner.query(async (ctx) => {
        const res = await ctx.runQuery(api.learnV2Sources.listSources, {
          learningVoidId,
          status: 'evaluated',
          paginationOpts: { cursor: filteredPage1.page.length ? null : filteredPage1.continueCursor, numItems: 8 },
        })
        const m = await ctx.meta.getTransactionMetrics()
        return { count: res.page.length, queries: m.databaseQueries.used, docs: m.documentsRead.used, bytes: m.bytesRead.used }
      })
      const listSourceReview = await owner.query(async (ctx) => {
        await ctx.runQuery(api.learnV2Sources.listSourceReview, {
          blueprintRevisionId,
          paginationOpts: { cursor: null, numItems: 8 },
        })
        const m = await ctx.meta.getTransactionMetrics()
        return { queries: m.databaseQueries.used, docs: m.documentsRead.used, bytes: m.bytesRead.used }
      })
      const acceptSource = await owner.mutation(async (ctx) => {
        await ctx.runMutation(api.learnV2Sources.acceptSource, {
          sourceSnapshotId: snapshotIds[0]!,
          expectedRevision: 2,
          idempotencyKey: `r2-m1-accept-${pageKind}-${sweepKind}`,
        })
        const m = await ctx.meta.getTransactionMetrics()
        return { queries: m.databaseQueries.used, docs: m.documentsRead.used, bytes: m.bytesRead.used }
      })

      let auth = await owner.mutation(api.dataExport.authorizePersonalExport, {})
      while (!auth.done) {
        auth = await owner.mutation(api.dataExport.authorizePersonalExport, {
          authorizationId: auth.authorizationId, cursor: auth.cursor ?? undefined,
        })
      }
      const exportSnapshots = await owner.query(async (ctx) => {
        await ctx.runQuery(api.dataExport.getUserDataPage, {
          collection: 'learnSourceSnapshots',
          paginationOpts: { cursor: null, numItems: 8 },
          authorizationId: auth.authorizationId,
        })
        const m = await ctx.meta.getTransactionMetrics()
        return { queries: m.databaseQueries.used, docs: m.documentsRead.used, bytes: m.bytesRead.used }
      })
      const exportExcerpts = await owner.query(async (ctx) => {
        await ctx.runQuery(api.dataExport.getUserDataPage, {
          collection: 'learnSourceExcerpts',
          paginationOpts: { cursor: null, numItems: 8 },
          authorizationId: auth.authorizationId,
        })
        const m = await ctx.meta.getTransactionMetrics()
        return { queries: m.databaseQueries.used, docs: m.documentsRead.used, bytes: m.bytesRead.used }
      })

      return {
        getSource,
        listSources,
        listSourcesFiltered,
        listSourceReview,
        acceptSource,
        exportSnapshots,
        exportExcerpts,
      }
    }

    const singleBase = await runOwnerASuite('single_origin', 'none')
    const singleUnrelatedSweep = await runOwnerASuite('single_origin', 'unrelated_origin')
    const singleSameOriginOtherPath = await runOwnerASuite('single_origin', 'same_origin_unrelated_path')
    const fourOriginBase = await runOwnerASuite('four_origins', 'none')
    const fourOriginUnrelatedSweep = await runOwnerASuite('four_origins', 'unrelated_origin')

    // Exact 0618dda5 pinned-base counts (9/12/12/24/10/43/43) with +0 ranges, +0 docs, +0 bytes across EVERY case!
    for (const [label, sample, base] of [
      ['single_unrelated_sweep', singleUnrelatedSweep, singleBase],
      ['single_same_origin_other_path', singleSameOriginOtherPath, singleBase],
      ['four_origin_base', fourOriginBase, fourOriginBase],
      ['four_origin_unrelated_sweep', fourOriginUnrelatedSweep, fourOriginBase],
    ] as const) {
      expect(sample.getSource.contentHash, `${label} contentHash`).toBe('a'.repeat(64))
      expect(sample.getSource.queries, `${label} getSource`).toBe(9)
      expect(sample.listSources.queries, `${label} listSources`).toBe(12)
      expect(sample.listSourcesFiltered.count, `${label} listFiltered count`).toBe(4)
      expect(sample.listSourcesFiltered.queries, `${label} listFiltered`).toBe(12)
      expect(sample.listSourceReview.queries, `${label} listSourceReview`).toBe(24)
      expect(sample.acceptSource.queries, `${label} acceptSource`).toBe(10)
      expect(sample.exportSnapshots.queries, `${label} exportSnapshots`).toBe(43)
      expect(sample.exportExcerpts.queries, `${label} exportExcerpts`).toBe(43)
      expect(sample.getSource.docs, `${label} getSource docs`).toBe(base.getSource.docs)
      expect(sample.getSource.bytes, `${label} getSource bytes`).toBe(base.getSource.bytes)
      expect(sample.listSources.docs, `${label} listSources docs`).toBe(base.listSources.docs)
      expect(sample.listSources.bytes, `${label} listSources bytes`).toBe(base.listSources.bytes)
      expect(sample.listSourceReview.docs, `${label} listSourceReview docs`).toBe(base.listSourceReview.docs)
      expect(sample.listSourceReview.bytes, `${label} listSourceReview bytes`).toBe(base.listSourceReview.bytes)
      expect(sample.exportSnapshots.docs, `${label} exportSnapshots docs`).toBe(base.exportSnapshots.docs)
      expect(sample.exportSnapshots.bytes, `${label} exportSnapshots bytes`).toBe(base.exportSnapshots.bytes)
      expect(sample.exportExcerpts.docs, `${label} exportExcerpts docs`).toBe(base.exportExcerpts.docs)
      expect(sample.exportExcerpts.bytes, `${label} exportExcerpts bytes`).toBe(base.exportExcerpts.bytes)
    }
  })

  test('R2a M1-512: >512 concurrent sweeps (520) on the same origin remain unbounded with zero barrier rows and keep sweep #1 suppressed pre-drain when newer 519 sweeps finish first', async () => {
    vi.useFakeTimers()
    vi.stubEnv('LEARN_V2_ENABLED', 'true')
    phaseGFlags.enabled = false
    const setupResult = await setup()
    const { t, owner, learningVoidId, blueprintRevisionId } = setupResult
    const now = Date.now()
    const origin = 'https://many-sweeps-512.example.org/'
    const sweep1Url = `${origin}doc-0`

    // Seed 9 unrelated same-origin filler snapshots + 12 matching snapshots for sweep1Url, then backfill pre-activation!
    const sweep1SnapId = await t.run(async (ctx) => {
      for (let i = 0; i < 9; i++) {
        const fillerUrl = `${origin}aaa-filler-${String(i).padStart(2, '0')}`
        const idRow = await ctx.db.insert('learnSourceIdentities', {
          userId: identity.tokenIdentifier,
          learningVoidId,
          origin: 'user_url',
          externalKey: `m1-512-filler-${i}`,
          canonicalUrl: fillerUrl,
          publicLocator: origin,
          privateLocator: fillerUrl,
        })
        await ctx.db.insert('learnSourceSnapshots', {
          userId: identity.tokenIdentifier,
          sourceIdentityId: idRow,
          learningVoidId,
          blueprintRevisionId,
          revision: 1,
          recordRevision: 2,
          status: 'evaluated',
          effectiveStatus: 'evaluated',
          contentHash: 'f'.repeat(64),
          publicLocator: origin,
          privateLocator: fillerUrl,
          fetchPolicyVersion: 'learn-v2.fetch.v2',
          contentType: 'text/html',
          rightsStatus: 'permitted',
          rightsProvenance: 'html_license',
          rightsPolicyVersion: 'learn-v2.rights.v2',
          conflictStatus: 'clear',
          createdAt: now + i,
          updatedAt: now + i,
        })
      }
      let lastSweep1Snap!: Id<'learnSourceSnapshots'>
      for (let i = 0; i < 12; i++) {
        const idRow = await ctx.db.insert('learnSourceIdentities', {
          userId: identity.tokenIdentifier,
          learningVoidId,
          origin: 'user_url',
          externalKey: `m1-512-target-${i}`,
          canonicalUrl: sweep1Url,
          publicLocator: origin,
          privateLocator: sweep1Url,
        })
        const snapId = await ctx.db.insert('learnSourceSnapshots', {
          userId: identity.tokenIdentifier,
          sourceIdentityId: idRow,
          learningVoidId,
          blueprintRevisionId,
          revision: 1,
          recordRevision: 2,
          status: 'evaluated',
          effectiveStatus: 'evaluated',
          contentHash: '1'.repeat(64),
          publicLocator: origin,
          privateLocator: sweep1Url,
          fetchPolicyVersion: 'learn-v2.fetch.v2',
          contentType: 'text/html',
          rightsStatus: 'permitted',
          rightsProvenance: 'html_license',
          rightsPolicyVersion: 'learn-v2.rights.v2',
          conflictStatus: 'clear',
          createdAt: now + 100 + i,
          updatedAt: now + 100 + i,
        })
        await ctx.db.insert('learnSourceExcerpts', {
          userId: identity.tokenIdentifier,
          sourceSnapshotId: snapId,
          locator: origin,
          privateLocator: sweep1Url,
          excerpt: `Sweep 1 excerpt #${i}`,
          rightsStatus: 'permitted',
          trustClassification: 'untrusted_source_data',
        })
        lastSweep1Snap = snapId
      }
      return lastSweep1Snap
    })

    // Run pre-activation provenance backfill while Phase G is enabled!
    phaseGFlags.enabled = true
    await t.mutation(internal.learnPhaseGSearch.backfillPhaseGSourceProvenance, {})
    await t.finishAllScheduledFunctions(vi.runAllTimers)

    // 1. Trigger Sweep #1 via real registered invalidateSharedPublicSourceRights.
    const w1 = await t.mutation(internal.learnPhaseGSearch.invalidateSharedPublicSourceRights, {
      urls: [sweep1Url],
      reason: 'robots_denied',
      nowMs: now + 500,
    })
    expect(w1).toMatchObject({ kind: 'invalidated', continuationScheduled: true })

    // 2. Trigger 519 additional concurrent pending sweeps on the EXACT SAME origin (total = 520 > 512!).
    for (let batchStart = 1; batchStart < 520; batchStart += 8) {
      const urls = Array.from({ length: Math.min(8, 520 - batchStart) }, (_, offset) => `${origin}doc-${batchStart + offset}`)
      const res = await t.mutation(internal.learnPhaseGSearch.invalidateSharedPublicSourceRights, {
        urls,
        reason: 'robots_denied',
        nowMs: now + 600 + batchStart,
      })
      expect(res).toMatchObject({ kind: 'invalidated', continuationScheduled: true })
    }
    phaseGFlags.enabled = false

    // Zero runtime barrier rows exist!
    expect(await t.run(async ctx =>
      (await ctx.db.query('phaseGSharedPublicSources').collect()).filter(r => isPhaseGMetaKey(r.canonicalUrl))))
      .toHaveLength(0)

    const sweep1Key = (await sourceRightsKey(sweep1Url))!
    const allPendingSweeps = await t.run(async ctx =>
      (await ctx.db.query('phaseGSharedPublicSources').collect()).filter(r => r.sweepPending === true))
    const sweep1Row = allPendingSweeps.find(r => r.canonicalUrl === sweep1Key)!
    expect(sweep1Row).toBeDefined()
    const newerSweepRefs = allPendingSweeps
      .filter(r => r._id !== sweep1Row._id)
      .map(r => ({ id: r._id, revision: r.rightsRevision ?? 1 }))
    expect(newerSweepRefs.length).toBeGreaterThanOrEqual(519)

    // 3. Complete ALL 519 newer sweeps FIRST through registered invalidateSharedPublicSourceRights!
    for (let i = 0; i < newerSweepRefs.length; i += 32) {
      const chunk = newerSweepRefs.slice(i, i + 32)
      await t.mutation(internal.learnPhaseGSearch.invalidateSharedPublicSourceRights, {
        sweeps: chunk,
        originPrefixes: [origin],
        continuation: { stage: 'snapshot_hops', cursor: null },
        nowMs: now + 2_000 + i,
      })
    }

    // 4. Sweep #1's backfilled snapshot MUST STILL be suppressed pre-drain across getSource, acceptSource, and dataExport!
    expect((await t.run(ctx => ctx.db.get(sweep1SnapId)))?.rightsStatus).toBe('permitted')
    const gotPre = await owner.query(api.learnV2Sources.getSource, { sourceSnapshotId: sweep1SnapId })
    expect(gotPre?.contentHash).toBeUndefined()
    expect(gotPre?.publicLocator).toBeUndefined()
    await expect(owner.mutation(api.learnV2Sources.acceptSource, {
      sourceSnapshotId: sweep1SnapId,
      expectedRevision: 2,
      idempotencyKey: 'm1-512-accept-predrain',
    })).rejects.toThrow(/cannot be accepted|revision conflict/iu)

    let authPre = await owner.mutation(api.dataExport.authorizePersonalExport, {})
    while (!authPre.done) {
      authPre = await owner.mutation(api.dataExport.authorizePersonalExport, {
        authorizationId: authPre.authorizationId, cursor: authPre.cursor ?? undefined,
      })
    }
    let exportedSnapRow: Record<string, unknown> | undefined
    let exportCursor: string | null = null
    while (!exportedSnapRow) {
      const page: { page: Array<Record<string, unknown>>, isDone: boolean, continueCursor: string } = await owner.query(api.dataExport.getUserDataPage, {
        collection: 'learnSourceSnapshots',
        paginationOpts: { cursor: exportCursor, numItems: 8 },
        authorizationId: authPre.authorizationId,
      })
      exportedSnapRow = page.page.find(r => r._id === sweep1SnapId)
      if (page.isDone || !page.continueCursor) break
      exportCursor = page.continueCursor
    }
    expect(exportedSnapRow).toMatchObject({ rightsStatus: 'prohibited', effectiveStatus: 'unavailable' })

    // 5. Finish remaining scheduled continuations (including Sweep #1) -> Sweep #1 invalidated and 0 meta rows!
    await t.finishAllScheduledFunctions(vi.runAllTimers)
    expect((await t.run(ctx => ctx.db.get(sweep1SnapId)))?.rightsStatus).toBe('prohibited')
    expect(await t.run(async ctx =>
      (await ctx.db.query('phaseGSharedPublicSources').collect()).filter(r => isPhaseGMetaKey(r.canonicalUrl))))
      .toHaveLength(0)
  })

  test('R2a+R2b+R3 A4: pre-activation backfill + bounded identity cleanup suppress middle-history redirected rev 6 & rev 17 (among 25 retained revisions, including /%6Danual) IMMEDIATELY PRE-DRAIN across all 5 surfaces and drain cleanly', async () => {
    vi.useFakeTimers()
    vi.stubEnv('LEARN_V2_ENABLED', 'true')
    phaseGFlags.enabled = false
    const setupResult = await setup()
    const { t, owner, learningVoidId, blueprintRevisionId } = setupResult
    const now = Date.now()

    // Part (a): 25 retained revisions with middle-history redirected rev 6 (5 earlier candidates, rev 6 permitted redirected, 19 newer candidates!).
    const firstObsSubmitted = 'https://a4-firstobs.example.org/entry'
    const firstObsRedirected = 'https://a4-dest-firstobs.example.org/final-article'
    const hOld = '1'.repeat(64)
    const hNew = '2'.repeat(64)

    const rev6SnapId = await t.run(async (ctx) => {
      const idRow = await ctx.db.insert('learnSourceIdentities', {
        userId: identity.tokenIdentifier,
        learningVoidId,
        origin: 'user_url',
        externalKey: 'a4-firstobs-id',
        canonicalUrl: firstObsSubmitted,
        publicLocator: 'https://a4-firstobs.example.org/',
        privateLocator: firstObsSubmitted,
      })
      for (let rev = 1; rev <= 5; rev++) {
        await ctx.db.insert('learnSourceSnapshots', {
          userId: identity.tokenIdentifier,
          sourceIdentityId: idRow,
          learningVoidId,
          blueprintRevisionId,
          revision: rev,
          recordRevision: 1,
          status: 'candidate',
          effectiveStatus: 'candidate',
          publicLocator: 'https://a4-firstobs.example.org/',
          privateLocator: firstObsSubmitted,
          createdAt: now + rev,
          updatedAt: now + rev,
        })
      }
      const snap6 = await ctx.db.insert('learnSourceSnapshots', {
        userId: identity.tokenIdentifier,
        sourceIdentityId: idRow,
        learningVoidId,
        blueprintRevisionId,
        revision: 6,
        recordRevision: 2,
        status: 'evaluated',
        effectiveStatus: 'evaluated',
        contentHash: hOld,
        publicLocator: 'https://a4-dest-firstobs.example.org/',
        privateLocator: firstObsRedirected,
        contentType: 'text/html',
        rightsStatus: 'permitted',
        rightsProvenance: 'html_license',
        rightsPolicyVersion: 'learn-v2.rights.v2',
        fetchPolicyVersion: 'learn-v2.fetch.v2',
        conflictStatus: 'clear',
        createdAt: now + 6,
        updatedAt: now + 6,
      })
      await ctx.db.insert('learnSourceExcerpts', {
        userId: identity.tokenIdentifier,
        sourceSnapshotId: snap6,
        locator: 'https://a4-dest-firstobs.example.org/',
        privateLocator: firstObsRedirected,
        excerpt: 'Revision 6 middle-history redirected excerpt.',
        rightsStatus: 'permitted',
        trustClassification: 'untrusted_source_data',
      })
      // 19 newer candidate revisions (rev 7..25) placing rev 6 strictly in the middle of history!
      for (let rev = 7; rev <= 25; rev++) {
        await ctx.db.insert('learnSourceSnapshots', {
          userId: identity.tokenIdentifier,
          sourceIdentityId: idRow,
          learningVoidId,
          blueprintRevisionId,
          revision: rev,
          recordRevision: 1,
          status: 'candidate',
          effectiveStatus: 'candidate',
          publicLocator: 'https://a4-firstobs.example.org/',
          privateLocator: firstObsSubmitted,
          createdAt: now + rev,
          updatedAt: now + rev,
        })
      }
      return snap6
    })

    // First-observation correction on firstObsSubmitted (different contentHash hNew) -> inline backfill stamps rev 6,
    // then roll back BEFORE drain!
    phaseGFlags.enabled = true
    const storedObs = await t.mutation(internal.learnPhaseGSearch.storeVerifiedSharedPublicSource, {
      canonicalUrl: firstObsSubmitted,
      publicLocator: firstObsSubmitted,
      title: 'First Obs Entry',
      attribution: 'Publisher (CC0-1.0)',
      license: 'CC0-1.0',
      licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
      rightsProvenance: 'html_license',
      rightsPolicyVersion: 'learn-v2.rights.v2',
      contentHash: hNew,
      contentType: 'text/html',
      verifiedExcerpt: 'Updated first-obs entry text.',
      fetch: { observationVersion: 0, urls: [firstObsSubmitted] },
      nowMs: now + 100,
    })
    expect(storedObs.kind).toMatch(/stored|updated/u)
    phaseGFlags.enabled = false

    const rev6BeforeDrain = await t.run(ctx => ctx.db.get(rev6SnapId))
    expect(rev6BeforeDrain?.publicAccess?.backfilled).toBe(true)
    expect(rev6BeforeDrain?.hasRedirectHops).toBe(true)

    const assertAll5Suppressed = async (snapId: Id<'learnSourceSnapshots'>, excerptSecret: string, tag: string) => {
      const got = await owner.query(api.learnV2Sources.getSource, { sourceSnapshotId: snapId })
      expect(got?.contentHash, `${tag} getSource hash`).toBeUndefined()
      expect(got?.publicLocator, `${tag} getSource locator`).toBeUndefined()

      let cursor: string | null = null
      let listedRow: { _id: Id<'learnSourceSnapshots'>, contentHash?: string, publicLocator?: string } | undefined
      while (!listedRow) {
        const listed: { page: Array<{ _id: Id<'learnSourceSnapshots'>, contentHash?: string, publicLocator?: string }>, isDone: boolean, continueCursor: string } = await owner.query(api.learnV2Sources.listSources, {
          learningVoidId,
          paginationOpts: { cursor, numItems: 16 },
        })
        listedRow = listed.page.find(r => r._id === snapId)
        if (listed.isDone || !listed.continueCursor) break
        cursor = listed.continueCursor
      }
      expect(listedRow, `${tag} listSources`).toBeDefined()
      expect(listedRow?.contentHash, `${tag} listSources hash`).toBeUndefined()
      expect(listedRow?.publicLocator, `${tag} listSources locator`).toBeUndefined()

      let revCursor: string | null = null
      let reviewRow: { _id: Id<'learnSourceSnapshots'>, contentHash?: string, publicLocator?: string, excerpt: string | null, rights: { access: string } } | undefined
      while (!reviewRow) {
        const rev: { page: Array<{ _id: Id<'learnSourceSnapshots'>, contentHash?: string, publicLocator?: string, excerpt: string | null, rights: { access: string } }>, isDone: boolean, continueCursor: string } = await owner.query(api.learnV2Sources.listSourceReview, {
          blueprintRevisionId,
          paginationOpts: { cursor: revCursor, numItems: 16 },
        })
        reviewRow = rev.page.find(r => r._id === snapId)
        if (rev.isDone || !rev.continueCursor) break
        revCursor = rev.continueCursor
      }
      expect(reviewRow, `${tag} listSourceReview`).toBeDefined()
      expect(reviewRow?.contentHash, `${tag} listSourceReview hash`).toBeUndefined()
      expect(reviewRow?.excerpt, `${tag} listSourceReview excerpt`).toBeNull()
      expect(reviewRow?.rights.access, `${tag} listSourceReview access`).toBe('evidence_unavailable')

      await expect(owner.mutation(api.learnV2Sources.acceptSource, {
        sourceSnapshotId: snapId,
        expectedRevision: 2,
        idempotencyKey: `a4-accept-${tag}-${String(snapId)}`,
      })).rejects.toThrow(/cannot be accepted|revision conflict/iu)

      let auth = await owner.mutation(api.dataExport.authorizePersonalExport, {})
      while (!auth.done) {
        auth = await owner.mutation(api.dataExport.authorizePersonalExport, {
          authorizationId: auth.authorizationId, cursor: auth.cursor ?? undefined,
        })
      }
      const exportedSnaps: Array<Record<string, unknown>> = []
      let sCursor: string | null = null
      while (true) {
        const p: { page: Array<Record<string, unknown>>, isDone: boolean, continueCursor: string } = await owner.query(api.dataExport.getUserDataPage, {
          collection: 'learnSourceSnapshots',
          paginationOpts: { cursor: sCursor, numItems: 8 },
          authorizationId: auth.authorizationId,
        })
        exportedSnaps.push(...p.page)
        if (p.isDone || !p.continueCursor) break
        sCursor = p.continueCursor
      }
      expect(exportedSnaps.find(r => r._id === snapId), `${tag} export snapshot`)
        .toMatchObject({ rightsStatus: 'prohibited', effectiveStatus: 'unavailable' })

      const exportedExcerpts: Array<Record<string, unknown>> = []
      let eCursor: string | null = null
      while (true) {
        const p: { page: Array<Record<string, unknown>>, isDone: boolean, continueCursor: string } = await owner.query(api.dataExport.getUserDataPage, {
          collection: 'learnSourceExcerpts',
          paginationOpts: { cursor: eCursor, numItems: 8 },
          authorizationId: auth.authorizationId,
        })
        exportedExcerpts.push(...p.page)
        if (p.isDone || !p.continueCursor) break
        eCursor = p.continueCursor
      }
      expect(JSON.stringify(exportedExcerpts), `${tag} export excerpt`).not.toContain(excerptSecret)
    }

    // Cleanup MUST have been triggered AND rev 6 MUST be suppressed PRE-DRAIN across ALL 5 surfaces!
    expect((await t.run(ctx => ctx.db.system.query('_scheduled_functions').collect())).length).toBeGreaterThanOrEqual(1)
    await assertAll5Suppressed(rev6SnapId, 'Revision 6 middle-history redirected excerpt.', 'rev6-predrain')

    await t.finishAllScheduledFunctions(vi.runAllTimers)
    expect(await t.run(ctx => ctx.db.get(rev6SnapId))).toMatchObject({
      rightsStatus: 'prohibited',
      effectiveStatus: 'unavailable',
    })

    // Part (b): 25 retained revisions (rev 1..16 candidates + middle-history redirected rev 17 & 18 + rev 19..25 newer candidates!)
    // under a percent-encoded submitted URL (`/%6Danual`) withdrawn via canonical `/manual`!
    const encodedSubmitted = 'https://a4-withdraw.example.org/%6Danual'
    const canonicalSubmitted = 'https://a4-withdraw.example.org/manual'
    const redirectedDest = 'https://a4-dest-withdraw.example.org/handbook'

    const { rev17SnapId, rev18SnapId } = await t.run(async (ctx) => {
      const idRow = await ctx.db.insert('learnSourceIdentities', {
        userId: identity.tokenIdentifier,
        learningVoidId,
        origin: 'user_url',
        externalKey: 'a4-withdraw-encoded-id',
        canonicalUrl: encodedSubmitted,
        publicLocator: 'https://a4-withdraw.example.org/',
        privateLocator: encodedSubmitted,
      })
      for (let rev = 1; rev <= 16; rev++) {
        await ctx.db.insert('learnSourceSnapshots', {
          userId: identity.tokenIdentifier,
          sourceIdentityId: idRow,
          learningVoidId,
          blueprintRevisionId,
          revision: rev,
          recordRevision: 1,
          status: 'candidate',
          effectiveStatus: 'candidate',
          publicLocator: 'https://a4-withdraw.example.org/',
          privateLocator: encodedSubmitted,
          createdAt: now + 200 + rev,
          updatedAt: now + 200 + rev,
        })
      }
      const makeRedirected = async (rev: number) => {
        const snapId = await ctx.db.insert('learnSourceSnapshots', {
          userId: identity.tokenIdentifier,
          sourceIdentityId: idRow,
          learningVoidId,
          blueprintRevisionId,
          revision: rev,
          recordRevision: 2,
          status: 'evaluated',
          effectiveStatus: 'evaluated',
          contentHash: hOld,
          publicLocator: 'https://a4-dest-withdraw.example.org/',
          privateLocator: `${redirectedDest}?v=${rev}`,
          contentType: 'text/html',
          rightsStatus: 'permitted',
          rightsProvenance: 'html_license',
          rightsPolicyVersion: 'learn-v2.rights.v2',
          fetchPolicyVersion: 'learn-v2.fetch.v2',
          conflictStatus: 'clear',
          createdAt: now + 200 + rev,
          updatedAt: now + 200 + rev,
        })
        await ctx.db.insert('learnSourceExcerpts', {
          userId: identity.tokenIdentifier,
          sourceSnapshotId: snapId,
          locator: 'https://a4-dest-withdraw.example.org/',
          privateLocator: `${redirectedDest}?v=${rev}`,
          excerpt: `Redirected secret excerpt rev ${rev}`,
          rightsStatus: 'permitted',
          trustClassification: 'untrusted_source_data',
        })
        return snapId
      }
      const r17 = await makeRedirected(17)
      const r18 = await makeRedirected(18)
      for (let rev = 19; rev <= 25; rev++) {
        await ctx.db.insert('learnSourceSnapshots', {
          userId: identity.tokenIdentifier,
          sourceIdentityId: idRow,
          learningVoidId,
          blueprintRevisionId,
          revision: rev,
          recordRevision: 1,
          status: 'candidate',
          effectiveStatus: 'candidate',
          publicLocator: 'https://a4-withdraw.example.org/',
          privateLocator: encodedSubmitted,
          createdAt: now + 200 + rev,
          updatedAt: now + 200 + rev,
        })
      }
      return { rev17SnapId: r17, rev18SnapId: r18 }
    })

    // Run pre-activation backfill before withdrawal!
    phaseGFlags.enabled = true
    await t.mutation(internal.learnPhaseGSearch.backfillPhaseGSourceProvenance, {})
    await t.finishAllScheduledFunctions(vi.runAllTimers)

    const wEnc17 = await t.mutation(internal.learnPhaseGSearch.invalidateSharedPublicSourceRights, {
      urls: [canonicalSubmitted],
      reason: 'robots_denied',
      nowMs: now + 500,
    })
    expect(wEnc17).toMatchObject({ kind: 'invalidated', continuationScheduled: true })
    phaseGFlags.enabled = false

    // O(1) Transaction-1 phaseGSnapshotRightsKeys lookup IMMEDIATELY invalidates middle-history redirected rev 17 & 18!
    expect((await t.run(ctx => ctx.db.get(rev17SnapId)))?.rightsStatus).toBe('prohibited')
    expect((await t.run(ctx => ctx.db.get(rev18SnapId)))?.rightsStatus).toBe('prohibited')
    await assertAll5Suppressed(rev17SnapId, 'Redirected secret excerpt rev 17', 'rev17-predrain')
    await assertAll5Suppressed(rev18SnapId, 'Redirected secret excerpt rev 18', 'rev18-predrain')

    // Drain ALL bounded per-identity continuation batches -> rev 17 & 18 MUST BOTH be permanently prohibited!
    await t.finishAllScheduledFunctions(vi.runAllTimers)
    for (const [snapId, secret, tag] of [
      [rev17SnapId, 'Redirected secret excerpt rev 17', 'rev17-postdrain'],
      [rev18SnapId, 'Redirected secret excerpt rev 18', 'rev18-postdrain'],
    ] as const) {
      expect(await t.run(ctx => ctx.db.get(snapId))).toMatchObject({
        rightsStatus: 'prohibited',
        effectiveStatus: 'unavailable',
      })
      await assertAll5Suppressed(snapId, secret, tag)
    }
    expect(await t.run(async ctx =>
      (await ctx.db.query('phaseGSharedPublicSources').collect()).filter(r => isPhaseGMetaKey(r.canonicalUrl))))
      .toHaveLength(0)
  })

  test.each([
    ['CC0-1.0', 'CC0-1.0', true],
    ['PDM-1.0', 'PDM-1.0', true],
    ['CC0-1.0', 'PDM-1.0', false],
    ['PDM-1.0', 'CC0-1.0', false],
  ] as const)(
    'R2a+R2b A1: Phase G-admitted snapshot persists publicAccess.rightsMetadataHash and handles %s -> %s symmetrically (shouldSurvive=%s)',
    async (initialLicense, observedLicense, shouldSurvive) => {
      vi.useFakeTimers()
      vi.stubEnv('LEARN_V2_ENABLED', 'true')
      const setupResult = await setup()
      const { t, owner, learningVoidId, blueprintRevisionId } = setupResult
      const now = Date.now()
      const url = `https://a1-matrix-${initialLicense.toLowerCase()}-${observedLicense.toLowerCase()}.example.org/manual`
      const h1 = '5'.repeat(64)
      const licenseUrlFor = (lic: 'CC0-1.0' | 'PDM-1.0') =>
        lic === 'PDM-1.0'
          ? 'https://creativecommons.org/publicdomain/mark/1.0/'
          : 'https://creativecommons.org/publicdomain/zero/1.0/'

      // 1. Admit initial snapshot via real registered replayOrAcquireFetch -> commitFetchResult while Phase G is enabled.
      phaseGFlags.enabled = true
      const reg = await register(setupResult, `a1-reg-${initialLicense}-${observedLicense}`, url)
      const adm = await t.mutation(internal.learnV2Sources.replayOrAcquireFetch, {
        tokenIdentifier: identity.tokenIdentifier,
        sourceSnapshotId: reg.sourceSnapshotId,
        expectedRevision: 1,
        idempotencyKey: `a1-fetch-${initialLicense}-${observedLicense}`,
      })
      if (adm.kind !== 'acquired') throw new Error('Expected acquired Phase G lease')
      const committed = await t.mutation(internal.learnV2Sources.commitFetchResult, {
        tokenIdentifier: identity.tokenIdentifier,
        sourceSnapshotId: reg.sourceSnapshotId,
        expectedRevision: 1,
        idempotencyKey: `a1-fetch-${initialLicense}-${observedLicense}`,
        leaseId: adm.leaseId,
        leaseToken: adm.leaseToken,
        requestFingerprint: adm.requestFingerprint,
        result: {
          kind: 'success',
          finalUrl: url,
          observedUrls: [url],
          publicLocator: url,
          license: initialLicense,
          licenseUrl: licenseUrlFor(initialLicense),
          contentHash: h1,
          contentType: 'text/html',
          wireBytes: 256,
          decodedBytes: 256,
          excerpt: `Admitted ${initialLicense} excerpt.`,
          trustClassification: 'untrusted_source_data',
          rightsStatus: 'permitted',
          rightsProvenance: 'html_license',
          rightsPolicyVersion: 'learn-v2.rights.v2',
          fetchPolicyVersion: 'learn-v2.fetch.v2',
        },
      })
      const evaluated = await owner.mutation(api.learnV2Sources.prepareFetchedSourceForReview, {
        sourceSnapshotId: reg.sourceSnapshotId,
        expectedRevision: committed.recordRevision,
        idempotencyKey: `a1-eval-${initialLicense}-${observedLicense}`,
      })

      // Confirm publicAccess.rightsMetadataHash was persisted with the exact hash of initialLicense!
      const expectedInitialHash = await sourceRightsMetadataKey({
        rightsProvenance: 'html_license',
        license: initialLicense,
        licenseUrl: licenseUrlFor(initialLicense),
        rightsPolicyVersion: 'learn-v2.rights.v2',
      })
      const storedSnap = await t.run(ctx => ctx.db.get(reg.sourceSnapshotId))
      expect(storedSnap?.publicAccess?.rightsMetadataHash).toBe(expectedInitialHash)

      // 2. Deliver identical-byte observation with observedLicense, then flip Phase G OFF (rollback) before drain!
      await t.mutation(internal.learnPhaseGSearch.storeVerifiedSharedPublicSource, {
        canonicalUrl: url,
        publicLocator: url,
        title: `Observed ${observedLicense}`,
        attribution: `Publisher (${observedLicense})`,
        license: observedLicense,
        licenseUrl: licenseUrlFor(observedLicense),
        rightsProvenance: 'html_license',
        rightsPolicyVersion: 'learn-v2.rights.v2',
        contentHash: h1,
        contentType: 'text/html',
        verifiedExcerpt: `Observed ${observedLicense} excerpt.`,
        fetch: { observationVersion: 1, urls: [url] },
        nowMs: now + 1_000,
      })
      phaseGFlags.enabled = false

      const checkAllSurfaces = async (tag: string) => {
        const got = await owner.query(api.learnV2Sources.getSource, { sourceSnapshotId: reg.sourceSnapshotId })
        const listed = await owner.query(api.learnV2Sources.listSources, {
          learningVoidId,
          paginationOpts: { cursor: null, numItems: 8 },
        })
        const listedRow = listed.page.find(r => r._id === reg.sourceSnapshotId)
        const review = await owner.query(api.learnV2Sources.listSourceReview, {
          blueprintRevisionId,
          paginationOpts: { cursor: null, numItems: 8 },
        })
        const reviewRow = review.page.find(r => r._id === reg.sourceSnapshotId)
        let auth = await owner.mutation(api.dataExport.authorizePersonalExport, {})
        while (!auth.done) {
          auth = await owner.mutation(api.dataExport.authorizePersonalExport, {
            authorizationId: auth.authorizationId, cursor: auth.cursor ?? undefined,
          })
        }
        const exported = await owner.query(api.dataExport.getUserDataPage, {
          collection: 'learnSourceSnapshots',
          paginationOpts: { cursor: null, numItems: 8 },
          authorizationId: auth.authorizationId,
        })
        const exportedRow = exported.page.find(r => r._id === reg.sourceSnapshotId)
        if (shouldSurvive) {
          expect(got?.contentHash, `${tag} getSource`).toBe(h1)
          expect(listedRow?.contentHash, `${tag} listSources`).toBe(h1)
          expect(reviewRow?.contentHash, `${tag} listSourceReview`).toBe(h1)
          expect(reviewRow?.excerpt, `${tag} review excerpt`).toBe(`Admitted ${initialLicense} excerpt.`)
          expect(exportedRow, `${tag} export`).toMatchObject({ rightsStatus: 'permitted' })
        }
        else {
          expect(got?.contentHash, `${tag} getSource`).toBeUndefined()
          expect(got?.publicLocator, `${tag} getSource locator`).toBeUndefined()
          expect(listedRow?.contentHash, `${tag} listSources`).toBeUndefined()
          expect(reviewRow?.contentHash, `${tag} listSourceReview`).toBeUndefined()
          expect(reviewRow?.excerpt, `${tag} review excerpt`).toBeNull()
          expect(reviewRow?.rights.access, `${tag} review access`).toBe('evidence_unavailable')
          expect(exportedRow, `${tag} export`).toMatchObject({ rightsStatus: 'prohibited', effectiveStatus: 'unavailable' })
        }
      }

      // 3. Check pre-drain AND post-drain!
      await checkAllSurfaces('pre-drain')
      await t.finishAllScheduledFunctions(vi.runAllTimers)
      await checkAllSurfaces('post-drain')

      if (shouldSurvive) {
        expect((await t.run(ctx => ctx.db.get(reg.sourceSnapshotId)))?.rightsStatus).toBe('permitted')
        const accepted = await owner.mutation(api.learnV2Sources.acceptSource, {
          sourceSnapshotId: reg.sourceSnapshotId,
          expectedRevision: evaluated.recordRevision,
          idempotencyKey: `a1-accept-ok-${initialLicense}-${observedLicense}`,
        })
        expect(accepted.status).toBe('user_accepted')
      }
      else {
        expect(await t.run(ctx => ctx.db.get(reg.sourceSnapshotId))).toMatchObject({
          rightsStatus: 'prohibited',
          effectiveStatus: 'unavailable',
        })
        await expect(owner.mutation(api.learnV2Sources.acceptSource, {
          sourceSnapshotId: reg.sourceSnapshotId,
          expectedRevision: evaluated.recordRevision,
          idempotencyKey: `a1-accept-deny-${initialLicense}-${observedLicense}`,
        })).rejects.toThrow(/cannot be accepted|revision conflict/iu)
      }
    },
  )

  test('pre-activation provenance backfill fails closed with 0 reads/writes when Phase G is off, gates >16 unkeyed rows across prepareDiscoveryContext/reserveAndSealDispatchPermit/replayOrAcquireFetch/storeVerifiedSharedPublicSource, drains idempotently, and detects post-rollback ordinary snapshots on re-enablement', async () => {
    vi.useFakeTimers()
    vi.stubEnv('LEARN_V2_ENABLED', 'true')
    vi.stubEnv('NUXT_BETTER_AUTH_SECRET', 'backfill-contract-secret-123456')
    phaseGFlags.enabled = false
    const setupResult = await setup()
    const { t, owner, learningVoidId, blueprintRevisionId } = setupResult
    const now = Date.now()

    // 1. Seed 20 (>16) unkeyed permitted web snapshots + 1 non-web snapshot + 1 purged snapshot while Phase G is OFF.
    const { webSnapIds, nonWebSnapId, purgedSnapId } = await t.run(async (ctx) => {
      const webSnapIds: Id<'learnSourceSnapshots'>[] = []
      for (let i = 0; i < 20; i++) {
        const url = `https://backfill-gate.example.org/doc-${i}`
        const idRow = await ctx.db.insert('learnSourceIdentities', {
          userId: identity.tokenIdentifier,
          learningVoidId,
          origin: 'user_url',
          externalKey: `bf-web-${i}`,
          canonicalUrl: url,
          publicLocator: 'https://backfill-gate.example.org/',
          privateLocator: url,
        })
        const snapId = await ctx.db.insert('learnSourceSnapshots', {
          userId: identity.tokenIdentifier,
          sourceIdentityId: idRow,
          learningVoidId,
          blueprintRevisionId,
          revision: 1,
          recordRevision: 2,
          status: 'evaluated',
          effectiveStatus: 'evaluated',
          contentHash: 'a'.repeat(64),
          publicLocator: 'https://backfill-gate.example.org/',
          privateLocator: url,
          contentType: 'text/html',
          rightsStatus: 'permitted',
          rightsProvenance: 'html_license',
          rightsPolicyVersion: 'learn-v2.rights.v2',
          fetchPolicyVersion: 'learn-v2.fetch.v2',
          conflictStatus: 'clear',
          createdAt: now + i,
          updatedAt: now + i,
        })
        await ctx.db.insert('learnSourceExcerpts', {
          userId: identity.tokenIdentifier,
          sourceSnapshotId: snapId,
          locator: 'https://backfill-gate.example.org/',
          privateLocator: url,
          excerpt: `Backfill excerpt ${i}`,
          rightsStatus: 'permitted',
          trustClassification: 'untrusted_source_data',
        })
        webSnapIds.push(snapId)
      }
      const localId = await ctx.db.insert('learnSourceIdentities', {
        userId: identity.tokenIdentifier,
        learningVoidId,
        origin: 'folder_document',
        externalKey: 'bf-local-0',
      })
      const nonWebSnapId = await ctx.db.insert('learnSourceSnapshots', {
        userId: identity.tokenIdentifier,
        sourceIdentityId: localId,
        learningVoidId,
        blueprintRevisionId,
        revision: 1,
        recordRevision: 2,
        status: 'evaluated',
        effectiveStatus: 'evaluated',
        contentHash: 'b'.repeat(64),
        rightsStatus: 'permitted',
        conflictStatus: 'clear',
        createdAt: now + 50,
      })
      const purgedId = await ctx.db.insert('learnSourceIdentities', {
        userId: identity.tokenIdentifier,
        learningVoidId,
        origin: 'user_url',
        externalKey: 'bf-purged-0',
        canonicalUrl: 'https://backfill-gate.example.org/purged',
      })
      const purgedSnapId = await ctx.db.insert('learnSourceSnapshots', {
        userId: identity.tokenIdentifier,
        sourceIdentityId: purgedId,
        learningVoidId,
        blueprintRevisionId,
        revision: 1,
        recordRevision: 2,
        status: 'rejected',
        effectiveStatus: 'rejected',
        rightsStatus: 'permitted',
        evidencePurgedAt: now - 1_000,
        createdAt: now + 51,
      })
      return { webSnapIds, nonWebSnapId, purgedSnapId }
    })

    // 2. When Phase G is OFF, backfillPhaseGSourceProvenance fails closed with EXACT 0 reads, 0 writes, 0 scheduled jobs!
    const offBackfill = await owner.mutation(async (ctx) => {
      const res = await ctx.runMutation(internal.learnPhaseGSearch.backfillPhaseGSourceProvenance, {})
      const m = await ctx.meta.getTransactionMetrics()
      return { res, queries: m.databaseQueries.used, docs: m.documentsRead.used, writes: m.documentsWritten.used }
    })
    expect(offBackfill).toEqual({
      res: { ok: false, enabled: false, reason: 'phase_g_disabled' },
      queries: 0,
      docs: 0,
      writes: 0,
    })
    expect(await t.run(ctx => ctx.db.system.query('_scheduled_functions').collect())).toHaveLength(0)

    // 3. Flip Phase G ON while 22 (>16) unkeyed permitted rows remain:
    //    ALL Phase G admission gates MUST fail closed with provenance_backfill_required!
    const regCand = await register(setupResult, 'bf-gate-cand', 'https://backfill-new.example.org/lesson')
    phaseGFlags.enabled = true

    const prepBlocked = await t.query(internal.learnPhaseGSearch.prepareDiscoveryContext, {
      tokenIdentifier: identity.tokenIdentifier,
      teachingScope: {
        kind: 'blueprint',
        learningVoidId,
        blueprintRevisionId,
        expectedVoidRevision: 1,
        expectedBlueprintRecordRevision: 1,
      },
      nowMs: now + 100,
    })
    expect(prepBlocked).toMatchObject({ enabled: true, admitted: false, reason: 'provenance_backfill_required' })

    const hex = 'a'.repeat(64)
    const reserveBlocked = await t.mutation(internal.learnPhaseGSearch.reserveAndSealDispatchPermit, {
      tokenIdentifier: identity.tokenIdentifier,
      teachingScope: {
        kind: 'blueprint',
        learningVoidId,
        blueprintRevisionId,
        expectedVoidRevision: 1,
        expectedBlueprintRecordRevision: 1,
      },
      provider: 'publisher_safe_fetch',
      discoveryRunKey: `sha256:${hex}`,
      idempotencyKeyHash: `sha256:${hex}`,
      requestFingerprint: `sha256:${hex}`,
      queryFingerprint: `hmac-sha256:${hex}`,
      nowMs: now + 100,
    })
    expect(reserveBlocked).toMatchObject({
      kind: 'denied',
      reason: 'provenance_backfill_required',
      allowLabelledT2Teaching: false,
    })

    const leaseBlocked = await t.mutation(internal.learnV2Sources.replayOrAcquireFetch, {
      tokenIdentifier: identity.tokenIdentifier,
      sourceSnapshotId: regCand.sourceSnapshotId,
      expectedRevision: 1,
      idempotencyKey: 'bf-gate-lease-blocked',
    })
    expect(leaseBlocked).toEqual({ kind: 'retryable_denial', reason: 'provenance_backfill_required' })

    const storeBlocked = await t.mutation(internal.learnPhaseGSearch.storeVerifiedSharedPublicSource, {
      canonicalUrl: 'https://backfill-new.example.org/lesson',
      publicLocator: 'https://backfill-new.example.org/lesson',
      title: 'Blocked before backfill',
      attribution: 'Publisher',
      rightsProvenance: 'html_license',
      contentHash: 'c'.repeat(64),
      contentType: 'text/html',
      verifiedExcerpt: 'Should be rejected until backfill finishes.',
      nowMs: now + 100,
    })
    expect(storeBlocked).toEqual({ kind: 'rejected', reason: 'provenance_backfill_required' })

    // 4. Drain backfill in bounded pages (batchSize=8: 8 + 8 + 6 = 22) and verify exact classification & idempotency!
    const step1 = await t.mutation(internal.learnPhaseGSearch.backfillPhaseGSourceProvenance, {
      batchSize: 8,
      scheduleContinuation: false,
    })
    expect(step1).toMatchObject({ ok: true, enabled: true, processed: 8, backfilledWeb: 8, hasMore: true })

    const step2 = await t.mutation(internal.learnPhaseGSearch.backfillPhaseGSourceProvenance, {
      batchSize: 8,
      scheduleContinuation: false,
    })
    expect(step2).toMatchObject({ ok: true, enabled: true, processed: 8, backfilledWeb: 8, hasMore: true })

    const step3 = await t.mutation(internal.learnPhaseGSearch.backfillPhaseGSourceProvenance, {
      batchSize: 8,
      scheduleContinuation: false,
    })
    expect(step3).toMatchObject({ ok: true, enabled: true, processed: 6, backfilledWeb: 4, markedNonWeb: 1, markedPurged: 1, hasMore: false })

    // Idempotent repeat -> 0 processed, 0 writes, 0 scheduled!
    const step4 = await owner.mutation(async (ctx) => {
      const res = await ctx.runMutation(internal.learnPhaseGSearch.backfillPhaseGSourceProvenance, { scheduleContinuation: false })
      const m = await ctx.meta.getTransactionMetrics()
      return { res, writes: m.documentsWritten.used }
    })
    expect(step4).toEqual({
      res: { ok: true, enabled: true, processed: 0, backfilledWeb: 0, markedNonWeb: 0, markedPurged: 0, hasMore: false },
      writes: 0,
    })

    // Confirm exact stamped provenance on web, non-web, purged, and excerpts!
    const firstWeb = await t.run(ctx => ctx.db.get(webSnapIds[0]!))
    expect(firstWeb?.publicAccess).toMatchObject({
      backfilled: true,
      submitted: { key: await sourceRightsKey('https://backfill-gate.example.org/doc-0'), revision: 0, pathOnly: true },
      fetched: { key: await sourceRightsKey('https://backfill-gate.example.org/doc-0'), revision: 0, pathOnly: true },
    })
    expect(firstWeb?.publicAccess?.rightsMetadataHash).toBeUndefined()
    expect(firstWeb?.publicRightsKey).toBe(await sourceRepresentationRightsKey('https://backfill-gate.example.org/doc-0'))
    expect(firstWeb?.publicRightsRevision).toBe(0)
    const firstExcerpt = await t.run(ctx =>
      ctx.db.query('learnSourceExcerpts')
        .withIndex('by_userId_and_sourceSnapshotId', q => q.eq('userId', identity.tokenIdentifier).eq('sourceSnapshotId', webSnapIds[0]!))
        .unique())
    expect(firstExcerpt?.publicRightsTracked).toBe(true)
    expect((await t.run(ctx => ctx.db.get(nonWebSnapId)))?.publicRightsKey).toBe('local')
    expect((await t.run(ctx => ctx.db.get(purgedSnapId)))?.publicRightsKey).toBe('purged')

    // 5. After backfill completes, prepareDiscoveryContext and replayOrAcquireFetch BOTH admit cleanly!
    const prepAdmitted = await t.query(internal.learnPhaseGSearch.prepareDiscoveryContext, {
      tokenIdentifier: identity.tokenIdentifier,
      teachingScope: {
        kind: 'blueprint',
        learningVoidId,
        blueprintRevisionId,
        expectedVoidRevision: 1,
        expectedBlueprintRecordRevision: 1,
      },
      nowMs: now + 200,
    })
    expect(prepAdmitted).toMatchObject({ enabled: true, admitted: true })

    const leaseAdmitted = await t.mutation(internal.learnV2Sources.replayOrAcquireFetch, {
      tokenIdentifier: identity.tokenIdentifier,
      sourceSnapshotId: regCand.sourceSnapshotId,
      expectedRevision: 1,
      idempotencyKey: 'bf-gate-lease-ok',
    })
    expect(leaseAdmitted.kind).toBe('acquired')
    if (leaseAdmitted.kind !== 'acquired') throw new Error('Expected admitted Phase G lease')
    // Settle/release the in-flight Phase G lease before testing steady-state off-window creation.
    await t.mutation(internal.learnV2Sources.releaseFetchLease, {
      tokenIdentifier: identity.tokenIdentifier,
      leaseId: leaseAdmitted.leaseId,
      leaseToken: leaseAdmitted.leaseToken,
    })

    // 6. Rollback on -> off -> on: a new ordinary snapshot created while OFF is automatically detected
    //    and inline-backfilled upon re-enablement (zero stale completion marker risk!).
    phaseGFlags.enabled = false
    const offUrl = 'https://backfill-off-window.example.org/doc'
    const offReg = await register(setupResult, 'bf-off-win-reg', offUrl)
    const offAdm = await t.mutation(internal.learnV2Sources.replayOrAcquireFetch, {
      tokenIdentifier: identity.tokenIdentifier,
      sourceSnapshotId: offReg.sourceSnapshotId,
      expectedRevision: 1,
      idempotencyKey: 'bf-off-win-fetch',
    })
    if (offAdm.kind !== 'acquired') throw new Error('Expected off-mode lease')
    await t.mutation(internal.learnV2Sources.commitFetchResult, {
      tokenIdentifier: identity.tokenIdentifier,
      sourceSnapshotId: offReg.sourceSnapshotId,
      expectedRevision: 1,
      idempotencyKey: 'bf-off-win-fetch',
      leaseId: offAdm.leaseId,
      leaseToken: offAdm.leaseToken,
      requestFingerprint: offAdm.requestFingerprint,
      result: {
        kind: 'success',
        finalUrl: offUrl,
        publicLocator: offUrl,
        contentHash: 'd'.repeat(64),
        contentType: 'text/html',
        wireBytes: 128,
        decodedBytes: 128,
        excerpt: 'Created during rollback off window.',
        trustClassification: 'untrusted_source_data',
        rightsStatus: 'permitted',
        rightsProvenance: 'html_license',
        rightsPolicyVersion: 'learn-v2.rights.v2',
        fetchPolicyVersion: 'learn-v2.fetch.v2',
      },
    })
    expect((await t.run(ctx => ctx.db.get(offReg.sourceSnapshotId)))?.publicRightsKey).toBeUndefined()

    // Re-enable Phase G -> next Phase G admission transparently detects & inline-backfills the new row!
    const reenableCand = await register(setupResult, 'bf-reenable-cand', 'https://backfill-reenable.example.org/doc')
    phaseGFlags.enabled = true
    const reenableLease = await t.mutation(internal.learnV2Sources.replayOrAcquireFetch, {
      tokenIdentifier: identity.tokenIdentifier,
      sourceSnapshotId: reenableCand.sourceSnapshotId,
      expectedRevision: 1,
      idempotencyKey: 'bf-reenable-fetch',
    })
    expect(reenableLease.kind).toBe('acquired')
    expect((await t.run(ctx => ctx.db.get(offReg.sourceSnapshotId)))?.publicAccess?.backfilled).toBe(true)
    expect((await t.run(ctx => ctx.db.get(offReg.sourceSnapshotId)))?.publicRightsKey)
      .toBe(await sourceRepresentationRightsKey(offUrl))
  })

  test.each([
    ['CC0-1.0', 'admit'],
    ['PDM-1.0', 'admit'],
    ['CC0-1.0', 'corrections_only'],
    ['PDM-1.0', 'corrections_only'],
  ] as const)(
    'R3a A1: existing matching legacy cache row AND repeated unchanged authoritative observation trigger revalidation for ambiguous legacy snapshots (%s, %s) while keeping Phase G-admitted and unobserved snapshots permitted and scheduling 0 jobs once clean',
    async (license, mode) => {
      vi.useFakeTimers()
      vi.stubEnv('LEARN_V2_ENABLED', 'true')
      vi.stubEnv('NUXT_BETTER_AUTH_SECRET', 'r3a-a1-secret-123456')
      phaseGFlags.enabled = false
      const setupResult = await setup()
      const { t, owner, learningVoidId, blueprintRevisionId } = setupResult
      const now = Date.now()
      const licenseUrl = license === 'PDM-1.0'
        ? 'https://creativecommons.org/publicdomain/mark/1.0/'
        : 'https://creativecommons.org/publicdomain/zero/1.0/'
      const h1 = '8'.repeat(64)

      const seedEvaluatedOrdinary = async (tag: string, url: string, excerptText: string) => {
        const reg = await register(setupResult, `r3a-a1-reg-${tag}`, url)
        const adm = await t.mutation(internal.learnV2Sources.replayOrAcquireFetch, {
          tokenIdentifier: identity.tokenIdentifier,
          sourceSnapshotId: reg.sourceSnapshotId,
          expectedRevision: 1,
          idempotencyKey: `r3a-a1-fetch-${tag}`,
        })
        if (adm.kind !== 'acquired') throw new Error(`Expected lease for ${tag}`)
        const committed = await t.mutation(internal.learnV2Sources.commitFetchResult, {
          tokenIdentifier: identity.tokenIdentifier,
          sourceSnapshotId: reg.sourceSnapshotId,
          expectedRevision: 1,
          idempotencyKey: `r3a-a1-fetch-${tag}`,
          leaseId: adm.leaseId,
          leaseToken: adm.leaseToken,
          requestFingerprint: adm.requestFingerprint,
          result: {
            kind: 'success',
            finalUrl: url,
            observedUrls: [url],
            publicLocator: url,
            license,
            licenseUrl,
            contentHash: h1,
            contentType: 'text/html',
            wireBytes: 256,
            decodedBytes: 256,
            excerpt: excerptText,
            trustClassification: 'untrusted_source_data',
            rightsStatus: 'permitted',
            rightsProvenance: 'html_license',
            rightsPolicyVersion: 'learn-v2.rights.v2',
            fetchPolicyVersion: 'learn-v2.fetch.v2',
          },
        })
        const evaluated = await owner.mutation(api.learnV2Sources.prepareFetchedSourceForReview, {
          sourceSnapshotId: reg.sourceSnapshotId,
          expectedRevision: committed.recordRevision,
          idempotencyKey: `r3a-a1-eval-${tag}`,
        })
        return { sourceSnapshotId: reg.sourceSnapshotId, evaluatedRevision: evaluated.recordRevision }
      }

      const monthDate = new Date(now)
      const monthKey = `${monthDate.getUTCFullYear()}-${String(monthDate.getUTCMonth() + 1).padStart(2, '0')}`
      const deliverSameObservation = async (url: string, obsKey: string, obsVersion: number) => {
        if (mode === 'admit') {
          phaseGFlags.enabled = true
          await t.mutation(internal.learnPhaseGSearch.storeVerifiedSharedPublicSource, {
            canonicalUrl: url,
            publicLocator: url,
            title: `Observed ${obsKey}`,
            attribution: `Publisher (${license})`,
            license,
            licenseUrl,
            rightsProvenance: 'html_license',
            rightsPolicyVersion: 'learn-v2.rights.v2',
            contentHash: h1,
            contentType: 'text/html',
            verifiedExcerpt: `Observed excerpt ${obsKey}`,
            fetch: { observationVersion: obsVersion, urls: [url] },
            nowMs: now + 1_000 + obsVersion * 100,
          })
          phaseGFlags.enabled = false
        }
        else {
          phaseGFlags.enabled = true
          await t.mutation(internal.learnPhaseGSearch.upsertApprovedProviderProfile, {
            provider: 'publisher_safe_fetch',
            providerAccountKey: 'keyless-approved',
            profileVersion: `publisher_safe_fetch-${monthKey}-v1`,
            approvalStatus: 'approved',
            approvedBy: 'owner-operator',
            billingMode: 'free',
            windowKind: 'utc_month',
            windowStartsAt: Date.UTC(monthDate.getUTCFullYear(), monthDate.getUTCMonth(), 1, 0, 0, 0, 0),
            windowEndsAt: Date.UTC(monthDate.getUTCFullYear(), monthDate.getUTCMonth() + 1, 1, 0, 0, 0, 0),
            providerWindowKey: monthKey,
            maxRequestsPerWindow: 100_000,
            maxSpendMicroUsdPerWindow: 0,
            maxChargeMicroUsdPerRequest: 0,
            costHeadroomMicroUsd: 0,
            maxConcurrentDispatches: 3,
            rateLimitRequests: 60,
            rateLimitWindowMs: 60_000,
            requireDispatchLease: false,
            enabled: true,
            nowMs: now,
          })
          const keyHex = Buffer.from(obsKey).toString('hex').padEnd(64, '0').slice(0, 64)
          const reserved = await t.mutation(internal.learnPhaseGSearch.reserveAndSealDispatchPermit, {
            tokenIdentifier: identity.tokenIdentifier,
            teachingScope: {
              kind: 'blueprint',
              learningVoidId,
              blueprintRevisionId,
              expectedVoidRevision: 1,
              expectedBlueprintRecordRevision: 1,
            },
            provider: 'publisher_safe_fetch',
            discoveryRunKey: `sha256:${keyHex}`,
            idempotencyKeyHash: `sha256:${keyHex}`,
            requestFingerprint: `sha256:${keyHex}`,
            queryFingerprint: `hmac-sha256:${keyHex}`,
            nowMs: now + 1_000 + obsVersion * 100,
          }) as { kind: string, reservationId: Id<'phaseGSearchReservations'>, permitToken: string, revision: number }
          expect(reserved.kind).toBe('admitted')
          const dispatched = await t.mutation(internal.learnPhaseGSearch.markPermitDispatched, {
            tokenIdentifier: identity.tokenIdentifier,
            reservationId: reserved.reservationId,
            permitToken: reserved.permitToken,
            expectedRevision: reserved.revision,
            publisherUrl: url,
            nowMs: now + 1_050 + obsVersion * 100,
          }) as { kind: string, observationVersion?: number }
          expect(dispatched.kind).toBe('dispatched')
          phaseGFlags.enabled = false
          await t.mutation(internal.learnPhaseGSearch.storeVerifiedSharedPublicSource, {
            canonicalUrl: url,
            publicLocator: url,
            title: `Observed ${obsKey}`,
            attribution: `Publisher (${license})`,
            license,
            licenseUrl,
            rightsProvenance: 'html_license',
            rightsPolicyVersion: 'learn-v2.rights.v2',
            contentHash: h1,
            contentType: 'text/html',
            verifiedExcerpt: `Observed excerpt ${obsKey}`,
            publisherReservationId: reserved.reservationId,
            tokenIdentifier: identity.tokenIdentifier,
            fetch: { observationVersion: dispatched.observationVersion ?? obsVersion, urls: [url] },
            nowMs: now + 1_100 + obsVersion * 100,
          })
          await t.mutation(internal.learnPhaseGSearch.settleReservation, {
            tokenIdentifier: identity.tokenIdentifier,
            reservationId: reserved.reservationId,
            permitToken: reserved.permitToken,
            settlementIdempotencyKey: `r3a-a1-settle-${obsKey}`,
            outcome: 'charged',
            actualChargeMicroUsd: 0,
            resultCount: 1,
            nowMs: now + 1_150 + obsVersion * 100,
          })
        }
      }

      const assertSuppressedAfterRollback = async (snapId: Id<'learnSourceSnapshots'>, evalRev: number, secret: string, tag: string) => {
        const got = await owner.query(api.learnV2Sources.getSource, { sourceSnapshotId: snapId })
        expect(got?.contentHash, `${tag} getSource hash`).toBeUndefined()
        expect(got?.publicLocator, `${tag} getSource locator`).toBeUndefined()
        const review = await owner.query(api.learnV2Sources.listSourceReview, {
          blueprintRevisionId,
          paginationOpts: { cursor: null, numItems: 16 },
        })
        const row = review.page.find(r => r._id === snapId)
        expect(row?.excerpt, `${tag} review excerpt`).toBeNull()
        expect(row?.rights.access, `${tag} review access`).toBe('evidence_unavailable')
        await expect(owner.mutation(api.learnV2Sources.acceptSource, {
          sourceSnapshotId: snapId,
          expectedRevision: evalRev,
          idempotencyKey: `r3a-a1-accept-${tag}`,
        })).rejects.toThrow(/cannot be accepted|revision conflict/iu)

        let auth = await owner.mutation(api.dataExport.authorizePersonalExport, {})
        while (!auth.done) {
          auth = await owner.mutation(api.dataExport.authorizePersonalExport, {
            authorizationId: auth.authorizationId, cursor: auth.cursor ?? undefined,
          })
        }
        const exportedSnaps = await owner.query(api.dataExport.getUserDataPage, {
          collection: 'learnSourceSnapshots',
          paginationOpts: { cursor: null, numItems: 16 },
          authorizationId: auth.authorizationId,
        })
        expect(exportedSnaps.page.find(r => r._id === snapId), `${tag} export snap`)
          .toMatchObject({ rightsStatus: 'prohibited', effectiveStatus: 'unavailable' })
        const exportedExcerpts = await owner.query(api.dataExport.getUserDataPage, {
          collection: 'learnSourceExcerpts',
          paginationOpts: { cursor: null, numItems: 16 },
          authorizationId: auth.authorizationId,
        })
        expect(JSON.stringify(exportedExcerpts), `${tag} export excerpt`).not.toContain(secret)
      }

      // --- VARIANT 1: Existing matching legacy cache row (NO repr: root yet) + ambiguous legacy snapshot ---
      const v1Url = `https://r3a-a1-v1-${license.toLowerCase()}-${mode}.example.org/manual`
      const controlUrl = `https://r3a-a1-ctrl-${license.toLowerCase()}-${mode}.example.org/other`
      const v1Snap = await seedEvaluatedOrdinary(`v1-${license}-${mode}`, v1Url, 'Variant 1 legacy ambiguous excerpt.')
      const ctrlSnap = await seedEvaluatedOrdinary(`ctrl-${license}-${mode}`, controlUrl, 'Unobserved control excerpt.')

      // Seed matching legacy cache row at v1Url with identical contentHash + license (NO repr: root!).
      await t.run(ctx => ctx.db.insert('phaseGSharedPublicSources', {
        storageVersion: 'learn-v2.phase-g-storage.v1',
        canonicalUrl: v1Url,
        publicLocator: v1Url,
        title: 'Legacy Matching Cache Row',
        attribution: `Publisher (${license})`,
        license,
        licenseUrl,
        rightsStatus: 'permitted',
        rightsProvenance: 'html_license',
        contentHash: h1,
        contentType: 'text/html',
        verifiedExcerpt: 'Legacy cached excerpt.',
        topicTokens: ['manual'],
        searchText: 'Legacy Matching Cache Row',
        verifiedAt: now,
        expiresAt: now + 86_400_000,
      }))

      // Deliver matching authoritative observation -> MUST schedule/run revalidation cleanup!
      await deliverSameObservation(v1Url, `v1-${license}-${mode}`, 0)
      await assertSuppressedAfterRollback(v1Snap.sourceSnapshotId, v1Snap.evaluatedRevision, 'Variant 1 legacy ambiguous excerpt.', 'v1-predrain')
      await t.finishAllScheduledFunctions(vi.runAllTimers)
      expect(await t.run(ctx => ctx.db.get(v1Snap.sourceSnapshotId))).toMatchObject({
        rightsStatus: 'prohibited',
        effectiveStatus: 'unavailable',
      })
      await assertSuppressedAfterRollback(v1Snap.sourceSnapshotId, v1Snap.evaluatedRevision, 'Variant 1 legacy ambiguous excerpt.', 'v1-postdrain')

      // --- VARIANT 2: Repeated unchanged authoritative observation after rollback-created ordinary snapshot ---
      const v2Url = `https://r3a-a1-v2-${license.toLowerCase()}-${mode}.example.org/manual`
      // Step 2a: Phase G ON -> establish canonical repr: authority + valid Phase G-admitted snapshot!
      phaseGFlags.enabled = true
      const v2AdmittedSnap = await seedEvaluatedOrdinary(`v2-admitted-${license}-${mode}`, v2Url, 'Variant 2 Phase G admitted excerpt.')
      expect((await t.run(ctx => ctx.db.get(v2AdmittedSnap.sourceSnapshotId)))?.publicAccess?.rightsMetadataHash).toBeDefined()

      // Step 2b: Roll back Phase G -> create an ordinary off-mode snapshot for the EXACT SAME v2Url during rollback!
      phaseGFlags.enabled = false
      const v2RollbackLegacySnap = await seedEvaluatedOrdinary(`v2-rollback-${license}-${mode}`, v2Url, 'Variant 2 rollback-created ambiguous excerpt.')
      expect((await t.run(ctx => ctx.db.get(v2RollbackLegacySnap.sourceSnapshotId)))?.publicAccess).toBeUndefined()

      // Step 2c: Repeated UNCHANGED authoritative observation (same h1, same license!) arrives!
      // Canonical repr: root ALREADY exists with matching contentHash + rightsMetadataHash.
      await deliverSameObservation(v2Url, `v2-repeat-${license}-${mode}`, 2)
      await assertSuppressedAfterRollback(v2RollbackLegacySnap.sourceSnapshotId, v2RollbackLegacySnap.evaluatedRevision, 'Variant 2 rollback-created ambiguous excerpt.', 'v2-predrain')
      await t.finishAllScheduledFunctions(vi.runAllTimers)

      // Ambiguous rollback-created snapshot MUST be permanently prohibited!
      expect(await t.run(ctx => ctx.db.get(v2RollbackLegacySnap.sourceSnapshotId))).toMatchObject({
        rightsStatus: 'prohibited',
        effectiveStatus: 'unavailable',
      })
      await assertSuppressedAfterRollback(v2RollbackLegacySnap.sourceSnapshotId, v2RollbackLegacySnap.evaluatedRevision, 'Variant 2 rollback-created ambiguous excerpt.', 'v2-postdrain')

      // Valid Phase G-admitted snapshot (with matching publicAccess.rightsMetadataHash) MUST stay 100% permitted!
      expect((await t.run(ctx => ctx.db.get(v2AdmittedSnap.sourceSnapshotId)))?.rightsStatus).toBe('permitted')
      const gotAdmitted = await owner.query(api.learnV2Sources.getSource, { sourceSnapshotId: v2AdmittedSnap.sourceSnapshotId })
      expect(gotAdmitted?.contentHash).toBe(h1)

      // Positive control: unobserved ordinary snapshot stays 100% permitted & acceptable!
      expect((await t.run(ctx => ctx.db.get(ctrlSnap.sourceSnapshotId)))?.rightsStatus).toBe('permitted')
      const acceptedCtrl = await owner.mutation(api.learnV2Sources.acceptSource, {
        sourceSnapshotId: ctrlSnap.sourceSnapshotId,
        expectedRevision: ctrlSnap.evaluatedRevision,
        idempotencyKey: `r3a-a1-ctrl-ok-${license}-${mode}`,
      })
      expect(acceptedCtrl.status).toBe('user_accepted')

      // Step 2d: A4 0-job guarantee — once all ambiguous rows are drained, a subsequent repeated unchanged
      // observation schedules ZERO new cleanup jobs!
      const scheduledCountBefore = (await t.run(ctx => ctx.db.system.query('_scheduled_functions').collect())).length
      await deliverSameObservation(v2Url, `v2-clean-${license}-${mode}`, 5)
      const scheduledCountAfter = (await t.run(ctx => ctx.db.system.query('_scheduled_functions').collect())).length
      expect(scheduledCountAfter).toBe(scheduledCountBefore)
    },
  )

  test.each([
    ['withdrawal', 'CC0-1.0'],
    ['corrections_only', 'CC0-1.0'],
    ['corrections_only', 'PDM-1.0'],
  ] as const)(
    '#866 Item 1: rollback-created ordinary snapshots (direct behind 9 matches, percent-encoded manual behind 9 unrelated rows, redirected encoded URL, and >8 unkeyed overflow) are immediately suppressed pre-drain on %s (%s) while unrelated same-origin snapshots keep exact +0 off-mode parity',
    async (observationKind, license) => {
      vi.useFakeTimers()
      vi.stubEnv('LEARN_V2_ENABLED', 'true')
      vi.stubEnv('NUXT_BETTER_AUTH_SECRET', 'issue-866-item1-secret-123456')
      phaseGFlags.enabled = false
      const setupResult = await setup()
      const { t, owner, learningVoidId, blueprintRevisionId } = setupResult
      const now = Date.now()
      const h1 = '4'.repeat(64)
      const licenseUrl = license === 'PDM-1.0'
        ? 'https://creativecommons.org/publicdomain/mark/1.0/'
        : 'https://creativecommons.org/publicdomain/zero/1.0/'

      // Create Owner B (holds pre-rollback Phase G lease / publisher reservation)
      const ownerBIdentity = { tokenIdentifier: `https://auth.example.com|item1-owner-b-${observationKind}-${license}`, name: 'Owner B' }
      const ownerB = t.withIdentity(ownerBIdentity)
      await ownerB.mutation(api.users.upsertUser, {})
      await t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: ownerBIdentity.tokenIdentifier, enabled: true })
      const folderB = await ownerB.mutation(api.folders.createFolder, { name: 'Owner B Folder' })
      const voidB = await t.run(ctx => ctx.db.insert('learningVoids', {
        userId: ownerBIdentity.tokenIdentifier, folderId: folderB, title: 'Void B', status: 'draft', revision: 1, createdAt: 1, updatedAt: 1,
      }))
      const bpRevB = await t.run(async (ctx) => {
        const bp = await ctx.db.insert('learnBlueprints', { userId: ownerBIdentity.tokenIdentifier, learningVoidId: voidB, revision: 1, createdAt: 1 })
        return await ctx.db.insert('learnBlueprintRevisions', { userId: ownerBIdentity.tokenIdentifier, blueprintId: bp, learningVoidId: voidB, revision: 1, recordRevision: 1, status: 'source_review', createdAt: 1, updatedAt: 1 })
      })

      const directUrl = `https://item1-direct-${observationKind}-${license.toLowerCase()}.example.org/manual`
      const encCanonicalUrl = `https://item1-enc-${observationKind}-${license.toLowerCase()}.example.org/manual`
      const encSubmittedUrl = `https://item1-enc-${observationKind}-${license.toLowerCase()}.example.org/%6Danual`
      const redirCanonicalUrl = `https://item1-redir-src-${observationKind}-${license.toLowerCase()}.example.org/manual`
      const redirEncodedSubmittedUrl = `https://item1-redir-src-${observationKind}-${license.toLowerCase()}.example.org/%6Danual`
      const redirDestUrl = `https://item1-redir-dst-${observationKind}-${license.toLowerCase()}.example.org/handbook`
      const controlSameOriginUrl = `https://item1-enc-${observationKind}-${license.toLowerCase()}.example.org/unrelated-keep`

      // 1. Seed 9 pre-existing matching rows on directUrl + 9 unrelated rows alphabetically before /%6Danual on enc & redir origins.
      await t.run(async (ctx) => {
        for (let i = 0; i < 9; i++) {
          const directId = await ctx.db.insert('learnSourceIdentities', {
            userId: ownerBIdentity.tokenIdentifier,
            learningVoidId: voidB,
            origin: 'user_url',
            externalKey: `item1-pre-direct-${i}`,
            canonicalUrl: directUrl,
            publicLocator: `https://item1-direct-${observationKind}-${license.toLowerCase()}.example.org/`,
            privateLocator: directUrl,
          })
          await ctx.db.insert('learnSourceSnapshots', {
            userId: ownerBIdentity.tokenIdentifier,
            sourceIdentityId: directId,
            learningVoidId: voidB,
            blueprintRevisionId: bpRevB,
            revision: 1,
            recordRevision: 2,
            status: 'evaluated',
            effectiveStatus: 'evaluated',
            contentHash: h1,
            publicLocator: `https://item1-direct-${observationKind}-${license.toLowerCase()}.example.org/`,
            privateLocator: directUrl,
            contentType: 'text/html',
            rightsStatus: 'permitted',
            rightsProvenance: 'html_license',
            rightsPolicyVersion: 'learn-v2.rights.v2',
            fetchPolicyVersion: 'learn-v2.fetch.v2',
            conflictStatus: 'clear',
            createdAt: now + i,
            updatedAt: now + i,
          })
          for (const [tag, originHost] of [
            ['enc', `item1-enc-${observationKind}-${license.toLowerCase()}.example.org`],
            ['redir', `item1-redir-src-${observationKind}-${license.toLowerCase()}.example.org`],
          ] as const) {
            const fillerUrl = `https://${originHost}/!aaa-unrelated-${String(i).padStart(2, '0')}`
            const fillerId = await ctx.db.insert('learnSourceIdentities', {
              userId: ownerBIdentity.tokenIdentifier,
              learningVoidId: voidB,
              origin: 'user_url',
              externalKey: `item1-pre-${tag}-${i}`,
              canonicalUrl: fillerUrl,
              publicLocator: `https://${originHost}/`,
              privateLocator: fillerUrl,
            })
            await ctx.db.insert('learnSourceSnapshots', {
              userId: ownerBIdentity.tokenIdentifier,
              sourceIdentityId: fillerId,
              learningVoidId: voidB,
              blueprintRevisionId: bpRevB,
              revision: 1,
              recordRevision: 2,
              status: 'evaluated',
              effectiveStatus: 'evaluated',
              contentHash: h1,
              publicLocator: `https://${originHost}/`,
              privateLocator: fillerUrl,
              contentType: 'text/html',
              rightsStatus: 'permitted',
              rightsProvenance: 'html_license',
              rightsPolicyVersion: 'learn-v2.rights.v2',
              fetchPolicyVersion: 'learn-v2.fetch.v2',
              conflictStatus: 'clear',
              createdAt: now + 50 + i,
              updatedAt: now + 50 + i,
            })
          }
        }
      })

      // 2. Enable Phase G and complete pre-activation backfill so all pre-existing snapshots are keyed.
      phaseGFlags.enabled = true
      await t.mutation(internal.learnPhaseGSearch.backfillPhaseGSourceProvenance, {})
      await t.finishAllScheduledFunctions(vi.runAllTimers)

      // For corrections_only, establish canonical repr: authority matching h1 + license while enabled (so rollback observation is a REPEATED UNCHANGED observation!).
      if (observationKind === 'corrections_only') {
        for (const [idx, u] of [directUrl, encCanonicalUrl, redirCanonicalUrl].entries()) {
          await t.mutation(internal.learnPhaseGSearch.storeVerifiedSharedPublicSource, {
            canonicalUrl: u,
            publicLocator: u,
            title: `Canonical ${idx}`,
            attribution: `Publisher (${license})`,
            license,
            licenseUrl,
            rightsProvenance: 'html_license',
            rightsPolicyVersion: 'learn-v2.rights.v2',
            contentHash: h1,
            contentType: 'text/html',
            verifiedExcerpt: `Canonical excerpt ${idx}`,
            fetch: { observationVersion: idx, urls: [u] },
            nowMs: now + 500 + idx,
          })
        }
        await t.finishAllScheduledFunctions(vi.runAllTimers)
      }

      // 3. Owner B acquires a Phase G lease (or dispatched publisher_safe_fetch reservation) BEFORE rollback!
      const monthDate = new Date(now)
      const monthKey = `${monthDate.getUTCFullYear()}-${String(monthDate.getUTCMonth() + 1).padStart(2, '0')}`
      let ownerBLease: { leaseId: Id<'learnSourceFetchLeases'>, leaseToken: string } | undefined
      const ownerBReservations: Array<{ url: string, reservationId: Id<'phaseGSearchReservations'>, permitToken: string, revision: number, observationVersion: number }> = []

      if (observationKind === 'withdrawal') {
        const regB = await ownerB.mutation(api.learnV2Sources.registerCandidate, {
          learningVoidId: voidB,
          blueprintRevisionId: bpRevB,
          url: directUrl,
          expectedVoidRevision: 1,
          expectedBlueprintRecordRevision: 1,
          idempotencyKey: `item1-b-reg-${license}`,
        })
        const admB = await t.mutation(internal.learnV2Sources.replayOrAcquireFetch, {
          tokenIdentifier: ownerBIdentity.tokenIdentifier,
          sourceSnapshotId: regB.sourceSnapshotId,
          expectedRevision: 1,
          idempotencyKey: `item1-b-fetch-${license}`,
        })
        if (admB.kind !== 'acquired') throw new Error('Expected Owner B Phase G fetch lease')
        expect(typeof admB.observationVersion).toBe('number')
        ownerBLease = { leaseId: admB.leaseId, leaseToken: admB.leaseToken }
      }
      else {
        await t.mutation(internal.learnPhaseGSearch.upsertApprovedProviderProfile, {
          provider: 'publisher_safe_fetch',
          providerAccountKey: 'keyless-approved',
          profileVersion: `publisher_safe_fetch-${monthKey}-v1`,
          approvalStatus: 'approved',
          approvedBy: 'owner-operator',
          billingMode: 'free',
          windowKind: 'utc_month',
          windowStartsAt: Date.UTC(monthDate.getUTCFullYear(), monthDate.getUTCMonth(), 1, 0, 0, 0, 0),
          windowEndsAt: Date.UTC(monthDate.getUTCFullYear(), monthDate.getUTCMonth() + 1, 1, 0, 0, 0, 0),
          providerWindowKey: monthKey,
          maxRequestsPerWindow: 100_000,
          maxSpendMicroUsdPerWindow: 0,
          maxChargeMicroUsdPerRequest: 0,
          costHeadroomMicroUsd: 0,
          maxConcurrentDispatches: 4,
          rateLimitRequests: 60,
          rateLimitWindowMs: 60_000,
          requireDispatchLease: false,
          enabled: true,
          nowMs: now + 600,
        })
        for (const [idx, u] of [directUrl, encCanonicalUrl, redirCanonicalUrl].entries()) {
          const hex = Buffer.from(`item1res${license}${idx}`).toString('hex').padEnd(64, '0').slice(0, 64)
          const res = await t.mutation(internal.learnPhaseGSearch.reserveAndSealDispatchPermit, {
            tokenIdentifier: ownerBIdentity.tokenIdentifier,
            teachingScope: {
              kind: 'blueprint',
              learningVoidId: voidB,
              blueprintRevisionId: bpRevB,
              expectedVoidRevision: 1,
              expectedBlueprintRecordRevision: 1,
            },
            provider: 'publisher_safe_fetch',
            discoveryRunKey: `sha256:${hex}`,
            idempotencyKeyHash: `sha256:${hex}`,
            requestFingerprint: `sha256:${hex}`,
            queryFingerprint: `hmac-sha256:${hex}`,
            nowMs: now + 700 + idx * 10,
          }) as { kind: string, reservationId: Id<'phaseGSearchReservations'>, permitToken: string, revision: number }
          expect(res.kind).toBe('admitted')
          const disp = await t.mutation(internal.learnPhaseGSearch.markPermitDispatched, {
            tokenIdentifier: ownerBIdentity.tokenIdentifier,
            reservationId: res.reservationId,
            permitToken: res.permitToken,
            expectedRevision: res.revision,
            publisherUrl: u,
            nowMs: now + 705 + idx * 10,
          }) as { kind: string, observationVersion?: number, revision: number }
          expect(disp.kind).toBe('dispatched')
          ownerBReservations.push({ url: u, reservationId: res.reservationId, permitToken: res.permitToken, revision: disp.revision, observationVersion: disp.observationVersion ?? 0 })
        }
      }

      // 4. Phase G ROLLS BACK (`true -> false`)!
      phaseGFlags.enabled = false

      // 5. Owner A completes ordinary permitted fetches during the rollback window BEFORE Owner B's observation returns!
      const rollbackLicense = observationKind === 'corrections_only'
        ? (license === 'CC0-1.0' ? 'PDM-1.0' : 'CC0-1.0')
        : license
      const rollbackLicenseUrl = observationKind === 'corrections_only'
        ? (license === 'CC0-1.0'
            ? 'https://creativecommons.org/publicdomain/mark/1.0/'
            : 'https://creativecommons.org/publicdomain/zero/1.0/')
        : licenseUrl
      const createRollbackOrdinary = async (tag: string, submitted: string, fetched: string, secret: string) => {
        const reg = await register(setupResult, `item1-a-reg-${tag}`, submitted)
        const adm = await t.mutation(internal.learnV2Sources.replayOrAcquireFetch, {
          tokenIdentifier: identity.tokenIdentifier,
          sourceSnapshotId: reg.sourceSnapshotId,
          expectedRevision: 1,
          idempotencyKey: `item1-a-fetch-${tag}`,
        })
        if (adm.kind !== 'acquired') throw new Error(`Expected ordinary off-mode lease for ${tag}`)
        const committed = await t.mutation(internal.learnV2Sources.commitFetchResult, {
          tokenIdentifier: identity.tokenIdentifier,
          sourceSnapshotId: reg.sourceSnapshotId,
          expectedRevision: 1,
          idempotencyKey: `item1-a-fetch-${tag}`,
          leaseId: adm.leaseId,
          leaseToken: adm.leaseToken,
          requestFingerprint: adm.requestFingerprint,
          result: {
            kind: 'success',
            finalUrl: fetched,
            observedUrls: [submitted, fetched],
            publicLocator: fetched,
            license: rollbackLicense,
            licenseUrl: rollbackLicenseUrl,
            contentHash: h1,
            contentType: 'text/html',
            wireBytes: 256,
            decodedBytes: 256,
            excerpt: secret,
            trustClassification: 'untrusted_source_data',
            rightsStatus: 'permitted',
            rightsProvenance: 'html_license',
            rightsPolicyVersion: 'learn-v2.rights.v2',
            fetchPolicyVersion: 'learn-v2.fetch.v2',
          },
        })
        const evaluated = await owner.mutation(api.learnV2Sources.prepareFetchedSourceForReview, {
          sourceSnapshotId: reg.sourceSnapshotId,
          expectedRevision: committed.recordRevision,
          idempotencyKey: `item1-a-eval-${tag}`,
        })
        const row = await t.run(ctx => ctx.db.get(reg.sourceSnapshotId))
        // While Owner B's enabled Phase G fetch lease OR dispatched publisher_safe_fetch
        // permit is still active during rollback, rollback-transition stamping persists
        // normalized provenance directly on the row.
        expect(row?.publicAccess?.backfilled).toBe(true)
        expect(row?.publicRightsKey).toBeDefined()
        return { sourceSnapshotId: reg.sourceSnapshotId, evaluatedRevision: evaluated.recordRevision, secret }
      }

      const directSnap = await createRollbackOrdinary('direct', directUrl, directUrl, 'ITEM1_DIRECT_SECRET')
      const encSnap = await createRollbackOrdinary('enc', encSubmittedUrl, encSubmittedUrl, 'ITEM1_ENC_SECRET')
      const redirSnap = await createRollbackOrdinary('redir', redirEncodedSubmittedUrl, redirDestUrl, 'ITEM1_REDIR_SECRET')
      const ctrlSnap = await createRollbackOrdinary('ctrl', controlSameOriginUrl, controlSameOriginUrl, 'ITEM1_CONTROL_KEEP_SECRET')
      // Also create 9 more rollback-created matching snapshots on directUrl (total = 10 > batchSize 8!) to verify overflow #9 & #10 are also suppressed pre-drain!
      const overflowSnaps: Array<{ sourceSnapshotId: Id<'learnSourceSnapshots'>, evaluatedRevision: number, secret: string }> = []
      for (let i = 0; i < 9; i++) {
        if (i === 4) {
          vi.advanceTimersByTime(LEARN_V2_FETCH_ADMISSION_POLICY.rateWindowMs + 1_000)
          // Keep Owner B's pre-rollback fetch lease live across the rate-window advance!
          if (ownerBLease) {
            await t.run(ctx => ctx.db.patch(ownerBLease.leaseId, { expiresAt: Date.now() + 60_000 }))
          }
        }
        overflowSnaps.push(await createRollbackOrdinary(`overflow-${i}`, directUrl, directUrl, `ITEM1_OVERFLOW_SECRET_${i}`))
      }

      // 6. Owner B's pre-rollback observation returns (definitive withdrawal OR repeated unchanged corrections_only)!
      if (observationKind === 'withdrawal') {
        const wRes = await t.mutation(internal.learnPhaseGSearch.invalidateSharedPublicSourceRights, {
          urls: [directUrl, encCanonicalUrl, redirCanonicalUrl],
          tokenIdentifier: ownerBIdentity.tokenIdentifier,
          fetchLeaseId: ownerBLease!.leaseId,
          fetchLeaseToken: ownerBLease!.leaseToken,
          reason: 'robots_denied',
          nowMs: now + 1_200,
        })
        expect(wRes.kind).toBe('invalidated')
      }
      else {
        for (const [idx, res] of ownerBReservations.entries()) {
          await t.mutation(internal.learnPhaseGSearch.storeVerifiedSharedPublicSource, {
            canonicalUrl: res.url,
            publicLocator: res.url,
            title: `Rollback Unchanged ${idx}`,
            attribution: `Publisher (${license})`,
            license,
            licenseUrl,
            rightsProvenance: 'html_license',
            rightsPolicyVersion: 'learn-v2.rights.v2',
            contentHash: h1,
            contentType: 'text/html',
            verifiedExcerpt: `Rollback unchanged excerpt ${idx}`,
            publisherReservationId: res.reservationId,
            tokenIdentifier: ownerBIdentity.tokenIdentifier,
            fetch: { observationVersion: res.observationVersion, urls: [res.url] },
            nowMs: now + 1_200 + idx * 10,
          })
        }
      }

      // 7. IMMEDIATELY PRE-DRAIN (BEFORE background scheduled continuations run!):
      //    ALL rollback-created matching targets (direct behind 9 matches, /%6Danual behind 9 unrelated rows,
      //    redirected encoded URL, AND overflow #9 & #10) MUST be suppressed across ALL 5 surfaces!
      const assertAll5Suppressed = async (
        target: { sourceSnapshotId: Id<'learnSourceSnapshots'>, evaluatedRevision: number, secret: string },
        label: string,
      ) => {
        const got = await owner.query(api.learnV2Sources.getSource, { sourceSnapshotId: target.sourceSnapshotId })
        expect(got?.contentHash, `${label} getSource hash`).toBeUndefined()
        expect(got?.publicLocator, `${label} getSource locator`).toBeUndefined()

        const listed = await owner.query(api.learnV2Sources.listSources, {
          learningVoidId,
          paginationOpts: { cursor: null, numItems: 32 },
        })
        const listedRow = listed.page.find(r => r._id === target.sourceSnapshotId)
        expect(listedRow?.contentHash, `${label} listSources hash`).toBeUndefined()
        expect(listedRow?.publicLocator, `${label} listSources locator`).toBeUndefined()

        const review = await owner.query(api.learnV2Sources.listSourceReview, {
          blueprintRevisionId,
          paginationOpts: { cursor: null, numItems: 32 },
        })
        const reviewRow = review.page.find(r => r._id === target.sourceSnapshotId)
        expect(reviewRow?.contentHash, `${label} listSourceReview hash`).toBeUndefined()
        expect(reviewRow?.excerpt, `${label} listSourceReview excerpt`).toBeNull()
        expect(reviewRow?.rights.access, `${label} listSourceReview access`).toBe('evidence_unavailable')

        await expect(owner.mutation(api.learnV2Sources.acceptSource, {
          sourceSnapshotId: target.sourceSnapshotId,
          expectedRevision: target.evaluatedRevision,
          idempotencyKey: `item1-accept-${label}`,
        })).rejects.toThrow(/cannot be accepted|revision conflict/iu)

        let auth = await owner.mutation(api.dataExport.authorizePersonalExport, {})
        while (!auth.done) {
          auth = await owner.mutation(api.dataExport.authorizePersonalExport, {
            authorizationId: auth.authorizationId, cursor: auth.cursor ?? undefined,
          })
        }
        let foundSnap: Record<string, unknown> | undefined
        let snapCursor: string | null = null
        while (!foundSnap) {
          const page: { page: Array<Record<string, unknown>>, isDone: boolean, continueCursor: string } = await owner.query(api.dataExport.getUserDataPage, {
            collection: 'learnSourceSnapshots',
            paginationOpts: { cursor: snapCursor, numItems: 8 },
            authorizationId: auth.authorizationId,
          })
          foundSnap = page.page.find(r => r._id === target.sourceSnapshotId)
          if (page.isDone || !page.continueCursor) break
          snapCursor = page.continueCursor
        }
        expect(foundSnap, `${label} export snapshot`).toMatchObject({ rightsStatus: 'prohibited', effectiveStatus: 'unavailable' })

        const excerptPages: unknown[] = []
        let exCursor: string | null = null
        for (;;) {
          const page: { page: unknown[], isDone: boolean, continueCursor: string } = await owner.query(api.dataExport.getUserDataPage, {
            collection: 'learnSourceExcerpts',
            paginationOpts: { cursor: exCursor, numItems: 8 },
            authorizationId: auth.authorizationId,
          })
          excerptPages.push(...page.page)
          if (page.isDone || !page.continueCursor) break
          exCursor = page.continueCursor
        }
        expect(JSON.stringify(excerptPages), `${label} export excerpt`).not.toContain(target.secret)
      }

      const targets = [
        ['direct', directSnap],
        ['encoded', encSnap],
        ['redirected-encoded', redirSnap],
        ['overflow-last', overflowSnaps[overflowSnaps.length - 1]!],
      ] as const
      for (const [tag, target] of targets) {
        await assertAll5Suppressed(target, `predrain-${tag}`)
      }

      // Unrelated same-origin ordinary snapshot MUST remain 100% permitted!
      const ctrlBeforeDrain = await t.run(ctx => ctx.db.get(ctrlSnap.sourceSnapshotId))
      expect(ctrlBeforeDrain?.rightsStatus).toBe('permitted')
      expect(ctrlBeforeDrain?.publicAccess?.backfilled).toBe(true)
      // Release Owner B's active Phase G lease OR settle dispatched publisher permits -> steady-state off-mode resumes with exact +0 cost!
      if (observationKind === 'withdrawal') {
        await t.mutation(internal.learnV2Sources.releaseFetchLease, {
          tokenIdentifier: ownerBIdentity.tokenIdentifier,
          leaseId: ownerBLease!.leaseId,
          leaseToken: ownerBLease!.leaseToken,
        })
      }
      else {
        for (const [idx, res] of ownerBReservations.entries()) {
          await t.mutation(internal.learnPhaseGSearch.settleReservation, {
            tokenIdentifier: ownerBIdentity.tokenIdentifier,
            reservationId: res.reservationId,
            permitToken: res.permitToken,
            settlementIdempotencyKey: `item1-settle-${license}-${idx}`,
            outcome: 'charged',
            actualChargeMicroUsd: 0,
            resultCount: 1,
            nowMs: now + 1_300 + idx * 10,
          })
        }
      }
      const steadyReg = await register(setupResult, `item1-steady-off-${license}`, `https://item1-enc-${observationKind}-${license.toLowerCase()}.example.org/steady-off-keep`)
      const steadyAdm = await t.mutation(internal.learnV2Sources.replayOrAcquireFetch, {
        tokenIdentifier: identity.tokenIdentifier,
        sourceSnapshotId: steadyReg.sourceSnapshotId,
        expectedRevision: 1,
        idempotencyKey: `item1-steady-off-fetch-${license}`,
      })
      if (steadyAdm.kind !== 'acquired') throw new Error('Expected steady off-mode lease')
      await t.mutation(internal.learnV2Sources.commitFetchResult, {
        tokenIdentifier: identity.tokenIdentifier,
        sourceSnapshotId: steadyReg.sourceSnapshotId,
        expectedRevision: 1,
        idempotencyKey: `item1-steady-off-fetch-${license}`,
        leaseId: steadyAdm.leaseId,
        leaseToken: steadyAdm.leaseToken,
        requestFingerprint: steadyAdm.requestFingerprint,
        result: {
          kind: 'success',
          finalUrl: `https://item1-enc-${observationKind}-${license.toLowerCase()}.example.org/steady-off-keep`,
          observedUrls: [`https://item1-enc-${observationKind}-${license.toLowerCase()}.example.org/steady-off-keep`],
          publicLocator: `https://item1-enc-${observationKind}-${license.toLowerCase()}.example.org/steady-off-keep`,
          license,
          licenseUrl,
          contentHash: h1,
          contentType: 'text/html',
          wireBytes: 256,
          decodedBytes: 256,
          excerpt: 'Steady post-lease off-mode control.',
          trustClassification: 'untrusted_source_data',
          rightsStatus: 'permitted',
          rightsProvenance: 'html_license',
          rightsPolicyVersion: 'learn-v2.rights.v2',
          fetchPolicyVersion: 'learn-v2.fetch.v2',
        },
      })
      const steadyRow = await t.run(ctx => ctx.db.get(steadyReg.sourceSnapshotId))
      expect(steadyRow?.publicRightsKey).toBeUndefined()
      expect(steadyRow?.publicAccess).toBeUndefined()
      const steadyGetMetrics = await owner.query(async (ctx) => {
        const res = await ctx.runQuery(api.learnV2Sources.getSource, { sourceSnapshotId: steadyReg.sourceSnapshotId })
        const m = await ctx.meta.getTransactionMetrics()
        return { contentHash: res?.contentHash, queries: m.databaseQueries.used }
      })
      expect(steadyGetMetrics).toEqual({ contentHash: h1, queries: 9 })

      // 8. Drain all scheduled background continuations -> every target MUST be permanently prohibited & purged,
      //    while unrelated same-origin control remains permitted and acceptable!
      await t.finishAllScheduledFunctions(vi.runAllTimers)
      for (const [tag, target] of targets) {
        expect(await t.run(ctx => ctx.db.get(target.sourceSnapshotId)), `postdrain-${tag} row`).toMatchObject({
          rightsStatus: 'prohibited',
          effectiveStatus: 'unavailable',
        })
        await assertAll5Suppressed(target, `postdrain-${tag}`)
      }
      const ctrlAccepted = await owner.mutation(api.learnV2Sources.acceptSource, {
        sourceSnapshotId: ctrlSnap.sourceSnapshotId,
        expectedRevision: ctrlSnap.evaluatedRevision,
        idempotencyKey: `item1-ctrl-accept-${observationKind}-${license}`,
      })
      expect(ctrlAccepted.status).toBe('user_accepted')
    },
  )

  test('#866 Item 2: carried discovery permits and off-mode fetch leases enforce migration readiness after re-enablement (17 unkeyed fail closed; 1..16 inline-backfill) while always preserving definitive publisher withdrawals', async () => {
    vi.useFakeTimers()
    vi.stubEnv('LEARN_V2_ENABLED', 'true')
    vi.stubEnv('NUXT_BETTER_AUTH_SECRET', 'issue-866-item2-secret-123456')
    phaseGFlags.enabled = true
    const setupResult = await setup()
    const { t, owner, learningVoidId, blueprintRevisionId } = setupResult
    const now = Date.now()
    const monthDate = new Date(now)
    const monthKey = `${monthDate.getUTCFullYear()}-${String(monthDate.getUTCMonth() + 1).padStart(2, '0')}`
    const h1 = '6'.repeat(64)

    // Seed approved profile for $0 publisher_safe_fetch while enabled.
    await t.mutation(internal.learnPhaseGSearch.upsertApprovedProviderProfile, {
      provider: 'publisher_safe_fetch',
      providerAccountKey: 'keyless-approved',
      profileVersion: `publisher_safe_fetch-${monthKey}-v1`,
      approvalStatus: 'approved',
      approvedBy: 'owner-operator',
      billingMode: 'free',
      windowKind: 'utc_month',
      windowStartsAt: Date.UTC(monthDate.getUTCFullYear(), monthDate.getUTCMonth(), 1, 0, 0, 0, 0),
      windowEndsAt: Date.UTC(monthDate.getUTCFullYear(), monthDate.getUTCMonth() + 1, 1, 0, 0, 0, 0),
      providerWindowKey: monthKey,
      maxRequestsPerWindow: 100_000,
      maxSpendMicroUsdPerWindow: 0,
      maxChargeMicroUsdPerRequest: 0,
      costHeadroomMicroUsd: 0,
      maxConcurrentDispatches: 3,
      rateLimitRequests: 60,
      rateLimitWindowMs: 60_000,
      requireDispatchLease: false,
      enabled: true,
      nowMs: now,
    })

    // --- Part 2(a): Seal TWO discovery permits before rollback ---
    const sealPermit = async (tag: string) => {
      const hex = Buffer.from(tag).toString('hex').padEnd(64, '0').slice(0, 64)
      const res = await t.mutation(internal.learnPhaseGSearch.reserveAndSealDispatchPermit, {
        tokenIdentifier: identity.tokenIdentifier,
        teachingScope: {
          kind: 'blueprint',
          learningVoidId,
          blueprintRevisionId,
          expectedVoidRevision: 1,
          expectedBlueprintRecordRevision: 1,
        },
        provider: 'publisher_safe_fetch',
        discoveryRunKey: `sha256:${hex}`,
        idempotencyKeyHash: `sha256:${hex}`,
        requestFingerprint: `sha256:${hex}`,
        queryFingerprint: `hmac-sha256:${hex}`,
        nowMs: now + 10,
      }) as { kind: string, reservationId: Id<'phaseGSearchReservations'>, permitToken: string, revision: number }
      expect(res.kind).toBe('admitted')
      return res
    }
    const carriedBlockedPermit = await sealPermit('item2-carried-blocked')
    const carriedPubPermit = await sealPermit('item2-carried-pub')

    // Roll back Phase G -> create 17 new unkeyed ordinary permitted web snapshots + acquire off-mode fetch leases!
    phaseGFlags.enabled = false
    const unkeyedIds = await t.run(async (ctx) => {
      const ids: Id<'learnSourceSnapshots'>[] = []
      for (let i = 0; i < 17; i++) {
        const u = `https://item2-unkeyed.example.org/doc-${i}`
        const idRow = await ctx.db.insert('learnSourceIdentities', {
          userId: identity.tokenIdentifier,
          learningVoidId,
          origin: 'user_url',
          externalKey: `item2-unkeyed-${i}`,
          canonicalUrl: u,
          publicLocator: 'https://item2-unkeyed.example.org/',
          privateLocator: u,
        })
        const snapId = await ctx.db.insert('learnSourceSnapshots', {
          userId: identity.tokenIdentifier,
          sourceIdentityId: idRow,
          learningVoidId,
          blueprintRevisionId,
          revision: 1,
          recordRevision: 2,
          status: 'evaluated',
          effectiveStatus: 'evaluated',
          contentHash: h1,
          publicLocator: 'https://item2-unkeyed.example.org/',
          privateLocator: u,
          contentType: 'text/html',
          rightsStatus: 'permitted',
          rightsProvenance: 'html_license',
          rightsPolicyVersion: 'learn-v2.rights.v2',
          fetchPolicyVersion: 'learn-v2.fetch.v2',
          conflictStatus: 'clear',
          createdAt: now + 100 + i,
          updatedAt: now + 100 + i,
        })
        ids.push(snapId)
      }
      return ids
    })

    // Acquire 2 off-mode fetch leases while Phase G is OFF (within ownerConcurrencyLimit = 2; observationVersion === undefined!).
    const acquireOffLease = async (tag: string, url: string) => {
      const reg = await register(setupResult, `item2-reg-${tag}`, url)
      const adm = await t.mutation(internal.learnV2Sources.replayOrAcquireFetch, {
        tokenIdentifier: identity.tokenIdentifier,
        sourceSnapshotId: reg.sourceSnapshotId,
        expectedRevision: 1,
        idempotencyKey: `item2-fetch-${tag}`,
      })
      if (adm.kind !== 'acquired') throw new Error(`Expected off-mode lease for ${tag}`)
      expect('observationVersion' in adm).toBe(false)
      return { sourceSnapshotId: reg.sourceSnapshotId, ...adm }
    }
    const offLeaseCommitBlocked = await acquireOffLease('commit-blocked', 'https://item2-offlease.example.org/commit-blocked')
    const offLeaseWithdrawProhibited = await acquireOffLease('withdraw-prohibited', 'https://item2-unkeyed.example.org/doc-0')

    // Re-enable Phase G while 17 (>16) unkeyed snapshots exist!
    phaseGFlags.enabled = true

    // 2(a)-i: Carried permit MUST fail closed with provenance_backfill_required and release its hold!
    const carriedDenied = await t.mutation(internal.learnPhaseGSearch.markPermitDispatched, {
      tokenIdentifier: identity.tokenIdentifier,
      reservationId: carriedBlockedPermit.reservationId,
      permitToken: carriedBlockedPermit.permitToken,
      expectedRevision: carriedBlockedPermit.revision,
      publisherUrl: 'https://item2-pub.example.org/blocked',
      nowMs: now + 500,
    })
    expect(carriedDenied).toMatchObject({
      kind: 'denied',
      reason: 'provenance_backfill_required',
      allowLabelledT2Teaching: false,
    })
    const blockedResAfter = await t.run(ctx => ctx.db.get(carriedBlockedPermit.reservationId))
    expect(blockedResAfter).toMatchObject({ status: 'released_undispatched', heldMicroUsd: 0, outcomeCode: 'provenance_backfill_required' })
    const windowsAfter = await t.run(ctx => ctx.db.query('phaseGSearchProviderWindows').collect())
    expect(windowsAfter.every(w => w.reservedRequests === 1)).toBe(true) // only carriedPubPermit remains reserved!
    expect(await t.run(ctx => ctx.db.query('phaseGProviderDispatchLeases').collect())).toHaveLength(0)

    // 2(b)-i: Off-mode fetch lease entering commitFetchResult (permitted) with 17 unkeyed rows MUST fail closed!
    await expect(t.mutation(internal.learnV2Sources.commitFetchResult, {
      tokenIdentifier: identity.tokenIdentifier,
      sourceSnapshotId: offLeaseCommitBlocked.sourceSnapshotId,
      expectedRevision: 1,
      idempotencyKey: 'item2-fetch-commit-blocked',
      leaseId: offLeaseCommitBlocked.leaseId,
      leaseToken: offLeaseCommitBlocked.leaseToken,
      requestFingerprint: offLeaseCommitBlocked.requestFingerprint,
      result: {
        kind: 'success',
        finalUrl: offLeaseCommitBlocked.url,
        observedUrls: [offLeaseCommitBlocked.url],
        publicLocator: offLeaseCommitBlocked.url,
        license: 'CC0-1.0',
        licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
        contentHash: h1,
        contentType: 'text/html',
        wireBytes: 256,
        decodedBytes: 256,
        excerpt: 'Should be blocked until backfill runs.',
        trustClassification: 'untrusted_source_data',
        rightsStatus: 'permitted',
        rightsProvenance: 'html_license',
        rightsPolicyVersion: 'learn-v2.rights.v2',
        fetchPolicyVersion: 'learn-v2.fetch.v2',
      },
    })).rejects.toThrow(/provenance backfill required/iu)
    expect((await t.run(ctx => ctx.db.get(offLeaseCommitBlocked.sourceSnapshotId)))?.status).toBe('candidate')

    // 2(b)-ii: Off-mode fetch lease reaching storeVerifiedSharedPublicSource with 17 unkeyed rows MUST ALSO fail closed!
    const storeLeaseBlocked = await t.mutation(internal.learnPhaseGSearch.storeVerifiedSharedPublicSource, {
      canonicalUrl: offLeaseCommitBlocked.url,
      submittedUrl: offLeaseCommitBlocked.url,
      publicLocator: offLeaseCommitBlocked.url,
      title: '',
      attribution: '',
      license: 'CC0-1.0',
      licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
      rightsProvenance: 'html_license',
      rightsPolicyVersion: 'learn-v2.rights.v2',
      contentHash: h1,
      contentType: 'text/html',
      verifiedExcerpt: '',
      tokenIdentifier: identity.tokenIdentifier,
      fetchLeaseId: offLeaseCommitBlocked.leaseId,
      fetchLeaseToken: offLeaseCommitBlocked.leaseToken,
      fetch: { observationVersion: 0, urls: [offLeaseCommitBlocked.url] },
      nowMs: now + 510,
    })
    expect(storeLeaseBlocked).toEqual({ kind: 'rejected', reason: 'provenance_backfill_required' })
    expect(await t.run(ctx => ctx.db.query('phaseGSharedPublicSources').collect())).toHaveLength(0)

    // 2(b)-iii: Definitive publisher withdrawals on an off-mode fetch lease MUST STILL SUCCEED even with 17 unkeyed rows!
    const commitProhibited = await t.mutation(internal.learnV2Sources.commitFetchResult, {
      tokenIdentifier: identity.tokenIdentifier,
      sourceSnapshotId: offLeaseWithdrawProhibited.sourceSnapshotId,
      expectedRevision: 1,
      idempotencyKey: 'item2-fetch-withdraw-prohibited',
      leaseId: offLeaseWithdrawProhibited.leaseId,
      leaseToken: offLeaseWithdrawProhibited.leaseToken,
      requestFingerprint: offLeaseWithdrawProhibited.requestFingerprint,
      result: {
        kind: 'success',
        finalUrl: offLeaseWithdrawProhibited.url,
        observedUrls: [offLeaseWithdrawProhibited.url],
        publicLocator: offLeaseWithdrawProhibited.url,
        contentHash: h1,
        contentType: 'text/html',
        wireBytes: 128,
        decodedBytes: 128,
        trustClassification: 'untrusted_source_data',
        rightsStatus: 'prohibited',
        rightsProvenance: 'noarchive',
        rightsPolicyVersion: 'learn-v2.rights.v2',
        fetchPolicyVersion: 'learn-v2.fetch.v2',
      },
    })
    expect(commitProhibited.status).toBe('fetched')
    expect(await t.run(ctx => ctx.db.get(unkeyedIds[0]!))).toMatchObject({ rightsStatus: 'prohibited', effectiveStatus: 'unavailable' })

    // Acquire a second off-mode lease while OFF (now that slot 1 freed), flip ON, and verify failure withdrawal (410 Gone) STILL succeeds!
    phaseGFlags.enabled = false
    const offLeaseWithdrawGone = await acquireOffLease('withdraw-gone', 'https://item2-unkeyed.example.org/doc-1')
    phaseGFlags.enabled = true
    const commitGone = await t.mutation(internal.learnV2Sources.commitFetchResult, {
      tokenIdentifier: identity.tokenIdentifier,
      sourceSnapshotId: offLeaseWithdrawGone.sourceSnapshotId,
      expectedRevision: 1,
      idempotencyKey: 'item2-fetch-withdraw-gone',
      leaseId: offLeaseWithdrawGone.leaseId,
      leaseToken: offLeaseWithdrawGone.leaseToken,
      requestFingerprint: offLeaseWithdrawGone.requestFingerprint,
      result: {
        kind: 'failure',
        reason: 'resource_gone',
        observedUrls: [offLeaseWithdrawGone.url],
        fetchPolicyVersion: 'learn-v2.fetch.v2',
      },
    })
    expect(commitGone.status).toBe('unavailable')
    expect(await t.run(ctx => ctx.db.get(unkeyedIds[1]!))).toMatchObject({ rightsStatus: 'prohibited', effectiveStatus: 'unavailable' })
    await t.finishAllScheduledFunctions(vi.runAllTimers)

    // Now 15 unkeyed rows remain (doc-2..doc-16 <= 16!):
    // 2(a)-ii: Carried publisher_safe_fetch permit MUST inline-backfill all 15 rows and dispatch cleanly!
    const carriedPubOk = await t.mutation(internal.learnPhaseGSearch.markPermitDispatched, {
      tokenIdentifier: identity.tokenIdentifier,
      reservationId: carriedPubPermit.reservationId,
      permitToken: carriedPubPermit.permitToken,
      expectedRevision: carriedPubPermit.revision,
      publisherUrl: 'https://item2-pub.example.org/guide',
      nowMs: now + 600,
    })
    expect(carriedPubOk).toMatchObject({ kind: 'dispatched' })
    for (const snapId of unkeyedIds.slice(2)) {
      const row = await t.run(ctx => ctx.db.get(snapId))
      expect(row?.publicAccess?.backfilled).toBe(true)
      expect(row?.publicRightsKey).toMatch(/^repr:/u)
    }

    // 2(b)-iv: Seed 3 new unkeyed rows (1..16) + acquire off-mode lease while OFF -> flip ON -> commitFetchResult MUST inline-backfill them and commit!
    phaseGFlags.enabled = false
    const offLeaseInlineBackfill = await acquireOffLease('inline-backfill', 'https://item2-offlease.example.org/inline-ok')
    const extra3Ids = await t.run(async (ctx) => {
      const ids: Id<'learnSourceSnapshots'>[] = []
      for (let i = 0; i < 3; i++) {
        const u = `https://item2-extra3.example.org/doc-${i}`
        const idRow = await ctx.db.insert('learnSourceIdentities', {
          userId: identity.tokenIdentifier,
          learningVoidId,
          origin: 'user_url',
          externalKey: `item2-extra3-${i}`,
          canonicalUrl: u,
          publicLocator: 'https://item2-extra3.example.org/',
          privateLocator: u,
        })
        ids.push(await ctx.db.insert('learnSourceSnapshots', {
          userId: identity.tokenIdentifier,
          sourceIdentityId: idRow,
          learningVoidId,
          blueprintRevisionId,
          revision: 1,
          recordRevision: 2,
          status: 'evaluated',
          effectiveStatus: 'evaluated',
          contentHash: h1,
          publicLocator: 'https://item2-extra3.example.org/',
          privateLocator: u,
          contentType: 'text/html',
          rightsStatus: 'permitted',
          rightsProvenance: 'html_license',
          rightsPolicyVersion: 'learn-v2.rights.v2',
          fetchPolicyVersion: 'learn-v2.fetch.v2',
          conflictStatus: 'clear',
          createdAt: now + 700 + i,
          updatedAt: now + 700 + i,
        }))
      }
      return ids
    })
    phaseGFlags.enabled = true
    const commitInlineOk = await t.mutation(internal.learnV2Sources.commitFetchResult, {
      tokenIdentifier: identity.tokenIdentifier,
      sourceSnapshotId: offLeaseInlineBackfill.sourceSnapshotId,
      expectedRevision: 1,
      idempotencyKey: 'item2-fetch-inline-backfill',
      leaseId: offLeaseInlineBackfill.leaseId,
      leaseToken: offLeaseInlineBackfill.leaseToken,
      requestFingerprint: offLeaseInlineBackfill.requestFingerprint,
      result: {
        kind: 'success',
        finalUrl: offLeaseInlineBackfill.url,
        observedUrls: [offLeaseInlineBackfill.url],
        publicLocator: offLeaseInlineBackfill.url,
        license: 'CC0-1.0',
        licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
        contentHash: h1,
        contentType: 'text/html',
        wireBytes: 256,
        decodedBytes: 256,
        excerpt: 'Committed after inline backfill.',
        trustClassification: 'untrusted_source_data',
        rightsStatus: 'permitted',
        rightsProvenance: 'html_license',
        rightsPolicyVersion: 'learn-v2.rights.v2',
        fetchPolicyVersion: 'learn-v2.fetch.v2',
      },
    })
    expect(commitInlineOk.status).toBe('fetched')
    expect((await t.run(ctx => ctx.db.get(offLeaseInlineBackfill.sourceSnapshotId)))?.publicAccess?.rightsMetadataHash).toBeDefined()
    for (const snapId of extra3Ids) {
      expect((await t.run(ctx => ctx.db.get(snapId)))?.publicAccess?.backfilled).toBe(true)
    }

    // 2(b)-v: Seed 2 more unkeyed rows -> off-mode fetch lease reaching storeVerifiedSharedPublicSource MUST inline-backfill them!
    const extra2Ids = await t.run(async (ctx) => {
      const ids: Id<'learnSourceSnapshots'>[] = []
      for (let i = 0; i < 2; i++) {
        const u = `https://item2-extra2.example.org/doc-${i}`
        const idRow = await ctx.db.insert('learnSourceIdentities', {
          userId: identity.tokenIdentifier,
          learningVoidId,
          origin: 'user_url',
          externalKey: `item2-extra2-${i}`,
          canonicalUrl: u,
          publicLocator: 'https://item2-extra2.example.org/',
          privateLocator: u,
        })
        ids.push(await ctx.db.insert('learnSourceSnapshots', {
          userId: identity.tokenIdentifier,
          sourceIdentityId: idRow,
          learningVoidId,
          blueprintRevisionId,
          revision: 1,
          recordRevision: 2,
          status: 'evaluated',
          effectiveStatus: 'evaluated',
          contentHash: h1,
          publicLocator: 'https://item2-extra2.example.org/',
          privateLocator: u,
          contentType: 'text/html',
          rightsStatus: 'permitted',
          rightsProvenance: 'html_license',
          rightsPolicyVersion: 'learn-v2.rights.v2',
          fetchPolicyVersion: 'learn-v2.fetch.v2',
          conflictStatus: 'clear',
          createdAt: now + 800 + i,
          updatedAt: now + 800 + i,
        }))
      }
      return ids
    })
    const storeInlineOk = await t.mutation(internal.learnPhaseGSearch.storeVerifiedSharedPublicSource, {
      canonicalUrl: offLeaseCommitBlocked.url,
      submittedUrl: offLeaseCommitBlocked.url,
      publicLocator: offLeaseCommitBlocked.url,
      title: '',
      attribution: '',
      license: 'CC0-1.0',
      licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
      rightsProvenance: 'html_license',
      rightsPolicyVersion: 'learn-v2.rights.v2',
      contentHash: h1,
      contentType: 'text/html',
      verifiedExcerpt: '',
      tokenIdentifier: identity.tokenIdentifier,
      fetchLeaseId: offLeaseCommitBlocked.leaseId,
      fetchLeaseToken: offLeaseCommitBlocked.leaseToken,
      fetch: { observationVersion: 0, urls: [offLeaseCommitBlocked.url] },
      nowMs: now + 850,
    })
    expect(storeInlineOk).toEqual({ kind: 'observed' })
    for (const snapId of extra2Ids) {
      expect((await t.run(ctx => ctx.db.get(snapId)))?.publicAccess?.backfilled).toBe(true)
    }
    void owner
  })

  test('#866 Item 3: 84 fully admitted license-pinned snapshots across 7 owners on one origin schedule EXACTLY 0 cleanup jobs across 3 unrelated same-origin observations while matching, percent-encoded manual, unkeyed, and redirected targets still trigger cleanup', async () => {
    vi.useFakeTimers()
    vi.stubEnv('LEARN_V2_ENABLED', 'true')
    phaseGFlags.enabled = true
    const setupResult = await setup()
    const { t, learningVoidId, blueprintRevisionId } = setupResult
    const now = Date.now()
    const origin = 'https://same-origin-866.example.org/'
    const h1 = '3'.repeat(64)
    const cc0Url = 'https://creativecommons.org/publicdomain/zero/1.0/'
    const cc0MetaHash = await sourceRightsMetadataKey({
      rightsProvenance: 'html_license',
      license: 'CC0-1.0',
      licenseUrl: cc0Url,
      rightsPolicyVersion: 'learn-v2.rights.v2',
    })

    // 1. Seed 84 fully admitted, license-pinned snapshots across 7 owners (12 paths x 7 owners = 84) + 12 canonical shared cache rows!
    await t.run(async (ctx) => {
      for (let pathIdx = 0; pathIdx < 12; pathIdx++) {
        const docUrl = `${origin}doc-${String(pathIdx).padStart(2, '0')}`
        const pathKey = (await sourceRightsKey(docUrl))!
        const reprKey = (await sourceRepresentationRightsKey(docUrl))!
        const contentKey = await sourceContentKey(h1)
        const grants = [
          { key: pathKey, revision: 0, pathOnly: true as const },
          { key: reprKey, revision: 0 },
        ]
        await ctx.db.insert('phaseGSharedPublicSources', {
          storageVersion: 'learn-v2.phase-g-storage.v1',
          canonicalUrl: pathKey,
          normalizedPathKey: 'authority',
          publicLocator: '',
          title: '',
          attribution: '',
          rightsStatus: 'permitted',
          rightsProvenance: 'html_license',
          rightsRevision: 0,
          observationVersion: 1,
          contentHash: '',
          contentType: 'text/html',
          verifiedExcerpt: '',
          topicTokens: [],
          searchText: '',
          verifiedAt: now,
          expiresAt: Number.MAX_SAFE_INTEGER,
        })
        await ctx.db.insert('phaseGSharedPublicSources', {
          storageVersion: 'learn-v2.phase-g-storage.v1',
          canonicalUrl: reprKey,
          normalizedPathKey: 'authority',
          authorityPathKey: pathKey,
          publicLocator: '',
          title: '',
          attribution: '',
          rightsStatus: 'permitted',
          rightsProvenance: 'html_license',
          rightsRevision: 0,
          observationVersion: 1,
          rightsMetadataHash: cc0MetaHash,
          contentHash: contentKey,
          contentType: 'text/html',
          verifiedExcerpt: '',
          topicTokens: [],
          searchText: '',
          verifiedAt: now,
          expiresAt: Number.MAX_SAFE_INTEGER,
        })
        await ctx.db.insert('phaseGSharedPublicSources', {
          storageVersion: 'learn-v2.phase-g-storage.v1',
          canonicalUrl: docUrl,
          normalizedPathKey: pathKey,
          publicLocator: docUrl,
          title: `Admitted Doc ${pathIdx}`,
          attribution: 'Publisher (CC0-1.0)',
          license: 'CC0-1.0',
          licenseUrl: cc0Url,
          rightsStatus: 'permitted',
          rightsProvenance: 'html_license',
          rightsRevision: 0,
          rightsMetadataHash: cc0MetaHash,
          rightsGrants: grants,
          hasRedirectHops: true,
          contentHash: h1,
          contentType: 'text/html',
          verifiedExcerpt: `Admitted excerpt ${pathIdx}`,
          topicTokens: ['admitted', 'doc'],
          searchText: `Admitted Doc ${pathIdx}`,
          verifiedAt: now,
          expiresAt: now + 86_400_000,
        })
        for (let ownerIdx = 0; ownerIdx < 7; ownerIdx++) {
          const ownerId = `https://auth.example.com|item3-owner-${ownerIdx}`
          const idRow = await ctx.db.insert('learnSourceIdentities', {
            userId: ownerId,
            learningVoidId,
            origin: 'user_url',
            externalKey: `item3-ext-${pathIdx}-${ownerIdx}`,
            canonicalUrl: docUrl,
            publicLocator: origin,
            privateLocator: docUrl,
          })
          await ctx.db.insert('learnSourceSnapshots', {
            userId: ownerId,
            sourceIdentityId: idRow,
            learningVoidId,
            blueprintRevisionId,
            revision: 1,
            recordRevision: 2,
            status: 'evaluated',
            effectiveStatus: 'evaluated',
            contentHash: h1,
            publicLocator: origin,
            privateLocator: docUrl,
            contentType: 'text/html',
            rightsStatus: 'permitted',
            rightsProvenance: 'html_license',
            rightsPolicyVersion: 'learn-v2.rights.v2',
            fetchPolicyVersion: 'learn-v2.fetch.v2',
            conflictStatus: 'clear',
            publicAccess: {
              submitted: { key: pathKey, revision: 0, pathOnly: true },
              fetched: { key: pathKey, revision: 0, pathOnly: true },
              hops: grants,
              rightsMetadataHash: cc0MetaHash,
            },
            publicRightsKey: reprKey,
            publicRightsRevision: 0,
            hasRedirectHops: true,
            rightsKeysIndexed: true,
            createdAt: now + pathIdx * 10 + ownerIdx,
            updatedAt: now + pathIdx * 10 + ownerIdx,
          })
        }
      }
    })

    const countInvalidationJobs = async () =>
      (await t.run(ctx => ctx.db.system.query('_scheduled_functions').collect()))
        .filter(j => j.name === 'learnPhaseGSearch:invalidateSharedPublicSourceRights').length

    expect(await countInvalidationJobs()).toBe(0)

    const latestObs = async () =>
      (await t.run(ctx => ctx.db.query('phaseGSharedPublicSources').withIndex('by_observationVersion').order('desc').first()))?.observationVersion ?? 0

    // 2. Observe an UNRELATED path on the exact same origin 3 times -> MUST schedule 0, 0, 0 jobs!
    const unrelatedUrl = `${origin}unrelated-guide`
    for (let attempt = 0; attempt < 3; attempt++) {
      const obs = await latestObs()
      const stored = await t.mutation(internal.learnPhaseGSearch.storeVerifiedSharedPublicSource, {
        canonicalUrl: unrelatedUrl,
        publicLocator: unrelatedUrl,
        title: `Unrelated Guide ${attempt}`,
        attribution: 'Publisher (CC0-1.0)',
        license: 'CC0-1.0',
        licenseUrl: cc0Url,
        rightsProvenance: 'html_license',
        rightsPolicyVersion: 'learn-v2.rights.v2',
        contentHash: '9'.repeat(64),
        contentType: 'text/html',
        verifiedExcerpt: 'Unrelated guide excerpt.',
        fetch: { observationVersion: obs, urls: [unrelatedUrl] },
        nowMs: now + 1_000 + attempt * 100,
      })
      expect(stored.kind).toMatch(/stored|updated/u)
      expect(await countInvalidationJobs(), `unrelated observation #${attempt + 1}`).toBe(0)
    }

    // 2b. Also observe a distinct query-bearing sibling on an existing path -> MUST schedule 0 jobs!
    const siblingQueryUrl = `${origin}doc-00?section=appendix`
    const storedQuery = await t.mutation(internal.learnPhaseGSearch.storeVerifiedSharedPublicSource, {
      canonicalUrl: siblingQueryUrl,
      publicLocator: siblingQueryUrl,
      title: 'Appendix',
      attribution: 'Publisher (CC0-1.0)',
      license: 'CC0-1.0',
      licenseUrl: cc0Url,
      rightsProvenance: 'html_license',
      rightsPolicyVersion: 'learn-v2.rights.v2',
      contentHash: '8'.repeat(64),
      contentType: 'text/html',
      verifiedExcerpt: 'Appendix excerpt.',
      fetch: { observationVersion: await latestObs(), urls: [siblingQueryUrl] },
      nowMs: now + 1_400,
    })
    expect(storedQuery.kind).toMatch(/stored|updated/u)
    expect(await countInvalidationJobs()).toBe(0)

    // 3. Positive coverage on the EXACT SAME 84-snapshot origin:
    //    (a) Legacy /%6Danual cache row MUST still trigger cleanup!
    const legacyEncCacheId = await t.run(ctx => ctx.db.insert('phaseGSharedPublicSources', {
      storageVersion: 'learn-v2.phase-g-storage.v1',
      canonicalUrl: `${origin}%6Danual`,
      publicLocator: origin,
      title: 'Legacy Encoded Manual',
      attribution: 'Publisher',
      license: 'CC0-1.0',
      licenseUrl: cc0Url,
      rightsStatus: 'permitted',
      rightsProvenance: 'html_license',
      contentHash: h1,
      contentType: 'text/html',
      verifiedExcerpt: 'STALE_ITEM3_ENC_CACHE_EXCERPT',
      topicTokens: ['manual'],
      searchText: 'Legacy Encoded Manual',
      verifiedAt: now - 5_000,
      expiresAt: now + 86_400_000,
    }))
    await t.mutation(internal.learnPhaseGSearch.storeVerifiedSharedPublicSource, {
      canonicalUrl: `${origin}manual`,
      publicLocator: `${origin}manual`,
      title: 'Canonical Manual',
      attribution: 'Publisher (CC0-1.0)',
      license: 'CC0-1.0',
      licenseUrl: cc0Url,
      rightsProvenance: 'html_license',
      rightsPolicyVersion: 'learn-v2.rights.v2',
      contentHash: h1,
      contentType: 'text/html',
      verifiedExcerpt: 'Fresh canonical manual excerpt.',
      fetch: { observationVersion: await latestObs(), urls: [`${origin}manual`] },
      nowMs: now + 1_500,
    })
    expect(await countInvalidationJobs()).toBeGreaterThanOrEqual(1)
    await t.finishAllScheduledFunctions(vi.runAllTimers)
    expect(await t.run(ctx => ctx.db.get(legacyEncCacheId))).toBeNull()

    //    (b) Backfilled redirected encoded snapshot behind all 84 snapshots MUST still trigger cleanup!
    const redirSubmitted = `${origin}%6Danual-redir`
    const redirCanonical = `${origin}manual-redir`
    const redirDest = 'https://item3-redir-dest.example.org/target'
    const redirSnapId = await t.run(async (ctx) => {
      const idRow = await ctx.db.insert('learnSourceIdentities', {
        userId: identity.tokenIdentifier,
        learningVoidId,
        origin: 'user_url',
        externalKey: 'item3-redir-enc',
        canonicalUrl: redirSubmitted,
        publicLocator: origin,
        privateLocator: redirSubmitted,
      })
      return await ctx.db.insert('learnSourceSnapshots', {
        userId: identity.tokenIdentifier,
        sourceIdentityId: idRow,
        learningVoidId,
        blueprintRevisionId,
        revision: 1,
        recordRevision: 2,
        status: 'evaluated',
        effectiveStatus: 'evaluated',
        contentHash: h1,
        publicLocator: 'https://item3-redir-dest.example.org/',
        privateLocator: redirDest,
        contentType: 'text/html',
        rightsStatus: 'permitted',
        rightsProvenance: 'html_license',
        rightsPolicyVersion: 'learn-v2.rights.v2',
        fetchPolicyVersion: 'learn-v2.fetch.v2',
        conflictStatus: 'clear',
        createdAt: now + 1_550,
        updatedAt: now + 1_550,
      })
    })
    await t.mutation(internal.learnPhaseGSearch.backfillPhaseGSourceProvenance, {})
    await t.finishAllScheduledFunctions(vi.runAllTimers)
    expect((await t.run(ctx => ctx.db.get(redirSnapId)))?.publicAccess?.backfilled).toBe(true)

    const jobsBeforeRedir = await countInvalidationJobs()
    await t.mutation(internal.learnPhaseGSearch.storeVerifiedSharedPublicSource, {
      canonicalUrl: redirCanonical,
      publicLocator: redirCanonical,
      title: 'Canonical Redirected Manual',
      attribution: 'Publisher (CC0-1.0)',
      license: 'CC0-1.0',
      licenseUrl: cc0Url,
      rightsProvenance: 'html_license',
      rightsPolicyVersion: 'learn-v2.rights.v2',
      contentHash: h1,
      contentType: 'text/html',
      verifiedExcerpt: 'Fresh redirected canonical excerpt.',
      fetch: { observationVersion: await latestObs(), urls: [redirCanonical] },
      nowMs: now + 1_600,
    })
    expect(await countInvalidationJobs()).toBeGreaterThan(jobsBeforeRedir)
    await t.finishAllScheduledFunctions(vi.runAllTimers)
    expect(await t.run(ctx => ctx.db.get(redirSnapId))).toMatchObject({
      rightsStatus: 'prohibited',
      effectiveStatus: 'unavailable',
    })
  })

  test.each(['withdrawal', 'license_mismatch'] as const)(
    '#866 A1: zero-cap rollback-transition provenance immediately suppresses 80 matching snapshots (behind 8 folderless rows) AND middle percent-encoded redirected target behind 130+130 unrelated rows on %s pre-drain without chaining once real Phase G leases finish',
    async (mode) => {
      vi.useFakeTimers()
      vi.stubEnv('LEARN_V2_ENABLED', 'true')
      vi.stubEnv('NUXT_BETTER_AUTH_SECRET', 'issue-866-a1-secret-123456')
      phaseGFlags.enabled = true
      const setupResult = await setup()
      const { t, owner, learningVoidId, blueprintRevisionId } = setupResult
      const now = Date.now()
      const h1 = '5'.repeat(64)
      const cc0Url = 'https://creativecommons.org/publicdomain/zero/1.0/'
      const pdmUrl = 'https://creativecommons.org/publicdomain/mark/1.0/'
      const target80Url = `https://a1-80-${mode}.example.org/manual`
      const middleEncodedUrl = `https://a1-middle-${mode}.example.org/%6Danual`
      const middleCanonicalUrl = `https://a1-middle-${mode}.example.org/manual`
      const middleDestUrl = `https://a1-middle-dest-${mode}.example.org/handbook`
      const alreadyProhibitedUrl = `https://a1-denied-${mode}.example.org/blocked`
      const unrelatedUrl = `https://a1-unrelated-${mode}.example.org/keep`

      // 1. Pre-seed canonical authority while Phase G is enabled (CC0-1.0 for license_mismatch; prohibited for alreadyProhibitedUrl).
      if (mode === 'license_mismatch') {
        for (const [idx, u] of [target80Url, middleCanonicalUrl].entries()) {
          await t.mutation(internal.learnPhaseGSearch.storeVerifiedSharedPublicSource, {
            canonicalUrl: u,
            publicLocator: u,
            title: `Canonical ${idx}`,
            attribution: 'Publisher (CC0-1.0)',
            license: 'CC0-1.0',
            licenseUrl: cc0Url,
            rightsProvenance: 'html_license',
            rightsPolicyVersion: 'learn-v2.rights.v2',
            contentHash: h1,
            contentType: 'text/html',
            verifiedExcerpt: `Canonical CC0 excerpt ${idx}`,
            fetch: { observationVersion: idx, urls: [u] },
            nowMs: now + idx,
          })
        }
      }
      await t.mutation(internal.learnPhaseGSearch.invalidateSharedPublicSourceRights, {
        urls: [alreadyProhibitedUrl],
        reason: 'robots_denied',
        nowMs: now + 10,
      })

      // Seed 8 matching folderless rows for target80Url so folderless invalidation consumes remaining=8 first!
      const folderlessVoid = await owner.mutation(api.learnPhaseGEmptyKb.createOrResumeFolderlessVoid, {
        title: `A1 folderless ${mode}`,
        focus: 'Cardinality proof',
        familiarity: 'Heard the terms',
      })
      if (!folderlessVoid.enabled) throw new Error('Expected enabled folderless void')
      const target80PathKey = (await sourceRightsKey(target80Url))!
      await t.run(async (ctx) => {
        for (let i = 0; i < 8; i++) {
          await ctx.db.insert('phaseGFolderlessSources', {
            storageVersion: 'learn-v2.phase-g-storage.v1',
            userId: identity.tokenIdentifier,
            folderlessVoidId: folderlessVoid.voidId,
            sourceKey: `a1-fl-${mode}-${i}`,
            publicSourceId: `a1-fl-${mode}-${i}`,
            canonicalUrl: target80Url,
            rightsKey: target80PathKey,
            rightsRevision: 0,
            intentRevision: 1,
            tier: 'T1',
            originalTier: 'T1',
            title: `Folderless ${i}`,
            displayHost: `a1-80-${mode}.example.org`,
            publicLocator: target80Url,
            attribution: 'Publisher',
            license: 'PDM-1.0',
            licenseUrl: pdmUrl,
            rightsStatus: 'permitted',
            rightsProvenance: 'html_license',
            verifiedContentHash: h1,
            verifiedContentType: 'text/html',
            verifiedExcerpt: `Folderless excerpt ${i}`,
            hasEntailmentVerifiedT0Block: false,
            revision: 1,
            createdAt: now + 20 + i,
            updatedAt: now + 20 + i,
          })
        }
      })
      await t.finishAllScheduledFunctions(vi.runAllTimers)

      // 2. Owner B acquires a Phase G fetch lease (`observationVersion >= 0`) BEFORE rollback.
      const ownerBIdentity = { tokenIdentifier: `https://auth.example.com|a1-owner-b-${mode}`, name: 'A1 Owner B' }
      const ownerB = t.withIdentity(ownerBIdentity)
      await ownerB.mutation(api.users.upsertUser, {})
      await t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: ownerBIdentity.tokenIdentifier, enabled: true })
      const folderB = await ownerB.mutation(api.folders.createFolder, { name: 'A1 Folder B' })
      const voidB = await t.run(ctx => ctx.db.insert('learningVoids', {
        userId: ownerBIdentity.tokenIdentifier, folderId: folderB, title: 'A1 Void B', status: 'draft', revision: 1, createdAt: 1, updatedAt: 1,
      }))
      const bpRevB = await t.run(async (ctx) => {
        const bp = await ctx.db.insert('learnBlueprints', { userId: ownerBIdentity.tokenIdentifier, learningVoidId: voidB, revision: 1, createdAt: 1 })
        return await ctx.db.insert('learnBlueprintRevisions', { userId: ownerBIdentity.tokenIdentifier, blueprintId: bp, learningVoidId: voidB, revision: 1, recordRevision: 1, status: 'draft', createdAt: 1, updatedAt: 1 })
      })
      const regB = await ownerB.mutation(api.learnV2Sources.registerCandidate, {
        learningVoidId: voidB, blueprintRevisionId: bpRevB, url: target80Url,
        expectedVoidRevision: 1, expectedBlueprintRecordRevision: 1, idempotencyKey: `a1-b-reg-${mode}`,
      })
      const leaseB = await t.mutation(internal.learnV2Sources.replayOrAcquireFetch, {
        tokenIdentifier: ownerBIdentity.tokenIdentifier,
        sourceSnapshotId: regB.sourceSnapshotId,
        expectedRevision: 1,
        idempotencyKey: `a1-b-fetch-${mode}`,
      })
      if (leaseB.kind !== 'acquired') throw new Error('Expected Phase G fetch lease for Owner B')
      expect(typeof leaseB.observationVersion).toBe('number')
      expect(leaseB.observationVersion!).toBeGreaterThanOrEqual(0)

      // 3. Roll back ALL Phase G capabilities while Owner B's lease is active!
      phaseGFlags.enabled = false

      let fetchSeq = 0
      const commitRollbackFetch = async (
        tag: string,
        submitted: string,
        fetched: string,
        secret: string,
        license: 'CC0-1.0' | 'PDM-1.0' = mode === 'license_mismatch' ? 'PDM-1.0' : 'CC0-1.0',
        evaluate = false,
      ) => {
        // Stay within ownerRateLimit (12 per 60s) while keeping Owner B's L_0 lease active.
        if (fetchSeq > 0 && fetchSeq % 10 === 0) {
          vi.advanceTimersByTime(LEARN_V2_FETCH_ADMISSION_POLICY.rateWindowMs + 1_000)
          await t.run(ctx => ctx.db.patch(leaseB.leaseId, { expiresAt: Date.now() + 60_000 }))
        }
        fetchSeq++
        const reg = await register(setupResult, `a1-reg-${mode}-${tag}`, submitted)
        const adm = await t.mutation(internal.learnV2Sources.replayOrAcquireFetch, {
          tokenIdentifier: identity.tokenIdentifier,
          sourceSnapshotId: reg.sourceSnapshotId,
          expectedRevision: 1,
          idempotencyKey: `a1-fetch-${mode}-${tag}`,
        })
        if (adm.kind !== 'acquired') throw new Error(`Expected rollback lease for ${tag}: ${JSON.stringify(adm)}`)
        // Rollback-transition lease MUST NOT expose observationVersion to off-mode action callers!
        expect('observationVersion' in adm).toBe(false)
        const rawLease = await t.run(ctx => ctx.db.get(adm.leaseId))
        expect(rawLease?.observationVersion).toBeLessThan(0)
        const committed = await t.mutation(internal.learnV2Sources.commitFetchResult, {
          tokenIdentifier: identity.tokenIdentifier,
          sourceSnapshotId: reg.sourceSnapshotId,
          expectedRevision: 1,
          idempotencyKey: `a1-fetch-${mode}-${tag}`,
          leaseId: adm.leaseId,
          leaseToken: adm.leaseToken,
          requestFingerprint: adm.requestFingerprint,
          result: {
            kind: 'success',
            finalUrl: fetched,
            observedUrls: [submitted, fetched],
            publicLocator: fetched,
            license,
            licenseUrl: license === 'PDM-1.0' ? pdmUrl : cc0Url,
            contentHash: h1,
            contentType: 'text/html',
            wireBytes: 256,
            decodedBytes: 256,
            excerpt: secret,
            trustClassification: 'untrusted_source_data',
            rightsStatus: 'permitted',
            rightsProvenance: 'html_license',
            rightsPolicyVersion: 'learn-v2.rights.v2',
            fetchPolicyVersion: 'learn-v2.fetch.v2',
          },
        })
        let evaluatedRevision = committed.recordRevision
        if (evaluate) {
          const ev = await owner.mutation(api.learnV2Sources.prepareFetchedSourceForReview, {
            sourceSnapshotId: reg.sourceSnapshotId,
            expectedRevision: committed.recordRevision,
            idempotencyKey: `a1-eval-${mode}-${tag}`,
          })
          evaluatedRevision = ev.recordRevision
        }
        return { sourceSnapshotId: reg.sourceSnapshotId, evaluatedRevision, secret }
      }

      // 3a. Already-prohibited hop MUST fail closed immediately at commitFetchResult during rollback transition!
      await expect(commitRollbackFetch('already-denied', alreadyProhibitedUrl, alreadyProhibitedUrl, 'DENIED_SECRET')).rejects.toThrow(/Source evidence unavailable/u)

      // 3b. Create 80 matching snapshots on target80Url (well past 72!) via registered fetch lifecycle!
      const matching80: Array<{ sourceSnapshotId: Id<'learnSourceSnapshots'>, evaluatedRevision: number, secret: string }> = []
      for (let i = 0; i < 80; i++) {
        matching80.push(await commitRollbackFetch(
          `m80-${i}`,
          target80Url,
          target80Url,
          `A1_MATCH_80_SECRET_${i}`,
          mode === 'license_mismatch' ? 'PDM-1.0' : 'CC0-1.0',
          i === 0 || i === 72 || i === 79,
        ))
      }

      // 3c. Create 130 earlier unrelated + 1 middle /%6Danual redirected target + 130 later unrelated (261 rows > 256!)
      for (let i = 0; i < 130; i++) {
        await commitRollbackFetch(`before-${i}`, `https://a1-fill-before-${mode}.example.org/doc-${i}`, `https://a1-fill-before-${mode}.example.org/doc-${i}`, `Before ${i}`)
      }
      const middleTarget = await commitRollbackFetch(
        'middle-enc-redir',
        middleEncodedUrl,
        middleDestUrl,
        'A1_MIDDLE_ENCODED_REDIR_SECRET',
        mode === 'license_mismatch' ? 'PDM-1.0' : 'CC0-1.0',
        true,
      )
      for (let i = 0; i < 130; i++) {
        await commitRollbackFetch(`after-${i}`, `https://a1-fill-after-${mode}.example.org/doc-${i}`, `https://a1-fill-after-${mode}.example.org/doc-${i}`, `After ${i}`)
      }

      // Also create an unrelated keep control + (for license_mismatch) a legitimately matching CC0-1.0 control!
      const unrelatedCtrl = await commitRollbackFetch('unrelated-keep', unrelatedUrl, unrelatedUrl, 'A1_UNRELATED_KEEP', 'CC0-1.0', true)
      const matchingLicenseCtrl = mode === 'license_mismatch'
        ? await commitRollbackFetch('matching-cc0-keep', target80Url, target80Url, 'A1_MATCHING_CC0_KEEP', 'CC0-1.0', true)
        : null

      // Confirm ZERO phaseGSharedPublicSources authority rows were minted for unrelatedUrl!
      const unrelatedKey = (await sourceRightsKey(unrelatedUrl))!
      expect(await t.run(ctx => ctx.db.query('phaseGSharedPublicSources').withIndex('by_canonicalUrl', q => q.eq('canonicalUrl', unrelatedKey)).unique())).toBeNull()

      // 4. Owner B records definitive withdrawal OR repeated unchanged CC0-1.0 observation — DO NOT drain background jobs yet!
      if (mode === 'withdrawal') {
        const wRes = await t.mutation(internal.learnPhaseGSearch.invalidateSharedPublicSourceRights, {
          urls: [target80Url, middleCanonicalUrl],
          tokenIdentifier: ownerBIdentity.tokenIdentifier,
          fetchLeaseId: leaseB.leaseId,
          fetchLeaseToken: leaseB.leaseToken,
          folderlessVoidId: folderlessVoid.voidId,
          reason: 'robots_denied',
          nowMs: Date.now(),
        })
        expect(wRes.kind).toBe('invalidated')
      }
      else {
        for (const u of [target80Url, middleCanonicalUrl]) {
          const obsRes = await t.mutation(internal.learnPhaseGSearch.storeVerifiedSharedPublicSource, {
            canonicalUrl: u,
            submittedUrl: u,
            publicLocator: u,
            title: '',
            attribution: '',
            license: 'CC0-1.0',
            licenseUrl: cc0Url,
            rightsProvenance: 'html_license',
            rightsPolicyVersion: 'learn-v2.rights.v2',
            contentHash: h1,
            contentType: 'text/html',
            verifiedExcerpt: '',
            tokenIdentifier: ownerBIdentity.tokenIdentifier,
            fetchLeaseId: leaseB.leaseId,
            fetchLeaseToken: leaseB.leaseToken,
            fetch: { observationVersion: leaseB.observationVersion!, urls: [u] },
            nowMs: Date.now(),
          })
          expect(obsRes).toEqual({ kind: 'observed' })
        }
      }

      // 5. IMMEDIATELY PRE-DRAIN: #1, #73, #80 (all behind 8 folderless rows!) AND the middle /%6Danual redirected
      //    target (behind 130+130 unrelated rows!) MUST ALL be suppressed across ALL 5 surfaces!
      const assertAll5SuppressedPreDrain = async (
        target: { sourceSnapshotId: Id<'learnSourceSnapshots'>, evaluatedRevision: number, secret: string },
        label: string,
      ) => {
        const got = await owner.query(api.learnV2Sources.getSource, { sourceSnapshotId: target.sourceSnapshotId })
        expect(got?.contentHash, `${label} getSource hash`).toBeUndefined()
        expect(got?.publicLocator, `${label} getSource locator`).toBeUndefined()

        let listRow: { _id: Id<'learnSourceSnapshots'>, contentHash?: string, publicLocator?: string } | undefined
        let listCursor: string | null = null
        while (!listRow) {
          const page: { page: Array<{ _id: Id<'learnSourceSnapshots'>, contentHash?: string, publicLocator?: string }>, isDone: boolean, continueCursor: string } = await owner.query(api.learnV2Sources.listSources, {
            learningVoidId,
            paginationOpts: { cursor: listCursor, numItems: 16 },
          })
          listRow = page.page.find(r => r._id === target.sourceSnapshotId)
          if (page.isDone || !page.continueCursor) break
          listCursor = page.continueCursor
        }
        expect(listRow, `${label} listSources row`).toBeDefined()
        expect(listRow?.contentHash, `${label} listSources hash`).toBeUndefined()
        expect(listRow?.publicLocator, `${label} listSources locator`).toBeUndefined()

        let revRow: { _id: Id<'learnSourceSnapshots'>, contentHash?: string, excerpt: string | null, rights: { access: string } } | undefined
        let revCursor: string | null = null
        while (!revRow) {
          const page: { page: Array<{ _id: Id<'learnSourceSnapshots'>, contentHash?: string, excerpt: string | null, rights: { access: string } }>, isDone: boolean, continueCursor: string } = await owner.query(api.learnV2Sources.listSourceReview, {
            blueprintRevisionId,
            paginationOpts: { cursor: revCursor, numItems: 16 },
          })
          revRow = page.page.find(r => r._id === target.sourceSnapshotId)
          if (page.isDone || !page.continueCursor) break
          revCursor = page.continueCursor
        }
        expect(revRow, `${label} listSourceReview row`).toBeDefined()
        expect(revRow?.contentHash, `${label} listSourceReview hash`).toBeUndefined()
        expect(revRow?.excerpt, `${label} listSourceReview excerpt`).toBeNull()
        expect(revRow?.rights.access, `${label} listSourceReview access`).toBe('evidence_unavailable')

        await expect(owner.mutation(api.learnV2Sources.acceptSource, {
          sourceSnapshotId: target.sourceSnapshotId,
          expectedRevision: target.evaluatedRevision,
          idempotencyKey: `a1-accept-${mode}-${label}`,
        })).rejects.toThrow(/cannot be accepted|revision conflict/iu)
      }

      await assertAll5SuppressedPreDrain(matching80[0]!, 'match-1')
      await assertAll5SuppressedPreDrain(matching80[72]!, 'match-73')
      await assertAll5SuppressedPreDrain(matching80[79]!, 'match-80')
      await assertAll5SuppressedPreDrain(middleTarget, 'middle-encoded-redir')

      // Check personal export pre-drain (snapshots + excerpts) for #73, #80, and middleTarget!
      let auth = await owner.mutation(api.dataExport.authorizePersonalExport, {})
      while (!auth.done) {
        auth = await owner.mutation(api.dataExport.authorizePersonalExport, {
          authorizationId: auth.authorizationId, cursor: auth.cursor ?? undefined,
        })
      }
      const exportedSnapById = new Map<string, Record<string, unknown>>()
      let snapCursor: string | null = null
      for (;;) {
        const page: { page: Array<Record<string, unknown>>, isDone: boolean, continueCursor: string } = await owner.query(api.dataExport.getUserDataPage, {
          collection: 'learnSourceSnapshots',
          paginationOpts: { cursor: snapCursor, numItems: 8 },
          authorizationId: auth.authorizationId,
        })
        for (const r of page.page) exportedSnapById.set(String(r._id), r)
        if (page.isDone || !page.continueCursor) break
        snapCursor = page.continueCursor
      }
      for (const target of [matching80[72]!, matching80[79]!, middleTarget]) {
        expect(exportedSnapById.get(String(target.sourceSnapshotId))).toMatchObject({
          rightsStatus: 'prohibited',
          effectiveStatus: 'unavailable',
        })
      }
      const exportedExcerpts: unknown[] = []
      let exCursor: string | null = null
      for (;;) {
        const page: { page: unknown[], isDone: boolean, continueCursor: string } = await owner.query(api.dataExport.getUserDataPage, {
          collection: 'learnSourceExcerpts',
          paginationOpts: { cursor: exCursor, numItems: 8 },
          authorizationId: auth.authorizationId,
        })
        exportedExcerpts.push(...page.page)
        if (page.isDone || !page.continueCursor) break
        exCursor = page.continueCursor
      }
      const serializedExcerpts = JSON.stringify(exportedExcerpts)
      expect(serializedExcerpts).not.toContain('A1_MATCH_80_SECRET_72')
      expect(serializedExcerpts).not.toContain('A1_MATCH_80_SECRET_79')
      expect(serializedExcerpts).not.toContain('A1_MIDDLE_ENCODED_REDIR_SECRET')

      // Positive controls: unrelated rollback snapshot AND matching CC0-1.0 rollback snapshot stay legitimately permitted!
      expect((await owner.query(api.learnV2Sources.getSource, { sourceSnapshotId: unrelatedCtrl.sourceSnapshotId }))?.contentHash).toBe(h1)
      const acceptedUnrelated = await owner.mutation(api.learnV2Sources.acceptSource, {
        sourceSnapshotId: unrelatedCtrl.sourceSnapshotId,
        expectedRevision: unrelatedCtrl.evaluatedRevision,
        idempotencyKey: `a1-accept-unrelated-${mode}`,
      })
      expect(acceptedUnrelated.status).toBe('user_accepted')
      if (matchingLicenseCtrl) {
        expect((await owner.query(api.learnV2Sources.getSource, { sourceSnapshotId: matchingLicenseCtrl.sourceSnapshotId }))?.contentHash).toBe(h1)
        const acceptedMatching = await owner.mutation(api.learnV2Sources.acceptSource, {
          sourceSnapshotId: matchingLicenseCtrl.sourceSnapshotId,
          expectedRevision: matchingLicenseCtrl.evaluatedRevision,
          idempotencyKey: `a1-accept-matching-cc0-${mode}`,
        })
        expect(acceptedMatching.status).toBe('user_accepted')
      }

      // 6. Prove ZERO infinite chaining: acquire negative-sentinel lease L_1 while L_0 is active,
      //    then release L_0 while L_1 is STILL active -> new lease L_2 MUST be pure steady-state off-mode!
      vi.advanceTimersByTime(LEARN_V2_FETCH_ADMISSION_POLICY.rateWindowMs + 1_000)
      await t.run(ctx => ctx.db.patch(leaseB.leaseId, { expiresAt: Date.now() + 60_000 }))
      const l1Reg = await register(setupResult, `a1-chain-l1-${mode}`, `https://a1-chain-${mode}.example.org/l1`)
      const l1Adm = await t.mutation(internal.learnV2Sources.replayOrAcquireFetch, {
        tokenIdentifier: identity.tokenIdentifier,
        sourceSnapshotId: l1Reg.sourceSnapshotId,
        expectedRevision: 1,
        idempotencyKey: `a1-chain-l1-fetch-${mode}`,
      })
      if (l1Adm.kind !== 'acquired') throw new Error('Expected L_1 lease')
      expect((await t.run(ctx => ctx.db.get(l1Adm.leaseId)))?.observationVersion).toBeLessThan(0)

      // Release real Phase G lease L_0 while L_1 is still open!
      await t.mutation(internal.learnV2Sources.releaseFetchLease, {
        tokenIdentifier: ownerBIdentity.tokenIdentifier,
        leaseId: leaseB.leaseId,
        leaseToken: leaseB.leaseToken,
      })

      const l2Reg = await register(setupResult, `a1-chain-l2-${mode}`, `https://a1-chain-${mode}.example.org/l2`)
      const l2Adm = await t.mutation(internal.learnV2Sources.replayOrAcquireFetch, {
        tokenIdentifier: identity.tokenIdentifier,
        sourceSnapshotId: l2Reg.sourceSnapshotId,
        expectedRevision: 1,
        idempotencyKey: `a1-chain-l2-fetch-${mode}`,
      })
      if (l2Adm.kind !== 'acquired') throw new Error('Expected L_2 steady-state off-mode lease')
      expect((await t.run(ctx => ctx.db.get(l2Adm.leaseId)))?.observationVersion).toBeUndefined()
      await t.mutation(internal.learnV2Sources.commitFetchResult, {
        tokenIdentifier: identity.tokenIdentifier,
        sourceSnapshotId: l2Reg.sourceSnapshotId,
        expectedRevision: 1,
        idempotencyKey: `a1-chain-l2-fetch-${mode}`,
        leaseId: l2Adm.leaseId,
        leaseToken: l2Adm.leaseToken,
        requestFingerprint: l2Adm.requestFingerprint,
        result: {
          kind: 'success',
          finalUrl: `https://a1-chain-${mode}.example.org/l2`,
          observedUrls: [`https://a1-chain-${mode}.example.org/l2`],
          publicLocator: `https://a1-chain-${mode}.example.org/l2`,
          license: 'CC0-1.0',
          licenseUrl: cc0Url,
          contentHash: h1,
          contentType: 'text/html',
          wireBytes: 128,
          decodedBytes: 128,
          excerpt: 'Steady-state off-mode after L_0 completed.',
          trustClassification: 'untrusted_source_data',
          rightsStatus: 'permitted',
          rightsProvenance: 'html_license',
          rightsPolicyVersion: 'learn-v2.rights.v2',
          fetchPolicyVersion: 'learn-v2.fetch.v2',
        },
      })
      const l2Snap = await t.run(ctx => ctx.db.get(l2Reg.sourceSnapshotId))
      expect(l2Snap?.publicAccess).toBeUndefined()
      expect(l2Snap?.publicRightsKey).toBeUndefined()
      const l2Metrics = await owner.query(async (ctx) => {
        const res = await ctx.runQuery(api.learnV2Sources.getSource, { sourceSnapshotId: l2Reg.sourceSnapshotId })
        const m = await ctx.meta.getTransactionMetrics()
        return { contentHash: res?.contentHash, queries: m.databaseQueries.used }
      })
      expect(l2Metrics).toEqual({ contentHash: h1, queries: 9 })

      // Drain remaining background cleanup cleanly.
      await t.finishAllScheduledFunctions(vi.runAllTimers, 600)
      expect((await t.run(ctx => ctx.db.get(matching80[79]!.sourceSnapshotId)))?.rightsStatus).toBe('prohibited')
      expect((await t.run(ctx => ctx.db.get(middleTarget.sourceSnapshotId)))?.rightsStatus).toBe('prohibited')
    },
    45_000,
  )

  test('#866 A2: registered orchestrateSourceFetch + real safeFetchSource preserves definitive publisher withdrawals across ALL 6 responses when Phase G flips OFF -> ON mid-fetch with 17 unkeyed snapshots while keeping steady off-mode byte-identical', async () => {
    vi.useFakeTimers()
    vi.stubEnv('LEARN_V2_ENABLED', 'true')
    vi.stubEnv('NUXT_BETTER_AUTH_SECRET', 'issue-866-a2-secret-123456')
    phaseGFlags.enabled = false
    const setupResult = await setup()
    const { t, owner, learningVoidId, blueprintRevisionId } = setupResult
    const now = Date.now()
    const h1 = '6'.repeat(64)

    const makeStream = (statusCode: number, headers: Record<string, string> = {}, body = '') => {
      const stream = Readable.from(body ? [Buffer.from(body)] : []) as Readable & {
        statusCode: number
        headers: Record<string, string>
        complete: boolean
      }
      stream.statusCode = statusCode
      stream.headers = headers
      stream.complete = true
      return stream
    }

    // Seed 17 unkeyed permitted evaluated snapshots (exceeds PHASE_G_INLINE_BACKFILL_LIMIT = 16!).
    const unkeyedIds = await t.run(async (ctx) => {
      const ids: Id<'learnSourceSnapshots'>[] = []
      for (let i = 0; i < 17; i++) {
        const u = `https://a2-unkeyed.example.org/doc-${i}`
        const idRow = await ctx.db.insert('learnSourceIdentities', {
          userId: identity.tokenIdentifier,
          learningVoidId,
          origin: 'user_url',
          externalKey: `a2-unkeyed-${i}`,
          canonicalUrl: u,
          publicLocator: 'https://a2-unkeyed.example.org/',
          privateLocator: u,
        })
        const snapId = await ctx.db.insert('learnSourceSnapshots', {
          userId: identity.tokenIdentifier,
          sourceIdentityId: idRow,
          learningVoidId,
          blueprintRevisionId,
          revision: 1,
          recordRevision: 2,
          status: 'evaluated',
          effectiveStatus: 'evaluated',
          contentHash: h1,
          publicLocator: 'https://a2-unkeyed.example.org/',
          privateLocator: u,
          contentType: 'text/html',
          rightsStatus: 'permitted',
          rightsProvenance: 'html_license',
          rightsPolicyVersion: 'learn-v2.rights.v2',
          fetchPolicyVersion: 'learn-v2.fetch.v2',
          conflictStatus: 'clear',
          createdAt: now + i,
          updatedAt: now + i,
        })
        await ctx.db.insert('learnSourceExcerpts', {
          userId: identity.tokenIdentifier,
          sourceSnapshotId: snapId,
          locator: 'https://a2-unkeyed.example.org/',
          privateLocator: u,
          excerpt: `A2 earlier unkeyed excerpt #${i}`,
          rightsStatus: 'permitted',
          trustClassification: 'untrusted_source_data',
        })
        ids.push(snapId)
      }
      return ids
    })

    // Create Owner B to run registered orchestrateSourceFetch -> real safeFetchSource!
    const ownerBIdentity = { tokenIdentifier: 'https://auth.example.com|a2-owner-b', name: 'A2 Owner B' }
    const ownerB = t.withIdentity(ownerBIdentity)
    await ownerB.mutation(api.users.upsertUser, {})
    await t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: ownerBIdentity.tokenIdentifier, enabled: true })
    const folderB = await ownerB.mutation(api.folders.createFolder, { name: 'A2 Folder B' })
    const voidB = await t.run(ctx => ctx.db.insert('learningVoids', {
      userId: ownerBIdentity.tokenIdentifier, folderId: folderB, title: 'A2 Void B', status: 'draft', revision: 1, createdAt: 1, updatedAt: 1,
    }))
    const bpRevB = await t.run(async (ctx) => {
      const bp = await ctx.db.insert('learnBlueprints', { userId: ownerBIdentity.tokenIdentifier, learningVoidId: voidB, revision: 1, createdAt: 1 })
      return await ctx.db.insert('learnBlueprintRevisions', { userId: ownerBIdentity.tokenIdentifier, blueprintId: bp, learningVoidId: voidB, revision: 1, recordRevision: 1, status: 'draft', createdAt: 1, updatedAt: 1 })
    })
    const actionCtxB = {
      auth: { getUserIdentity: async () => ownerBIdentity },
      runMutation: (ref: Parameters<typeof ownerB.mutation>[0], args: Record<string, unknown>) => ownerB.mutation(ref, args as never),
    }

    const scenarios = [
      {
        idx: 0,
        tag: '410-gone',
        makeResponses: () => [makeStream(404), makeStream(410, { 'content-type': 'text/html' })],
        expectedOn: { status: 'unavailable', unavailableReason: 'resource_gone' },
        expectedOff: { status: 'unavailable', unavailableReason: 'http_status' },
      },
      {
        idx: 1,
        tag: '401-content-range',
        makeResponses: () => [makeStream(404), makeStream(401, { 'content-type': 'text/html', 'content-range': 'bytes 0-10/100' })],
        expectedOn: { status: 'unavailable', unavailableReason: 'authentication_required' },
        expectedOff: { status: 'unavailable', unavailableReason: 'partial_content' },
      },
      {
        idx: 2,
        tag: 'json-noarchive',
        makeResponses: () => [makeStream(404), makeStream(200, { 'content-type': 'application/json', 'x-robots-tag': 'noarchive' }, '{"ok":true}')],
        expectedOn: { status: 'unavailable', unavailableReason: 'rights_prohibited' },
        expectedOff: { status: 'unavailable', unavailableReason: 'unsupported_mime' },
      },
      {
        idx: 3,
        tag: 'plain-401',
        makeResponses: () => [makeStream(404), makeStream(401, { 'content-type': 'text/html' })],
        expectedOn: { status: 'unavailable', unavailableReason: 'authentication_required' },
        expectedOff: { status: 'unavailable', unavailableReason: 'authentication_required' },
      },
      {
        idx: 4,
        tag: 'text-noarchive',
        makeResponses: () => [makeStream(404), makeStream(200, { 'content-type': 'text/plain', 'x-robots-tag': 'noarchive' }, 'Do not archive this document.')],
        expectedOn: { status: 'unavailable', unavailableReason: 'rights_prohibited' },
        expectedOff: { status: 'fetched' },
      },
      {
        idx: 5,
        tag: 'redirect-noarchive',
        makeResponses: () => [
          makeStream(404),
          makeStream(302, { location: 'https://a2-redirect-dest.example.org/final.txt', 'x-robots-tag': 'noarchive' }),
          makeStream(404),
          makeStream(200, { 'content-type': 'text/plain', link: '<https://creativecommons.org/publicdomain/zero/1.0/>; rel="license"' }, 'Final destination text.'),
        ],
        expectedOn: { status: 'unavailable', unavailableReason: 'rights_prohibited' },
        expectedOff: { status: 'fetched' },
      },
    ] as const

    // Part A: Steady OFF-mode control across all 6 responses -> exact legacy classification & 0 Phase G writes!
    for (const s of scenarios) {
      phaseGFlags.enabled = false
      const offUrl = `https://a2-steady-off.example.org/${s.tag}`
      const reg = await ownerB.mutation(api.learnV2Sources.registerCandidate, {
        learningVoidId: voidB, blueprintRevisionId: bpRevB, url: offUrl,
        expectedVoidRevision: 1, expectedBlueprintRecordRevision: 1, idempotencyKey: `a2-off-reg-${s.tag}`,
      })
      const responses = s.makeResponses()
      const res = await orchestrateSourceFetch(actionCtxB as never, {
        sourceSnapshotId: reg.sourceSnapshotId,
        expectedRevision: 1,
        idempotencyKey: `a2-off-fetch-${s.tag}`,
      }, async (requested, options) => {
        expect(options?.phaseGWithdrawalClassification).toBeUndefined()
        return await safeFetchSource(requested, {
          ...options,
          transport: async () => responses.shift() as never,
        })
      })
      expect(res, `steady off-mode ${s.tag}`).toMatchObject(s.expectedOff)
      const rawSnap = await t.run(ctx => ctx.db.get(reg.sourceSnapshotId))
      expect(rawSnap?.publicRightsKey, `steady off-mode ${s.tag} publicRightsKey`).toBeUndefined()
      expect(rawSnap?.publicAccess, `steady off-mode ${s.tag} publicAccess`).toBeUndefined()
    }
    expect(await t.run(ctx => ctx.db.query('phaseGSharedPublicSources').collect())).toHaveLength(0)

    // Advance past rate window before Part B.
    vi.advanceTimersByTime(LEARN_V2_FETCH_ADMISSION_POLICY.rateWindowMs + 1_000)

    // Part B: Acquire lease while Phase G is OFF (with 17 unkeyed snapshots!), then flip Phase G ON
    //         INSIDE the simulated publisher HTTP response for EVERY ONE of the 6 responses!
    for (const s of scenarios) {
      // Ensure >= 17 unkeyed snapshots remain before each scenario by adding a fresh unkeyed filler if needed.
      const unkeyedCount = await t.run(async ctx =>
        (await ctx.db.query('learnSourceSnapshots')
          .withIndex('by_publicRightsKey_and_rightsStatus_and_publicRightsRevision', q =>
            q.eq('publicRightsKey', undefined).eq('rightsStatus', 'permitted'))
          .collect()).length)
      if (unkeyedCount < 17) {
        await t.run(async (ctx) => {
          for (let k = unkeyedCount; k < 17; k++) {
            const fillerUrl = `https://a2-filler.example.org/f-${s.idx}-${k}`
            const fid = await ctx.db.insert('learnSourceIdentities', {
              userId: identity.tokenIdentifier, learningVoidId, origin: 'user_url',
              externalKey: `a2-filler-${s.idx}-${k}`, canonicalUrl: fillerUrl,
              publicLocator: 'https://a2-filler.example.org/', privateLocator: fillerUrl,
            })
            await ctx.db.insert('learnSourceSnapshots', {
              userId: identity.tokenIdentifier, sourceIdentityId: fid, learningVoidId, blueprintRevisionId,
              revision: 1, recordRevision: 2, status: 'evaluated', effectiveStatus: 'evaluated',
              contentHash: h1, publicLocator: 'https://a2-filler.example.org/', privateLocator: fillerUrl,
              contentType: 'text/html', rightsStatus: 'permitted', rightsProvenance: 'html_license',
              rightsPolicyVersion: 'learn-v2.rights.v2', fetchPolicyVersion: 'learn-v2.fetch.v2',
              conflictStatus: 'clear', createdAt: now + 500 + s.idx * 20 + k, updatedAt: now + 500 + s.idx * 20 + k,
            })
          }
        })
      }

      phaseGFlags.enabled = false
      const targetUrl = `https://a2-unkeyed.example.org/doc-${s.idx}`
      const earlierSnapId = unkeyedIds[s.idx]!
      const reg = await ownerB.mutation(api.learnV2Sources.registerCandidate, {
        learningVoidId: voidB, blueprintRevisionId: bpRevB, url: targetUrl,
        expectedVoidRevision: 1, expectedBlueprintRecordRevision: 1, idempotencyKey: `a2-on-reg-${s.tag}`,
      })
      const responses = s.makeResponses()
      let callCount = 0
      const res = await orchestrateSourceFetch(actionCtxB as never, {
        sourceSnapshotId: reg.sourceSnapshotId,
        expectedRevision: 1,
        idempotencyKey: `a2-on-fetch-${s.tag}`,
      }, async (requested, options) => {
        // Lease was acquired while Phase G was OFF -> phaseGWithdrawalClassification is NOT set at fetch start!
        expect(options?.phaseGWithdrawalClassification).toBeUndefined()
        return await safeFetchSource(requested, {
          ...options,
          transport: async () => {
            callCount++
            // Flip Phase G ON mid-fetch during the publisher HTTP response!
            if (callCount === 2) phaseGFlags.enabled = true
            return responses.shift() as never
          },
        })
      })
      expect(res, `mid-fetch re-enable ${s.tag}`).toMatchObject(s.expectedOn)

      // Canonical withdrawal tombstone MUST exist AND earlier matching unkeyed snapshot MUST be invalidated!
      const targetPathKey = (await sourceRightsKey(targetUrl))!
      const rootRow = await t.run(ctx => ctx.db.query('phaseGSharedPublicSources').withIndex('by_canonicalUrl', q => q.eq('canonicalUrl', targetPathKey)).unique())
      expect(rootRow, `canonical tombstone for ${s.tag}`).toMatchObject({ rightsStatus: 'prohibited' })

      const earlierGot = await owner.query(api.learnV2Sources.getSource, { sourceSnapshotId: earlierSnapId })
      expect(earlierGot?.contentHash, `${s.tag} earlier getSource suppressed`).toBeUndefined()
      await expect(owner.mutation(api.learnV2Sources.acceptSource, {
        sourceSnapshotId: earlierSnapId,
        expectedRevision: 2,
        idempotencyKey: `a2-accept-earlier-${s.tag}`,
      })).rejects.toThrow(/cannot be accepted|revision conflict/iu)

      // For redirect-noarchive, hop 2 destination MUST NOT be over-withdrawn!
      if (s.tag === 'redirect-noarchive') {
        const destKey = (await sourceRightsKey('https://a2-redirect-dest.example.org/final.txt'))!
        expect(await t.run(ctx => ctx.db.query('phaseGSharedPublicSources').withIndex('by_canonicalUrl', q => q.eq('canonicalUrl', destKey)).unique())).toBeNull()
      }

      await t.finishAllScheduledFunctions(vi.runAllTimers)
      expect(await t.run(ctx => ctx.db.get(earlierSnapId)), `${s.tag} post-drain`).toMatchObject({
        rightsStatus: 'prohibited',
        effectiveStatus: 'unavailable',
      })
    }
  })

  test('#866 A3: 528 fully admitted multi-owner same-origin identities AND 520 distinct same-origin cached paths schedule EXACTLY 0 cleanup jobs across 3 unrelated observations while redirect-hop mismatch, encoded redirect, unsorted-query redirect, and legacy cache controls still schedule cleanup', async () => {
    vi.useFakeTimers()
    vi.stubEnv('LEARN_V2_ENABLED', 'true')
    phaseGFlags.enabled = true
    const setupResult = await setup()
    const { t, learningVoidId, blueprintRevisionId } = setupResult
    const now = Date.now()
    const multiOwnerOrigin = 'https://a3-multi-owner.example.org/'
    const manyPathOrigin = 'https://a3-many-paths.example.org/'
    const h1 = '7'.repeat(64)
    const cc0Url = 'https://creativecommons.org/publicdomain/zero/1.0/'
    const pdmUrl = 'https://creativecommons.org/publicdomain/mark/1.0/'
    const cc0MetaHash = await sourceRightsMetadataKey({
      rightsProvenance: 'html_license',
      license: 'CC0-1.0',
      licenseUrl: cc0Url,
      rightsPolicyVersion: 'learn-v2.rights.v2',
    })
    const pdmMetaHash = await sourceRightsMetadataKey({
      rightsProvenance: 'html_license',
      license: 'PDM-1.0',
      licenseUrl: pdmUrl,
      rightsPolicyVersion: 'learn-v2.rights.v2',
    })
    const contentKey1 = await sourceContentKey(h1)

    // 1. Seed 528 fully admitted identities across 44 owners x 12 paths on multiOwnerOrigin (> 512!),
    //    PLUS 520 distinct canonical paths & shared cache rows on manyPathOrigin (> 512!).
    await t.run(async (ctx) => {
      for (let pathIdx = 0; pathIdx < 12; pathIdx++) {
        const docUrl = `${multiOwnerOrigin}doc-${String(pathIdx).padStart(2, '0')}`
        const pathKey = (await sourceRightsKey(docUrl))!
        const reprKey = (await sourceRepresentationRightsKey(docUrl))!
        const grants = [
          { key: pathKey, revision: 0, pathOnly: true as const },
          { key: reprKey, revision: 0 },
        ]
        await ctx.db.insert('phaseGSharedPublicSources', {
          storageVersion: 'learn-v2.phase-g-storage.v1',
          canonicalUrl: pathKey, normalizedPathKey: 'authority', publicLocator: '', title: '', attribution: '',
          rightsStatus: 'permitted', rightsProvenance: 'html_license', rightsRevision: 0, observationVersion: 1,
          contentHash: '', contentType: 'text/html', verifiedExcerpt: '', topicTokens: [], searchText: '',
          verifiedAt: now, expiresAt: Number.MAX_SAFE_INTEGER,
        })
        await ctx.db.insert('phaseGSharedPublicSources', {
          storageVersion: 'learn-v2.phase-g-storage.v1',
          canonicalUrl: reprKey, normalizedPathKey: 'authority', authorityPathKey: pathKey, publicLocator: '', title: '', attribution: '',
          rightsStatus: 'permitted', rightsProvenance: 'html_license', rightsRevision: 0, observationVersion: 1,
          rightsMetadataHash: cc0MetaHash, contentHash: contentKey1, contentType: 'text/html',
          verifiedExcerpt: '', topicTokens: [], searchText: '',
          verifiedAt: now, expiresAt: Number.MAX_SAFE_INTEGER,
        })
        await ctx.db.insert('phaseGSharedPublicSources', {
          storageVersion: 'learn-v2.phase-g-storage.v1',
          canonicalUrl: docUrl, normalizedPathKey: pathKey, publicLocator: docUrl, title: `Doc ${pathIdx}`, attribution: 'Publisher (CC0-1.0)',
          license: 'CC0-1.0', licenseUrl: cc0Url, rightsStatus: 'permitted', rightsProvenance: 'html_license',
          rightsRevision: 0, rightsMetadataHash: cc0MetaHash, rightsGrants: grants, hasRedirectHops: true,
          contentHash: h1, contentType: 'text/html', verifiedExcerpt: `Excerpt ${pathIdx}`,
          topicTokens: ['doc'], searchText: `Doc ${pathIdx}`, verifiedAt: now, expiresAt: now + 86_400_000,
        })
        for (let ownerIdx = 0; ownerIdx < 44; ownerIdx++) {
          const ownerId = `https://auth.example.com|a3-owner-${ownerIdx}`
          const idRow = await ctx.db.insert('learnSourceIdentities', {
            userId: ownerId, learningVoidId, origin: 'user_url',
            externalKey: `a3-mo-${pathIdx}-${ownerIdx}`, canonicalUrl: docUrl,
            publicLocator: multiOwnerOrigin, privateLocator: docUrl,
          })
          await ctx.db.insert('learnSourceSnapshots', {
            userId: ownerId, sourceIdentityId: idRow, learningVoidId, blueprintRevisionId,
            revision: 1, recordRevision: 2, status: 'evaluated', effectiveStatus: 'evaluated',
            contentHash: h1, publicLocator: multiOwnerOrigin, privateLocator: docUrl,
            contentType: 'text/html', rightsStatus: 'permitted', rightsProvenance: 'html_license',
            rightsPolicyVersion: 'learn-v2.rights.v2', fetchPolicyVersion: 'learn-v2.fetch.v2',
            conflictStatus: 'clear',
            publicAccess: {
              submitted: { key: pathKey, revision: 0, pathOnly: true },
              fetched: { key: pathKey, revision: 0, pathOnly: true },
              hops: grants,
              rightsMetadataHash: cc0MetaHash,
            },
            publicRightsKey: reprKey,
            publicRightsRevision: 0,
            hasRedirectHops: true,
            rightsKeysIndexed: true,
            createdAt: now + pathIdx * 100 + ownerIdx,
            updatedAt: now + pathIdx * 100 + ownerIdx,
          })
        }
      }

      for (let i = 0; i < 520; i++) {
        const docUrl = `${manyPathOrigin}article-${String(i).padStart(4, '0')}`
        const pathKey = (await sourceRightsKey(docUrl))!
        const reprKey = (await sourceRepresentationRightsKey(docUrl))!
        const grants = [
          { key: pathKey, revision: 0, pathOnly: true as const },
          { key: reprKey, revision: 0 },
        ]
        await ctx.db.insert('phaseGSharedPublicSources', {
          storageVersion: 'learn-v2.phase-g-storage.v1',
          canonicalUrl: docUrl, normalizedPathKey: pathKey, publicLocator: docUrl, title: `Article ${i}`, attribution: 'Publisher (CC0-1.0)',
          license: 'CC0-1.0', licenseUrl: cc0Url, rightsStatus: 'permitted', rightsProvenance: 'html_license',
          rightsRevision: 0, rightsMetadataHash: cc0MetaHash, rightsGrants: grants, hasRedirectHops: true,
          contentHash: h1, contentType: 'text/html', verifiedExcerpt: `Article excerpt ${i}`,
          topicTokens: ['article'], searchText: `Article ${i}`, verifiedAt: now, expiresAt: now + 86_400_000,
        })
        const idRow = await ctx.db.insert('learnSourceIdentities', {
          userId: identity.tokenIdentifier, learningVoidId, origin: 'user_url',
          externalKey: `a3-mp-${i}`, canonicalUrl: docUrl,
          publicLocator: manyPathOrigin, privateLocator: docUrl,
        })
        await ctx.db.insert('learnSourceSnapshots', {
          userId: identity.tokenIdentifier, sourceIdentityId: idRow, learningVoidId, blueprintRevisionId,
          revision: 1, recordRevision: 2, status: 'evaluated', effectiveStatus: 'evaluated',
          contentHash: h1, publicLocator: manyPathOrigin, privateLocator: docUrl,
          contentType: 'text/html', rightsStatus: 'permitted', rightsProvenance: 'html_license',
          rightsPolicyVersion: 'learn-v2.rights.v2', fetchPolicyVersion: 'learn-v2.fetch.v2',
          conflictStatus: 'clear',
          publicAccess: {
            submitted: { key: pathKey, revision: 0, pathOnly: true },
            fetched: { key: pathKey, revision: 0, pathOnly: true },
            hops: grants,
            rightsMetadataHash: cc0MetaHash,
          },
          publicRightsKey: reprKey,
          publicRightsRevision: 0,
          hasRedirectHops: true,
          rightsKeysIndexed: true,
          createdAt: now + 2_000 + i,
          updatedAt: now + 2_000 + i,
        })
      }
    })

    const countInvalidationJobs = async () =>
      (await t.run(ctx => ctx.db.system.query('_scheduled_functions').collect()))
        .filter(j => j.name === 'learnPhaseGSearch:invalidateSharedPublicSourceRights').length
    const latestObs = async () =>
      (await t.run(ctx => ctx.db.query('phaseGSharedPublicSources').withIndex('by_observationVersion').order('desc').first()))?.observationVersion ?? 0

    expect(await countInvalidationJobs()).toBe(0)

    // 2. Run 3 unrelated observations on BOTH the 528-identity multi-owner origin AND the 520-path origin -> EXACTLY 0 jobs!
    for (const [originTag, originBase] of [['multi-owner-528', multiOwnerOrigin], ['many-paths-520', manyPathOrigin]] as const) {
      for (let attempt = 0; attempt < 3; attempt++) {
        const u = `${originBase}unrelated-guide-${attempt}`
        const stored = await t.mutation(internal.learnPhaseGSearch.storeVerifiedSharedPublicSource, {
          canonicalUrl: u,
          publicLocator: u,
          title: `Unrelated ${originTag} ${attempt}`,
          attribution: 'Publisher (CC0-1.0)',
          license: 'CC0-1.0',
          licenseUrl: cc0Url,
          rightsProvenance: 'html_license',
          rightsPolicyVersion: 'learn-v2.rights.v2',
          contentHash: '8'.repeat(64),
          contentType: 'text/html',
          verifiedExcerpt: 'Unrelated excerpt.',
          fetch: { observationVersion: await latestObs(), urls: [u] },
          nowMs: now + 10_000 + attempt * 100,
        })
        expect(stored.kind).toMatch(/stored|updated/u)
        expect(await countInvalidationJobs(), `${originTag} unrelated #${attempt + 1}`).toBe(0)
      }
      // Also test query-bearing sibling on an existing 44-owner / cached path -> STILL 0 jobs!
      const querySibling = `${originBase}${originTag === 'multi-owner-528' ? 'doc-00' : 'article-0000'}?section=notes`
      const storedSibling = await t.mutation(internal.learnPhaseGSearch.storeVerifiedSharedPublicSource, {
        canonicalUrl: querySibling,
        publicLocator: querySibling,
        title: 'Notes Sibling',
        attribution: 'Publisher (CC0-1.0)',
        license: 'CC0-1.0',
        licenseUrl: cc0Url,
        rightsProvenance: 'html_license',
        rightsPolicyVersion: 'learn-v2.rights.v2',
        contentHash: '9'.repeat(64),
        contentType: 'text/html',
        verifiedExcerpt: 'Notes sibling excerpt.',
        fetch: { observationVersion: await latestObs(), urls: [querySibling] },
        nowMs: now + 11_000,
      })
      expect(storedSibling.kind).toMatch(/stored|updated/u)
      expect(await countInvalidationJobs(), `${originTag} query sibling`).toBe(0)
    }

    // 3. Paired positive controls on the EXACT SAME 528-identity origin:
    //    (a) Canonical redirect-hop license mismatch (`old-alias` -> `dest/handbook`, PDM vs CC0)
    const oldAliasUrl = `${multiOwnerOrigin}old-alias`
    const aliasDestUrl = 'https://a3-alias-dest.example.org/handbook'
    const aliasSnapId = await t.run(async (ctx) => {
      const subPathKey = (await sourceRightsKey(oldAliasUrl))!
      const subReprKey = (await sourceRepresentationRightsKey(oldAliasUrl))!
      const dstPathKey = (await sourceRightsKey(aliasDestUrl))!
      const dstReprKey = (await sourceRepresentationRightsKey(aliasDestUrl))!
      const idRow = await ctx.db.insert('learnSourceIdentities', {
        userId: identity.tokenIdentifier, learningVoidId, origin: 'user_url',
        externalKey: 'a3-old-alias', canonicalUrl: oldAliasUrl,
        publicLocator: multiOwnerOrigin, privateLocator: oldAliasUrl,
      })
      const aliasPublicAccess = {
        submitted: { key: subPathKey, revision: 0, pathOnly: true as const },
        fetched: { key: dstPathKey, revision: 0, pathOnly: true as const },
        hops: [
          { key: dstPathKey, revision: 0, pathOnly: true as const },
          { key: subPathKey, revision: 0, pathOnly: true as const },
          { key: dstReprKey, revision: 0 },
          { key: subReprKey, revision: 0 },
        ],
        rightsMetadataHash: pdmMetaHash,
        backfilled: true as const,
      }
      const snapId = await ctx.db.insert('learnSourceSnapshots', {
        userId: identity.tokenIdentifier, sourceIdentityId: idRow, learningVoidId, blueprintRevisionId,
        revision: 1, recordRevision: 2, status: 'evaluated', effectiveStatus: 'evaluated',
        contentHash: h1, publicLocator: 'https://a3-alias-dest.example.org/', privateLocator: aliasDestUrl,
        contentType: 'text/html', rightsStatus: 'permitted', rightsProvenance: 'html_license',
        rightsPolicyVersion: 'learn-v2.rights.v2', fetchPolicyVersion: 'learn-v2.fetch.v2',
        conflictStatus: 'clear',
        publicAccess: aliasPublicAccess,
        publicRightsKey: dstReprKey,
        publicRightsRevision: 0,
        hasRedirectHops: true,
        createdAt: now + 12_000,
        updatedAt: now + 12_000,
      })
      await syncSnapshotRightsKeys(ctx, {
        userId: identity.tokenIdentifier,
        sourceSnapshotId: snapId,
        publicAccess: aliasPublicAccess,
        primaryRightsKey: dstReprKey,
        rightsStatus: 'permitted',
        now: now + 12_000,
      })
      return snapId
    })
    const jobsBeforeAlias = await countInvalidationJobs()
    await t.mutation(internal.learnPhaseGSearch.storeVerifiedSharedPublicSource, {
      canonicalUrl: oldAliasUrl,
      publicLocator: oldAliasUrl,
      title: 'Old Alias Canonical',
      attribution: 'Publisher (CC0-1.0)',
      license: 'CC0-1.0',
      licenseUrl: cc0Url,
      rightsProvenance: 'html_license',
      rightsPolicyVersion: 'learn-v2.rights.v2',
      contentHash: h1,
      contentType: 'text/html',
      verifiedExcerpt: 'Old alias CC0 excerpt.',
      fetch: { observationVersion: await latestObs(), urls: [oldAliasUrl] },
      nowMs: now + 12_100,
    })
    expect(await countInvalidationJobs()).toBeGreaterThan(jobsBeforeAlias)
    await t.finishAllScheduledFunctions(vi.runAllTimers, 600)
    expect(await t.run(ctx => ctx.db.get(aliasSnapId))).toMatchObject({
      rightsStatus: 'prohibited',
      effectiveStatus: 'unavailable',
    })

    //    (b) Percent-encoded redirected backfilled snapshot (`%6Danual-redir` -> `dest/target`) on the 528-identity origin
    const encRedirSubmitted = `${multiOwnerOrigin}%6Danual-redir`
    const encRedirCanonical = `${multiOwnerOrigin}manual-redir`
    const encRedirDest = 'https://a3-enc-dest.example.org/target'
    const encRedirSnapId = await t.run(async (ctx) => {
      const idRow = await ctx.db.insert('learnSourceIdentities', {
        userId: identity.tokenIdentifier, learningVoidId, origin: 'user_url',
        externalKey: 'a3-enc-redir', canonicalUrl: encRedirSubmitted,
        publicLocator: multiOwnerOrigin, privateLocator: encRedirSubmitted,
      })
      return await ctx.db.insert('learnSourceSnapshots', {
        userId: identity.tokenIdentifier, sourceIdentityId: idRow, learningVoidId, blueprintRevisionId,
        revision: 1, recordRevision: 2, status: 'evaluated', effectiveStatus: 'evaluated',
        contentHash: h1, publicLocator: 'https://a3-enc-dest.example.org/', privateLocator: encRedirDest,
        contentType: 'text/html', rightsStatus: 'permitted', rightsProvenance: 'html_license',
        rightsPolicyVersion: 'learn-v2.rights.v2', fetchPolicyVersion: 'learn-v2.fetch.v2',
        conflictStatus: 'clear', createdAt: now + 12_200, updatedAt: now + 12_200,
      })
    })
    await t.mutation(internal.learnPhaseGSearch.backfillPhaseGSourceProvenance, {})
    await t.finishAllScheduledFunctions(vi.runAllTimers)
    const jobsBeforeEncRedir = await countInvalidationJobs()
    await t.mutation(internal.learnPhaseGSearch.storeVerifiedSharedPublicSource, {
      canonicalUrl: encRedirCanonical,
      publicLocator: encRedirCanonical,
      title: 'Canonical Enc Redir',
      attribution: 'Publisher (CC0-1.0)',
      license: 'CC0-1.0',
      licenseUrl: cc0Url,
      rightsProvenance: 'html_license',
      rightsPolicyVersion: 'learn-v2.rights.v2',
      contentHash: h1,
      contentType: 'text/html',
      verifiedExcerpt: 'Canonical encoded redirect excerpt.',
      fetch: { observationVersion: await latestObs(), urls: [encRedirCanonical] },
      nowMs: now + 12_300,
    })
    expect(await countInvalidationJobs()).toBeGreaterThan(jobsBeforeEncRedir)
    await t.finishAllScheduledFunctions(vi.runAllTimers, 600)
    expect(await t.run(ctx => ctx.db.get(encRedirSnapId))).toMatchObject({
      rightsStatus: 'prohibited',
      effectiveStatus: 'unavailable',
    })

    //    (c) Legacy non-canonical percent-encoded shared cache row on the 520-path origin
    const legacyEncCacheId = await t.run(ctx => ctx.db.insert('phaseGSharedPublicSources', {
      storageVersion: 'learn-v2.phase-g-storage.v1',
      canonicalUrl: `${manyPathOrigin}%6Danual`,
      publicLocator: manyPathOrigin,
      title: 'Legacy Encoded Cache Row',
      attribution: 'Publisher',
      license: 'CC0-1.0',
      licenseUrl: cc0Url,
      rightsStatus: 'permitted',
      rightsProvenance: 'html_license',
      contentHash: h1,
      contentType: 'text/html',
      verifiedExcerpt: 'STALE_A3_LEGACY_ENC_CACHE',
      topicTokens: ['manual'],
      searchText: 'Legacy Encoded Cache Row',
      verifiedAt: now - 5_000,
      expiresAt: now + 86_400_000,
    }))
    const jobsBeforeCache = await countInvalidationJobs()
    await t.mutation(internal.learnPhaseGSearch.storeVerifiedSharedPublicSource, {
      canonicalUrl: `${manyPathOrigin}manual`,
      publicLocator: `${manyPathOrigin}manual`,
      title: 'Canonical Manual',
      attribution: 'Publisher (CC0-1.0)',
      license: 'CC0-1.0',
      licenseUrl: cc0Url,
      rightsProvenance: 'html_license',
      rightsPolicyVersion: 'learn-v2.rights.v2',
      contentHash: h1,
      contentType: 'text/html',
      verifiedExcerpt: 'Fresh canonical manual excerpt.',
      fetch: { observationVersion: await latestObs(), urls: [`${manyPathOrigin}manual`] },
      nowMs: now + 12_400,
    })
    expect(await countInvalidationJobs()).toBeGreaterThan(jobsBeforeCache)
    await t.finishAllScheduledFunctions(vi.runAllTimers, 600)
    expect(await t.run(ctx => ctx.db.get(legacyEncCacheId))).toBeNull()

    //    (d) Unsorted query-parameter redirect-hop mismatch (`view?b=2&a=1` -> `dest/view`) on the 528-identity origin
    const unsortedQuerySubmitted = `${multiOwnerOrigin}view?b=2&a=1`
    const sortedQueryCanonical = `${multiOwnerOrigin}view?a=1&b=2`
    const queryDestUrl = 'https://a3-query-dest.example.org/view'
    const queryRedirSnapId = await t.run(async (ctx) => {
      const subPathKey = (await sourceRightsKey(unsortedQuerySubmitted))!
      const subReprKey = (await sourceRepresentationRightsKey(unsortedQuerySubmitted))!
      const dstPathKey = (await sourceRightsKey(queryDestUrl))!
      const dstReprKey = (await sourceRepresentationRightsKey(queryDestUrl))!
      const idRow = await ctx.db.insert('learnSourceIdentities', {
        userId: identity.tokenIdentifier, learningVoidId, origin: 'user_url',
        externalKey: 'a3-unsorted-query', canonicalUrl: unsortedQuerySubmitted,
        publicLocator: multiOwnerOrigin, privateLocator: unsortedQuerySubmitted,
      })
      const queryPublicAccess = {
        submitted: { key: subPathKey, revision: 0, pathOnly: true as const },
        fetched: { key: dstPathKey, revision: 0, pathOnly: true as const },
        hops: [
          { key: dstPathKey, revision: 0, pathOnly: true as const },
          { key: subPathKey, revision: 0, pathOnly: true as const },
          { key: dstReprKey, revision: 0 },
          { key: subReprKey, revision: 0 },
        ],
        rightsMetadataHash: pdmMetaHash,
        backfilled: true as const,
      }
      const snapId = await ctx.db.insert('learnSourceSnapshots', {
        userId: identity.tokenIdentifier, sourceIdentityId: idRow, learningVoidId, blueprintRevisionId,
        revision: 1, recordRevision: 2, status: 'evaluated', effectiveStatus: 'evaluated',
        contentHash: h1, publicLocator: 'https://a3-query-dest.example.org/', privateLocator: queryDestUrl,
        contentType: 'text/html', rightsStatus: 'permitted', rightsProvenance: 'html_license',
        rightsPolicyVersion: 'learn-v2.rights.v2', fetchPolicyVersion: 'learn-v2.fetch.v2',
        conflictStatus: 'clear',
        publicAccess: queryPublicAccess,
        publicRightsKey: dstReprKey,
        publicRightsRevision: 0,
        hasRedirectHops: true,
        createdAt: now + 12_500,
        updatedAt: now + 12_500,
      })
      await syncSnapshotRightsKeys(ctx, {
        userId: identity.tokenIdentifier,
        sourceSnapshotId: snapId,
        publicAccess: queryPublicAccess,
        primaryRightsKey: dstReprKey,
        rightsStatus: 'permitted',
        now: now + 12_500,
      })
      return snapId
    })
    const jobsBeforeQueryRedir = await countInvalidationJobs()
    await t.mutation(internal.learnPhaseGSearch.storeVerifiedSharedPublicSource, {
      canonicalUrl: sortedQueryCanonical,
      publicLocator: sortedQueryCanonical,
      title: 'Sorted Query Canonical',
      attribution: 'Publisher (CC0-1.0)',
      license: 'CC0-1.0',
      licenseUrl: cc0Url,
      rightsProvenance: 'html_license',
      rightsPolicyVersion: 'learn-v2.rights.v2',
      contentHash: h1,
      contentType: 'text/html',
      verifiedExcerpt: 'Sorted query CC0 excerpt.',
      fetch: { observationVersion: await latestObs(), urls: [sortedQueryCanonical] },
      nowMs: now + 12_600,
    })
    expect(await countInvalidationJobs()).toBeGreaterThan(jobsBeforeQueryRedir)
    await t.finishAllScheduledFunctions(vi.runAllTimers, 600)
    expect(await t.run(ctx => ctx.db.get(queryRedirSnapId))).toMatchObject({
      rightsStatus: 'prohibited',
      effectiveStatus: 'unavailable',
    })
  }, 60_000)

  test('#866 A3a: 660 fully admitted same-origin identities including 135 percent-encoded directory neighbors schedule EXACTLY 0 cleanup jobs across 3 unrelated observations', async () => {
    vi.useFakeTimers()
    vi.stubEnv('LEARN_V2_ENABLED', 'true')
    phaseGFlags.enabled = true
    const setupResult = await setup()
    const { t, learningVoidId, blueprintRevisionId } = setupResult
    const now = Date.now()
    const origin = 'https://a3a-encoded-neighbors.example.org/'
    const h1 = 'a'.repeat(64)
    const cc0Url = 'https://creativecommons.org/publicdomain/zero/1.0/'
    const cc0MetaHash = await sourceRightsMetadataKey({
      rightsProvenance: 'html_license',
      license: 'CC0-1.0',
      licenseUrl: cc0Url,
      rightsPolicyVersion: 'learn-v2.rights.v2',
    })
    const contentKey1 = await sourceContentKey(h1)

    // Seed 660 fully admitted same-origin identities (525 canonical + 135 percent-encoded directory neighbors > 128!).
    await t.run(async (ctx) => {
      for (let i = 0; i < 660; i++) {
        const isEncoded = i < 135
        const rawUrl = isEncoded
          ? `${origin}%61-encoded-neighbor-${String(i).padStart(3, '0')}`
          : `${origin}canonical-neighbor-${String(i).padStart(3, '0')}`
        const canonicalDocUrl = isEncoded
          ? `${origin}a-encoded-neighbor-${String(i).padStart(3, '0')}`
          : rawUrl
        const pathKey = (await sourceRightsKey(canonicalDocUrl))!
        const reprKey = (await sourceRepresentationRightsKey(canonicalDocUrl))!
        const grants = [
          { key: pathKey, revision: 0, pathOnly: true as const },
          { key: reprKey, revision: 0 },
        ]
        await ctx.db.insert('phaseGSharedPublicSources', {
          storageVersion: 'learn-v2.phase-g-storage.v1',
          canonicalUrl: canonicalDocUrl,
          normalizedPathKey: pathKey,
          publicLocator: canonicalDocUrl,
          title: `Neighbor ${i}`,
          attribution: 'Publisher (CC0-1.0)',
          license: 'CC0-1.0',
          licenseUrl: cc0Url,
          rightsStatus: 'permitted',
          rightsProvenance: 'html_license',
          rightsRevision: 0,
          rightsMetadataHash: cc0MetaHash,
          rightsGrants: grants,
          hasRedirectHops: true,
          contentHash: h1,
          contentType: 'text/html',
          verifiedExcerpt: `Neighbor excerpt ${i}`,
          topicTokens: ['neighbor'],
          searchText: `Neighbor ${i}`,
          verifiedAt: now,
          expiresAt: now + 86_400_000,
        })
        const idRow = await ctx.db.insert('learnSourceIdentities', {
          userId: identity.tokenIdentifier,
          learningVoidId,
          origin: 'user_url',
          externalKey: `a3a-n-${i}`,
          canonicalUrl: rawUrl,
          publicLocator: origin,
          privateLocator: canonicalDocUrl,
        })
        const publicAccess = {
          submitted: { key: pathKey, revision: 0, pathOnly: true as const },
          fetched: { key: pathKey, revision: 0, pathOnly: true as const },
          hops: grants,
          rightsMetadataHash: cc0MetaHash,
        }
        const snapId = await ctx.db.insert('learnSourceSnapshots', {
          userId: identity.tokenIdentifier,
          sourceIdentityId: idRow,
          learningVoidId,
          blueprintRevisionId,
          revision: 1,
          recordRevision: 2,
          status: 'evaluated',
          effectiveStatus: 'evaluated',
          contentHash: h1,
          publicLocator: origin,
          privateLocator: canonicalDocUrl,
          contentType: 'text/html',
          rightsStatus: 'permitted',
          rightsProvenance: 'html_license',
          rightsPolicyVersion: 'learn-v2.rights.v2',
          fetchPolicyVersion: 'learn-v2.fetch.v2',
          conflictStatus: 'clear',
          publicAccess,
          publicRightsKey: reprKey,
          publicRightsRevision: 0,
          hasRedirectHops: true,
          createdAt: now + i,
          updatedAt: now + i,
        })
        await syncSnapshotRightsKeys(ctx, {
          userId: identity.tokenIdentifier,
          sourceSnapshotId: snapId,
          publicAccess,
          primaryRightsKey: reprKey,
          rightsStatus: 'permitted',
          now: now + i,
        })
      }
      // Also seed an authority root pair with normalizedPathKey: 'authority' to confirm zero saturation.
      const samplePathKey = (await sourceRightsKey(`${origin}canonical-neighbor-200`))!
      const sampleReprKey = (await sourceRepresentationRightsKey(`${origin}canonical-neighbor-200`))!
      await ctx.db.insert('phaseGSharedPublicSources', {
        storageVersion: 'learn-v2.phase-g-storage.v1',
        canonicalUrl: sampleReprKey,
        normalizedPathKey: 'authority',
        authorityPathKey: samplePathKey,
        publicLocator: '', title: '', attribution: '',
        rightsStatus: 'permitted', rightsProvenance: 'html_license', rightsRevision: 0, observationVersion: 1,
        rightsMetadataHash: cc0MetaHash, contentHash: contentKey1, contentType: 'text/html',
        verifiedExcerpt: '', topicTokens: [], searchText: '',
        verifiedAt: now, expiresAt: Number.MAX_SAFE_INTEGER,
      })
    })

    const countInvalidationJobs = async () =>
      (await t.run(ctx => ctx.db.system.query('_scheduled_functions').collect()))
        .filter(j => j.name === 'learnPhaseGSearch:invalidateSharedPublicSourceRights').length
    const latestObs = async () =>
      (await t.run(ctx => ctx.db.query('phaseGSharedPublicSources').withIndex('by_observationVersion').order('desc').first()))?.observationVersion ?? 0

    for (let attempt = 0; attempt < 3; attempt++) {
      const obsUrl = `${origin}unrelated-observation-${attempt}`
      const stored = await t.mutation(internal.learnPhaseGSearch.storeVerifiedSharedPublicSource, {
        canonicalUrl: obsUrl,
        publicLocator: obsUrl,
        title: `Unrelated ${attempt}`,
        attribution: 'Publisher (CC0-1.0)',
        license: 'CC0-1.0',
        licenseUrl: cc0Url,
        rightsProvenance: 'html_license',
        rightsPolicyVersion: 'learn-v2.rights.v2',
        contentHash: 'b'.repeat(64),
        contentType: 'text/html',
        verifiedExcerpt: `Unrelated excerpt ${attempt}`,
        fetch: { observationVersion: await latestObs(), urls: [obsUrl] },
        nowMs: now + 5_000 + attempt * 100,
      })
      expect(stored.kind).toMatch(/stored|updated/u)
      expect(await countInvalidationJobs(), `unrelated observation #${attempt + 1}`).toBe(0)
    }
  }, 30_000)

  test('#866 A3b: mid-segment (/ma%6Eual) and deep (/a/b/c/d/%6Danual) aliases plus pinned intermediate-hop license mismatch schedule cleanup and physically remove stale bytes', async () => {
    vi.useFakeTimers()
    vi.stubEnv('LEARN_V2_ENABLED', 'true')
    phaseGFlags.enabled = true
    const setupResult = await setup()
    const { t, owner, learningVoidId, blueprintRevisionId } = setupResult
    const now = Date.now()
    const origin = 'https://a3b-encoded-aliases.example.org/'
    const h1 = 'c'.repeat(64)
    const cc0Url = 'https://creativecommons.org/publicdomain/zero/1.0/'
    const pdmUrl = 'https://creativecommons.org/publicdomain/mark/1.0/'
    const cc0MetaHash = await sourceRightsMetadataKey({
      rightsProvenance: 'html_license',
      license: 'CC0-1.0',
      licenseUrl: cc0Url,
      rightsPolicyVersion: 'learn-v2.rights.v2',
    })
    const pdmMetaHash = await sourceRightsMetadataKey({
      rightsProvenance: 'html_license',
      license: 'PDM-1.0',
      licenseUrl: pdmUrl,
      rightsPolicyVersion: 'learn-v2.rights.v2',
    })

    const countInvalidationJobs = async () =>
      (await t.run(ctx => ctx.db.system.query('_scheduled_functions').collect()))
        .filter(j => j.name === 'learnPhaseGSearch:invalidateSharedPublicSourceRights').length
    const latestObs = async () =>
      (await t.run(ctx => ctx.db.query('phaseGSharedPublicSources').withIndex('by_observationVersion').order('desc').first()))?.observationVersion ?? 0

    for (const [label, encodedPath, canonicalPath] of [
      ['mid-segment', `${origin}ma%6Eual`, `${origin}manual`],
      ['deep-segment', `${origin}a/b/c/d/%6Danual`, `${origin}a/b/c/d/manual`],
    ] as const) {
      // (a) Legacy encoded shared-cache row (backfilled with normalizedPathKey!)
      const cacheId = await t.run(ctx => ctx.db.insert('phaseGSharedPublicSources', {
        storageVersion: 'learn-v2.phase-g-storage.v1',
        canonicalUrl: encodedPath,
        publicLocator: origin,
        title: `Legacy ${label} cache`,
        attribution: 'Publisher',
        license: 'CC0-1.0',
        licenseUrl: cc0Url,
        rightsStatus: 'permitted',
        rightsProvenance: 'html_license',
        contentHash: h1,
        contentType: 'text/html',
        verifiedExcerpt: `STALE_CACHE_${label}`,
        topicTokens: ['manual'],
        searchText: `Legacy ${label}`,
        verifiedAt: now - 5_000,
        expiresAt: now + 86_400_000,
      }))

      // (b) Redirected backfilled snapshot (`encodedPath -> dest/backfilled`)
      const backfilledDest = `https://a3b-dest.example.org/${label}-backfilled`
      const backfilledSnapId = await t.run(async (ctx) => {
        const idRow = await ctx.db.insert('learnSourceIdentities', {
          userId: identity.tokenIdentifier, learningVoidId, origin: 'user_url',
          externalKey: `a3b-bf-${label}`, canonicalUrl: encodedPath,
          publicLocator: origin, privateLocator: encodedPath,
        })
        const snapId = await ctx.db.insert('learnSourceSnapshots', {
          userId: identity.tokenIdentifier, sourceIdentityId: idRow, learningVoidId, blueprintRevisionId,
          revision: 1, recordRevision: 2, status: 'evaluated', effectiveStatus: 'evaluated',
          contentHash: h1, publicLocator: 'https://a3b-dest.example.org/', privateLocator: backfilledDest,
          contentType: 'text/html', rightsStatus: 'permitted', rightsProvenance: 'html_license',
          rightsPolicyVersion: 'learn-v2.rights.v2', fetchPolicyVersion: 'learn-v2.fetch.v2',
          conflictStatus: 'clear', createdAt: now + 10, updatedAt: now + 10,
        })
        await ctx.db.insert('learnSourceExcerpts', {
          userId: identity.tokenIdentifier, sourceSnapshotId: snapId,
          locator: 'https://a3b-dest.example.org/', privateLocator: backfilledDest,
          excerpt: `STALE_BACKFILLED_${label}`, rightsStatus: 'permitted',
          trustClassification: 'untrusted_source_data',
        })
        return snapId
      })
      // Run backfill so BOTH legacy cache row (normalizedPathKey) and backfilled snapshot (phaseGSnapshotRightsKeys) are indexed!
      await t.mutation(internal.learnPhaseGSearch.backfillPhaseGSourceProvenance, {})
      await t.finishAllScheduledFunctions(vi.runAllTimers)
      expect((await t.run(ctx => ctx.db.get(cacheId)))?.normalizedPathKey).toBe((await sourceRightsKey(canonicalPath))!)

      // (c) Rollback-pinned redirect snapshot (`encodedPath -> dest/rollback-pin`, PDM vs CC0)
      const rollbackDest = `https://a3b-dest.example.org/${label}-rollback-pin`
      const rollbackSnapId = await t.run(async (ctx) => {
        const subPathKey = (await sourceRightsKey(encodedPath))!
        const subReprKey = (await sourceRepresentationRightsKey(encodedPath))!
        const dstPathKey = (await sourceRightsKey(rollbackDest))!
        const dstReprKey = (await sourceRepresentationRightsKey(rollbackDest))!
        const idRow = await ctx.db.insert('learnSourceIdentities', {
          userId: identity.tokenIdentifier, learningVoidId, origin: 'user_url',
          externalKey: `a3b-rb-${label}`, canonicalUrl: encodedPath,
          publicLocator: origin, privateLocator: encodedPath,
        })
        const publicAccess = {
          submitted: { key: subPathKey, revision: 0, pathOnly: true as const },
          fetched: { key: dstPathKey, revision: 0, pathOnly: true as const },
          hops: [
            { key: dstPathKey, revision: 0, pathOnly: true as const },
            { key: subPathKey, revision: 0, pathOnly: true as const },
            { key: dstReprKey, revision: 0 },
            { key: subReprKey, revision: 0 },
          ],
          rightsMetadataHash: pdmMetaHash,
          backfilled: true as const,
        }
        const snapId = await ctx.db.insert('learnSourceSnapshots', {
          userId: identity.tokenIdentifier, sourceIdentityId: idRow, learningVoidId, blueprintRevisionId,
          revision: 1, recordRevision: 2, status: 'evaluated', effectiveStatus: 'evaluated',
          contentHash: h1, publicLocator: 'https://a3b-dest.example.org/', privateLocator: rollbackDest,
          contentType: 'text/html', rightsStatus: 'permitted', rightsProvenance: 'html_license',
          rightsPolicyVersion: 'learn-v2.rights.v2', fetchPolicyVersion: 'learn-v2.fetch.v2',
          conflictStatus: 'clear', publicAccess, publicRightsKey: dstReprKey, publicRightsRevision: 0,
          hasRedirectHops: true, createdAt: now + 20, updatedAt: now + 20,
        })
        await syncSnapshotRightsKeys(ctx, {
          userId: identity.tokenIdentifier, sourceSnapshotId: snapId, publicAccess,
          primaryRightsKey: dstReprKey, rightsStatus: 'permitted', now: now + 20,
        })
        await ctx.db.insert('learnSourceExcerpts', {
          userId: identity.tokenIdentifier, sourceSnapshotId: snapId,
          locator: 'https://a3b-dest.example.org/', privateLocator: rollbackDest,
          excerpt: `STALE_ROLLBACK_${label}`, rightsStatus: 'permitted',
          trustClassification: 'untrusted_source_data', publicRightsTracked: true,
        })
        return snapId
      })

      // (d) Pinned 3-hop intermediate-hop license mismatch (`/from -> encodedPath -> /final`, PDM vs CC0)
      const fromUrl = `https://a3b-from.example.org/${label}-start`
      const finalUrl = `https://a3b-final.example.org/${label}-end`
      const midHopSnapId = await t.run(async (ctx) => {
        const fromPathKey = (await sourceRightsKey(fromUrl))!
        const fromReprKey = (await sourceRepresentationRightsKey(fromUrl))!
        const midPathKey = (await sourceRightsKey(encodedPath))!
        const midReprKey = (await sourceRepresentationRightsKey(encodedPath))!
        const finPathKey = (await sourceRightsKey(finalUrl))!
        const finReprKey = (await sourceRepresentationRightsKey(finalUrl))!
        const idRow = await ctx.db.insert('learnSourceIdentities', {
          userId: identity.tokenIdentifier, learningVoidId, origin: 'user_url',
          externalKey: `a3b-mid-${label}`, canonicalUrl: fromUrl,
          publicLocator: 'https://a3b-from.example.org/', privateLocator: fromUrl,
        })
        const publicAccess = {
          submitted: { key: fromPathKey, revision: 0, pathOnly: true as const },
          fetched: { key: finPathKey, revision: 0, pathOnly: true as const },
          hops: [
            { key: finPathKey, revision: 0, pathOnly: true as const },
            { key: fromPathKey, revision: 0, pathOnly: true as const },
            { key: midPathKey, revision: 0, pathOnly: true as const },
            { key: finReprKey, revision: 0 },
            { key: fromReprKey, revision: 0 },
            { key: midReprKey, revision: 0 },
          ],
          rightsMetadataHash: pdmMetaHash,
        }
        const snapId = await ctx.db.insert('learnSourceSnapshots', {
          userId: identity.tokenIdentifier, sourceIdentityId: idRow, learningVoidId, blueprintRevisionId,
          revision: 1, recordRevision: 2, status: 'evaluated', effectiveStatus: 'evaluated',
          contentHash: h1, publicLocator: 'https://a3b-final.example.org/', privateLocator: finalUrl,
          contentType: 'text/html', rightsStatus: 'permitted', rightsProvenance: 'html_license',
          rightsPolicyVersion: 'learn-v2.rights.v2', fetchPolicyVersion: 'learn-v2.fetch.v2',
          conflictStatus: 'clear', publicAccess, publicRightsKey: finReprKey, publicRightsRevision: 0,
          hasRedirectHops: true, createdAt: now + 30, updatedAt: now + 30,
        })
        await syncSnapshotRightsKeys(ctx, {
          userId: identity.tokenIdentifier, sourceSnapshotId: snapId, publicAccess,
          primaryRightsKey: finReprKey, rightsStatus: 'permitted', now: now + 30,
        })
        await ctx.db.insert('learnSourceExcerpts', {
          userId: identity.tokenIdentifier, sourceSnapshotId: snapId,
          locator: 'https://a3b-final.example.org/', privateLocator: finalUrl,
          excerpt: `STALE_MIDHOP_${label}`, rightsStatus: 'permitted',
          trustClassification: 'untrusted_source_data', publicRightsTracked: true,
        })
        return snapId
      })

      // Observe canonicalPath with CC0-1.0 (same contentHash h1, DIFFERENT license vs PDM & legacy alias cache!).
      const jobsBefore = await countInvalidationJobs()
      await t.mutation(internal.learnPhaseGSearch.storeVerifiedSharedPublicSource, {
        canonicalUrl: canonicalPath,
        publicLocator: canonicalPath,
        title: `Canonical ${label}`,
        attribution: 'Publisher (CC0-1.0)',
        license: 'CC0-1.0',
        licenseUrl: cc0Url,
        rightsProvenance: 'html_license',
        rightsPolicyVersion: 'learn-v2.rights.v2',
        contentHash: h1,
        contentType: 'text/html',
        verifiedExcerpt: `Fresh canonical ${label} excerpt`,
        fetch: { observationVersion: await latestObs(), urls: [canonicalPath] },
        nowMs: now + 1_000,
      })
      expect(await countInvalidationJobs(), `${label} cleanup scheduled`).toBeGreaterThan(jobsBefore)
      await t.finishAllScheduledFunctions(vi.runAllTimers, 600)

      // Legacy cache row deleted AND all 3 owner snapshots + excerpts physically purged!
      expect(await t.run(ctx => ctx.db.get(cacheId)), `${label} legacy cache deleted`).toBeNull()
      for (const [subTag, snapId] of [
        ['backfilled', backfilledSnapId],
        ['rollback-pin', rollbackSnapId],
        ['mid-hop', midHopSnapId],
      ] as const) {
        const snap = await t.run(ctx => ctx.db.get(snapId))
        expect(snap, `${label} ${subTag} snapshot purged`).toMatchObject({
          rightsStatus: 'prohibited',
          effectiveStatus: 'unavailable',
        })
        expect(snap?.evidencePurgedAt, `${label} ${subTag} evidencePurgedAt`).toBeDefined()
        const excerpts = await t.run(ctx => ctx.db.query('learnSourceExcerpts')
          .withIndex('by_userId_and_sourceSnapshotId', q => q.eq('userId', identity.tokenIdentifier).eq('sourceSnapshotId', snapId))
          .collect())
        expect(excerpts.every(e => e.excerpt === undefined && e.privateLocator === undefined), `${label} ${subTag} bytes purged`).toBe(true)
        const remainingKeys = await t.run(ctx => ctx.db.query('phaseGSnapshotRightsKeys')
          .withIndex('by_sourceSnapshotId', q => q.eq('sourceSnapshotId', snapId))
          .collect())
        expect(remainingKeys, `${label} ${subTag} rights keys removed`).toEqual([])
      }
      // Also confirm owner getSource stays suppressed.
      expect((await owner.query(api.learnV2Sources.getSource, { sourceSnapshotId: midHopSnapId }))?.contentHash).toBeUndefined()
      expect(cc0MetaHash).not.toBe(pdmMetaHash)
    }
  }, 30_000)

  test('#866 A1: dispatched publisher_safe_fetch permit rollback, pre-enablement ordinary lease rollback, and real 3-hop safeFetchSource (/from -> /%6Danual -> /final) pin every hop and suppress/purge on /manual withdrawal', async () => {
    vi.useFakeTimers()
    vi.stubEnv('LEARN_V2_ENABLED', 'true')
    const setupResult = await setup()
    const { t, owner, learningVoidId } = setupResult
    const now = Date.now()
    const cc0Url = 'https://creativecommons.org/publicdomain/zero/1.0/'
    const h1 = 'd'.repeat(64)

    // Owner B will hold the dispatched publisher_safe_fetch permit.
    const ownerBIdentity = { tokenIdentifier: 'https://auth.example.com|a1-owner-b', name: 'A1 Owner B' }
    const ownerB = t.withIdentity(ownerBIdentity)
    await ownerB.mutation(api.users.upsertUser, {})
    await t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: ownerBIdentity.tokenIdentifier, enabled: true })
    const folderB = await ownerB.mutation(api.folders.createFolder, { name: 'A1 Folder B' })
    const voidB = await t.run(ctx => ctx.db.insert('learningVoids', {
      userId: ownerBIdentity.tokenIdentifier, folderId: folderB, title: 'A1 Void B', status: 'draft', revision: 1, createdAt: 1, updatedAt: 1,
    }))
    const bpRevB = await t.run(async (ctx) => {
      const bp = await ctx.db.insert('learnBlueprints', { userId: ownerBIdentity.tokenIdentifier, learningVoidId: voidB, revision: 1, createdAt: 1 })
      return await ctx.db.insert('learnBlueprintRevisions', { userId: ownerBIdentity.tokenIdentifier, blueprintId: bp, learningVoidId: voidB, revision: 1, recordRevision: 1, status: 'draft', createdAt: 1, updatedAt: 1 })
    })

    const makeStream = (statusCode: number, headers: Record<string, string> = {}, body = '') =>
      Object.assign(Readable.from(body ? [Buffer.from(body)] : []), { statusCode, headers, complete: true })

    // Part 1: Pre-enablement ordinary lease acquired while Phase G is OFF!
    phaseGFlags.enabled = false
    const preFromUrl = 'https://a1-pre.example.org/from'
    const preMidEncodedUrl = 'https://a1-pre.example.org/%6Danual'
    const preMidCanonicalUrl = 'https://a1-pre.example.org/manual'
    const preFinalUrl = 'https://a1-pre.example.org/final'
    const preReg = await register(setupResult, 'a1-pre-reg', preFromUrl)
    const preAdm = await t.mutation(internal.learnV2Sources.replayOrAcquireFetch, {
      tokenIdentifier: identity.tokenIdentifier,
      sourceSnapshotId: preReg.sourceSnapshotId,
      expectedRevision: 1,
      idempotencyKey: 'a1-pre-fetch',
    })
    if (preAdm.kind !== 'acquired') throw new Error('Expected pre-enablement ordinary lease')
    expect((await t.run(ctx => ctx.db.get(preAdm.leaseId)))?.observationVersion).toBeUndefined()

    // Phase G enables (running backfill/admission, which stamps pre-enablement ordinary leases!)
    // AND dispatches a publisher_safe_fetch permit for Owner B!
    phaseGFlags.enabled = true
    const monthDate = new Date(now)
    const monthKey = `${monthDate.getUTCFullYear()}-${String(monthDate.getUTCMonth() + 1).padStart(2, '0')}`
    await t.mutation(internal.learnPhaseGSearch.upsertApprovedProviderProfile, {
      provider: 'publisher_safe_fetch',
      providerAccountKey: 'keyless-approved',
      profileVersion: `publisher_safe_fetch-${monthKey}-v1`,
      approvalStatus: 'approved',
      approvedBy: 'owner-operator',
      billingMode: 'free',
      windowKind: 'utc_month',
      windowStartsAt: Date.UTC(monthDate.getUTCFullYear(), monthDate.getUTCMonth(), 1, 0, 0, 0, 0),
      windowEndsAt: Date.UTC(monthDate.getUTCFullYear(), monthDate.getUTCMonth() + 1, 1, 0, 0, 0, 0),
      providerWindowKey: monthKey,
      maxRequestsPerWindow: 100_000,
      maxSpendMicroUsdPerWindow: 0,
      maxChargeMicroUsdPerRequest: 0,
      costHeadroomMicroUsd: 0,
      maxConcurrentDispatches: 8,
      rateLimitRequests: 10_000,
      rateLimitWindowMs: 60_000,
      requireDispatchLease: false,
      enabled: true,
      nowMs: now,
    })
    const permitHex = Buffer.from('a1-publisher-permit-01').toString('hex').padEnd(64, '0').slice(0, 64)
    const reserved = await t.mutation(internal.learnPhaseGSearch.reserveAndSealDispatchPermit, {
      tokenIdentifier: ownerBIdentity.tokenIdentifier,
      teachingScope: {
        kind: 'blueprint',
        learningVoidId: voidB,
        blueprintRevisionId: bpRevB,
        expectedVoidRevision: 1,
        expectedBlueprintRecordRevision: 1,
      },
      provider: 'publisher_safe_fetch',
      discoveryRunKey: `sha256:${permitHex}`,
      idempotencyKeyHash: `sha256:${permitHex}`,
      requestFingerprint: `sha256:${permitHex}`,
      queryFingerprint: `hmac-sha256:${permitHex}`,
      nowMs: now + 10,
    }) as { kind: string, reservationId: Id<'phaseGSearchReservations'>, permitToken: string, revision: number }
    expect(reserved.kind).toBe('admitted')
    const dispatched = await t.mutation(internal.learnPhaseGSearch.markPermitDispatched, {
      tokenIdentifier: ownerBIdentity.tokenIdentifier,
      reservationId: reserved.reservationId,
      permitToken: reserved.permitToken,
      expectedRevision: reserved.revision,
      publisherUrl: preMidCanonicalUrl,
      nowMs: now + 20,
    }) as { kind: string, revision: number }
    expect(dispatched.kind).toBe('dispatched')

    // Confirm BOTH pre-enablement ordinary lease got negative sentinel AND singleton permit bridge row exists!
    const stampedPreLease = await t.run(ctx => ctx.db.get(preAdm.leaseId))
    expect(stampedPreLease?.observationVersion).toBeLessThan(0)
    const bridgeLeases = await t.run(async ctx =>
      (await ctx.db.query('learnSourceFetchLeases').collect()).filter(l => l.permitBridge === true))
    expect(bridgeLeases).toHaveLength(1)

    // Phase G ROLLS BACK (`true -> false`)!
    phaseGFlags.enabled = false

    // Part 1b: Pre-enablement ordinary lease commits 3-hop redirect `/from -> /%6Danual -> /final` AFTER rollback!
    const preCommit = await t.mutation(internal.learnV2Sources.commitFetchResult, {
      tokenIdentifier: identity.tokenIdentifier,
      sourceSnapshotId: preReg.sourceSnapshotId,
      expectedRevision: 1,
      idempotencyKey: 'a1-pre-fetch',
      leaseId: preAdm.leaseId,
      leaseToken: preAdm.leaseToken,
      requestFingerprint: preAdm.requestFingerprint,
      result: {
        kind: 'success',
        finalUrl: preFinalUrl,
        observedUrls: [preFromUrl, preMidEncodedUrl, preFinalUrl],
        publicLocator: preFinalUrl,
        license: 'CC0-1.0',
        licenseUrl: cc0Url,
        contentHash: h1,
        contentType: 'text/html',
        wireBytes: 256,
        decodedBytes: 256,
        excerpt: 'PRE_ENABLEMENT_3HOP_SECRET',
        trustClassification: 'untrusted_source_data',
        rightsStatus: 'permitted',
        rightsProvenance: 'html_license',
        rightsPolicyVersion: 'learn-v2.rights.v2',
        fetchPolicyVersion: 'learn-v2.fetch.v2',
      },
    })
    expect(preCommit.status).toBe('fetched')
    const preSnapRow = await t.run(ctx => ctx.db.get(preReg.sourceSnapshotId))
    expect(preSnapRow?.publicAccess?.backfilled).toBe(true)
    const preMidPathKey = (await sourceRightsKey(preMidCanonicalUrl))!
    expect(preSnapRow?.publicAccess?.hops?.some(h => h.key === preMidPathKey)).toBe(true)

    // Part 2: Real orchestrateSourceFetch + safeFetchSource 3-hop redirect `/from -> /%6Danual -> /final`
    //         during dispatched publisher_safe_fetch permit rollback!
    const threeHopFrom = 'https://a1-3hop.example.org/from'
    const threeHopMidEncoded = 'https://a1-3hop.example.org/%6Danual'
    const threeHopMidCanonical = 'https://a1-3hop.example.org/manual'
    const threeHopFinal = 'https://a1-3hop.example.org/final'
    const threeHopReg = await register(setupResult, 'a1-3hop-reg', threeHopFrom)
    const actionCtxA = {
      auth: { getUserIdentity: async () => identity },
      runMutation: (ref: Parameters<typeof owner.mutation>[0], fnArgs: Record<string, unknown>) => owner.mutation(ref, fnArgs as never),
    }
    const threeHopRes = await orchestrateSourceFetch(actionCtxA as never, {
      sourceSnapshotId: threeHopReg.sourceSnapshotId,
      expectedRevision: 1,
      idempotencyKey: 'a1-3hop-fetch',
    }, async (requested, options) => {
      const responses = [
        makeStream(404),
        makeStream(302, { location: threeHopMidEncoded }),
        makeStream(404),
        makeStream(302, { location: threeHopFinal }),
        makeStream(404),
        makeStream(200, { 'content-type': 'text/html', link: `<${cc0Url}>; rel="license"` }, '<html><head><title>Final</title></head><body>THREE_HOP_REAL_SECRET</body></html>'),
      ]
      return await safeFetchSource(requested, { ...options, transport: async () => responses.shift() as never })
    })
    expect(threeHopRes).toMatchObject({ status: 'fetched' })
    const threeHopEval = await owner.mutation(api.learnV2Sources.prepareFetchedSourceForReview, {
      sourceSnapshotId: threeHopReg.sourceSnapshotId,
      expectedRevision: threeHopRes.recordRevision as number,
      idempotencyKey: 'a1-3hop-eval',
    })

    // Part 3: Owner A fetches 81 matching + (131 unrelated + 1 encoded-redirected matching + 131 unrelated) snapshots
    //         while Owner B's dispatched publisher_safe_fetch permit remains live within its real 5-minute TTL.
    const bulkTargetUrl = 'https://a1-bulk.example.org/manual'
    const middleEncodedUrl = 'https://a1-middle.example.org/%6Danual'
    const middleCanonicalUrl = 'https://a1-middle.example.org/manual'
    const middleDestUrl = 'https://a1-middle-dest.example.org/handbook'
    let rollbackSeq = 0
    const commitRollbackSuccess = async (tag: string, submitted: string, fetched: string, secret: string) => {
      if (rollbackSeq > 0 && rollbackSeq % 10 === 0) {
        await t.run(async (ctx) => {
          const events = await ctx.db.query('learnSourceFetchRateEvents').collect()
          for (const e of events) await ctx.db.delete(e._id)
        })
      }
      rollbackSeq++
      const reg = await register(setupResult, `a1-rb-reg-${tag}`, submitted)
      const adm = await t.mutation(internal.learnV2Sources.replayOrAcquireFetch, {
        tokenIdentifier: identity.tokenIdentifier,
        sourceSnapshotId: reg.sourceSnapshotId,
        expectedRevision: 1,
        idempotencyKey: `a1-rb-fetch-${tag}`,
      })
      if (adm.kind !== 'acquired') throw new Error(`Expected acquired for ${tag}, got ${adm.kind}`)
      const committed = await t.mutation(internal.learnV2Sources.commitFetchResult, {
        tokenIdentifier: identity.tokenIdentifier,
        sourceSnapshotId: reg.sourceSnapshotId,
        expectedRevision: 1,
        idempotencyKey: `a1-rb-fetch-${tag}`,
        leaseId: adm.leaseId,
        leaseToken: adm.leaseToken,
        requestFingerprint: adm.requestFingerprint,
        result: {
          kind: 'success',
          finalUrl: fetched,
          observedUrls: submitted === fetched ? [fetched] : [submitted, fetched],
          publicLocator: fetched,
          license: 'CC0-1.0',
          licenseUrl: cc0Url,
          contentHash: h1,
          contentType: 'text/html',
          wireBytes: 128,
          decodedBytes: 128,
          excerpt: secret,
          trustClassification: 'untrusted_source_data',
          rightsStatus: 'permitted',
          rightsProvenance: 'html_license',
          rightsPolicyVersion: 'learn-v2.rights.v2',
          fetchPolicyVersion: 'learn-v2.fetch.v2',
        },
      })
      return { id: reg.sourceSnapshotId, rev: committed.recordRevision }
    }

    const bulkIds: Array<{ id: Id<'learnSourceSnapshots'>, rev: number }> = []
    for (let i = 0; i < 81; i++) {
      bulkIds.push(await commitRollbackSuccess(`bulk-${i}`, bulkTargetUrl, bulkTargetUrl, `BULK_81_SECRET_${i}`))
    }
    for (let i = 0; i < 131; i++) {
      await commitRollbackSuccess(`before-${i}`, `https://a1-unrel-before.example.org/doc-${i}`, `https://a1-unrel-before.example.org/doc-${i}`, `Before ${i}`)
    }
    const middleSnap = await commitRollbackSuccess('middle-enc', middleEncodedUrl, middleDestUrl, 'MIDDLE_131_1_131_SECRET')
    for (let i = 0; i < 131; i++) {
      await commitRollbackSuccess(`after-${i}`, `https://a1-unrel-after.example.org/doc-${i}`, `https://a1-unrel-after.example.org/doc-${i}`, `After ${i}`)
    }
    const allPinned = await t.run(async (ctx) => {
      const rows = await Promise.all([...bulkIds, middleSnap].map(b => ctx.db.get(b.id)))
      return rows.every(r => r?.publicAccess?.backfilled === true && r.publicRightsKey !== undefined)
    })
    expect(allPinned).toBe(true)

    // Verify the singleton permit bridge row NEVER consumes a globalConcurrencyLimit slot (16 real concurrent leases fit!).
    vi.advanceTimersByTime(LEARN_V2_FETCH_ADMISSION_POLICY.rateWindowMs + 1_000)
    const slotLeaseIds: Id<'learnSourceFetchLeases'>[] = []
    await t.run(async (ctx) => {
      const slotNow = Date.now()
      for (let s = 0; s < LEARN_V2_FETCH_ADMISSION_POLICY.globalConcurrencyLimit - 1; s++) {
        slotLeaseIds.push(await ctx.db.insert('learnSourceFetchLeases', {
          userId: `https://auth.example.com|slot-holder-${s}`,
          learningVoidId,
          sourceSnapshotId: bulkIds[s]!.id,
          idempotencyKeyHash: `slot-key-${s}`,
          requestFingerprint: `slot-fp-${s}`,
          leaseToken: `slot-tok-${s}`,
          expiresAt: slotNow + 60_000,
          createdAt: slotNow,
        }))
      }
    })
    const sixteenthReg = await register(setupResult, 'a1-slot-16-reg', 'https://a1-slot.example.org/sixteenth')
    const sixteenthAdm = await t.mutation(internal.learnV2Sources.replayOrAcquireFetch, {
      tokenIdentifier: identity.tokenIdentifier,
      sourceSnapshotId: sixteenthReg.sourceSnapshotId,
      expectedRevision: 1,
      idempotencyKey: 'a1-slot-16-fetch',
    })
    expect(sixteenthAdm.kind).toBe('acquired')
    if (sixteenthAdm.kind === 'acquired') {
      expect((await t.run(ctx => ctx.db.get(sixteenthAdm.leaseId)))?.observationVersion).toBeLessThan(0)
      await t.mutation(internal.learnV2Sources.releaseFetchLease, {
        tokenIdentifier: identity.tokenIdentifier,
        leaseId: sixteenthAdm.leaseId,
        leaseToken: sixteenthAdm.leaseToken,
      })
    }
    await t.run(async (ctx) => {
      for (const id of slotLeaseIds) await ctx.db.delete(id)
    })

    // Owner B's dispatched publisher_safe_fetch permit withdraws preMidCanonicalUrl, threeHopMidCanonical, bulkTargetUrl, and middleCanonicalUrl while Phase G is STILL rolled back!
    const withdrawRes = await t.mutation(internal.learnPhaseGSearch.invalidateSharedPublicSourceRights, {
      urls: [preMidCanonicalUrl, threeHopMidCanonical, bulkTargetUrl, middleCanonicalUrl],
      publisherReservationId: reserved.reservationId,
      tokenIdentifier: ownerBIdentity.tokenIdentifier,
      reason: 'rights_prohibited',
      nowMs: Date.now(),
    })
    expect(withdrawRes.kind).toBe('invalidated')

    // IMMEDIATELY PRE-DRAIN: pre-enablement 3-hop, real 3-hop, middle 131+1+131, AND bulk #0 & #80 MUST ALL be suppressed!
    expect((await owner.query(api.learnV2Sources.getSource, { sourceSnapshotId: preReg.sourceSnapshotId }))?.contentHash).toBeUndefined()
    expect((await owner.query(api.learnV2Sources.getSource, { sourceSnapshotId: threeHopReg.sourceSnapshotId }))?.contentHash).toBeUndefined()
    expect((await owner.query(api.learnV2Sources.getSource, { sourceSnapshotId: middleSnap.id }))?.contentHash).toBeUndefined()
    await expect(owner.mutation(api.learnV2Sources.acceptSource, {
      sourceSnapshotId: threeHopReg.sourceSnapshotId,
      expectedRevision: threeHopEval.recordRevision,
      idempotencyKey: 'a1-accept-denied',
    })).rejects.toThrow(/cannot be accepted|revision conflict/iu)
    expect((await owner.query(api.learnV2Sources.getSource, { sourceSnapshotId: bulkIds[0]!.id }))?.contentHash).toBeUndefined()
    expect((await owner.query(api.learnV2Sources.getSource, { sourceSnapshotId: bulkIds[80]!.id }))?.contentHash).toBeUndefined()

    // Drain background continuations -> ALL snapshots physically purged!
    await t.finishAllScheduledFunctions(vi.runAllTimers, 600)
    expect(await t.run(ctx => ctx.db.get(preReg.sourceSnapshotId))).toMatchObject({ rightsStatus: 'prohibited', effectiveStatus: 'unavailable' })
    expect(await t.run(ctx => ctx.db.get(threeHopReg.sourceSnapshotId))).toMatchObject({ rightsStatus: 'prohibited', effectiveStatus: 'unavailable' })
    expect(await t.run(ctx => ctx.db.get(middleSnap.id))).toMatchObject({ rightsStatus: 'prohibited', effectiveStatus: 'unavailable' })
    expect(await t.run(ctx => ctx.db.get(bulkIds[80]!.id))).toMatchObject({ rightsStatus: 'prohibited', effectiveStatus: 'unavailable' })

    // Settle Owner B's dispatched publisher_safe_fetch permit -> bridge row is deleted cleanly and steady-state off-mode resumes!
    await t.mutation(internal.learnPhaseGSearch.settleReservation, {
      tokenIdentifier: ownerBIdentity.tokenIdentifier,
      reservationId: reserved.reservationId,
      permitToken: reserved.permitToken,
      settlementIdempotencyKey: 'a1-settle-permit',
      outcome: 'charged',
      actualChargeMicroUsd: 0,
      resultCount: 0,
      nowMs: Date.now(),
    })
    const remainingBridges = await t.run(async ctx =>
      (await ctx.db.query('learnSourceFetchLeases').collect()).filter(l => l.permitBridge === true))
    expect(remainingBridges).toEqual([])
    const steadyAfterSettle = await commitRollbackSuccess('steady-after-settle', 'https://a1-steady.example.org/clean', 'https://a1-steady.example.org/clean', 'STEADY_OFF_CLEAN')
    const steadyRow = await t.run(ctx => ctx.db.get(steadyAfterSettle.id))
    expect(steadyRow?.publicAccess).toBeUndefined()
    expect(steadyRow?.publicRightsKey).toBeUndefined()
    expect(await t.run(async ctx =>
      (await ctx.db.query('phaseGSharedPublicSources').collect()).filter(r => isPhaseGMetaKey(r.canonicalUrl))))
      .toHaveLength(0)
  }, 90_000)

  test('#866 A2a+A2b+R2a-Tier2: OFF->ON retryable noarchive errors persist withdrawals, redirect-noarchive terminal failures never over-withdraw destinations, and late activation before commit/release closes the boundary', async () => {
    vi.useFakeTimers()
    vi.stubEnv('LEARN_V2_ENABLED', 'true')
    const setupResult = await setup()
    const { t, owner, learningVoidId, blueprintRevisionId } = setupResult
    const now = Date.now()
    const h1 = 'e'.repeat(64)
    const cc0Url = 'https://creativecommons.org/publicdomain/zero/1.0/'

    const makeStream = (statusCode: number, headers: Record<string, string> = {}, body = '', complete = true) =>
      Object.assign(
        new Readable({
          read() {
            if (body) this.push(Buffer.from(body))
            this.push(null)
          },
        }),
        { statusCode, headers, complete },
      )

    const actionCtx = {
      auth: { getUserIdentity: async () => identity },
      runMutation: (ref: Parameters<typeof owner.mutation>[0], fnArgs: Record<string, unknown>) => owner.mutation(ref, fnArgs as never),
    }

    // Seed earlier matching evidence on each A2a URL AND independently permitted destination evidence for A2b!
    const seedEvaluated = async (key: string, url: string, excerpt: string) => {
      const idRow = await t.run(ctx => ctx.db.insert('learnSourceIdentities', {
        userId: identity.tokenIdentifier, learningVoidId, origin: 'user_url',
        externalKey: key, canonicalUrl: url, publicLocator: `${new URL(url).origin}/`, privateLocator: url,
      }))
      return await t.run(async (ctx) => {
        const snapId = await ctx.db.insert('learnSourceSnapshots', {
          userId: identity.tokenIdentifier, sourceIdentityId: idRow, learningVoidId, blueprintRevisionId,
          revision: 1, recordRevision: 2, status: 'evaluated', effectiveStatus: 'evaluated',
          contentHash: h1, publicLocator: `${new URL(url).origin}/`, privateLocator: url,
          contentType: 'text/html', rightsStatus: 'permitted', rightsProvenance: 'html_license',
          rightsPolicyVersion: 'learn-v2.rights.v2', fetchPolicyVersion: 'learn-v2.fetch.v2',
          conflictStatus: 'clear', createdAt: now, updatedAt: now,
        })
        await ctx.db.insert('learnSourceExcerpts', {
          userId: identity.tokenIdentifier, sourceSnapshotId: snapId,
          locator: `${new URL(url).origin}/`, privateLocator: url,
          excerpt, rightsStatus: 'permitted', trustClassification: 'untrusted_source_data',
        })
        return snapId
      })
    }

    // --- Part A (A2a): OFF -> ON during publisher response for retryable noarchive failures ---
    const a2aCases = [
      {
        tag: 'redir-503',
        url: 'https://a2a.example.org/redir-503',
        destUrl: 'https://a2a-dest.example.org/down-503',
        expectedReason: 'http_status',
        makeResponses: () => [
          makeStream(404),
          makeStream(302, { location: 'https://a2a-dest.example.org/down-503', 'x-robots-tag': 'noarchive' }),
          makeStream(404),
          makeStream(503, { 'content-type': 'text/plain' }, 'Outage'),
        ],
      },
      {
        tag: 'redir-robots-503',
        url: 'https://a2a.example.org/redir-robots-503',
        destUrl: 'https://a2a-dest.example.org/robots-503',
        expectedReason: 'robots_unavailable',
        makeResponses: () => [
          makeStream(404),
          makeStream(302, { location: 'https://a2a-dest.example.org/robots-503', 'x-robots-tag': 'noarchive' }),
          makeStream(503, { 'content-type': 'text/plain' }, 'Robots outage'),
        ],
      },
      {
        tag: 'incomplete-body',
        url: 'https://a2a.example.org/incomplete-body',
        destUrl: null,
        expectedReason: 'network_failure',
        makeResponses: () => [
          makeStream(404),
          makeStream(200, { 'content-type': 'text/plain', 'x-robots-tag': 'noarchive' }, 'Truncated body', false),
        ],
      },
    ] as const

    for (const c of a2aCases) {
      const earlierSnapId = await seedEvaluated(`a2a-prior-${c.tag}`, c.url, `PRIOR_${c.tag}`)
      const destSnapId = c.destUrl ? await seedEvaluated(`a2a-dest-${c.tag}`, c.destUrl, `DEST_KEEP_${c.tag}`) : null

      phaseGFlags.enabled = false
      const reg = await register(setupResult, `a2a-reg-${c.tag}`, c.url)
      const responses = c.makeResponses()
      let calls = 0
      const outcome = await orchestrateSourceFetch(actionCtx as never, {
        sourceSnapshotId: reg.sourceSnapshotId,
        expectedRevision: 1,
        idempotencyKey: `a2a-fetch-${c.tag}`,
      }, async (requested, options) => {
        expect(options?.phaseGWithdrawalClassification).toBeUndefined()
        return await safeFetchSource(requested, {
          ...options,
          transport: async () => {
            calls++
            if (calls === 2) phaseGFlags.enabled = true
            return responses.shift() as never
          },
        })
      })
      expect(outcome, `A2a ${c.tag} stays retryable`).toMatchObject({
        ok: false,
        retryable: true,
        reason: c.expectedReason,
        infrastructureFailure: true,
      })

      // Canonical withdrawal tombstone MUST exist for c.url, and earlier evidence MUST be invalidated!
      const pathKey = (await sourceRightsKey(c.url))!
      const tombstone = await t.run(ctx => ctx.db.query('phaseGSharedPublicSources').withIndex('by_canonicalUrl', q => q.eq('canonicalUrl', pathKey)).unique())
      expect(tombstone, `A2a ${c.tag} tombstone`).toMatchObject({ rightsStatus: 'prohibited' })
      await t.finishAllScheduledFunctions(vi.runAllTimers, 200)
      expect(await t.run(ctx => ctx.db.get(earlierSnapId)), `A2a ${c.tag} prior purged`).toMatchObject({
        rightsStatus: 'prohibited',
        effectiveStatus: 'unavailable',
      })
      // Destination (if redirected) MUST NOT be over-withdrawn!
      if (c.destUrl && destSnapId) {
        const destKey = (await sourceRightsKey(c.destUrl))!
        expect(await t.run(ctx => ctx.db.query('phaseGSharedPublicSources').withIndex('by_canonicalUrl', q => q.eq('canonicalUrl', destKey)).unique())).toBeNull()
        expect((await owner.query(api.learnV2Sources.getSource, { sourceSnapshotId: destSnapId }))?.contentHash).toBe(h1)
      }
    }

    vi.advanceTimersByTime(LEARN_V2_FETCH_ADMISSION_POLICY.rateWindowMs + 1_000)

    // --- Part B (A2b): 302 noarchive -> 404 / JSON / unsupported_charset NEVER over-withdraws destination ---
    const a2bCases = [
      {
        tag: 'redir-404',
        destResponse: () => makeStream(404, { 'content-type': 'text/plain' }, 'Not found'),
      },
      {
        tag: 'redir-json',
        destResponse: () => makeStream(200, { 'content-type': 'application/json' }, '{"ok":true}'),
      },
      {
        tag: 'redir-charset',
        destResponse: () => makeStream(200, { 'content-type': 'text/html; charset=windows-1252' }, '<html><body>Hi</body></html>'),
      },
    ] as const

    for (const c of a2bCases) {
      const redirUrl = `https://a2b.example.org/${c.tag}`
      const destUrl = `https://a2b-dest.example.org/${c.tag}-target`
      const redirPriorId = await seedEvaluated(`a2b-redir-prior-${c.tag}`, redirUrl, `REDIR_PRIOR_${c.tag}`)
      const destPriorId = await seedEvaluated(`a2b-dest-prior-${c.tag}`, destUrl, `DEST_PRIOR_${c.tag}`)

      phaseGFlags.enabled = false
      const reg = await register(setupResult, `a2b-reg-${c.tag}`, redirUrl)
      const responses = [
        makeStream(404),
        makeStream(302, { location: destUrl, 'x-robots-tag': 'noarchive' }),
        makeStream(404),
        c.destResponse(),
      ]
      let calls = 0
      const outcome = await orchestrateSourceFetch(actionCtx as never, {
        sourceSnapshotId: reg.sourceSnapshotId,
        expectedRevision: 1,
        idempotencyKey: `a2b-fetch-${c.tag}`,
      }, async (requested, options) => {
        return await safeFetchSource(requested, {
          ...options,
          transport: async () => {
            calls++
            if (calls === 2) phaseGFlags.enabled = true
            return responses.shift() as never
          },
        })
      })
      expect(outcome, `A2b ${c.tag} unavailable`).toMatchObject({ status: 'unavailable', unavailableReason: 'rights_prohibited' })
      await t.finishAllScheduledFunctions(vi.runAllTimers, 200)

      // Redirect source withdrawn & purged; independently permitted destination 100% untouched & readable!
      const redirKey = (await sourceRightsKey(redirUrl))!
      const destKey = (await sourceRightsKey(destUrl))!
      expect(await t.run(ctx => ctx.db.query('phaseGSharedPublicSources').withIndex('by_canonicalUrl', q => q.eq('canonicalUrl', redirKey)).unique())).toMatchObject({ rightsStatus: 'prohibited' })
      expect(await t.run(ctx => ctx.db.query('phaseGSharedPublicSources').withIndex('by_canonicalUrl', q => q.eq('canonicalUrl', destKey)).unique())).toBeNull()
      expect(await t.run(ctx => ctx.db.get(redirPriorId))).toMatchObject({ rightsStatus: 'prohibited', effectiveStatus: 'unavailable' })
      expect((await owner.query(api.learnV2Sources.getSource, { sourceSnapshotId: destPriorId }))?.contentHash).toBe(h1)
    }

    vi.advanceTimersByTime(LEARN_V2_FETCH_ADMISSION_POLICY.rateWindowMs + 1_000)

    // --- Part C: Late activation right before commitFetchResult (text-noarchive) and right before releaseFetchLease (200 noarchive -> incomplete body) ---
    const lateTextUrl = 'https://a2-late.example.org/text-noarchive'
    const lateTextPriorId = await seedEvaluated('a2-late-text-prior', lateTextUrl, 'LATE_TEXT_PRIOR')
    phaseGFlags.enabled = false
    const lateTextReg = await register(setupResult, 'a2-late-text-reg', lateTextUrl)
    const lateActionCtxCommit = {
      auth: { getUserIdentity: async () => identity },
      runMutation: (ref: Parameters<typeof owner.mutation>[0], fnArgs: Record<string, unknown>) => {
        if (typeof ref !== 'function' && getFunctionName(ref) === getFunctionName(internal.learnV2Sources.commitFetchResult)) {
          phaseGFlags.enabled = true
        }
        return owner.mutation(ref, fnArgs as never)
      },
    }
    const lateTextRes = await orchestrateSourceFetch(lateActionCtxCommit as never, {
      sourceSnapshotId: lateTextReg.sourceSnapshotId,
      expectedRevision: 1,
      idempotencyKey: 'a2-late-text-fetch',
    }, async (requested, options) => {
      const responses = [makeStream(404), makeStream(200, { 'content-type': 'text/plain', 'x-robots-tag': 'noarchive' }, 'Do not retain.')]
      return await safeFetchSource(requested, { ...options, transport: async () => responses.shift() as never })
    })
    expect(lateTextRes).toMatchObject({ status: 'unavailable', unavailableReason: 'rights_prohibited' })
    await t.finishAllScheduledFunctions(vi.runAllTimers, 200)
    expect(await t.run(ctx => ctx.db.get(lateTextPriorId))).toMatchObject({ rightsStatus: 'prohibited', effectiveStatus: 'unavailable' })

    const lateIncompleteUrl = 'https://a2-late.example.org/incomplete-noarchive'
    const lateIncompletePriorId = await seedEvaluated('a2-late-inc-prior', lateIncompleteUrl, 'LATE_INC_PRIOR')
    phaseGFlags.enabled = false
    const lateIncReg = await register(setupResult, 'a2-late-inc-reg', lateIncompleteUrl)
    const lateActionCtxRelease = {
      auth: { getUserIdentity: async () => identity },
      runMutation: (ref: Parameters<typeof owner.mutation>[0], fnArgs: Record<string, unknown>) => {
        if (typeof ref !== 'function' && getFunctionName(ref) === getFunctionName(internal.learnV2Sources.releaseFetchLease)) {
          phaseGFlags.enabled = true
        }
        return owner.mutation(ref, fnArgs as never)
      },
    }
    const lateIncRes = await orchestrateSourceFetch(lateActionCtxRelease as never, {
      sourceSnapshotId: lateIncReg.sourceSnapshotId,
      expectedRevision: 1,
      idempotencyKey: 'a2-late-inc-fetch',
    }, async (requested, options) => {
      const responses = [makeStream(404), makeStream(200, { 'content-type': 'text/plain', 'x-robots-tag': 'noarchive' }, 'Truncated', false)]
      return await safeFetchSource(requested, { ...options, transport: async () => responses.shift() as never })
    })
    expect(lateIncRes).toMatchObject({ ok: false, retryable: true, reason: 'network_failure', infrastructureFailure: true })
    await t.finishAllScheduledFunctions(vi.runAllTimers, 200)
    expect(await t.run(ctx => ctx.db.get(lateIncompletePriorId))).toMatchObject({ rightsStatus: 'prohibited', effectiveStatus: 'unavailable' })
    expect(cc0Url).toContain('zero/1.0')
  }, 30_000)

  test('#866 R3b: registered backfill marks 8 ordinary non-web snapshots local and subsequent off-mode account deletion adds 0 phaseGSnapshotRightsKeys queries while web snapshots still delete rights keys', async () => {
    vi.useFakeTimers()
    vi.stubEnv('LEARN_V2_ENABLED', 'true')
    const now = Date.now()

    const runScenario = async (withBackfill: boolean) => {
      const t = convexTest(schema, modules)
      const userId = `https://auth.example.com|r3b-reg-${withBackfill ? 'backfilled' : 'base'}`
      const snapIds = await t.run(async (ctx) => {
        await ctx.db.insert('users', { tokenIdentifier: userId, name: 'R3b User' })
        const folderId = await ctx.db.insert('folders', { userId, name: 'Folder', documentCount: 0 })
        const learningVoidId = await ctx.db.insert('learningVoids', {
          userId, folderId, title: 'Void', status: 'draft', revision: 1, createdAt: now, updatedAt: now,
        })
        const ids: Id<'learnSourceSnapshots'>[] = []
        for (let i = 0; i < 8; i++) {
          const identityId = await ctx.db.insert('learnSourceIdentities', {
            userId, learningVoidId, origin: 'folder_document', externalKey: `doc-${i}`,
          })
          ids.push(await ctx.db.insert('learnSourceSnapshots', {
            userId, learningVoidId, sourceIdentityId: identityId, revision: 1, recordRevision: 1,
            status: 'fetched', effectiveStatus: 'fetched', rightsStatus: 'permitted', createdAt: now + i,
          }))
        }
        return ids
      })

      if (withBackfill) {
        phaseGFlags.enabled = true
        const bf = await t.mutation(internal.learnPhaseGSearch.backfillPhaseGSourceProvenance, { scheduleContinuation: false })
        expect(bf).toMatchObject({ ok: true, markedNonWeb: 8, backfilledWeb: 0 })
        const rows = await t.run(async ctx => Promise.all(snapIds.map(id => ctx.db.get(id))))
        expect(rows.every(r => r?.publicRightsKey === 'local' && r.rightsKeysIndexed === true)).toBe(true)
        phaseGFlags.enabled = false
      }
      else {
        phaseGFlags.enabled = false
      }

      await t.run(async (ctx) => {
        await ctx.db.insert('accountDeletionJobs', {
          userId, status: 'active', phase: 'learnV2', startedAt: now, updatedAt: now,
        })
      })

      let queries = 0
      let rowsRead = 0
      let writes = 0
      for (let i = 0; i < 16; i++) {
        const state = await t.query(internal.accountDeletion.getDeletionTombstone, { userId })
        if (!state || state.phase !== 'learnV2') break
        const m = await t.mutation(async (ctx) => {
          await ctx.runMutation(internal.accountDeletion.runDeletionBatch, { userId })
          const tm = await ctx.meta.getTransactionMetrics()
          return { queries: tm.databaseQueries.used, rowsRead: tm.documentsRead.used, writes: tm.documentsWritten.used }
        })
        queries += m.queries
        rowsRead += m.rowsRead
        writes += m.writes
      }
      return { queries, rowsRead, writes }
    }

    const baseMetrics = await runScenario(false)
    const backfilledLocalMetrics = await runScenario(true)
    expect(backfilledLocalMetrics).toEqual(baseMetrics)
  }, 30_000)

  test('#866 R3a #1 + Tier 2: late activation with revoked entitlement preserves deferredWithdrawal on plain-text noarchive and 302 noarchive -> JSON, and late-activation failure commit stores authoritative deferred reason', async () => {
    vi.useFakeTimers()
    vi.stubEnv('LEARN_V2_ENABLED', 'true')
    const setupResult = await setup()
    const { t, owner, learningVoidId, blueprintRevisionId } = setupResult
    const now = Date.now()
    const h1 = 'f'.repeat(64)

    const makeStream = (statusCode: number, headers: Record<string, string> = {}, body = '') =>
      Object.assign(Readable.from(body ? [Buffer.from(body)] : []), { statusCode, headers, complete: true })

    const seedEvaluated = async (key: string, url: string, excerpt: string) => {
      const idRow = await t.run(ctx => ctx.db.insert('learnSourceIdentities', {
        userId: identity.tokenIdentifier, learningVoidId, origin: 'user_url',
        externalKey: key, canonicalUrl: url, publicLocator: `${new URL(url).origin}/`, privateLocator: url,
      }))
      return await t.run(async (ctx) => {
        const snapId = await ctx.db.insert('learnSourceSnapshots', {
          userId: identity.tokenIdentifier, sourceIdentityId: idRow, learningVoidId, blueprintRevisionId,
          revision: 1, recordRevision: 2, status: 'evaluated', effectiveStatus: 'evaluated',
          contentHash: h1, publicLocator: `${new URL(url).origin}/`, privateLocator: url,
          contentType: 'text/html', rightsStatus: 'permitted', rightsProvenance: 'html_license',
          rightsPolicyVersion: 'learn-v2.rights.v2', fetchPolicyVersion: 'learn-v2.fetch.v2',
          conflictStatus: 'clear', createdAt: now, updatedAt: now,
        })
        await ctx.db.insert('learnSourceExcerpts', {
          userId: identity.tokenIdentifier, sourceSnapshotId: snapId,
          locator: `${new URL(url).origin}/`, privateLocator: url,
          excerpt, rightsStatus: 'permitted', trustClassification: 'untrusted_source_data',
        })
        return snapId
      })
    }

    // --- Part A (R3a #1): Late activation + entitlement revoked right before commitFetchResult ---
    const revokedCases = [
      {
        tag: 'plain-text-noarchive',
        url: 'https://r3a1.example.org/plain-noarchive',
        destUrl: null as string | null,
        makeResponses: () => [
          makeStream(404),
          makeStream(200, { 'content-type': 'text/plain', 'x-robots-tag': 'noarchive' }, 'Do not retain plain text.'),
        ],
      },
      {
        tag: 'redir-noarchive-json',
        url: 'https://r3a1.example.org/redir-noarchive-json',
        destUrl: 'https://r3a1-dest.example.org/api.json',
        makeResponses: () => [
          makeStream(404),
          makeStream(302, { location: 'https://r3a1-dest.example.org/api.json', 'x-robots-tag': 'noarchive' }),
          makeStream(404),
          makeStream(200, { 'content-type': 'application/json' }, '{"ok":true}'),
        ],
      },
    ] as const

    for (const c of revokedCases) {
      await t.mutation(internal.learnV2Access.setCohortEntitlement, {
        tokenIdentifier: identity.tokenIdentifier,
        enabled: true,
      })
      const priorSnapId = await seedEvaluated(`r3a1-prior-${c.tag}`, c.url, `PRIOR_SECRET_${c.tag}`)
      const destSnapId = c.destUrl ? await seedEvaluated(`r3a1-dest-${c.tag}`, c.destUrl, `DEST_KEEP_${c.tag}`) : null

      phaseGFlags.enabled = false
      const reg = await register(setupResult, `r3a1-reg-${c.tag}`, c.url)
      const responses = c.makeResponses()
      const commitRevokeActionCtx = {
        auth: { getUserIdentity: async () => identity },
        runMutation: async (ref: Parameters<typeof owner.mutation>[0], fnArgs: Record<string, unknown>) => {
          if (typeof ref !== 'function' && getFunctionName(ref) === getFunctionName(internal.learnV2Sources.commitFetchResult)) {
            phaseGFlags.enabled = true
            await t.mutation(internal.learnV2Access.setCohortEntitlement, {
              tokenIdentifier: identity.tokenIdentifier,
              enabled: false,
            })
          }
          return await owner.mutation(ref, fnArgs as never)
        },
      }

      await expect(orchestrateSourceFetch(commitRevokeActionCtx as never, {
        sourceSnapshotId: reg.sourceSnapshotId,
        expectedRevision: 1,
        idempotencyKey: `r3a1-fetch-${c.tag}`,
      }, async (requested, options) => {
        return await safeFetchSource(requested, { ...options, transport: async () => responses.shift() as never })
      })).rejects.toThrow(/Learn V2 access denied/u)

      // Candidate stays uncommitted and lease is released.
      expect((await t.run(ctx => ctx.db.get(reg.sourceSnapshotId)))?.status).toBe('candidate')
      expect(await t.run(ctx => ctx.db.query('learnSourceFetchLeases').collect())).toHaveLength(0)

      // Canonical withdrawal tombstone MUST exist for c.url!
      const pathKey = (await sourceRightsKey(c.url))!
      const tombstone = await t.run(ctx => ctx.db.query('phaseGSharedPublicSources')
        .withIndex('by_canonicalUrl', q => q.eq('canonicalUrl', pathKey))
        .unique())
      expect(tombstone, `R3a #1 ${c.tag} canonical tombstone`).toMatchObject({ rightsStatus: 'prohibited' })

      // Drain scheduled cleanup, restore owner entitlement, and verify prior evidence stays suppressed & purged!
      await t.finishAllScheduledFunctions(vi.runAllTimers, 200)
      await t.mutation(internal.learnV2Access.setCohortEntitlement, {
        tokenIdentifier: identity.tokenIdentifier,
        enabled: true,
      })
      const priorSnapAfter = await t.run(ctx => ctx.db.get(priorSnapId))
      expect(priorSnapAfter, `R3a #1 ${c.tag} prior purged`).toMatchObject({
        rightsStatus: 'prohibited',
        effectiveStatus: 'unavailable',
      })
      expect((await owner.query(api.learnV2Sources.getSource, { sourceSnapshotId: priorSnapId }))?.contentHash).toBeUndefined()

      // Destination on 302 noarchive -> JSON MUST NOT be over-withdrawn!
      if (c.destUrl && destSnapId) {
        const destKey = (await sourceRightsKey(c.destUrl))!
        expect(await t.run(ctx => ctx.db.query('phaseGSharedPublicSources')
          .withIndex('by_canonicalUrl', q => q.eq('canonicalUrl', destKey))
          .unique())).toBeNull()
        expect((await owner.query(api.learnV2Sources.getSource, { sourceSnapshotId: destSnapId }))?.contentHash).toBe(h1)
      }
    }

    // --- Part B (R3a Tier 2): Late-activation failure commit uses authoritative deferred reason ---
    await t.run(async (ctx) => {
      const events = await ctx.db.query('learnSourceFetchRateEvents').collect()
      for (const e of events) await ctx.db.delete(e._id)
    })
    const lateFailureCases = [
      {
        tag: 'redir-404',
        offReason: 'http_status',
        onReason: 'rights_prohibited',
        makeResponses: (destUrl: string) => [
          makeStream(404),
          makeStream(302, { location: destUrl, 'x-robots-tag': 'noarchive' }),
          makeStream(404),
          makeStream(404, { 'content-type': 'text/plain' }, 'Not found'),
        ],
      },
      {
        tag: 'redir-json',
        offReason: 'unsupported_mime',
        onReason: 'rights_prohibited',
        makeResponses: (destUrl: string) => [
          makeStream(404),
          makeStream(302, { location: destUrl, 'x-robots-tag': 'noarchive' }),
          makeStream(404),
          makeStream(200, { 'content-type': 'application/json' }, '{"ok":true}'),
        ],
      },
      {
        tag: 'redir-charset',
        offReason: 'unsupported_charset',
        onReason: 'rights_prohibited',
        makeResponses: (destUrl: string) => [
          makeStream(404),
          makeStream(302, { location: destUrl, 'x-robots-tag': 'noarchive' }),
          makeStream(404),
          makeStream(200, { 'content-type': 'text/html; charset=windows-1252' }, '<html><body>Hi</body></html>'),
        ],
      },
      {
        tag: 'gone-410',
        offReason: 'http_status',
        onReason: 'resource_gone',
        makeResponses: () => [
          makeStream(404),
          makeStream(410, { 'content-type': 'text/plain' }, 'Gone'),
        ],
      },
    ] as const

    for (const c of lateFailureCases) {
      const url = `https://r3-tier2.example.org/${c.tag}`
      const destUrl = `https://r3-tier2-dest.example.org/${c.tag}`
      // Steady-OFF control stays byte-identical (raw transport failure reason).
      phaseGFlags.enabled = false
      const offReg = await register(setupResult, `r3t2-off-reg-${c.tag}`, `${url}-off`)
      const offResponses = c.makeResponses(`${destUrl}-off`)
      const offActionCtx = {
        auth: { getUserIdentity: async () => identity },
        runMutation: (ref: Parameters<typeof owner.mutation>[0], fnArgs: Record<string, unknown>) => owner.mutation(ref, fnArgs as never),
      }
      const offRes = await orchestrateSourceFetch(offActionCtx as never, {
        sourceSnapshotId: offReg.sourceSnapshotId,
        expectedRevision: 1,
        idempotencyKey: `r3t2-off-fetch-${c.tag}`,
      }, async (requested, options) => {
        return await safeFetchSource(requested, { ...options, transport: async () => offResponses.shift() as never })
      })
      expect(offRes, `steady-OFF ${c.tag} receipt`).toMatchObject({ status: 'unavailable', unavailableReason: c.offReason })
      expect((await t.run(ctx => ctx.db.get(offReg.sourceSnapshotId)))?.unavailableReason, `steady-OFF ${c.tag} stored`).toBe(c.offReason)

      // Late activation right before commitFetchResult stores authoritative deferred reason matching continuously enabled control!
      phaseGFlags.enabled = false
      const lateReg = await register(setupResult, `r3t2-late-reg-${c.tag}`, url)
      const lateResponses = c.makeResponses(destUrl)
      const lateActionCtx = {
        auth: { getUserIdentity: async () => identity },
        runMutation: (ref: Parameters<typeof owner.mutation>[0], fnArgs: Record<string, unknown>) => {
          if (typeof ref !== 'function' && getFunctionName(ref) === getFunctionName(internal.learnV2Sources.commitFetchResult)) {
            phaseGFlags.enabled = true
          }
          return owner.mutation(ref, fnArgs as never)
        },
      }
      const lateRes = await orchestrateSourceFetch(lateActionCtx as never, {
        sourceSnapshotId: lateReg.sourceSnapshotId,
        expectedRevision: 1,
        idempotencyKey: `r3t2-late-fetch-${c.tag}`,
      }, async (requested, options) => {
        return await safeFetchSource(requested, { ...options, transport: async () => lateResponses.shift() as never })
      })
      expect(lateRes, `late-ON ${c.tag} receipt`).toMatchObject({ status: 'unavailable', unavailableReason: c.onReason })
      expect((await t.run(ctx => ctx.db.get(lateReg.sourceSnapshotId)))?.unavailableReason, `late-ON ${c.tag} stored`).toBe(c.onReason)
    }
  }, 30_000)

  test('#866 R3a #2 + R3b: permit bridge ignores 65 unrelated provider dispatches, uses real max permit expiresAt, expires cleanly via expiry worker & pre-worker liveness, and shares exact liveness with rollback publisher observations', async () => {
    vi.useFakeTimers()
    vi.stubEnv('LEARN_V2_ENABLED', 'true')
    const setupResult = await setup()
    const { t, owner, learningVoidId, blueprintRevisionId } = setupResult
    const now = Date.now()
    const monthDate = new Date(now)
    const monthKey = `${monthDate.getUTCFullYear()}-${String(monthDate.getUTCMonth() + 1).padStart(2, '0')}`
    const windowStartsAt = Date.UTC(monthDate.getUTCFullYear(), monthDate.getUTCMonth(), 1, 0, 0, 0, 0)
    const windowEndsAt = Date.UTC(monthDate.getUTCFullYear(), monthDate.getUTCMonth() + 1, 1, 0, 0, 0, 0)

    phaseGFlags.enabled = true
    await t.mutation(internal.learnPhaseGSearch.upsertApprovedProviderProfile, {
      provider: 'publisher_safe_fetch',
      providerAccountKey: 'keyless-approved',
      profileVersion: `publisher_safe_fetch-${monthKey}-v1`,
      approvalStatus: 'approved',
      approvedBy: 'owner-operator',
      billingMode: 'free',
      windowKind: 'utc_month',
      windowStartsAt,
      windowEndsAt,
      providerWindowKey: monthKey,
      maxRequestsPerWindow: 100_000,
      maxSpendMicroUsdPerWindow: 0,
      maxChargeMicroUsdPerRequest: 0,
      costHeadroomMicroUsd: 0,
      maxConcurrentDispatches: 8,
      rateLimitRequests: 10_000,
      rateLimitWindowMs: 60_000,
      requireDispatchLease: false,
      enabled: true,
      nowMs: now,
    })

    const dispatchPublisherPermit = async (tag: string, atMs: number) => {
      const hex = Buffer.from(tag).toString('hex').padEnd(64, '0').slice(0, 64)
      const res = await t.mutation(internal.learnPhaseGSearch.reserveAndSealDispatchPermit, {
        tokenIdentifier: identity.tokenIdentifier,
        teachingScope: {
          kind: 'blueprint',
          learningVoidId,
          blueprintRevisionId,
          expectedVoidRevision: 1,
          expectedBlueprintRecordRevision: 1,
        },
        provider: 'publisher_safe_fetch',
        discoveryRunKey: `sha256:${hex}`,
        idempotencyKeyHash: `sha256:${hex}`,
        requestFingerprint: `sha256:${hex}`,
        queryFingerprint: `hmac-sha256:${hex}`,
        nowMs: atMs,
      }) as { kind: string, reservationId: Id<'phaseGSearchReservations'>, permitToken: string, revision: number }
      expect(res.kind).toBe('admitted')
      const disp = await t.mutation(internal.learnPhaseGSearch.markPermitDispatched, {
        tokenIdentifier: identity.tokenIdentifier,
        reservationId: res.reservationId,
        permitToken: res.permitToken,
        expectedRevision: res.revision,
        publisherUrl: `https://r3-bridge.example.org/${tag}`,
        nowMs: atMs + 10,
      }) as { kind: string, revision: number, observationVersion?: number }
      expect(disp.kind).toBe('dispatched')
      return { ...res, observationVersion: disp.observationVersion ?? 0 }
    }

    // --- Part A (R3a #2): 65 unrelated provider dispatches + 1 publisher_safe_fetch permit ---
    const pub1 = await dispatchPublisherPermit('r3-pub-1', now + 100)
    const pub1Row = (await t.run(ctx => ctx.db.get(pub1.reservationId)))!
    await t.run(async (ctx) => {
      for (let i = 0; i < 65; i++) {
        await ctx.db.insert('phaseGSearchReservations', {
          storageVersion: 'learn-v2.phase-g-storage.v1',
          userId: `https://auth.example.com|unrelated-exa-${i}`,
          lane: 'web_exa_lite',
          provider: 'web_exa_lite',
          providerAccountKey: 'exa-acct',
          budgetPeriodId: pub1Row.budgetPeriodId,
          providerWindowId: pub1Row.providerWindowId,
          productMonthKey: monthKey,
          providerWindowKey: monthKey,
          providerWindowEndsAt: windowEndsAt,
          maxChargeMicroUsd: 5_000,
          heldMicroUsd: 5_000,
          settledMicroUsd: 0,
          status: 'dispatched',
          dispatchState: 'dispatched',
          reconciliationRequired: true,
          permitNonceHash: `unrelated-nonce-${i}`,
          revision: 2,
          createdAt: now,
          updatedAt: now,
          expiresAt: now + 600_000,
          dispatchedAt: now,
        })
      }
    })

    // Bridge row MUST carry exact permit expiresAt (NEVER Number.MAX_SAFE_INTEGER)!
    const bridgeAfterDisp1 = await t.run(async ctx =>
      (await ctx.db.query('learnSourceFetchLeases').collect()).filter(l => l.permitBridge === true))
    expect(bridgeAfterDisp1).toHaveLength(1)
    expect(bridgeAfterDisp1[0]?.expiresAt).toBe(pub1Row.expiresAt)
    expect(bridgeAfterDisp1[0]?.expiresAt).toBeLessThan(Number.MAX_SAFE_INTEGER)

    // Roll back and settle pub1 -> bridge MUST be deleted immediately despite 65 unrelated dispatches!
    phaseGFlags.enabled = false
    await t.mutation(internal.learnPhaseGSearch.settleReservation, {
      tokenIdentifier: identity.tokenIdentifier,
      reservationId: pub1.reservationId,
      permitToken: pub1.permitToken,
      settlementIdempotencyKey: 'r3-settle-pub-1',
      outcome: 'charged',
      actualChargeMicroUsd: 0,
      resultCount: 0,
      nowMs: now + 200,
    })
    const bridgeAfterSettle1 = await t.run(async ctx =>
      (await ctx.db.query('learnSourceFetchLeases').collect()).filter(l => l.permitBridge === true))
    expect(bridgeAfterSettle1).toEqual([])

    const cleanReg1 = await register(setupResult, 'r3-clean-1-reg', 'https://r3-clean.example.org/after-65')
    const cleanAdm1 = await t.mutation(internal.learnV2Sources.replayOrAcquireFetch, {
      tokenIdentifier: identity.tokenIdentifier,
      sourceSnapshotId: cleanReg1.sourceSnapshotId,
      expectedRevision: 1,
      idempotencyKey: 'r3-clean-1-fetch',
    })
    expect(cleanAdm1.kind).toBe('acquired')
    if (cleanAdm1.kind === 'acquired') {
      expect((await t.run(ctx => ctx.db.get(cleanAdm1.leaseId)))?.observationVersion).toBeUndefined()
      await t.mutation(internal.learnV2Sources.releaseFetchLease, {
        tokenIdentifier: identity.tokenIdentifier,
        leaseId: cleanAdm1.leaseId,
        leaseToken: cleanAdm1.leaseToken,
      })
    }

    // --- Part B (R3b): Expired unsettled publisher_safe_fetch permit + expiry worker + exact base cost parity ---
    const bSetup = await setup()
    const bNow = Date.now()
    const bMonthDate = new Date(bNow)
    const bMonthKey = `${bMonthDate.getUTCFullYear()}-${String(bMonthDate.getUTCMonth() + 1).padStart(2, '0')}`
    const bOwnerBIdentity = { tokenIdentifier: 'https://auth.example.com|r3b-owner-b', name: 'R3b Owner B' }
    const bOwnerB = bSetup.t.withIdentity(bOwnerBIdentity)
    await bOwnerB.mutation(api.users.upsertUser, {})
    await bSetup.t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: bOwnerBIdentity.tokenIdentifier, enabled: true })
    const bFolderB = await bOwnerB.mutation(api.folders.createFolder, { name: 'R3b Folder B' })
    const bVoidB = await bSetup.t.run(ctx => ctx.db.insert('learningVoids', {
      userId: bOwnerBIdentity.tokenIdentifier, folderId: bFolderB, title: 'R3b Void B', status: 'draft', revision: 1, createdAt: 1, updatedAt: 1,
    }))
    const bBpRevB = await bSetup.t.run(async (ctx) => {
      const bp = await ctx.db.insert('learnBlueprints', { userId: bOwnerBIdentity.tokenIdentifier, learningVoidId: bVoidB, revision: 1, createdAt: 1 })
      return await ctx.db.insert('learnBlueprintRevisions', { userId: bOwnerBIdentity.tokenIdentifier, blueprintId: bp, learningVoidId: bVoidB, revision: 1, recordRevision: 1, status: 'draft', createdAt: 1, updatedAt: 1 })
    })
    phaseGFlags.enabled = true
    await bSetup.t.mutation(internal.learnPhaseGSearch.upsertApprovedProviderProfile, {
      provider: 'publisher_safe_fetch',
      providerAccountKey: 'keyless-approved',
      profileVersion: `publisher_safe_fetch-${bMonthKey}-v1`,
      approvalStatus: 'approved',
      approvedBy: 'owner-operator',
      billingMode: 'free',
      windowKind: 'utc_month',
      windowStartsAt: Date.UTC(bMonthDate.getUTCFullYear(), bMonthDate.getUTCMonth(), 1, 0, 0, 0, 0),
      windowEndsAt: Date.UTC(bMonthDate.getUTCFullYear(), bMonthDate.getUTCMonth() + 1, 1, 0, 0, 0, 0),
      providerWindowKey: bMonthKey,
      maxRequestsPerWindow: 100_000,
      maxSpendMicroUsdPerWindow: 0,
      maxChargeMicroUsdPerRequest: 0,
      costHeadroomMicroUsd: 0,
      maxConcurrentDispatches: 8,
      rateLimitRequests: 10_000,
      rateLimitWindowMs: 60_000,
      requireDispatchLease: false,
      enabled: true,
      nowMs: bNow,
    })
    const bHex = Buffer.from('r3-pub-2-unsettled').toString('hex').padEnd(64, '0').slice(0, 64)
    const pub2Res = await bSetup.t.mutation(internal.learnPhaseGSearch.reserveAndSealDispatchPermit, {
      tokenIdentifier: bOwnerBIdentity.tokenIdentifier,
      teachingScope: {
        kind: 'blueprint',
        learningVoidId: bVoidB,
        blueprintRevisionId: bBpRevB,
        expectedVoidRevision: 1,
        expectedBlueprintRecordRevision: 1,
      },
      provider: 'publisher_safe_fetch',
      discoveryRunKey: `sha256:${bHex}`,
      idempotencyKeyHash: `sha256:${bHex}`,
      requestFingerprint: `sha256:${bHex}`,
      queryFingerprint: `hmac-sha256:${bHex}`,
      nowMs: bNow,
    }) as { kind: string, reservationId: Id<'phaseGSearchReservations'>, permitToken: string, revision: number }
    expect(pub2Res.kind).toBe('admitted')
    const pub2Disp = await bSetup.t.mutation(internal.learnPhaseGSearch.markPermitDispatched, {
      tokenIdentifier: bOwnerBIdentity.tokenIdentifier,
      reservationId: pub2Res.reservationId,
      permitToken: pub2Res.permitToken,
      expectedRevision: pub2Res.revision,
      publisherUrl: 'https://r3-bridge.example.org/r3-pub-2-unsettled',
      nowMs: bNow + 10,
    }) as { kind: string, observationVersion?: number }
    expect(pub2Disp.kind).toBe('dispatched')
    const pub2 = { ...pub2Res, observationVersion: pub2Disp.observationVersion ?? 0 }
    const pub2Row = (await bSetup.t.run(ctx => ctx.db.get(pub2.reservationId)))!
    expect((await bSetup.t.run(async ctx =>
      (await ctx.db.query('learnSourceFetchLeases').collect()).filter(l => l.permitBridge === true)))[0]?.expiresAt)
      .toBe(pub2Row.expiresAt)

    // Roll back and advance past pub2 expiry WITHOUT settling!
    phaseGFlags.enabled = false
    vi.advanceTimersByTime(PHASE_G_RESERVATION_TTL_MS + 2_000)
    const afterExpiryNow = Date.now()
    expect(afterExpiryNow).toBeGreaterThan(pub2Row.expiresAt)

    // Rollback publisher observations against the expired permit MUST be rejected/disabled by the exact same liveness rule!
    const expiredStoreRes = await bSetup.t.mutation(internal.learnPhaseGSearch.storeVerifiedSharedPublicSource, {
      canonicalUrl: 'https://r3-bridge.example.org/r3-pub-2-unsettled',
      publicLocator: 'https://r3-bridge.example.org/r3-pub-2-unsettled',
      title: 'Expired Observation',
      attribution: 'Publisher',
      license: 'CC0-1.0',
      licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
      rightsProvenance: 'html_license',
      contentHash: 'a'.repeat(64),
      contentType: 'text/html',
      verifiedExcerpt: 'Should be ignored.',
      publisherReservationId: pub2.reservationId,
      tokenIdentifier: bOwnerBIdentity.tokenIdentifier,
      fetch: { observationVersion: pub2.observationVersion, urls: ['https://r3-bridge.example.org/r3-pub-2-unsettled'] },
      nowMs: afterExpiryNow,
    })
    expect(expiredStoreRes).toEqual({ kind: 'disabled' })
    const expiredWithdrawRes = await bSetup.t.mutation(internal.learnPhaseGSearch.invalidateSharedPublicSourceRights, {
      urls: ['https://r3-bridge.example.org/r3-pub-2-unsettled'],
      publisherReservationId: pub2.reservationId,
      tokenIdentifier: bOwnerBIdentity.tokenIdentifier,
      reason: 'rights_prohibited',
      nowMs: afterExpiryNow,
    })
    expect(expiredWithdrawRes).toMatchObject({ kind: 'rejected', invalidatedShared: 0, invalidatedOwnerSources: 0 })

    // Run expiry worker -> bridge row MUST be deleted cleanly!
    await bSetup.t.mutation(internal.learnPhaseGSearch.expireUndispatchedReservations, { nowMs: afterExpiryNow })
    const bridgeAfterExpiryWorker = await bSetup.t.run(async ctx =>
      (await ctx.db.query('learnSourceFetchLeases').collect()).filter(l => l.permitBridge === true))
    expect(bridgeAfterExpiryWorker).toEqual([])

    // Next ordinary off-mode fetch MUST match clean base cost identically (exact Δ 0 queries/rows/bytes/writes) & observationVersion === undefined!
    const afterExpiryReg = await register(bSetup, 'r3-after-expiry-reg', 'https://r3-clean.example.org/after-expiry')
    const afterExpiryMetrics = await bSetup.t.mutation(async (ctx) => {
      const adm = await ctx.runMutation(internal.learnV2Sources.replayOrAcquireFetch, {
        tokenIdentifier: identity.tokenIdentifier,
        sourceSnapshotId: afterExpiryReg.sourceSnapshotId,
        expectedRevision: 1,
        idempotencyKey: 'r3-after-expiry-fetch',
      })
      const m = await ctx.meta.getTransactionMetrics()
      return {
        adm,
        queries: m.databaseQueries.used,
        rowsRead: m.documentsRead.used,
        bytesRead: m.bytesRead.used,
        writes: m.documentsWritten.used,
        bytesWritten: m.bytesWritten.used,
      }
    })
    expect(afterExpiryMetrics.adm.kind).toBe('acquired')
    if (afterExpiryMetrics.adm.kind === 'acquired') {
      const acquiredLeaseId = afterExpiryMetrics.adm.leaseId
      expect((await bSetup.t.run(ctx => ctx.db.get(acquiredLeaseId)))?.observationVersion).toBeUndefined()
    }

    // Compare against a fresh clean off-mode control DB to verify exact Δ 0 cost across all 5 metrics!
    const cleanSetup = await setup()
    const cleanControlReg = await register(cleanSetup, 'r3-ctrl-reg', 'https://r3-clean.example.org/after-expiry')
    const cleanControlMetrics = await cleanSetup.t.mutation(async (ctx) => {
      const adm = await ctx.runMutation(internal.learnV2Sources.replayOrAcquireFetch, {
        tokenIdentifier: identity.tokenIdentifier,
        sourceSnapshotId: cleanControlReg.sourceSnapshotId,
        expectedRevision: 1,
        idempotencyKey: 'r3-after-expiry-fetch',
      })
      const m = await ctx.meta.getTransactionMetrics()
      return {
        adm,
        queries: m.databaseQueries.used,
        rowsRead: m.documentsRead.used,
        bytesRead: m.bytesRead.used,
        writes: m.documentsWritten.used,
        bytesWritten: m.bytesWritten.used,
      }
    })
    expect([
      afterExpiryMetrics.queries,
      afterExpiryMetrics.rowsRead,
      afterExpiryMetrics.bytesRead,
      afterExpiryMetrics.writes,
      afterExpiryMetrics.bytesWritten,
    ]).toEqual([
      cleanControlMetrics.queries,
      cleanControlMetrics.rowsRead,
      cleanControlMetrics.bytesRead,
      cleanControlMetrics.writes,
      cleanControlMetrics.bytesWritten,
    ])

    // --- Part C: Even BEFORE expiry worker runs, by_expiresAt > now excludes the expired bridge ---
    phaseGFlags.enabled = true
    const pub3 = await dispatchPublisherPermit('r3-pub-3-preworker', Date.now())
    const pub3Row = (await t.run(ctx => ctx.db.get(pub3.reservationId)))!
    expect(pub3Row.expiresAt).toBeGreaterThan(Date.now())
    phaseGFlags.enabled = false
    vi.advanceTimersByTime(PHASE_G_RESERVATION_TTL_MS + 2_000)
    const preWorkerReg = await register(setupResult, 'r3-preworker-reg', 'https://r3-clean.example.org/preworker')
    const preWorkerAdm = await t.mutation(internal.learnV2Sources.replayOrAcquireFetch, {
      tokenIdentifier: identity.tokenIdentifier,
      sourceSnapshotId: preWorkerReg.sourceSnapshotId,
      expectedRevision: 1,
      idempotencyKey: 'r3-preworker-fetch',
    })
    expect(preWorkerAdm.kind).toBe('acquired')
    if (preWorkerAdm.kind === 'acquired') {
      expect((await t.run(ctx => ctx.db.get(preWorkerAdm.leaseId)))?.observationVersion).toBeUndefined()
    }
    void owner
  }, 30_000)

  test('#866 R3a #3: provenance migration detects and indexes prior-format already-keyed redirected snapshots (/ma%6Eual and /a/b/c/d/%6Danual) missing phaseGSnapshotRightsKeys so matching observations physically purge bytes and locators', async () => {
    vi.useFakeTimers()
    vi.stubEnv('LEARN_V2_ENABLED', 'true')
    const setupResult = await setup()
    const { t, owner, learningVoidId, blueprintRevisionId } = setupResult
    const now = Date.now()
    const h1 = 'b'.repeat(64)
    const cc0Url = 'https://creativecommons.org/publicdomain/zero/1.0/'
    const pdmUrl = 'https://creativecommons.org/publicdomain/mark/1.0/'
    const pdmMetaHash = await sourceRightsMetadataKey({
      rightsProvenance: 'html_license',
      license: 'PDM-1.0',
      licenseUrl: pdmUrl,
    })

    const targets = [
      {
        label: 'mid-segment',
        encodedSubmitted: 'https://r3a3.example.org/ma%6Eual',
        canonicalPath: 'https://r3a3.example.org/manual',
        destUrl: 'https://r3a3-dest.example.org/handbook-1',
        secret: 'PRIOR_FORMAT_MID_SEGMENT_SECRET',
      },
      {
        label: 'deep-path',
        encodedSubmitted: 'https://r3a3.example.org/a/b/c/d/%6Danual',
        canonicalPath: 'https://r3a3.example.org/a/b/c/d/manual',
        destUrl: 'https://r3a3-dest.example.org/handbook-2',
        secret: 'PRIOR_FORMAT_DEEP_PATH_SECRET',
      },
    ] as const

    // Seed the 2 prior-format already-keyed redirected snapshots PLUS 16 other prior-format already-keyed snapshots
    // (total 18 > inline limit 16) WITHOUT phaseGSnapshotRightsKeys rows and WITHOUT rightsKeysIndexed!
    const targetSnapIds: Array<{ label: string, canonicalPath: string, snapId: Id<'learnSourceSnapshots'>, expectedReprKey: string }> = []
    await t.run(async (ctx) => {
      for (const target of targets) {
        const subPathKey = (await sourceRightsKey(target.encodedSubmitted))!
        const subReprKey = (await sourceRepresentationRightsKey(target.encodedSubmitted))!
        const dstPathKey = (await sourceRightsKey(target.destUrl))!
        const dstReprKey = (await sourceRepresentationRightsKey(target.destUrl))!
        const idRow = await ctx.db.insert('learnSourceIdentities', {
          userId: identity.tokenIdentifier,
          learningVoidId,
          origin: 'user_url',
          externalKey: `r3a3-${target.label}`,
          canonicalUrl: target.encodedSubmitted,
          publicLocator: 'https://r3a3.example.org/',
          privateLocator: target.encodedSubmitted,
        })
        const snapId = await ctx.db.insert('learnSourceSnapshots', {
          userId: identity.tokenIdentifier,
          sourceIdentityId: idRow,
          learningVoidId,
          blueprintRevisionId,
          revision: 1,
          recordRevision: 2,
          status: 'evaluated',
          effectiveStatus: 'evaluated',
          contentHash: h1,
          publicLocator: 'https://r3a3-dest.example.org/',
          privateLocator: target.destUrl,
          contentType: 'text/html',
          rightsStatus: 'permitted',
          rightsProvenance: 'html_license',
          rightsPolicyVersion: 'learn-v2.rights.v2',
          fetchPolicyVersion: 'learn-v2.fetch.v2',
          conflictStatus: 'clear',
          // Prior-format already-keyed snapshot (e.g. from pre-phaseGSnapshotRightsKeys commit):
          // has publicAccess + publicRightsKey + hasRedirectHops, NO phaseGSnapshotRightsKeys, NO rightsKeysIndexed!
          publicAccess: {
            submitted: { key: subPathKey, revision: 0, pathOnly: true },
            fetched: { key: dstPathKey, revision: 0, pathOnly: true },
            hops: [
              { key: dstPathKey, revision: 0, pathOnly: true },
              { key: subPathKey, revision: 0, pathOnly: true },
              { key: dstReprKey, revision: 0 },
            ],
            rightsMetadataHash: pdmMetaHash,
            backfilled: true,
          },
          publicRightsKey: dstReprKey,
          publicRightsRevision: 0,
          hasRedirectHops: true,
          createdAt: now,
          updatedAt: now,
        })
        await ctx.db.insert('learnSourceExcerpts', {
          userId: identity.tokenIdentifier,
          sourceSnapshotId: snapId,
          locator: 'https://r3a3-dest.example.org/',
          privateLocator: target.destUrl,
          excerpt: target.secret,
          rightsStatus: 'permitted',
          trustClassification: 'untrusted_source_data',
        })
        targetSnapIds.push({ label: target.label, canonicalPath: target.canonicalPath, snapId, expectedReprKey: subReprKey })
      }

      for (let i = 0; i < 16; i++) {
        const url = `https://r3a3-other.example.org/doc-${i}`
        const pKey = (await sourceRightsKey(url))!
        const rKey = (await sourceRepresentationRightsKey(url))!
        const idRow = await ctx.db.insert('learnSourceIdentities', {
          userId: identity.tokenIdentifier,
          learningVoidId,
          origin: 'user_url',
          externalKey: `r3a3-other-${i}`,
          canonicalUrl: url,
          publicLocator: 'https://r3a3-other.example.org/',
          privateLocator: url,
        })
        await ctx.db.insert('learnSourceSnapshots', {
          userId: identity.tokenIdentifier,
          sourceIdentityId: idRow,
          learningVoidId,
          blueprintRevisionId,
          revision: 1,
          recordRevision: 2,
          status: 'evaluated',
          effectiveStatus: 'evaluated',
          contentHash: h1,
          publicLocator: 'https://r3a3-other.example.org/',
          privateLocator: url,
          contentType: 'text/html',
          rightsStatus: 'permitted',
          rightsProvenance: 'html_license',
          rightsPolicyVersion: 'learn-v2.rights.v2',
          fetchPolicyVersion: 'learn-v2.fetch.v2',
          conflictStatus: 'clear',
          publicAccess: {
            submitted: { key: pKey, revision: 0, pathOnly: true },
            fetched: { key: pKey, revision: 0, pathOnly: true },
            hops: [{ key: pKey, revision: 0, pathOnly: true }, { key: rKey, revision: 0 }],
            rightsMetadataHash: pdmMetaHash,
          },
          publicRightsKey: rKey,
          publicRightsRevision: 0,
          createdAt: now + i,
          updatedAt: now + i,
        })
      }
    })

    // Confirm ZERO phaseGSnapshotRightsKeys rows exist pre-migration.
    expect(await t.run(ctx => ctx.db.query('phaseGSnapshotRightsKeys').collect())).toEqual([])

    // Enable Phase G -> readiness gate MUST detect the 18 unindexed prior-format snapshots and fail closed!
    phaseGFlags.enabled = true
    expect(await t.run(ctx => hasPendingPhaseGProvenanceBackfillOverflow(ctx))).toBe(true)
    const blockedStore = await t.mutation(internal.learnPhaseGSearch.storeVerifiedSharedPublicSource, {
      canonicalUrl: targets[0].canonicalPath,
      publicLocator: targets[0].canonicalPath,
      title: 'Blocked Until Backfilled',
      attribution: 'Publisher (CC0-1.0)',
      license: 'CC0-1.0',
      licenseUrl: cc0Url,
      rightsProvenance: 'html_license',
      rightsPolicyVersion: 'learn-v2.rights.v2',
      contentHash: h1,
      contentType: 'text/html',
      verifiedExcerpt: 'Should fail closed before migration.',
      nowMs: now + 100,
    })
    expect(blockedStore).toMatchObject({ kind: 'rejected', reason: 'provenance_backfill_required' })

    // Run registered backfillPhaseGSourceProvenance -> MUST index all 18 prior-format snapshots!
    const bf = await t.mutation(internal.learnPhaseGSearch.backfillPhaseGSourceProvenance, {
      batchSize: 32,
      scheduleContinuation: false,
    })
    expect(bf).toMatchObject({ ok: true, backfilledWeb: 18, hasMore: false })
    expect(await t.run(ctx => hasPendingPhaseGProvenanceBackfillOverflow(ctx))).toBe(false)

    // Verify phaseGSnapshotRightsKeys populated for BOTH /ma%6Eual and /a/b/c/d/%6Danual (normalized reprKey)!
    for (const target of targetSnapIds) {
      const snapRow = await t.run(ctx => ctx.db.get(target.snapId))
      expect(snapRow?.rightsKeysIndexed, `${target.label} rightsKeysIndexed`).toBe(true)
      const keyRows = await t.run(ctx => ctx.db.query('phaseGSnapshotRightsKeys')
        .withIndex('by_sourceSnapshotId', q => q.eq('sourceSnapshotId', target.snapId))
        .collect())
      expect(keyRows.some(r => r.rightsKey === target.expectedReprKey && r.rightsStatus === 'permitted'), `${target.label} normalized reprKey indexed`).toBe(true)
    }

    const countInvalidationJobs = async () =>
      (await t.run(ctx => ctx.db.system.query('_scheduled_functions').collect()))
        .filter(j => j.name === 'learnPhaseGSearch:invalidateSharedPublicSourceRights').length
    const latestObs = async () =>
      (await t.run(ctx => ctx.db.query('phaseGSharedPublicSources').withIndex('by_observationVersion').order('desc').first()))?.observationVersion ?? 0

    // Deliver matching canonical observations on /manual and /a/b/c/d/manual (CC0 vs PDM) ->
    // MUST schedule cleanup and physically erase stored excerpt bytes & private locators!
    for (const target of targetSnapIds) {
      const jobsBefore = await countInvalidationJobs()
      const stored = await t.mutation(internal.learnPhaseGSearch.storeVerifiedSharedPublicSource, {
        canonicalUrl: target.canonicalPath,
        publicLocator: target.canonicalPath,
        title: `Canonical ${target.label}`,
        attribution: 'Publisher (CC0-1.0)',
        license: 'CC0-1.0',
        licenseUrl: cc0Url,
        rightsProvenance: 'html_license',
        rightsPolicyVersion: 'learn-v2.rights.v2',
        contentHash: h1,
        contentType: 'text/html',
        verifiedExcerpt: `Fresh CC0 ${target.label} excerpt.`,
        fetch: { observationVersion: await latestObs(), urls: [target.canonicalPath] },
        nowMs: now + 1_000,
      })
      expect(stored.kind).toMatch(/stored|updated/u)
      expect(await countInvalidationJobs(), `${target.label} cleanup scheduled`).toBeGreaterThan(jobsBefore)
      await t.finishAllScheduledFunctions(vi.runAllTimers, 300)

      const snapAfter = await t.run(ctx => ctx.db.get(target.snapId))
      expect(snapAfter, `${target.label} purged`).toMatchObject({
        rightsStatus: 'prohibited',
        effectiveStatus: 'unavailable',
      })
      expect(snapAfter?.privateLocator, `${target.label} snapshot privateLocator erased`).toBeUndefined()
      expect(snapAfter?.evidencePurgedAt, `${target.label} evidencePurgedAt`).toBeDefined()
      const excerpts = await t.run(ctx => ctx.db.query('learnSourceExcerpts')
        .withIndex('by_userId_and_sourceSnapshotId', q => q.eq('userId', identity.tokenIdentifier).eq('sourceSnapshotId', target.snapId))
        .collect())
      expect(excerpts.every(e => e.excerpt === undefined && e.privateLocator === undefined), `${target.label} excerpt bytes & privateLocator erased`).toBe(true)
      const remainingKeys = await t.run(ctx => ctx.db.query('phaseGSnapshotRightsKeys')
        .withIndex('by_sourceSnapshotId', q => q.eq('sourceSnapshotId', target.snapId))
        .collect())
      expect(remainingKeys, `${target.label} rights keys removed`).toEqual([])
      expect((await owner.query(api.learnV2Sources.getSource, { sourceSnapshotId: target.snapId }))?.contentHash).toBeUndefined()
    }
  }, 30_000)
})
