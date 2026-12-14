/// <reference types="vite/client" />
import { Readable } from 'node:stream'
import { convexTest } from 'convex-test'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { getFunctionName } from 'convex/server'
import { api, internal } from './_generated/api'
import type { Id } from './_generated/dataModel'
import type { ActionCtx } from './_generated/server'
import schema from './schema'
import { orchestratePhaseGDiscovery, projectPhaseGDiscoveryResultForClient } from './learnPhaseGDiscoveryAction'
import { PHASE_G_EXA_LITE_MAX_CHARGE_MICRO_USD, PHASE_G_MONTHLY_BUDGET_MICRO_USD, utcMonthEndMs, utcMonthKeyFromTimestamp, utcMonthStartMs } from './learnPhaseGSearch'
import * as safeFetchModule from '../server/utils/learn-v2-safe-fetch'
import type { FetchLike } from '../server/utils/learn-phase-g-adapters'
import { seedMeasurementStorage } from '../tests/fixtures/learn-v2-measurement-storage'
import { LEARN_PHASE_G_STORAGE_VERSION, LEARN_PHASE_G_WATERFALL_POLICY_VERSION } from '../shared/learn-phase-g-capabilities'
import { T2_REQUIRED_LABEL, validateT2TeachingBlock } from '../shared/learn-phase-g-discovery'
import { LEARN_V2_FETCH_POLICY_VERSION, LEARN_V2_RIGHTS_POLICY_VERSION, SafeFetchError, type SafeFetchResult } from '../server/utils/learn-v2-safe-fetch'

const phaseGFlags = vi.hoisted(() => ({
  enabled: true,
  actualHasPhaseG: false,
  sharedPublicSourceCache: false,
  nominatedUrlDiscovery: false,
  citationHopDiscovery: false,
  freeWebSearch: false,
  measurementResponses: false,
  paid: true,
}))

vi.mock('../shared/learn-v2-measurement-storage-manifest', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../shared/learn-v2-measurement-storage-manifest')>()
  return {
    ...actual,
    get LEARN_MEASUREMENT_CAPABILITIES() {
      return {
        ...actual.LEARN_MEASUREMENT_CAPABILITIES,
        responses: phaseGFlags.measurementResponses,
      }
    },
  }
})

vi.mock('../shared/learn-phase-g-capabilities', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../shared/learn-phase-g-capabilities')>()
  phaseGFlags.actualHasPhaseG = actual.HAS_PHASE_G_CAPABILITIES
  return {
    ...actual,
    get HAS_PHASE_G_CAPABILITIES() {
      return phaseGFlags.enabled
    },
    get LEARN_PHASE_G_CAPABILITIES() {
      return {
        discoveryWaterfall: phaseGFlags.enabled,
        sharedPublicSourceCache: phaseGFlags.enabled && phaseGFlags.sharedPublicSourceCache,
        curatedOerCatalog: phaseGFlags.enabled,
        nominatedUrlDiscovery: phaseGFlags.enabled && phaseGFlags.nominatedUrlDiscovery,
        citationHopDiscovery: phaseGFlags.enabled && phaseGFlags.citationHopDiscovery,
        openDatabaseWikimedia: phaseGFlags.enabled,
        openDatabaseCrossref: phaseGFlags.enabled,
        freeWebSearch: phaseGFlags.enabled && phaseGFlags.freeWebSearch,
        paidOverflowExaLite: phaseGFlags.enabled && phaseGFlags.paid,
        sharedReservationLedger: phaseGFlags.enabled,
      }
    },
  }
})

const modules = import.meta.glob('./**/*.ts')
function _createTestConvex() {
  return convexTest(schema, modules)
}
type TestConvex = ReturnType<typeof _createTestConvex>

const OWNER = { tokenIdentifier: 'https://auth.example.com|phase-g-action-owner', name: 'Action Owner' }

function makeSafeFetchSuccess(
  url: string,
  rightsStatus: 'permitted' | 'unknown' | 'prohibited' = 'permitted',
  excerptText?: string,
  extra: { title?: string, license?: string, licenseUrl?: string } = {},
): SafeFetchResult {
  return {
    finalUrl: url,
    publicLocator: url,
    contentHash: `hash-${url}-${rightsStatus}-${excerptText?.length ?? 0}`,
    contentType: 'text/html',
    wireBytes: 256,
    decodedBytes: 256,
    title: extra.title,
    license: extra.license,
    licenseUrl: extra.licenseUrl,
    excerpt: rightsStatus === 'permitted'
      ? (excerptText ?? `Verified publisher excerpt for ${url}`)
      : excerptText,
    trustClassification: 'untrusted_source_data',
    rights: {
      status: rightsStatus,
      provenance: rightsStatus === 'permitted' ? 'html_license' : rightsStatus === 'prohibited' ? 'noarchive' : 'none',
      policyVersion: LEARN_V2_RIGHTS_POLICY_VERSION,
    },
    fetchPolicyVersion: LEARN_V2_FETCH_POLICY_VERSION,
  }
}

async function seedApprovedActionProfiles(
  t: TestConvex,
  now: number,
  options: {
    exaVerifiedNoChargeHttpStatuses?: number[]
  } = {},
) {
  const monthKey = utcMonthKeyFromTimestamp(now)
  const start = utcMonthStartMs(monthKey)
  const end = utcMonthEndMs(monthKey)

  await t.mutation(internal.learnPhaseGSearch.upsertApprovedProviderProfile, {
    provider: 'web_exa_lite',
    providerAccountKey: 'exa-action-approved',
    profileVersion: `exa-${monthKey}-v1`,
    approvalStatus: 'approved',
    approvedBy: 'owner-operator',
    billingMode: 'paid',
    windowKind: 'utc_month',
    windowStartsAt: start,
    windowEndsAt: end,
    providerWindowKey: monthKey,
    maxRequestsPerWindow: 10_000,
    maxSpendMicroUsdPerWindow: PHASE_G_MONTHLY_BUDGET_MICRO_USD,
    maxChargeMicroUsdPerRequest: PHASE_G_EXA_LITE_MAX_CHARGE_MICRO_USD,
    costHeadroomMicroUsd: 0,
    maxConcurrentDispatches: 1,
    rateLimitRequests: 10,
    rateLimitWindowMs: 60_000,
    requireDispatchLease: true,
    ...(options.exaVerifiedNoChargeHttpStatuses
      ? { verifiedNoChargeHttpStatuses: options.exaVerifiedNoChargeHttpStatuses }
      : {}),
    enabled: true,
    nowMs: now,
  })

  const freeSpecs: Array<{
    provider: 'curated_oer_catalog' | 'shared_public_source' | 'nominated_url' | 'citation_hop' | 'open_database_wikimedia' | 'open_database_crossref' | 'free_web_search' | 'publisher_safe_fetch'
    maxConcurrent: number
    rateReqs: number
    rateWindowMs: number
  }> = [
    { provider: 'curated_oer_catalog', maxConcurrent: 3, rateReqs: 60, rateWindowMs: 60_000 },
    { provider: 'shared_public_source', maxConcurrent: 3, rateReqs: 60, rateWindowMs: 60_000 },
    { provider: 'nominated_url', maxConcurrent: 3, rateReqs: 60, rateWindowMs: 60_000 },
    { provider: 'citation_hop', maxConcurrent: 3, rateReqs: 60, rateWindowMs: 60_000 },
    { provider: 'open_database_wikimedia', maxConcurrent: 3, rateReqs: 200, rateWindowMs: 60_000 },
    { provider: 'open_database_crossref', maxConcurrent: 3, rateReqs: 3, rateWindowMs: 1_000 },
    { provider: 'free_web_search', maxConcurrent: 2, rateReqs: 30, rateWindowMs: 60_000 },
    { provider: 'publisher_safe_fetch', maxConcurrent: 3, rateReqs: 60, rateWindowMs: 60_000 },
  ]
  for (const spec of freeSpecs) {
    await t.mutation(internal.learnPhaseGSearch.upsertApprovedProviderProfile, {
      provider: spec.provider,
      providerAccountKey: 'keyless-approved',
      profileVersion: `${spec.provider}-${monthKey}-v1`,
      approvalStatus: 'approved',
      approvedBy: 'owner-operator',
      billingMode: 'free',
      windowKind: 'utc_month',
      windowStartsAt: start,
      windowEndsAt: end,
      providerWindowKey: monthKey,
      maxRequestsPerWindow: 100_000,
      maxSpendMicroUsdPerWindow: 0,
      maxChargeMicroUsdPerRequest: 0,
      costHeadroomMicroUsd: 0,
      maxConcurrentDispatches: spec.maxConcurrent,
      rateLimitRequests: spec.rateReqs,
      rateLimitWindowMs: spec.rateWindowMs,
      requireDispatchLease: false,
      enabled: true,
      nowMs: now,
    })
  }
}

async function seedEntitledScope(
  t: TestConvex,
  options: {
    entitled?: boolean
    title?: string
    sourcePolicy?: 'folder_only' | 'folder_plus_web' | 'web_only'
    withAcceptedUrls?: Array<string | { url: string, filename?: string }>
    withOpenTest?: boolean
    withDeletionTombstone?: boolean
    seedProfiles?: boolean
    exaVerifiedNoChargeHttpStatuses?: number[]
    gapObjectiveCount?: number
  } = {},
) {
  const now = Date.UTC(2026, 11, 9, 12, 0, 0)
  if (options.seedProfiles !== false && phaseGFlags.enabled) {
    await seedApprovedActionProfiles(t, now, {
      exaVerifiedNoChargeHttpStatuses: options.exaVerifiedNoChargeHttpStatuses,
    })
  }
  return await t.run(async (ctx) => {
    const userId = await ctx.db.insert('users', {
      tokenIdentifier: OWNER.tokenIdentifier,
      name: OWNER.name,
      ...(options.entitled !== false
        ? { learnV2Entitlement: { enabled: true, updatedAt: now } }
        : {}),
    })
    const folderId = await ctx.db.insert('folders', {
      userId: OWNER.tokenIdentifier,
      name: 'Discovery Folder',
      documentCount: 0,
    })
    const learningVoidId = await ctx.db.insert('learningVoids', {
      userId: OWNER.tokenIdentifier,
      folderId,
      title: options.title ?? 'Quantum braiding of nonabelian anyons',
      status: 'sourcing',
      revision: 1,
      createdAt: now,
      updatedAt: now,
    })
    const blueprintId = await ctx.db.insert('learnBlueprints', {
      userId: OWNER.tokenIdentifier,
      learningVoidId,
      revision: 1,
      createdAt: now,
    })
    const blueprintRevisionId = await ctx.db.insert('learnBlueprintRevisions', {
      userId: OWNER.tokenIdentifier,
      blueprintId,
      learningVoidId,
      revision: 1,
      recordRevision: 1,
      status: 'source_review',
      sourcePolicy: options.sourcePolicy ?? 'folder_plus_web',
      createdAt: now,
      updatedAt: now,
    })

    const gapCount = options.gapObjectiveCount ?? 0
    for (let i = 0; i < gapCount; i++) {
      await ctx.db.insert('learnObjectives', {
        userId: OWNER.tokenIdentifier,
        blueprintRevisionId,
        order: i,
        title: `${options.title ?? 'Quantum Braiding Nonabelian Anyons'} Objective ${i + 1}`,
        coverage: 'gap',
      })
    }

    for (let index = 0; index < (options.withAcceptedUrls?.length ?? 0); index++) {
      const entry = options.withAcceptedUrls![index]!
      const url = typeof entry === 'string' ? entry : entry.url
      const filename = typeof entry === 'string' ? undefined : entry.filename
      const identityId = await ctx.db.insert('learnSourceIdentities', {
        userId: OWNER.tokenIdentifier,
        learningVoidId,
        origin: 'user_url',
        externalKey: `accepted:${index}`,
        publicLocator: url,
      })
      await ctx.db.insert('learnSourceSnapshots', {
        userId: OWNER.tokenIdentifier,
        sourceIdentityId: identityId,
        learningVoidId,
        blueprintRevisionId,
        revision: 1,
        recordRevision: 1,
        status: 'user_accepted',
        effectiveStatus: 'user_accepted',
        publicLocator: url,
        ...(filename ? { filename } : {}),
        contentHash: `accepted-hash-${index}`,
        contentType: 'text/html',
        rightsStatus: 'permitted',
        rightsProvenance: 'html_license',
        createdAt: now,
      })
    }

    if (options.withOpenTest) {
      const seeded = await seedMeasurementStorage(ctx, OWNER.tokenIdentifier)
      await ctx.db.patch(seeded.rows.learnAssessmentOpportunities, {
        phase: 'test_open',
        submissionId: undefined,
        closeAt: now + 60_000,
      })
    }

    if (options.withDeletionTombstone) {
      await ctx.db.insert('accountDeletionJobs', {
        userId: OWNER.tokenIdentifier,
        status: 'active',
        phase: 'documents',
        startedAt: now,
        updatedAt: now,
      })
    }

    return {
      userId,
      folderId,
      learningVoidId,
      blueprintRevisionId,
      now,
      teachingScope: {
        kind: 'blueprint' as const,
        learningVoidId,
        blueprintRevisionId,
        expectedVoidRevision: 1,
        expectedBlueprintRecordRevision: 1,
      },
    }
  })
}

function makeActionCtx(t: TestConvex, authenticated = true): Pick<ActionCtx, 'auth' | 'runQuery' | 'runMutation'> {
  const client = authenticated ? t.withIdentity(OWNER) : t
  return {
    auth: {
      getUserIdentity: async () => authenticated ? { ...OWNER, subject: 'phase-g-action-owner', issuer: 'https://auth.example.com' } : null,
    },
    runQuery: ((ref: Parameters<ActionCtx['runQuery']>[0], ...args: unknown[]) =>
      (client.query as (...params: unknown[]) => Promise<unknown>)(ref, ...args)) as ActionCtx['runQuery'],
    runMutation: ((ref: Parameters<ActionCtx['runMutation']>[0], ...args: unknown[]) =>
      (client.mutation as (...params: unknown[]) => Promise<unknown>)(ref, ...args)) as ActionCtx['runMutation'],
  }
}

beforeEach(() => {
  phaseGFlags.enabled = true
  phaseGFlags.sharedPublicSourceCache = false
  phaseGFlags.nominatedUrlDiscovery = false
  phaseGFlags.citationHopDiscovery = false
  phaseGFlags.freeWebSearch = false
  vi.stubEnv('LEARN_V2_ENABLED', 'true')
  vi.stubEnv('NUXT_BETTER_AUTH_SECRET', 'synthetic-phase-g-action-hmac-secret')
})

afterEach(() => {
  phaseGFlags.paid = true
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
  phaseGFlags.enabled = true
  phaseGFlags.sharedPublicSourceCache = false
  phaseGFlags.nominatedUrlDiscovery = false
  phaseGFlags.citationHopDiscovery = false
  phaseGFlags.freeWebSearch = false
  vi.unstubAllEnvs()
})

