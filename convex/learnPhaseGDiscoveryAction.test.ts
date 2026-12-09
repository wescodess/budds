/// <reference types="vite/client" />
import { convexTest } from 'convex-test'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { getFunctionName } from 'convex/server'
import { api, internal } from './_generated/api'
import type { ActionCtx } from './_generated/server'
import schema from './schema'
import { orchestratePhaseGDiscovery, projectPhaseGDiscoveryResultForClient } from './learnPhaseGDiscoveryAction'
import { PHASE_G_EXA_LITE_MAX_CHARGE_MICRO_USD, PHASE_G_MONTHLY_BUDGET_MICRO_USD, utcMonthEndMs, utcMonthKeyFromTimestamp, utcMonthStartMs } from './learnPhaseGSearch'
import type { FetchLike } from '../server/utils/learn-phase-g-adapters'
import { seedMeasurementStorage } from '../tests/fixtures/learn-v2-measurement-storage'
import { LEARN_PHASE_G_WATERFALL_POLICY_VERSION } from '../shared/learn-phase-g-capabilities'
import { LEARN_V2_FETCH_POLICY_VERSION, LEARN_V2_RIGHTS_POLICY_VERSION, SafeFetchError, type SafeFetchResult } from '../server/utils/learn-v2-safe-fetch'

const phaseGFlags = vi.hoisted(() => ({
  enabled: true,
  actualHasPhaseG: false,
  sharedPublicSourceCache: false,
  nominatedUrlDiscovery: false,
  citationHopDiscovery: false,
  freeWebSearch: false,
}))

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
        paidOverflowExaLite: phaseGFlags.enabled,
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
): SafeFetchResult {
  return {
    finalUrl: url,
    publicLocator: url,
    contentHash: `hash-${url}-${rightsStatus}-${excerptText?.length ?? 0}`,
    contentType: 'text/html',
    wireBytes: 256,
    decodedBytes: 256,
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
    provider: 'curated_oer_catalog' | 'shared_public_source' | 'nominated_url' | 'citation_hop' | 'open_database_wikimedia' | 'open_database_crossref' | 'free_web_search'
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
      title: options.title ?? 'Quantum Braiding Nonabelian Anyons',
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
      title: 'Obscure Photonic Quasicrystals',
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
      title: 'Obscure Photonic Quasicrystals',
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
    const unknownScope = await seedEntitledScope(tUnknown, { title: 'Nonabelian Anyon Braiding' })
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
    const revokeScope = await seedEntitledScope(tRevoke, { title: 'Nonabelian Anyon Braiding' })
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
    const midTestScope = await seedEntitledScope(tMidTest, { title: 'Nonabelian Anyon Braiding' })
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
        nominatedUrls: ['https://university.example.edu/entropy-tutorial'],
        idempotencyKey: 'folderless-stages-1',
      },
      {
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
    const scopeLate = await seedEntitledScope(tLate, { title: 'Calculus Derivatives Fundamentals' })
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
})
