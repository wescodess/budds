/// <reference types="vite/client" />
import { convexTest } from 'convex-test'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { getFunctionName } from 'convex/server'
import { internal } from './_generated/api'
import type { ActionCtx } from './_generated/server'
import schema from './schema'
import { orchestratePhaseGDiscovery, projectPhaseGDiscoveryResultForClient } from './learnPhaseGDiscoveryAction'
import { PHASE_G_EXA_LITE_MAX_CHARGE_MICRO_USD } from './learnPhaseGSearch'
import type { FetchLike } from '../server/utils/learn-phase-g-adapters'
import { seedMeasurementStorage } from '../tests/fixtures/learn-v2-measurement-storage'
import { LEARN_PHASE_G_WATERFALL_POLICY_VERSION } from '../shared/learn-phase-g-capabilities'
import { LEARN_V2_FETCH_POLICY_VERSION, LEARN_V2_RIGHTS_POLICY_VERSION, SafeFetchError, type SafeFetchResult } from '../server/utils/learn-v2-safe-fetch'

const phaseGFlags = vi.hoisted(() => ({
  enabled: true,
  actualHasPhaseG: false,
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
        curatedOerCatalog: phaseGFlags.enabled,
        openDatabaseWikimedia: phaseGFlags.enabled,
        openDatabaseCrossref: phaseGFlags.enabled,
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

function makeSafeFetchSuccess(url: string, rightsStatus: 'permitted' | 'unknown' | 'prohibited' = 'permitted'): SafeFetchResult {
  return {
    finalUrl: url,
    publicLocator: url,
    contentHash: `hash-${url.length}-${rightsStatus}`,
    contentType: 'text/html',
    wireBytes: 256,
    decodedBytes: 256,
    excerpt: rightsStatus === 'permitted' ? `Verified publisher excerpt for ${url}` : undefined,
    trustClassification: 'untrusted_source_data',
    rights: {
      status: rightsStatus,
      provenance: rightsStatus === 'permitted' ? 'html_license' : rightsStatus === 'prohibited' ? 'noarchive' : 'none',
      policyVersion: LEARN_V2_RIGHTS_POLICY_VERSION,
    },
    fetchPolicyVersion: LEARN_V2_FETCH_POLICY_VERSION,
  }
}

async function seedEntitledScope(
  t: TestConvex,
  options: {
    entitled?: boolean
    sourcePolicy?: 'folder_only' | 'folder_plus_web' | 'web_only'
    withAcceptedUrls?: string[]
    withOpenTest?: boolean
    withDeletionTombstone?: boolean
  } = {},
) {
  const now = Date.UTC(2026, 11, 9, 12, 0, 0)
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
      title: 'Discovery Void',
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

    for (let index = 0; index < (options.withAcceptedUrls?.length ?? 0); index++) {
      const url = options.withAcceptedUrls![index]!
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
        contentHash: `accepted-hash-${index}`,
        contentType: 'text/html',
        rightsStatus: 'permitted',
        rightsProvenance: 'html_license',
        createdAt: now,
      })
    }

    if (options.withOpenTest) {
      const seeded = await seedMeasurementStorage(ctx, OWNER.tokenIdentifier)
      await ctx.db.patch(seeded.rows.learnAssessmentOpportunities, { phase: 'test_open' })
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

    return { userId, folderId, learningVoidId, blueprintRevisionId, now }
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
  vi.stubEnv('LEARN_V2_ENABLED', 'true')
})

afterEach(() => {
  phaseGFlags.enabled = true
  vi.unstubAllEnvs()
})

describe('Phase G Default-Off Live Discovery Action (#822, ADR-0011, ADR-0014)', () => {
  test('short-circuits with ZERO DB reads/writes and ZERO network calls when HAS_PHASE_G_CAPABILITIES === false', async () => {
    expect(phaseGFlags.actualHasPhaseG).toBe(false)
    phaseGFlags.enabled = false

    const t = convexTest(schema, modules)
    const scope = await seedEntitledScope(t)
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
        learningVoidId: scope.learningVoidId,
        blueprintRevisionId: scope.blueprintRevisionId,
        expectedVoidRevision: 1,
        expectedBlueprintRecordRevision: 1,
        query: 'topological quantum braiding',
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

  test('screens private queries, enforces folder_only, tombstone, entitlement, and test_open assessment denial before any egress', async () => {
    const t = convexTest(schema, modules)
    const fetcher = vi.fn<FetchLike>()
    const safeFetch = vi.fn<(url: string) => Promise<SafeFetchResult>>()

    // 1. Privacy screen blocks PII/secret queries before any DB call or egress
    const scope = await seedEntitledScope(t)
    await expect(orchestratePhaseGDiscovery(
      makeActionCtx(t),
      {
        learningVoidId: scope.learningVoidId,
        blueprintRevisionId: scope.blueprintRevisionId,
        expectedVoidRevision: 1,
        expectedBlueprintRecordRevision: 1,
        query: 'contact alice@example.com about notes',
        idempotencyKey: 'priv-query-1',
      },
      { fetcher, safeFetch },
    )).rejects.toThrow('Public search query denied')
    expect(fetcher).not.toHaveBeenCalled()

    // 2. folder_only Blueprint sourcePolicy blocks web discovery
    const tFolderOnly = convexTest(schema, modules)
    const folderOnlyScope = await seedEntitledScope(tFolderOnly, { sourcePolicy: 'folder_only' })
    await expect(orchestratePhaseGDiscovery(
      makeActionCtx(tFolderOnly),
      {
        learningVoidId: folderOnlyScope.learningVoidId,
        blueprintRevisionId: folderOnlyScope.blueprintRevisionId,
        expectedVoidRevision: 1,
        expectedBlueprintRecordRevision: 1,
        query: 'eigenvalues in linear algebra',
        idempotencyKey: 'folder-only-1',
      },
      { fetcher, safeFetch },
    )).rejects.toThrow('Web research is disabled by this source policy')

    // 3. Account deletion tombstone blocks discovery
    const tDeleting = convexTest(schema, modules)
    const deletingScope = await seedEntitledScope(tDeleting, { withDeletionTombstone: true })
    await expect(orchestratePhaseGDiscovery(
      makeActionCtx(tDeleting),
      {
        learningVoidId: deletingScope.learningVoidId,
        blueprintRevisionId: deletingScope.blueprintRevisionId,
        expectedVoidRevision: 1,
        expectedBlueprintRecordRevision: 1,
        query: 'eigenvalues in linear algebra',
        idempotencyKey: 'tombstone-1',
      },
      { fetcher, safeFetch },
    )).rejects.toThrow('Account deletion is in progress')

    // 4. Open assessment test denies discovery with allowLabelledT2Teaching: false and 0 egress
    const tTestOpen = convexTest(schema, modules)
    const testOpenScope = await seedEntitledScope(tTestOpen, { withOpenTest: true })
    const denied = await orchestratePhaseGDiscovery(
      makeActionCtx(tTestOpen),
      {
        learningVoidId: testOpenScope.learningVoidId,
        blueprintRevisionId: testOpenScope.blueprintRevisionId,
        expectedVoidRevision: 1,
        expectedBlueprintRecordRevision: 1,
        query: 'eigenvalues in linear algebra',
        idempotencyKey: 'test-open-1',
      },
      { fetcher, safeFetch },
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

  test('short-circuits at existing_accepted T0 sources with zero reservations or network calls', async () => {
    const t = convexTest(schema, modules)
    const scope = await seedEntitledScope(t, {
      withAcceptedUrls: [
        'https://openstax.org/books/calculus-1',
        'https://openstax.org/books/calculus-2',
      ],
    })
    const fetcher = vi.fn<FetchLike>()
    const safeFetch = vi.fn<(url: string) => Promise<SafeFetchResult>>()

    const result = await orchestratePhaseGDiscovery(
      makeActionCtx(t),
      {
        learningVoidId: scope.learningVoidId,
        blueprintRevisionId: scope.blueprintRevisionId,
        expectedVoidRevision: 1,
        expectedBlueprintRecordRevision: 1,
        query: 'riemann sums integration',
        idempotencyKey: 'existing-t0-1',
        coverageThreshold: 2,
      },
      { fetcher, safeFetch },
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

  test('requires verified publisher safe-fetch coverage across Wikimedia -> Crossref before stopping at $0 without invoking Exa Lite', async () => {
    const t = convexTest(schema, modules)
    const scope = await seedEntitledScope(t)
    const calledUrls: string[] = []

    const fetcher: FetchLike = async (input) => {
      const url = String(input)
      calledUrls.push(url)
      if (url.startsWith('https://en.wikipedia.org/w/rest.php/v1/search/page')) {
        return new Response(JSON.stringify({
          pages: [
            { id: 1, key: 'Blocked_By_Robots_1', title: 'Blocked By Robots 1' },
            { id: 2, key: 'Verified_Wiki_Page', title: 'Verified Wiki Page' },
            { id: 3, key: 'Skipped_Over_Stage_Cap', title: 'Skipped Over Stage Cap' },
          ],
        }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      if (url.startsWith('https://api.crossref.org/works')) {
        return new Response(JSON.stringify({
          message: {
            items: [
              {
                DOI: '10.1000/prohibited-noarchive',
                title: ['Prohibited NoArchive'],
                URL: 'https://doi.org/10.1000/prohibited-noarchive',
                publisher: 'Restricted Press',
              },
              {
                DOI: '10.1000/verified-paper',
                title: ['Verified Open Paper'],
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
      return makeSafeFetchSuccess(url, 'permitted')
    })

    const result = await orchestratePhaseGDiscovery(
      makeActionCtx(t),
      {
        learningVoidId: scope.learningVoidId,
        blueprintRevisionId: scope.blueprintRevisionId,
        expectedVoidRevision: 1,
        expectedBlueprintRecordRevision: 1,
        query: 'quantum braiding nonabelian anyons',
        idempotencyKey: 'wiki-crossref-verified-1',
        coverageThreshold: 2,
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
  })

  test('executes paid Exa Lite overflow under single-use permit, settles conservatively, and retains full hold on timeout/malformed reply', async () => {
    const t = convexTest(schema, modules)
    const scope = await seedEntitledScope(t)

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
            { url: 'https://verified.example.org/lesson-1', title: 'Verified Lesson 1', score: 0.91 },
          ],
        }), { status: 200 })
      }
      throw new Error(`Unexpected URL: ${url}`)
    }

    const paidSuccess = await orchestratePhaseGDiscovery(
      makeActionCtx(t),
      {
        learningVoidId: scope.learningVoidId,
        blueprintRevisionId: scope.blueprintRevisionId,
        expectedVoidRevision: 1,
        expectedBlueprintRecordRevision: 1,
        query: 'obscure photonic quasicrystals',
        idempotencyKey: 'exa-success-1',
        coverageThreshold: 1,
      },
      {
        fetcher: successFetcher,
        safeFetch: async url => makeSafeFetchSuccess(url, 'permitted'),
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
    // Public learner projection strictly omits provider lanes, request IDs, billing amounts, traces, and redirect paths (#642/#482)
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

    // 2. Exa Lite 504 timeout -> retains FULL 4,000 micro-USD ambiguous hold and falls back to labelled T2!
    const timeoutFetcher: FetchLike = async (input) => {
      const url = String(input)
      if (url.startsWith('https://en.wikipedia.org/')) {
        return new Response(JSON.stringify({ pages: [] }), { status: 200 })
      }
      if (url.startsWith('https://api.crossref.org/')) {
        return new Response(JSON.stringify({ message: { items: [] } }), { status: 200 })
      }
      if (url === 'https://api.exa.ai/search') {
        return new Response('Gateway Timeout', { status: 504 })
      }
      throw new Error(`Unexpected URL: ${url}`)
    }

    const paidTimeout = await orchestratePhaseGDiscovery(
      makeActionCtx(t),
      {
        learningVoidId: scope.learningVoidId,
        blueprintRevisionId: scope.blueprintRevisionId,
        expectedVoidRevision: 1,
        expectedBlueprintRecordRevision: 1,
        query: 'obscure photonic quasicrystals',
        idempotencyKey: 'exa-timeout-2',
        coverageThreshold: 1,
      },
      {
        fetcher: timeoutFetcher,
        safeFetch: async url => makeSafeFetchSuccess(url, 'permitted'),
        env: { EXA_API_KEY: 'exa_test_secret_key_123456' },
        nowMs: () => scope.now + 1_000,
      },
    )

    expect(paidTimeout).toMatchObject({
      ok: true,
      coverageMet: false,
      stoppedAtStage: 'exhausted_t2_fallback',
      allowLabelledT2Teaching: true,
      t2FallbackNotice: {
        tier: 'T2',
        label: 'not source-checked',
        canAwardMastery: false,
      },
    })

    const ledgerStatus = await t.query(internal.learnPhaseGSearch.getBudgetLedgerStatus, {
      productMonthKey: '2026-12',
    }) as Record<string, unknown>
    expect(ledgerStatus).toMatchObject({
      consumedMicroUsd: PHASE_G_EXA_LITE_MAX_CHARGE_MICRO_USD,
      reservedMicroUsd: PHASE_G_EXA_LITE_MAX_CHARGE_MICRO_USD,
      unresolvedHoldCount: 1,
    })

    // 3. Transient Wikimedia error (503) tries Crossref but NEVER escalates to paid Exa Lite!
    const exaCalledOnFreeError = vi.fn()
    const freeErrorFetcher: FetchLike = async (input) => {
      const url = String(input)
      if (url.startsWith('https://en.wikipedia.org/')) {
        return new Response('Service Unavailable', { status: 503 })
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
      makeActionCtx(t),
      {
        learningVoidId: scope.learningVoidId,
        blueprintRevisionId: scope.blueprintRevisionId,
        expectedVoidRevision: 1,
        expectedBlueprintRecordRevision: 1,
        query: 'obscure photonic quasicrystals',
        idempotencyKey: 'free-error-no-paid-3',
        coverageThreshold: 1,
      },
      {
        fetcher: freeErrorFetcher,
        safeFetch: async url => makeSafeFetchSuccess(url, 'permitted'),
        env: { EXA_API_KEY: 'exa_test_secret_key_123456' },
        nowMs: () => scope.now + 2_000,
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
  })

  test('enforces global kill switch before curated OER safe-fetch, pre-delivery mid-flight revocation, 128-char settlement keys, idempotency conflict non-escalation, and origin-only/filtered accepted snapshots', async () => {
    const t = convexTest(schema, modules)
    const scope = await seedEntitledScope(t)

    // 1. Kill switch blocks curated_oer_catalog AND all external safeFetch/provider calls (0 egress),
    // returning labelled T2 fallback cleanly.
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
        learningVoidId: scope.learningVoidId,
        blueprintRevisionId: scope.blueprintRevisionId,
        expectedVoidRevision: 1,
        expectedBlueprintRecordRevision: 1,
        query: 'javascript closures and promises',
        idempotencyKey: 'kill-switch-stops-oer-1',
        coverageThreshold: 1,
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

    // 2. Maximum 128-character idempotencyKey settles cleanly via hashed settlement key (never strands in dispatched).
    const maxLenKey = 'k'.repeat(128)
    const maxLenFetcher: FetchLike = async (input) => {
      const url = String(input)
      if (url.startsWith('https://en.wikipedia.org/')) {
        return new Response(JSON.stringify({
          pages: [{ id: 1, key: 'Max_Key_Test', title: 'Max Key Test' }],
        }), { status: 200 })
      }
      throw new Error(`Unexpected URL: ${url}`)
    }
    const maxLenResult = await orchestratePhaseGDiscovery(
      makeActionCtx(t),
      {
        learningVoidId: scope.learningVoidId,
        blueprintRevisionId: scope.blueprintRevisionId,
        expectedVoidRevision: 1,
        expectedBlueprintRecordRevision: 1,
        query: 'nonabelian anyon braiding',
        idempotencyKey: maxLenKey,
        coverageThreshold: 1,
      },
      {
        fetcher: maxLenFetcher,
        safeFetch: async url => makeSafeFetchSuccess(url, 'permitted'),
        nowMs: () => scope.now + 200,
      },
    )
    expect(maxLenResult).toMatchObject({ ok: true, coverageMet: true, stoppedAtStage: 'open_database_wikimedia' })
    const reservationsAfterMaxLen = await t.run(ctx => ctx.db.query('phaseGSearchReservations').collect())
    expect(reservationsAfterMaxLen).toHaveLength(1)
    expect(reservationsAfterMaxLen[0]?.status).toBe('settled_no_charge')

    // 3. Reusing the same idempotencyKey with a DIFFERENT query hits idempotency conflict in
    // reserveAndSealDispatchPermit -> halts immediately WITHOUT escalating to Crossref or Exa Lite!
    const conflictFetcher = vi.fn<FetchLike>()
    const conflictResult = await orchestratePhaseGDiscovery(
      makeActionCtx(t),
      {
        learningVoidId: scope.learningVoidId,
        blueprintRevisionId: scope.blueprintRevisionId,
        expectedVoidRevision: 1,
        expectedBlueprintRecordRevision: 1,
        query: 'nonabelian majorana fermion vortices',
        idempotencyKey: maxLenKey,
        coverageThreshold: 1,
      },
      {
        fetcher: conflictFetcher,
        safeFetch: async url => makeSafeFetchSuccess(url, 'permitted'),
        nowMs: () => scope.now + 300,
      },
    )
    expect(conflictFetcher).not.toHaveBeenCalled()
    expect(conflictResult).toMatchObject({
      ok: false,
      coverageMet: false,
      candidates: [],
      allowLabelledT2Teaching: false,
      t2FallbackNotice: null,
      reason: 'idempotency_conflict',
    })
    expect(conflictResult.traces.some(tr => tr.stage === 'open_database_crossref')).toBe(false)

    // 4. Mid-flight revocation (switching Blueprint to folder_only during publisher safeFetch)
    // fails verifyDiscoveryDeliveryAuthority BEFORE deliverHelp runs and discards all candidates!
    const baseCtx = makeActionCtx(t)
    const mutationCallsBeforeDeliver: unknown[] = []
    const trackedCtx: Pick<ActionCtx, 'auth' | 'runQuery' | 'runMutation'> = {
      ...baseCtx,
      runMutation: (async (ref: Parameters<ActionCtx['runMutation']>[0], ...callArgs: unknown[]) => {
        mutationCallsBeforeDeliver.push(ref)
        return await (baseCtx.runMutation as (...params: unknown[]) => Promise<unknown>)(ref, ...callArgs)
      }) as ActionCtx['runMutation'],
    }
    const midFlightResult = await orchestratePhaseGDiscovery(
      trackedCtx,
      {
        learningVoidId: scope.learningVoidId,
        blueprintRevisionId: scope.blueprintRevisionId,
        expectedVoidRevision: 1,
        expectedBlueprintRecordRevision: 1,
        query: 'nonabelian anyon braiding',
        idempotencyKey: 'mid-flight-revoke-1',
        coverageThreshold: 1,
      },
      {
        fetcher: maxLenFetcher,
        safeFetch: async (url) => {
          await t.run(async (ctx) => {
            await ctx.db.patch(scope.blueprintRevisionId, { sourcePolicy: 'folder_only' })
          })
          return makeSafeFetchSuccess(url, 'permitted')
        },
        nowMs: () => scope.now + 400,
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
    // Only reserve, markPermitDispatched, and settle ran — deliverHelp was NEVER invoked after revocation!
    expect(mutationCallsBeforeDeliver).toHaveLength(3)

    // 5. Production origin-only publicLocator ('https://openstax.org/') across two distinct
    // sourceIdentities satisfies coverageThreshold: 2, while:
    // - raw capability canonicalUrl query tokens are NEVER echoed in returned candidates[].url,
    // - multiple accepted revisions of the SAME sourceIdentityId count as 1 (never double-counted),
    // - purged/unresolved-conflict/tombstoned rows are excluded!
    const tAccepted = convexTest(schema, modules)
    const acceptedScope = await seedEntitledScope(tAccepted)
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
            filename: `OpenStax ${key} rev ${rev}`,
            contentHash: `hash-${key}-${rev}`,
            contentType: 'text/html',
            rightsStatus: overrides.rightsStatus ?? 'permitted',
            conflictStatus: overrides.conflictStatus ?? 'clear',
            ...(overrides.evidencePurgedAt !== undefined ? { evidencePurgedAt: overrides.evidencePurgedAt } : {}),
            createdAt: acceptedScope.now + rev,
          })
        }
      }
      // 4 invalid snapshots that MUST be ignored
      await insertAccepted('tombstoned', { tombstonedAt: acceptedScope.now })
      await insertAccepted('conflicted', { conflictStatus: 'unresolved' })
      await insertAccepted('purged', { evidencePurgedAt: acceptedScope.now })
      await insertAccepted('prohibited', { rightsStatus: 'prohibited' })
      // 1 identity with 3 accepted revisions + raw capability canonicalUrl -> MUST count as ONLY 1 source and hide canonicalUrl!
      await insertAccepted('multi-rev-1', { canonicalUrl: secretCapUrl, extraRevisions: 2 })
      // 2nd distinct identity sharing the same origin-only publicLocator -> brings total to 2!
      await insertAccepted('valid-2')
    })
    const acceptedFetcher = vi.fn<FetchLike>()
    const acceptedSafeFetch = vi.fn<(url: string) => Promise<SafeFetchResult>>()
    // First confirm 2 distinct identities (despite 4 total accepted snapshots) do NOT satisfy coverageThreshold: 3!
    const preparedCtx = await tAccepted.query(internal.learnPhaseGSearch.prepareDiscoveryContext, {
      tokenIdentifier: OWNER.tokenIdentifier,
      learningVoidId: acceptedScope.learningVoidId,
      blueprintRevisionId: acceptedScope.blueprintRevisionId,
      expectedVoidRevision: 1,
      expectedBlueprintRecordRevision: 1,
      nowMs: acceptedScope.now,
    }) as {
      existingAcceptedCandidates: Array<{ id: string, url: string, title: string }>
      existingAcceptedExcludeUrls: string[]
    }
    expect(preparedCtx.existingAcceptedCandidates).toHaveLength(2)
    expect(preparedCtx.existingAcceptedCandidates.map(c => c.url)).toEqual([
      'https://openstax.org/',
      'https://openstax.org/',
    ])
    expect(preparedCtx.existingAcceptedCandidates.find(c => c.title.includes('multi-rev-1'))?.title).toBe('OpenStax multi-rev-1 rev 3')
    expect(JSON.stringify(preparedCtx.existingAcceptedCandidates)).not.toContain('secret-cap-token-999')
    expect(preparedCtx.existingAcceptedExcludeUrls).toContain(secretCapUrl)

    const originOnlyResult = await orchestratePhaseGDiscovery(
      makeActionCtx(tAccepted),
      {
        learningVoidId: acceptedScope.learningVoidId,
        blueprintRevisionId: acceptedScope.blueprintRevisionId,
        expectedVoidRevision: 1,
        expectedBlueprintRecordRevision: 1,
        query: 'calculus fundamentals',
        idempotencyKey: 'origin-only-accepted-1',
        coverageThreshold: 2,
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

  test('normalizes redirected curated OER locators, skips paused free lane at dispatch to Crossref, and enforces post-delivery deadline', async () => {
    // 1. Redirected curated_oer_catalog candidate projects origin-only URL (no redirect path/query token leak).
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

    // 2. Pausing Wikimedia between reserve and dispatch skips cleanly to Crossref instead of halting the waterfall.
    const tSkip = convexTest(schema, modules)
    const scopeSkip = await seedEntitledScope(tSkip)
    const baseCtx = makeActionCtx(tSkip)
    let pausedWikimedia = false
    const pausingCtx = {
      ...baseCtx,
      runMutation: async (ref: unknown, args: Record<string, unknown>) => {
        if (!pausedWikimedia && ref === internal.learnPhaseGSearch.markPermitDispatched) {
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
        learningVoidId: scopeSkip.learningVoidId,
        blueprintRevisionId: scopeSkip.blueprintRevisionId,
        expectedVoidRevision: 1,
        expectedBlueprintRecordRevision: 1,
        query: 'quasigeostrophic baroclinic instability',
        idempotencyKey: 'skip-paused-wikimedia-dispatch-1',
        coverageThreshold: 1,
      },
      {
        searchWikimedia: async () => ({ provider: 'open_database_wikimedia', costMicroUsd: 0, candidates: [] }),
        searchCrossref: async () => ({
          provider: 'open_database_crossref',
          costMicroUsd: 0,
          candidates: [{
            id: 'crossref:1',
            title: 'Topological Vector Spaces',
            url: 'https://example.edu/tvs',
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
        safeFetch: async (url) => makeSafeFetchSuccess(url, 'permitted'),
        nowMs: () => scopeSkip.now,
      },
    )
    expect(skipResult.ok).toBe(true)
    expect(skipResult.stoppedAtStage).toBe('open_database_crossref')
    expect(skipResult.candidates).toHaveLength(1)

    // 3. Advancing clock past 45s during delivery authorization suppresses candidates with run_deadline_exceeded.
    const tLate = convexTest(schema, modules)
    const scopeLate = await seedEntitledScope(tLate)
    let clockNow = scopeLate.now
    const lateBaseCtx = makeActionCtx(tLate)
    const lateCtx = {
      ...lateBaseCtx,
      runQuery: async (ref: unknown, args: Record<string, unknown>) => {
        const res = await lateBaseCtx.runQuery(ref as never, args as never)
        if (getFunctionName(ref as never) === 'learnPhaseGSearch:verifyDiscoveryDeliveryAuthority') {
          clockNow += 46_000
        }
        return res
      },
    }
    const lateResult = await orchestratePhaseGDiscovery(
      lateCtx as never,
      {
        learningVoidId: scopeLate.learningVoidId,
        blueprintRevisionId: scopeLate.blueprintRevisionId,
        expectedVoidRevision: 1,
        expectedBlueprintRecordRevision: 1,
        query: 'calculus derivatives',
        idempotencyKey: 'late-delivery-deadline-1',
        coverageThreshold: 1,
      },
      {
        safeFetch: async (url) => makeSafeFetchSuccess(url, 'permitted'),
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