describe('Phase G Default-Off Live Discovery Action (#822, #830, ADR-0011, ADR-0014)', () => {
  test('short-circuits with ZERO DB reads/writes and ZERO network calls when HAS_PHASE_G_CAPABILITIES === false', async () => {
    expect(phaseGFlags.actualHasPhaseG).toBe(false)
    phaseGFlags.enabled = false

    const t = convexTest(schema, modules)
    const scope = await seedEntitledScope(t, { seedProfiles: false })
    const fetcher = vi.fn<FetchLike>()
    const safeFetch = vi.fn<(url: string) => Promise<SafeFetchResult>>()
    const runQuery = vi.fn()
    const runMutation = vi.fn()

    const result = await orchestratePhaseGDiscovery(
      {
        auth: { getUserIdentity: async () => ({ ...OWNER, subject: 'sub', issuer: 'iss' }) },
        runQuery,
        runMutation,
      },
      {
        teachingScope: scope.teachingScope,
        idempotencyKey: 'off-parity-key-1',
      },
      { fetcher, safeFetch },
    )

    expect(result).toMatchObject({
      ok: false,
      enabled: false,
      coverageMet: false,
      stoppedAtStage: 'exhausted_t2_fallback',
      candidates: [],
      totalCostMicroUsd: 0,
      allowLabelledT2Teaching: true,
      reason: 'phase_g_disabled',
    })
    expect(runQuery).not.toHaveBeenCalled()
    expect(runMutation).not.toHaveBeenCalled()
    expect(fetcher).not.toHaveBeenCalled()
    expect(safeFetch).not.toHaveBeenCalled()
  })

  test('derives search terms server-side, screens private titles, enforces folder_only, tombstone, entitlement, and live test_open denial before any egress', async () => {
    const t = convexTest(schema, modules)
    const fetcher = vi.fn<FetchLike>()
    const safeFetch = vi.fn<(url: string) => Promise<SafeFetchResult>>()

    // 1. Privacy screen blocks PII/secret Void title before any provider egress
    const scope = await seedEntitledScope(t, { title: 'contact alice@example.com about notes' })
    await expect(orchestratePhaseGDiscovery(
      makeActionCtx(t),
      {
        teachingScope: scope.teachingScope,
        idempotencyKey: 'priv-query-1',
      },
      { fetcher, safeFetch, nowMs: () => scope.now },
    )).rejects.toThrow('Public search query denied')
    expect(fetcher).not.toHaveBeenCalled()

    // 2. folder_only Blueprint sourcePolicy blocks web discovery
    const tFolderOnly = convexTest(schema, modules)
    const folderOnlyScope = await seedEntitledScope(tFolderOnly, {
      title: 'Eigenvalues in Linear Algebra',
      sourcePolicy: 'folder_only',
    })
    await expect(orchestratePhaseGDiscovery(
      makeActionCtx(tFolderOnly),
      {
        teachingScope: folderOnlyScope.teachingScope,
        idempotencyKey: 'folder-only-1',
      },
      { fetcher, safeFetch, nowMs: () => folderOnlyScope.now },
    )).rejects.toThrow('Web research is disabled by this source policy')

    // 3. Account deletion tombstone blocks discovery
    const tDeleting = convexTest(schema, modules)
    const deletingScope = await seedEntitledScope(tDeleting, {
      title: 'Eigenvalues in Linear Algebra',
      withDeletionTombstone: true,
    })
    await expect(orchestratePhaseGDiscovery(
      makeActionCtx(tDeleting),
      {
        teachingScope: deletingScope.teachingScope,
        idempotencyKey: 'tombstone-1',
      },
      { fetcher, safeFetch, nowMs: () => deletingScope.now },
    )).rejects.toThrow('Account deletion is in progress')

    // 4. Live open assessment test denies discovery with allowLabelledT2Teaching: false and 0 egress
    const tTestOpen = convexTest(schema, modules)
    const testOpenScope = await seedEntitledScope(tTestOpen, {
      title: 'Eigenvalues in Linear Algebra',
      withOpenTest: true,
    })
    const denied = await orchestratePhaseGDiscovery(
      makeActionCtx(tTestOpen),
      {
        teachingScope: testOpenScope.teachingScope,
        idempotencyKey: 'test-open-1',
      },
      { fetcher, safeFetch, nowMs: () => testOpenScope.now },
    )
    expect(denied).toMatchObject({
      ok: false,
      coverageMet: false,
      allowLabelledT2Teaching: false,
      t2FallbackNotice: null,
      reason: 'assessment_help_denied',
      candidates: [],
    })
    expect(fetcher).not.toHaveBeenCalled()
    expect(safeFetch).not.toHaveBeenCalled()
  })

  test('short-circuits at existing_accepted T0 sources matching objective gap with zero reservations or network calls', async () => {
    const t = convexTest(schema, modules)
    const scope = await seedEntitledScope(t, {
      title: 'Calculus Riemann Sums Integration',
      gapObjectiveCount: 2,
      withAcceptedUrls: [
        { url: 'https://openstax.org/books/calculus-1', filename: 'Calculus Volume 1: Riemann Sums' },
        { url: 'https://openstax.org/books/calculus-2', filename: 'Calculus Volume 2: Integration' },
      ],
    })
    const fetcher = vi.fn<FetchLike>()
    const safeFetch = vi.fn<(url: string) => Promise<SafeFetchResult>>()

    const result = await orchestratePhaseGDiscovery(
      makeActionCtx(t),
      {
        teachingScope: scope.teachingScope,
        idempotencyKey: 'existing-t0-1',
      },
      { fetcher, safeFetch, nowMs: () => scope.now },
    )

    expect(result).toMatchObject({
      ok: true,
      coverageMet: true,
      verifiedCoverageCount: 2,
      stoppedAtStage: 'existing_accepted',
      totalCostMicroUsd: 0,
      allowLabelledT2Teaching: false,
    })
    expect(fetcher).not.toHaveBeenCalled()
    expect(safeFetch).not.toHaveBeenCalled()
    const reservations = await t.run(ctx => ctx.db.query('phaseGSearchReservations').collect())
    expect(reservations).toHaveLength(0)
  })

  test('gates EVERY publisher safeFetch through a $0 single-use permit across Wikimedia -> Crossref without invoking Exa Lite (#830 Req 3)', async () => {
    const t = convexTest(schema, modules)
    const scope = await seedEntitledScope(t, {
      title: 'Quantum Braiding Nonabelian Anyons',
      gapObjectiveCount: 2,
    })
    const calledUrls: string[] = []

    const fetcher: FetchLike = async (input) => {
      const url = String(input)
      calledUrls.push(url)
      if (url.startsWith('https://en.wikipedia.org/w/rest.php/v1/search/page')) {
        return new Response(JSON.stringify({
          pages: [
            { id: 1, key: 'Blocked_By_Robots_1', title: 'Quantum Braiding Blocked' },
            { id: 2, key: 'Verified_Wiki_Page', title: 'Quantum Braiding Nonabelian Anyons' },
            { id: 3, key: 'Skipped_Over_Stage_Cap', title: 'Quantum Braiding Extra' },
          ],
        }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      if (url.startsWith('https://api.crossref.org/works')) {
        return new Response(JSON.stringify({
          message: {
            items: [
              {
                DOI: '10.1000/prohibited-noarchive',
                title: ['Quantum Braiding Prohibited'],
                URL: 'https://doi.org/10.1000/prohibited-noarchive',
                publisher: 'Restricted Press',
              },
              {
                DOI: '10.1000/verified-paper',
                title: ['Nonabelian Anyons Braiding Paper'],
                URL: 'https://doi.org/10.1000/verified-paper',
              },
            ],
          },
        }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      throw new Error(`Unexpected fetch URL: ${url}`)
    }

    const safeFetch = vi.fn(async (url: string): Promise<SafeFetchResult> => {
      if (url.includes('Blocked_By_Robots')) throw new SafeFetchError('robots_denied')
      if (url.includes('prohibited-noarchive')) return makeSafeFetchSuccess(url, 'prohibited')
      return makeSafeFetchSuccess(url, 'permitted', `Verified excerpt on quantum braiding nonabelian anyons from ${url}`)
    })

    const result = await orchestratePhaseGDiscovery(
      makeActionCtx(t),
      {
        teachingScope: scope.teachingScope,
        idempotencyKey: 'wiki-crossref-verified-1',
      },
      {
        fetcher,
        safeFetch,
        env: { EXA_API_KEY: 'exa_test_secret_key_123456' },
        nowMs: () => scope.now,
      },
    )

    expect(result).toMatchObject({
      ok: true,
      coverageMet: true,
      verifiedCoverageCount: 2,
      stoppedAtStage: 'open_database_crossref',
      totalCostMicroUsd: 0,
      allowLabelledT2Teaching: false,
    })
    expect(result.candidates.map(c => c.url)).toEqual([
      'https://en.wikipedia.org/wiki/Verified_Wiki_Page',
      'https://doi.org/10.1000/verified-paper',
    ])
    const clientProjected = await projectPhaseGDiscoveryResultForClient(result)
    expect(clientProjected.candidates[1]?.publisher).toBeUndefined()
    expect(JSON.stringify(clientProjected)).not.toContain('Crossref')
    // Paid Exa Lite was NEVER called because verified free coverage reached threshold!
    expect(calledUrls.some(url => url.includes('api.exa.ai'))).toBe(false)
    expect(safeFetch).toHaveBeenCalledTimes(4)
    expect(safeFetch.mock.calls.some(([url]) => url.includes('Skipped_Over_Stage_Cap'))).toBe(false)

    // Verify ALL 4 publisher safeFetch attempts were gated by $0 publisher_safe_fetch permits!
    const reservations = await t.run(ctx => ctx.db.query('phaseGSearchReservations').collect())
    const publisherPermits = reservations.filter(row => row.provider === 'publisher_safe_fetch')
    expect(publisherPermits).toHaveLength(4)
    expect(publisherPermits.every(row => row.maxChargeMicroUsd === 0 && row.settledMicroUsd === 0 && row.status === 'settled_no_charge')).toBe(true)
    // Every new reservation stores keyed HMAC queryFingerprint (never unkeyed queryDigest)!
    expect(reservations.every(row => row.queryDigest === undefined && row.queryFingerprint?.startsWith('hmac-sha256:'))).toBe(true)
  })

  test('executes paid Exa Lite overflow under single-use permit, holds on bare HTTP 401 unless approved profile authorizes no-charge, and persists Retry-After cooldown (#830 Req 2)', async () => {
    const t = convexTest(schema, modules)
    const scope = await seedEntitledScope(t, {
      title: 'Obscure Photonic Quasicrystals',
      gapObjectiveCount: 1,
    })

    // 1. Successful paid Exa Lite overflow when free stages return 0 candidates
    const successFetcher: FetchLike = async (input) => {
      const url = String(input)
      if (url.startsWith('https://en.wikipedia.org/')) {
        return new Response(JSON.stringify({ pages: [] }), { status: 200 })
      }
      if (url.startsWith('https://api.crossref.org/')) {
        return new Response(JSON.stringify({ message: { items: [] } }), { status: 200 })
      }
      if (url === 'https://api.exa.ai/search') {
        return new Response(JSON.stringify({
          requestId: 'exa-req-verified-1',
          costDollars: { total: 0.0025 },
          results: [
            { url: 'https://verified.example.org/lesson-1', title: 'Obscure Photonic Quasicrystals Lesson 1', score: 0.91 },
          ],
        }), { status: 200 })
      }
      throw new Error(`Unexpected URL: ${url}`)
    }

    const paidSuccess = await orchestratePhaseGDiscovery(
      makeActionCtx(t),
      {
        teachingScope: scope.teachingScope,
        idempotencyKey: 'exa-success-1',
      },
      {
        fetcher: successFetcher,
        safeFetch: async url => makeSafeFetchSuccess(url, 'permitted', 'Photonic quasicrystals diffraction patterns explained.'),
        env: { EXA_API_KEY: 'exa_test_secret_key_123456' },
        nowMs: () => scope.now,
      },
    )

    expect(paidSuccess).toMatchObject({
      ok: true,
      coverageMet: true,
      verifiedCoverageCount: 1,
      stoppedAtStage: 'web_exa_lite',
      totalCostMicroUsd: PHASE_G_EXA_LITE_MAX_CHARGE_MICRO_USD,
      allowLabelledT2Teaching: false,
    })
    const projectedSuccess = await projectPhaseGDiscoveryResultForClient(paidSuccess)
    const serializedProjected = JSON.stringify(projectedSuccess)
    expect(projectedSuccess).not.toHaveProperty('totalCostMicroUsd')
    expect(projectedSuccess).not.toHaveProperty('traces')
    expect(projectedSuccess).not.toHaveProperty('stoppedAtStage')
    expect(serializedProjected).not.toContain('web_exa_lite')
    expect(serializedProjected).not.toContain('exa-req-verified-1')
    expect(serializedProjected).not.toContain('4000')
    expect(serializedProjected).not.toContain('costMicroUsd')
    expect(projectedSuccess.candidates[0]?.id).toMatch(/^cand:[0-9a-f]{16}$/)
    expect(projectedSuccess.candidates[0]?.url).toBe('https://verified.example.org/')

    // 2. Bare HTTP 401 on paid Exa Lite retains FULL 4,000 micro-USD ambiguous hold when active profile
    // does NOT list 401 in verifiedNoChargeHttpStatuses (#830 Req 2)!
    const auth401Fetcher: FetchLike = async (input) => {
      const url = String(input)
      if (url.startsWith('https://en.wikipedia.org/')) return new Response(JSON.stringify({ pages: [] }), { status: 200 })
      if (url.startsWith('https://api.crossref.org/')) return new Response(JSON.stringify({ message: { items: [] } }), { status: 200 })
      if (url === 'https://api.exa.ai/search') return new Response('Unauthorized', { status: 401 })
      throw new Error(`Unexpected URL: ${url}`)
    }

    const paid401Hold = await orchestratePhaseGDiscovery(
      makeActionCtx(t),
      {
        teachingScope: scope.teachingScope,
        idempotencyKey: 'exa-401-ambiguous-2',
      },
      {
        fetcher: auth401Fetcher,
        safeFetch: async url => makeSafeFetchSuccess(url, 'permitted', 'Photonic quasicrystals'),
        env: { EXA_API_KEY: 'exa_test_secret_key_123456' },
        nowMs: () => scope.now + 1_000,
      },
    )

    expect(paid401Hold).toMatchObject({
      ok: true,
      coverageMet: false,
      stoppedAtStage: 'exhausted_t2_fallback',
      allowLabelledT2Teaching: true,
    })
    const ledgerAfter401 = await t.query(internal.learnPhaseGSearch.getBudgetLedgerStatus, {
      productMonthKey: '2026-12',
    }) as Record<string, unknown>
    expect(ledgerAfter401).toMatchObject({
      consumedMicroUsd: PHASE_G_EXA_LITE_MAX_CHARGE_MICRO_USD,
      reservedMicroUsd: PHASE_G_EXA_LITE_MAX_CHARGE_MICRO_USD,
      unresolvedHoldCount: 1,
    })

    // 3. When approved profile explicitly declares verifiedNoChargeHttpStatuses: [401], HTTP 401 releases hold cleanly!
    const tVerified401 = convexTest(schema, modules)
    const verified401Scope = await seedEntitledScope(tVerified401, {
      title: 'Obscure photonic quasicrystals diffraction',
      exaVerifiedNoChargeHttpStatuses: [401],
    })
    await orchestratePhaseGDiscovery(
      makeActionCtx(tVerified401),
      {
        teachingScope: verified401Scope.teachingScope,
        idempotencyKey: 'exa-401-verified-no-charge',
      },
      {
        fetcher: auth401Fetcher,
        safeFetch: async url => makeSafeFetchSuccess(url, 'permitted', 'Photonic quasicrystals'),
        env: { EXA_API_KEY: 'exa_test_secret_key_123456' },
        nowMs: () => verified401Scope.now,
      },
    )
    const ledgerVerified401 = await tVerified401.query(internal.learnPhaseGSearch.getBudgetLedgerStatus, {
      productMonthKey: '2026-12',
    }) as Record<string, unknown>
    expect(ledgerVerified401).toMatchObject({
      consumedMicroUsd: 0,
      reservedMicroUsd: 0,
      unresolvedHoldCount: 0,
    })

    // 4. Transient Wikimedia error (429 with Retry-After) persists cooldown AND never escalates to paid Exa Lite!
    const tRateLimited = convexTest(schema, modules)
    const rateScope = await seedEntitledScope(tRateLimited, {
      title: 'Obscure photonic quasicrystals diffraction',
    })
    const exaCalledOnFreeError = vi.fn()
    const freeErrorFetcher: FetchLike = async (input) => {
      const url = String(input)
      if (url.startsWith('https://en.wikipedia.org/')) {
        return new Response('Too Many Requests', { status: 429, headers: { 'retry-after': '45' } })
      }
      if (url.startsWith('https://api.crossref.org/')) {
        return new Response(JSON.stringify({ message: { items: [] } }), { status: 200 })
      }
      if (url === 'https://api.exa.ai/search') {
        exaCalledOnFreeError()
        return new Response(JSON.stringify({ requestId: 'should-not-run', results: [] }), { status: 200 })
      }
      throw new Error(`Unexpected URL: ${url}`)
    }

    const freeErrorResult = await orchestratePhaseGDiscovery(
      makeActionCtx(tRateLimited),
      {
        teachingScope: rateScope.teachingScope,
        idempotencyKey: 'free-error-no-paid-3',
      },
      {
        fetcher: freeErrorFetcher,
        safeFetch: async url => makeSafeFetchSuccess(url, 'permitted', 'Photonic quasicrystals'),
        env: { EXA_API_KEY: 'exa_test_secret_key_123456' },
        nowMs: () => rateScope.now + 2_000,
      },
    )

    expect(exaCalledOnFreeError).not.toHaveBeenCalled()
    expect(freeErrorResult.coverageMet).toBe(false)
    expect(freeErrorResult.allowLabelledT2Teaching).toBe(true)
    expect(freeErrorResult.traces.find(tr => tr.stage === 'web_exa_lite')).toMatchObject({
      attempted: false,
      status: 'skipped',
      reasonCode: 'free_route_transient_error',
    })
    const wikiWindow = await tRateLimited.run(async ctx => await ctx.db
      .query('phaseGSearchProviderWindows')
      .withIndex('by_provider_and_providerAccountKey_and_providerWindowKey', q => q
        .eq('provider', 'open_database_wikimedia')
        .eq('providerAccountKey', 'keyless-approved')
        .eq('providerWindowKey', '2026-12'))
      .unique())
    expect(wikiWindow?.cooldownUntil).toBe(rateScope.now + 2_000 + 45_000)
  })

  test('enforces global kill switch, mid-flight revocation before atomic delivery commit, excerpt-less unknown rejection, and origin-only/filtered accepted snapshots', async () => {
    const t = convexTest(schema, modules)
    const scope = await seedEntitledScope(t, { title: 'JavaScript Closures and Promises' })

    // 1. Kill switch blocks curated_oer_catalog AND all external safeFetch/provider calls (0 egress)
    await t.mutation(internal.learnPhaseGSearch.setBudgetPeriodStatus, {
      productMonthKey: '2026-12',
      ledgerStatus: 'kill_switched',
      nowMs: scope.now,
    })
    const ksFetcher = vi.fn<FetchLike>()
    const ksSafeFetch = vi.fn<(url: string) => Promise<SafeFetchResult>>()
    const ksResult = await orchestratePhaseGDiscovery(
      makeActionCtx(t),
      {
        teachingScope: scope.teachingScope,
        idempotencyKey: 'kill-switch-stops-oer-1',
      },
      { fetcher: ksFetcher, safeFetch: ksSafeFetch, nowMs: () => scope.now },
    )
    expect(ksFetcher).not.toHaveBeenCalled()
    expect(ksSafeFetch).not.toHaveBeenCalled()
    expect(ksResult).toMatchObject({
      ok: true,
      coverageMet: false,
      stoppedAtStage: 'exhausted_t2_fallback',
      candidates: [],
      allowLabelledT2Teaching: true,
      t2FallbackNotice: { reason: 'kill_switch_active' },
    })

    // Re-activate budget period for subsequent assertions.
    await t.mutation(internal.learnPhaseGSearch.setBudgetPeriodStatus, {
      productMonthKey: '2026-12',
      ledgerStatus: 'active',
      nowMs: scope.now + 100,
    })

    // 2. Excerpt-less rightsStatus:'unknown' page does NOT count toward verified coverage (#830 Req 5)!
    const tUnknown = convexTest(schema, modules)
    const unknownScope = await seedEntitledScope(tUnknown, { title: 'Nonabelian anyon braiding topology' })
    const wikiOneFetcher: FetchLike = async (input) => {
      const url = String(input)
      if (url.startsWith('https://en.wikipedia.org/')) {
        return new Response(JSON.stringify({
          pages: [{ id: 1, key: 'Nonabelian_Anyon_Braiding', title: 'Nonabelian Anyon Braiding' }],
        }), { status: 200 })
      }
      if (url.startsWith('https://api.crossref.org/')) {
        return new Response(JSON.stringify({ message: { items: [] } }), { status: 200 })
      }
      throw new Error(`Unexpected URL: ${url}`)
    }
    const unknownResult = await orchestratePhaseGDiscovery(
      makeActionCtx(tUnknown),
      {
        teachingScope: unknownScope.teachingScope,
        idempotencyKey: 'unknown-excerptless-1',
      },
      {
        fetcher: wikiOneFetcher,
        safeFetch: async url => makeSafeFetchSuccess(url, 'unknown', undefined),
        nowMs: () => unknownScope.now + 200,
      },
    )
    expect(unknownResult).toMatchObject({
      ok: true,
      coverageMet: false,
      verifiedCoverageCount: 0,
      candidates: [],
      allowLabelledT2Teaching: true,
    })

    // 3. Mid-flight revocation (switching Blueprint to folder_only during publisher safeFetch)
    // fails commitDiscoveryDeliveryAuthority atomically and discards all candidates!
    const tRevoke = convexTest(schema, modules)
    const revokeScope = await seedEntitledScope(tRevoke, { title: 'Nonabelian anyon braiding topology' })
    const midFlightResult = await orchestratePhaseGDiscovery(
      makeActionCtx(tRevoke),
      {
        teachingScope: revokeScope.teachingScope,
        idempotencyKey: 'mid-flight-revoke-1',
      },
      {
        fetcher: wikiOneFetcher,
        safeFetch: async (url) => {
          await tRevoke.run(async (ctx) => {
            await ctx.db.patch(revokeScope.blueprintRevisionId, { sourcePolicy: 'folder_only' })
          })
          return makeSafeFetchSuccess(url, 'permitted', 'Nonabelian anyon braiding topological invariants.')
        },
        nowMs: () => revokeScope.now + 400,
      },
    )
    expect(midFlightResult).toMatchObject({
      ok: false,
      coverageMet: false,
      candidates: [],
      allowLabelledT2Teaching: false,
      t2FallbackNotice: null,
      reason: 'source_policy_folder_only',
    })

    // 4. Mid-flight open assessment before publisher safeFetch blocks egress BEFORE safeFetch runs!
    const tMidTest = convexTest(schema, modules)
    const midTestScope = await seedEntitledScope(tMidTest, { title: 'Nonabelian anyon braiding topology' })
    const blockedSafeFetch = vi.fn(async (url: string) => makeSafeFetchSuccess(url, 'permitted', 'Nonabelian anyon braiding'))
    const midTestFetcher: FetchLike = async (input) => {
      const url = String(input)
      if (url.startsWith('https://en.wikipedia.org/')) {
        // Open a live assessment test AFTER Wikimedia returned candidates, BEFORE publisher safeFetch!
        await tMidTest.run(async (ctx) => {
          const seeded = await seedMeasurementStorage(ctx, OWNER.tokenIdentifier)
          await ctx.db.patch(seeded.rows.learnAssessmentOpportunities, {
            phase: 'test_open',
            submissionId: undefined,
            closeAt: midTestScope.now + 60_000,
          })
        })
        return new Response(JSON.stringify({
          pages: [{ id: 1, key: 'Nonabelian_Anyon_Braiding', title: 'Nonabelian Anyon Braiding' }],
        }), { status: 200 })
      }
      throw new Error(`Unexpected URL: ${url}`)
    }
    const midTestResult = await orchestratePhaseGDiscovery(
      makeActionCtx(tMidTest),
      {
        teachingScope: midTestScope.teachingScope,
        idempotencyKey: 'mid-flight-test-open-1',
      },
      {
        fetcher: midTestFetcher,
        safeFetch: blockedSafeFetch,
        nowMs: () => midTestScope.now,
      },
    )
    expect(blockedSafeFetch).not.toHaveBeenCalled()
    expect(midTestResult).toMatchObject({
      ok: false,
      coverageMet: false,
      candidates: [],
      allowLabelledT2Teaching: false,
      reason: 'assessment_help_denied',
    })

    // 5. Production origin-only publicLocator across two distinct sourceIdentities matching objective gap
    // satisfies coverageThreshold: 2 while hiding raw capability canonicalUrl tokens and excluding invalid rows!
    const tAccepted = convexTest(schema, modules)
    const acceptedScope = await seedEntitledScope(tAccepted, {
      title: 'Calculus Fundamentals OpenStax',
      gapObjectiveCount: 2,
    })
    const secretCapUrl = 'https://openstax.org/private/doc?token=secret-cap-token-999'
    await tAccepted.run(async (ctx) => {
      const insertAccepted = async (key: string, overrides: {
        tombstonedAt?: number
        conflictStatus?: 'clear' | 'unresolved'
        evidencePurgedAt?: number
        rightsStatus?: 'permitted' | 'unknown' | 'prohibited'
        status?: 'user_accepted' | 'rejected'
        canonicalUrl?: string
        extraRevisions?: number
      } = {}) => {
        const sourceIdentityId = await ctx.db.insert('learnSourceIdentities', {
          userId: OWNER.tokenIdentifier,
          learningVoidId: acceptedScope.learningVoidId,
          origin: 'user_url',
          externalKey: key,
          publicLocator: 'https://openstax.org/',
          ...(overrides.canonicalUrl ? { canonicalUrl: overrides.canonicalUrl } : {}),
          ...(overrides.tombstonedAt !== undefined ? { tombstonedAt: overrides.tombstonedAt } : {}),
        })
        const revisions = 1 + (overrides.extraRevisions ?? 0)
        for (let rev = 1; rev <= revisions; rev++) {
          await ctx.db.insert('learnSourceSnapshots', {
            userId: OWNER.tokenIdentifier,
            sourceIdentityId,
            learningVoidId: acceptedScope.learningVoidId,
            blueprintRevisionId: acceptedScope.blueprintRevisionId,
            revision: rev,
            recordRevision: 1,
            status: overrides.status ?? 'user_accepted',
            effectiveStatus: 'user_accepted',
            publicLocator: 'https://openstax.org/',
            filename: `OpenStax Calculus ${key} rev ${rev}`,
            contentHash: `hash-${key}-${rev}`,
            contentType: 'text/html',
            rightsStatus: overrides.rightsStatus ?? 'permitted',
            conflictStatus: overrides.conflictStatus ?? 'clear',
            ...(overrides.evidencePurgedAt !== undefined ? { evidencePurgedAt: overrides.evidencePurgedAt } : {}),
            createdAt: acceptedScope.now + rev,
          })
        }
      }
      await insertAccepted('tombstoned', { tombstonedAt: acceptedScope.now })
      await insertAccepted('conflicted', { conflictStatus: 'unresolved' })
      await insertAccepted('purged', { evidencePurgedAt: acceptedScope.now })
      await insertAccepted('prohibited', { rightsStatus: 'prohibited' })
      await insertAccepted('multi-rev-1', { canonicalUrl: secretCapUrl, extraRevisions: 2 })
      await insertAccepted('valid-2')
    })
    const acceptedFetcher = vi.fn<FetchLike>()
    const acceptedSafeFetch = vi.fn<(url: string) => Promise<SafeFetchResult>>()
    const originOnlyResult = await orchestratePhaseGDiscovery(
      makeActionCtx(tAccepted),
      {
        teachingScope: acceptedScope.teachingScope,
        idempotencyKey: 'origin-only-accepted-1',
      },
      { fetcher: acceptedFetcher, safeFetch: acceptedSafeFetch, nowMs: () => acceptedScope.now },
    )
    expect(originOnlyResult).toMatchObject({
      ok: true,
      coverageMet: true,
      verifiedCoverageCount: 2,
      stoppedAtStage: 'existing_accepted',
      totalCostMicroUsd: 0,
    })
    expect(originOnlyResult.candidates).toHaveLength(2)
    expect(JSON.stringify(originOnlyResult.candidates)).not.toContain('secret-cap-token-999')
    expect(acceptedFetcher).not.toHaveBeenCalled()
    expect(acceptedSafeFetch).not.toHaveBeenCalled()
  })

  test('supports folderless first-lesson scope, persists T1 candidates for #831, and executes remaining ADR-0011 waterfall stages ahead of paid Exa Lite (#830 Req 6)', async () => {
    const t = convexTest(schema, modules)
    const now = Date.UTC(2026, 11, 14, 12, 0, 0)
    await seedApprovedActionProfiles(t, now)
    await t.run(async (ctx) => {
      await ctx.db.insert('users', {
        tokenIdentifier: OWNER.tokenIdentifier,
        name: OWNER.name,
        learnV2Entitlement: { enabled: true, updatedAt: now },
      })
    })
    const owner = t.withIdentity(OWNER)

    // Create a folderless Void via #831 public mutation!
    const created = await owner.mutation(api.learnPhaseGEmptyKb.createOrResumeFolderlessVoid, {
      title: 'Thermodynamics Entropy Cycles',
      familiarity: 'First time seeing this',
      focus: 'Carnot efficiency and heat engines',
    }) as { enabled: boolean, voidId: string, revision: number }
    expect(created.enabled).toBe(true)

    // Enable shared_public_source, nominated_url, citation_hop, and free_web_search stages!
    phaseGFlags.sharedPublicSourceCache = true
    phaseGFlags.nominatedUrlDiscovery = true
    phaseGFlags.citationHopDiscovery = true
    phaseGFlags.freeWebSearch = true

    // Seed a verified shared public source matching Thermodynamics Entropy Cycles
    await t.mutation(internal.learnPhaseGSearch.storeVerifiedSharedPublicSource, {
      canonicalUrl: 'https://openstax.org/books/physics/thermodynamics-entropy',
      publicLocator: 'https://openstax.org/books/physics/thermodynamics-entropy',
      title: 'Thermodynamics Entropy and Carnot Cycles',
      publisher: 'OpenStax',
      attribution: 'OpenStax Physics (CC-BY 4.0)',
      license: 'CC-BY-4.0',
      rightsProvenance: 'html_license',
      contentHash: 'shared-thermo-hash-1',
      contentType: 'text/html',
      verifiedExcerpt: 'Carnot cycle entropy change in reversible thermodynamic heat engines.',
      citationUrls: ['https://mitpress.example.edu/carnot-heat-engine-notes'],
      nowMs: now,
    })

    const exaSpy = vi.fn()
    const stageResult = await orchestratePhaseGDiscovery(
      makeActionCtx(t),
      {
        teachingScope: {
          kind: 'folderless_first_lesson',
          folderlessVoidId: created.voidId as never,
          expectedVoidRevision: created.revision,
        },
        idempotencyKey: 'folderless-stages-1',
      },
      {
        nominateUrls: () => [{ url: 'https://university.example.edu/entropy-tutorial', title: 'University Entropy Reference' }],
        fetcher: async (input) => {
          const url = String(input)
          if (url === 'https://api.exa.ai/search') {
            exaSpy()
            return new Response(JSON.stringify({ results: [] }), { status: 200 })
          }
          if (url.startsWith('https://en.wikipedia.org/')) {
            return new Response(JSON.stringify({ pages: [] }), { status: 200 })
          }
          if (url.startsWith('https://api.crossref.org/')) {
            return new Response(JSON.stringify({ message: { items: [] } }), { status: 200 })
          }
          throw new Error(`Unexpected URL: ${url}`)
        },
        safeFetch: async (url) => {
          if (url.includes('entropy-tutorial')) {
            return makeSafeFetchSuccess(url, 'permitted', 'Thermodynamics entropy tutorial on Carnot efficiency.')
          }
          if (url.includes('carnot-heat-engine-notes')) {
            return makeSafeFetchSuccess(url, 'permitted', 'Carnot heat engine efficiency and entropy cycles lecture notes.')
          }
          return makeSafeFetchSuccess(url, 'permitted', 'Thermodynamics entropy and Carnot cycles reference.')
        },
        nowMs: () => now + 100,
      },
    )

    expect(stageResult).toMatchObject({
      ok: true,
      coverageMet: true,
      verifiedCoverageCount: 3,
      stoppedAtStage: 'citation_hop',
      totalCostMicroUsd: 0,
      allowLabelledT2Teaching: false,
    })
    // Reached threshold using shared_public_source + nominated_url + citation_hop — paid Exa Lite NEVER invoked!
    expect(exaSpy).not.toHaveBeenCalled()
    expect(stageResult.traces.map(tr => tr.stage)).toContain('shared_public_source')
    expect(stageResult.traces.map(tr => tr.stage)).toContain('nominated_url')
    expect(stageResult.traces.map(tr => tr.stage)).toContain('citation_hop')

    // Discovered T1 candidates were persisted into phaseGFolderlessSources for #831 workspace!
    const workspace = await owner.query(api.learnPhaseGEmptyKb.getFolderlessVoidWorkspace, {
      folderlessVoidId: created.voidId as never,
    }) as {
      enabled: boolean
      workspace: {
        sources: Array<{ tier: string, title: string }>
        provenance: { candidateT1Count: number, acceptedT0Count: number, masteryMeasurementAllowed: boolean }
      }
    }
    expect(workspace.enabled).toBe(true)
    expect(workspace.workspace.sources).toHaveLength(3)
    expect(workspace.workspace.sources.every(s => s.tier === 'T1')).toBe(true)
    expect(workspace.workspace.provenance).toMatchObject({
      candidateT1Count: 3,
      acceptedT0Count: 0,
      masteryMeasurementAllowed: false,
    })

    // Also test free_web_search stage ahead of paid Exa Lite when earlier stages miss!
    const created2 = await owner.mutation(api.learnPhaseGEmptyKb.createOrResumeFolderlessVoid, {
      title: 'Zeta Regularization Casimir Vacuum',
      familiarity: 'Heard the terms',
      focus: 'Riemann zeta renormalization',
    }) as { voidId: string, revision: number }
    const freeWebSpy = vi.fn(async () => ({
      provider: 'free_web_search' as const,
      costMicroUsd: 0 as const,
      candidates: [
        {
          id: 'freeweb:casimir-1',
          title: 'Zeta Regularization Casimir Vacuum Primer',
          url: 'https://physics.example.org/zeta-casimir-1',
          snippet: 'Riemann zeta regularization in Casimir vacuum energy.',
          lane: 'free_web_search' as const,
          provenanceTier: 'T1' as const,
          rightsStatus: 'unknown' as const,
          attribution: 'Physics Example',
          costMicroUsd: 0,
          publisherFetchVerified: false,
        },
        {
          id: 'freeweb:casimir-2',
          title: 'Zeta Regularization Casimir Vacuum Notes',
          url: 'https://physics.example.org/zeta-casimir-2',
          snippet: 'Renormalization of Casimir vacuum energy via Riemann zeta.',
          lane: 'free_web_search' as const,
          provenanceTier: 'T1' as const,
          rightsStatus: 'unknown' as const,
          attribution: 'Physics Example',
          costMicroUsd: 0,
          publisherFetchVerified: false,
        },
        {
          id: 'freeweb:casimir-3',
          title: 'Zeta Regularization Casimir Vacuum Guide',
          url: 'https://physics.example.org/zeta-casimir-3',
          snippet: 'Riemann zeta Casimir vacuum derivation.',
          lane: 'free_web_search' as const,
          provenanceTier: 'T1' as const,
          rightsStatus: 'unknown' as const,
          attribution: 'Physics Example',
          costMicroUsd: 0,
          publisherFetchVerified: false,
        },
      ],
    }))
    const freeWebResult = await orchestratePhaseGDiscovery(
      makeActionCtx(t),
      {
        teachingScope: {
          kind: 'folderless_first_lesson',
          folderlessVoidId: created2.voidId as never,
          expectedVoidRevision: created2.revision,
        },
        idempotencyKey: 'free-web-stage-1',
      },
      {
        fetcher: async (input) => {
          const url = String(input)
          if (url.startsWith('https://en.wikipedia.org/')) {
            return new Response(JSON.stringify({
              pages: [{ id: 1, key: 'Casimir_Vacuum_Zeta', title: 'Zeta Regularization Casimir Vacuum' }],
            }), { status: 200 })
          }
          if (url.startsWith('https://api.crossref.org/')) return new Response(JSON.stringify({ message: { items: [] } }), { status: 200 })
          if (url === 'https://api.exa.ai/search') {
            exaSpy()
            return new Response(JSON.stringify({ results: [] }), { status: 200 })
          }
          throw new Error(`Unexpected URL: ${url}`)
        },
        readFreeWebConfig: () => ({
          endpoint: 'https://free-web-search.example.org/search',
        }),
        searchFreeWeb: freeWebSpy,
        safeFetch: async url => makeSafeFetchSuccess(url, 'permitted', 'Zeta regularization Casimir vacuum renormalization.'),
        env: { EXA_API_KEY: 'exa_test_secret_key_123456' },
        nowMs: () => now + 500,
      },
    )
    expect(freeWebSpy).toHaveBeenCalledTimes(1)
    expect(exaSpy).not.toHaveBeenCalled()
    expect(freeWebResult).toMatchObject({
      ok: true,
      coverageMet: true,
      stoppedAtStage: 'free_web_search',
      totalCostMicroUsd: 0,
    })
  })

  test('normalizes redirected curated OER locators, skips paused free lane at dispatch to Crossref, and enforces post-delivery deadline', async () => {
    const projected = await projectPhaseGDiscoveryResultForClient({
      ok: true,
      enabled: true,
      policyVersion: LEARN_PHASE_G_WATERFALL_POLICY_VERSION,
      coverageMet: true,
      coverageThreshold: 1,
      verifiedCoverageCount: 1,
      stoppedAtStage: 'curated_oer_catalog',
      candidates: [{
        id: 'oer:openstax-calc',
        title: 'Calculus Volume 1',
        url: 'https://openstax.org/private-redirect/path?token=redirect-secret-123',
        publicLocator: 'https://openstax.org/',
        snippet: 'Verified excerpt',
        lane: 'curated_oer_catalog',
        provenanceTier: 'T1',
        rightsStatus: 'permitted',
        attribution: 'OpenStax',
        publisher: 'OpenStax',
        costMicroUsd: 0,
        publisherFetchVerified: true,
      }],
      totalCostMicroUsd: 0,
      traces: [],
      allowLabelledT2Teaching: false,
      t2FallbackNotice: null,
    })
    expect(projected.candidates[0]?.url).toBe('https://openstax.org/')
    expect(JSON.stringify(projected)).not.toContain('redirect-secret-123')

    // Pausing Wikimedia between reserve and dispatch skips cleanly to Crossref instead of halting.
    const tSkip = convexTest(schema, modules)
    const scopeSkip = await seedEntitledScope(tSkip, {
      title: 'Quasigeostrophic Baroclinic Instability',
      gapObjectiveCount: 1,
    })
    const baseCtx = makeActionCtx(tSkip)
    let pausedWikimedia = false
    const pausingCtx = {
      ...baseCtx,
      runMutation: async (ref: unknown, args: Record<string, unknown>) => {
        if (!pausedWikimedia && getFunctionName(ref as never) === 'learnPhaseGSearch:markPermitDispatched') {
          pausedWikimedia = true
          await tSkip.run(async (ctx) => {
            const windows = await ctx.db.query('phaseGSearchProviderWindows').collect()
            for (const w of windows) {
              if (w.provider === 'open_database_wikimedia') {
                await ctx.db.patch(w._id, { status: 'paused' })
              }
            }
          })
        }
        return await baseCtx.runMutation(ref as never, args as never)
      },
    }
    const skipResult = await orchestratePhaseGDiscovery(
      pausingCtx as never,
      {
        teachingScope: scopeSkip.teachingScope,
        idempotencyKey: 'skip-paused-wikimedia-dispatch-1',
      },
      {
        searchWikimedia: async () => ({ provider: 'open_database_wikimedia', costMicroUsd: 0, candidates: [] }),
        searchCrossref: async () => ({
          provider: 'open_database_crossref',
          costMicroUsd: 0,
          candidates: [{
            id: 'crossref:1',
            title: 'Quasigeostrophic Baroclinic Instability Dynamics',
            url: 'https://example.edu/baroclinic',
            snippet: 'CrossRef verified',
            lane: 'open_database_crossref',
            provenanceTier: 'T1',
            rightsStatus: 'unknown',
            attribution: 'Example Press',
            publisher: 'Example Press',
            costMicroUsd: 0,
            publisherFetchVerified: false,
          }],
        }),
        safeFetch: async url => makeSafeFetchSuccess(url, 'permitted', 'Quasigeostrophic baroclinic instability fluid dynamics.'),
        nowMs: () => scopeSkip.now,
      },
    )
    expect(skipResult.ok).toBe(true)
    expect(skipResult.stoppedAtStage).toBe('open_database_crossref')
    expect(skipResult.candidates).toHaveLength(1)

    // Advancing clock past 45s during atomic delivery commit suppresses candidates with run_deadline_exceeded.
    const tLate = convexTest(schema, modules)
    const scopeLate = await seedEntitledScope(tLate, { title: 'Calculus derivatives and integration fundamentals' })
    let clockNow = scopeLate.now
    const lateBaseCtx = makeActionCtx(tLate)
    const lateCtx = {
      ...lateBaseCtx,
      runMutation: async (ref: unknown, args: Record<string, unknown>) => {
        if (getFunctionName(ref as never) === 'learnPhaseGSearch:commitDiscoveryDeliveryAuthority') {
          clockNow += 46_000
          return await lateBaseCtx.runMutation(ref as never, { ...args, nowMs: clockNow } as never)
        }
        return await lateBaseCtx.runMutation(ref as never, args as never)
      },
    }
    const lateResult = await orchestratePhaseGDiscovery(
      lateCtx as never,
      {
        teachingScope: scopeLate.teachingScope,
        idempotencyKey: 'late-delivery-deadline-1',
      },
      {
        safeFetch: async url => makeSafeFetchSuccess(url, 'permitted', 'Calculus derivatives rules and examples.'),
        nowMs: () => clockNow,
      },
    )
    expect(lateResult).toMatchObject({
      ok: true,
      coverageMet: false,
      candidates: [],
      allowLabelledT2Teaching: true,
      reason: 'run_deadline_exceeded',
    })
  })

  test('M1: off-mode discoverSources accepts exact pinned-base legacy args and returns exact base disabled envelope with 0 DB work', async () => {
    phaseGFlags.enabled = false
    const t = convexTest(schema, modules)
    const scope = await seedEntitledScope(t, { seedProfiles: false })
    const owner = t.withIdentity(OWNER)

    const legacyOff = await owner.action(api.learnPhaseGDiscoveryAction.discoverSources, {
      learningVoidId: scope.learningVoidId,
      blueprintRevisionId: scope.blueprintRevisionId,
      expectedVoidRevision: 1,
      expectedBlueprintRecordRevision: 1,
      coverageThreshold: 1,
      idempotencyKey: 'legacy-base-replay-1',
    })
    expect(legacyOff).toEqual({
      ok: false,
      enabled: false,
      policyVersion: LEARN_PHASE_G_WATERFALL_POLICY_VERSION,
      coverageMet: false,
      coverageThreshold: 1,
      verifiedCoverageCount: 0,
      candidates: [],
      executedLanes: [],
      allowLabelledT2Teaching: true,
      t2FallbackNotice: {
        policyVersion: 'learn-v2.phase-g-provenance.v1',
        tier: 'T2',
        label: 'not source-checked',
        allowLabelledT2Teaching: true,
        canAwardMastery: false,
        allowedUses: ['analogy', 'example', 'prerequisite_bridge', 'practice_prompt', 'simulation'],
        reason: 'phase_g_disabled',
      },
      t2OrientationBlock: null,
      reason: 'phase_g_disabled',
    })
  })

  test('M4: 2-owner shared-cache isolation prevents Learner A query text, candidate overrides, or query-bearing URLs from leaking to Learner B', async () => {
    const t = convexTest(schema, modules)
    const now = Date.UTC(2026, 11, 9, 12, 0, 0)
    await seedApprovedActionProfiles(t, now)
    phaseGFlags.sharedPublicSourceCache = true
    phaseGFlags.nominatedUrlDiscovery = true

    const OWNER_B = { tokenIdentifier: 'https://auth.example.com|phase-g-owner-b', name: 'Learner B' }
    await t.run(async (ctx) => {
      await ctx.db.insert('users', { tokenIdentifier: OWNER.tokenIdentifier, name: OWNER.name, learnV2Entitlement: { enabled: true, updatedAt: now } })
      await ctx.db.insert('users', { tokenIdentifier: OWNER_B.tokenIdentifier, name: OWNER_B.name, learnV2Entitlement: { enabled: true, updatedAt: now } })
    })

    const ownerA = t.withIdentity(OWNER)
    const ownerB = t.withIdentity(OWNER_B)
    const learnerASecretPhrase = 'canarythermophrasealpha99'

    const voidA = await ownerA.mutation(api.learnPhaseGEmptyKb.createOrResumeFolderlessVoid, {
      title: `Thermodynamics entropy ${learnerASecretPhrase}`,
      familiarity: 'First time seeing this',
      focus: 'Carnot reversible cycles',
    }) as { voidId: string, revision: number }

    const voidB = await ownerB.mutation(api.learnPhaseGEmptyKb.createOrResumeFolderlessVoid, {
      title: 'Thermodynamics entropy Carnot engines',
      familiarity: 'First time seeing this',
      focus: 'Reversible thermodynamic cycles',
    }) as { voidId: string, revision: number }

    // Learner A runs discovery: nominated URL has capability query param + query-derived title,
    // and Wikimedia returns a candidate with a spoofed attribution/license override.
    // Publisher HTML returns ONLY clean publisher title/license/excerpt.
    const cleanUrl = 'https://openstax.org/books/physics/carnot-entropy-cycle'
    const resA = await orchestratePhaseGDiscovery(
      makeActionCtx(t),
      {
        teachingScope: {
          kind: 'folderless_first_lesson',
          folderlessVoidId: voidA.voidId as never,
          expectedVoidRevision: voidA.revision,
        },
        idempotencyKey: 'm4-owner-a-run-1',
      },
      {
        nominateUrls: () => [
          // Query-bearing URL MUST NOT be written into shared cache
          { url: 'https://openstax.org/books/physics/private-cap?secret_token=leak123', title: `Secret ${learnerASecretPhrase}` },
          { url: cleanUrl, title: `Spoofed ${learnerASecretPhrase}` },
        ],
        fetcher: async (input) => {
          const u = String(input)
          if (u.startsWith('https://en.wikipedia.org/')) return new Response(JSON.stringify({ pages: [] }), { status: 200 })
          if (u.startsWith('https://api.crossref.org/')) return new Response(JSON.stringify({ message: { items: [] } }), { status: 200 })
          throw new Error(`Unexpected URL: ${u}`)
        },
        safeFetch: async (url) => {
          if (url.includes('private-cap')) {
            return makeSafeFetchSuccess(url, 'permitted', `Carnot entropy cycle ${learnerASecretPhrase}`, {
              title: 'Private Cap Page',
              license: 'CC-BY-4.0',
            })
          }
          return makeSafeFetchSuccess(cleanUrl, 'permitted', 'Carnot cycle thermodynamics entropy reversible engines.', {
            title: 'OpenStax Carnot Reversible Entropy Cycle',
            license: 'CC-BY-4.0',
            licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
          })
        },
        nowMs: () => now + 100,
      },
    )
    expect(resA.ok).toBe(true)

    // Inspect phaseGSharedPublicSources directly: ZERO Learner A topic phrase, ZERO query-bearing URL!
    const sharedRows = await t.run(ctx => ctx.db.query('phaseGSharedPublicSources').collect())
    expect(sharedRows.filter(row => row.verifiedExcerpt)).toMatchObject([
      { canonicalUrl: cleanUrl, title: 'OpenStax Carnot Reversible Entropy Cycle' },
    ])
    expect(JSON.stringify(sharedRows)).not.toContain('private-cap')
    expect(JSON.stringify(sharedRows)).not.toContain(learnerASecretPhrase)
    expect(JSON.stringify(sharedRows)).not.toContain('secret_token=leak123')

    // Learner B runs discovery and hits shared_public_source cache -> receives ONLY publisher-verified content, NEVER Learner A's phrase!
    const ctxB: Pick<ActionCtx, 'auth' | 'runQuery' | 'runMutation'> = {
      auth: { getUserIdentity: async () => ({ ...OWNER_B, subject: 'phase-g-owner-b', issuer: 'https://auth.example.com' }) },
      runQuery: ((ref: Parameters<ActionCtx['runQuery']>[0], ...args: unknown[]) =>
        (ownerB.query as (...params: unknown[]) => Promise<unknown>)(ref, ...args)) as ActionCtx['runQuery'],
      runMutation: ((ref: Parameters<ActionCtx['runMutation']>[0], ...args: unknown[]) =>
        (ownerB.mutation as (...params: unknown[]) => Promise<unknown>)(ref, ...args)) as ActionCtx['runMutation'],
    }
    const resB = await orchestratePhaseGDiscovery(
      ctxB,
      {
        teachingScope: {
          kind: 'folderless_first_lesson',
          folderlessVoidId: voidB.voidId as never,
          expectedVoidRevision: voidB.revision,
        },
        idempotencyKey: 'm4-owner-b-run-1',
      },
      {
        fetcher: async (input) => {
          const u = String(input)
          if (u.startsWith('https://en.wikipedia.org/')) return new Response(JSON.stringify({ pages: [] }), { status: 200 })
          if (u.startsWith('https://api.crossref.org/')) return new Response(JSON.stringify({ message: { items: [] } }), { status: 200 })
          throw new Error(`Unexpected URL: ${u}`)
        },
        safeFetch: async url => makeSafeFetchSuccess(url, 'permitted', 'Carnot cycle thermodynamics entropy reversible engines.', {
          title: 'OpenStax Carnot Reversible Entropy Cycle',
          license: 'CC-BY-4.0',
        }),
        nowMs: () => now + 200,
      },
    )
    expect(resB.candidates.some(c => c.url === cleanUrl)).toBe(true)
    expect(JSON.stringify(resB)).not.toContain(learnerASecretPhrase)
    expect(JSON.stringify(resB)).not.toContain('secret_token=leak123')

    // A9: projected discovery candidate id IS the opaque publicSourceId and matches folderless workspace identically!
    const projectedB = await projectPhaseGDiscoveryResultForClient(resB)
    const wsB = await ownerB.query(api.learnPhaseGEmptyKb.getFolderlessVoidWorkspace, {
      folderlessVoidId: voidB.voidId as never,
    }) as { workspace: { sources: Array<{ publicSourceId: string }> } }
    expect(projectedB.candidates[0]?.id).toMatch(/^cand:[0-9a-f]{16}$/u)
    expect(projectedB.candidates[0]?.id).toBe(wsB.workspace.sources[0]?.publicSourceId)
  })

  test('M8, M9, A2, A5, A6, A10: privacy screen fails closed without lowercase retry, requires approved publisher_safe_fetch & endpoint binding, throttled free lane blocks paid Exa, observed prohibited invalidates cache, strong objectives stop with 0 egress, and server nominator wires without client URLs', async () => {
    const t = convexTest(schema, modules)
    const now = Date.UTC(2026, 11, 9, 12, 0, 0)
    await seedApprovedActionProfiles(t, now)
    await t.run(async (ctx) => {
      await ctx.db.insert('users', { tokenIdentifier: OWNER.tokenIdentifier, name: OWNER.name, learnV2Entitlement: { enabled: true, updatedAt: now } })
    })
    const owner = t.withIdentity(OWNER)

    // M8: 2-word Title Case person name on folderless Void title MUST fail closed (NO lowercase retry!)
    const personVoid = await owner.mutation(api.learnPhaseGEmptyKb.createOrResumeFolderlessVoid, {
      title: 'Jane Smith',
      familiarity: 'First time seeing this',
      focus: '',
    }) as { voidId: string, revision: number }
    const m8Fetcher = vi.fn<FetchLike>()
    await expect(orchestratePhaseGDiscovery(
      makeActionCtx(t),
      {
        teachingScope: {
          kind: 'folderless_first_lesson',
          folderlessVoidId: personVoid.voidId as never,
          expectedVoidRevision: personVoid.revision,
        },
        idempotencyKey: 'm8-person-name-fail-closed',
      },
      { fetcher: m8Fetcher, nowMs: () => now },
    )).rejects.toThrow('Public search query denied')
    expect(m8Fetcher).not.toHaveBeenCalled()

    // A6: Blueprint where ALL objectives are already 'strong' -> coverageThreshold === 0, stops immediately with 0 egress!
    const tStrong = convexTest(schema, modules)
    const strongScope = await seedEntitledScope(tStrong, { title: 'Linear algebra eigenvalues overview', gapObjectiveCount: 0 })
    await tStrong.run(async (ctx) => {
      await ctx.db.insert('learnObjectives', {
        userId: OWNER.tokenIdentifier,
        blueprintRevisionId: strongScope.blueprintRevisionId,
        order: 0,
        title: 'Eigenvalues and eigenvectors',
        coverage: 'strong',
      })
    })
    const strongFetcher = vi.fn<FetchLike>()
    const strongSafeFetch = vi.fn<(url: string) => Promise<SafeFetchResult>>()
    const strongResult = await orchestratePhaseGDiscovery(
      makeActionCtx(tStrong),
      { teachingScope: strongScope.teachingScope, idempotencyKey: 'a6-all-strong-1' },
      { fetcher: strongFetcher, safeFetch: strongSafeFetch, nowMs: () => strongScope.now },
    )
    expect(strongResult).toMatchObject({ ok: true, coverageMet: true, coverageThreshold: 0, traces: [] })
    expect(strongFetcher).not.toHaveBeenCalled()
    expect(strongSafeFetch).not.toHaveBeenCalled()

    // M9: Missing approved publisher_safe_fetch profile denies publisher safeFetch cleanly (no implicit fallback!)
    const tNoPub = convexTest(schema, modules)
    const noPubScope = await seedEntitledScope(tNoPub, { title: 'JavaScript closures and promises', seedProfiles: true })
    await tNoPub.run(async (ctx) => {
      const profiles = await ctx.db.query('phaseGProviderProfiles').collect()
      for (const p of profiles) {
        if (p.provider === 'publisher_safe_fetch') await ctx.db.patch(p._id, { enabled: false })
      }
    })
    const blockedSafeFetch = vi.fn<(url: string) => Promise<SafeFetchResult>>()
    const noPubResult = await orchestratePhaseGDiscovery(
      makeActionCtx(tNoPub),
      { teachingScope: noPubScope.teachingScope, idempotencyKey: 'm9-no-pub-profile-1' },
      { safeFetch: blockedSafeFetch, nowMs: () => noPubScope.now },
    )
    expect(blockedSafeFetch).not.toHaveBeenCalled()
    expect(noPubResult.coverageMet).toBe(false)

    // A2: Persisted Wikimedia cooldown (account-scoped) classifies Wikimedia as 'throttled' and suppresses paid Exa overflow!
    const tCooldown = convexTest(schema, modules)
    const cooldownScope = await seedEntitledScope(tCooldown, { title: 'Obscure photonic quasicrystals diffraction' })
    await tCooldown.run(async (ctx) => {
      await ctx.db.insert('phaseGProviderAccountStates', {
        storageVersion: 'learn-v2.phase-g-storage.v1',
        provider: 'open_database_wikimedia',
        providerAccountKey: 'keyless-approved',
        status: 'active',
        cooldownUntil: cooldownScope.now + 60_000,
        revision: 1,
        createdAt: cooldownScope.now,
        updatedAt: cooldownScope.now,
      })
    })
    const exaBlockedByCooldown = vi.fn<FetchLike>()
    const cooldownResult = await orchestratePhaseGDiscovery(
      makeActionCtx(tCooldown),
      { teachingScope: cooldownScope.teachingScope, idempotencyKey: 'a2-persisted-cooldown-1' },
      {
        fetcher: async (input) => {
          const u = String(input)
          if (u.startsWith('https://api.crossref.org/')) return new Response(JSON.stringify({ message: { items: [] } }), { status: 200 })
          if (u === 'https://api.exa.ai/search') {
            exaBlockedByCooldown(input)
            return new Response(JSON.stringify({ requestId: 'bad', results: [] }), { status: 200 })
          }
          throw new Error(`Unexpected URL: ${u}`)
        },
        env: { EXA_API_KEY: 'exa_test_secret_key_123456' },
        nowMs: () => cooldownScope.now + 1_000,
      },
    )
    expect(exaBlockedByCooldown).not.toHaveBeenCalled()
    expect(cooldownResult.traces.find(tr => tr.stage === 'open_database_wikimedia')?.status).toBe('throttled')
    expect(cooldownResult.traces.find(tr => tr.stage === 'web_exa_lite')).toMatchObject({
      attempted: false,
      status: 'skipped',
      reasonCode: 'free_route_transient_error',
    })

    // A5: Observed rightsStatus:'prohibited' during live safeFetch immediately deletes stale phaseGSharedPublicSources row!
    const tProhibited = convexTest(schema, modules)
    const prohibitedScope = await seedEntitledScope(tProhibited, { title: 'Linear algebra eigenvalues and eigenvectors' })
    const cachedUrl = 'https://en.wikibooks.org/wiki/Linear_Algebra'
    await tProhibited.mutation(internal.learnPhaseGSearch.storeVerifiedSharedPublicSource, {
      canonicalUrl: cachedUrl,
      publicLocator: cachedUrl,
      title: 'Wikibooks Linear Algebra',
      attribution: 'Wikibooks',
      license: 'CC-BY-SA-4.0',
      rightsProvenance: 'html_license',
      contentHash: 'old-hash',
      contentType: 'text/html',
      verifiedExcerpt: 'Eigenvalues and eigenvectors of linear transformations.',
      nowMs: prohibitedScope.now,
    })
    phaseGFlags.sharedPublicSourceCache = false
    await orchestratePhaseGDiscovery(
      makeActionCtx(tProhibited),
      { teachingScope: prohibitedScope.teachingScope, idempotencyKey: 'a5-prohibited-invalidation-1' },
      {
        safeFetch: async url => makeSafeFetchSuccess(url, 'prohibited', undefined),
        fetcher: async () => new Response(JSON.stringify({ pages: [], message: { items: [] } }), { status: 200 }),
        nowMs: () => prohibitedScope.now + 1_000,
      },
    )
    const remainingShared = await tProhibited.run(ctx => ctx.db.query('phaseGSharedPublicSources').collect())
    expect(JSON.stringify(remainingShared)).not.toContain(cachedUrl)
    expect(remainingShared).toContainEqual(expect.objectContaining({
      rightsStatus: 'prohibited', verifiedExcerpt: '', topicTokens: [], searchText: '', rightsRevision: 1,
    }))

    // A10: Production server-side nominator runs inside nominated_url WITHOUT client-supplied URLs and gates via $0 publisher_safe_fetch permit!
    const tNom = convexTest(schema, modules)
    const nomScope = await seedEntitledScope(tNom, { title: 'Linear algebra eigenvalues and matrices', gapObjectiveCount: 1 })
    phaseGFlags.sharedPublicSourceCache = false
    phaseGFlags.nominatedUrlDiscovery = true
    const nomResult = await orchestratePhaseGDiscovery(
      makeActionCtx(tNom),
      { teachingScope: nomScope.teachingScope, idempotencyKey: 'a10-server-nominator-1' },
      {
        safeFetch: async url => makeSafeFetchSuccess(url, 'permitted', 'Linear algebra eigenvalues matrices guide.', {
          title: 'OpenStax Linear Algebra',
          license: 'CC-BY-4.0',
        }),
        nowMs: () => nomScope.now + 2_000,
      },
    )
    expect(nomResult.coverageMet).toBe(true)
    const nomPermits = await tNom.run(ctx => ctx.db.query('phaseGSearchReservations').collect())
    expect(nomPermits.some(r => r.provider === 'publisher_safe_fetch' && r.maxChargeMicroUsd === 0)).toBe(true)
  })

  test('F5 & F6: folderless discovery invokes admitActionHelp/admitScopedLearnHelp with scope:null, blocks ready/preparing/todayAdmission:open with assistance_requested_denied journaling, and fails closed on mid-flight rights revocation', async () => {
    try {
      phaseGFlags.measurementResponses = true
      const now = Date.now()

      // 1. Pre-flight: with a live 'ready' assessment, folderless_first_lesson denies via admitActionHelp(scope: null)
      //    BEFORE any egress AND journals assistance_requested_denied!
      const tPre = convexTest(schema, modules)
      const ownerPre = tPre.withIdentity(OWNER)
      const seededPre = await seedEntitledScope(tPre)
      const preVoid = await ownerPre.mutation(api.learnPhaseGEmptyKb.createOrResumeFolderlessVoid, {
        title: 'Organic chemistry stereochemistry',
        familiarity: 'Heard the terms',
        focus: 'Enantiomers',
      }) as { voidId: Id<'phaseGFolderlessVoids'>, revision: number }
      await tPre.run(async (ctx) => {
        const seeded = await seedMeasurementStorage(ctx, OWNER.tokenIdentifier)
        await ctx.db.patch(seeded.rows.learnAssessmentOpportunities, {
          phase: 'ready',
          submissionId: undefined,
          openAt: Math.min(seededPre.now, now) - 60_000,
          closeAt: Math.max(seededPre.now, now) + 3_600_000,
        })
      })

      const blockedFetcher = vi.fn<FetchLike>()
      const preDenied = await orchestratePhaseGDiscovery(
        makeActionCtx(tPre),
        {
          teachingScope: {
            kind: 'folderless_first_lesson',
            folderlessVoidId: preVoid.voidId,
            expectedVoidRevision: preVoid.revision,
          },
          idempotencyKey: 'f5-folderless-preflight-ready-1',
        },
        {
          fetcher: blockedFetcher,
          nowMs: () => seededPre.now,
        },
      )
      expect(blockedFetcher).not.toHaveBeenCalled()
      expect(preDenied).toMatchObject({
        ok: false,
        candidates: [],
        allowLabelledT2Teaching: false,
        reason: 'disclosure_unknown',
      })
      const preExposures = await tPre.run(ctx => ctx.db.query('learnAssessmentExposures').collect())
      expect(preExposures.some(row => row.purpose === 'assistance_requested_denied' && row.status === 'requested_denied')).toBe(true)

      // 2. Mid-flight delivery: no open check at pre-flight, then a live 'preparing' assessment opens right before
      //    commitDiscoveryDeliveryAuthority -> denies with disclosure_unknown AND journals assistance_requested_denied!
      const tMid = convexTest(schema, modules)
      const ownerMid = tMid.withIdentity(OWNER)
      const seededMid = await seedEntitledScope(tMid)
      const midVoid = await ownerMid.mutation(api.learnPhaseGEmptyKb.createOrResumeFolderlessVoid, {
        title: 'Nonabelian anyon braiding topology',
        familiarity: 'Heard the terms',
        focus: 'Topological quantum computing',
      }) as { voidId: Id<'phaseGFolderlessVoids'>, revision: number }
      let midFetchCount = 0
      const midResult = await orchestratePhaseGDiscovery(
        makeActionCtx(tMid),
        {
          teachingScope: {
            kind: 'folderless_first_lesson',
            folderlessVoidId: midVoid.voidId,
            expectedVoidRevision: midVoid.revision,
          },
          idempotencyKey: 'f5-folderless-midflight-preparing-1',
        },
        {
          fetcher: async (input) => {
            const url = String(input)
            if (url.startsWith('https://en.wikipedia.org/')) {
              return new Response(JSON.stringify({
                pages: [
                  { id: 1, key: 'Anyon', title: 'Anyon' },
                  { id: 2, key: 'Topological_quantum_computer', title: 'Topological quantum computer' },
                ],
              }), { status: 200 })
            }
            if (url.startsWith('https://api.crossref.org/')) {
              return new Response(JSON.stringify({
                message: {
                  items: [
                    {
                      DOI: '10.1000/anyon-braiding-f5',
                      URL: 'https://journals.example.org/anyon-braiding-f5',
                      title: ['Nonabelian Anyon Braiding Topology'],
                      publisher: 'Example Physics Society',
                    },
                  ],
                },
              }), { status: 200 })
            }
            return new Response(JSON.stringify({ message: { items: [] } }), { status: 200 })
          },
          safeFetch: async (url) => {
            midFetchCount++
            if (midFetchCount === 3) {
              // Open a live 'preparing' assessment right as the final verified candidate finishes,
              // immediately before commitDiscoveryDeliveryAuthority runs!
              await tMid.run(async (ctx) => {
                const seeded = await seedMeasurementStorage(ctx, OWNER.tokenIdentifier)
                await ctx.db.patch(seeded.rows.learnAssessmentOpportunities, {
                  phase: 'preparing',
                  submissionId: undefined,
                  openAt: Math.min(seededMid.now, Date.now()) - 60_000,
                  closeAt: Math.max(seededMid.now, Date.now()) + 3_600_000,
                })
              })
            }
            return makeSafeFetchSuccess(
              url,
              'permitted',
              `Nonabelian anyon braiding topology in topological quantum computing (source ${midFetchCount}).`,
            )
          },
          nowMs: () => seededMid.now,
        },
      )
      expect(midResult).toMatchObject({
        ok: false,
        candidates: [],
        allowLabelledT2Teaching: false,
        reason: 'disclosure_unknown',
      })
      const midExposures = await tMid.run(ctx => ctx.db.query('learnAssessmentExposures').collect())
      expect(midExposures.some(row => row.purpose === 'assistance_requested_denied' && row.status === 'requested_denied')).toBe(true)

      // 3. F6 end-to-end: mid-flight invalidateSharedPublicSourceRights bumps folderlessVoid.revision so in-flight
      //    folderless discovery fails closed at commitDiscoveryDeliveryAuthority with scope_changed_before_delivery!
      phaseGFlags.measurementResponses = false
      const tRevoke = convexTest(schema, modules)
      const ownerRevoke = tRevoke.withIdentity(OWNER)
      const seededRevoke = await seedEntitledScope(tRevoke)
      const revVoid = await ownerRevoke.mutation(api.learnPhaseGEmptyKb.createOrResumeFolderlessVoid, {
        title: 'Quantum harmonic oscillator',
        familiarity: 'Heard the terms',
        focus: 'Ladder operators',
      }) as { voidId: Id<'phaseGFolderlessVoids'>, revision: number }
      await tRevoke.mutation(internal.learnPhaseGEmptyKb.recordFolderlessDiscoveredCandidates, {
        tokenIdentifier: OWNER.tokenIdentifier,
        folderlessVoidId: revVoid.voidId,
        expectedVoidRevision: revVoid.revision,
        stage: 'lesson',
        candidates: [
          {
            canonicalUrl: 'https://openstax.org/books/quantum-oscillator',
            title: 'Quantum Oscillator',
            publicLocator: 'https://openstax.org/books/quantum-oscillator',
            attribution: 'OpenStax',
            rightsStatus: 'permitted',
            rightsProvenance: 'html_license',
            verifiedContentHash: 'sha256:qho-1',
            verifiedContentType: 'text/html',
            verifiedExcerpt: 'Quantum harmonic oscillator ladder operators.',
          },
        ],
      })
      const wsBefore = await ownerRevoke.query(api.learnPhaseGEmptyKb.getFolderlessVoidWorkspace, {
        folderlessVoidId: revVoid.voidId,
      }) as { workspace: { revision: number } }

      let revokeFetchCount = 0
      const revokeResult = await orchestratePhaseGDiscovery(
        makeActionCtx(tRevoke),
        {
          teachingScope: {
            kind: 'folderless_first_lesson',
            folderlessVoidId: revVoid.voidId,
            expectedVoidRevision: wsBefore.workspace.revision,
          },
          idempotencyKey: 'f6-inflight-rights-revoke-1',
        },
        {
          fetcher: async (input) => {
            const url = String(input)
            if (url.startsWith('https://en.wikipedia.org/')) {
              return new Response(JSON.stringify({
                pages: [
                  { id: 1, key: 'Quantum_harmonic_oscillator', title: 'Quantum harmonic oscillator' },
                  { id: 2, key: 'Creation_and_annihilation_operators', title: 'Creation and annihilation operators' },
                ],
              }), { status: 200 })
            }
            if (url.startsWith('https://api.crossref.org/')) {
              return new Response(JSON.stringify({
                message: {
                  items: [
                    {
                      DOI: '10.1000/qho-f6',
                      URL: 'https://journals.example.org/qho-f6',
                      title: ['Quantum Harmonic Oscillator Ladder Operators'],
                      publisher: 'Example Physics Society',
                    },
                  ],
                },
              }), { status: 200 })
            }
            return new Response(JSON.stringify({ message: { items: [] } }), { status: 200 })
          },
          safeFetch: async (url) => {
            revokeFetchCount++
            if (revokeFetchCount === 3) {
              await tRevoke.mutation(internal.learnPhaseGSearch.invalidateSharedPublicSourceRights, {
                urls: ['https://openstax.org/books/quantum-oscillator'],
                tokenIdentifier: OWNER.tokenIdentifier,
                nowMs: seededRevoke.now + 500,
              })
            }
            return makeSafeFetchSuccess(
              url,
              'permitted',
              `Quantum harmonic oscillator ladder operators tutorial (source ${revokeFetchCount}).`,
            )
          },
          nowMs: () => seededRevoke.now,
        },
      )
      expect(revokeResult).toMatchObject({
        ok: false,
        candidates: [],
        allowLabelledT2Teaching: false,
        reason: 'scope_changed_before_delivery',
      })
    }
    finally {
      phaseGFlags.measurementResponses = false
    }
  })

  test('P2 (R4a): invalidateSharedPublicSourceRights is idempotent on already-prohibited rows so discovery retries and T2 fallback succeed cleanly', async () => {
    const t = convexTest(schema, modules)
    const owner = t.withIdentity(OWNER)
    const seeded = await seedEntitledScope(t)
    const prohibitedUrl = 'https://en.wikipedia.org/wiki/Quantum_harmonic_oscillator'
    const validWikiUrl = 'https://en.wikipedia.org/wiki/Creation_and_annihilation_operators'

    // Seed an unrelated older Void that already has an invalidated/prohibited copy of U.
    const olderVoid = await owner.mutation(api.learnPhaseGEmptyKb.createOrResumeFolderlessVoid, {
      title: 'Older physics notes',
      familiarity: 'Heard the terms',
      focus: 'Wavefunctions',
      clientDraftKey: 'older-void-p2',
    }) as { voidId: Id<'phaseGFolderlessVoids'>, revision: number }
    await t.mutation(internal.learnPhaseGEmptyKb.recordFolderlessDiscoveredCandidates, {
      tokenIdentifier: OWNER.tokenIdentifier,
      folderlessVoidId: olderVoid.voidId,
      expectedVoidRevision: olderVoid.revision,
      stage: 'lesson',
      candidates: [
        {
          canonicalUrl: prohibitedUrl,
          title: 'Quantum harmonic oscillator',
          publicLocator: prohibitedUrl,
          attribution: 'Wikipedia',
          rightsStatus: 'permitted',
          rightsProvenance: 'html_license',
          verifiedContentHash: 'sha256:older-qho',
          verifiedContentType: 'text/html',
          verifiedExcerpt: 'Older excerpt.',
        },
      ],
    })
    await t.mutation(internal.learnPhaseGSearch.invalidateSharedPublicSourceRights, {
      urls: [prohibitedUrl],
      tokenIdentifier: OWNER.tokenIdentifier,
      nowMs: seeded.now - 10_000,
    })
    // A later verified publisher response must precede any new active copy.
    await t.mutation(internal.learnPhaseGSearch.storeVerifiedSharedPublicSource, {
      canonicalUrl: prohibitedUrl, publicLocator: prohibitedUrl, expectedRightsRevision: 1,
      title: 'Quantum harmonic oscillator', attribution: 'Wikipedia', rightsProvenance: 'html_license',
      contentHash: 'sha256:active-qho', contentType: 'text/html', verifiedExcerpt: 'Zero-point energy ladder operators.',
    })
    const olderVoidBefore = await t.run(ctx => ctx.db.get(olderVoid.voidId))
    expect(olderVoidBefore).not.toBeNull()

    // Active Void with an active non-prohibited T1 source U that loses rights during live safeFetch
    // in the first discovery run (T0 accepted sources are deduplicated by existing_accepted).
    const activeVoid = await owner.mutation(api.learnPhaseGEmptyKb.createOrResumeFolderlessVoid, {
      title: 'Quantum harmonic oscillator',
      familiarity: 'Heard the terms',
      focus: 'Ladder operators',
      clientDraftKey: 'active-void-p2',
    }) as { voidId: Id<'phaseGFolderlessVoids'>, revision: number }
    await t.mutation(internal.learnPhaseGEmptyKb.recordFolderlessDiscoveredCandidates, {
      tokenIdentifier: OWNER.tokenIdentifier,
      folderlessVoidId: activeVoid.voidId,
      expectedVoidRevision: activeVoid.revision,
      stage: 'lesson',
      candidates: [
        {
          canonicalUrl: prohibitedUrl,
          rightsRevision: 1,
          title: 'Quantum harmonic oscillator',
          publicLocator: prohibitedUrl,
          attribution: 'Wikipedia',
          rightsStatus: 'permitted',
          rightsProvenance: 'html_license',
          verifiedContentHash: 'sha256:active-qho',
          verifiedContentType: 'text/html',
          verifiedExcerpt: 'Zero-point energy ladder operators.',
        },
      ],
    })

    const wsBefore = await owner.query(api.learnPhaseGEmptyKb.getFolderlessVoidWorkspace, {
      folderlessVoidId: activeVoid.voidId,
    }) as {
      workspace: {
        revision: number
        sources: Array<{ id: Id<'phaseGFolderlessSources'>, revision: number, rightsStatus: string, tier: string }>
      }
    }
    expect(wsBefore.workspace.sources[0]).toMatchObject({
      tier: 'T1',
      rightsStatus: 'permitted',
    })

    const makeDiscoveryFetcher = (includeValidCandidate: boolean): FetchLike => async (input) => {
      const url = String(input)
      if (url.startsWith('https://en.wikipedia.org/')) {
        return new Response(JSON.stringify({
          pages: includeValidCandidate
            ? [
                { id: 1, key: 'Quantum_harmonic_oscillator', title: 'Quantum harmonic oscillator' },
                { id: 2, key: 'Creation_and_annihilation_operators', title: 'Creation and annihilation operators' },
              ]
            : [
                { id: 1, key: 'Quantum_harmonic_oscillator', title: 'Quantum harmonic oscillator' },
              ],
        }), { status: 200 })
      }
      if (url.startsWith('https://api.crossref.org/')) {
        return new Response(JSON.stringify({
          message: {
            items: includeValidCandidate
              ? [
                  {
                    DOI: '10.1000/qho-valid-p2',
                    URL: 'https://journals.example.org/qho-valid-p2',
                    title: ['Quantum Harmonic Oscillator Ladder Operators'],
                    publisher: 'Example Physics Society',
                  },
                ]
              : [],
          },
        }), { status: 200 })
      }
      return new Response(JSON.stringify({ message: { items: [] } }), { status: 200 })
    }

    const makeRightsSafeFetch = () => async (url: string): Promise<SafeFetchResult> => {
      if (url === prohibitedUrl) {
        return makeSafeFetchSuccess(url, 'prohibited', undefined)
      }
      return makeSafeFetchSuccess(
        url,
        'permitted',
        `Quantum harmonic oscillator ladder operators tutorial (${url}).`,
      )
    }

    // 1. First run: active T0 source U loses rights -> invalidated + active Void revision bumped
    //    + run aborts cleanly (F6), while unrelated older Void is NOT bumped!
    const firstRun = await orchestratePhaseGDiscovery(
      makeActionCtx(t),
      {
        teachingScope: {
          kind: 'folderless_first_lesson',
          folderlessVoidId: activeVoid.voidId,
          expectedVoidRevision: wsBefore.workspace.revision,
        },
        idempotencyKey: 'p2-first-rights-loss',
      },
      {
        fetcher: makeDiscoveryFetcher(true),
        safeFetch: makeRightsSafeFetch(),
        nowMs: () => seeded.now,
      },
    )
    expect(firstRun).toMatchObject({
      ok: false,
      candidates: [],
      allowLabelledT2Teaching: false,
      reason: 'scope_changed_before_dispatch',
    })

    const wsAfterFirst = await owner.query(api.learnPhaseGEmptyKb.getFolderlessVoidWorkspace, {
      folderlessVoidId: activeVoid.voidId,
    }) as {
      workspace: {
        revision: number
        sources: Array<{ id: Id<'phaseGFolderlessSources'>, publicLocator: string, revision: number, rightsStatus: string, tier: string, verifiedExcerpt: string }>
      }
    }
    expect(wsAfterFirst.workspace.revision).toBe(wsBefore.workspace.revision + 1)
    const prohibitedRowAfterFirst = wsAfterFirst.workspace.sources.find(s => s.publicLocator === prohibitedUrl)
    expect(prohibitedRowAfterFirst).toMatchObject({
      rightsStatus: 'prohibited',
      tier: 'T1',
      verifiedExcerpt: '',
    })
    const olderVoidAfterFirst = await t.run(ctx => ctx.db.get(olderVoid.voidId))
    expect(olderVoidAfterFirst?.revision).toBe(olderVoidBefore!.revision)

    // 2. Subsequent retry on updated expectedVoidRevision encountering the same already-prohibited
    //    URL U alongside valid candidate V succeeds cleanly without re-bumping U or olderVoid!
    const retryNow = seeded.now + 10 * 60_000
    const retryRun = await orchestratePhaseGDiscovery(
      makeActionCtx(t),
      {
        teachingScope: {
          kind: 'folderless_first_lesson',
          folderlessVoidId: activeVoid.voidId,
          expectedVoidRevision: wsAfterFirst.workspace.revision,
        },
        idempotencyKey: 'p2-retry-after-rights-loss',
      },
      {
        fetcher: makeDiscoveryFetcher(true),
        safeFetch: makeRightsSafeFetch(),
        nowMs: () => retryNow,
      },
    )
    expect(retryRun.ok).toBe(true)
    expect(retryRun.candidates.some(c => c.url === validWikiUrl)).toBe(true)
    expect(retryRun.candidates.some(c => c.url === prohibitedUrl)).toBe(false)

    const wsAfterRetry = await owner.query(api.learnPhaseGEmptyKb.getFolderlessVoidWorkspace, {
      folderlessVoidId: activeVoid.voidId,
    }) as {
      workspace: {
        revision: number
        sources: Array<{ id: Id<'phaseGFolderlessSources'>, publicLocator: string, revision: number, rightsStatus: string }>
      }
    }
    const prohibitedRowAfterRetry = wsAfterRetry.workspace.sources.find(s => s.publicLocator === prohibitedUrl)
    expect(prohibitedRowAfterRetry?.revision).toBe(prohibitedRowAfterFirst!.revision)
    expect(wsAfterRetry.workspace.sources.some(s => s.publicLocator === validWikiUrl && s.rightsStatus === 'permitted')).toBe(true)
    const olderVoidAfterRetry = await t.run(ctx => ctx.db.get(olderVoid.voidId))
    expect(olderVoidAfterRetry?.revision).toBe(olderVoidBefore!.revision)

    // 3. T2 fallback run encountering ONLY the already-prohibited URL U succeeds cleanly
    //    instead of failing closed with scope_changed_before_delivery!
    const fallbackNow = retryNow + 10 * 60_000
    const t2FallbackRun = await orchestratePhaseGDiscovery(
      makeActionCtx(t),
      {
        teachingScope: {
          kind: 'folderless_first_lesson',
          folderlessVoidId: activeVoid.voidId,
          expectedVoidRevision: wsAfterRetry.workspace.revision,
        },
        idempotencyKey: 'p2-t2-fallback-with-already-prohibited',
      },
      {
        fetcher: makeDiscoveryFetcher(false),
        safeFetch: makeRightsSafeFetch(),
        nowMs: () => fallbackNow,
      },
    )
    expect(t2FallbackRun).toMatchObject({
      ok: true,
      candidates: [],
      stoppedAtStage: 'exhausted_t2_fallback',
      allowLabelledT2Teaching: true,
    })
  })

  test('P3 (R4a): commitDiscoveryDeliveryAuthority refreshes a stale prohibited folderless source when publisher reinstates rights for unchanged content hash', async () => {
    const t = convexTest(schema, modules)
    const owner = t.withIdentity(OWNER)
    const seeded = await seedEntitledScope(t)
    const targetUrl = 'https://en.wikipedia.org/wiki/Quantum_harmonic_oscillator'
    const unchangedContentHash = 'sha256:qho-unchanged-content-hash-v1'

    const voidCreated = await owner.mutation(api.learnPhaseGEmptyKb.createOrResumeFolderlessVoid, {
      title: 'Quantum harmonic oscillator',
      familiarity: 'Heard the terms',
      focus: 'Ladder operators',
      clientDraftKey: 'reinstate-void-p3',
    }) as { voidId: Id<'phaseGFolderlessVoids'>, revision: number }

    const singleCandidateFetcher: FetchLike = async (input) => {
      const url = String(input)
      if (url.startsWith('https://en.wikipedia.org/')) {
        return new Response(JSON.stringify({
          pages: [
            { id: 1, key: 'Quantum_harmonic_oscillator', title: 'Quantum harmonic oscillator' },
          ],
        }), { status: 200 })
      }
      return new Response(JSON.stringify({ message: { items: [] } }), { status: 200 })
    }

    // 1. Initial discovery records T1 source with unchangedContentHash, setting stage='lesson' and lastDiscoveryIntentRevision=1.
    const initialRun = await orchestratePhaseGDiscovery(
      makeActionCtx(t),
      {
        teachingScope: {
          kind: 'folderless_first_lesson',
          folderlessVoidId: voidCreated.voidId,
          expectedVoidRevision: voidCreated.revision,
        },
        idempotencyKey: 'p3-initial-discovery',
      },
      {
        fetcher: singleCandidateFetcher,
        safeFetch: async url => ({
          ...makeSafeFetchSuccess(url, 'permitted', 'Initial verified excerpt on quantum harmonic oscillator ladder operators.', {
            title: 'Quantum Harmonic Oscillator (Initial)',
            license: 'CC BY-SA 4.0',
            licenseUrl: 'https://creativecommons.org/licenses/by-sa/4.0/',
          }),
          contentHash: unchangedContentHash,
        }),
        nowMs: () => seeded.now,
      },
    )
    expect(initialRun.ok).toBe(true)

    const wsInitial = await owner.query(api.learnPhaseGEmptyKb.getFolderlessVoidWorkspace, {
      folderlessVoidId: voidCreated.voidId,
    }) as {
      workspace: {
        revision: number
        stage: string
        lastDiscoveryIntentRevision: number | null
        sources: Array<{ id: Id<'phaseGFolderlessSources'>, revision: number, rightsStatus: string }>
      }
    }
    expect(wsInitial.workspace.stage).toBe('lesson')
    expect(wsInitial.workspace.lastDiscoveryIntentRevision).toBe(1)
    expect(wsInitial.workspace.sources).toHaveLength(1)

    // Promote to T0 so we also verify reinstatement leaves the row at T1 (requiring explicit re-promotion).
    await owner.mutation(api.learnPhaseGEmptyKb.promoteDiscoveredSourceToT0, {
      folderlessVoidId: voidCreated.voidId,
      sourceId: wsInitial.workspace.sources[0]!.id,
      expectedSourceRevision: wsInitial.workspace.sources[0]!.revision,
    })

    // 2. Publisher withdraws rights -> invalidated to prohibited T1 with empty excerpt.
    await t.mutation(internal.learnPhaseGSearch.invalidateSharedPublicSourceRights, {
      urls: [targetUrl],
      tokenIdentifier: OWNER.tokenIdentifier,
      nowMs: seeded.now + 1_000,
    })
    const wsRevoked = await owner.query(api.learnPhaseGEmptyKb.getFolderlessVoidWorkspace, {
      folderlessVoidId: voidCreated.voidId,
    }) as {
      workspace: {
        revision: number
        sources: Array<{
          id: Id<'phaseGFolderlessSources'>
          revision: number
          rightsStatus: string
          tier: string
          verifiedExcerpt: string
          rightsWithdrawn?: boolean
        }>
      }
    }
    expect(wsRevoked.workspace.sources[0]).toMatchObject({
      rightsStatus: 'prohibited',
      tier: 'T1',
      verifiedExcerpt: '',
      rightsWithdrawn: true,
    })

    // 3. Publisher later reinstates rights for the EXACT SAME content hash!
    const reinstateNow = seeded.now + 10 * 60_000
    const reinstatedExcerpt = 'Reinstated verified publisher excerpt explaining raising and lowering ladder operators.'
    const reinstatedRun = await orchestratePhaseGDiscovery(
      makeActionCtx(t),
      {
        teachingScope: {
          kind: 'folderless_first_lesson',
          folderlessVoidId: voidCreated.voidId,
          expectedVoidRevision: wsRevoked.workspace.revision,
        },
        idempotencyKey: 'p3-reinstated-rights-discovery',
      },
      {
        fetcher: singleCandidateFetcher,
        safeFetch: async url => ({
          ...makeSafeFetchSuccess(url, 'permitted', reinstatedExcerpt, {
            title: 'Quantum Harmonic Oscillator (Reinstated)',
            license: 'CC BY 4.0',
            licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
          }),
          contentHash: unchangedContentHash,
          rights: {
            status: 'permitted',
            provenance: 'link_license',
            policyVersion: LEARN_V2_RIGHTS_POLICY_VERSION,
          },
        }),
        nowMs: () => reinstateNow,
      },
    )
    expect(reinstatedRun.ok).toBe(true)

    // Workspace reflects the refreshed source in place, bumps folderlessVoid.revision once,
    // shows the newly verified excerpt, and keeps tier='T1' until learner promotes again.
    const wsReinstated = await owner.query(api.learnPhaseGEmptyKb.getFolderlessVoidWorkspace, {
      folderlessVoidId: voidCreated.voidId,
    }) as {
      workspace: {
        revision: number
        sources: Array<{
          id: Id<'phaseGFolderlessSources'>
          revision: number
          title: string
          license?: string
          licenseUrl?: string
          rightsStatus: string
          rightsProvenance?: string
          rightsWithdrawn?: boolean
          tier: string
          hasEntailmentVerifiedT0Block: boolean
          promotedAt: number | null
          verifiedExcerpt: string
        }>
      }
    }
    expect(wsReinstated.workspace.revision).toBe(wsRevoked.workspace.revision + 1)
    expect(wsReinstated.workspace.sources).toHaveLength(1)
    const refreshedSource = wsReinstated.workspace.sources[0]!
    expect(refreshedSource).toMatchObject({
      id: wsRevoked.workspace.sources[0]!.id,
      title: 'Quantum Harmonic Oscillator (Reinstated)',
      license: 'CC BY 4.0',
      licenseUrl: 'https://creativecommons.org/licenses/by/4.0',
      rightsStatus: 'permitted',
      rightsProvenance: 'link_license',
      tier: 'T1',
      hasEntailmentVerifiedT0Block: false,
      promotedAt: null,
      verifiedExcerpt: reinstatedExcerpt,
      revision: wsRevoked.workspace.sources[0]!.revision + 1,
    })
    expect(refreshedSource.rightsWithdrawn).toBeUndefined()

    // 4. Learner can now promote the refreshed source back to T0!
    const promoted = await owner.mutation(api.learnPhaseGEmptyKb.promoteDiscoveredSourceToT0, {
      folderlessVoidId: voidCreated.voidId,
      sourceId: refreshedSource.id,
      expectedSourceRevision: refreshedSource.revision,
    }) as {
      promoted: boolean
      workspace: {
        provenance: { acceptedT0Count: number }
        sources: Array<{ id: Id<'phaseGFolderlessSources'>, tier: string, rightsStatus: string }>
      }
    }
    expect(promoted.promoted).toBe(true)
    expect(promoted.workspace.provenance.acceptedT0Count).toBe(1)
    expect(promoted.workspace.sources[0]).toMatchObject({
      id: refreshedSource.id,
      tier: 'T0',
      rightsStatus: 'permitted',
    })
  })

  test('issue #839 P2 #2: orchestratePhaseGDiscovery passes folderlessVoidId so active Void 13+ is synchronously invalidated when live safeFetch observes rights withdrawal', async () => {
    const t = convexTest(schema, modules)
    const owner = t.withIdentity(OWNER)
    const seeded = await seedEntitledScope(t)
    const targetUrl = 'https://en.wikipedia.org/wiki/Quantum_harmonic_oscillator'

    // Seed 12 older folderless Voids sharing targetUrl (already prohibited, which previously
    // saturated .take(12) and starved active Void 13!).
    await t.run(async (ctx) => {
      for (let i = 0; i < 12; i++) {
        const olderVid = await ctx.db.insert('phaseGFolderlessVoids', {
          storageVersion: LEARN_PHASE_G_STORAGE_VERSION,
          userId: OWNER.tokenIdentifier,
          title: `Older Void ${i}`,
          familiarity: 'Heard the terms',
          focus: 'History',
          stage: 'lesson',
          intentRevision: 1,
          status: 'active',
          revision: 3,
          createdAt: seeded.now - 20_000 + i,
          updatedAt: seeded.now - 20_000 + i,
        })
        await ctx.db.insert('phaseGFolderlessSources', {
          storageVersion: LEARN_PHASE_G_STORAGE_VERSION,
          userId: OWNER.tokenIdentifier,
          folderlessVoidId: olderVid,
          sourceKey: `cand:00000000000000${String(i).padStart(2, '0')}`,
          publicSourceId: `cand:00000000000000${String(i).padStart(2, '0')}`,
          canonicalUrl: targetUrl,
          intentRevision: 1,
          tier: 'T1',
          originalTier: 'T1',
          title: `Older Source ${i}`,
          displayHost: 'en.wikipedia.org',
          publicLocator: targetUrl,
          attribution: 'Wikipedia',
          rightsStatus: 'prohibited',
          verifiedContentHash: `sha256:older-starve-${i}`,
          verifiedContentType: 'text/html',
          verifiedExcerpt: '',
          hasEntailmentVerifiedT0Block: false,
          revision: 2,
          createdAt: seeded.now - 20_000 + i,
          updatedAt: seeded.now - 20_000 + i,
        })
      }
    })

    // Create active Void 13 with a live T0 source on targetUrl.
    const void13 = await owner.mutation(api.learnPhaseGEmptyKb.createOrResumeFolderlessVoid, {
      title: 'Quantum harmonic oscillator',
      familiarity: 'Heard the terms',
      focus: 'Ladder operators',
    }) as { voidId: Id<'phaseGFolderlessVoids'>, revision: number }
    const void13SourceId = await t.run(async ctx =>
      ctx.db.insert('phaseGFolderlessSources', {
        storageVersion: LEARN_PHASE_G_STORAGE_VERSION,
        userId: OWNER.tokenIdentifier,
        folderlessVoidId: void13.voidId,
        sourceKey: 'cand:1313131313131313',
        publicSourceId: 'cand:1313131313131313',
        canonicalUrl: targetUrl,
        intentRevision: 1,
        tier: 'T1',
        originalTier: 'T1',
        title: 'Quantum Harmonic Oscillator (Void 13)',
        displayHost: 'en.wikipedia.org',
        publicLocator: targetUrl,
        attribution: 'Wikipedia',
        rightsStatus: 'permitted',
        verifiedContentHash: 'sha256:void-13-live-hash',
        verifiedContentType: 'text/html',
        verifiedExcerpt: 'Live excerpt on Void 13.',
        hasEntailmentVerifiedT0Block: false,
        revision: 1,
        createdAt: seeded.now,
        updatedAt: seeded.now,
      }),
    )

    const result = await orchestratePhaseGDiscovery(
      makeActionCtx(t),
      {
        teachingScope: {
          kind: 'folderless_first_lesson',
          folderlessVoidId: void13.voidId,
          expectedVoidRevision: void13.revision,
        },
        idempotencyKey: '839-void-13-rights-withdrawal',
      },
      {
        fetcher: async (input) => {
          if (String(input).startsWith('https://en.wikipedia.org/')) {
            return new Response(JSON.stringify({
              pages: [{ id: 1, key: 'Quantum_harmonic_oscillator', title: 'Quantum harmonic oscillator' }],
            }), { status: 200 })
          }
          return new Response(JSON.stringify({ message: { items: [] } }), { status: 200 })
        },
        safeFetch: async url => ({
          ...makeSafeFetchSuccess(url, 'prohibited', ''),
          rights: {
            status: 'prohibited',
            provenance: 'none',
            policyVersion: LEARN_V2_RIGHTS_POLICY_VERSION,
          },
        }),
        nowMs: () => seeded.now + 5_000,
      },
    )

    // Void 13's source MUST be synchronously invalidated and its revision bumped,
    // causing in-flight delivery to fail closed with scope_changed_before_delivery!
    expect(result.ok).toBe(false)
    const afterVoid13 = await t.run(async ctx => ({
      voidRow: await ctx.db.get(void13.voidId),
      sourceRow: await ctx.db.get(void13SourceId),
    }))
    expect(afterVoid13.voidRow?.revision).toBe(void13.revision + 1)
    expect(afterVoid13.sourceRow).toMatchObject({
      rightsStatus: 'prohibited',
      tier: 'T1',
      verifiedExcerpt: '',
      revision: 2,
    })
  })

  test('issue #839 P3 #3: Blueprint delivery with open assessment commits ZERO phantom exposure or intervening-learning writes while preserving assistance_requested_denied journaling', async () => {
    try {
      phaseGFlags.measurementResponses = true
      const now = Date.now()
      const t = convexTest(schema, modules)
      const owner = t.withIdentity(OWNER)
      await seedEntitledScope(t)

      // Seed Blueprint Void A (editable source_review) with a FUTURE unopened assessment check
      // (which triggers recordInterveningLearning if admitScopedLearnHelp runs with delivery=true),
      // PLUS an unrelated Void B with a LIVE open assessment check (which makes hasOpenAssessmentTest=true
      // while admitScopedLearnHelp for Void A sees no open match on Void A!).
      const { voidAId, blueprintRevAId, oppOnVoidAId, oppOnVoidBId } = await t.run(async (ctx) => {
        const seededA = await seedMeasurementStorage(ctx, OWNER.tokenIdentifier)
        const activeRevA = await ctx.db.get(seededA.scope.blueprintRevisionId)
        const editableRevAId = await ctx.db.insert('learnBlueprintRevisions', {
          userId: OWNER.tokenIdentifier,
          blueprintId: activeRevA!.blueprintId,
          learningVoidId: seededA.scope.learningVoidId,
          revision: 2,
          recordRevision: 1,
          status: 'source_review',
          sourcePolicy: 'folder_plus_web',
          createdAt: now,
          updatedAt: now,
        })
        await ctx.db.patch(seededA.rows.learnAssessmentOpportunities, {
          phase: 'ready',
          submissionId: undefined,
          openAt: now + 600_000,
          closeAt: now + 3_600_000,
        })

        const seededB = await seedMeasurementStorage(ctx, OWNER.tokenIdentifier)
        await ctx.db.patch(seededB.rows.learnAssessmentOpportunities, {
          phase: 'test_open',
          submissionId: undefined,
          openAt: now - 60_000,
          closeAt: now + 3_600_000,
        })

        return {
          voidAId: seededA.scope.learningVoidId,
          blueprintRevAId: editableRevAId,
          oppOnVoidAId: seededA.rows.learnAssessmentOpportunities,
          oppOnVoidBId: seededB.rows.learnAssessmentOpportunities,
        }
      })

      const beforeExposures = await t.run(ctx => ctx.db.query('learnAssessmentExposures').collect())
      const beforeCount = beforeExposures.length

      // 1. Denied by openAssessment on unrelated Void B -> returns assessment_help_denied
      //    and MUST NOT write any phantom intervening-learning / assistance exposure row!
      const deniedByOpen = await owner.mutation(internal.learnPhaseGSearch.commitDiscoveryDeliveryAuthority, {
        tokenIdentifier: OWNER.tokenIdentifier,
        teachingScope: {
          kind: 'blueprint',
          learningVoidId: voidAId,
          blueprintRevisionId: blueprintRevAId,
          expectedVoidRevision: 1,
          expectedBlueprintRecordRevision: 1,
        },
        acceptedSnapshotPins: [],
        idempotencyKey: '839-p3-blueprint-no-phantom-exposure',
        deliverHelp: true,
        nowMs: now,
      }) as { admitted: boolean, reason?: string }
      expect(deniedByOpen).toEqual({
        admitted: false,
        reason: 'assessment_help_denied',
      })

      const afterDeniedExposures = await t.run(ctx => ctx.db.query('learnAssessmentExposures').collect())
      expect(afterDeniedExposures).toHaveLength(beforeCount)

      await t.run(ctx => ctx.db.patch(oppOnVoidBId, { phase: 'ready', openAt: now + 600_000 }))
      const withdrawn = 'https://example.org/quantum'
      await t.mutation(internal.learnPhaseGSearch.invalidateSharedPublicSourceRights, { urls: [withdrawn] })
      const commit = (urls: string[]) => owner.mutation(internal.learnPhaseGSearch.commitDiscoveryDeliveryAuthority, {
        tokenIdentifier: OWNER.tokenIdentifier,
        teachingScope: { kind: 'blueprint', learningVoidId: voidAId, blueprintRevisionId: blueprintRevAId,
          expectedVoidRevision: 1, expectedBlueprintRecordRevision: 1 },
        acceptedSnapshotPins: [], candidatePins: urls.map(canonicalUrl => ({ canonicalUrl })),
        idempotencyKey: 'survivors-' + urls.length, deliverHelp: true, nowMs: now,
      })
      expect(await commit([withdrawn])).toMatchObject({ admitted: true, suppressedCanonicalUrls: [withdrawn] })
      const practice = () => t.run(async ctx => (await ctx.db.query('learnAssessmentExposures').collect())
        .filter(row => row.purpose === 'practice' && row.learningVoidId === voidAId))
      expect.soft(await practice()).toHaveLength(0)
      expect(await commit([withdrawn, 'https://example.org/live'])).toMatchObject({ admitted: true })
      expect(await practice()).toHaveLength(1)

      // 2. When a live test_open check IS on Void A itself, admitScopedLearnHelp(deliver=false)
      //    STILL denies and journals assistance_requested_denied!
      await t.run(ctx => ctx.db.patch(oppOnVoidAId, {
        phase: 'test_open',
        openAt: now - 60_000,
        closeAt: now + 3_600_000,
      }))
      const deniedDirect = await owner.mutation(internal.learnPhaseGSearch.commitDiscoveryDeliveryAuthority, {
        tokenIdentifier: OWNER.tokenIdentifier,
        teachingScope: {
          kind: 'blueprint',
          learningVoidId: voidAId,
          blueprintRevisionId: blueprintRevAId,
          expectedVoidRevision: 1,
          expectedBlueprintRecordRevision: 1,
        },
        acceptedSnapshotPins: [],
        idempotencyKey: '839-p3-blueprint-direct-denial-journal',
        deliverHelp: true,
        nowMs: now,
      }) as { admitted: boolean, reason?: string }
      expect(deniedDirect.admitted).toBe(false)
      expect(['test_open', 'unavailable']).toContain(deniedDirect.reason)

      const exposuresAfterDirect = await t.run(ctx => ctx.db.query('learnAssessmentExposures').collect())
      expect(
        exposuresAfterDirect.some(
          row => row.assessmentOpportunityId === oppOnVoidAId
            && row.purpose === 'assistance_requested_denied'
            && row.status === 'requested_denied',
        ),
      ).toBe(true)

      // 3. Folderless delivery (scope: null) with open assessment still journals assistance_requested_denied
      //    with reason disclosure_unknown even when deliver=false!
      const folderlessVoid = await owner.mutation(api.learnPhaseGEmptyKb.createOrResumeFolderlessVoid, {
        title: 'Linear algebra eigenvalues',
        familiarity: 'Heard the terms',
        focus: 'Characteristic polynomial',
      }) as { voidId: Id<'phaseGFolderlessVoids'>, revision: number }
      const deniedFolderless = await owner.mutation(internal.learnPhaseGSearch.commitDiscoveryDeliveryAuthority, {
        tokenIdentifier: OWNER.tokenIdentifier,
        teachingScope: {
          kind: 'folderless_first_lesson',
          folderlessVoidId: folderlessVoid.voidId,
          expectedVoidRevision: folderlessVoid.revision,
        },
        acceptedSnapshotPins: [],
        idempotencyKey: '839-p3-folderless-disclosure-unknown',
        deliverHelp: true,
        nowMs: now,
      }) as { admitted: boolean, reason?: string }
      expect(deniedFolderless).toEqual({
        admitted: false,
        reason: 'disclosure_unknown',
      })
      const exposuresAfterFolderless = await t.run(ctx => ctx.db.query('learnAssessmentExposures').collect())
      expect(exposuresAfterFolderless.length).toBeGreaterThan(exposuresAfterDirect.length)
    }
    finally {
      phaseGFlags.measurementResponses = false
    }
  })
})

async function folderlessActionFixture(t: TestConvex) {
  const { now } = await seedEntitledScope(t)
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(now)
  phaseGFlags.paid = false
  vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('unexpected request') }))
  vi.spyOn(safeFetchModule, 'safeFetchSource').mockRejectedValue(new SafeFetchError('network_failure', true))
  const owner = t.withIdentity(OWNER)
  const created = await owner.mutation(api.learnPhaseGEmptyKb.createOrResumeFolderlessVoid, {
    title: 'Quantum harmonic oscillator', focus: 'Ladder operators', familiarity: 'Heard the terms',
  })
  if (!created.enabled) throw new Error('missing workspace')
  const folderlessVoidId = created.voidId
  const run = (expectedVoidRevision = 1) => owner.action(api.learnPhaseGDiscoveryAction.discoverSources, {
    teachingScope: { kind: 'folderless_first_lesson', folderlessVoidId, expectedVoidRevision },
    idempotencyKey: 'registered-discovery',
  })
  const reload = () => owner.query(api.learnPhaseGEmptyKb.getFolderlessVoidWorkspace, { folderlessVoidId })
  const record = (urls: string[]) => t.mutation(internal.learnPhaseGEmptyKb.recordFolderlessDiscoveredCandidates, {
    tokenIdentifier: OWNER.tokenIdentifier, folderlessVoidId, expectedVoidRevision: 1, stage: 'lesson',
    candidates: urls.map((canonicalUrl, index) => ({
      canonicalUrl, publicLocator: canonicalUrl, title: 'Quantum oscillator', attribution: 'Example',
      rightsStatus: 'permitted' as const, rightsProvenance: 'html_license' as const, verifiedContentHash: 'hash-' + index,
      verifiedContentType: 'text/html' as const, verifiedExcerpt: 'Original quantum oscillator passage.',
    })),
  })
  return { run, reload, owner, folderlessVoidId, record, now }
}

test.each(['robots_denied', 'unknown', 'deadline_exceeded', 'network_failure', 'http_status', 'inflight', 'inflight_empty', 'rollback'] as const)(
  '#848 registered refetch and withdrawal during a live publisher request (%s)', async (signal) => {
    const t = convexTest(schema, modules)
    const { run, reload, owner, folderlessVoidId, record } = await folderlessActionFixture(t)
    const url = 'https://en.wikipedia.org/wiki/Quantum_harmonic_oscillator'
    const redirected = 'https://publisher.example.org/restricted'
    const inflight = signal === 'inflight' || signal === 'inflight_empty'
    if (!inflight) await record(signal === 'robots_denied' ? [url, redirected] : [url])
    vi.stubGlobal('fetch', vi.fn(async (input: string) => new Response(JSON.stringify(
      String(input).includes('wikipedia.org')
        ? { pages: [{ id: 1, key: 'Quantum_harmonic_oscillator', title: 'Quantum harmonic oscillator' }] }
        : { message: { items: [] } },
    ))))
    const fetchPublisher = vi.mocked(safeFetchModule.safeFetchSource).mockImplementation(async (requested, options) => {
      if (signal === 'robots_denied') options?.onRobotsDenied?.(redirected)
      if (signal === 'rollback') phaseGFlags.enabled = false
      if (signal === 'unknown' || signal === 'rollback') return makeSafeFetchSuccess(requested, 'unknown')
      if (inflight) {
        await t.mutation(internal.learnPhaseGSearch.invalidateSharedPublicSourceRights, { urls: [url], tokenIdentifier: 'another-owner' })
        return makeSafeFetchSuccess(requested, 'permitted', signal === 'inflight_empty' ? '' : 'Withdrawn quantum oscillator passage.')
      }
      throw new SafeFetchError(signal, signal !== 'robots_denied')
    })
    const result = await run(inflight ? 1 : 2)
    phaseGFlags.enabled = true
    expect(fetchPublisher).toHaveBeenCalled()
    const workspace = (await reload()).workspace!
    const shared = await t.run(ctx => ctx.db.query('phaseGSharedPublicSources').collect())
    if (inflight || signal === 'robots_denied' || signal === 'unknown' || signal === 'rollback') {
      expect(shared).toContainEqual(expect.objectContaining({ rightsStatus: 'prohibited', verifiedExcerpt: '' }))
      expect(JSON.stringify(shared)).not.toContain(url)
      expect(result).toMatchObject({ candidates: [], verifiedCoverageCount: 0, coverageMet: false })
      if (inflight) expect(workspace.sources).toHaveLength(0)
      else {
        if (signal === 'robots_denied') {
          expect(workspace.sources).toHaveLength(2)
          expect(workspace.sources.every(row => row.rightsWithdrawn && !row.verifiedExcerpt)).toBe(true)
        }
        const row = workspace.sources[0]!
        expect(row).toMatchObject({ tier: 'T1', verifiedExcerpt: '', rightsWithdrawn: true })
        await expect(owner.mutation(api.learnPhaseGEmptyKb.promoteDiscoveredSourceToT0, {
          folderlessVoidId, publicSourceId: row.publicSourceId, expectedSourceRevision: row.revision,
        })).rejects.toThrow(/prohibited/u)
      }
    }
    else {
      expect(shared).toEqual([])
      expect(workspace.sources[0]).toMatchObject({ rightsStatus: 'permitted', verifiedExcerpt: 'Original quantum oscillator passage.' })
    }
  },
)

test('#848 rolling back only the paid lane during open database discovery prevents the next paid call', async () => {
  const t = convexTest(schema, modules)
  const { run } = await folderlessActionFixture(t)
  phaseGFlags.paid = true
  vi.stubEnv('EXA_API_KEY', 'exa_test_secret_key_123456')
  const transport = vi.fn(async (input: string) => {
    if (String(input).includes('crossref.org')) phaseGFlags.paid = false
    return new Response(JSON.stringify({ pages: [], message: { items: [] } }))
  })
  vi.stubGlobal('fetch', transport)
  await run()
  expect(phaseGFlags.paid).toBe(false)
  expect(transport).toHaveBeenCalledTimes(2)
  expect(await t.run(ctx => ctx.db.query('phaseGSearchReservations')
    .withIndex('by_userId_and_provider_and_productDayKey', q => q.eq('userId', OWNER.tokenIdentifier).eq('provider', 'web_exa_lite')).first())).toBeNull()
})

test('#848 flipping paid lane off immediately after markPermitDispatched prevents Exa call and settles definitive_no_charge', async () => {
  const t = convexTest(schema, modules)
  const { folderlessVoidId, now } = await folderlessActionFixture(t)
  phaseGFlags.paid = true
  const exaFetcher = vi.fn<FetchLike>(async (input) => {
    const u = String(input)
    if (u.startsWith('https://en.wikipedia.org/')) return new Response(JSON.stringify({ pages: [] }), { status: 200 })
    if (u.startsWith('https://api.crossref.org/')) return new Response(JSON.stringify({ message: { items: [] } }), { status: 200 })
    throw new Error(`Unexpected paid egress to ${u}`)
  })
  const baseCtx = makeActionCtx(t)
  let exaReservationId: string | undefined
  const hookedCtx: Pick<ActionCtx, 'auth' | 'runQuery' | 'runMutation'> = {
    auth: baseCtx.auth,
    runQuery: baseCtx.runQuery,
    runMutation: (async (ref: Parameters<ActionCtx['runMutation']>[0], ...args: unknown[]) => {
      const fn = getFunctionName(ref)
      const payload = (args[0] ?? {}) as Record<string, unknown>
      const result = await (baseCtx.runMutation as (...params: unknown[]) => Promise<unknown>)(ref, ...args)
      if (fn === 'learnPhaseGSearch:reserveAndSealDispatchPermit' && payload.provider === 'web_exa_lite') {
        exaReservationId = (result as { reservationId?: string })?.reservationId
      }
      if (fn === 'learnPhaseGSearch:markPermitDispatched' && exaReservationId && payload.reservationId === exaReservationId) {
        phaseGFlags.paid = false
      }
      return result
    }) as ActionCtx['runMutation'],
  }

  const res = await orchestratePhaseGDiscovery(
    hookedCtx,
    {
      teachingScope: { kind: 'folderless_first_lesson', folderlessVoidId, expectedVoidRevision: 1 },
      idempotencyKey: 'post-dispatch-paid-rollback',
    },
    {
      fetcher: exaFetcher,
      env: { EXA_API_KEY: 'exa_test_secret_key_123456' },
      nowMs: () => now + 50,
    },
  )

  expect(exaReservationId).toBeTruthy()
  expect(phaseGFlags.paid).toBe(false)
  expect(exaFetcher.mock.calls.some(([u]) => String(u).includes('exa.ai'))).toBe(false)
  expect(res.traces.find(tr => tr.stage === 'web_exa_lite')).toMatchObject({
    status: 'denied',
    reasonCode: 'provider_lane_disabled',
  })
  const paidRes = await t.run(ctx => ctx.db.query('phaseGSearchReservations')
    .withIndex('by_userId_and_provider_and_productDayKey', q => q.eq('userId', OWNER.tokenIdentifier).eq('provider', 'web_exa_lite'))
    .first())
  expect(paidRes).toMatchObject({
    status: 'settled_no_charge',
    settledMicroUsd: 0,
    heldMicroUsd: 0,
    outcomeCode: 'provider_lane_disabled',
  })
})

test.each(['robots_denied', 'unknown'] as const)('registered %s suppresses every observed hop and equivalent path without retaining private locators', async (signal) => {
  const t = convexTest(schema, modules)
  const { run, folderlessVoidId } = await folderlessActionFixture(t)
  const start = 'https://en.wikipedia.org/wiki/Quantum_harmonic_oscillator'
  const middle = 'https://publisher.example.org/private-capability/%71uantum?ticket=private-query'
  const end = 'https://publisher.example.org/secret-final'
  vi.stubGlobal('fetch', vi.fn(async (input: string) => new Response(JSON.stringify(
    String(input).includes('wikipedia.org') ? { pages: [{ id: 1, key: 'Quantum_harmonic_oscillator', title: 'Quantum harmonic oscillator' }] } : { message: { items: [] } },
  ))))
  vi.mocked(safeFetchModule.safeFetchSource).mockImplementation(async (requested, options) => {
    if (requested !== start) throw new SafeFetchError('network_failure')
    options?.onSourceUrl?.(middle)
    options?.onSourceUrl?.(end)
    if (signal === 'unknown') return makeSafeFetchSuccess(end, 'unknown')
    options?.onRobotsDenied?.(end)
    throw new SafeFetchError('robots_denied')
  })
  await run()
  const aliases = [start, 'https://publisher.example.org/private-capability/quantum', end]
  const workspace = await t.run(ctx => ctx.db.get(folderlessVoidId))
  const commit = await t.mutation(internal.learnPhaseGSearch.commitDiscoveryDeliveryAuthority, {
    teachingScope: { kind: 'folderless_first_lesson', folderlessVoidId, expectedVoidRevision: workspace!.revision },
    tokenIdentifier: OWNER.tokenIdentifier, acceptedSnapshotPins: [], deliverHelp: true, idempotencyKey: 'chain',
    candidatePins: aliases.map(canonicalUrl => ({ canonicalUrl })),
  })
  expect.soft(commit).toMatchObject({ suppressedCanonicalUrls: aliases })
  const records = await t.run(async ctx => [await ctx.db.query('phaseGSharedPublicSources').collect(), await ctx.db.system.query('_scheduled_functions').collect()])
  expect(JSON.stringify(records)).not.toMatch(/private-capability|private-query|secret-final|Quantum_harmonic_oscillator/)
})

test.each(['submitted', 'fetched', 'correction'] as const)('Blueprint preparation and delivery recheck the %s representation', async (event) => {
  const t = convexTest(schema, modules)
  const submitted = 'https://example.org/start'
  const fetched = 'https://publisher.example.org/quantum'
  const { teachingScope, now } = await seedEntitledScope(t, {
    withAcceptedUrls: [{ url: submitted, filename: 'Quantum braiding of nonabelian anyons' }],
  })
  await t.run(async (ctx) => {
    const snapshot = (await ctx.db.query('learnSourceSnapshots').first())!
    await ctx.db.patch(snapshot._id, { privateLocator: fetched + '?edition=2', publicLocator: 'https://publisher.example.org/' })
    await ctx.db.patch(snapshot.sourceIdentityId, { canonicalUrl: submitted, privateLocator: submitted })
  })
  const args = { tokenIdentifier: OWNER.tokenIdentifier, teachingScope, nowMs: now }
  const before = await t.query(internal.learnPhaseGSearch.prepareDiscoveryContext, args)
  expect(before.existingAcceptedCandidates).toHaveLength(1)
  if (event === 'correction') {
    phaseGFlags.sharedPublicSourceCache = true
    // First confirm changing bare `/quantum` does NOT falsely suppress `/quantum?edition=2`.
    await t.mutation(internal.learnPhaseGSearch.storeVerifiedSharedPublicSource, {
      canonicalUrl: fetched, publicLocator: fetched, title: 'Quantum', attribution: 'Publisher',
      rightsProvenance: 'html_license', contentHash: 'bare-changed', contentType: 'text/html', verifiedExcerpt: 'Bare quantum text',
    })
    expect.soft((await t.query(internal.learnPhaseGSearch.prepareDiscoveryContext, args)).existingAcceptedCandidates).toHaveLength(1)
    // Now correct the actual fetched representation `/quantum?edition=2` -> MUST suppress!
    await t.mutation(internal.learnPhaseGSearch.storeVerifiedSharedPublicSource, {
      canonicalUrl: fetched + '?edition=2', publicLocator: fetched, title: 'Quantum', attribution: 'Publisher',
      rightsProvenance: 'html_license', contentHash: 'changed', contentType: 'text/html', verifiedExcerpt: 'New quantum text',
      fetch: { observationVersion: 0, urls: [fetched + '?edition=2'] },
    })
  }
  else {
    await t.mutation(internal.learnPhaseGSearch.invalidateSharedPublicSourceRights, { urls: [event === 'submitted' ? submitted : fetched] })
  }
  expect.soft((await t.query(internal.learnPhaseGSearch.prepareDiscoveryContext, args)).existingAcceptedCandidates).toEqual([])
  const pins = { ...args, acceptedSnapshotPins: before.acceptedSnapshotPins! }
  const denied = { admitted: false, reason: 'accepted_source_revoked_before_delivery' }
  expect.soft(await t.query(internal.learnPhaseGSearch.verifyDiscoveryDeliveryAuthority, pins)).toEqual(denied)
  expect(await t.mutation(internal.learnPhaseGSearch.commitDiscoveryDeliveryAuthority, {
    ...pins, idempotencyKey: 'redirected', deliverHelp: true,
  })).toEqual(denied)
})

test.each(['redirect', 'query', 'racing'] as const)('a fresh %s fetch uses the destination epoch without reviving stale grants', async (variant) => {
  const t = convexTest(schema, modules)
  const { run, reload, folderlessVoidId } = await folderlessActionFixture(t)
  const target = 'https://publisher.example.org/quantum'
  const finalUrl = target + (variant === 'query' ? '?edition=private' : '')
  const revoke = () => t.mutation(internal.learnPhaseGSearch.invalidateSharedPublicSourceRights, { urls: [target] })
  await revoke()
  vi.stubGlobal('fetch', vi.fn(async (input: string) => new Response(JSON.stringify(
    String(input).includes('wikipedia.org') ? { pages: [{ id: 1, key: 'Quantum_harmonic_oscillator', title: 'Quantum harmonic oscillator' }] } : { message: { items: [] } },
  ))))
  vi.mocked(safeFetchModule.safeFetchSource).mockImplementation(async (requested) => {
    if (!requested.includes('wikipedia.org')) throw new SafeFetchError('network_failure')
    if (variant === 'racing') await revoke()
    return { ...makeSafeFetchSuccess(finalUrl, 'permitted', 'Quantum harmonic oscillator and ladder operators.'), contentHash: 'fresh-hash' }
  })
  const result = await run()
  const workspace = (await reload()).workspace!
  const count = variant === 'racing' ? 0 : 1
  expect(result.candidates).toHaveLength(count)
  expect(workspace.sources).toHaveLength(count)
  if (count) {
    const source = await t.run(ctx => ctx.db.query('phaseGFolderlessSources').first())
    expect(source).toMatchObject({ rightsRevision: 1, tier: 'T1' })
    const stale = await t.mutation(internal.learnPhaseGSearch.commitDiscoveryDeliveryAuthority, {
      teachingScope: { kind: 'folderless_first_lesson', folderlessVoidId, expectedVoidRevision: workspace.revision },
      tokenIdentifier: OWNER.tokenIdentifier, acceptedSnapshotPins: [], deliverHelp: true, idempotencyKey: 'stale',
      candidatePins: [{ canonicalUrl: target, rightsRevision: 0 }],
    })
    expect(stale).toMatchObject({ suppressedCanonicalUrls: [target] })
  }
  expect(JSON.stringify(await t.run(ctx => ctx.db.query('phaseGSharedPublicSources').collect()))).not.toContain('edition=private')
})

test.each(['expiry', 'eviction', 'hash', 'revision', 'bytes', 'valid'] as const)('registered cache delivery rechecks %s after preparation', async (event) => {
  const t = convexTest(schema, modules)
  const { run, reload, now } = await folderlessActionFixture(t)
  phaseGFlags.sharedPublicSourceCache = true
  const canonicalUrl = 'https://example.org/quantum'
  const stored = await t.mutation(internal.learnPhaseGSearch.storeVerifiedSharedPublicSource, {
    canonicalUrl, publicLocator: canonicalUrl, title: 'Quantum harmonic oscillator', attribution: 'Publisher',
    rightsProvenance: 'html_license', contentHash: 'cached-hash', contentType: 'text/html',
    verifiedExcerpt: 'Cached quantum harmonic oscillator and ladder operators.', nowMs: now,
  })
  const sourceId = stored.sourceId
  if (!sourceId) throw new Error('missing cache')
  let visited = false
  vi.stubGlobal('fetch', vi.fn(async () => {
    if (!visited) {
      visited = true
      await t.run(async (ctx) => {
        if (event === 'expiry') await ctx.db.patch(sourceId, { expiresAt: now })
        if (event === 'eviction') await ctx.db.delete(sourceId)
        if (event === 'hash') await ctx.db.patch(sourceId, { contentHash: 'new-hash' })
        if (event === 'revision') await ctx.db.patch(sourceId, { rightsRevision: 1 })
        if (event === 'bytes') await ctx.db.patch(sourceId, { verifiedExcerpt: 'Different bytes' })
      })
    }
    return new Response(JSON.stringify({ pages: [], message: { items: [] } }))
  }))
  const result = await run()
  expect(visited).toBe(true)
  const count = event === 'valid' ? 1 : 0
  expect.soft(result.candidates).toHaveLength(count)
  expect.soft(result.verifiedCoverageCount).toBe(count)
  expect((await reload()).workspace!.sources).toHaveLength(count)
})

test.each(['A', 'B', 'C'] as const)('registered A -> B -> C discovery withdraws cache, both learners, T0 promotion, and rollback export when hop %s is revoked', async (revokedHop) => {
  vi.stubEnv('NUXT_BETTER_AUTH_SECRET', 'synthetic-phase-g-export-secret')
  try {
    const t = convexTest(schema, modules)
    const hopA = 'https://en.wikipedia.org/wiki/Quantum_harmonic_oscillator'
    const hopB = 'https://redirect.example.org/hop-b/quantum'
    const hopC = 'https://publisher.example.org/final-c/quantum'
    const excerpt = 'Quantum harmonic oscillator energy levels and ladder operators.'

    const learner1 = await folderlessActionFixture(t)
    const makeOtherLearner = async (tokenIdentifier: string, name: string) => {
      const owner = t.withIdentity({ tokenIdentifier, name })
      await owner.mutation(api.users.upsertUser, {})
      await t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier, enabled: true })
      const created = await owner.mutation(api.learnPhaseGEmptyKb.createOrResumeFolderlessVoid, {
        title: 'Quantum harmonic oscillator', focus: 'Ladder operators', familiarity: 'Heard the terms',
      })
      if (!created.enabled) throw new Error('missing workspace')
      const folderlessVoidId = created.voidId
      return {
        owner,
        folderlessVoidId,
        run: (expectedVoidRevision = 1) => owner.action(api.learnPhaseGDiscoveryAction.discoverSources, {
          teachingScope: { kind: 'folderless_first_lesson', folderlessVoidId, expectedVoidRevision },
          idempotencyKey: `registered-discovery-${name}`,
        }),
        reload: () => owner.query(api.learnPhaseGEmptyKb.getFolderlessVoidWorkspace, { folderlessVoidId }),
      }
    }

    phaseGFlags.sharedPublicSourceCache = true
    vi.stubGlobal('fetch', vi.fn(async (input: string) => new Response(JSON.stringify(
      String(input).includes('wikipedia.org')
        ? { pages: [{ id: 1, key: 'Quantum_harmonic_oscillator', title: 'Quantum harmonic oscillator' }] }
        : { message: { items: [] } },
    ))))
    vi.mocked(safeFetchModule.safeFetchSource).mockImplementation(async (requested, options) => {
      if (!requested.includes('wikipedia.org')) throw new SafeFetchError('network_failure')
      options?.onSourceUrl?.(hopA)
      options?.onSourceUrl?.(hopB)
      options?.onSourceUrl?.(hopC)
      return {
        ...makeSafeFetchSuccess(hopC, 'permitted', excerpt),
        observedUrls: [hopA, hopB, hopC],
        contentHash: 'abc-redirect-hash-001',
      }
    })

    const run1 = await learner1.run()
    expect(run1.candidates).toHaveLength(1)
    const ws1Before = (await learner1.reload()).workspace!
    expect(ws1Before.sources).toHaveLength(1)
    expect(ws1Before.sources[0]).toMatchObject({ verifiedExcerpt: excerpt })
    expect(ws1Before.sources[0]?.rightsWithdrawn).toBeUndefined()

    // Second entitled learner hits the shared public cache for C (Wikimedia returns empty).
    const learner2 = await makeOtherLearner('https://auth.example.com|phase-g-owner-2', 'Owner-2')
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ pages: [], message: { items: [] } }))))
    const run2 = await learner2.run()
    expect(run2.candidates).toHaveLength(1)
    const ws2Before = (await learner2.reload()).workspace!
    expect(ws2Before.sources).toHaveLength(1)
    expect(ws2Before.sources[0]).toMatchObject({ verifiedExcerpt: excerpt })
    expect(ws2Before.sources[0]?.rightsWithdrawn).toBeUndefined()

    // Confirm both learners' stored folderless sources and the shared cache row persist all 3 hop grants.
    const storedBefore = await t.run(async (ctx) => ({
      shared: await ctx.db.query('phaseGSharedPublicSources').withIndex('by_canonicalUrl', q => q.eq('canonicalUrl', hopC)).unique(),
      folderless: await ctx.db.query('phaseGFolderlessSources').collect(),
    }))
    expect(storedBefore.shared?.rightsGrants).toHaveLength(6)
    expect(storedBefore.shared?.hasRedirectHops).toBe(true)
    expect(storedBefore.folderless).toHaveLength(2)
    expect(storedBefore.folderless.every(row => row.rightsGrants?.length === 6 && row.hasRedirectHops === true)).toBe(true)

    const revokedUrl = revokedHop === 'A' ? hopA : revokedHop === 'B' ? hopB : hopC
    const withdrawal = await t.mutation(internal.learnPhaseGSearch.invalidateSharedPublicSourceRights, {
      urls: [revokedUrl],
      reason: 'rights_prohibited',
    })
    expect(withdrawal).toMatchObject({ kind: 'invalidated', invalidatedShared: 1 })
    expect(withdrawal.invalidatedOwnerSources).toBe(2)

    // Learner 3 must NOT receive C from the shared cache after A, B, or C is revoked.
    const learner3 = await makeOtherLearner('https://auth.example.com|phase-g-owner-3', 'Owner-3')
    const prep3 = await t.query(internal.learnPhaseGSearch.prepareDiscoveryContext, {
      tokenIdentifier: 'https://auth.example.com|phase-g-owner-3',
      teachingScope: { kind: 'folderless_first_lesson', folderlessVoidId: learner3.folderlessVoidId, expectedVoidRevision: 1 },
    })
    expect(prep3.sharedPublicCandidates).toEqual([])

    // Both Learner 1 and Learner 2 must see immediate suppression and T0 promotion refusal.
    const learnerRows = await t.run(ctx => ctx.db.query('phaseGFolderlessSources').collect())
    for (const learner of [{ ...learner1, owner: t.withIdentity(OWNER) }, learner2]) {
      const ws = (await learner.reload()).workspace!
      expect(ws.sources[0]).toMatchObject({ rightsWithdrawn: true, verifiedExcerpt: '', tier: 'T1' })
      const row = learnerRows.find(r => r.folderlessVoidId === learner.folderlessVoidId)!
      await expect(learner.owner.mutation(api.learnPhaseGEmptyKb.promoteDiscoveredSourceToT0, {
        folderlessVoidId: learner.folderlessVoidId,
        sourceId: row._id,
        expectedSourceRevision: row.revision,
      })).rejects.toThrow(/prohibited/u)
    }

    // Roll back all Phase G flags: personal export must still redact both learners.
    phaseGFlags.enabled = false
    phaseGFlags.sharedPublicSourceCache = false
    for (const learner of [{ ...learner1, owner: t.withIdentity(OWNER) }, learner2]) {
      let auth = await learner.owner.mutation(api.dataExport.authorizePersonalExport, {})
      while (!auth.done) {
        auth = await learner.owner.mutation(api.dataExport.authorizePersonalExport, {
          authorizationId: auth.authorizationId, cursor: auth.cursor ?? undefined,
        })
      }
      const exported = await learner.owner.query(api.dataExport.getUserDataPage, {
        collection: 'phaseGFolderlessSources',
        paginationOpts: { numItems: 8, cursor: null },
        authorizationId: auth.authorizationId,
      })
      expect(exported.page[0]).toMatchObject({ rightsStatus: 'prohibited', hasEntailmentVerifiedT0Block: false })
      expect(JSON.stringify(exported)).not.toContain(excerpt)
    }

    await t.finishAllScheduledFunctions(() => {})
    const afterCleanup = await t.run(async (ctx) => ({
      cacheRow: await ctx.db.query('phaseGSharedPublicSources').withIndex('by_canonicalUrl', q => q.eq('canonicalUrl', hopC)).unique(),
      folderless: await ctx.db.query('phaseGFolderlessSources').collect(),
    }))
    expect(afterCleanup.cacheRow).toBeNull()
    expect(afterCleanup.folderless.every(row => row.rightsStatus === 'prohibited' && row.verifiedExcerpt === '')).toBe(true)

    // Same-byte regrant of the revoked hop must NEVER revive either learner's stale grant.
    phaseGFlags.enabled = true
    phaseGFlags.sharedPublicSourceCache = true
    const regrant = await t.mutation(internal.learnPhaseGSearch.storeVerifiedSharedPublicSource, {
      canonicalUrl: revokedUrl,
      publicLocator: revokedUrl,
      title: 'Quantum harmonic oscillator',
      attribution: 'Publisher',
      license: 'CC0-1.0',
      licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
      rightsProvenance: 'html_license',
      contentHash: 'abc-redirect-hash-001',
      contentType: 'text/html',
      verifiedExcerpt: excerpt,
      expectedRightsRevision: 1,
    })
    expect(regrant).toMatchObject({ rightsRevision: 1 })
    for (const learner of [learner1, learner2]) {
      const ws = (await learner.reload()).workspace!
      expect(ws.sources[0]).toMatchObject({ rightsWithdrawn: true, verifiedExcerpt: '', tier: 'T1' })
    }
  }
  finally {
    vi.useRealTimers()
  }
})

test.each(['withdraw_A', 'withdraw_B', 'regrant_B_same_bytes', 'license_correction_B'] as const)(
  'promoted T0 A -> B -> C rediscovery suppresses withdrawn/corrected hop (%s) before delayed cleanup reaches owner',
  async (scenario) => {
    vi.useFakeTimers()
    try {
      const t = convexTest(schema, modules)
      const learner = await folderlessActionFixture(t)
      phaseGFlags.sharedPublicSourceCache = true
      const hopA = 'https://en.wikipedia.org/wiki/Quantum_harmonic_oscillator'
      const hopB = 'https://cdn.example.org/t0-hop-b'
      const hopC = 'https://publisher.example.org/t0-final-c'
      const contentHash = 'a'.repeat(64)
      const excerpt = 'Quantum harmonic oscillator ladder operator derivation for T0 rediscovery.'

      vi.stubGlobal('fetch', vi.fn(async (input: string) => new Response(JSON.stringify(
        String(input).includes('wikipedia.org')
          ? { pages: [{ id: 1, key: 'Quantum_harmonic_oscillator', title: 'Quantum harmonic oscillator' }] }
          : { message: { items: [] } },
      ))))
      vi.mocked(safeFetchModule.safeFetchSource).mockImplementation(async (requested, options) => {
        if (requested !== hopA) throw new SafeFetchError('network_failure')
        options?.onSourceUrl?.(hopA)
        options?.onSourceUrl?.(hopB)
        options?.onSourceUrl?.(hopC)
        return {
          ...makeSafeFetchSuccess(hopC, 'permitted', excerpt),
          observedUrls: [hopA, hopB, hopC],
          license: 'CC0-1.0',
          licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
          contentHash,
        }
      })

      // 1. Discover and promote T1 -> T0 with full A -> B -> C stored hop grants.
      const first = await learner.run(1)
      expect(first.verifiedCoverageCount).toBe(1)
      const storedRow = (await t.run(ctx => ctx.db.query('phaseGFolderlessSources').first()))!
      expect(storedRow.rightsGrants).toHaveLength(6)
      const owner = t.withIdentity(OWNER)
      await owner.mutation(api.learnPhaseGEmptyKb.promoteDiscoveredSourceToT0, {
        folderlessVoidId: learner.folderlessVoidId,
        sourceId: storedRow._id,
        expectedSourceRevision: storedRow.revision,
      })
      await t.finishAllScheduledFunctions(vi.runAllTimers)

      // 2. Seed 8 earlier recipients sharing hopA/hopB/hopC so the first cleanup batch
      //    is completely consumed before reaching our T0 owner!
      const { sourceRightsKey } = await import('./lib/learnPhaseGSourceAuthority')
      const [keyA, keyB, keyC] = await Promise.all([sourceRightsKey(hopA), sourceRightsKey(hopB), sourceRightsKey(hopC)])
      await t.run(async (ctx) => {
        const now = Date.now()
        for (let i = 0; i < 8; i++) {
          const otherUser = `https://auth.example.com|delay-recipient-${i}`
          const otherVoid = await ctx.db.insert('phaseGFolderlessVoids', {
            storageVersion: 'learn-v2.phase-g-storage.v1',
            userId: otherUser,
            title: `Other ${i}`,
            familiarity: 'First time seeing this',
            focus: 'Quantum harmonic oscillator',
            stage: 'discovery',
            status: 'active',
            revision: 1,
            createdAt: now - 10_000 + i,
            updatedAt: now - 10_000 + i,
          })
          await ctx.db.insert('phaseGFolderlessSources', {
            storageVersion: 'learn-v2.phase-g-storage.v1',
            userId: otherUser,
            folderlessVoidId: otherVoid,
            sourceKey: `delay-${i}`,
            canonicalUrl: hopC,
            rightsRevision: 0,
            rightsKey: keyC!,
            rightsGrants: [
              { key: keyC!, revision: 0 },
              { key: keyA!, revision: 0 },
              { key: keyB!, revision: 0 },
            ],
            hasRedirectHops: true,
            tier: 'T1',
            originalTier: 'T1',
            title: 'Other recipient',
            displayHost: 'publisher.example.org',
            publicLocator: hopC,
            attribution: 'Publisher',
            rightsStatus: 'permitted',
            rightsProvenance: 'html_license',
            verifiedContentHash: contentHash,
            verifiedContentType: 'text/html',
            verifiedExcerpt: excerpt,
            hasEntailmentVerifiedT0Block: false,
            revision: 1,
            createdAt: now - 10_000 + i,
            updatedAt: now - 10_000 + i,
          })
        }
      })

      // 3. Prepare T0 rediscovery BEFORE the hop change, then mutate hop A or B AFTER
      //    preparation (before delivery commit) — simulating the exact TOCTOU race while
      //    8 earlier recipients consume the first cleanup batch!
      const wsBefore = (await learner.reload()).workspace!
      const prep = await t.query(internal.learnPhaseGSearch.prepareDiscoveryContext, {
        tokenIdentifier: OWNER.tokenIdentifier,
        teachingScope: {
          kind: 'folderless_first_lesson',
          folderlessVoidId: learner.folderlessVoidId,
          expectedVoidRevision: wsBefore.revision,
        },
        nowMs: learner.now,
      })
      expect(prep.existingAcceptedCandidates).toHaveLength(1)
      expect(prep.existingAcceptedCandidates[0]?.grants).toHaveLength(6)
      expect(prep.existingAcceptedCandidates[0]?.folderlessSourceId).toBe(String(storedRow._id))

      // Trigger the hop change between prepareDiscoveryContext and commitDiscoveryDeliveryAuthority
      // (without running scheduled continuations, so our owner's row is still untouched in DB!).
      const targetHop = scenario === 'withdraw_A' ? hopA : hopB
      const mutateTargetHop = async () => {
        if (scenario === 'withdraw_A' || scenario === 'withdraw_B') {
          await t.mutation(internal.learnPhaseGSearch.invalidateSharedPublicSourceRights, {
            urls: [targetHop],
            reason: 'robots_denied',
            nowMs: learner.now + 100,
          })
        }
        else if (scenario === 'regrant_B_same_bytes') {
          await t.mutation(internal.learnPhaseGSearch.invalidateSharedPublicSourceRights, {
            urls: [hopB],
            reason: 'rights_prohibited',
            nowMs: learner.now + 100,
          })
          await t.mutation(internal.learnPhaseGSearch.storeVerifiedSharedPublicSource, {
            canonicalUrl: hopB,
            publicLocator: hopB,
            title: 'Quantum harmonic oscillator',
            attribution: 'Publisher',
            license: 'CC0-1.0',
            licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
            rightsProvenance: 'html_license',
            contentHash,
            contentType: 'text/html',
            verifiedExcerpt: excerpt,
            expectedRightsRevision: 1,
            nowMs: learner.now + 120,
          })
        }
        else {
          await t.mutation(internal.learnPhaseGSearch.storeVerifiedSharedPublicSource, {
            canonicalUrl: hopB,
            publicLocator: hopB,
            title: 'Quantum harmonic oscillator',
            attribution: 'Publisher',
            license: 'PDM-1.0',
            licenseUrl: 'https://creativecommons.org/publicdomain/mark/1.0/',
            rightsProvenance: 'html_license',
            contentHash,
            contentType: 'text/html',
            verifiedExcerpt: excerpt,
            expectedRightsRevision: 0,
            nowMs: learner.now + 100,
          })
        }
      }

      // Hook into the real registered orchestratePhaseGDiscovery pipeline right after
      // prepareDiscoveryContext and before commitDiscoveryDeliveryAuthority!
      let mutated = false
      const originalRunQuery = t.query.bind(t)
      const hookedCtx = {
        auth: { getUserIdentity: async () => OWNER },
        runQuery: async (ref: Parameters<typeof t.query>[0], qArgs: Record<string, unknown>) => {
          const res = await originalRunQuery(ref, qArgs as never)
          if (!mutated && typeof res === 'object' && res !== null && 'existingAcceptedCandidates' in res) {
            mutated = true
            await mutateTargetHop()
          }
          return res
        },
        runMutation: t.mutation.bind(t),
      }
      // Make external providers return empty so only existing T0 could satisfy coverage.
      vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ pages: [], message: { items: [] } }))))

      const rediscovery = await orchestratePhaseGDiscovery(hookedCtx as never, {
        teachingScope: {
          kind: 'folderless_first_lesson',
          folderlessVoidId: learner.folderlessVoidId,
          expectedVoidRevision: wsBefore.revision,
        },
        idempotencyKey: `t0-rediscovery-${scenario}`,
      }, { nowMs: () => learner.now + 200 })

      expect(mutated).toBe(true)
      expect(rediscovery.verifiedCoverageCount).toBe(0)
      expect(rediscovery.coverageMet).toBe(false)
      expect(rediscovery.candidates).toEqual([])
      expect(JSON.stringify(rediscovery)).not.toContain(excerpt)
    }
    finally {
      vi.useRealTimers()
    }
  },
)

test.each([401, 403] as const)('discovery HTTP %i authentication_required withdraws prior grant across promotion, workspace, and rollback export', async (statusCode) => {
  vi.useFakeTimers()
  try {
    const t = convexTest(schema, modules)
    const { run, reload, owner, folderlessVoidId, record } = await folderlessActionFixture(t)
    const url = 'https://en.wikipedia.org/wiki/Quantum_harmonic_oscillator'
    const redirected = `https://publisher.example.org/gated-${statusCode}`
    await record([url, redirected])

    vi.stubGlobal('fetch', vi.fn(async (input: string) => new Response(JSON.stringify(
      String(input).includes('wikipedia.org')
        ? { pages: [{ id: 1, key: 'Quantum_harmonic_oscillator', title: 'Quantum harmonic oscillator' }] }
        : { message: { items: [] } },
    ))))
    vi.mocked(safeFetchModule.safeFetchSource).mockImplementation(async (requested, options) => {
      options?.onSourceUrl?.(requested)
      options?.onSourceUrl?.(redirected)
      throw new SafeFetchError('authentication_required', false, [requested, redirected])
    })

    const result = await run(2)
    expect(result).toMatchObject({ candidates: [], verifiedCoverageCount: 0, coverageMet: false })

    const workspace = (await reload()).workspace!
    expect(workspace.sources).toHaveLength(2)
    expect(workspace.sources.every(row => row.rightsWithdrawn && !row.verifiedExcerpt)).toBe(true)
    const row = workspace.sources[0]!
    await expect(owner.mutation(api.learnPhaseGEmptyKb.promoteDiscoveredSourceToT0, {
      folderlessVoidId, publicSourceId: row.publicSourceId, expectedSourceRevision: row.revision,
    })).rejects.toThrow(/prohibited/u)

    // Rollback export must also withhold withdrawn excerpt.
    phaseGFlags.enabled = false
    let auth = await owner.mutation(api.dataExport.authorizePersonalExport, {})
    while (!auth.done) {
      auth = await owner.mutation(api.dataExport.authorizePersonalExport, {
        authorizationId: auth.authorizationId, cursor: auth.cursor ?? undefined,
      })
    }
    const exported = await owner.query(api.dataExport.getUserDataPage, {
      collection: 'phaseGFolderlessSources',
      paginationOpts: { numItems: 8, cursor: null },
      authorizationId: auth.authorizationId,
    })
    expect(exported.page.every(item => 'rightsStatus' in item && item.rightsStatus === 'prohibited' && !('verifiedExcerpt' in item))).toBe(true)
  }
  finally {
    vi.useRealTimers()
  }
})

test.each(['excerptless_pdf_content_change', 'rollback_content_change', 'rollback_cc0_to_pdm_same_bytes'] as const)(
  'discovery records definitive correction (%s) so prior revision advances, rollback export withholds excerpt, and re-enabled T0 promotion is rejected',
  async (scenario) => {
    vi.useFakeTimers()
    vi.stubEnv('NUXT_BETTER_AUTH_SECRET', 'synthetic-phase-g-export-secret')
    try {
      const t = convexTest(schema, modules)
      const learner1 = await folderlessActionFixture(t)
      const learner2Identity = { tokenIdentifier: `https://auth.example.com|observer-${scenario}`, name: 'Observer' }
      const owner2 = t.withIdentity(learner2Identity)
      await owner2.mutation(api.users.upsertUser, {})
      await t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: learner2Identity.tokenIdentifier, enabled: true })
      const created2 = await owner2.mutation(api.learnPhaseGEmptyKb.createOrResumeFolderlessVoid, {
        title: 'Quantum harmonic oscillator', focus: 'Ladder operators', familiarity: 'Heard the terms',
      })
      if (!created2.enabled) throw new Error('missing workspace')
      const learner2 = {
        folderlessVoidId: created2.voidId,
        run: (expectedVoidRevision = 1) => owner2.action(api.learnPhaseGDiscoveryAction.discoverSources, {
          teachingScope: { kind: 'folderless_first_lesson', folderlessVoidId: created2.voidId, expectedVoidRevision },
          idempotencyKey: `observer-discovery-${scenario}`,
        }),
      }
      phaseGFlags.sharedPublicSourceCache = true

      const url = 'https://en.wikipedia.org/wiki/Quantum_harmonic_oscillator'
      const h1 = '1'.repeat(64)
      const h2 = '2'.repeat(64)
      const excerpt1 = 'Original quantum harmonic oscillator permitted passage.'

      vi.stubGlobal('fetch', vi.fn(async (input: string) => new Response(JSON.stringify(
        String(input).includes('wikipedia.org')
          ? { pages: [{ id: 1, key: 'Quantum_harmonic_oscillator', title: 'Quantum harmonic oscillator' }] }
          : { message: { items: [] } },
      ))))

      // 1. Learner 1 acquires permitted HTML page at rightsRevision 0 (h1, CC0-1.0).
      vi.mocked(safeFetchModule.safeFetchSource).mockImplementationOnce(async () => ({
        ...makeSafeFetchSuccess(url, 'permitted', excerpt1),
        license: 'CC0-1.0',
        licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
        contentHash: h1,
      }))
      expect((await learner1.run(1)).verifiedCoverageCount).toBe(1)
      const learner1RowBefore = (await t.run(ctx => ctx.db.query('phaseGFolderlessSources').first()))!
      expect(learner1RowBefore.rightsRevision).toBe(0)

      // 2. Evict shared cache so Learner 2 performs a live publisher fetch observing the replacement.
      await t.run(async (ctx) => {
        const cacheRow = await ctx.db.query('phaseGSharedPublicSources').withIndex('by_canonicalUrl', q => q.eq('canonicalUrl', url)).unique()
        if (cacheRow) await ctx.db.delete(cacheRow._id)
      })

      vi.mocked(safeFetchModule.safeFetchSource).mockImplementationOnce(async () => {
        if (scenario === 'excerptless_pdf_content_change') {
          return {
            finalUrl: url,
            observedUrls: [url],
            publicLocator: url,
            title: 'Quantum harmonic oscillator PDF',
            license: 'CC0-1.0',
            licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
            contentHash: h2,
            contentType: 'application/pdf',
            wireBytes: 256,
            decodedBytes: 256,
            excerpt: undefined,
            trustClassification: 'untrusted_source_data',
            rights: { status: 'permitted', provenance: 'link_license', policyVersion: 'learn-v2.rights.v2' },
            fetchPolicyVersion: 'learn-v2.fetch.v2',
          }
        }
        // Mid-flight rollback occurs while the publisher fetch is executing!
        phaseGFlags.enabled = false
        phaseGFlags.sharedPublicSourceCache = false
        if (scenario === 'rollback_content_change') {
          return {
            ...makeSafeFetchSuccess(url, 'permitted', 'Updated replacement quantum oscillator passage.'),
            license: 'CC0-1.0',
            licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
            contentHash: h2,
          }
        }
        return {
          ...makeSafeFetchSuccess(url, 'permitted', excerpt1),
          license: 'PDM-1.0',
          licenseUrl: 'https://creativecommons.org/publicdomain/mark/1.0/',
          contentHash: h1,
        }
      })

      const res2 = await learner2.run(1)
      expect(res2.candidates).toEqual([])
      expect(res2.verifiedCoverageCount).toBe(0)

      // Canonical representation authority revision MUST have advanced from 0 -> 1
      // while the shared path barrier stays at 0 (sparing sibling query representations)!
      const { readAuthority, readRepresentationAuthority } = await import('./lib/learnPhaseGSourceAuthority')
      const pathAfter = await t.run(ctx => readAuthority(ctx, url))
      const reprAfter = await t.run(ctx => readRepresentationAuthority(ctx, url))
      expect(pathAfter?.revision).toBe(0)
      expect(reprAfter?.revision).toBe(1)

      // During rollback: Learner 1's export MUST omit the old excerpt, and no new cache/grant was admitted for Learner 2!
      phaseGFlags.enabled = false
      phaseGFlags.sharedPublicSourceCache = false
      const owner1 = t.withIdentity(OWNER)
      let auth = await owner1.mutation(api.dataExport.authorizePersonalExport, {})
      while (!auth.done) {
        auth = await owner1.mutation(api.dataExport.authorizePersonalExport, {
          authorizationId: auth.authorizationId, cursor: auth.cursor ?? undefined,
        })
      }
      const exported1 = await owner1.query(api.dataExport.getUserDataPage, {
        collection: 'phaseGFolderlessSources',
        paginationOpts: { numItems: 8, cursor: null },
        authorizationId: auth.authorizationId,
      })
      expect(exported1.page[0]).toMatchObject({ rightsStatus: 'prohibited' })
      expect(JSON.stringify(exported1)).not.toContain(excerpt1)

      const learner2Rows = await t.run(ctx =>
        ctx.db.query('phaseGFolderlessSources')
          .withIndex('by_userId_and_folderlessVoidId', q => q.eq('userId', learner2Identity.tokenIdentifier).eq('folderlessVoidId', learner2.folderlessVoidId))
          .collect(),
      )
      expect(learner2Rows).toEqual([])

      // After re-enabling: Learner 1 MUST NOT be able to promote the stale revision-0 source!
      phaseGFlags.enabled = true
      const currentRow1 = (await t.run(ctx => ctx.db.get(learner1RowBefore._id)))!
      await expect(owner1.mutation(api.learnPhaseGEmptyKb.promoteDiscoveredSourceToT0, {
        folderlessVoidId: learner1.folderlessVoidId,
        sourceId: currentRow1._id,
        expectedSourceRevision: currentRow1.revision,
      })).rejects.toThrow(/prohibited/u)

      // Bounded scheduled cleanup drains Learner 1's stale row cleanly.
      await t.finishAllScheduledFunctions(vi.runAllTimers)
      const drainedRow1 = await t.run(ctx => ctx.db.get(learner1RowBefore._id))
      expect(drainedRow1).toMatchObject({ rightsStatus: 'prohibited', verifiedExcerpt: '' })
    }
    finally {
      vi.useRealTimers()
    }
  },
)

test('correcting /view?article=1 or bare /view keeps sibling representations deliverable while path-wide denial suppresses all three', async () => {
  vi.useFakeTimers()
  try {
    const t = convexTest(schema, modules)
    const owner = t.withIdentity(OWNER)
    const now = Date.now()
    await owner.mutation(api.users.upsertUser, {})
    await t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: OWNER.tokenIdentifier, enabled: true })
    const created = await owner.mutation(api.learnPhaseGEmptyKb.createOrResumeFolderlessVoid, {
      title: 'Query isolation discovery', familiarity: 'Heard the terms', focus: 'Article isolation',
    })
    if (!created.enabled) throw new Error('Expected folderless void')

    const bareUrl = 'https://query-delivery.example.org/view'
    const url1 = `${bareUrl}?article=1`
    const url2 = `${bareUrl}?article=2`
    const hBare1 = '0'.repeat(64)
    const hBare2 = '8'.repeat(64)
    const h1 = '1'.repeat(64)
    const h1Updated = '9'.repeat(64)
    const h2 = '2'.repeat(64)

    // Establish query representations first (creating an empty pathOnly barrier at `/view`),
    // then admit bare `/view` and verify the empty pathOnly barrier does NOT advance!
    const stored1 = await t.mutation(internal.learnPhaseGSearch.storeVerifiedSharedPublicSource, {
      canonicalUrl: url1, publicLocator: bareUrl,
      title: 'Article 1', attribution: 'Publisher', license: 'CC0-1.0',
      licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
      rightsProvenance: 'html_license', rightsPolicyVersion: 'learn-v2.rights.v2',
      contentHash: h1, contentType: 'text/html', verifiedExcerpt: 'Article 1 original excerpt.',
      fetch: { observationVersion: 0, urls: [url1] }, nowMs: now,
    })
    const stored2 = await t.mutation(internal.learnPhaseGSearch.storeVerifiedSharedPublicSource, {
      canonicalUrl: url2, publicLocator: bareUrl,
      title: 'Article 2', attribution: 'Publisher', license: 'CC0-1.0',
      licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
      rightsProvenance: 'html_license', rightsPolicyVersion: 'learn-v2.rights.v2',
      contentHash: h2, contentType: 'text/html', verifiedExcerpt: 'Article 2 original excerpt.',
      fetch: { observationVersion: 0, urls: [url2] }, nowMs: now + 1,
    })
    const storedBare = await t.mutation(internal.learnPhaseGSearch.storeVerifiedSharedPublicSource, {
      canonicalUrl: bareUrl, publicLocator: bareUrl,
      title: 'Bare View', attribution: 'Publisher', license: 'CC0-1.0',
      licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
      rightsProvenance: 'html_license', rightsPolicyVersion: 'learn-v2.rights.v2',
      contentHash: hBare1, contentType: 'text/html', verifiedExcerpt: 'Bare view original excerpt.',
      fetch: { observationVersion: 0, urls: [bareUrl] }, nowMs: now + 2,
    })
    if (!('grants' in stored1) || !('grants' in stored2) || !('grants' in storedBare)) {
      throw new Error('Expected grants for bare and query articles')
    }
    const { latestObservation, readAuthority, readRepresentationAuthority } = await import('./lib/learnPhaseGSourceAuthority')
    expect((await t.run(ctx => readAuthority(ctx, bareUrl)))?.revision).toBe(0)

    // Updating bare `/view` content advances ONLY bare repr authority; path barrier stays 0 and siblings survive!
    const obsBeforeBareUpdate = await t.run(ctx => latestObservation(ctx))
    await t.mutation(internal.learnPhaseGSearch.storeVerifiedSharedPublicSource, {
      canonicalUrl: bareUrl, publicLocator: bareUrl,
      title: 'Bare View', attribution: 'Publisher', license: 'CC0-1.0',
      licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
      rightsProvenance: 'html_license', rightsPolicyVersion: 'learn-v2.rights.v2',
      contentHash: hBare2, contentType: 'text/html', verifiedExcerpt: 'Bare view updated excerpt.',
      fetch: { observationVersion: obsBeforeBareUpdate, urls: [bareUrl] }, nowMs: now + 3,
    })
    expect((await t.run(ctx => readAuthority(ctx, bareUrl)))?.revision).toBe(0)
    expect((await t.run(ctx => readRepresentationAuthority(ctx, bareUrl)))?.revision).toBe(1)

    // Now correct ONLY /view?article=1 (h1 -> h1Updated).
    const obsBeforeCorrection = await t.run(ctx => latestObservation(ctx))
    await t.mutation(internal.learnPhaseGSearch.storeVerifiedSharedPublicSource, {
      canonicalUrl: url1, publicLocator: bareUrl,
      title: 'Article 1', attribution: 'Publisher', license: 'CC0-1.0',
      licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
      rightsProvenance: 'html_license', rightsPolicyVersion: 'learn-v2.rights.v2',
      contentHash: h1Updated, contentType: 'text/html', verifiedExcerpt: 'Article 1 updated excerpt.',
      fetch: { observationVersion: obsBeforeCorrection, urls: [url1] }, nowMs: now + 4,
    })

    // Delivery MUST suppress stale bare `/view` and stale `/view?article=1`, while keeping `/view?article=2` deliverable!
    const delivery = await owner.mutation(internal.learnPhaseGSearch.commitDiscoveryDeliveryAuthority, {
      tokenIdentifier: OWNER.tokenIdentifier,
      teachingScope: {
        kind: 'folderless_first_lesson',
        folderlessVoidId: created.voidId,
        expectedVoidRevision: 1,
      },
      acceptedSnapshotPins: [],
      idempotencyKey: 'query-delivery-iso-1',
      deliverHelp: true,
      folderlessDelivery: {
        stage: 'lesson',
        candidates: [
          {
            canonicalUrl: bareUrl, publicLocator: bareUrl,
            title: 'Bare View', attribution: 'Publisher', license: 'CC0-1.0',
            rightsStatus: 'permitted', rightsProvenance: 'html_license',
            rightsRevision: 0, grants: storedBare.grants,
            verifiedContentHash: hBare1, verifiedContentType: 'text/html',
            verifiedExcerpt: 'Bare view original excerpt.',
          },
          {
            canonicalUrl: url1, publicLocator: bareUrl,
            title: 'Article 1', attribution: 'Publisher', license: 'CC0-1.0',
            rightsStatus: 'permitted', rightsProvenance: 'html_license',
            rightsRevision: 0, grants: stored1.grants,
            verifiedContentHash: h1, verifiedContentType: 'text/html',
            verifiedExcerpt: 'Article 1 original excerpt.',
          },
          {
            canonicalUrl: url2, publicLocator: bareUrl,
            title: 'Article 2', attribution: 'Publisher', license: 'CC0-1.0',
            rightsStatus: 'permitted', rightsProvenance: 'html_license',
            rightsRevision: 0, grants: stored2.grants,
            verifiedContentHash: h2, verifiedContentType: 'text/html',
            verifiedExcerpt: 'Article 2 original excerpt.',
          },
        ],
      },
      nowMs: now + 5,
    })
    expect(delivery.admitted).toBe(true)
    if (!delivery.admitted) throw new Error('Expected admitted delivery')
    expect(delivery.suppressedCanonicalUrls?.sort()).toEqual([bareUrl, url1].sort())
    expect(delivery.persistedFolderlessSources?.map(row => row.canonicalUrl)).toEqual([url2])

    // Explicit path/robots denial on bare `/view` MUST suppress ALL THREE (/view, /view?article=1, /view?article=2)!
    await t.mutation(internal.learnPhaseGSearch.invalidateSharedPublicSourceRights, {
      urls: [bareUrl],
      reason: 'robots_denied',
      nowMs: now + 6,
    })
    const voidAfter = (await t.run(ctx => ctx.db.get(created.voidId)))!
    const afterRobots = await owner.mutation(internal.learnPhaseGSearch.commitDiscoveryDeliveryAuthority, {
      tokenIdentifier: OWNER.tokenIdentifier,
      teachingScope: {
        kind: 'folderless_first_lesson',
        folderlessVoidId: created.voidId,
        expectedVoidRevision: voidAfter.revision,
      },
      acceptedSnapshotPins: [],
      idempotencyKey: 'query-delivery-iso-robots',
      deliverHelp: true,
      folderlessDelivery: {
        stage: 'lesson',
        candidates: [
          {
            canonicalUrl: bareUrl, publicLocator: bareUrl,
            title: 'Bare View', attribution: 'Publisher', license: 'CC0-1.0',
            rightsStatus: 'permitted', rightsProvenance: 'html_license',
            rightsRevision: 1,
            verifiedContentHash: hBare2, verifiedContentType: 'text/html',
            verifiedExcerpt: 'Bare view updated excerpt.',
          },
          {
            canonicalUrl: url1, publicLocator: bareUrl,
            title: 'Article 1', attribution: 'Publisher', license: 'CC0-1.0',
            rightsStatus: 'permitted', rightsProvenance: 'html_license',
            rightsRevision: 1,
            verifiedContentHash: h1Updated, verifiedContentType: 'text/html',
            verifiedExcerpt: 'Article 1 updated excerpt.',
          },
          {
            canonicalUrl: url2, publicLocator: bareUrl,
            title: 'Article 2', attribution: 'Publisher', license: 'CC0-1.0',
            rightsStatus: 'permitted', rightsProvenance: 'html_license',
            rightsRevision: 0, grants: stored2.grants,
            verifiedContentHash: h2, verifiedContentType: 'text/html',
            verifiedExcerpt: 'Article 2 original excerpt.',
          },
        ],
      },
      nowMs: now + 7,
    })
    expect(afterRobots.admitted).toBe(true)
    if (!afterRobots.admitted) throw new Error('Expected admitted delivery after robots denial')
    expect(afterRobots.suppressedCanonicalUrls?.sort()).toEqual([bareUrl, url1, url2].sort())
    expect(afterRobots.persistedFolderlessSources).toBeUndefined()
  }
  finally {
    vi.useRealTimers()
  }
})

test('#848 Fix #8: raw representation query is excluded from folderless storage and T0 rediscovery while distinct query siblings deduplicate by opaque representation identity', async () => {
  vi.useFakeTimers()
  try {
    const t = convexTest(schema, modules)
    const now = Date.UTC(2026, 11, 10, 14, 0, 0)
    await seedApprovedActionProfiles(t, now)
    await t.run(ctx => ctx.db.insert('users', {
      tokenIdentifier: OWNER.tokenIdentifier,
      name: OWNER.name,
      learnV2Entitlement: { enabled: true, updatedAt: now },
    }))
    const owner = t.withIdentity(OWNER)
    const created = await owner.mutation(api.learnPhaseGEmptyKb.createOrResumeFolderlessVoid, {
      title: 'Symplectic Floer homology',
      familiarity: 'Heard the terms',
      focus: 'Lagrangian intersections',
    }) as { voidId: Id<'phaseGFolderlessVoids'>, revision: number }

    const queryUrl1 = 'https://query-safe.example.org/view?article=8675309'
    const queryUrl2 = 'https://query-safe.example.org/view?article=9999999'
    const hash1 = '1'.repeat(64)
    const hash2 = '2'.repeat(64)

    const safeFetchSpy = vi.spyOn(safeFetchModule, 'safeFetchSource')
    // 1. Discover /view?article=8675309 via the real registered `discoverSources` action.
    vi.stubGlobal('fetch', vi.fn(async (input: string) => new Response(JSON.stringify(
      String(input).includes('wikipedia.org')
        ? { pages: [{ id: 1, key: 'Symplectic_Floer_homology', title: 'Symplectic Floer homology' }] }
        : { message: { items: [] } },
    ))))
    safeFetchSpy.mockImplementation(async (requested, options) => {
      if (!requested.includes('wikipedia.org')) throw new SafeFetchError('network_failure')
      options?.onSourceUrl?.(requested)
      options?.onSourceUrl?.(queryUrl1)
      return {
        ...makeSafeFetchSuccess(
          queryUrl1,
          'permitted',
          'Symplectic Floer homology Lagrangian intersections verified excerpt 1.',
          { title: 'Symplectic Floer Homology Lagrangian Intersections', license: 'CC0-1.0' },
        ),
        finalUrl: queryUrl1,
        observedUrls: [requested, queryUrl1],
        publicLocator: 'https://query-safe.example.org/',
        contentHash: hash1,
      }
    })

    const firstClient = await owner.action(api.learnPhaseGDiscoveryAction.discoverSources, {
      teachingScope: {
        kind: 'folderless_first_lesson',
        folderlessVoidId: created.voidId,
        expectedVoidRevision: created.revision,
      },
      coverageThreshold: 1,
      idempotencyKey: 'fix8-discover-1',
    })
    expect(firstClient.ok).toBe(true)
    expect(firstClient.candidates).toHaveLength(1)
    expect(JSON.stringify(firstClient)).not.toContain('8675309')
    expect(firstClient.candidates[0]?.url).toBe('https://query-safe.example.org/')

    // Assert persisted folderless row and shared authority NEVER store raw query `8675309`
    // and DO store opaque `repr:sha256:...` representationKey!
    const storedAfterFirst = await t.run(async ctx => ({
      folderless: await ctx.db.query('phaseGFolderlessSources').collect(),
      shared: await ctx.db.query('phaseGSharedPublicSources').collect(),
    }))
    expect(storedAfterFirst.folderless).toHaveLength(1)
    expect(JSON.stringify(storedAfterFirst.folderless)).not.toContain('8675309')
    expect(JSON.stringify(storedAfterFirst.shared)).not.toContain('8675309')
    expect(storedAfterFirst.folderless[0]?.representationKey).toMatch(/^repr:sha256:[a-f0-9]{64}$/u)
    expect(storedAfterFirst.folderless[0]?.canonicalUrl).toBe('https://query-safe.example.org/view')
    expect(storedAfterFirst.folderless[0]?.publicLocator).toBe('https://query-safe.example.org/')

    // 2. Promote to T0 and rediscover via registered `discoverSources` -> raw query `8675309` MUST NOT appear!
    const source1 = storedAfterFirst.folderless[0]!
    const promoted = await owner.mutation(api.learnPhaseGEmptyKb.promoteDiscoveredSourceToT0, {
      folderlessVoidId: created.voidId,
      sourceId: source1._id,
      expectedSourceRevision: source1.revision,
    }) as { promoted: boolean, voidRevision: number }
    expect(promoted.promoted).toBe(true)

    const rediscoveryClient = await owner.action(api.learnPhaseGDiscoveryAction.discoverSources, {
      teachingScope: {
        kind: 'folderless_first_lesson',
        folderlessVoidId: created.voidId,
        expectedVoidRevision: promoted.voidRevision,
      },
      coverageThreshold: 1,
      idempotencyKey: 'fix8-rediscover-t0',
    })
    expect(rediscoveryClient.ok).toBe(true)
    expect(rediscoveryClient.candidates).toHaveLength(1)
    expect(JSON.stringify(rediscoveryClient)).not.toContain('8675309')
    expect(rediscoveryClient.candidates[0]?.url).toBe('https://query-safe.example.org/')

    // Also verify raw prepareDiscoveryContext never projects raw query `8675309`!
    const prepContext = await t.query(internal.learnPhaseGSearch.prepareDiscoveryContext, {
      tokenIdentifier: OWNER.tokenIdentifier,
      teachingScope: {
        kind: 'folderless_first_lesson',
        folderlessVoidId: created.voidId,
        expectedVoidRevision: promoted.voidRevision,
      },
    })
    expect(JSON.stringify(prepContext)).not.toContain('8675309')

    // 3. Discover distinct query sibling /view?article=9999999 alongside /view?article=8675309:
    //    both persist with distinct opaque representationKey values and deduplicate accurately!
    vi.stubGlobal('fetch', vi.fn(async (input: string) => new Response(JSON.stringify(
      String(input).includes('wikipedia.org')
        ? {
            pages: [
              { id: 1, key: 'Symplectic_Floer_homology', title: 'Symplectic Floer homology' },
              { id: 2, key: 'Lagrangian_Floer_homology', title: 'Lagrangian Floer homology' },
            ],
          }
        : { message: { items: [] } },
    ))))
    safeFetchSpy.mockImplementation(async (requested, options) => {
      if (!requested.includes('wikipedia.org')) throw new SafeFetchError('network_failure')
      const isSecond = requested.includes('Lagrangian_Floer_homology')
      const target = isSecond ? queryUrl2 : queryUrl1
      options?.onSourceUrl?.(requested)
      options?.onSourceUrl?.(target)
      return {
        ...makeSafeFetchSuccess(
          target,
          'permitted',
          isSecond
            ? 'Symplectic Floer homology Maslov index Lagrangian intersections excerpt 2.'
            : 'Symplectic Floer homology Lagrangian intersections verified excerpt 1.',
          {
            title: isSecond ? 'Symplectic Floer Homology Maslov Index' : 'Symplectic Floer Homology Lagrangian Intersections',
            license: 'CC0-1.0',
          },
        ),
        finalUrl: target,
        observedUrls: [requested, target],
        publicLocator: 'https://query-safe.example.org/',
        contentHash: isSecond ? hash2 : hash1,
      }
    })

    const voidAfterPromote = (await t.run(ctx => ctx.db.get(created.voidId)))!
    const siblingClient = await owner.action(api.learnPhaseGDiscoveryAction.discoverSources, {
      teachingScope: {
        kind: 'folderless_first_lesson',
        folderlessVoidId: created.voidId,
        expectedVoidRevision: voidAfterPromote.revision,
      },
      coverageThreshold: 2,
      idempotencyKey: 'fix8-discover-sibling',
    })
    expect(siblingClient.ok).toBe(true)
    expect(JSON.stringify(siblingClient)).not.toContain('8675309')
    expect(JSON.stringify(siblingClient)).not.toContain('9999999')
    const siblingRows = await t.run(ctx => ctx.db.query('phaseGFolderlessSources').collect())
    expect(siblingRows).toHaveLength(2)
    expect(JSON.stringify(siblingRows)).not.toContain('8675309')
    expect(JSON.stringify(siblingRows)).not.toContain('9999999')
    expect(new Set(siblingRows.map(r => r.representationKey)).size).toBe(2)
  }
  finally {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    vi.useRealTimers()
  }
})

test('#848 R2 A3: query-stripped URL never hides verified bare /view after promoting /view?article=8675309, and correcting one promoted query sibling preserves unaffected sibling in discoverSources', async () => {
  vi.useFakeTimers()
  try {
    const t = convexTest(schema, modules)
    const now = Date.UTC(2026, 11, 10, 15, 0, 0)
    await seedApprovedActionProfiles(t, now)
    await t.run(ctx => ctx.db.insert('users', {
      tokenIdentifier: OWNER.tokenIdentifier,
      name: OWNER.name,
      learnV2Entitlement: { enabled: true, updatedAt: now },
    }))
    const owner = t.withIdentity(OWNER)
    const created = await owner.mutation(api.learnPhaseGEmptyKb.createOrResumeFolderlessVoid, {
      title: 'Homological mirror symmetry',
      familiarity: 'Heard the terms',
      focus: 'Fukaya categories',
    }) as { voidId: Id<'phaseGFolderlessVoids'>, revision: number }

    const bareUrl = 'https://repr-iso.example.org/view'
    const queryUrl1 = `${bareUrl}?article=8675309`
    const queryUrl2 = `${bareUrl}?article=2`
    const hash1 = '1'.repeat(64)
    const hash1Updated = '9'.repeat(64)
    const hash2 = '2'.repeat(64)
    const hashBare = '3'.repeat(64)

    const safeFetchSpy = vi.spyOn(safeFetchModule, 'safeFetchSource')

    // Part 1: Discover and promote /view?article=8675309 to T0, then discover verified bare /view with different content -> BOTH retained!
    vi.stubGlobal('fetch', vi.fn(async (input: string) => new Response(JSON.stringify(
      String(input).includes('wikipedia.org')
        ? { pages: [{ id: 1, key: 'Fukaya_category_1', title: 'Homological mirror symmetry Fukaya categories' }] }
        : { message: { items: [] } },
    ))))
    safeFetchSpy.mockImplementation(async (requested, options) => {
      if (!requested.includes('wikipedia.org')) throw new SafeFetchError('network_failure')
      options?.onSourceUrl?.(requested)
      options?.onSourceUrl?.(queryUrl1)
      return {
        ...makeSafeFetchSuccess(
          queryUrl1,
          'permitted',
          'Homological mirror symmetry Fukaya categories first verified excerpt.',
          { title: 'Homological Mirror Symmetry Article One', license: 'CC0-1.0' },
        ),
        finalUrl: queryUrl1,
        observedUrls: [requested, queryUrl1],
        publicLocator: 'https://repr-iso.example.org/',
        contentHash: hash1,
      }
    })

    const first = await owner.action(api.learnPhaseGDiscoveryAction.discoverSources, {
      teachingScope: {
        kind: 'folderless_first_lesson',
        folderlessVoidId: created.voidId,
        expectedVoidRevision: created.revision,
      },
      coverageThreshold: 1,
      idempotencyKey: 'a3-discover-query1',
    })
    expect(first.ok).toBe(true)
    expect(first.candidates).toHaveLength(1)
    expect(JSON.stringify(first)).not.toContain('8675309')

    const rowsAfterFirst = await t.run(ctx => ctx.db.query('phaseGFolderlessSources').collect())
    expect(rowsAfterFirst).toHaveLength(1)
    const promoted1 = await owner.mutation(api.learnPhaseGEmptyKb.promoteDiscoveredSourceToT0, {
      folderlessVoidId: created.voidId,
      sourceId: rowsAfterFirst[0]!._id,
      expectedSourceRevision: rowsAfterFirst[0]!.revision,
    }) as { promoted: boolean, voidRevision: number }
    expect(promoted1.promoted).toBe(true)

    // Now rediscover where verified bare `/view` is returned with DIFFERENT content hash -> MUST retain BOTH!
    vi.stubGlobal('fetch', vi.fn(async (input: string) => new Response(JSON.stringify(
      String(input).includes('wikipedia.org')
        ? { pages: [{ id: 2, key: 'Fukaya_category_bare', title: 'Homological mirror symmetry Fukaya overview' }] }
        : { message: { items: [] } },
    ))))
    safeFetchSpy.mockImplementation(async (requested, options) => {
      if (!requested.includes('wikipedia.org')) throw new SafeFetchError('network_failure')
      options?.onSourceUrl?.(requested)
      options?.onSourceUrl?.(bareUrl)
      return {
        ...makeSafeFetchSuccess(
          bareUrl,
          'permitted',
          'Homological mirror symmetry Fukaya categories bare overview excerpt.',
          { title: 'Homological Mirror Symmetry Bare Overview', license: 'CC0-1.0' },
        ),
        finalUrl: bareUrl,
        observedUrls: [requested, bareUrl],
        publicLocator: 'https://repr-iso.example.org/',
        contentHash: hashBare,
      }
    })

    const second = await owner.action(api.learnPhaseGDiscoveryAction.discoverSources, {
      teachingScope: {
        kind: 'folderless_first_lesson',
        folderlessVoidId: created.voidId,
        expectedVoidRevision: promoted1.voidRevision,
      },
      coverageThreshold: 2,
      idempotencyKey: 'a3-discover-bare-alongside-query1',
    })
    expect(second.ok).toBe(true)
    expect(second.candidates).toHaveLength(2)
    expect(new Set(second.candidates.map(c => c.id)).size).toBe(2)
    expect(second.candidates.map(c => c.title).sort()).toEqual([
      'Homological Mirror Symmetry Article One',
      'Homological Mirror Symmetry Bare Overview',
    ])
    expect(JSON.stringify(second)).not.toContain('8675309')

    const rowsAfterBare = await t.run(ctx => ctx.db.query('phaseGFolderlessSources').collect())
    expect(rowsAfterBare).toHaveLength(2)
    expect(new Set(rowsAfterBare.map(r => r.representationKey)).size).toBe(2)

    // Part 2: Promote two distinct query siblings (/view?article=1 and /view?article=2) on a fresh Void,
    //         correct ONLY the first at delivery time -> unaffected second sibling MUST still be returned!
    const created2 = await owner.mutation(api.learnPhaseGEmptyKb.createOrResumeFolderlessVoid, {
      title: 'Derived algebraic geometry',
      familiarity: 'Heard the terms',
      focus: 'Cotangent complexes',
    }) as { voidId: Id<'phaseGFolderlessVoids'>, revision: number }

    vi.stubGlobal('fetch', vi.fn(async (input: string) => new Response(JSON.stringify(
      String(input).includes('wikipedia.org')
        ? {
            pages: [
              { id: 11, key: 'Derived_geo_1', title: 'Derived algebraic geometry cotangent 1' },
              { id: 12, key: 'Derived_geo_2', title: 'Derived algebraic geometry cotangent 2' },
            ],
          }
        : { message: { items: [] } },
    ))))
    safeFetchSpy.mockImplementation(async (requested, options) => {
      if (!requested.includes('wikipedia.org')) throw new SafeFetchError('network_failure')
      const isSecond = requested.includes('Derived_geo_2')
      const target = isSecond ? queryUrl2 : queryUrl1
      options?.onSourceUrl?.(requested)
      options?.onSourceUrl?.(target)
      return {
        ...makeSafeFetchSuccess(
          target,
          'permitted',
          isSecond
            ? 'Derived algebraic geometry cotangent complexes sibling two excerpt.'
            : 'Derived algebraic geometry cotangent complexes sibling one excerpt.',
          {
            title: isSecond ? 'Derived Geometry Sibling Two' : 'Derived Geometry Sibling One',
            license: 'CC0-1.0',
          },
        ),
        finalUrl: target,
        observedUrls: [requested, target],
        publicLocator: 'https://repr-iso.example.org/',
        contentHash: isSecond ? hash2 : hash1,
      }
    })

    const seededSiblings = await owner.action(api.learnPhaseGDiscoveryAction.discoverSources, {
      teachingScope: {
        kind: 'folderless_first_lesson',
        folderlessVoidId: created2.voidId,
        expectedVoidRevision: created2.revision,
      },
      coverageThreshold: 2,
      idempotencyKey: 'a3-seed-two-siblings',
    })
    expect(seededSiblings.ok).toBe(true)
    expect(seededSiblings.candidates).toHaveLength(2)

    const void2Sources = await t.run(ctx => ctx.db
      .query('phaseGFolderlessSources')
      .withIndex('by_userId_and_folderlessVoidId', q => q
        .eq('userId', OWNER.tokenIdentifier).eq('folderlessVoidId', created2.voidId))
      .collect())
    expect(void2Sources).toHaveLength(2)
    let latestVoid2Rev = (await t.run(ctx => ctx.db.get(created2.voidId)))!.revision
    for (const row of void2Sources) {
      const p = await owner.mutation(api.learnPhaseGEmptyKb.promoteDiscoveredSourceToT0, {
        folderlessVoidId: created2.voidId,
        sourceId: row._id,
        expectedSourceRevision: row.revision,
      }) as { promoted: boolean, voidRevision: number }
      expect(p.promoted).toBe(true)
      latestVoid2Rev = p.voidRevision
    }

    // Now rediscover with coverageThreshold: 3 (both T0 siblings load in `existing_accepted`, then the 3rd stage
    // triggers a publisher fetch during which ONLY sibling 1 `/view?article=8675309` is corrected!).
    // Wait: during the 3rd fetch we correct sibling 1 in canonical authority (WITHOUT bumping void2.revision via
    // a cross-owner content update — wait: storeVerifiedSharedPublicSource WILL sweep sibling 1 and bump void2.revision
    // unless we pass a non-folderless update or test delivery-time suppression directly!).
    // Let's verify BOTH:
    // (a) Direct delivery-time correction via `commitDiscoveryDeliveryAuthority` with BOTH promoted siblings ->
    //     only sibling 1 is suppressed, sibling 2 survives (`admitted: true`, `suppressedFolderlessSourceIds: [id1]`)!
    // (b) End-to-end `discoverSources` where sibling 1 is corrected mid-run before delivery ->
    //     `discoverSources` returns ONLY unaffected sibling 2!
    const promotedRows = await t.run(ctx => ctx.db
      .query('phaseGFolderlessSources')
      .withIndex('by_userId_and_folderlessVoidId', q => q
        .eq('userId', OWNER.tokenIdentifier).eq('folderlessVoidId', created2.voidId))
      .collect())
    const sibling1Row = promotedRows.find(r => r.title === 'Derived Geometry Sibling One')!
    const sibling2Row = promotedRows.find(r => r.title === 'Derived Geometry Sibling Two')!
    expect(sibling1Row.representationKey).toBeDefined()
    expect(sibling2Row.representationKey).toBeDefined()
    expect(sibling1Row.representationKey).not.toBe(sibling2Row.representationKey)

    // Interleave sibling 1's canonical correction via the real registered `storeVerifiedSharedPublicSource`
    // during the 3rd stage's safeFetch so prepareDiscoveryContext saw BOTH promoted T0 siblings,
    // then before delivery ONLY sibling 1 (`/view?article=8675309`) advances to hash1Updated!
    vi.stubGlobal('fetch', vi.fn(async (input: string) => new Response(JSON.stringify(
      String(input).includes('wikipedia.org')
        ? { pages: [{ id: 13, key: 'Derived_geo_3', title: 'Derived algebraic geometry cotangent 3' }] }
        : { message: { items: [] } },
    ))))
    let correctedMidRun = false
    safeFetchSpy.mockImplementation(async () => {
      if (!correctedMidRun) {
        correctedMidRun = true
        const latestObs = await t.run(async (ctx) => {
          const { latestObservation } = await import('./lib/learnPhaseGSourceAuthority')
          return await latestObservation(ctx)
        })
        await t.mutation(internal.learnPhaseGSearch.storeVerifiedSharedPublicSource, {
          canonicalUrl: queryUrl1,
          publicLocator: bareUrl,
          title: 'Derived Geometry Sibling One Updated',
          attribution: 'Publisher',
          license: 'CC0-1.0',
          rightsProvenance: 'html_license',
          contentHash: hash1Updated,
          contentType: 'text/html',
          verifiedExcerpt: 'Updated sibling one excerpt.',
          fetch: { observationVersion: latestObs, urls: [queryUrl1] },
          nowMs: now + 50,
        })
      }
      throw new SafeFetchError('network_failure')
    })

    const filteredDelivery = await owner.action(api.learnPhaseGDiscoveryAction.discoverSources, {
      teachingScope: {
        kind: 'folderless_first_lesson',
        folderlessVoidId: created2.voidId,
        expectedVoidRevision: latestVoid2Rev,
      },
      coverageThreshold: 3,
      idempotencyKey: 'a3-correct-sibling1-keep-sibling2',
    })
    expect(filteredDelivery.ok).toBe(true)
    expect(filteredDelivery.candidates).toHaveLength(1)
    expect(filteredDelivery.candidates[0]?.title).toBe('Derived Geometry Sibling Two')
    expect(filteredDelivery.candidates[0]?.id).toBe(sibling2Row.publicSourceId)
    expect(JSON.stringify(filteredDelivery)).not.toContain('Derived Geometry Sibling One')
  }
  finally {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    vi.useRealTimers()
  }
})

test('#848 R3 A3: legacy base-format promoted T0 /view?article=8675309 without representationKey retains both legacy T0 and verified bare /view with zero raw query leak', async () => {
  vi.useFakeTimers()
  try {
    const t = convexTest(schema, modules)
    const now = Date.UTC(2026, 11, 10, 16, 0, 0)
    await seedApprovedActionProfiles(t, now)
    await t.run(ctx => ctx.db.insert('users', {
      tokenIdentifier: OWNER.tokenIdentifier,
      name: OWNER.name,
      learnV2Entitlement: { enabled: true, updatedAt: now },
    }))
    const owner = t.withIdentity(OWNER)
    const created = await owner.mutation(api.learnPhaseGEmptyKb.createOrResumeFolderlessVoid, {
      title: 'Homological mirror symmetry',
      familiarity: 'Heard the terms',
      focus: 'Fukaya categories',
    }) as { voidId: Id<'phaseGFolderlessVoids'>, revision: number }

    const bareUrl = 'https://example.org/view'
    const legacyQueryUrl = `${bareUrl}?article=8675309`
    const legacyHash = '4'.repeat(64)
    const bareHash = '5'.repeat(64)

    // Seed a base-format promoted T0 row with query-bearing canonicalUrl and NO representationKey/rightsGrants.
    await t.run(ctx => ctx.db.insert('phaseGFolderlessSources', {
      storageVersion: 'learn-v2.phase-g-storage.v1',
      userId: OWNER.tokenIdentifier,
      folderlessVoidId: created.voidId,
      sourceKey: 'cand:legacyt0opaque0001',
      publicSourceId: 'cand:legacyt0opaque0001',
      canonicalUrl: legacyQueryUrl,
      intentRevision: 1,
      tier: 'T0',
      originalTier: 'T1',
      title: 'Legacy Homological Mirror Symmetry Article',
      displayHost: 'example.org',
      publicLocator: legacyQueryUrl,
      attribution: 'Example Publisher (CC0-1.0)',
      license: 'CC0-1.0',
      rightsStatus: 'permitted',
      rightsProvenance: 'html_license',
      verifiedContentHash: legacyHash,
      verifiedContentType: 'text/html',
      verifiedExcerpt: 'Homological mirror symmetry Fukaya categories legacy promoted T0 excerpt.',
      hasEntailmentVerifiedT0Block: true,
      verifiedTeachingBlockId: 'blk-legacy-t0',
      verifiedBlockAt: now - 5_000,
      promotedAt: now - 5_000,
      revision: 2,
      createdAt: now - 10_000,
      updatedAt: now - 5_000,
    }))

    const safeFetchSpy = vi.spyOn(safeFetchModule, 'safeFetchSource')
    vi.stubGlobal('fetch', vi.fn(async (input: string) => new Response(JSON.stringify(
      String(input).includes('wikipedia.org')
        ? { pages: [{ id: 21, key: 'Fukaya_category_bare_r3', title: 'Homological mirror symmetry Fukaya overview' }] }
        : { message: { items: [] } },
    ))))
    safeFetchSpy.mockImplementation(async (requested, options) => {
      if (!requested.includes('wikipedia.org')) throw new SafeFetchError('network_failure')
      options?.onSourceUrl?.(requested)
      options?.onSourceUrl?.(bareUrl)
      return {
        ...makeSafeFetchSuccess(
          bareUrl,
          'permitted',
          'Homological mirror symmetry Fukaya categories verified bare view excerpt.',
          { title: 'Verified Bare View Overview', license: 'CC0-1.0' },
        ),
        finalUrl: bareUrl,
        observedUrls: [requested, bareUrl],
        publicLocator: bareUrl,
        contentHash: bareHash,
      }
    })

    const rediscovered = await owner.action(api.learnPhaseGDiscoveryAction.discoverSources, {
      teachingScope: {
        kind: 'folderless_first_lesson',
        folderlessVoidId: created.voidId,
        expectedVoidRevision: created.revision,
      },
      coverageThreshold: 2,
      idempotencyKey: 'r3-a3-legacy-t0-plus-bare-view',
    })
    expect(rediscovered.ok).toBe(true)
    expect(rediscovered.candidates).toHaveLength(2)
    expect(rediscovered.candidates.map(c => c.title).sort()).toEqual([
      'Legacy Homological Mirror Symmetry Article',
      'Verified Bare View Overview',
    ])
    // Projected candidates and locators must NEVER leak the raw query string!
    expect(JSON.stringify(rediscovered)).not.toContain('8675309')
    expect(JSON.stringify(rediscovered)).not.toContain('article=')

    const persistedRows = await t.run(ctx => ctx.db
      .query('phaseGFolderlessSources')
      .withIndex('by_userId_and_folderlessVoidId', q => q
        .eq('userId', OWNER.tokenIdentifier)
        .eq('folderlessVoidId', created.voidId))
      .collect())
    expect(persistedRows).toHaveLength(2)
    const bareRow = persistedRows.find(r => r.title === 'Verified Bare View Overview')
    expect(bareRow).toMatchObject({
      canonicalUrl: bareUrl,
      publicLocator: bareUrl,
      verifiedContentHash: bareHash,
      rightsStatus: 'permitted',
    })
    expect(bareRow?.representationKey).toBeDefined()
  }
  finally {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    vi.useRealTimers()
  }
})

function makeHttpStream(statusCode: number, headers: Record<string, string> = {}, body = Buffer.alloc(0)) {
  const stream = Readable.from([body]) as Readable & {
    statusCode: number
    headers: Record<string, string>
    complete: boolean
  }
  stream.statusCode = statusCode
  stream.headers = headers
  stream.complete = true
  return stream
}

test.each([
  ['json_noarchive', 200, { 'content-type': 'application/json', 'x-robots-tag': 'noarchive' }, true],
  ['oversized_text_noarchive', 200, { 'content-type': 'text/plain', 'content-length': '99999999', 'x-robots-tag': 'noarchive' }, true],
  ['401_content_range', 401, { 'content-type': 'text/html', 'content-range': 'bytes 0-10/100' }, true],
  ['403_content_range', 403, { 'content-type': 'text/html', 'content-range': 'bytes 0-10/100' }, true],
  ['410_gone', 410, { 'content-type': 'text/html' }, true],
  ['503_transient', 503, { 'content-type': 'text/plain' }, false],
] as const)(
  '#863 Item 1: real safeFetchSource via discoverSources handles %s (HTTP %i) across workspace, T0 promotion, and rollback export',
  async (scenario, statusCode, responseHeaders, shouldWithdraw) => {
    vi.useFakeTimers()
    vi.stubEnv('NUXT_BETTER_AUTH_SECRET', 'synthetic-phase-g-export-secret')
    try {
      const actualSafeFetch = (await vi.importActual<typeof import('../server/utils/learn-v2-safe-fetch')>('../server/utils/learn-v2-safe-fetch')).safeFetchSource
      const t = convexTest(schema, modules)
      const { run, reload, owner, folderlessVoidId, record } = await folderlessActionFixture(t)
      const url = 'https://en.wikipedia.org/wiki/Quantum_harmonic_oscillator'
      const redirected = `https://publisher.example.org/item1-${scenario}`
      await record([url, redirected])

      vi.stubGlobal('fetch', vi.fn(async (input: string) => new Response(JSON.stringify(
        String(input).includes('wikipedia.org')
          ? { pages: [{ id: 1, key: 'Quantum_harmonic_oscillator', title: 'Quantum harmonic oscillator' }] }
          : { message: { items: [] } },
      ))))
      vi.mocked(safeFetchModule.safeFetchSource).mockImplementation(async (requested, options) => {
        const responses = [
          makeHttpStream(404),
          makeHttpStream(302, { location: redirected }),
          makeHttpStream(404),
          makeHttpStream(statusCode, responseHeaders),
        ]
        return await actualSafeFetch(requested, {
          ...options,
          transport: async () => {
            const next = responses.shift()
            if (!next) throw new Error('Unexpected transport call')
            return next as never
          },
        })
      })

      const result = await run(2)
      expect(result).toMatchObject({ candidates: [], verifiedCoverageCount: 0, coverageMet: false })
      await t.finishAllScheduledFunctions(vi.runAllTimers)

      const workspace = (await reload()).workspace!
      expect(workspace.sources).toHaveLength(2)
      if (shouldWithdraw) {
        expect(workspace.sources.every(row => row.rightsWithdrawn && !row.verifiedExcerpt)).toBe(true)
        const row = workspace.sources[0]!
        await expect(owner.mutation(api.learnPhaseGEmptyKb.promoteDiscoveredSourceToT0, {
          folderlessVoidId, publicSourceId: row.publicSourceId, expectedSourceRevision: row.revision,
        })).rejects.toThrow(/prohibited/u)

        phaseGFlags.enabled = false
        let auth = await owner.mutation(api.dataExport.authorizePersonalExport, {})
        while (!auth.done) {
          auth = await owner.mutation(api.dataExport.authorizePersonalExport, {
            authorizationId: auth.authorizationId, cursor: auth.cursor ?? undefined,
          })
        }
        const exported = await owner.query(api.dataExport.getUserDataPage, {
          collection: 'phaseGFolderlessSources',
          paginationOpts: { numItems: 8, cursor: null },
          authorizationId: auth.authorizationId,
        })
        expect(exported.page.every(item => 'rightsStatus' in item && item.rightsStatus === 'prohibited' && !('verifiedExcerpt' in item))).toBe(true)
      }
      else {
        expect(workspace.sources.every(row => !row.rightsWithdrawn && Boolean(row.verifiedExcerpt))).toBe(true)
        const row = workspace.sources[0]!
        const promoted = await owner.mutation(api.learnPhaseGEmptyKb.promoteDiscoveredSourceToT0, {
          folderlessVoidId, publicSourceId: row.publicSourceId, expectedSourceRevision: row.revision,
        })
        expect(promoted).toMatchObject({ promoted: true })
      }
    }
    finally {
      vi.restoreAllMocks()
      vi.unstubAllGlobals()
      vi.useRealTimers()
    }
  },
)

test.each(['changed_bytes', 'same_bytes_cc0_to_pdm', 'unchanged_cc0_control'] as const)(
  '#862: corrections_only rollback persists absent canonical authority for legacy CC0 T1 source (%s) across export, workspace, and T0 promotion',
  async (variant) => {
    vi.useFakeTimers()
    vi.stubEnv('NUXT_BETTER_AUTH_SECRET', 'synthetic-phase-g-export-secret')
    try {
      const t = convexTest(schema, modules)
      const now = Date.UTC(2026, 11, 13, 2, 30, 0)
      const ownerA = await folderlessActionFixture(t)
      const ownerBIdentity = { tokenIdentifier: `https://auth.example.com|legacy-862-${variant}`, name: 'Legacy Owner B' }
      const ownerB = t.withIdentity(ownerBIdentity)
      await ownerB.mutation(api.users.upsertUser, {})
      await t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: ownerBIdentity.tokenIdentifier, enabled: true })
      const voidB = await ownerB.mutation(api.learnPhaseGEmptyKb.createOrResumeFolderlessVoid, {
        title: 'Quantum harmonic oscillator', focus: 'Ladder operators', familiarity: 'Heard the terms',
      })
      if (!voidB.enabled) throw new Error('Expected enabled folderless workspace for Owner B')

      const targetUrl = 'https://en.wikipedia.org/wiki/Quantum_harmonic_oscillator'
      const h1 = '1'.repeat(64)
      const h2 = '2'.repeat(64)
      const legacyExcerpt = 'Owner B pre-PR legacy CC0 quantum harmonic oscillator excerpt.'

      // 1. Seed Owner B's pre-PR legacy permitted CC0 T1 record with ZERO canonical authority rows in phaseGSharedPublicSources.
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
          sourceKey: `cand:legacy862-${variant}`,
          publicSourceId: `cand:legacy862-${variant}`,
          canonicalUrl: targetUrl,
          intentRevision: 1,
          tier: 'T1',
          originalTier: 'T1',
          title: 'Legacy Quantum Harmonic Oscillator',
          displayHost: 'en.wikipedia.org',
          publicLocator: targetUrl,
          attribution: 'en.wikipedia.org (CC0-1.0)',
          license: 'CC0-1.0',
          licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
          rightsStatus: 'permitted',
          rightsProvenance: 'html_license',
          verifiedContentHash: h1,
          verifiedContentType: 'text/html',
          verifiedExcerpt: legacyExcerpt,
          hasEntailmentVerifiedT0Block: false,
          revision: 1,
          createdAt: now - 10_000,
          updatedAt: now - 10_000,
        })
      })
      expect(await t.run(ctx => ctx.db.query('phaseGSharedPublicSources').collect())).toHaveLength(0)

      // 2. Owner A dispatches discovery; Phase G rolls back mid-fetch (entering corrections_only!).
      vi.stubGlobal('fetch', vi.fn(async (input: string) => new Response(JSON.stringify(
        String(input).includes('wikipedia.org')
          ? { pages: [{ id: 1, key: 'Quantum_harmonic_oscillator', title: 'Quantum harmonic oscillator' }] }
          : { message: { items: [] } },
      ))))
      vi.mocked(safeFetchModule.safeFetchSource).mockImplementationOnce(async () => {
        phaseGFlags.enabled = false
        phaseGFlags.sharedPublicSourceCache = false
        if (variant === 'changed_bytes') {
          return {
            ...makeSafeFetchSuccess(targetUrl, 'permitted', 'Updated quantum harmonic oscillator text.'),
            license: 'CC0-1.0',
            licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
            contentHash: h2,
          }
        }
        if (variant === 'same_bytes_cc0_to_pdm') {
          return {
            ...makeSafeFetchSuccess(targetUrl, 'permitted', legacyExcerpt),
            license: 'PDM-1.0',
            licenseUrl: 'https://creativecommons.org/publicdomain/mark/1.0/',
            contentHash: h1,
          }
        }
        return {
          ...makeSafeFetchSuccess(targetUrl, 'permitted', legacyExcerpt),
          license: 'CC0-1.0',
          licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
          contentHash: h1,
        }
      })

      const resA = await ownerA.run(1)
      expect(resA.candidates).toEqual([])
      await t.finishAllScheduledFunctions(vi.runAllTimers)

      // Shared table must contain ONLY an opaque `repr:` authority row (no HTTPS cache row, no raw URL/excerpt).
      const sharedRows = await t.run(ctx => ctx.db.query('phaseGSharedPublicSources').collect())
      expect(sharedRows.length).toBeGreaterThanOrEqual(1)
      expect(sharedRows.every(row => row.canonicalUrl.startsWith('repr:') && row.verifiedExcerpt === '')).toBe(true)

      // 3. Rollback personal export for Owner B (Phase G still OFF).
      let auth = await ownerB.mutation(api.dataExport.authorizePersonalExport, {})
      while (!auth.done) {
        auth = await ownerB.mutation(api.dataExport.authorizePersonalExport, {
          authorizationId: auth.authorizationId, cursor: auth.cursor ?? undefined,
        })
      }
      const exported = await ownerB.query(api.dataExport.getUserDataPage, {
        collection: 'phaseGFolderlessSources',
        paginationOpts: { numItems: 8, cursor: null },
        authorizationId: auth.authorizationId,
      })
      const exportedRow = exported.page.find(r => '_id' in r && r._id === legacySourceId) as Record<string, unknown> | undefined
      expect(exportedRow).toBeDefined()

      // 4. Re-enable Phase G and verify workspace & T0 promotion.
      phaseGFlags.enabled = true
      const workspace = await ownerB.query(api.learnPhaseGEmptyKb.getFolderlessVoidWorkspace, {
        folderlessVoidId: voidB.voidId,
      })
      if (!workspace.enabled || !workspace.workspace) throw new Error('Expected re-enabled workspace')
      const wsRow = workspace.workspace.sources.find(s => s.id === legacySourceId)!

      if (variant === 'unchanged_cc0_control') {
        expect(exportedRow).toMatchObject({ rightsStatus: 'permitted', verifiedExcerpt: legacyExcerpt })
        expect(wsRow.rightsWithdrawn).toBeUndefined()
        expect(wsRow.verifiedExcerpt).toBe(legacyExcerpt)
        const promoted = await ownerB.mutation(api.learnPhaseGEmptyKb.promoteDiscoveredSourceToT0, {
          folderlessVoidId: voidB.voidId,
          publicSourceId: wsRow.publicSourceId,
          expectedSourceRevision: wsRow.revision,
        })
        expect(promoted).toMatchObject({ promoted: true })
      }
      else {
        expect(exportedRow).toMatchObject({ rightsStatus: 'prohibited' })
        expect('verifiedExcerpt' in exportedRow!).toBe(false)
        expect(wsRow.rightsWithdrawn).toBe(true)
        expect(wsRow.verifiedExcerpt).toBe('')
        await expect(ownerB.mutation(api.learnPhaseGEmptyKb.promoteDiscoveredSourceToT0, {
          folderlessVoidId: voidB.voidId,
          publicSourceId: wsRow.publicSourceId,
          expectedSourceRevision: wsRow.revision,
        })).rejects.toThrow(/prohibited/u)

        // Observation ordering: a stale rollback observation (observationVersion: 0) MUST NOT overwrite
        // the persisted repr authority row written at observationVersion >= 1!
        const reprBeforeStale = sharedRows.find(r => r.canonicalUrl.startsWith('repr:'))!
        phaseGFlags.enabled = false
        const staleReservationId = await t.run(async (ctx) => {
          const existingRes = (await ctx.db.query('phaseGSearchReservations').collect()).find(r => r.provider === 'publisher_safe_fetch')!
          const { _id: _omitId, _creationTime: _omitTime, ...rest } = existingRes
          return await ctx.db.insert('phaseGSearchReservations', {
            ...rest,
            idempotencyKeyHash: `stale-862-${variant}`,
            requestFingerprint: `stale-fp-${variant}`,
            queryFingerprint: `stale-qf-${variant}`,
            dispatchState: 'dispatched',
            status: 'reserved',
          })
        })
        await t.mutation(internal.learnPhaseGSearch.storeVerifiedSharedPublicSource, {
          canonicalUrl: targetUrl,
          publicLocator: targetUrl,
          title: 'Stale Observation',
          attribution: 'Publisher (CC0-1.0)',
          license: 'CC0-1.0',
          licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
          rightsProvenance: 'html_license',
          contentHash: h1,
          contentType: 'text/html',
          verifiedExcerpt: legacyExcerpt,
          publisherReservationId: staleReservationId,
          tokenIdentifier: OWNER.tokenIdentifier,
          fetch: { observationVersion: 0, urls: [targetUrl] },
          nowMs: now + 500,
        })
        const reprAfterStale = await t.run(ctx => ctx.db.get(reprBeforeStale._id))
        expect(reprAfterStale?.contentHash).toBe(reprBeforeStale.contentHash)
        expect(reprAfterStale?.rightsMetadataHash).toBe(reprBeforeStale.rightsMetadataHash)
        expect(reprAfterStale?.observationVersion).toBe(reprBeforeStale.observationVersion)
      }
    }
    finally {
      vi.restoreAllMocks()
      vi.unstubAllGlobals()
      vi.useRealTimers()
    }
  },
)

describe('#845 Items #6 and #7: committed-only discovery handles, distinct learner-safe reasons, executedLanes, and ADR-0009 T2 orientation', () => {
  beforeEach(() => {
    phaseGFlags.enabled = true
    phaseGFlags.sharedPublicSourceCache = true
    phaseGFlags.nominatedUrlDiscovery = false
    phaseGFlags.citationHopDiscovery = false
    phaseGFlags.freeWebSearch = false
    phaseGFlags.measurementResponses = false
    phaseGFlags.paid = true
    vi.stubEnv('LEARN_V2_ENABLED', 'true')
    vi.stubEnv('BETTER_AUTH_SECRET', 'phase-g-845-test-secret')
  })

  afterEach(() => {
    phaseGFlags.enabled = true
    phaseGFlags.paid = true
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    vi.useRealTimers()
    vi.unstubAllEnvs()
  })

  async function setupFolderlessLearner(t: ReturnType<typeof convexTest>, opts: { title: string, focus: string, familiarity?: 'First time seeing this' | 'Heard the terms' | 'Applying in class' }) {
    const now = Date.UTC(2026, 11, 13, 18, 0, 0)
    await t.run(async (ctx) => {
      await ctx.db.insert('users', {
        tokenIdentifier: OWNER.tokenIdentifier,
        name: OWNER.name,
        learnV2Entitlement: { enabled: true, updatedAt: now },
      })
    })
    await seedApprovedActionProfiles(t, now)
    const owner = t.withIdentity(OWNER)
    const created = await owner.mutation(api.learnPhaseGEmptyKb.createOrResumeFolderlessVoid, {
      clientDraftKey: `845-void-${Math.random().toString(36).slice(2)}`,
      title: opts.title,
      familiarity: opts.familiarity ?? 'First time seeing this',
      focus: opts.focus,
    }) as { voidId: Id<'phaseGFolderlessVoids'>, revision: number }
    return { now, owner, voidId: created.voidId, revision: created.revision }
  }

  test('#845 Item #6: 12-source cap, duplicate hash, and rights suppression filter discoverSources strictly to committed handles and recompute coverage', async () => {
    vi.useFakeTimers()
    const t = convexTest(schema, modules)
    const { now, owner, voidId, revision } = await setupFolderlessLearner(t, {
      title: 'Photonic quasicrystals diffraction patterns',
      focus: 'Bragg peaks and aperiodic crystal symmetry',
    })

    // Seed 11 existing active sources (leaving room for ONLY 1 more under the 12-source cap)
    // where source #0 already owns `dupHash` so any duplicate-hash candidate is also dropped!
    const dupHash = 'sha256:dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd'
    await t.run(async (ctx) => {
      for (let i = 0; i < 11; i++) {
        const url = `https://existing.example.org/quasicrystal-note-${i}`
        await ctx.db.insert('phaseGFolderlessSources', {
          storageVersion: LEARN_PHASE_G_STORAGE_VERSION,
          userId: OWNER.tokenIdentifier,
          folderlessVoidId: voidId,
          sourceKey: `cand:${String(i).padStart(16, 'a')}`,
          publicSourceId: `cand:${String(i).padStart(16, 'a')}`,
          canonicalUrl: url,
          intentRevision: 1,
          tier: 'T1',
          originalTier: 'T1',
          title: `Existing Note ${i}`,
          displayHost: 'existing.example.org',
          publicLocator: url,
          attribution: 'existing.example.org',
          rightsStatus: 'permitted',
          rightsProvenance: 'html_license',
          verifiedContentHash: i === 0 ? dupHash : `sha256:${String(i).padStart(64, '1')}`,
          verifiedContentType: 'text/html',
          verifiedExcerpt: `Existing verified note ${i} about photonic quasicrystals.`,
          hasEntailmentVerifiedT0Block: false,
          revision: 1,
          createdAt: now - 10_000 + i,
          updatedAt: now - 10_000 + i,
        })
      }
    })

    const urlDupHash = 'https://mirror.example.org/photonic-dup-hash'
    const urlCommitted = 'https://open.example.org/photonic-quasicrystals-committed'
    const urlCappedOut = 'https://overflow.example.org/photonic-quasicrystals-capped-13th'

    const rawResult = await orchestratePhaseGDiscovery(
      makeActionCtx(t),
      {
        teachingScope: {
          kind: 'folderless_first_lesson',
          folderlessVoidId: voidId,
          expectedVoidRevision: revision,
        },
        idempotencyKey: 'item6-cap-and-dup-1',
      },
      {
        searchWikimedia: async () => ({
          provider: 'open_database_wikimedia',
          costMicroUsd: 0,
          candidates: [
            {
              id: 'wiki-dup',
              title: 'Photonic Quasicrystals Mirror',
              url: urlDupHash,
              snippet: 'Photonic quasicrystals diffraction patterns.',
              lane: 'open_database_wikimedia',
              provenanceTier: 'T1',
              rightsStatus: 'unknown',
              attribution: 'Mirror',
              costMicroUsd: 0,
            },
            {
              id: 'wiki-commit',
              title: 'Photonic Quasicrystals Diffraction Guide',
              url: urlCommitted,
              snippet: 'Photonic quasicrystals diffraction guide.',
              lane: 'open_database_wikimedia',
              provenanceTier: 'T1',
              rightsStatus: 'unknown',
              attribution: 'Open Guide',
              costMicroUsd: 0,
            },
          ],
        }),
        searchCrossref: async () => ({
          provider: 'open_database_crossref',
          costMicroUsd: 0,
          candidates: [
            {
              id: 'xref-capped',
              title: 'Photonic Quasicrystals Overflow Paper',
              url: urlCappedOut,
              snippet: 'Photonic quasicrystals overflow study.',
              lane: 'open_database_crossref',
              provenanceTier: 'T1',
              rightsStatus: 'unknown',
              attribution: 'Overflow Press',
              costMicroUsd: 0,
            },
          ],
        }),
        safeFetch: async (url) => {
          if (url === urlDupHash) {
            return {
              ...makeSafeFetchSuccess(url, 'permitted', 'Photonic quasicrystals diffraction mirror with duplicate bytes.'),
              contentHash: dupHash,
            }
          }
          if (url === urlCommitted) {
            return {
              ...makeSafeFetchSuccess(url, 'permitted', 'Photonic quasicrystals produce sharp Bragg diffraction peaks despite lacking periodic lattice symmetry.'),
              contentHash: 'sha256:cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc',
            }
          }
          return {
            ...makeSafeFetchSuccess(url, 'permitted', 'Photonic quasicrystals overflow paper exceeding the 12-source per-void cap.'),
            contentHash: 'sha256:eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee',
          }
        },
        nowMs: () => now,
      },
    )

    // Waterfall verified 3 candidates, but commitDiscoveryDeliveryAuthority dropped:
    // - urlDupHash (duplicate contentHash matching existing row #0)
    // - urlCappedOut (exceeds MAX_FOLDERLESS_SOURCES_PER_VOID = 12)
    // So ONLY urlCommitted (1 source) may be returned!
    expect(rawResult.ok).toBe(true)
    expect(rawResult.candidates).toHaveLength(1)
    expect(rawResult.candidates[0]!.url).toBe(urlCommitted)
    expect(rawResult.verifiedCoverageCount).toBe(1)
    expect(rawResult.coverageMet).toBe(false)
    expect(rawResult.allowLabelledT2Teaching).toBe(true)
    expect(rawResult.t2OrientationBlock).not.toBeNull()

    const projected = await projectPhaseGDiscoveryResultForClient(rawResult)
    expect(projected.candidates).toHaveLength(1)
    expect(projected.verifiedCoverageCount).toBe(1)
    expect(projected.coverageMet).toBe(false)
    expect(projected.candidates[0]!.id).toMatch(/^cand:[0-9a-f]{16}$/u)
    expect(projected.candidates[0]!.sourceRevision).toBe(1)

    // Every returned candidate MUST be cleanly promotable to T0 and verify end-to-end!
    const promoted = await owner.mutation(api.learnPhaseGEmptyKb.promoteDiscoveredSourceToT0, {
      folderlessVoidId: voidId,
      publicSourceId: projected.candidates[0]!.id,
      expectedSourceRevision: projected.candidates[0]!.sourceRevision!,
    }) as { promoted: boolean, voidRevision: number }
    expect(promoted.promoted).toBe(true)
    await t.finishAllScheduledFunctions(vi.runAllTimers)
    const wsAfter = await owner.query(api.learnPhaseGEmptyKb.getFolderlessVoidWorkspace, {
      folderlessVoidId: voidId,
    }) as { workspace: { revision: number, provenance: { hasEntailmentVerifiedT0Block: boolean, masteryMeasurementAllowed: boolean } } }
    expect(wsAfter.workspace.revision).toBe(promoted.voidRevision + 1)
    expect(wsAfter.workspace.provenance.hasEntailmentVerifiedT0Block).toBe(true)
    expect(wsAfter.workspace.provenance.masteryMeasurementAllowed).toBe(true)

    // Rights suppression with 0 active survivors keeps candidates=[] and stage='not-measurable'
    const tSupp = convexTest(schema, modules)
    const suppLearner = await setupFolderlessLearner(tSupp, {
      title: 'Aperiodic tilings quasicrystal geometry',
      focus: 'Penrose tilings and diffraction',
    })
    const urlSupp = 'https://suppressed.example.org/penrose-tiling'
    const baseSuppCtx = makeActionCtx(tSupp)
    let withdrewBeforeCommit = false
    const suppCtx = {
      ...baseSuppCtx,
      runMutation: async (ref: unknown, mutArgs: Record<string, unknown>) => {
        if (!withdrewBeforeCommit && getFunctionName(ref as never) === 'learnPhaseGSearch:commitDiscoveryDeliveryAuthority') {
          withdrewBeforeCommit = true
          await tSupp.mutation(internal.learnPhaseGSearch.invalidateSharedPublicSourceRights, {
            urls: [urlSupp],
            tokenIdentifier: OWNER.tokenIdentifier,
            folderlessVoidId: suppLearner.voidId,
            nowMs: suppLearner.now + 5,
          })
        }
        return await baseSuppCtx.runMutation(ref as never, mutArgs as never)
      },
    }
    const suppRes = await orchestratePhaseGDiscovery(
      suppCtx as never,
      {
        teachingScope: {
          kind: 'folderless_first_lesson',
          folderlessVoidId: suppLearner.voidId,
          expectedVoidRevision: suppLearner.revision,
        },
        idempotencyKey: 'item6-suppression-zero-survivors',
      },
      {
        searchWikimedia: async () => ({
          provider: 'open_database_wikimedia',
          costMicroUsd: 0,
          candidates: [{
            id: 'wiki-supp',
            title: 'Penrose Tilings Guide',
            url: urlSupp,
            snippet: 'Aperiodic tilings quasicrystal geometry.',
            lane: 'open_database_wikimedia',
            provenanceTier: 'T1',
            rightsStatus: 'unknown',
            attribution: 'Suppressed Org',
            costMicroUsd: 0,
          }],
        }),
        searchCrossref: async () => ({ provider: 'open_database_crossref', costMicroUsd: 0, candidates: [] }),
        searchExa: async () => ({
          provider: 'web_exa_lite',
          requestId: 'exa-test-empty',
          maxChargeMicroUsd: PHASE_G_EXA_LITE_MAX_CHARGE_MICRO_USD,
          estimatedChargeMicroUsd: 0,
          actualChargeMicroUsd: 0,
          candidates: [],
        }),
        readExaConfig: () => ({ apiKey: 'exa_test_key_123456', endpoint: 'https://api.exa.ai/search', endpointOrigin: 'https://api.exa.ai', credentialRef: 'env:EXA_API_KEY' }),
        safeFetch: async url => makeSafeFetchSuccess(url, 'permitted', 'Aperiodic tilings quasicrystal geometry and Penrose tiling diffraction.'),
        nowMs: () => suppLearner.now,
      },
    )
    expect(suppRes.ok).toBe(true)
    expect(suppRes.candidates).toEqual([])
    expect(suppRes.verifiedCoverageCount).toBe(0)
    expect(suppRes.coverageMet).toBe(false)
    expect(suppRes.allowLabelledT2Teaching).toBe(true)
    const voidAfterSupp = await tSupp.run(ctx => ctx.db.get(suppLearner.voidId))
    expect(voidAfterSupp?.stage).toBe('not-measurable')
  })

  test('#845 Item #7: distinct learner-safe reasons, server-confirmed executedLanes without internal leakage, and ADR-0009 validated T2 orientation block', async () => {
    // 1. budget_exhausted (monthly spend cap reached on web_exa_lite)
    const tBudget = convexTest(schema, modules)
    const bLearner = await setupFolderlessLearner(tBudget, {
      title: 'Nonabelian anyon braiding statistics',
      focus: 'Topological qubits and fusion rules',
      familiarity: 'First time seeing this',
    })
    await tBudget.run(async (ctx) => {
      const monthKey = utcMonthKeyFromTimestamp(bLearner.now)
      await ctx.db.insert('phaseGSearchBudgetPeriods', {
        storageVersion: LEARN_PHASE_G_STORAGE_VERSION,
        productMonthKey: monthKey,
        ceilingMicroUsd: PHASE_G_MONTHLY_BUDGET_MICRO_USD,
        reservedMicroUsd: 0,
        consumedMicroUsd: PHASE_G_MONTHLY_BUDGET_MICRO_USD,
        unresolvedHoldCount: 0,
        ledgerStatus: 'active',
        revision: 1,
        createdAt: bLearner.now,
        updatedAt: bLearner.now,
      })
    })
    const budgetRaw = await orchestratePhaseGDiscovery(
      makeActionCtx(tBudget),
      {
        teachingScope: {
          kind: 'folderless_first_lesson',
          folderlessVoidId: bLearner.voidId,
          expectedVoidRevision: bLearner.revision,
        },
        idempotencyKey: 'item7-budget-exhausted',
      },
      {
        searchWikimedia: async () => ({ provider: 'open_database_wikimedia', costMicroUsd: 0, candidates: [] }),
        searchCrossref: async () => ({ provider: 'open_database_crossref', costMicroUsd: 0, candidates: [] }),
        env: { EXA_API_KEY: 'exa_test_secret_key_123456' },
        nowMs: () => bLearner.now,
      },
    )
    const budgetClient = await projectPhaseGDiscoveryResultForClient(budgetRaw)
    expect(budgetClient.reason).toBe('budget_exhausted')
    expect(budgetClient.t2FallbackNotice?.reason).toBe('budget_exhausted')
    expect(budgetClient.allowLabelledT2Teaching).toBe(true)
    expect(budgetClient.executedLanes).toEqual(expect.arrayContaining([
      { lane: 'shared_packs', status: 'empty', matchedCount: 0 },
      { lane: 'open_oer', status: 'empty', matchedCount: 0 },
      { lane: 'web_search', status: 'budget_exhausted', matchedCount: 0 },
    ]))
    expect(budgetClient.t2OrientationBlock).not.toBeNull()
    expect(budgetClient.t2OrientationBlock).toMatchObject({
      tier: 'T2',
      label: T2_REQUIRED_LABEL,
      useKind: 'analogy',
      awardsMastery: false,
      countsAsEvidence: false,
      topicLabel: 'Nonabelian anyon braiding statistics',
    })
    expect(validateT2TeachingBlock(budgetClient.t2OrientationBlock!).ok).toBe(true)
    const serializedBudget = JSON.stringify(budgetClient)
    expect(serializedBudget).not.toContain('monthly_budget_exhausted')
    expect(serializedBudget).not.toContain('web_exa_lite')
    expect(serializedBudget).not.toContain('open_database_crossref')
    expect(serializedBudget).not.toContain(String(PHASE_G_MONTHLY_BUDGET_MICRO_USD))

    // 2. waterfall_exhausted (all lanes run cleanly with 0 matches, no errors/budget caps)
    const tWaterfall = convexTest(schema, modules)
    const wLearner = await setupFolderlessLearner(tWaterfall, {
      title: 'Obscure prehistoric cuneiform metrology',
      focus: 'Sexagesimal grain capacity units',
      familiarity: 'Applying in class',
    })
    phaseGFlags.paid = false
    const waterfallRaw = await orchestratePhaseGDiscovery(
      makeActionCtx(tWaterfall),
      {
        teachingScope: {
          kind: 'folderless_first_lesson',
          folderlessVoidId: wLearner.voidId,
          expectedVoidRevision: wLearner.revision,
        },
        idempotencyKey: 'item7-waterfall-exhausted',
      },
      {
        searchWikimedia: async () => ({ provider: 'open_database_wikimedia', costMicroUsd: 0, candidates: [] }),
        searchCrossref: async () => ({ provider: 'open_database_crossref', costMicroUsd: 0, candidates: [] }),
        nowMs: () => wLearner.now,
      },
    )
    const waterfallClient = await projectPhaseGDiscoveryResultForClient(waterfallRaw)
    expect(waterfallClient.reason).toBe('waterfall_exhausted')
    expect(waterfallClient.t2FallbackNotice?.reason).toBe('waterfall_exhausted')
    expect(waterfallClient.executedLanes.every(lane => ['shared_packs', 'open_oer', 'citations', 'web_search'].includes(lane.lane))).toBe(true)
    expect(waterfallClient.t2OrientationBlock).toMatchObject({
      tier: 'T2',
      label: T2_REQUIRED_LABEL,
      useKind: 'example',
      awardsMastery: false,
      countsAsEvidence: false,
      topicLabel: 'Obscure prehistoric cuneiform metrology',
    })
    expect(validateT2TeachingBlock(waterfallClient.t2OrientationBlock!).ok).toBe(true)

    // 3. provider_unavailable (upstream free provider returns HTTP 503)
    phaseGFlags.paid = true
    const tProvider = convexTest(schema, modules)
    const pLearner = await setupFolderlessLearner(tProvider, {
      title: 'Quasigeostrophic baroclinic instability',
      focus: 'Eady model growth rate',
      familiarity: 'Heard the terms',
    })
    const providerRaw = await orchestratePhaseGDiscovery(
      makeActionCtx(tProvider),
      {
        teachingScope: {
          kind: 'folderless_first_lesson',
          folderlessVoidId: pLearner.voidId,
          expectedVoidRevision: pLearner.revision,
        },
        idempotencyKey: 'item7-provider-unavailable',
      },
      {
        fetcher: async (input) => {
          const url = String(input)
          if (url.startsWith('https://en.wikipedia.org/')) {
            return new Response('Upstream error', { status: 503 })
          }
          return new Response(JSON.stringify({ message: { items: [] } }), { status: 200 })
        },
        env: { EXA_API_KEY: 'exa_test_secret_key_123456' },
        nowMs: () => pLearner.now,
      },
    )
    const providerClient = await projectPhaseGDiscoveryResultForClient(providerRaw)
    expect(providerClient.reason).toBe('provider_unavailable')
    expect(providerClient.t2FallbackNotice?.reason).toBe('provider_unavailable')
    expect(providerClient.executedLanes).toEqual(expect.arrayContaining([
      { lane: 'open_oer', status: 'unavailable', matchedCount: 0 },
    ]))
    expect(providerClient.t2OrientationBlock).not.toBeNull()
    expect(validateT2TeachingBlock(providerClient.t2OrientationBlock!).ok).toBe(true)

    // 4. deadline_exceeded (run clock passes 45s deadline before delivery)
    const tDeadline = convexTest(schema, modules)
    const dLearner = await setupFolderlessLearner(tDeadline, {
      title: 'Barotropic Rossby wave dispersion',
      focus: 'Beta-plane phase velocity',
    })
    let dClock = dLearner.now
    const deadlineRaw = await orchestratePhaseGDiscovery(
      makeActionCtx(tDeadline),
      {
        teachingScope: {
          kind: 'folderless_first_lesson',
          folderlessVoidId: dLearner.voidId,
          expectedVoidRevision: dLearner.revision,
        },
        idempotencyKey: 'item7-deadline-exceeded',
      },
      {
        searchWikimedia: async () => {
          dClock += 46_000
          return { provider: 'open_database_wikimedia', costMicroUsd: 0, candidates: [] }
        },
        searchCrossref: async () => ({ provider: 'open_database_crossref', costMicroUsd: 0, candidates: [] }),
        nowMs: () => dClock,
      },
    )
    const deadlineClient = await projectPhaseGDiscoveryResultForClient(deadlineRaw)
    expect(deadlineClient.reason).toBe('deadline_exceeded')
    expect(deadlineClient.t2FallbackNotice?.reason).toBe('deadline_exceeded')
    expect(deadlineClient.t2OrientationBlock).not.toBeNull()
    expect(validateT2TeachingBlock(deadlineClient.t2OrientationBlock!).ok).toBe(true)

    // 5. assessment_help_denied (live open assessment -> executedLanes=[], t2OrientationBlock=null)
    const tOpen = convexTest(schema, modules)
    const oLearner = await setupFolderlessLearner(tOpen, {
      title: 'Supply and demand price elasticity',
      focus: 'Tax incidence on inelastic goods',
    })
    await tOpen.run(async (ctx) => {
      const seeded = await seedMeasurementStorage(ctx, OWNER.tokenIdentifier)
      await ctx.db.patch(seeded.rows.learnAssessmentOpportunities, {
        phase: 'test_open',
        submissionId: undefined,
        closeAt: oLearner.now + 60_000,
      })
    })
    const openClient = await projectPhaseGDiscoveryResultForClient(
      await orchestratePhaseGDiscovery(
        makeActionCtx(tOpen),
        {
          teachingScope: {
            kind: 'folderless_first_lesson',
            folderlessVoidId: oLearner.voidId,
            expectedVoidRevision: oLearner.revision,
          },
          idempotencyKey: 'item7-open-assessment',
        },
        { nowMs: () => oLearner.now },
      ),
    )
    expect(openClient).toMatchObject({
      ok: false,
      enabled: true,
      reason: 'assessment_help_denied',
      executedLanes: [],
      allowLabelledT2Teaching: false,
      t2FallbackNotice: null,
      t2OrientationBlock: null,
    })

    // 6. discovery_unavailable (stale void revision -> scope_changed_before_delivery -> discovery_unavailable, t2OrientationBlock=null)
    const tStale = convexTest(schema, modules)
    const sLearner = await setupFolderlessLearner(tStale, {
      title: 'Bayesian conjugate priors',
      focus: 'Beta-binomial updating',
    })
    const staleBaseCtx = makeActionCtx(tStale)
    let bumpedRevision = false
    const staleCtx = {
      ...staleBaseCtx,
      runMutation: async (ref: unknown, mutArgs: Record<string, unknown>) => {
        if (!bumpedRevision && getFunctionName(ref as never) === 'learnPhaseGSearch:commitDiscoveryDeliveryAuthority') {
          bumpedRevision = true
          await tStale.run(ctx => ctx.db.patch(sLearner.voidId, { revision: sLearner.revision + 5 }))
        }
        return await staleBaseCtx.runMutation(ref as never, mutArgs as never)
      },
    }
    const staleClient = await projectPhaseGDiscoveryResultForClient(
      await orchestratePhaseGDiscovery(
        staleCtx as never,
        {
          teachingScope: {
            kind: 'folderless_first_lesson',
            folderlessVoidId: sLearner.voidId,
            expectedVoidRevision: sLearner.revision,
          },
          idempotencyKey: 'item7-stale-scope',
        },
        {
          searchWikimedia: async () => ({ provider: 'open_database_wikimedia', costMicroUsd: 0, candidates: [] }),
          searchCrossref: async () => ({ provider: 'open_database_crossref', costMicroUsd: 0, candidates: [] }),
          nowMs: () => sLearner.now,
        },
      ),
    )
    expect(staleClient.reason).toBe('discovery_unavailable')
    expect(staleClient.t2OrientationBlock).toBeNull()

    // 7. phase_g_disabled (registered action with flags off -> executedLanes=[], t2OrientationBlock=null)
    phaseGFlags.enabled = false
    const disabledClient = await oLearner.owner.action(api.learnPhaseGDiscoveryAction.discoverSources, {
      teachingScope: {
        kind: 'folderless_first_lesson',
        folderlessVoidId: oLearner.voidId,
        expectedVoidRevision: oLearner.revision,
      },
      idempotencyKey: 'item7-disabled',
    })
    expect(disabledClient).toMatchObject({
      ok: false,
      enabled: false,
      reason: 'phase_g_disabled',
      executedLanes: [],
      t2OrientationBlock: null,
    })
  })

  test('Stage A regression (#845 Item #7): assessment opened mid-flight during deadline expiry denies T2 teaching and lanes', async () => {
    const t = convexTest(schema, modules)
    const learner = await setupFolderlessLearner(t, {
      title: 'Quasigeostrophic baroclinic instability',
      focus: 'Eady model growth rate',
    })
    let clock = learner.now

    const raw = await orchestratePhaseGDiscovery(
      makeActionCtx(t),
      {
        teachingScope: {
          kind: 'folderless_first_lesson',
          folderlessVoidId: learner.voidId,
          expectedVoidRevision: learner.revision,
        },
        idempotencyKey: 'item7-midflight-open-plus-deadline',
      },
      {
        searchWikimedia: async () => {
          // Open a live assessment while discovery is in flight AND exceed the run deadline.
          await t.run(async (ctx) => {
            const seeded = await seedMeasurementStorage(ctx, OWNER.tokenIdentifier)
            await ctx.db.patch(seeded.rows.learnAssessmentOpportunities, {
              phase: 'test_open',
              submissionId: undefined,
              closeAt: clock + 120_000,
            })
          })
          clock += 46_000
          return { provider: 'open_database_wikimedia', costMicroUsd: 0, candidates: [] }
        },
        searchCrossref: async () => ({ provider: 'open_database_crossref', costMicroUsd: 0, candidates: [] }),
        nowMs: () => clock,
      },
    )
    const client = await projectPhaseGDiscoveryResultForClient(raw)
    expect(client).toMatchObject({
      ok: false,
      enabled: true,
      reason: 'assessment_help_denied',
      executedLanes: [],
      allowLabelledT2Teaching: false,
      t2FallbackNotice: null,
      t2OrientationBlock: null,
    })
  })
})
