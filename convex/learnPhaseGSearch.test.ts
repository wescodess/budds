/// <reference types="vite/client" />
import { convexTest } from 'convex-test'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { api, internal } from './_generated/api'
import type { Doc, Id } from './_generated/dataModel'
import schema from './schema'
import { authorizeExport } from '../tests/fixtures/learn-v2-personal-export'
import { LEARN_PHASE_G_COLLECTIONS, LEARN_PHASE_G_STORAGE_VERSION } from '../shared/learn-phase-g-capabilities'
import {
  computeKeyedQueryFingerprint,
  drainPhaseGReservationsForAccountDeletion,
  hasOpenAssessmentTest,
  isProfileCorrupt,
  PHASE_G_DELETED_OWNER,
  PHASE_G_EXA_LITE_MAX_CHARGE_MICRO_USD,
  PHASE_G_MONTHLY_BUDGET_MICRO_USD,
  PHASE_G_PAID_OWNER_DAILY_LIMIT,
  PHASE_G_PAID_VOID_LIFETIME_LIMIT,
  PHASE_G_PUBLISHER_FETCH_RUN_BUDGET,
  PHASE_G_QUERY_FINGERPRINT_TTL_MS,
  PHASE_G_RESERVATION_TTL_MS,
  projectPhaseGReservationForOwnerExport,
  utcMonthEndMs,
  utcMonthKeyFromTimestamp,
  utcMonthStartMs,
} from './learnPhaseGSearch'
import { seedMeasurementStorage } from '../tests/fixtures/learn-v2-measurement-storage'
import { sourceRightsKey } from './lib/learnPhaseGSourceAuthority'

const phaseGFlags = vi.hoisted(() => ({
  enabled: true,
  paid: true,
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
        sharedPublicSourceCache: phaseGFlags.enabled,
        curatedOerCatalog: phaseGFlags.enabled,
        nominatedUrlDiscovery: phaseGFlags.enabled,
        citationHopDiscovery: phaseGFlags.enabled,
        openDatabaseWikimedia: phaseGFlags.enabled,
        openDatabaseCrossref: phaseGFlags.enabled,
        freeWebSearch: phaseGFlags.enabled,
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

const upsertApprovedProviderProfileRef = internal.learnPhaseGSearch.upsertApprovedProviderProfile
const prepareDiscoveryContextRef = internal.learnPhaseGSearch.prepareDiscoveryContext
const verifyDiscoveryDeliveryAuthorityRef = internal.learnPhaseGSearch.verifyDiscoveryDeliveryAuthority
const commitDiscoveryDeliveryAuthorityRef = internal.learnPhaseGSearch.commitDiscoveryDeliveryAuthority
const reserveAndSealDispatchPermitRef = internal.learnPhaseGSearch.reserveAndSealDispatchPermit
const markPermitDispatchedRef = internal.learnPhaseGSearch.markPermitDispatched
const settleReservationRef = internal.learnPhaseGSearch.settleReservation
const reconcileAmbiguousHoldRef = internal.learnPhaseGSearch.reconcileAmbiguousHold
const cancelUndispatchedReservationRef = internal.learnPhaseGSearch.cancelUndispatchedReservation
const expireUndispatchedReservationsRef = internal.learnPhaseGSearch.expireUndispatchedReservations
const expireUndispatchedReservationsCronRef = internal.learnPhaseGSearch.expireUndispatchedReservationsCron
const setBudgetPeriodStatusRef = internal.learnPhaseGSearch.setBudgetPeriodStatus
const getBudgetLedgerStatusRef = internal.learnPhaseGSearch.getBudgetLedgerStatus
const getOwnerDiscoveryStatusRef = api.learnPhaseGSearch.getOwnerDiscoveryStatus

const OWNER_A = { tokenIdentifier: 'https://auth.example.com|phase-g-owner-a', name: 'Owner A' }
const OWNER_B = { tokenIdentifier: 'https://auth.example.com|phase-g-owner-b', name: 'Owner B' }
const TEST_EXA_ACCOUNT = 'exa-approved-acct'

function hexHash(seed: string): string {
  const repeated = seed.replace(/[^a-f0-9]/gu, 'a').padEnd(64, '0').slice(0, 64)
  return `sha256:${repeated}`
}

function keyedFingerprint(seed: string): string {
  const repeated = seed.replace(/[^a-f0-9]/gu, 'b').padEnd(64, '0').slice(0, 64)
  return `hmac-sha256:${repeated}`
}

async function seedApprovedProfiles(
  t: TestConvex,
  options: {
    now?: number
    monthKeys?: string[]
    exaAccountKey?: string
    exaWindowKey?: string
    exaWindowStartsAt?: number
    exaWindowEndsAt?: number
    exaCostHeadroomMicroUsd?: number
    exaMaxRequests?: number
    exaMaxSpendMicroUsd?: number
    exaVerifiedNoChargeStatuses?: number[]
  } = {},
) {
  const now = options.now ?? Date.UTC(2026, 11, 5, 12, 0, 0)
  const months = options.monthKeys ?? [utcMonthKeyFromTimestamp(now)]
  for (const monthKey of months) {
    const start = utcMonthStartMs(monthKey)
    const end = utcMonthEndMs(monthKey)
    await t.mutation(upsertApprovedProviderProfileRef, {
      provider: 'web_exa_lite',
      providerAccountKey: options.exaAccountKey ?? TEST_EXA_ACCOUNT,
      profileVersion: `exa-${monthKey}-v1`,
      approvalStatus: 'approved',
      approvedBy: 'owner-operator',
      billingMode: 'paid',
      windowKind: options.exaWindowKey ? 'billing_cycle' : 'utc_month',
      windowStartsAt: options.exaWindowStartsAt ?? start,
      windowEndsAt: options.exaWindowEndsAt ?? end,
      providerWindowKey: options.exaWindowKey ?? monthKey,
      maxRequestsPerWindow: options.exaMaxRequests ?? 10_000,
      maxSpendMicroUsdPerWindow: options.exaMaxSpendMicroUsd ?? PHASE_G_MONTHLY_BUDGET_MICRO_USD,
      maxChargeMicroUsdPerRequest: PHASE_G_EXA_LITE_MAX_CHARGE_MICRO_USD,
      costHeadroomMicroUsd: options.exaCostHeadroomMicroUsd ?? 0,
      maxConcurrentDispatches: 1,
      rateLimitRequests: 10,
      rateLimitWindowMs: 60_000,
      requireDispatchLease: true,
      ...(options.exaVerifiedNoChargeStatuses ? { verifiedNoChargeHttpStatuses: options.exaVerifiedNoChargeStatuses } : {}),
      enabled: true,
      nowMs: now,
    })
    const freeProviders: Array<{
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
    for (const entry of freeProviders) {
      await t.mutation(upsertApprovedProviderProfileRef, {
        provider: entry.provider,
        providerAccountKey: 'keyless-approved',
        profileVersion: `${entry.provider}-${monthKey}-v1`,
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
        maxConcurrentDispatches: entry.maxConcurrent,
        rateLimitRequests: entry.rateReqs,
        rateLimitWindowMs: entry.rateWindowMs,
        requireDispatchLease: false,
        enabled: true,
        nowMs: now,
      })
    }
  }
}

async function seedEntitledOwnerAndVoid(
  t: TestConvex,
  identity: { tokenIdentifier: string, name: string },
  options: {
    entitled?: boolean
    sourcePolicy?: 'folder_only' | 'folder_plus_web' | 'web_only'
    voidStatus?: 'sourcing' | 'archived'
    blueprintStatus?: 'draft' | 'source_review' | 'accepted'
    now?: number
    seedProfiles?: boolean
    title?: string
  } = {},
) {
  const now = options.now ?? Date.UTC(2026, 11, 5, 12, 0, 0)
  if (options.seedProfiles !== false && phaseGFlags.enabled) {
    await seedApprovedProfiles(t, { now })
  }
  return await t.run(async (ctx) => {
    const existingUser = await ctx.db
      .query('users')
      .withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', identity.tokenIdentifier))
      .unique()
    const userDocId = existingUser
      ? existingUser._id
      : await ctx.db.insert('users', {
          tokenIdentifier: identity.tokenIdentifier,
          name: identity.name,
          ...(options.entitled !== false
            ? { learnV2Entitlement: { enabled: true, updatedAt: now } }
            : {}),
        })
    const folderId = await ctx.db.insert('folders', {
      userId: identity.tokenIdentifier,
      name: `${identity.name} Folder`,
      documentCount: 0,
    })
    const learningVoidId = await ctx.db.insert('learningVoids', {
      userId: identity.tokenIdentifier,
      folderId,
      title: options.title ?? `${identity.name} Void`,
      status: options.voidStatus ?? 'sourcing',
      revision: 1,
      createdAt: now,
      updatedAt: now,
    })
    const blueprintId = await ctx.db.insert('learnBlueprints', {
      userId: identity.tokenIdentifier,
      learningVoidId,
      revision: 1,
      createdAt: now,
    })
    const blueprintRevisionId = await ctx.db.insert('learnBlueprintRevisions', {
      userId: identity.tokenIdentifier,
      blueprintId,
      learningVoidId,
      revision: 1,
      recordRevision: 1,
      status: options.blueprintStatus ?? 'source_review',
      sourcePolicy: options.sourcePolicy ?? 'folder_plus_web',
      createdAt: now,
      updatedAt: now,
    })
    return {
      userDocId,
      folderId,
      learningVoidId,
      blueprintId,
      blueprintRevisionId,
      scope: {
        learningVoidId,
        blueprintRevisionId,
        expectedVoidRevision: 1,
        expectedBlueprintRecordRevision: 1,
      },
    }
  })
}

beforeEach(() => {
  phaseGFlags.paid = true
  phaseGFlags.enabled = true
  vi.stubEnv('LEARN_V2_ENABLED', 'true')
  vi.stubEnv('NUXT_BETTER_AUTH_SECRET', 'synthetic-phase-g-export-secret')
})

afterEach(() => {
  phaseGFlags.enabled = true
  vi.unstubAllEnvs()
})

describe('Phase G Transactional USD 25/mo Shared Reservation Ledger (#482, ADR-0014)', () => {
  test('ships enabled for M1 closed beta and incurs ZERO reads/writes when HAS_PHASE_G_CAPABILITIES === false (#642 parity)', async () => {
    expect(phaseGFlags.actualHasPhaseG).toBe(true)
    phaseGFlags.enabled = false

    const t = convexTest(schema, modules)
    const { scope } = await seedEntitledOwnerAndVoid(t, OWNER_A)
    const owner = t.withIdentity(OWNER_A)

    const reserved = await t.mutation(reserveAndSealDispatchPermitRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      ...scope,
      provider: 'web_exa_lite',
      idempotencyKeyHash: hexHash('1111'),
      requestFingerprint: hexHash('2222'),
      queryFingerprint: keyedFingerprint('3333'),
    })
    expect(reserved).toMatchObject({
      kind: 'denied',
      reason: 'phase_g_disabled',
      allowLabelledT2Teaching: true,
      fallbackTier: 'T2',
      fallbackLabel: 'not source-checked',
      canAwardMastery: false,
    })

    const status = await t.query(getBudgetLedgerStatusRef, { productMonthKey: '2026-12' })
    expect(status).toMatchObject({
      enabled: false,
      allowLabelledT2Teaching: true,
      fallbackTier: 'T2',
    })

    const ownerStatus = await owner.query(getOwnerDiscoveryStatusRef, {})
    expect(ownerStatus).toMatchObject({
      enabled: false,
      recentReservations: [],
      allowLabelledT2Teaching: true,
    })

    // Scheduled expiry cron short-circuits with literally 0 DB queries and 0 reads when capability is off.
    const expiryWithCost = await t.mutation(async (ctx) => {
      const result = await ctx.runMutation(expireUndispatchedReservationsCronRef, {})
      const metrics = await ctx.meta.getTransactionMetrics()
      return { result, queries: metrics.databaseQueries.used, rows: metrics.documentsRead.used }
    })
    expect(expiryWithCost).toEqual({
      result: { released: 0, hasMore: false },
      queries: 0,
      rows: 0,
    })

    // Zero documents inserted across all 4 Phase G tables!
    const counts = await t.run(async ctx => ({
      periods: (await ctx.db.query('phaseGSearchBudgetPeriods').collect()).length,
      windows: (await ctx.db.query('phaseGSearchProviderWindows').collect()).length,
      reservations: (await ctx.db.query('phaseGSearchReservations').collect()).length,
      counters: (await ctx.db.query('phaseGSearchLaneCounters').collect()).length,
    }))
    expect(counts).toEqual({ periods: 0, windows: 0, reservations: 0, counters: 0 })
  })

  test('concurrent requests competing for the last 4,000 micro-USD admit at most ONE and preserve T2 fallback', async () => {
    const t = convexTest(schema, modules)
    const now = Date.UTC(2026, 11, 5, 12, 0, 0)
    const { scope: scopeA } = await seedEntitledOwnerAndVoid(t, OWNER_A, { now })
    const { scope: scopeB } = await seedEntitledOwnerAndVoid(t, OWNER_B, { now })

    // Pre-fill 2026-12 so exactly 4,000 micro-USD remains under the $25.00 ceiling.
    await t.run(async (ctx) => {
      await ctx.db.insert('phaseGSearchBudgetPeriods', {
        storageVersion: 'learn-v2.phase-g-storage.v1',
        productMonthKey: '2026-12',
        ceilingMicroUsd: PHASE_G_MONTHLY_BUDGET_MICRO_USD,
        reservedMicroUsd: 0,
        consumedMicroUsd: PHASE_G_MONTHLY_BUDGET_MICRO_USD - PHASE_G_EXA_LITE_MAX_CHARGE_MICRO_USD,
        unresolvedHoldCount: 0,
        ledgerStatus: 'active',
        revision: 1,
        createdAt: now,
        updatedAt: now,
      })
    })

    const [first, second] = await Promise.all([
      t.mutation(reserveAndSealDispatchPermitRef, {
        tokenIdentifier: OWNER_A.tokenIdentifier,
        ...scopeA,
        provider: 'web_exa_lite',
        idempotencyKeyHash: hexHash('aaaa1'),
        requestFingerprint: hexHash('bbbb1'),
        queryFingerprint: keyedFingerprint('cccc1'),
        nowMs: now,
      }),
      t.mutation(reserveAndSealDispatchPermitRef, {
        tokenIdentifier: OWNER_B.tokenIdentifier,
        ...scopeB,
        provider: 'web_exa_lite',
        idempotencyKeyHash: hexHash('aaaa2'),
        requestFingerprint: hexHash('bbbb2'),
        queryFingerprint: keyedFingerprint('cccc2'),
        nowMs: now,
      }),
    ]) as Array<Record<string, unknown>>

    const outcomes = [first, second]
    const admitted = outcomes.filter(item => item.kind === 'admitted')
    const denied = outcomes.filter(item => item.kind === 'denied')
    expect(admitted).toHaveLength(1)
    expect(denied).toHaveLength(1)
    expect(denied[0]).toMatchObject({
      kind: 'denied',
      reason: 'monthly_budget_exhausted',
      allowLabelledT2Teaching: true,
      fallbackTier: 'T2',
      fallbackLabel: 'not source-checked',
      canAwardMastery: false,
    })

    const period = await t.run(async ctx => await ctx.db
      .query('phaseGSearchBudgetPeriods')
      .withIndex('by_productMonthKey', q => q.eq('productMonthKey', '2026-12'))
      .unique())
    expect(period?.reservedMicroUsd).toBe(PHASE_G_EXA_LITE_MAX_CHARGE_MICRO_USD)
    expect((period?.reservedMicroUsd ?? 0) + (period?.consumedMicroUsd ?? 0)).toBe(PHASE_G_MONTHLY_BUDGET_MICRO_USD)
  })

  test('seals single-use dispatch permits, handles lost dispatch ack, and keeps duplicate settlement strictly idempotent', async () => {
    const t = convexTest(schema, modules)
    const now = Date.UTC(2026, 11, 6, 10, 0, 0)
    const { scope: scopeA } = await seedEntitledOwnerAndVoid(t, OWNER_A, { now })

    const admitted = await t.mutation(reserveAndSealDispatchPermitRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      ...scopeA,
      provider: 'web_exa_lite',
      idempotencyKeyHash: hexHash('d001'),
      requestFingerprint: hexHash('f001'),
      queryFingerprint: keyedFingerprint('e001'),
      nowMs: now,
    }) as { kind: string, reservationId: Id<'phaseGSearchReservations'>, permitToken: string, revision: number }
    expect(admitted.kind).toBe('admitted')

    // Raw permit token is NEVER persisted in the database.
    const storedBefore = await t.run(async ctx => await ctx.db.get(admitted.reservationId))
    expect(JSON.stringify(storedBefore)).not.toContain(admitted.permitToken)

    // First permit consumption authorizes dispatch.
    const dispatched = await t.mutation(markPermitDispatchedRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      reservationId: admitted.reservationId,
      permitToken: admitted.permitToken,
      expectedRevision: admitted.revision,
      nowMs: now + 100,
    }) as Record<string, unknown>
    expect(dispatched).toMatchObject({ kind: 'dispatched', heldMicroUsd: 4_000 })

    // Replaying the single-use permit cannot authorize a second egress!
    const replayDispatch = await t.mutation(markPermitDispatchedRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      reservationId: admitted.reservationId,
      permitToken: admitted.permitToken,
      expectedRevision: admitted.revision,
      nowMs: now + 200,
    }) as Record<string, unknown>
    expect(replayDispatch).toMatchObject({ kind: 'already_dispatched' })

    // First settlement conservatively debits the full 4,000 micro-USD hold against
    // the $25 ceiling even when Exa reports a 3,200 micro-USD estimate (#482 Item 3).
    const settled = await t.mutation(settleReservationRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      reservationId: admitted.reservationId,
      permitToken: admitted.permitToken,
      settlementIdempotencyKey: 'settle-req-1',
      outcome: 'charged',
      actualChargeMicroUsd: 3_200,
      providerRequestId: 'exa-req-secret-id',
      resultCount: 4,
      nowMs: now + 500,
    }) as Record<string, unknown>
    expect(settled).toMatchObject({
      kind: 'settled',
      status: 'settled_charged',
      heldMicroUsd: 0,
      settledMicroUsd: 4_000,
    })

    // Duplicate settlement (same key AND different key) is strictly idempotent with zero double-charge.
    const dupSameKey = await t.mutation(settleReservationRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      reservationId: admitted.reservationId,
      permitToken: admitted.permitToken,
      settlementIdempotencyKey: 'settle-req-1',
      outcome: 'charged',
      actualChargeMicroUsd: 3_200,
      nowMs: now + 600,
    }) as Record<string, unknown>
    expect(dupSameKey).toMatchObject({ kind: 'replayed', settledMicroUsd: 4_000, providerAccountKey: expect.any(String) })

    const dupNewKey = await t.mutation(settleReservationRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      reservationId: admitted.reservationId,
      permitToken: admitted.permitToken,
      settlementIdempotencyKey: 'settle-req-1-retry',
      outcome: 'charged',
      actualChargeMicroUsd: 3_200,
      nowMs: now + 700,
    }) as Record<string, unknown>
    expect(dupNewKey).toMatchObject({ kind: 'already_settled', settledMicroUsd: 4_000 })

    // Conflicting payload on same settlement idempotency key is rejected.
    await expect(t.mutation(settleReservationRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      reservationId: admitted.reservationId,
      permitToken: admitted.permitToken,
      settlementIdempotencyKey: 'settle-req-1',
      outcome: 'definitive_no_charge',
      nowMs: now + 800,
    })).rejects.toThrow(/different outcome/u)

    const status = await t.query(getBudgetLedgerStatusRef, { productMonthKey: '2026-12' }) as Record<string, unknown>
    expect(status).toMatchObject({
      reservedMicroUsd: 0,
      consumedMicroUsd: 4_000,
      availableMicroUsd: PHASE_G_MONTHLY_BUDGET_MICRO_USD - 4_000,
    })

    // Also test lost dispatch ack: settle directly from `permit_sealed` using valid permitToken.
    const lostAck = await t.mutation(reserveAndSealDispatchPermitRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      ...scopeA,
      provider: 'web_exa_lite',
      idempotencyKeyHash: hexHash('d002'),
      requestFingerprint: hexHash('f002'),
      queryFingerprint: keyedFingerprint('e002'),
      nowMs: now + 1_000,
    }) as { reservationId: Id<'phaseGSearchReservations'>, permitToken: string }

    const settledLostAck = await t.mutation(settleReservationRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      reservationId: lostAck.reservationId,
      permitToken: lostAck.permitToken,
      settlementIdempotencyKey: 'settle-lost-ack',
      outcome: 'charged',
      actualChargeMicroUsd: 4_000,
      resultCount: 2,
      nowMs: now + 1_200,
    }) as Record<string, unknown>
    expect(settledLostAck).toMatchObject({ kind: 'settled', settledMicroUsd: 4_000 })
  })

  test('definitive_no_charge releases hold while ambiguous_timeout and malformed_reply retain full 4,000 micro-USD hold', async () => {
    const t = convexTest(schema, modules)
    const now = Date.UTC(2026, 11, 7, 10, 0, 0)
    const { scope: scopeA1 } = await seedEntitledOwnerAndVoid(t, OWNER_A, { now })
    const { scope: scopeA2 } = await seedEntitledOwnerAndVoid(t, OWNER_A, { now })

    // 1. Definitive no-charge releases hold back to 0.
    const noCharge = await t.mutation(reserveAndSealDispatchPermitRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      ...scopeA1,
      provider: 'web_exa_lite',
      idempotencyKeyHash: hexHash('1001'),
      requestFingerprint: hexHash('2001'),
      queryFingerprint: keyedFingerprint('3001'),
      nowMs: now,
    }) as { reservationId: Id<'phaseGSearchReservations'>, permitToken: string, revision: number }
    await t.mutation(markPermitDispatchedRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      reservationId: noCharge.reservationId,
      permitToken: noCharge.permitToken,
      expectedRevision: noCharge.revision,
      nowMs: now + 10,
    })
    const noChargeSettled = await t.mutation(settleReservationRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      reservationId: noCharge.reservationId,
      permitToken: noCharge.permitToken,
      settlementIdempotencyKey: 'settle-no-charge',
      outcome: 'definitive_no_charge',
      outcomeCode: 'provider_rate_limited',
      nowMs: now + 20,
    }) as Record<string, unknown>
    expect(noChargeSettled).toMatchObject({ status: 'settled_no_charge', heldMicroUsd: 0, settledMicroUsd: 0 })

    // 2. Ambiguous timeout retains full 4,000 micro-USD hold.
    const timeoutRes = await t.mutation(reserveAndSealDispatchPermitRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      ...scopeA1,
      provider: 'web_exa_lite',
      idempotencyKeyHash: hexHash('1002'),
      requestFingerprint: hexHash('2002'),
      queryFingerprint: keyedFingerprint('3002'),
      nowMs: now + 30,
    }) as { reservationId: Id<'phaseGSearchReservations'>, permitToken: string, revision: number }
    await t.mutation(markPermitDispatchedRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      reservationId: timeoutRes.reservationId,
      permitToken: timeoutRes.permitToken,
      expectedRevision: timeoutRes.revision,
      nowMs: now + 40,
    })
    const timeoutSettled = await t.mutation(settleReservationRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      reservationId: timeoutRes.reservationId,
      permitToken: timeoutRes.permitToken,
      settlementIdempotencyKey: 'settle-timeout',
      outcome: 'ambiguous_timeout',
      outcomeCode: 'provider_timeout',
      nowMs: now + 50,
    }) as Record<string, unknown>
    expect(timeoutSettled).toMatchObject({
      kind: 'held_for_reconciliation',
      status: 'ambiguous_hold',
      heldMicroUsd: 4_000,
      reconciliationRequired: true,
      allowLabelledT2Teaching: true,
    })

    // 3. Empty/malformed reply also retains full 4,000 micro-USD hold.
    const malformedRes = await t.mutation(reserveAndSealDispatchPermitRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      ...scopeA2,
      provider: 'web_exa_lite',
      idempotencyKeyHash: hexHash('1003'),
      requestFingerprint: hexHash('2003'),
      queryFingerprint: keyedFingerprint('3003'),
      nowMs: now + 60,
    }) as { reservationId: Id<'phaseGSearchReservations'>, permitToken: string, revision: number }
    await t.mutation(markPermitDispatchedRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      reservationId: malformedRes.reservationId,
      permitToken: malformedRes.permitToken,
      expectedRevision: malformedRes.revision,
      nowMs: now + 70,
    })
    const malformedSettled = await t.mutation(settleReservationRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      reservationId: malformedRes.reservationId,
      permitToken: malformedRes.permitToken,
      settlementIdempotencyKey: 'settle-malformed',
      outcome: 'malformed_reply',
      outcomeCode: 'provider_response_empty',
      nowMs: now + 80,
    }) as Record<string, unknown>
    expect(malformedSettled).toMatchObject({
      kind: 'held_for_reconciliation',
      status: 'ambiguous_hold',
      heldMicroUsd: 4_000,
      reconciliationRequired: true,
      allowLabelledT2Teaching: true,
    })

    // Expiry, cancellation, AND subsequent settleReservation calls with a new key
    // MUST NOT release ambiguous holds! Only reconcileAmbiguousHold may resolve them.
    const bypassAttempt = await t.mutation(settleReservationRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      reservationId: timeoutRes.reservationId,
      permitToken: timeoutRes.permitToken,
      settlementIdempotencyKey: 'bypass-ambiguous-hold',
      outcome: 'definitive_no_charge',
      nowMs: now + 90,
    }) as Record<string, unknown>
    expect(bypassAttempt).toMatchObject({
      kind: 'already_held_for_reconciliation',
      status: 'ambiguous_hold',
      heldMicroUsd: 4_000,
      reconciliationRequired: true,
    })

    // Dispatched definitive_no_charge must still consume 1 request in providerWindow (#482 Item 5).
    const exaWindow = await t.run(async ctx => await ctx.db
      .query('phaseGSearchProviderWindows')
      .withIndex('by_provider_and_providerAccountKey_and_providerWindowKey', q => q
        .eq('provider', 'web_exa_lite')
        .eq('providerAccountKey', TEST_EXA_ACCOUNT)
        .eq('providerWindowKey', '2026-12'))
      .unique())
    expect(exaWindow?.consumedRequests).toBe(1)

    await expect(t.mutation(cancelUndispatchedReservationRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      reservationId: timeoutRes.reservationId,
      permitToken: timeoutRes.permitToken,
      nowMs: now + PHASE_G_RESERVATION_TTL_MS + 10_000,
    })).rejects.toThrow(/cannot be cancelled/u)

    const sweep = await t.mutation(expireUndispatchedReservationsRef, {
      nowMs: now + PHASE_G_RESERVATION_TTL_MS + 10_000,
    }) as { released: number }
    expect(sweep.released).toBe(0)

    const status = await t.query(getBudgetLedgerStatusRef, { productMonthKey: '2026-12' }) as Record<string, unknown>
    expect(status).toMatchObject({
      reservedMicroUsd: 8_000,
      consumedMicroUsd: 0,
      unresolvedHoldCount: 2,
      availableMicroUsd: PHASE_G_MONTHLY_BUDGET_MICRO_USD - 8_000,
    })
  })

  test('expiry and cancellation release ONLY undispatched reservations', async () => {
    const t = convexTest(schema, modules)
    const now = Date.UTC(2026, 11, 8, 10, 0, 0)
    const { scope: scopeA1 } = await seedEntitledOwnerAndVoid(t, OWNER_A, { now })
    const { scope: scopeA2 } = await seedEntitledOwnerAndVoid(t, OWNER_A, { now })

    const cancelledRes = await t.mutation(reserveAndSealDispatchPermitRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      ...scopeA1,
      provider: 'web_exa_lite',
      idempotencyKeyHash: hexHash('5001'),
      requestFingerprint: hexHash('6001'),
      queryFingerprint: keyedFingerprint('7001'),
      nowMs: now,
    }) as { reservationId: Id<'phaseGSearchReservations'>, permitToken: string }

    const expiredRes = await t.mutation(reserveAndSealDispatchPermitRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      ...scopeA1,
      provider: 'web_exa_lite',
      idempotencyKeyHash: hexHash('5002'),
      requestFingerprint: hexHash('6002'),
      queryFingerprint: keyedFingerprint('7002'),
      nowMs: now,
    }) as { reservationId: Id<'phaseGSearchReservations'>, permitToken: string }

    const dispatchedRes = await t.mutation(reserveAndSealDispatchPermitRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      ...scopeA2,
      provider: 'web_exa_lite',
      idempotencyKeyHash: hexHash('5003'),
      requestFingerprint: hexHash('6003'),
      queryFingerprint: keyedFingerprint('7003'),
      nowMs: now,
    }) as { reservationId: Id<'phaseGSearchReservations'>, permitToken: string, revision: number }

    await t.mutation(markPermitDispatchedRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      reservationId: dispatchedRes.reservationId,
      permitToken: dispatchedRes.permitToken,
      expectedRevision: dispatchedRes.revision,
      nowMs: now + 100,
    })

    // Cancel first undispatched reservation.
    const cancelResult = await t.mutation(cancelUndispatchedReservationRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      reservationId: cancelledRes.reservationId,
      permitToken: cancelledRes.permitToken,
      nowMs: now + 200,
    }) as Record<string, unknown>
    expect(cancelResult).toMatchObject({ kind: 'released', status: 'released_undispatched', heldMicroUsd: 0 })

    // Sweep after TTL: releases expiredRes, leaves dispatchedRes untouched!
    const sweep = await t.mutation(expireUndispatchedReservationsRef, {
      nowMs: now + PHASE_G_RESERVATION_TTL_MS + 1,
    }) as { released: number }
    expect(sweep.released).toBe(1)

    const [expiredDoc, dispatchedDoc, status] = await Promise.all([
      t.run(async ctx => await ctx.db.get(expiredRes.reservationId)),
      t.run(async ctx => await ctx.db.get(dispatchedRes.reservationId)),
      t.query(getBudgetLedgerStatusRef, { productMonthKey: '2026-12' }),
    ])
    expect(expiredDoc?.status).toBe('released_undispatched')
    expect(dispatchedDoc?.status).toBe('dispatched')
    expect(dispatchedDoc?.heldMicroUsd).toBe(4_000)
    expect(status).toMatchObject({ reservedMicroUsd: 4_000 })
  })

  test('prior-month rollover preserves unresolved exposure across both UTC months and spanning provider window until reconciled', async () => {
    const t = convexTest(schema, modules)
    const novTime = Date.UTC(2026, 10, 30, 23, 55, 0) // 2026-11-30
    const decTime = Date.UTC(2026, 11, 2, 12, 0, 0) // 2026-12-02
    const windowStartsAt = Date.UTC(2026, 10, 15, 0, 0, 0) // 2026-11-15
    const windowEndsAt = Date.UTC(2026, 11, 15, 0, 0, 0) // 2026-12-15
    const windowKey = '2026-11-15_2026-12-15'
    const { scope: scopeA } = await seedEntitledOwnerAndVoid(t, OWNER_A, { now: novTime, seedProfiles: false })
    const { scope: scopeB } = await seedEntitledOwnerAndVoid(t, OWNER_B, { now: novTime, seedProfiles: false })
    await seedApprovedProfiles(t, {
      now: novTime,
      exaWindowKey: windowKey,
      exaWindowStartsAt: windowStartsAt,
      exaWindowEndsAt: windowEndsAt,
    })

    // Create an ambiguous hold in November on a provider window spanning into December.
    const novRes = await t.mutation(reserveAndSealDispatchPermitRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      ...scopeA,
      provider: 'web_exa_lite',
      idempotencyKeyHash: hexHash('8001'),
      requestFingerprint: hexHash('8002'),
      queryFingerprint: keyedFingerprint('8003'),
      nowMs: novTime,
    }) as { reservationId: Id<'phaseGSearchReservations'>, permitToken: string, revision: number }

    await t.mutation(markPermitDispatchedRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      reservationId: novRes.reservationId,
      permitToken: novRes.permitToken,
      expectedRevision: novRes.revision,
      nowMs: novTime + 100,
    })
    await t.mutation(settleReservationRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      reservationId: novRes.reservationId,
      permitToken: novRes.permitToken,
      settlementIdempotencyKey: 'nov-timeout',
      outcome: 'ambiguous_timeout',
      nowMs: novTime + 500,
    })

    // December now has $24.996 already consumed; the $0.004 carryover hold from November
    // MUST block an extra $0.004 admission in December because the spanning window can still charge!
    await t.run(async (ctx) => {
      await ctx.db.insert('phaseGSearchBudgetPeriods', {
        storageVersion: 'learn-v2.phase-g-storage.v1',
        productMonthKey: '2026-12',
        ceilingMicroUsd: PHASE_G_MONTHLY_BUDGET_MICRO_USD,
        reservedMicroUsd: 0,
        consumedMicroUsd: PHASE_G_MONTHLY_BUDGET_MICRO_USD - PHASE_G_EXA_LITE_MAX_CHARGE_MICRO_USD,
        unresolvedHoldCount: 0,
        ledgerStatus: 'active',
        revision: 1,
        createdAt: decTime,
        updatedAt: decTime,
      })
    })

    const decBlocked = await t.mutation(reserveAndSealDispatchPermitRef, {
      tokenIdentifier: OWNER_B.tokenIdentifier,
      ...scopeB,
      provider: 'web_exa_lite',
      idempotencyKeyHash: hexHash('9001'),
      requestFingerprint: hexHash('9002'),
      queryFingerprint: keyedFingerprint('9003'),
      nowMs: decTime,
    }) as Record<string, unknown>
    expect(decBlocked).toMatchObject({
      kind: 'denied',
      reason: 'monthly_budget_exhausted',
      allowLabelledT2Teaching: true,
    })

    const [novStatus, decStatus] = await Promise.all([
      t.query(getBudgetLedgerStatusRef, { productMonthKey: '2026-11' }),
      t.query(getBudgetLedgerStatusRef, { productMonthKey: '2026-12' }),
    ])
    expect(novStatus).toMatchObject({ reservedMicroUsd: 4_000, unresolvedHoldCount: 1 })
    expect(decStatus).toMatchObject({ carryoverMicroUsd: 4_000, carryoverCount: 1, availableMicroUsd: 0 })

    // Reconciling with mismatched month/window MUST fail closed!
    await expect(t.mutation(reconcileAmbiguousHoldRef, {
      reservationId: novRes.reservationId,
      reconciliationIdempotencyKey: 'bad-reconcile',
      billingEvidenceId: 'exa-ev-bad-reconcile',
      provider: 'web_exa_lite',
      providerAccountKey: TEST_EXA_ACCOUNT,
      providerWindowKey: windowKey,
      productMonthKey: '2026-12', // wrong original UTC month!
      confirmedChargeMicroUsd: 0,
      evidenceSource: 'provider_invoice',
      observedIntervalStartAt: novTime,
      observedIntervalEndAt: novTime + 1_000,
      nowMs: decTime + 1_000,
    })).rejects.toThrow(/does not match/u)

    // Reconciling against the ORIGINAL provider, window, and UTC month succeeds and releases carryover!
    const reconciled = await t.mutation(reconcileAmbiguousHoldRef, {
      reservationId: novRes.reservationId,
      reconciliationIdempotencyKey: 'good-reconcile',
      billingEvidenceId: 'exa-ev-good-reconcile',
      provider: 'web_exa_lite',
      providerAccountKey: TEST_EXA_ACCOUNT,
      providerWindowKey: windowKey,
      productMonthKey: '2026-11',
      confirmedChargeMicroUsd: 0,
      evidenceSource: 'provider_billing_api',
      observedIntervalStartAt: novTime,
      observedIntervalEndAt: novTime + 1_000,
      nowMs: decTime + 2_000,
    }) as Record<string, unknown>
    expect(reconciled).toMatchObject({ kind: 'reconciled', status: 'settled_no_charge', heldMicroUsd: 0 })

    const decAfter = await t.query(getBudgetLedgerStatusRef, { productMonthKey: '2026-12' })
    expect(decAfter).toMatchObject({ carryoverMicroUsd: 0, availableMicroUsd: 4_000 })
  })

  test('zero-dollar routes record payload-free counters without charging $25 ceiling and fail closed when ledger is paused', async () => {
    const t = convexTest(schema, modules)
    const now = Date.UTC(2026, 11, 8, 12, 0, 0)
    const { scope: scopeA } = await seedEntitledOwnerAndVoid(t, OWNER_A, { now })

    const wikiAdmitted = await t.mutation(reserveAndSealDispatchPermitRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      ...scopeA,
      provider: 'open_database_wikimedia',
      idempotencyKeyHash: hexHash('a101'),
      requestFingerprint: hexHash('a102'),
      queryFingerprint: keyedFingerprint('a103'),
      nowMs: now,
    }) as { kind: string, reservationId: Id<'phaseGSearchReservations'>, permitToken: string, maxChargeMicroUsd: number }
    expect(wikiAdmitted.kind).toBe('admitted')
    expect(wikiAdmitted.maxChargeMicroUsd).toBe(0)

    await t.mutation(settleReservationRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      reservationId: wikiAdmitted.reservationId,
      permitToken: wikiAdmitted.permitToken,
      settlementIdempotencyKey: 'wiki-settle-1',
      outcome: 'charged',
      actualChargeMicroUsd: 0,
      resultCount: 3,
      nowMs: now + 50,
    })

    const budgetBeforePause = await t.query(getBudgetLedgerStatusRef, { productMonthKey: '2026-12' })
    expect(budgetBeforePause).toMatchObject({
      reservedMicroUsd: 0,
      consumedMicroUsd: 0,
      availableMicroUsd: PHASE_G_MONTHLY_BUDGET_MICRO_USD,
    })

    const counter = await t.run(async ctx => await ctx.db
      .query('phaseGSearchLaneCounters')
      .withIndex('by_productMonthKey_and_lane', q => q
        .eq('productMonthKey', '2026-12')
        .eq('lane', 'open_database_wikimedia'))
      .unique())
    expect(counter).toMatchObject({ attemptCount: 1, hitCount: 1, totalChargedMicroUsd: 0 })

    // Pause ledger: even $0 routes (OER, Wikimedia, Crossref) MUST fail closed while allowing T2!
    await t.mutation(setBudgetPeriodStatusRef, {
      productMonthKey: '2026-12',
      ledgerStatus: 'paused',
      pauseReason: 'operator_maintenance',
      nowMs: now + 100,
    })

    for (const provider of ['curated_oer_catalog', 'open_database_wikimedia', 'open_database_crossref', 'web_exa_lite'] as const) {
      const denied = await t.mutation(reserveAndSealDispatchPermitRef, {
        tokenIdentifier: OWNER_A.tokenIdentifier,
        ...scopeA,
        provider,
        idempotencyKeyHash: hexHash(`b${provider.length}`),
        requestFingerprint: hexHash(`c${provider.length}`),
        queryFingerprint: keyedFingerprint(`d${provider.length}`),
        nowMs: now + 200,
      })
      expect(denied).toMatchObject({
        kind: 'denied',
        reason: 'ledger_paused',
        allowLabelledT2Teaching: true,
        fallbackTier: 'T2',
      })
    }
  })

  test('account deletion releases unused holds, strips owner link & fingerprints from unresolved holds, preserves aggregate hold, and owner export excludes provider/account details', async () => {
    const t = convexTest(schema, modules)
    const now = Date.UTC(2026, 11, 9, 10, 0, 0)
    const { scope: scopeA } = await seedEntitledOwnerAndVoid(t, OWNER_A, { now })

    // Unused reservation (should be released + deleted on account deletion)
    const unused = await t.mutation(reserveAndSealDispatchPermitRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      ...scopeA,
      provider: 'web_exa_lite',
      idempotencyKeyHash: hexHash('e101'),
      requestFingerprint: hexHash('e102'),
      queryFingerprint: keyedFingerprint('e103'),
      nowMs: now,
    }) as { reservationId: Id<'phaseGSearchReservations'>, permitToken: string }

    // Seed an approved profile for the alternate Exa account key too.
    await seedApprovedProfiles(t, { now, exaAccountKey: 'exa-prod-acct-7' })
    // Unresolved ambiguous billing hold (must survive anonymized with aggregate dollar hold intact!)
    const unresolved = await t.mutation(reserveAndSealDispatchPermitRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      ...scopeA,
      provider: 'web_exa_lite',
      providerAccountKey: 'exa-prod-acct-7',
      idempotencyKeyHash: hexHash('f101'),
      requestFingerprint: hexHash('f102'),
      queryFingerprint: keyedFingerprint('f103'),
      nowMs: now + 10,
    }) as { reservationId: Id<'phaseGSearchReservations'>, permitToken: string, revision: number }

    await t.mutation(markPermitDispatchedRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      reservationId: unresolved.reservationId,
      permitToken: unresolved.permitToken,
      expectedRevision: unresolved.revision,
      nowMs: now + 20,
    })
    await t.mutation(settleReservationRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      reservationId: unresolved.reservationId,
      permitToken: unresolved.permitToken,
      settlementIdempotencyKey: 'del-ambiguous',
      outcome: 'ambiguous_timeout',
      nowMs: now + 30,
    })

    // Verify owner-facing query & export projection exclude provider/account/billing details!
    const owner = t.withIdentity(OWNER_A)
    const ownerView = await owner.query(getOwnerDiscoveryStatusRef, {}) as {
      recentReservations: Array<Record<string, unknown>>
    }
    expect(ownerView.recentReservations).toHaveLength(2)
    const serializedOwnerView = JSON.stringify(ownerView)
    expect(serializedOwnerView).not.toContain('web_exa_lite')
    expect(serializedOwnerView).not.toContain('exa-prod-acct-7')
    expect(serializedOwnerView).not.toContain('permitNonceHash')
    expect(serializedOwnerView).not.toContain('requestFingerprint')
    expect(serializedOwnerView).not.toContain('queryDigest')
    expect(serializedOwnerView).not.toContain('ceilingMicroUsd')

    const rawUnresolved = await t.run(async ctx => await ctx.db.get(unresolved.reservationId))
    const projected = projectPhaseGReservationForOwnerExport(rawUnresolved!)
    expect(Object.keys(projected).sort()).toEqual([
      '_creationTime',
      '_id',
      'activityState',
      'createdAt',
      'dispatchedAt',
      'updatedAt',
    ])
    expect(projected.activityState).toBe('unavailable')

    // Run account deletion drain for OWNER_A.
    const drained = await t.run(async ctx => await drainPhaseGReservationsForAccountDeletion(
      ctx,
      OWNER_A.tokenIdentifier,
      now + 100,
    ))
    expect(drained).toBe(2)

    const [unusedAfter, unresolvedAfter, statusAfter] = await Promise.all([
      t.run(async ctx => await ctx.db.get(unused.reservationId)),
      t.run(async ctx => await ctx.db.get(unresolved.reservationId)),
      t.query(getBudgetLedgerStatusRef, { productMonthKey: '2026-12' }),
    ])

    // Unused reservation was released and deleted.
    expect(unusedAfter).toBeNull()

    // Unresolved hold survives anonymized with ZERO owner links or request fingerprints!
    expect(unresolvedAfter).not.toBeNull()
    expect(unresolvedAfter?.userId).toBe(PHASE_G_DELETED_OWNER)
    expect(unresolvedAfter?.voidScopeKey).toBeUndefined()
    expect(unresolvedAfter?.idempotencyKeyHash).toBeUndefined()
    expect(unresolvedAfter?.requestFingerprint).toBeUndefined()
    expect(unresolvedAfter?.queryDigest).toBeUndefined()
    expect(unresolvedAfter?.queryFingerprint).toBeUndefined()
    expect(unresolvedAfter?.queryFingerprintExpiresAt).toBeUndefined()
    expect(unresolvedAfter?.ownerDeletedAt).toBe(now + 100)
    expect(unresolvedAfter?.heldMicroUsd).toBe(4_000)

    // Aggregate dollar hold is preserved at exactly 4,000 micro-USD (the unused 4,000 was released!).
    expect(statusAfter).toMatchObject({
      reservedMicroUsd: 4_000,
      unresolvedHoldCount: 1,
      availableMicroUsd: PHASE_G_MONTHLY_BUDGET_MICRO_USD - 4_000,
    })

    // Anonymized hold can still be reconciled cleanly after account deletion!
    const reconciled = await t.mutation(reconcileAmbiguousHoldRef, {
      reservationId: unresolved.reservationId,
      reconciliationIdempotencyKey: 'post-deletion-reconcile',
      billingEvidenceId: 'exa-ev-post-deletion',
      provider: 'web_exa_lite',
      providerAccountKey: 'exa-prod-acct-7',
      providerWindowKey: '2026-12',
      productMonthKey: '2026-12',
      confirmedChargeMicroUsd: 4_000,
      evidenceSource: 'exa_monthly_statement',
      observedIntervalStartAt: now,
      observedIntervalEndAt: now + 100,
      nowMs: now + 200,
    }) as Record<string, unknown>
    expect(reconciled).toMatchObject({ kind: 'reconciled', status: 'settled_charged', settledMicroUsd: 4_000 })
  })

  test('fails closed with labelled T2 fallback when ledger integrity is corrupted and verifies Phase G schema tables and wired indexes', async () => {
    const t = convexTest(schema, modules)
    const now = Date.UTC(2026, 11, 9, 14, 0, 0)
    const { scope: scopeA } = await seedEntitledOwnerAndVoid(t, OWNER_A, { now })

    // Verify every table in LEARN_PHASE_G_COLLECTIONS exists in schema with zero v.any() and only live-wired indexes.
    for (const table of LEARN_PHASE_G_COLLECTIONS) {
      const def = schema.tables[table]
      expect(def, table).toBeDefined()
      expect(JSON.stringify(def.validator)).not.toContain('"kind":"any"')
    }
    expect(schema.tables.phaseGSearchBudgetPeriods[' indexes']().map(i => i.indexDescriptor).sort()).toEqual([
      'by_ledgerStatus_and_productMonthKey',
      'by_productMonthKey',
    ])
    expect(schema.tables.phaseGSearchProviderWindows[' indexes']().map(i => i.indexDescriptor).sort()).toEqual([
      'by_provider_and_providerAccountKey_and_providerWindowKey',
      'by_provider_and_status',
    ])
    expect(schema.tables.phaseGSearchReservations[' indexes']().map(i => i.indexDescriptor).sort()).toEqual([
      'by_billingAttributionStatus_and_providerWindowEndsAt',
      'by_billingAttributionStatus_and_rolloverCarryoverUntilMonthKey',
      'by_productMonthKey_and_status',
      'by_providerWindowId_and_status',
      'by_provider_and_providerAccountKey_and_dispatchedAt',
      'by_provider_and_reconciliationRequired_and_updatedAt',
      'by_provider_and_status_and_dispatchState_and_expiresAt',
      'by_queryFingerprintExpiresAt',
      'by_reconciliationRequired_and_providerWindowEndsAt',
      'by_reconciliationRequired_and_rolloverCarryoverUntilMonthKey',
      'by_status_and_dispatchState_and_expiresAt',
      'by_userId',
      'by_userId_and_discoveryRunKey_and_provider',
      'by_userId_and_idempotencyKeyHash',
      'by_userId_and_provider_and_productDayKey',
      'by_userId_and_status',
      'by_userId_and_voidScopeKey_and_provider',
    ])
    expect(schema.tables.phaseGSearchLaneCounters[' indexes']().map(i => i.indexDescriptor).sort()).toEqual([
      'by_productMonthKey_and_lane',
    ])

    // Seed a corrupted budget period where reserved + consumed > ceiling.
    await t.run(async (ctx) => {
      await ctx.db.insert('phaseGSearchBudgetPeriods', {
        storageVersion: 'learn-v2.phase-g-storage.v1',
        productMonthKey: '2026-12',
        ceilingMicroUsd: PHASE_G_MONTHLY_BUDGET_MICRO_USD,
        reservedMicroUsd: PHASE_G_MONTHLY_BUDGET_MICRO_USD,
        consumedMicroUsd: 4_000,
        unresolvedHoldCount: 0,
        ledgerStatus: 'active',
        revision: 1,
        createdAt: now,
        updatedAt: now,
      })
    })

    const denied = await t.mutation(reserveAndSealDispatchPermitRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      ...scopeA,
      provider: 'web_exa_lite',
      idempotencyKeyHash: hexHash('cc01'),
      requestFingerprint: hexHash('cc02'),
      queryFingerprint: keyedFingerprint('cc03'),
      nowMs: now,
    })
    expect(denied).toMatchObject({
      kind: 'denied',
      reason: 'ledger_integrity_error',
      allowLabelledT2Teaching: true,
      fallbackTier: 'T2',
      fallbackLabel: 'not source-checked',
      canAwardMastery: false,
    })
  })

  test('enforces cross-boundary permit staleness, persistent cross-month kill switch & diagnostics, $0 timeout non-saturation, provider_charge_exceeded pause, and rollback-safe settlement', async () => {
    const t = convexTest(schema, modules)
    const novEnd = Date.UTC(2026, 10, 30, 23, 59, 50) // 2026-11-30T23:59:50Z
    const decStart = Date.UTC(2026, 11, 1, 0, 0, 10) // 2026-12-01T00:00:10Z
    const { scope: scopeA } = await seedEntitledOwnerAndVoid(t, OWNER_A, { now: novEnd })
    const { scope: scopeB } = await seedEntitledOwnerAndVoid(t, OWNER_B, { now: novEnd })
    await seedApprovedProfiles(t, { now: novEnd, monthKeys: ['2026-11', '2026-12', '2027-01'] })

    // 1. Undispatched permit sealed in November cannot dispatch after UTC month rollover into December.
    const lateNovPermit = await t.mutation(reserveAndSealDispatchPermitRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      ...scopeA,
      provider: 'web_exa_lite',
      idempotencyKeyHash: hexHash('dd01'),
      requestFingerprint: hexHash('dd02'),
      queryFingerprint: keyedFingerprint('dd03'),
      nowMs: novEnd,
    }) as { reservationId: Id<'phaseGSearchReservations'>, permitToken: string, revision: number }

    const staleDispatch = await t.mutation(markPermitDispatchedRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      reservationId: lateNovPermit.reservationId,
      permitToken: lateNovPermit.permitToken,
      expectedRevision: lateNovPermit.revision,
      nowMs: decStart,
    }) as Record<string, unknown>
    expect(staleDispatch).toMatchObject({
      kind: 'period_stale',
      reason: 'period_rolled_over',
      allowLabelledT2Teaching: true,
    })

    // 2. Zero-dollar Wikimedia timeout closes without setting reconciliationRequired (cannot saturate paid carryover).
    const wikiRes = await t.mutation(reserveAndSealDispatchPermitRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      ...scopeA,
      provider: 'open_database_wikimedia',
      idempotencyKeyHash: hexHash('ee01'),
      requestFingerprint: hexHash('ee02'),
      queryFingerprint: keyedFingerprint('ee03'),
      nowMs: decStart,
    }) as { reservationId: Id<'phaseGSearchReservations'>, permitToken: string }

    const wikiTimeout = await t.mutation(settleReservationRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      reservationId: wikiRes.reservationId,
      permitToken: wikiRes.permitToken,
      settlementIdempotencyKey: 'wiki-timeout-1',
      outcome: 'ambiguous_timeout',
      nowMs: decStart + 50,
    }) as Record<string, unknown>
    expect(wikiTimeout).toMatchObject({
      kind: 'settled',
      status: 'settled_no_charge',
      reconciliationRequired: false,
      allowLabelledT2Teaching: true,
    })

    // 3. provider_charge_exceeded pauses providerWindow to review_required AND remains settleable/reconcilable during rollback.
    const driftRes = await t.mutation(reserveAndSealDispatchPermitRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      ...scopeA,
      provider: 'web_exa_lite',
      idempotencyKeyHash: hexHash('ff01'),
      requestFingerprint: hexHash('ff02'),
      queryFingerprint: keyedFingerprint('ff03'),
      nowMs: decStart + 100,
    }) as { reservationId: Id<'phaseGSearchReservations'>, permitToken: string }

    // Simulate rollback before in-flight settlement arrives: settlement & reconciliation still succeed!
    phaseGFlags.enabled = false
    const driftSettled = await t.mutation(settleReservationRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      reservationId: driftRes.reservationId,
      permitToken: driftRes.permitToken,
      settlementIdempotencyKey: 'drift-settle',
      outcome: 'malformed_reply',
      outcomeCode: 'provider_charge_exceeded',
      nowMs: decStart + 150,
    }) as Record<string, unknown>
    expect(driftSettled).toMatchObject({ kind: 'held_for_reconciliation', status: 'ambiguous_hold' })

    const exaWindow = await t.run(async ctx => await ctx.db
      .query('phaseGSearchProviderWindows')
      .withIndex('by_provider_and_providerAccountKey_and_providerWindowKey', q => q
        .eq('provider', 'web_exa_lite')
        .eq('providerAccountKey', TEST_EXA_ACCOUNT)
        .eq('providerWindowKey', '2026-12'))
      .unique())
    expect(exaWindow?.status).toBe('review_required')

    const reconciledDuringRollback = await t.mutation(reconcileAmbiguousHoldRef, {
      reservationId: driftRes.reservationId,
      reconciliationIdempotencyKey: 'rollback-reconcile',
      billingEvidenceId: 'exa-ev-rollback-reconcile',
      provider: 'web_exa_lite',
      providerAccountKey: TEST_EXA_ACCOUNT,
      providerWindowKey: '2026-12',
      productMonthKey: '2026-12',
      confirmedChargeMicroUsd: 4_000,
      evidenceSource: 'exa_invoice',
      observedIntervalStartAt: decStart,
      observedIntervalEndAt: decStart + 200,
      nowMs: decStart + 200,
    }) as Record<string, unknown>
    expect(reconciledDuringRollback).toMatchObject({ kind: 'reconciled', status: 'settled_charged' })

    // 4. Global kill_switched in 2026-12 persists across UTC month rollover into 2027-01!
    phaseGFlags.enabled = true
    await t.mutation(setBudgetPeriodStatusRef, {
      productMonthKey: '2026-12',
      ledgerStatus: 'kill_switched',
      pauseReason: 'billing_anomaly',
      nowMs: decStart + 300,
    })
    const janAttempt = await t.mutation(reserveAndSealDispatchPermitRef, {
      tokenIdentifier: OWNER_B.tokenIdentifier,
      ...scopeB,
      provider: 'open_database_wikimedia',
      idempotencyKeyHash: hexHash('1a01'),
      requestFingerprint: hexHash('1a02'),
      queryFingerprint: keyedFingerprint('1a03'),
      nowMs: Date.UTC(2027, 0, 2, 12, 0, 0),
    }) as Record<string, unknown>
    expect(janAttempt).toMatchObject({
      kind: 'denied',
      reason: 'kill_switch_active',
      allowLabelledT2Teaching: true,
    })

    // #822 Stage A hygiene: getBudgetLedgerStatus consults hasActiveKillSwitch across UTC month rollovers!
    const janLedgerStatus = await t.query(getBudgetLedgerStatusRef, { productMonthKey: '2027-01' }) as Record<string, unknown>
    expect(janLedgerStatus).toMatchObject({
      enabled: true,
      productMonthKey: '2027-01',
      ledgerStatus: 'kill_switched',
    })
  })

  test('reconcileAmbiguousHold enforces forward-only cross-month billedProductMonthKey attribution and exact boundary equality (#822)', async () => {
    const t = convexTest(schema, modules)
    const novTime = Date.UTC(2026, 10, 25, 12, 0, 0) // 2026-11-25
    const { scope: scopeA1 } = await seedEntitledOwnerAndVoid(t, OWNER_A, { now: novTime, seedProfiles: false })
    const { scope: scopeA2 } = await seedEntitledOwnerAndVoid(t, OWNER_A, { now: novTime, seedProfiles: false })

    // 1. Spanning provider window: 2026-10-15 -> 2026-12-15 (overlaps Oct, Nov, Dec; does NOT overlap Jan)
    const spanStart = Date.UTC(2026, 9, 15, 0, 0, 0)
    const spanEnd = Date.UTC(2026, 11, 15, 0, 0, 0)
    await seedApprovedProfiles(t, {
      now: novTime,
      exaAccountKey: 'exa-span-acct',
      exaWindowKey: 'span-oct-dec',
      exaWindowStartsAt: spanStart,
      exaWindowEndsAt: spanEnd,
    })
    const spanRes = await t.mutation(reserveAndSealDispatchPermitRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      ...scopeA1,
      provider: 'web_exa_lite',
      providerAccountKey: 'exa-span-acct',
      idempotencyKeyHash: hexHash('b101'),
      requestFingerprint: hexHash('b102'),
      queryFingerprint: keyedFingerprint('b103'),
      nowMs: novTime,
    }) as { reservationId: Id<'phaseGSearchReservations'>, permitToken: string, revision: number }

    await t.mutation(markPermitDispatchedRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      reservationId: spanRes.reservationId,
      permitToken: spanRes.permitToken,
      expectedRevision: spanRes.revision,
      nowMs: novTime + 100,
    })
    await t.mutation(settleReservationRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      reservationId: spanRes.reservationId,
      permitToken: spanRes.permitToken,
      settlementIdempotencyKey: 'span-timeout',
      outcome: 'ambiguous_timeout',
      nowMs: novTime + 200,
    })

    // Negative: backward attribution (billedMonthKey < reservation.productMonthKey) MUST be rejected
    // even when providerWindowStartsAt falls in 2026-10!
    await expect(t.mutation(reconcileAmbiguousHoldRef, {
      reservationId: spanRes.reservationId,
      reconciliationIdempotencyKey: 'backwards-month-reject',
      billingEvidenceId: 'exa-ev-backwards-reject',
      provider: 'web_exa_lite',
      providerAccountKey: 'exa-span-acct',
      providerWindowKey: 'span-oct-dec',
      productMonthKey: '2026-11',
      billedProductMonthKey: '2026-10',
      confirmedChargeMicroUsd: 4_000,
      evidenceSource: 'exa_invoice',
      observedIntervalStartAt: novTime,
      observedIntervalEndAt: novTime + 200,
      nowMs: novTime + 300,
    })).rejects.toThrow(/cannot precede reservation product month/u)

    // Negative: out-of-window future month (2027-01 when window ends 2026-12-15) MUST be rejected!
    await expect(t.mutation(reconcileAmbiguousHoldRef, {
      reservationId: spanRes.reservationId,
      reconciliationIdempotencyKey: 'out-of-window-reject',
      billingEvidenceId: 'exa-ev-out-of-window-reject',
      provider: 'web_exa_lite',
      providerAccountKey: 'exa-span-acct',
      providerWindowKey: 'span-oct-dec',
      productMonthKey: '2026-11',
      billedProductMonthKey: '2027-01',
      confirmedChargeMicroUsd: 4_000,
      evidenceSource: 'exa_invoice',
      observedIntervalStartAt: novTime,
      observedIntervalEndAt: novTime + 200,
      nowMs: novTime + 400,
    })).rejects.toThrow(/does not match plausible charge months or pinned provider accounting window/u)

    // Positive: valid forward overlapping month (2026-12) debits 2026-12 consumedMicroUsd and releases 2026-11 reservedMicroUsd!
    const forwardOk = await t.mutation(reconcileAmbiguousHoldRef, {
      reservationId: spanRes.reservationId,
      reconciliationIdempotencyKey: 'forward-month-ok',
      billingEvidenceId: 'exa-ev-forward-month-ok',
      provider: 'web_exa_lite',
      providerAccountKey: 'exa-span-acct',
      providerWindowKey: 'span-oct-dec',
      productMonthKey: '2026-11',
      billedProductMonthKey: '2026-12',
      confirmedChargeMicroUsd: 4_000,
      evidenceSource: 'exa_invoice',
      observedIntervalStartAt: novTime,
      observedIntervalEndAt: novTime + 200,
      nowMs: novTime + 500,
    }) as Record<string, unknown>
    expect(forwardOk).toMatchObject({
      kind: 'reconciled',
      status: 'settled_charged',
      billedProductMonthKey: '2026-12',
      settledMicroUsd: 4_000,
    })

    const [novStatus, decStatus] = await Promise.all([
      t.query(getBudgetLedgerStatusRef, { productMonthKey: '2026-11' }),
      t.query(getBudgetLedgerStatusRef, { productMonthKey: '2026-12' }),
    ])
    expect(novStatus).toMatchObject({ reservedMicroUsd: 0, consumedMicroUsd: 0, unresolvedHoldCount: 0 })
    expect(decStatus).toMatchObject({ reservedMicroUsd: 0, consumedMicroUsd: 4_000 })

    // 2. Exact UTC month boundary: when providerWindowEndsAt === utcMonthStartMs('2026-12') and the call
    //    dispatches within the 15-minute UTC boundary window (2026-11-30T23:55Z), 2026-12 is in plausibleChargeMonthKeys
    //    and MUST be accepted for 2026-12!
    const exactBoundaryEnd = utcMonthStartMs('2026-12')
    const novBoundaryTime = exactBoundaryEnd - 5 * 60 * 1000
    await seedApprovedProfiles(t, {
      now: novBoundaryTime,
      exaAccountKey: 'exa-boundary-acct',
      exaWindowKey: 'exact-nov-boundary',
      exaWindowStartsAt: utcMonthStartMs('2026-11'),
      exaWindowEndsAt: exactBoundaryEnd,
    })
    const boundaryRes = await t.mutation(reserveAndSealDispatchPermitRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      ...scopeA2,
      provider: 'web_exa_lite',
      providerAccountKey: 'exa-boundary-acct',
      idempotencyKeyHash: hexHash('b201'),
      requestFingerprint: hexHash('b202'),
      queryFingerprint: keyedFingerprint('b203'),
      nowMs: novBoundaryTime,
    }) as { reservationId: Id<'phaseGSearchReservations'>, permitToken: string, revision: number }

    await t.mutation(markPermitDispatchedRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      reservationId: boundaryRes.reservationId,
      permitToken: boundaryRes.permitToken,
      expectedRevision: boundaryRes.revision,
      nowMs: novBoundaryTime + 100,
    })
    await t.mutation(settleReservationRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      reservationId: boundaryRes.reservationId,
      permitToken: boundaryRes.permitToken,
      settlementIdempotencyKey: 'boundary-timeout',
      outcome: 'ambiguous_timeout',
      nowMs: novBoundaryTime + 200,
    })

    const boundaryReconciled = await t.mutation(reconcileAmbiguousHoldRef, {
      reservationId: boundaryRes.reservationId,
      reconciliationIdempotencyKey: 'boundary-ok',
      billingEvidenceId: 'exa-ev-boundary-ok',
      provider: 'web_exa_lite',
      providerAccountKey: 'exa-boundary-acct',
      providerWindowKey: 'exact-nov-boundary',
      productMonthKey: '2026-11',
      billedProductMonthKey: '2026-12',
      confirmedChargeMicroUsd: 4_000,
      evidenceSource: 'exa_boundary_invoice',
      observedIntervalStartAt: novBoundaryTime,
      observedIntervalEndAt: novBoundaryTime + 200,
      nowMs: novBoundaryTime + 300,
    }) as Record<string, unknown>
    expect(boundaryReconciled).toMatchObject({
      kind: 'reconciled',
      status: 'settled_charged',
      billedProductMonthKey: '2026-12',
      settledMicroUsd: 4_000,
    })
  })

  test('enforces live access, entitlement, tombstone, folder_only, test_open, pre-dispatch re-validation, and per-owner / per-Void paid fair-use limits (#822)', async () => {
    const t = convexTest(schema, modules)
    const day1 = Date.UTC(2026, 11, 9, 10, 0, 0)
    const day2 = Date.UTC(2026, 11, 10, 10, 0, 0)

    // 1. getOwnerDiscoveryStatus enforces requireLearnV2QueryAccess when enabled
    await expect(t.query(getOwnerDiscoveryStatusRef, {})).rejects.toThrow('Learn V2 access denied')
    const unentitledIdentity = { tokenIdentifier: 'https://auth.example.com|unentitled-g', name: 'Unentitled' }
    const { scope: unentitledScope } = await seedEntitledOwnerAndVoid(t, unentitledIdentity, { entitled: false, now: day1 })
    await expect(t.withIdentity(unentitledIdentity).query(getOwnerDiscoveryStatusRef, {})).rejects.toThrow('Learn V2 access denied')
    await expect(t.mutation(reserveAndSealDispatchPermitRef, {
      tokenIdentifier: unentitledIdentity.tokenIdentifier,
      ...unentitledScope,
      provider: 'web_exa_lite',
      idempotencyKeyHash: hexHash('u101'),
      requestFingerprint: hexHash('u102'),
      queryFingerprint: keyedFingerprint('u103'),
      nowMs: day1,
    })).rejects.toThrow('Learn V2 access denied')

    // 2. folder_only Blueprint blocks discovery admission
    const { scope: folderOnlyScope } = await seedEntitledOwnerAndVoid(t, OWNER_A, { sourcePolicy: 'folder_only', now: day1 })
    await expect(t.mutation(reserveAndSealDispatchPermitRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      ...folderOnlyScope,
      provider: 'web_exa_lite',
      idempotencyKeyHash: hexHash('fo01'),
      requestFingerprint: hexHash('fo02'),
      queryFingerprint: keyedFingerprint('fo03'),
      nowMs: day1,
    })).rejects.toThrow('Web research is disabled by this source policy')

    // 3. Per-Void lifetime limit (2) and per-owner daily limit (4) on paid Exa Lite calls
    const void1 = await seedEntitledOwnerAndVoid(t, OWNER_A, { now: day1 })
    const void2 = await seedEntitledOwnerAndVoid(t, OWNER_A, { now: day1 })
    const void3 = await seedEntitledOwnerAndVoid(t, OWNER_A, { now: day1 })

    // Void 1: 2 paid calls admitted; 3rd denied with void_fair_use_limit_reached
    for (let i = 1; i <= PHASE_G_PAID_VOID_LIFETIME_LIMIT; i++) {
      const admitted = await t.mutation(reserveAndSealDispatchPermitRef, {
        tokenIdentifier: OWNER_A.tokenIdentifier,
        ...void1.scope,
        provider: 'web_exa_lite',
        idempotencyKeyHash: hexHash(`v10${i}`),
        requestFingerprint: hexHash(`v11${i}`),
        queryFingerprint: keyedFingerprint(`v12${i}`),
        nowMs: day1 + i * 10,
      }) as Record<string, unknown>
      expect(admitted.kind).toBe('admitted')
    }
    const void1Third = await t.mutation(reserveAndSealDispatchPermitRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      ...void1.scope,
      provider: 'web_exa_lite',
      idempotencyKeyHash: hexHash('v103'),
      requestFingerprint: hexHash('v113'),
      queryFingerprint: keyedFingerprint('v123'),
      nowMs: day1 + 100,
    }) as Record<string, unknown>
    expect(void1Third).toMatchObject({
      kind: 'denied',
      reason: 'void_fair_use_limit_reached',
      allowLabelledT2Teaching: true,
    })

    // Void 2: 2 more paid calls admitted (brings owner total on day1 to 4 = PHASE_G_PAID_OWNER_DAILY_LIMIT)
    for (let i = 1; i <= 2; i++) {
      const admitted = await t.mutation(reserveAndSealDispatchPermitRef, {
        tokenIdentifier: OWNER_A.tokenIdentifier,
        ...void2.scope,
        provider: 'web_exa_lite',
        idempotencyKeyHash: hexHash(`v20${i}`),
        requestFingerprint: hexHash(`v21${i}`),
        queryFingerprint: keyedFingerprint(`v22${i}`),
        nowMs: day1 + 200 + i * 10,
      }) as Record<string, unknown>
      expect(admitted.kind).toBe('admitted')
    }

    // Void 3 on day1: 5th owner paid call denied with owner_fair_use_limit_reached!
    expect(PHASE_G_PAID_OWNER_DAILY_LIMIT).toBe(4)
    const ownerFifth = await t.mutation(reserveAndSealDispatchPermitRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      ...void3.scope,
      provider: 'web_exa_lite',
      idempotencyKeyHash: hexHash('v301'),
      requestFingerprint: hexHash('v311'),
      queryFingerprint: keyedFingerprint('v321'),
      nowMs: day1 + 300,
    }) as Record<string, unknown>
    expect(ownerFifth).toMatchObject({
      kind: 'denied',
      reason: 'owner_fair_use_limit_reached',
      allowLabelledT2Teaching: true,
    })

    // Zero-dollar Wikimedia route is NOT blocked by the paid Exa Lite fair-use limit!
    const wikiStillOk = await t.mutation(reserveAndSealDispatchPermitRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      ...void3.scope,
      provider: 'open_database_wikimedia',
      idempotencyKeyHash: hexHash('w301'),
      requestFingerprint: hexHash('w311'),
      queryFingerprint: keyedFingerprint('w321'),
      nowMs: day1 + 310,
    }) as Record<string, unknown>
    expect(wikiStillOk.kind).toBe('admitted')

    // Next UTC day resets per-owner daily limit on Void 3!
    const nextDayAdmitted = await t.mutation(reserveAndSealDispatchPermitRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      ...void3.scope,
      provider: 'web_exa_lite',
      idempotencyKeyHash: hexHash('v302'),
      requestFingerprint: hexHash('v312'),
      queryFingerprint: keyedFingerprint('v322'),
      nowMs: day2,
    }) as { kind: string, reservationId: Id<'phaseGSearchReservations'>, permitToken: string, revision: number }
    expect(nextDayAdmitted.kind).toBe('admitted')

    // 4. Pre-dispatch re-check: if Blueprint switches to folder_only before dispatch,
    // markPermitDispatched denies AND releases the undispatched hold cleanly!
    await t.run(async ctx => ctx.db.patch(void3.blueprintRevisionId, { sourcePolicy: 'folder_only' }))
    const blockedDispatch = await t.mutation(markPermitDispatchedRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      reservationId: nextDayAdmitted.reservationId,
      permitToken: nextDayAdmitted.permitToken,
      expectedRevision: nextDayAdmitted.revision,
      nowMs: day2 + 100,
    }) as Record<string, unknown>
    expect(blockedDispatch).toMatchObject({
      kind: 'denied',
      reason: 'scope_changed_before_dispatch',
      allowLabelledT2Teaching: false,
    })
    const releasedDoc = await t.run(ctx => ctx.db.get(nextDayAdmitted.reservationId))
    expect(releasedDoc).toMatchObject({ status: 'released_undispatched', heldMicroUsd: 0 })

    // 5. Account deletion tombstone blocks admission AND getOwnerDiscoveryStatus!
    await t.run(async (ctx) => {
      await ctx.db.insert('accountDeletionJobs', {
        userId: OWNER_A.tokenIdentifier,
        status: 'active',
        phase: 'documents',
        startedAt: day2 + 200,
        updatedAt: day2 + 200,
      })
    })
    await expect(t.withIdentity(OWNER_A).query(getOwnerDiscoveryStatusRef, {})).rejects.toThrow('Learn V2 access denied')
    await expect(t.mutation(reserveAndSealDispatchPermitRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      ...void2.scope,
      provider: 'open_database_wikimedia',
      idempotencyKeyHash: hexHash('t901'),
      requestFingerprint: hexHash('t902'),
      queryFingerprint: keyedFingerprint('t903'),
      nowMs: day2 + 300,
    })).rejects.toThrow('Account deletion is in progress')
  })

  test('owner personal export preserves 0-read off-parity and exports redacted Phase G reservations when enabled (#822)', async () => {
    const t = convexTest(schema, modules)
    const now = Date.UTC(2026, 11, 9, 15, 0, 0)
    const { scope: scopeA } = await seedEntitledOwnerAndVoid(t, OWNER_A, { now })
    const { scope: scopeB } = await seedEntitledOwnerAndVoid(t, OWNER_B, { now })

    const ownerA = t.withIdentity(OWNER_A)
    const ownerB = t.withIdentity(OWNER_B)

    // 1. Before any Phase G records exist (hasPhaseGSearchRecords unset), getExportMetadata emits NO phaseGCollections key!
    const metaBefore = await ownerA.query(api.dataExport.getExportMetadata, {})
    expect(metaBefore).not.toHaveProperty('phaseGCollections')

    // Seed approved profile for OWNER_A, reserve, then supersede with OWNER_B's secret account key (M9).
    await seedApprovedProfiles(t, { now, exaAccountKey: 'exa-secret-account-alpha' })
    await t.mutation(reserveAndSealDispatchPermitRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      ...scopeA,
      provider: 'web_exa_lite',
      providerAccountKey: 'exa-secret-account-alpha',
      idempotencyKeyHash: hexHash('ea01'),
      requestFingerprint: hexHash('ea02'),
      queryFingerprint: keyedFingerprint('ea03'),
      nowMs: now,
    })
    await seedApprovedProfiles(t, { now: now + 5, exaAccountKey: 'exa-secret-account-beta' })
    await t.mutation(reserveAndSealDispatchPermitRef, {
      tokenIdentifier: OWNER_B.tokenIdentifier,
      ...scopeB,
      provider: 'web_exa_lite',
      providerAccountKey: 'exa-secret-account-beta',
      idempotencyKeyHash: hexHash('eb01'),
      requestFingerprint: hexHash('eb02'),
      queryFingerprint: keyedFingerprint('eb03'),
      nowMs: now + 10,
    })

    // 2. When HAS_PHASE_G_CAPABILITIES === false, getExportMetadata omits phaseGCollections
    // AND direct getUserDataPage returns empty with zero reservation exposure (strict off-parity)!
    phaseGFlags.enabled = false
    const metaOff = await ownerA.query(api.dataExport.getExportMetadata, {})
    expect(metaOff).not.toHaveProperty('phaseGCollections')
    const authIdOff = await authorizeExport(ownerA)
    const pageOff = await ownerA.query(api.dataExport.getUserDataPage, {
      collection: 'phaseGSearchReservations',
      authorizationId: authIdOff,
      paginationOpts: { cursor: null, numItems: 8 },
    })
    expect(pageOff).toMatchObject({ page: [], isDone: true })

    // 2b. When HAS_PHASE_G_CAPABILITIES === true but user.hasPhaseGSearchRecords is absent,
    // direct getUserDataPage skips phaseGSearchReservations cleanly.
    phaseGFlags.enabled = true
    await t.run(async (ctx) => {
      const userA = await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', OWNER_A.tokenIdentifier)).unique()
      if (userA) await ctx.db.patch(userA._id, { hasPhaseGSearchRecords: undefined })
    })
    const pageNoFlag = await ownerA.query(api.dataExport.getUserDataPage, {
      collection: 'phaseGSearchReservations',
      authorizationId: authIdOff,
      paginationOpts: { cursor: null, numItems: 8 },
    })
    expect(pageNoFlag).toMatchObject({ page: [], isDone: true })
    await t.run(async (ctx) => {
      const userA = await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', OWNER_A.tokenIdentifier)).unique()
      if (userA) await ctx.db.patch(userA._id, { hasPhaseGSearchRecords: true })
    })

    // 3. When HAS_PHASE_G_CAPABILITIES === true && user.hasPhaseGSearchRecords === true,
    // getExportMetadata exposes phaseGCollections and getUserDataPage exports ONLY redacted owner rows!
    const metaEnabled = await ownerA.query(api.dataExport.getExportMetadata, {})
    expect(metaEnabled.phaseGCollections).toEqual(['phaseGSearchReservations'])

    const authIdA = await authorizeExport(ownerA)
    const pageA = await ownerA.query(api.dataExport.getUserDataPage, {
      collection: 'phaseGSearchReservations',
      authorizationId: authIdA,
      paginationOpts: { cursor: null, numItems: 8 },
    })
    expect(pageA.isDone).toBe(true)
    expect(pageA.page).toHaveLength(1)

    const serialized = JSON.stringify(pageA.page)
    expect(serialized).not.toContain('web_exa_lite')
    expect(serialized).not.toContain('exa-secret-account-alpha')
    expect(serialized).not.toContain('exa-secret-account-beta')
    expect(serialized).not.toContain('permitNonceHash')
    expect(serialized).not.toContain('idempotencyKeyHash')
    expect(serialized).not.toContain('requestFingerprint')
    expect(serialized).not.toContain('queryDigest')
    expect(serialized).not.toContain('maxChargeMicroUsd')
    expect(serialized).not.toContain('budgetPeriodId')
    expect(serialized).not.toContain('providerWindowId')
    expect(Object.keys(pageA.page[0]!).sort()).toEqual([
      '_creationTime',
      '_id',
      'activityState',
      'createdAt',
      'updatedAt',
    ])

    // Foreign owner cannot reuse OWNER_A's export authorization
    await expect(ownerB.query(api.dataExport.getUserDataPage, {
      collection: 'phaseGSearchReservations',
      authorizationId: authIdA,
      paginationOpts: { cursor: null, numItems: 8 },
    })).rejects.toThrow('Export authorization unavailable')
  }, 15_000)

  test('markPermitDispatched releases undispatched holds on kill switch / ledger pause and verifyDiscoveryDeliveryAuthority enforces live scope', async () => {
    const t = convexTest(schema, modules)
    const now = Date.UTC(2026, 11, 9, 17, 0, 0)
    const { scope: scopeA } = await seedEntitledOwnerAndVoid(t, OWNER_A, { now })

    // 1. Reserve a paid permit, then activate kill switch before dispatch -> markPermitDispatched
    // releases the undispatched hold cleanly instead of stranding reservedMicroUsd until TTL expiry!
    const permit = await t.mutation(reserveAndSealDispatchPermitRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      ...scopeA,
      provider: 'web_exa_lite',
      idempotencyKeyHash: hexHash('f101'),
      requestFingerprint: hexHash('f102'),
      queryFingerprint: keyedFingerprint('f103'),
      nowMs: now,
    }) as { reservationId: Id<'phaseGSearchReservations'>, permitToken: string, revision: number }

    await t.mutation(setBudgetPeriodStatusRef, {
      productMonthKey: '2026-12',
      ledgerStatus: 'kill_switched',
      nowMs: now + 50,
    })

    const denied = await t.mutation(markPermitDispatchedRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      reservationId: permit.reservationId,
      permitToken: permit.permitToken,
      expectedRevision: permit.revision,
      nowMs: now + 100,
    })
    expect(denied).toMatchObject({ kind: 'denied', reason: 'kill_switch_active', allowLabelledT2Teaching: true })

    const releasedRow = await t.run(ctx => ctx.db.get(permit.reservationId))
    expect(releasedRow).toMatchObject({
      status: 'released_undispatched',
      heldMicroUsd: 0,
      outcomeCode: 'kill_switch_active',
    })
    const status = await t.query(getBudgetLedgerStatusRef, { productMonthKey: '2026-12' }) as Record<string, unknown>
    expect(status).toMatchObject({
      ledgerStatus: 'kill_switched',
      reservedMicroUsd: 0,
      consumedMicroUsd: 0,
    })

    // 3. verifyDiscoveryDeliveryAuthority checks live Void/Blueprint/folder_only/tombstone authority.
    const admitted = await t.query(internal.learnPhaseGSearch.verifyDiscoveryDeliveryAuthority, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      ...scopeA,
    })
    expect(admitted).toEqual({ admitted: true })

    await t.run(ctx => ctx.db.patch(scopeA.blueprintRevisionId, { sourcePolicy: 'folder_only' }))
    const folderOnlyDenied = await t.query(internal.learnPhaseGSearch.verifyDiscoveryDeliveryAuthority, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      ...scopeA,
    })
    expect(folderOnlyDenied).toEqual({ admitted: false, reason: 'source_policy_folder_only' })
  })

  test('persists provider_review_required across UTC month rollover, clears fair-use keys on released_undispatched, rejects unbound legacy permits, and expires at exact boundary (#822)', async () => {
    const t = convexTest(schema, modules)
    const decEnd = Date.UTC(2026, 11, 31, 23, 59, 50)
    const janStart = Date.UTC(2027, 0, 1, 0, 0, 10)
    const { scope: scopeA } = await seedEntitledOwnerAndVoid(t, OWNER_A, { now: decEnd })
    await seedApprovedProfiles(t, { now: decEnd, monthKeys: ['2026-12', '2027-01'] })

    // 1. Trigger provider_charge_exceeded in 2026-12 -> 2027-01 still fails closed with provider_review_required
    const p1 = await t.mutation(reserveAndSealDispatchPermitRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      ...scopeA,
      provider: 'web_exa_lite',
      idempotencyKeyHash: hexHash('cc01'),
      requestFingerprint: hexHash('cc02'),
      queryFingerprint: keyedFingerprint('cc03'),
      nowMs: decEnd,
    }) as { reservationId: Id<'phaseGSearchReservations'>, permitToken: string, revision: number }
    await t.mutation(markPermitDispatchedRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      reservationId: p1.reservationId,
      permitToken: p1.permitToken,
      expectedRevision: p1.revision,
      nowMs: decEnd + 1_000,
    })
    await t.mutation(settleReservationRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      reservationId: p1.reservationId,
      permitToken: p1.permitToken,
      settlementIdempotencyKey: 'settle-overcharge-dec',
      outcome: 'malformed_reply',
      outcomeCode: 'provider_charge_exceeded',
      nowMs: decEnd + 2_000,
    })
    const janDenied = await t.mutation(reserveAndSealDispatchPermitRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      ...scopeA,
      provider: 'web_exa_lite',
      idempotencyKeyHash: hexHash('cc04'),
      requestFingerprint: hexHash('cc05'),
      queryFingerprint: keyedFingerprint('cc06'),
      nowMs: janStart,
    })
    expect(janDenied).toMatchObject({ kind: 'denied', reason: 'provider_review_required', allowLabelledT2Teaching: true })

    // 2. Exact-boundary expiry (now === expiresAt) releases undispatched hold and clears fair-use keys
    const t2 = convexTest(schema, modules)
    const now2 = Date.UTC(2026, 11, 10, 12, 0, 0)
    const { scope: scope2 } = await seedEntitledOwnerAndVoid(t2, OWNER_A, { now: now2 })
    const p2 = await t2.mutation(reserveAndSealDispatchPermitRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      ...scope2,
      provider: 'web_exa_lite',
      idempotencyKeyHash: hexHash('dd01'),
      requestFingerprint: hexHash('dd02'),
      queryFingerprint: keyedFingerprint('dd03'),
      nowMs: now2,
    }) as { reservationId: Id<'phaseGSearchReservations'>, permitToken: string, revision: number }
    const exp = await t2.mutation(expireUndispatchedReservationsRef, { nowMs: now2 + PHASE_G_RESERVATION_TTL_MS })
    expect(exp).toMatchObject({ released: 1, hasMore: false })
    const expiredRow = await t2.run(ctx => ctx.db.get(p2.reservationId))
    expect(expiredRow?.status).toBe('released_undispatched')
    expect(expiredRow?.productDayKey).toBeUndefined()
    expect(expiredRow?.voidScopeKey).toBeUndefined()

    // 3. Base off-mode argument shape (voidScopeKey without Void/Blueprint pins) still validates and returns phase_g_disabled
    phaseGFlags.enabled = false
    const legacyOff = await t2.mutation(reserveAndSealDispatchPermitRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      voidScopeKey: hexHash('ee00'),
      provider: 'web_exa_lite',
      idempotencyKeyHash: hexHash('ee01'),
      requestFingerprint: hexHash('ee02'),
      queryFingerprint: keyedFingerprint('ee03'),
      nowMs: now2,
    })
    expect(legacyOff).toMatchObject({ kind: 'denied', reason: 'phase_g_disabled', allowLabelledT2Teaching: true })
    phaseGFlags.enabled = true
  })

  test('markPermitDispatched stays zero-read when off, rechecks paused prior-month carryover on paid dispatch, and expiry sweep quarantines corrupt holds without starving healthy rows', async () => {
    // 1. Off-mode markPermitDispatched executes 0 queries and 0 doc reads even when owner has a pilot marker.
    phaseGFlags.enabled = false
    const tOff = convexTest(schema, modules)
    const fakeResId = await tOff.run(async (ctx) => {
      const folderId = await ctx.db.insert('folders', { userId: OWNER_A.tokenIdentifier, name: 'Pilot', documentCount: 0 })
      const voidId = await ctx.db.insert('learningVoids', {
        userId: OWNER_A.tokenIdentifier,
        folderId,
        pilotScoped: true,
        title: 'Pilot Void',
        status: 'draft',
        revision: 1,
        createdAt: 1000,
        updatedAt: 1000,
      })
      await ctx.db.insert('learnPilotFolderTombstones', { userId: OWNER_A.tokenIdentifier, folderId, learningVoidId: voidId })
      const bpId = await ctx.db.insert('phaseGSearchBudgetPeriods', {
        storageVersion: LEARN_PHASE_G_STORAGE_VERSION,
        productMonthKey: '2026-12',
        ceilingMicroUsd: 25_000_000,
        reservedMicroUsd: 0,
        consumedMicroUsd: 0,
        unresolvedHoldCount: 0,
        ledgerStatus: 'active',
        revision: 1,
        createdAt: 1000,
        updatedAt: 1000,
      })
      const pwId = await ctx.db.insert('phaseGSearchProviderWindows', {
        storageVersion: LEARN_PHASE_G_STORAGE_VERSION,
        provider: 'open_database_wikimedia',
        providerAccountKey: 'keyless',
        providerWindowKey: '2026-12',
        windowStartsAt: 0,
        windowEndsAt: 9_999_999_999_999,
        maxRequests: 10,
        maxSpendMicroUsd: 0,
        reservedRequests: 0,
        consumedRequests: 0,
        reservedMicroUsd: 0,
        consumedMicroUsd: 0,
        unresolvedHoldCount: 0,
        status: 'active',
        revision: 1,
        createdAt: 1000,
        updatedAt: 1000,
      })
      const resId = await ctx.db.insert('phaseGSearchReservations', {
        storageVersion: LEARN_PHASE_G_STORAGE_VERSION,
        userId: OWNER_A.tokenIdentifier,
        lane: 'open_database_wikimedia',
        provider: 'open_database_wikimedia',
        providerAccountKey: 'keyless',
        budgetPeriodId: bpId,
        providerWindowId: pwId,
        productMonthKey: '2026-12',
        providerWindowKey: '2026-12',
        providerWindowEndsAt: 9_999_999_999_999,
        maxChargeMicroUsd: 0,
        heldMicroUsd: 0,
        settledMicroUsd: 0,
        status: 'reserved',
        dispatchState: 'permit_sealed',
        reconciliationRequired: false,
        permitNonceHash: hexHash('ff01'),
        revision: 1,
        createdAt: 1000,
        updatedAt: 1000,
        expiresAt: 60_000,
      })
      await ctx.db.delete(resId)
      return resId
    })
    const offDispatchMetrics = await tOff.mutation(async (ctx) => {
      const result = await ctx.runMutation(markPermitDispatchedRef, {
        tokenIdentifier: OWNER_A.tokenIdentifier,
        reservationId: fakeResId,
        permitToken: 'unused-token',
        expectedRevision: 1,
      })
      const metrics = await ctx.meta.getTransactionMetrics()
      return { result, queries: metrics.databaseQueries.used, rows: metrics.documentsRead.used }
    })
    expect(offDispatchMetrics).toEqual({
      result: expect.objectContaining({ kind: 'denied', reason: 'phase_g_disabled' }),
      queries: 0,
      rows: 0,
    })

    // 2. Paid dispatch rechecks paused prior-month carryover and releases the unused hold on refusal.
    phaseGFlags.enabled = true
    const tCarry = convexTest(schema, modules)
    const decMs = Date.UTC(2026, 11, 20, 12, 0, 0)
    const janMs = Date.UTC(2027, 0, 5, 12, 0, 0)
    const { scope: scopeCarry } = await seedEntitledOwnerAndVoid(tCarry, OWNER_A, { now: decMs, seedProfiles: false })
    await seedApprovedProfiles(tCarry, {
      now: decMs,
      exaWindowKey: '2026-12-cross',
      exaWindowStartsAt: Date.UTC(2026, 11, 1),
      exaWindowEndsAt: Date.UTC(2027, 1, 1),
    })
    const decRes = await tCarry.mutation(reserveAndSealDispatchPermitRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      ...scopeCarry,
      provider: 'web_exa_lite',
      idempotencyKeyHash: hexHash('c001'),
      requestFingerprint: hexHash('c002'),
      queryFingerprint: keyedFingerprint('c003'),
      nowMs: decMs,
    }) as { reservationId: Id<'phaseGSearchReservations'>, permitToken: string, revision: number }
    await tCarry.mutation(markPermitDispatchedRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      reservationId: decRes.reservationId,
      permitToken: decRes.permitToken,
      expectedRevision: decRes.revision,
      nowMs: decMs + 50,
    })
    await tCarry.mutation(settleReservationRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      reservationId: decRes.reservationId,
      permitToken: decRes.permitToken,
      settlementIdempotencyKey: 'dec-ambiguous-carryover',
      outcome: 'ambiguous_timeout',
      nowMs: decMs + 100,
    })
    // Reserve a January permit while December is still active, then pause December BEFORE January dispatches.
    await seedApprovedProfiles(tCarry, { now: janMs, monthKeys: ['2027-01'] })
    const janRes = await tCarry.mutation(reserveAndSealDispatchPermitRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      ...scopeCarry,
      provider: 'web_exa_lite',
      idempotencyKeyHash: hexHash('c011'),
      requestFingerprint: hexHash('c012'),
      queryFingerprint: keyedFingerprint('c013'),
      nowMs: janMs,
    }) as { kind: string, reservationId: Id<'phaseGSearchReservations'>, permitToken: string, revision: number }
    expect(janRes.kind).toBe('admitted')
    await tCarry.mutation(setBudgetPeriodStatusRef, {
      productMonthKey: '2026-12',
      ledgerStatus: 'paused',
      pauseReason: 'carryover_pause_test',
      nowMs: janMs + 10,
    })
    const janDispatch = await tCarry.mutation(markPermitDispatchedRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      reservationId: janRes.reservationId,
      permitToken: janRes.permitToken,
      expectedRevision: janRes.revision,
      nowMs: janMs + 20,
    })
    expect(janDispatch).toMatchObject({ kind: 'denied', reason: 'ledger_paused' })
    const janRow = await tCarry.run(ctx => ctx.db.get(janRes.reservationId))
    expect(janRow?.status).toBe('released_undispatched')
    expect(janRow?.productDayKey).toBeUndefined()
    expect(janRow?.voidScopeKey).toBeUndefined()

    // 3. Expiry sweep quarantines 32 corrupt expired holds so a 33rd healthy expired hold releases on the next sweep.
    const tExp = convexTest(schema, modules)
    const expNow = Date.UTC(2026, 11, 15, 10, 0, 0)
    const { scope: scopeExp } = await seedEntitledOwnerAndVoid(tExp, OWNER_A, { now: expNow })
    const healthy = await tExp.mutation(reserveAndSealDispatchPermitRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      ...scopeExp,
      provider: 'open_database_wikimedia',
      idempotencyKeyHash: hexHash('e101'),
      requestFingerprint: hexHash('e102'),
      queryFingerprint: keyedFingerprint('e103'),
      nowMs: expNow,
    }) as { reservationId: Id<'phaseGSearchReservations'> }
    const corruptIds = await tExp.run(async (ctx) => {
      const corruptBp = await ctx.db.insert('phaseGSearchBudgetPeriods', {
        storageVersion: LEARN_PHASE_G_STORAGE_VERSION,
        productMonthKey: '2026-11',
        ceilingMicroUsd: 25_000_000,
        reservedMicroUsd: -1,
        consumedMicroUsd: 0,
        unresolvedHoldCount: 0,
        ledgerStatus: 'active',
        revision: 1,
        createdAt: expNow - 100_000,
        updatedAt: expNow - 100_000,
      })
      const corruptPw = await ctx.db.insert('phaseGSearchProviderWindows', {
        storageVersion: LEARN_PHASE_G_STORAGE_VERSION,
        provider: 'open_database_crossref',
        providerAccountKey: 'keyless',
        providerWindowKey: '2026-11',
        windowStartsAt: expNow - 100_000,
        windowEndsAt: expNow + 100_000,
        maxRequests: 100,
        maxSpendMicroUsd: 0,
        reservedRequests: 0,
        consumedRequests: 0,
        reservedMicroUsd: 0,
        consumedMicroUsd: 0,
        unresolvedHoldCount: 0,
        status: 'active',
        revision: 1,
        createdAt: expNow - 100_000,
        updatedAt: expNow - 100_000,
      })
      const ids: Id<'phaseGSearchReservations'>[] = []
      for (let i = 0; i < 32; i++) {
        ids.push(await ctx.db.insert('phaseGSearchReservations', {
          storageVersion: LEARN_PHASE_G_STORAGE_VERSION,
          userId: OWNER_A.tokenIdentifier,
          lane: 'open_database_crossref',
          provider: 'open_database_crossref',
          providerAccountKey: 'keyless',
          budgetPeriodId: corruptBp,
          providerWindowId: corruptPw,
          productMonthKey: '2026-11',
          providerWindowKey: '2026-11',
          providerWindowEndsAt: expNow + 100_000,
          maxChargeMicroUsd: 0,
          heldMicroUsd: 0,
          settledMicroUsd: 0,
          status: 'reserved',
          dispatchState: 'permit_sealed',
          reconciliationRequired: false,
          permitNonceHash: hexHash(`bad${i}`),
          revision: 1,
          createdAt: expNow - 50_000 + i,
          updatedAt: expNow - 50_000 + i,
          expiresAt: expNow - 10_000 + i,
        }))
      }
      return ids
    })
    const sweep1 = await tExp.mutation(expireUndispatchedReservationsRef, { nowMs: expNow + PHASE_G_RESERVATION_TTL_MS })
    expect(sweep1).toMatchObject({ released: 0, hasMore: true })
    const sweep2 = await tExp.mutation(expireUndispatchedReservationsRef, { nowMs: expNow + PHASE_G_RESERVATION_TTL_MS })
    expect(sweep2).toMatchObject({ released: 1, hasMore: false })
    const healthyDoc = await tExp.run(ctx => ctx.db.get(healthy.reservationId))
    expect(healthyDoc?.status).toBe('released_undispatched')
    const firstCorruptDoc = await tExp.run(ctx => ctx.db.get(corruptIds[0]!))
    expect(firstCorruptDoc).toMatchObject({ status: 'ambiguous_hold', reconciliationRequired: true, outcomeCode: 'expiry_ledger_integrity_error' })

    // 3b. Reconciling a quarantined undispatched hold at $0 after repairing the ledger
    // releases it as released_undispatched without decrementing unrelated unresolvedHoldCount or inflating consumedRequests.
    const { bpId: repairBpId, pwId: repairPwId } = await tExp.run(async (ctx) => {
      const row = await ctx.db.get(corruptIds[0]!)
      if (!row) throw new Error('expected quarantined row')
      await ctx.db.patch(row.budgetPeriodId, { reservedMicroUsd: 0, unresolvedHoldCount: 1 })
      await ctx.db.patch(row.providerWindowId, { reservedRequests: 1, consumedRequests: 0, reservedMicroUsd: 0, unresolvedHoldCount: 1 })
      return { bpId: row.budgetPeriodId, pwId: row.providerWindowId }
    })
    const repaired = await tExp.mutation(reconcileAmbiguousHoldRef, {
      reservationId: corruptIds[0]!,
      reconciliationIdempotencyKey: 'repair-quarantined-undispatched-0',
      billingEvidenceId: 'repair-ev-undispatched-0',
      provider: 'open_database_crossref',
      providerAccountKey: 'keyless',
      providerWindowKey: '2026-11',
      productMonthKey: '2026-11',
      confirmedChargeMicroUsd: 0,
      evidenceSource: 'operator_ledger_repair',
      observedIntervalStartAt: expNow - 50_000,
      observedIntervalEndAt: expNow,
      nowMs: expNow + PHASE_G_RESERVATION_TTL_MS + 1_000,
    }) as Record<string, unknown>
    expect(repaired).toMatchObject({ kind: 'reconciled', status: 'released_undispatched', reconciliationRequired: false })
    const repairedLedger = await tExp.run(async ctx => ({
      bp: await ctx.db.get(repairBpId),
      pw: await ctx.db.get(repairPwId),
    }))
    expect(repairedLedger.bp?.unresolvedHoldCount).toBe(1)
    expect(repairedLedger.pw?.unresolvedHoldCount).toBe(1)
    expect(repairedLedger.pw?.consumedRequests).toBe(0)

    // 3c. Expired reserved/permit_sealed rows with permitUsedAt set are also quarantined instead of starving later healthy holds.
    const tUsed = convexTest(schema, modules)
    const { scope: usedScope } = await seedEntitledOwnerAndVoid(tUsed, OWNER_A, { now: expNow })
    const healthyAfterUsed = await tUsed.mutation(reserveAndSealDispatchPermitRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      ...usedScope,
      provider: 'open_database_wikimedia',
      idempotencyKeyHash: hexHash('uf01'),
      requestFingerprint: hexHash('uf02'),
      queryFingerprint: keyedFingerprint('uf03'),
      nowMs: expNow,
    }) as { reservationId: Id<'phaseGSearchReservations'> }
    const usedIds = await tUsed.run(async (ctx) => {
      const healthyRow = await ctx.db.get(healthyAfterUsed.reservationId)
      if (!healthyRow) throw new Error('expected healthy row')
      const ids: Id<'phaseGSearchReservations'>[] = []
      for (let i = 0; i < 32; i++) {
        ids.push(await ctx.db.insert('phaseGSearchReservations', {
          storageVersion: LEARN_PHASE_G_STORAGE_VERSION,
          userId: OWNER_A.tokenIdentifier,
          lane: 'open_database_wikimedia',
          provider: 'open_database_wikimedia',
          providerAccountKey: 'keyless',
          budgetPeriodId: healthyRow.budgetPeriodId,
          providerWindowId: healthyRow.providerWindowId,
          productMonthKey: healthyRow.productMonthKey,
          providerWindowKey: healthyRow.providerWindowKey,
          providerWindowEndsAt: healthyRow.providerWindowEndsAt,
          maxChargeMicroUsd: 0,
          heldMicroUsd: 0,
          settledMicroUsd: 0,
          status: 'reserved',
          dispatchState: 'permit_sealed',
          reconciliationRequired: false,
          permitNonceHash: hexHash(`used${i}`),
          permitUsedAt: expNow - 20_000 + i,
          revision: 1,
          createdAt: expNow - 50_000 + i,
          updatedAt: expNow - 50_000 + i,
          expiresAt: expNow - 10_000 + i,
        }))
      }
      return ids
    })
    expect(await tUsed.mutation(expireUndispatchedReservationsRef, { nowMs: expNow + PHASE_G_RESERVATION_TTL_MS })).toMatchObject({ released: 0, hasMore: true })
    expect(await tUsed.mutation(expireUndispatchedReservationsRef, { nowMs: expNow + PHASE_G_RESERVATION_TTL_MS })).toMatchObject({ released: 1, hasMore: false })
    expect((await tUsed.run(ctx => ctx.db.get(healthyAfterUsed.reservationId)))?.status).toBe('released_undispatched')
    expect(await tUsed.run(ctx => ctx.db.get(usedIds[0]!))).toMatchObject({
      status: 'ambiguous_hold',
      reconciliationRequired: true,
      outcomeCode: 'expiry_permit_already_used',
    })

    // 3d. With Phase G off, admission functions return phase_g_disabled even on pilot-scoped Voids/Blueprints
    // without running pilot wrapper queries; when enabled, pilot-scoped & provisionedOnly pilots are rejected.
    const tOffPilot = convexTest(schema, modules)
    const { scope: offPilotScope } = await seedEntitledOwnerAndVoid(tOffPilot, OWNER_A, { now: expNow })
    await tOffPilot.run(async (ctx) => {
      const voidRow = await ctx.db.get(offPilotScope.learningVoidId)
      await ctx.db.patch(offPilotScope.learningVoidId, { pilotScoped: true })
      await ctx.db.patch(offPilotScope.blueprintRevisionId, { pilotScoped: true })
      if (voidRow?.folderId) {
        await ctx.db.insert('learnPilotFolderTombstones', {
          userId: OWNER_A.tokenIdentifier,
          folderId: voidRow.folderId,
          learningVoidId: offPilotScope.learningVoidId,
          provisionedOnly: true,
        })
      }
    })
    phaseGFlags.enabled = false
    expect(await tOffPilot.query(prepareDiscoveryContextRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      ...offPilotScope,
      nowMs: expNow,
    })).toMatchObject({ enabled: false, admitted: false, reason: 'phase_g_disabled' })
    expect(await tOffPilot.query(verifyDiscoveryDeliveryAuthorityRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      ...offPilotScope,
      nowMs: expNow,
    })).toMatchObject({ admitted: false, reason: 'phase_g_disabled' })
    expect(await tOffPilot.mutation(reserveAndSealDispatchPermitRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      ...offPilotScope,
      provider: 'web_exa_lite',
      idempotencyKeyHash: hexHash('op01'),
      requestFingerprint: hexHash('op02'),
      queryFingerprint: keyedFingerprint('op03'),
      nowMs: expNow,
    })).toMatchObject({ kind: 'denied', reason: 'phase_g_disabled' })

    // When Phase G is enabled, provisionedOnly / pilotScoped scopes MUST fail with pilot_space_generation_off.
    phaseGFlags.enabled = true
    await expect(tOffPilot.query(prepareDiscoveryContextRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      ...offPilotScope,
      nowMs: expNow,
    })).rejects.toThrow(/pilot_space_generation_off/)
    await expect(tOffPilot.query(verifyDiscoveryDeliveryAuthorityRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      ...offPilotScope,
      nowMs: expNow,
    })).rejects.toThrow(/pilot_space_generation_off/)
    await expect(tOffPilot.mutation(reserveAndSealDispatchPermitRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      ...offPilotScope,
      provider: 'web_exa_lite',
      idempotencyKeyHash: hexHash('op04'),
      requestFingerprint: hexHash('op05'),
      queryFingerprint: keyedFingerprint('op06'),
      nowMs: expNow,
    })).rejects.toThrow(/pilot_space_generation_off/)

    // 3e. Off-mode rollback cancellation preserves legacy voidScopeKey (when productDayKey is unset).
    const tLegacyCancel = convexTest(schema, modules)
    const { scope: legacyCancelScope } = await seedEntitledOwnerAndVoid(tLegacyCancel, OWNER_A, { now: expNow })
    const legacyCancelRes = await tLegacyCancel.mutation(reserveAndSealDispatchPermitRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      ...legacyCancelScope,
      provider: 'open_database_wikimedia',
      idempotencyKeyHash: hexHash('lc01'),
      requestFingerprint: hexHash('lc02'),
      queryFingerprint: keyedFingerprint('lc03'),
      nowMs: expNow,
    }) as { reservationId: Id<'phaseGSearchReservations'>, permitToken: string }
    await tLegacyCancel.run(async (ctx) => {
      await ctx.db.patch(legacyCancelRes.reservationId, {
        productDayKey: undefined,
        voidScopeKey: 'legacy-void-scope-key',
      })
    })
    phaseGFlags.enabled = false
    const cancelledLegacy = await tLegacyCancel.mutation(cancelUndispatchedReservationRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      reservationId: legacyCancelRes.reservationId,
      permitToken: legacyCancelRes.permitToken,
      nowMs: expNow + 100,
    }) as Record<string, unknown>
    expect(cancelledLegacy).toMatchObject({ kind: 'released', status: 'released_undispatched' })
    expect((await tLegacyCancel.run(ctx => ctx.db.get(legacyCancelRes.reservationId)))?.voidScopeKey).toBe('legacy-void-scope-key')
    phaseGFlags.enabled = true

    // 3f. Reconciling an expiry-quarantined row that also has dispatchedAt set NEVER decrements unrelated unresolvedHoldCount.
    const { bpId: usedBpId, pwId: usedPwId } = await tUsed.run(async (ctx) => {
      const row = await ctx.db.get(usedIds[0]!)
      if (!row) throw new Error('expected quarantined used row')
      await ctx.db.patch(usedIds[0]!, { dispatchedAt: expNow - 15_000 })
      await ctx.db.patch(row.budgetPeriodId, { unresolvedHoldCount: 1 })
      await ctx.db.patch(row.providerWindowId, { reservedRequests: 1, unresolvedHoldCount: 1 })
      return { bpId: row.budgetPeriodId, pwId: row.providerWindowId }
    })
    await tUsed.mutation(reconcileAmbiguousHoldRef, {
      reservationId: usedIds[0]!,
      reconciliationIdempotencyKey: 'repair-quarantined-used-dispatched-0',
      billingEvidenceId: 'repair-ev-used-dispatched-0',
      provider: 'open_database_wikimedia',
      providerAccountKey: 'keyless',
      providerWindowKey: '2026-12',
      productMonthKey: '2026-12',
      confirmedChargeMicroUsd: 0,
      evidenceSource: 'operator_ledger_repair',
      observedIntervalStartAt: expNow - 16_000,
      observedIntervalEndAt: expNow - 14_000,
      nowMs: expNow + PHASE_G_RESERVATION_TTL_MS + 2_000,
    })
    const afterUsedReconcile = await tUsed.run(async ctx => ({
      bp: await ctx.db.get(usedBpId),
      pw: await ctx.db.get(usedPwId),
    }))
    expect(afterUsedReconcile.bp?.unresolvedHoldCount).toBe(1)
    expect(afterUsedReconcile.pw?.unresolvedHoldCount).toBe(1)

    // 3g. Rollback expiry preserves base strict `< now` cutoff on expireUndispatchedReservations while cron stays 0-read.
    const tRollbackExpire = convexTest(schema, modules)
    const { scope: rollbackExpScope } = await seedEntitledOwnerAndVoid(tRollbackExpire, OWNER_A, { now: expNow })
    const rollbackPaidRes = await tRollbackExpire.mutation(reserveAndSealDispatchPermitRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      ...rollbackExpScope,
      provider: 'web_exa_lite',
      idempotencyKeyHash: hexHash('rb01'),
      requestFingerprint: hexHash('rb02'),
      queryFingerprint: keyedFingerprint('rb03'),
      nowMs: expNow,
    }) as { reservationId: Id<'phaseGSearchReservations'> }
    await tRollbackExpire.run(async (ctx) => {
      await ctx.db.patch(rollbackPaidRes.reservationId, {
        productDayKey: undefined,
        voidScopeKey: 'legacy-rollback-void-key',
      })
    })
    phaseGFlags.enabled = false
    const cronOff = await tRollbackExpire.mutation(async (ctx) => {
      const result = await ctx.runMutation(expireUndispatchedReservationsCronRef, {
        nowMs: expNow + PHASE_G_RESERVATION_TTL_MS + 1,
      })
      const metrics = await ctx.meta.getTransactionMetrics()
      return { result, queries: metrics.databaseQueries.used, rows: metrics.documentsRead.used }
    })
    expect(cronOff).toEqual({ result: { released: 0, hasMore: false }, queries: 0, rows: 0 })
    // At exact expiresAt boundary while disabled, base strict `< now` retains the hold.
    expect(await tRollbackExpire.mutation(expireUndispatchedReservationsRef, {
      nowMs: expNow + PHASE_G_RESERVATION_TTL_MS,
    })).toEqual({ released: 0, hasMore: false })
    // 1ms past expiresAt while disabled releases the stored hold and preserves legacy voidScopeKey.
    expect(await tRollbackExpire.mutation(expireUndispatchedReservationsRef, {
      nowMs: expNow + PHASE_G_RESERVATION_TTL_MS + 1,
    })).toEqual({ released: 1, hasMore: false })
    const afterRollbackExp = await tRollbackExpire.run(async (ctx) => {
      const row = await ctx.db.get(rollbackPaidRes.reservationId)
      const bp = row ? await ctx.db.get(row.budgetPeriodId) : null
      return { row, bp }
    })
    expect(afterRollbackExp.row).toMatchObject({
      status: 'released_undispatched',
      heldMicroUsd: 0,
      voidScopeKey: 'legacy-rollback-void-key',
    })
    expect(afterRollbackExp.bp?.reservedMicroUsd).toBe(0)
    phaseGFlags.enabled = true

    // 3h. Independent pilot signals: (i) blueprintRevision.pilotScoped alone fails delivery check,
    // (ii) provisionedOnly marker added between reserve and markPermitDispatched fails dispatch.
    const tBpPilot = convexTest(schema, modules)
    const { scope: bpPilotScope } = await seedEntitledOwnerAndVoid(tBpPilot, OWNER_A, { now: expNow })
    await tBpPilot.run(async (ctx) => {
      await ctx.db.patch(bpPilotScope.blueprintRevisionId, { pilotScoped: true })
    })
    await expect(tBpPilot.query(verifyDiscoveryDeliveryAuthorityRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      ...bpPilotScope,
      nowMs: expNow,
    })).rejects.toThrow(/pilot_space_generation_off/)

    const tMidFlightPilot = convexTest(schema, modules)
    const { scope: midPilotScope } = await seedEntitledOwnerAndVoid(tMidFlightPilot, OWNER_A, { now: expNow })
    const midPilotRes = await tMidFlightPilot.mutation(reserveAndSealDispatchPermitRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      ...midPilotScope,
      provider: 'web_exa_lite',
      idempotencyKeyHash: hexHash('mp01'),
      requestFingerprint: hexHash('mp02'),
      queryFingerprint: keyedFingerprint('mp03'),
      nowMs: expNow,
    }) as { reservationId: Id<'phaseGSearchReservations'>, permitToken: string, revision: number }
    await tMidFlightPilot.run(async (ctx) => {
      const voidRow = await ctx.db.get(midPilotScope.learningVoidId)
      if (voidRow?.folderId) {
        await ctx.db.insert('learnPilotFolderTombstones', {
          userId: OWNER_A.tokenIdentifier,
          folderId: voidRow.folderId,
          learningVoidId: midPilotScope.learningVoidId,
          provisionedOnly: true,
        })
      }
    })
    await expect(tMidFlightPilot.mutation(markPermitDispatchedRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      reservationId: midPilotRes.reservationId,
      permitToken: midPilotRes.permitToken,
      expectedRevision: midPilotRes.revision,
      nowMs: expNow + 50,
    })).rejects.toThrow(/pilot_space_generation_off/)
    expect((await tMidFlightPilot.run(ctx => ctx.db.get(midPilotRes.reservationId)))?.dispatchState).toBe('permit_sealed')

    // 3i. Caller-supplied outcomeCode 'expiry_permit_already_used' on settleReservation is NOT treated as expiry quarantine:
    // rollback reconcileAmbiguousHold decrements both unresolvedHoldCount counters back to 0.
    const tCallerCode = convexTest(schema, modules)
    const { scope: callerCodeScope } = await seedEntitledOwnerAndVoid(tCallerCode, OWNER_A, { now: expNow })
    const callerRes = await tCallerCode.mutation(reserveAndSealDispatchPermitRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      ...callerCodeScope,
      provider: 'web_exa_lite',
      idempotencyKeyHash: hexHash('cc01'),
      requestFingerprint: hexHash('cc02'),
      queryFingerprint: keyedFingerprint('cc03'),
      nowMs: expNow,
    }) as { reservationId: Id<'phaseGSearchReservations'>, permitToken: string, revision: number }
    const callerDispatched = await tCallerCode.mutation(markPermitDispatchedRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      reservationId: callerRes.reservationId,
      permitToken: callerRes.permitToken,
      expectedRevision: callerRes.revision,
      nowMs: expNow + 50,
    }) as { revision: number }
    await tCallerCode.mutation(settleReservationRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      reservationId: callerRes.reservationId,
      permitToken: callerRes.permitToken,
      settlementIdempotencyKey: 'caller-code-timeout-1',
      outcome: 'ambiguous_timeout',
      outcomeCode: 'expiry_permit_already_used',
      nowMs: expNow + 100,
    })
    expect(callerDispatched.revision).toBe(2)
    phaseGFlags.enabled = false
    await tCallerCode.mutation(reconcileAmbiguousHoldRef, {
      reservationId: callerRes.reservationId,
      reconciliationIdempotencyKey: 'caller-code-reconcile-1',
      billingEvidenceId: 'exa-ev-caller-code-1',
      provider: 'web_exa_lite',
      providerAccountKey: TEST_EXA_ACCOUNT,
      providerWindowKey: '2026-12',
      productMonthKey: '2026-12',
      confirmedChargeMicroUsd: 0,
      evidenceSource: 'billing_statement_verified_no_charge',
      observedIntervalStartAt: expNow,
      observedIntervalEndAt: expNow + 100,
      nowMs: expNow + 200,
    })
    const afterCallerReconcile = await tCallerCode.run(async (ctx) => {
      const row = await ctx.db.get(callerRes.reservationId)
      return {
        row,
        bp: row ? await ctx.db.get(row.budgetPeriodId) : null,
        pw: row ? await ctx.db.get(row.providerWindowId) : null,
      }
    })
    expect(afterCallerReconcile.row?.status).toBe('settled_no_charge')
    expect(afterCallerReconcile.bp?.unresolvedHoldCount).toBe(0)
    expect(afterCallerReconcile.pw?.unresolvedHoldCount).toBe(0)

    // 3j. Quarantined row with permitUsedAt set (and dispatchedAt unset) never refunds consumedRequests
    // or clears fair-use keys on rollback reconciliation at $0, while keeping unrelated unresolvedHoldCount intact.
    const tUsedPermitReconcile = convexTest(schema, modules)
    phaseGFlags.enabled = true
    const { scope: usedPermitScope } = await seedEntitledOwnerAndVoid(tUsedPermitReconcile, OWNER_A, { now: expNow })
    const usedPermitRes = await tUsedPermitReconcile.mutation(reserveAndSealDispatchPermitRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      ...usedPermitScope,
      provider: 'web_exa_lite',
      idempotencyKeyHash: hexHash('up01'),
      requestFingerprint: hexHash('up02'),
      queryFingerprint: keyedFingerprint('up03'),
      nowMs: expNow,
    }) as { reservationId: Id<'phaseGSearchReservations'> }
    const usedPermitMeta = await tUsedPermitReconcile.run(async (ctx) => {
      const row = await ctx.db.get(usedPermitRes.reservationId)
      if (!row) throw new Error('expected used-permit row')
      await ctx.db.patch(usedPermitRes.reservationId, { permitUsedAt: expNow + 50 })
      await ctx.db.patch(row.budgetPeriodId, { unresolvedHoldCount: 1 })
      await ctx.db.patch(row.providerWindowId, { unresolvedHoldCount: 1 })
      return { productDayKey: row.productDayKey, voidScopeKey: row.voidScopeKey }
    })
    expect(await tUsedPermitReconcile.mutation(expireUndispatchedReservationsRef, {
      nowMs: expNow + PHASE_G_RESERVATION_TTL_MS,
    })).toMatchObject({ released: 0, hasMore: false })
    phaseGFlags.enabled = false
    await tUsedPermitReconcile.mutation(reconcileAmbiguousHoldRef, {
      reservationId: usedPermitRes.reservationId,
      reconciliationIdempotencyKey: 'used-permit-reconcile-0',
      billingEvidenceId: 'exa-ev-used-permit-0',
      provider: 'web_exa_lite',
      providerAccountKey: TEST_EXA_ACCOUNT,
      providerWindowKey: '2026-12',
      productMonthKey: '2026-12',
      confirmedChargeMicroUsd: 0,
      evidenceSource: 'billing_statement_verified_no_charge',
      observedIntervalStartAt: expNow,
      observedIntervalEndAt: expNow + 100,
      nowMs: expNow + PHASE_G_RESERVATION_TTL_MS + 100,
    })
    const afterUsedPermitReconcile = await tUsedPermitReconcile.run(async (ctx) => {
      const row = await ctx.db.get(usedPermitRes.reservationId)
      return {
        row,
        bp: row ? await ctx.db.get(row.budgetPeriodId) : null,
        pw: row ? await ctx.db.get(row.providerWindowId) : null,
      }
    })
    expect(afterUsedPermitReconcile.row).toMatchObject({
      status: 'settled_no_charge',
      heldMicroUsd: 0,
      productDayKey: usedPermitMeta.productDayKey,
      voidScopeKey: usedPermitMeta.voidScopeKey,
    })
    expect(afterUsedPermitReconcile.pw?.consumedRequests).toBe(1)
    expect(afterUsedPermitReconcile.bp?.unresolvedHoldCount).toBe(1)
    expect(afterUsedPermitReconcile.pw?.unresolvedHoldCount).toBe(1)
    phaseGFlags.enabled = true
  })

  test('tracks UTC month-boundary Exa rollover carryover, preserves it across account deletion, and enforces single-use verified billing evidence (#830 Req 1)', async () => {
    const t = convexTest(schema, modules)
    const novEnd = Date.UTC(2026, 10, 30, 23, 59, 55) // 2026-11-30T23:59:55Z
    const decStart = Date.UTC(2026, 11, 1, 0, 0, 5) // 2026-12-01T00:00:05Z
    const { scope: scopeA } = await seedEntitledOwnerAndVoid(t, OWNER_A, { now: novEnd, seedProfiles: false })
    const { scope: scopeB } = await seedEntitledOwnerAndVoid(t, OWNER_B, { now: novEnd, seedProfiles: false })

    // Approved spanning billing cycle crossing 2026-11 -> 2026-12
    await seedApprovedProfiles(t, {
      now: novEnd,
      exaAccountKey: 'exa-rollover-acct',
      exaWindowKey: 'cycle-2026-11-15_2026-12-15',
      exaWindowStartsAt: Date.UTC(2026, 10, 15, 0, 0, 0),
      exaWindowEndsAt: Date.UTC(2026, 11, 15, 0, 0, 0),
    })

    // 1. Dispatch in 2026-11 and settle in 2026-12 -> marked estimated_pending_rollover_reconciliation with carryover!
    const rolloverPermit = await t.mutation(reserveAndSealDispatchPermitRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      ...scopeA,
      provider: 'web_exa_lite',
      providerAccountKey: 'exa-rollover-acct',
      idempotencyKeyHash: hexHash('r101'),
      requestFingerprint: hexHash('r102'),
      queryFingerprint: keyedFingerprint('r103'),
      nowMs: novEnd,
    }) as { reservationId: Id<'phaseGSearchReservations'>, permitToken: string, revision: number }
    await t.mutation(markPermitDispatchedRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      reservationId: rolloverPermit.reservationId,
      permitToken: rolloverPermit.permitToken,
      expectedRevision: rolloverPermit.revision,
      nowMs: novEnd + 1_000,
    })
    const settledRollover = await t.mutation(settleReservationRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      reservationId: rolloverPermit.reservationId,
      permitToken: rolloverPermit.permitToken,
      settlementIdempotencyKey: 'rollover-settle-1',
      outcome: 'charged',
      actualChargeMicroUsd: 2_800,
      resultCount: 3,
      nowMs: decStart,
    }) as Record<string, unknown>
    expect(settledRollover).toMatchObject({
      kind: 'settled',
      status: 'settled_charged',
      billingAttributionStatus: 'estimated_pending_rollover_reconciliation',
      rolloverCarryoverMicroUsd: PHASE_G_EXA_LITE_MAX_CHARGE_MICRO_USD,
      reconciliationRequired: true,
      settledMicroUsd: PHASE_G_EXA_LITE_MAX_CHARGE_MICRO_USD,
    })

    // December has $24.996 already consumed; the $0.004 rollover carryover from the November->December
    // settlement MUST block an extra $0.004 admission in December until verified billing attribution confirms month!
    await t.run(async (ctx) => {
      await ctx.db.insert('phaseGSearchBudgetPeriods', {
        storageVersion: LEARN_PHASE_G_STORAGE_VERSION,
        productMonthKey: '2026-12',
        ceilingMicroUsd: PHASE_G_MONTHLY_BUDGET_MICRO_USD,
        reservedMicroUsd: 0,
        consumedMicroUsd: PHASE_G_MONTHLY_BUDGET_MICRO_USD - PHASE_G_EXA_LITE_MAX_CHARGE_MICRO_USD,
        unresolvedHoldCount: 0,
        ledgerStatus: 'active',
        revision: 1,
        createdAt: decStart,
        updatedAt: decStart,
      })
    })
    const decBlockedByRollover = await t.mutation(reserveAndSealDispatchPermitRef, {
      tokenIdentifier: OWNER_B.tokenIdentifier,
      ...scopeB,
      provider: 'web_exa_lite',
      providerAccountKey: 'exa-rollover-acct',
      idempotencyKeyHash: hexHash('r201'),
      requestFingerprint: hexHash('r202'),
      queryFingerprint: keyedFingerprint('r203'),
      nowMs: decStart + 1_000,
    }) as Record<string, unknown>
    expect(decBlockedByRollover).toMatchObject({
      kind: 'denied',
      reason: 'monthly_budget_exhausted',
      allowLabelledT2Teaching: true,
    })

    // Account deletion preserves the rollover-pending settlement anonymized (never drops carryover)!
    await t.run(async ctx => await drainPhaseGReservationsForAccountDeletion(ctx, OWNER_A.tokenIdentifier, decStart + 2_000))
    const anonymizedRollover = await t.run(ctx => ctx.db.get(rolloverPermit.reservationId))
    expect(anonymizedRollover).toMatchObject({
      userId: PHASE_G_DELETED_OWNER,
      billingAttributionStatus: 'estimated_pending_rollover_reconciliation',
      rolloverCarryoverMicroUsd: PHASE_G_EXA_LITE_MAX_CHARGE_MICRO_USD,
    })
    expect(anonymizedRollover?.queryFingerprint).toBeUndefined()

    // 2. Reconcile rollover settlement into 2026-12 using a unique verified billingEvidenceId -> moves consumed
    // charge from 2026-11 to 2026-12, marks verified, clears rolloverCarryoverMicroUsd, and records single-use receipt!
    const verifiedRollover = await t.mutation(reconcileAmbiguousHoldRef, {
      reservationId: rolloverPermit.reservationId,
      reconciliationIdempotencyKey: 'verify-rollover-1',
      billingEvidenceId: 'exa-invoice-2026-12-line-001',
      provider: 'web_exa_lite',
      providerAccountKey: 'exa-rollover-acct',
      providerWindowKey: 'cycle-2026-11-15_2026-12-15',
      productMonthKey: '2026-11',
      billedProductMonthKey: '2026-12',
      confirmedChargeMicroUsd: 2_800,
      evidenceSource: 'exa_verified_invoice_csv',
      observedIntervalStartAt: novEnd,
      observedIntervalEndAt: decStart,
      nowMs: decStart + 3_000,
    }) as Record<string, unknown>
    expect(verifiedRollover).toMatchObject({
      kind: 'reconciled',
      status: 'settled_charged',
      billedProductMonthKey: '2026-12',
      settledMicroUsd: 2_800,
    })
    const [novAfter, decAfter, updatedRow] = await Promise.all([
      t.query(getBudgetLedgerStatusRef, { productMonthKey: '2026-11' }),
      t.query(getBudgetLedgerStatusRef, { productMonthKey: '2026-12' }),
      t.run(ctx => ctx.db.get(rolloverPermit.reservationId)),
    ])
    expect(novAfter).toMatchObject({ consumedMicroUsd: 0, reservedMicroUsd: 0 })
    expect(decAfter).toMatchObject({
      consumedMicroUsd: PHASE_G_MONTHLY_BUDGET_MICRO_USD - PHASE_G_EXA_LITE_MAX_CHARGE_MICRO_USD + 2_800,
      carryoverMicroUsd: 0,
    })
    expect(updatedRow).toMatchObject({
      billingAttributionStatus: 'verified',
      rolloverCarryoverMicroUsd: 0,
      reconciliationRequired: false,
      billedProductMonthKey: '2026-12',
    })

    // Idempotent replay with same reservation + reconciliationIdempotencyKey + billingEvidenceId succeeds.
    const replayOk = await t.mutation(reconcileAmbiguousHoldRef, {
      reservationId: rolloverPermit.reservationId,
      reconciliationIdempotencyKey: 'verify-rollover-1',
      billingEvidenceId: 'exa-invoice-2026-12-line-001',
      provider: 'web_exa_lite',
      providerAccountKey: 'exa-rollover-acct',
      providerWindowKey: 'cycle-2026-11-15_2026-12-15',
      productMonthKey: '2026-11',
      billedProductMonthKey: '2026-12',
      confirmedChargeMicroUsd: 2_800,
      evidenceSource: 'exa_verified_invoice_csv',
      observedIntervalStartAt: novEnd,
      observedIntervalEndAt: decStart,
      nowMs: decStart + 3_100,
    }) as Record<string, unknown>
    expect(replayOk).toMatchObject({ kind: 'replayed' })

    // 3. Single-use billing evidence enforcement: supersede to a second provider account, then reusing
    // 'exa-invoice-2026-12-line-001' on a SECOND reservation MUST fail closed!
    await seedApprovedProfiles(t, {
      now: novEnd + 1_500,
      exaAccountKey: 'exa-other-acct',
      exaWindowKey: 'cycle-other-2026-11-15_2026-12-15',
      exaWindowStartsAt: Date.UTC(2026, 10, 15, 0, 0, 0),
      exaWindowEndsAt: Date.UTC(2026, 11, 15, 0, 0, 0),
    })
    const secondHold = await t.mutation(reserveAndSealDispatchPermitRef, {
      tokenIdentifier: OWNER_B.tokenIdentifier,
      ...scopeB,
      provider: 'web_exa_lite',
      providerAccountKey: 'exa-other-acct',
      idempotencyKeyHash: hexHash('r301'),
      requestFingerprint: hexHash('r302'),
      queryFingerprint: keyedFingerprint('r303'),
      nowMs: novEnd + 2_000,
    }) as { reservationId: Id<'phaseGSearchReservations'>, permitToken: string, revision: number }
    await t.mutation(markPermitDispatchedRef, {
      tokenIdentifier: OWNER_B.tokenIdentifier,
      reservationId: secondHold.reservationId,
      permitToken: secondHold.permitToken,
      expectedRevision: secondHold.revision,
      nowMs: novEnd + 2_100,
    })
    await t.mutation(settleReservationRef, {
      tokenIdentifier: OWNER_B.tokenIdentifier,
      reservationId: secondHold.reservationId,
      permitToken: secondHold.permitToken,
      settlementIdempotencyKey: 'second-hold-timeout',
      outcome: 'ambiguous_timeout',
      nowMs: novEnd + 2_200,
    })

    await expect(t.mutation(reconcileAmbiguousHoldRef, {
      reservationId: secondHold.reservationId,
      reconciliationIdempotencyKey: 'reuse-evidence-attempt',
      billingEvidenceId: 'exa-invoice-2026-12-line-001',
      provider: 'web_exa_lite',
      providerAccountKey: 'exa-other-acct',
      providerWindowKey: 'cycle-other-2026-11-15_2026-12-15',
      productMonthKey: '2026-11',
      confirmedChargeMicroUsd: 0,
      evidenceSource: 'exa_verified_invoice_csv',
      observedIntervalStartAt: novEnd + 2_000,
      observedIntervalEndAt: novEnd + 2_200,
      nowMs: decStart + 4_000,
    })).rejects.toThrow(/already been consumed/u)

    // Second hold stays untouched in ambiguous_hold until reconciled with its OWN unique evidence ID.
    expect((await t.run(ctx => ctx.db.get(secondHold.reservationId)))?.status).toBe('ambiguous_hold')
  })

  test('enforces approved provider profiles, Wikimedia/Crossref concurrency & rate caps, Retry-After cooldown, Exa dispatch lease, headroom, legacy quota unification, and deduplicated alerts (#830 Req 2)', async () => {
    const t = convexTest(schema, modules)
    const now = Date.UTC(2026, 11, 12, 12, 0, 0)
    const { scope: scopeA } = await seedEntitledOwnerAndVoid(t, OWNER_A, { now, seedProfiles: false })
    const { scope: scopeB } = await seedEntitledOwnerAndVoid(t, OWNER_B, { now, seedProfiles: false })

    // 1. Missing approved profile fails closed (no defaulting to "default" / 10_000)!
    const noProfile = await t.mutation(reserveAndSealDispatchPermitRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      ...scopeA,
      provider: 'web_exa_lite',
      idempotencyKeyHash: hexHash('np01'),
      requestFingerprint: hexHash('np02'),
      queryFingerprint: keyedFingerprint('np03'),
      nowMs: now,
    }) as Record<string, unknown>
    expect(noProfile).toMatchObject({ kind: 'denied', reason: 'provider_profile_unapproved', allowLabelledT2Teaching: true })

    // Profile validator enforces hard Wikimedia (<=3 concurrent, <=200 RPM), Crossref (<=3 concurrent, <=3 req/s), and Exa lease requirements!
    await expect(t.mutation(upsertApprovedProviderProfileRef, {
      provider: 'open_database_wikimedia',
      providerAccountKey: 'wiki-bad',
      profileVersion: 'v1',
      approvalStatus: 'approved',
      approvedBy: 'owner',
      billingMode: 'free',
      windowKind: 'utc_month',
      windowStartsAt: utcMonthStartMs('2026-12'),
      windowEndsAt: utcMonthEndMs('2026-12'),
      providerWindowKey: '2026-12',
      maxRequestsPerWindow: 1000,
      maxSpendMicroUsdPerWindow: 0,
      maxChargeMicroUsdPerRequest: 0,
      costHeadroomMicroUsd: 0,
      maxConcurrentDispatches: 4,
      rateLimitRequests: 200,
      rateLimitWindowMs: 60_000,
      requireDispatchLease: false,
      enabled: true,
      nowMs: now,
    })).rejects.toThrow(/Wikimedia concurrency exceeds/u)

    await expect(t.mutation(upsertApprovedProviderProfileRef, {
      provider: 'open_database_crossref',
      providerAccountKey: 'cr-bad',
      profileVersion: 'v1',
      approvalStatus: 'approved',
      approvedBy: 'owner',
      billingMode: 'free',
      windowKind: 'utc_month',
      windowStartsAt: utcMonthStartMs('2026-12'),
      windowEndsAt: utcMonthEndMs('2026-12'),
      providerWindowKey: '2026-12',
      maxRequestsPerWindow: 1000,
      maxSpendMicroUsdPerWindow: 0,
      maxChargeMicroUsdPerRequest: 0,
      costHeadroomMicroUsd: 0,
      maxConcurrentDispatches: 3,
      rateLimitRequests: 4,
      rateLimitWindowMs: 1_000,
      requireDispatchLease: false,
      enabled: true,
      nowMs: now,
    })).rejects.toThrow(/Crossref rate limit exceeds/u)

    await expect(t.mutation(upsertApprovedProviderProfileRef, {
      provider: 'web_exa_lite',
      providerAccountKey: 'exa-no-lease',
      profileVersion: 'v1',
      approvalStatus: 'approved',
      approvedBy: 'owner',
      billingMode: 'paid',
      windowKind: 'utc_month',
      windowStartsAt: utcMonthStartMs('2026-12'),
      windowEndsAt: utcMonthEndMs('2026-12'),
      providerWindowKey: '2026-12',
      maxRequestsPerWindow: 100,
      maxSpendMicroUsdPerWindow: 100_000,
      maxChargeMicroUsdPerRequest: 4_000,
      costHeadroomMicroUsd: 4_000,
      maxConcurrentDispatches: 1,
      rateLimitRequests: 10,
      rateLimitWindowMs: 60_000,
      requireDispatchLease: false,
      enabled: true,
      nowMs: now,
    })).rejects.toThrow(/exclusive dispatch lease/u)

    // Seed approved profiles with explicit cost headroom (12,000 spend cap - 4,000 headroom = 8,000 usable = 2 paid calls).
    await seedApprovedProfiles(t, {
      now,
      exaAccountKey: 'exa-headroom-acct',
      exaMaxSpendMicroUsd: 12_000,
      exaCostHeadroomMicroUsd: 4_000,
    })

    // 2. Wikimedia <= 3 concurrent: 3 concurrent dispatches succeed; 4th is denied with provider_concurrency_limit_reached!
    const wikiPermits: Array<{ reservationId: Id<'phaseGSearchReservations'>, permitToken: string, revision: number }> = []
    for (let i = 1; i <= 4; i++) {
      const res = await t.mutation(reserveAndSealDispatchPermitRef, {
        tokenIdentifier: OWNER_A.tokenIdentifier,
        ...scopeA,
        provider: 'open_database_wikimedia',
        idempotencyKeyHash: hexHash(`wk0${i}`),
        requestFingerprint: hexHash(`wk1${i}`),
        queryFingerprint: keyedFingerprint(`wk2${i}`),
        nowMs: now + i,
      }) as { reservationId: Id<'phaseGSearchReservations'>, permitToken: string, revision: number }
      wikiPermits.push(res)
    }
    for (let i = 0; i < 3; i++) {
      const disp = await t.mutation(markPermitDispatchedRef, {
        tokenIdentifier: OWNER_A.tokenIdentifier,
        reservationId: wikiPermits[i]!.reservationId,
        permitToken: wikiPermits[i]!.permitToken,
        expectedRevision: wikiPermits[i]!.revision,
        nowMs: now + 10 + i,
      }) as Record<string, unknown>
      expect(disp.kind).toBe('dispatched')
    }
    const fourthWiki = await t.mutation(markPermitDispatchedRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      reservationId: wikiPermits[3]!.reservationId,
      permitToken: wikiPermits[3]!.permitToken,
      expectedRevision: wikiPermits[3]!.revision,
      nowMs: now + 20,
    }) as Record<string, unknown>
    expect(fourthWiki).toMatchObject({ kind: 'denied', reason: 'provider_concurrency_limit_reached' })

    // 3. Crossref <= 3 req/s rate limit + persisted Retry-After cooldown!
    for (let i = 1; i <= 3; i++) {
      const cr = await t.mutation(reserveAndSealDispatchPermitRef, {
        tokenIdentifier: OWNER_A.tokenIdentifier,
        ...scopeA,
        provider: 'open_database_crossref',
        idempotencyKeyHash: hexHash(`cr0${i}`),
        requestFingerprint: hexHash(`cr1${i}`),
        queryFingerprint: keyedFingerprint(`cr2${i}`),
        nowMs: now + 100 + i * 10,
      }) as { reservationId: Id<'phaseGSearchReservations'>, permitToken: string, revision: number }
      const d = await t.mutation(markPermitDispatchedRef, {
        tokenIdentifier: OWNER_A.tokenIdentifier,
        reservationId: cr.reservationId,
        permitToken: cr.permitToken,
        expectedRevision: cr.revision,
        nowMs: now + 100 + i * 10 + 1,
      }) as Record<string, unknown>
      expect(d.kind).toBe('dispatched')
      await t.mutation(settleReservationRef, {
        tokenIdentifier: OWNER_A.tokenIdentifier,
        reservationId: cr.reservationId,
        permitToken: cr.permitToken,
        settlementIdempotencyKey: `cr-settle-${i}`,
        outcome: 'definitive_no_charge',
        ...(i === 3 ? { retryAfterMs: 30_000, outcomeCode: 'provider_rate_limited' } : {}),
        nowMs: now + 100 + i * 10 + 2,
      })
    }
    // Cooldown persisted on Crossref window blocks reserve until 30s elapse!
    const crCooldownDenied = await t.mutation(reserveAndSealDispatchPermitRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      ...scopeA,
      provider: 'open_database_crossref',
      idempotencyKeyHash: hexHash('cr04'),
      requestFingerprint: hexHash('cr14'),
      queryFingerprint: keyedFingerprint('cr24'),
      nowMs: now + 500,
    }) as Record<string, unknown>
    expect(crCooldownDenied).toMatchObject({ kind: 'denied', reason: 'provider_cooldown_active' })

    // Also test Crossref 4th request within 1s window when no cooldown is set -> provider_rate_limit_reached!
    const tRate = convexTest(schema, modules)
    const { scope: rateScope } = await seedEntitledOwnerAndVoid(tRate, OWNER_A, { now })
    for (let i = 1; i <= 3; i++) {
      const cr = await tRate.mutation(reserveAndSealDispatchPermitRef, {
        tokenIdentifier: OWNER_A.tokenIdentifier,
        ...rateScope,
        provider: 'open_database_crossref',
        idempotencyKeyHash: hexHash(`rt0${i}`),
        requestFingerprint: hexHash(`rt1${i}`),
        queryFingerprint: keyedFingerprint(`rt2${i}`),
        nowMs: now + i * 50,
      }) as { reservationId: Id<'phaseGSearchReservations'>, permitToken: string, revision: number }
      await tRate.mutation(markPermitDispatchedRef, {
        tokenIdentifier: OWNER_A.tokenIdentifier,
        reservationId: cr.reservationId,
        permitToken: cr.permitToken,
        expectedRevision: cr.revision,
        nowMs: now + i * 50 + 1,
      })
      await tRate.mutation(settleReservationRef, {
        tokenIdentifier: OWNER_A.tokenIdentifier,
        reservationId: cr.reservationId,
        permitToken: cr.permitToken,
        settlementIdempotencyKey: `rt-settle-${i}`,
        outcome: 'definitive_no_charge',
        nowMs: now + i * 50 + 2,
      })
    }
    const fourthCr = await tRate.mutation(reserveAndSealDispatchPermitRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      ...rateScope,
      provider: 'open_database_crossref',
      idempotencyKeyHash: hexHash('rt04'),
      requestFingerprint: hexHash('rt14'),
      queryFingerprint: keyedFingerprint('rt24'),
      nowMs: now + 400,
    }) as { reservationId: Id<'phaseGSearchReservations'>, permitToken: string, revision: number }
    const fourthCrDispatch = await tRate.mutation(markPermitDispatchedRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      reservationId: fourthCr.reservationId,
      permitToken: fourthCr.permitToken,
      expectedRevision: fourthCr.revision,
      nowMs: now + 410,
    }) as Record<string, unknown>
    expect(fourthCrDispatch).toMatchObject({ kind: 'denied', reason: 'provider_rate_limited' })

    // 4. Paid Exa Lite exclusive dispatch lease serialization & cost headroom!
    const exa1 = await t.mutation(reserveAndSealDispatchPermitRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      ...scopeA,
      provider: 'web_exa_lite',
      providerAccountKey: 'exa-headroom-acct',
      idempotencyKeyHash: hexHash('ex01'),
      requestFingerprint: hexHash('ex11'),
      queryFingerprint: keyedFingerprint('ex21'),
      nowMs: now + 1_000,
    }) as { reservationId: Id<'phaseGSearchReservations'>, permitToken: string, revision: number }
    const exa2 = await t.mutation(reserveAndSealDispatchPermitRef, {
      tokenIdentifier: OWNER_B.tokenIdentifier,
      ...scopeB,
      provider: 'web_exa_lite',
      providerAccountKey: 'exa-headroom-acct',
      idempotencyKeyHash: hexHash('ex02'),
      requestFingerprint: hexHash('ex12'),
      queryFingerprint: keyedFingerprint('ex22'),
      nowMs: now + 1_010,
    }) as { reservationId: Id<'phaseGSearchReservations'>, permitToken: string, revision: number }

    // 3rd Exa reserve blocked by costHeadroomMicroUsd (12,000 - 4,000 = 8,000 usable -> 2 reserved = full)!
    const exa3HeadroomBlocked = await t.mutation(reserveAndSealDispatchPermitRef, {
      tokenIdentifier: OWNER_B.tokenIdentifier,
      ...scopeB,
      provider: 'web_exa_lite',
      providerAccountKey: 'exa-headroom-acct',
      idempotencyKeyHash: hexHash('ex03'),
      requestFingerprint: hexHash('ex13'),
      queryFingerprint: keyedFingerprint('ex23'),
      nowMs: now + 1_020,
    }) as Record<string, unknown>
    expect(exa3HeadroomBlocked).toMatchObject({ kind: 'denied', reason: 'provider_window_exhausted' })

    // Dispatch exa1 acquires exclusive lease; concurrent exa2 dispatch is denied with dispatch_lease_busy!
    const exa1Disp = await t.mutation(markPermitDispatchedRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      reservationId: exa1.reservationId,
      permitToken: exa1.permitToken,
      expectedRevision: exa1.revision,
      nowMs: now + 1_030,
    }) as Record<string, unknown>
    expect(exa1Disp.kind).toBe('dispatched')

    const exa2LeaseBusy = await t.mutation(markPermitDispatchedRef, {
      tokenIdentifier: OWNER_B.tokenIdentifier,
      reservationId: exa2.reservationId,
      permitToken: exa2.permitToken,
      expectedRevision: exa2.revision,
      nowMs: now + 1_040,
    }) as Record<string, unknown>
    expect(exa2LeaseBusy).toMatchObject({ kind: 'denied', reason: 'dispatch_lease_busy' })

    // Settling exa1 releases the exclusive lease.
    await t.mutation(settleReservationRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      reservationId: exa1.reservationId,
      permitToken: exa1.permitToken,
      settlementIdempotencyKey: 'exa1-settle',
      outcome: 'charged',
      actualChargeMicroUsd: 4_000,
      nowMs: now + 1_050,
    })
    const windowAfterSettle = await t.run(async ctx => await ctx.db
      .query('phaseGSearchProviderWindows')
      .withIndex('by_provider_and_providerAccountKey_and_providerWindowKey', q => q
        .eq('provider', 'web_exa_lite')
        .eq('providerAccountKey', 'exa-headroom-acct')
        .eq('providerWindowKey', '2026-12'))
      .unique())
    expect(windowAfterSettle?.activeDispatchReservationId).toBeUndefined()

    // 5. Legacy searchQuotaBuckets review_required circuit blocks paid admission, and deduplicated alerts are emitted!
    const tLegacy = convexTest(schema, modules)
    const { scope: legacyScope } = await seedEntitledOwnerAndVoid(tLegacy, OWNER_A, { now })
    await tLegacy.run(async (ctx) => {
      await ctx.db.insert('searchQuotaBuckets', {
        userId: '__product__',
        provider: 'tavily_free',
        scopeKind: 'product_month',
        scopeKey: 'product',
        periodKey: '2026-12',
        limit: 1000,
        reservedCredits: 10,
        consumedCredits: 0,
        revision: 1,
        reconciliationStatus: 'review_required',
        createdAt: now,
        updatedAt: now,
      })
    })
    const legacyBlocked = await tLegacy.mutation(reserveAndSealDispatchPermitRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      ...legacyScope,
      provider: 'web_exa_lite',
      idempotencyKeyHash: hexHash('lg01'),
      requestFingerprint: hexHash('lg02'),
      queryFingerprint: keyedFingerprint('lg03'),
      nowMs: now,
    }) as Record<string, unknown>
    expect(legacyBlocked).toMatchObject({ kind: 'denied', reason: 'legacy_search_review_required' })

    // Deduplicated early / near_cap / hard_stop alerts verified in phaseGSearchAlerts.
    const tAlerts = convexTest(schema, modules)
    const { scope: alertScope } = await seedEntitledOwnerAndVoid(tAlerts, OWNER_A, { now })
    await tAlerts.run(async (ctx) => {
      await ctx.db.insert('phaseGSearchBudgetPeriods', {
        storageVersion: LEARN_PHASE_G_STORAGE_VERSION,
        productMonthKey: '2026-12',
        ceilingMicroUsd: PHASE_G_MONTHLY_BUDGET_MICRO_USD,
        reservedMicroUsd: 0,
        consumedMicroUsd: Math.floor(PHASE_G_MONTHLY_BUDGET_MICRO_USD * 0.9),
        unresolvedHoldCount: 0,
        ledgerStatus: 'active',
        revision: 1,
        createdAt: now,
        updatedAt: now,
      })
    })
    for (let i = 1; i <= 2; i++) {
      await tAlerts.mutation(reserveAndSealDispatchPermitRef, {
        tokenIdentifier: OWNER_A.tokenIdentifier,
        ...alertScope,
        provider: 'web_exa_lite',
        idempotencyKeyHash: hexHash(`al0${i}`),
        requestFingerprint: hexHash(`al1${i}`),
        queryFingerprint: keyedFingerprint(`al2${i}`),
        nowMs: now + i * 10,
      })
    }
    const alerts = await tAlerts.run(ctx => ctx.db.query('phaseGSearchAlerts').collect())
    const nearCap = alerts.filter(a => a.alertCode === 'monthly_budget_near_cap')
    expect(nearCap).toHaveLength(1)
    expect(nearCap[0]?.occurrenceCount).toBe(2)
  })

  test('enforces keyed expiring queryFingerprint, per-run publisher $0 permit budget, live-check open-assessment helper, folder-document relevance, and atomic acceptedSnapshotPins delivery (#830 Req 3-5)', async () => {
    const t = convexTest(schema, modules)
    const now = Date.UTC(2026, 11, 13, 12, 0, 0)
    const { scope, folderId } = await seedEntitledOwnerAndVoid(t, OWNER_A, {
      now,
      title: 'Fourier series convergence proofs',
    })

    // 1. Standalone unkeyed sha256: queryFingerprint is rejected; keyed hmac-sha256: succeeds with bounded expiry and NO queryDigest written!
    await expect(t.mutation(reserveAndSealDispatchPermitRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      ...scope,
      provider: 'open_database_wikimedia',
      idempotencyKeyHash: hexHash('kf01'),
      requestFingerprint: hexHash('kf02'),
      queryFingerprint: hexHash('kf03'), // unkeyed sha256!
      nowMs: now,
    })).rejects.toThrow(/Invalid keyed query fingerprint/u)

    const keyedFp = await computeKeyedQueryFingerprint({
      tokenIdentifier: OWNER_A.tokenIdentifier,
      scopeKey: `blueprint:${scope.learningVoidId}:${scope.blueprintRevisionId}`,
      provider: 'open_database_wikimedia',
      normalizedQuery: 'fourier series convergence',
    })
    expect(keyedFp).toMatch(/^hmac-sha256:[a-f0-9]{64}$/u)
    const keyedRes = await t.mutation(reserveAndSealDispatchPermitRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      ...scope,
      provider: 'open_database_wikimedia',
      idempotencyKeyHash: hexHash('kf11'),
      requestFingerprint: hexHash('kf12'),
      queryFingerprint: keyedFp,
      nowMs: now,
    }) as { reservationId: Id<'phaseGSearchReservations'>, permitToken: string, revision: number }
    const storedKeyed = await t.run(ctx => ctx.db.get(keyedRes.reservationId))
    expect(storedKeyed?.queryDigest).toBeUndefined()
    expect(storedKeyed?.queryFingerprint).toBe(keyedFp)
    expect(storedKeyed?.queryFingerprintExpiresAt).toBe(now + PHASE_G_QUERY_FINGERPRINT_TTL_MS)

    // Dispatch + settle so row stays non-released, then sweep after 24h TTL purges queryFingerprint!
    await t.mutation(markPermitDispatchedRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      reservationId: keyedRes.reservationId,
      permitToken: keyedRes.permitToken,
      expectedRevision: keyedRes.revision,
      nowMs: now + 100,
    })
    await t.mutation(settleReservationRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      reservationId: keyedRes.reservationId,
      permitToken: keyedRes.permitToken,
      settlementIdempotencyKey: 'kf-settle',
      outcome: 'definitive_no_charge',
      nowMs: now + 200,
    })
    const purgeResult = await t.mutation(expireUndispatchedReservationsRef, {
      nowMs: now + PHASE_G_QUERY_FINGERPRINT_TTL_MS + 1,
    }) as { purgedFingerprints: number }
    expect(purgeResult.purgedFingerprints).toBeGreaterThanOrEqual(1)
    const purgedRow = await t.run(ctx => ctx.db.get(keyedRes.reservationId))
    expect(purgedRow?.queryFingerprint).toBeUndefined()
    expect(purgedRow?.queryFingerprintExpiresAt).toBeUndefined()

    // 2. Per-run publisher_safe_fetch $0 single-use permit caps egress at PHASE_G_PUBLISHER_FETCH_RUN_BUDGET (12).
    const runKey = hexHash('run1')
    expect(PHASE_G_PUBLISHER_FETCH_RUN_BUDGET).toBe(12)
    for (let i = 1; i <= PHASE_G_PUBLISHER_FETCH_RUN_BUDGET; i++) {
      const tag = i.toString(16).padStart(4, '0')
      const p = await t.mutation(reserveAndSealDispatchPermitRef, {
        tokenIdentifier: OWNER_A.tokenIdentifier,
        ...scope,
        provider: 'publisher_safe_fetch',
        discoveryRunKey: runKey,
        idempotencyKeyHash: hexHash(`aa${tag}`),
        requestFingerprint: hexHash(`bb${tag}`),
        queryFingerprint: keyedFingerprint(`cc${tag}`),
        nowMs: now + 1_000 + i,
      }) as Record<string, unknown>
      expect(p.kind).toBe('admitted')
      expect(p.maxChargeMicroUsd).toBe(0)
    }
    const thirteenth = await t.mutation(reserveAndSealDispatchPermitRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      ...scope,
      provider: 'publisher_safe_fetch',
      discoveryRunKey: runKey,
      idempotencyKeyHash: hexHash('pb99'),
      requestFingerprint: hexHash('pb98'),
      queryFingerprint: keyedFingerprint('pb97'),
      nowMs: now + 2_000,
    }) as Record<string, unknown>
    expect(thirteenth).toMatchObject({ kind: 'denied', reason: 'publisher_fetch_budget_exhausted' })

    // 3. Live open-assessment predicate: active test_open blocks discovery, while elapsed,
    // cancelled, closed, or already-submitted test_open rows do NOT block discovery!
    const tAssess = convexTest(schema, modules)
    const { scope: assessScope } = await seedEntitledOwnerAndVoid(tAssess, OWNER_A, { now, title: 'Linear transformations of vector spaces' })
    const { oppId, seededSubmissionId } = await tAssess.run(async (ctx) => {
      const seeded = await seedMeasurementStorage(ctx, OWNER_A.tokenIdentifier)
      const oppRow = await ctx.db.get(seeded.rows.learnAssessmentOpportunities)
      await ctx.db.patch(seeded.rows.learnAssessmentOpportunities, {
        phase: 'test_open',
        submissionId: undefined,
        closeAt: now + 60_000,
      })
      return { oppId: seeded.rows.learnAssessmentOpportunities, seededSubmissionId: oppRow?.submissionId }
    })
    // While live (now < closeAt, unsubmitted, uncancelled): blocks discovery!
    const blockedLive = await tAssess.query(prepareDiscoveryContextRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      ...assessScope,
      nowMs: now + 10_000,
    }) as Record<string, unknown>
    expect(blockedLive).toMatchObject({ admitted: false, reason: 'assessment_help_denied' })
    // Once elapsed (now >= closeAt): does NOT block discovery!
    const unblockedElapsed = await tAssess.query(prepareDiscoveryContextRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      ...assessScope,
      nowMs: now + 60_000,
    }) as Record<string, unknown>
    expect(unblockedElapsed).toMatchObject({ admitted: true })
    // When cancelled by learner before closeAt: does NOT block discovery!
    await tAssess.run(ctx => ctx.db.patch(oppId, { pilotLearnerCancelledAt: now + 5_000 }))
    const unblockedCancelled = await tAssess.query(prepareDiscoveryContextRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      ...assessScope,
      nowMs: now + 10_000,
    }) as Record<string, unknown>
    expect(unblockedCancelled).toMatchObject({ admitted: true })
    // When submissionId is already recorded on test_open: does NOT block discovery!
    await tAssess.run(ctx => ctx.db.patch(oppId, { pilotLearnerCancelledAt: undefined, submissionId: seededSubmissionId }))
    const unblockedSubmitted = await tAssess.query(prepareDiscoveryContextRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      ...assessScope,
      nowMs: now + 10_000,
    }) as Record<string, unknown>
    expect(unblockedSubmitted).toMatchObject({ admitted: true })

    // 4. Objective-gap relevance (including folder_document T0) + atomic commitDiscoveryDeliveryAuthority
    // verifying acceptedSnapshotPins in the SAME transaction as deliverHelp!
    const { matchingSnapId } = await t.run(async (ctx) => {
      // Unrelated accepted source (about Roman history) -> MUST NOT satisfy Fourier Series gap!
      const unrelatedId = await ctx.db.insert('learnSourceIdentities', {
        userId: OWNER_A.tokenIdentifier,
        learningVoidId: scope.learningVoidId,
        origin: 'user_url',
        externalKey: 'unrelated-rome',
        publicLocator: 'https://example.org/roman-history',
      })
      await ctx.db.insert('learnSourceSnapshots', {
        userId: OWNER_A.tokenIdentifier,
        sourceIdentityId: unrelatedId,
        learningVoidId: scope.learningVoidId,
        blueprintRevisionId: scope.blueprintRevisionId,
        revision: 1,
        recordRevision: 1,
        status: 'user_accepted',
        effectiveStatus: 'user_accepted',
        publicLocator: 'https://example.org/roman-history',
        filename: 'Roman Republic History Notes',
        contentHash: 'hash-rome',
        contentType: 'text/html',
        rightsStatus: 'permitted',
        createdAt: now,
      })

      // Matching folder_document T0 source (about Fourier Series Convergence) -> INCLUDED & pinned!
      const docId = await ctx.db.insert('documents', {
        userId: OWNER_A.tokenIdentifier,
        folderId,
        filename: 'Fourier Series Convergence Lecture.pdf',
        status: 'success',
        mimeType: 'application/pdf',
        fileSize: 1024,
        contentHash: 'hash-fourier-doc',
      })
      const folderSourceId = await ctx.db.insert('learnSourceIdentities', {
        userId: OWNER_A.tokenIdentifier,
        learningVoidId: scope.learningVoidId,
        origin: 'folder_document',
        folderDocumentId: docId,
        externalKey: `folder_doc:${docId}`,
        publicLocator: `folder://document/${docId}`,
      })
      const snapId = await ctx.db.insert('learnSourceSnapshots', {
        userId: OWNER_A.tokenIdentifier,
        sourceIdentityId: folderSourceId,
        learningVoidId: scope.learningVoidId,
        blueprintRevisionId: scope.blueprintRevisionId,
        revision: 1,
        recordRevision: 1,
        status: 'user_accepted',
        effectiveStatus: 'user_accepted',
        publicLocator: `folder://document/${docId}`,
        filename: 'Fourier Series Convergence Lecture.pdf',
        contentHash: 'hash-fourier-doc',
        contentType: 'application/pdf',
        rightsStatus: 'permitted',
        createdAt: now,
      })
      return { matchingSnapId: snapId }
    })

    const prepared = await t.query(prepareDiscoveryContextRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      ...scope,
      nowMs: now + 3_000,
    }) as {
      admitted: boolean
      derivedSearchQuery: string
      existingAcceptedCandidates: Array<{ title: string, sourceKind?: string }>
      acceptedSnapshotPins: Array<{ sourceSnapshotId: Id<'learnSourceSnapshots'>, expectedRevision: number, expectedRecordRevision?: number, expectedContentHash?: string }>
    }
    expect(prepared.admitted).toBe(true)
    expect(prepared.derivedSearchQuery.toLowerCase()).toContain('fourier')
    expect(prepared.existingAcceptedCandidates).toHaveLength(1)
    expect(prepared.existingAcceptedCandidates[0]).toMatchObject({
      title: 'Fourier Series Convergence Lecture.pdf',
      sourceKind: 'folder_document',
    })
    expect(prepared.acceptedSnapshotPins).toHaveLength(1)

    // Atomic delivery commit succeeds while pinned snapshot is intact...
    const owner = t.withIdentity(OWNER_A)
    const commitOk = await owner.mutation(commitDiscoveryDeliveryAuthorityRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      teachingScope: { kind: 'blueprint', ...scope },
      acceptedSnapshotPins: prepared.acceptedSnapshotPins,
      deliverHelp: true,
      idempotencyKey: 'atomic-commit-ok-1',
      nowMs: now + 3_100,
    }) as Record<string, unknown>
    expect(commitOk).toMatchObject({ admitted: true })

    // ...and FAILS CLOSED in the same transaction if the pinned snapshot is revoked mid-flight!
    await t.run(ctx => ctx.db.patch(matchingSnapId, { status: 'rejected', effectiveStatus: 'rejected', revision: 2 }))
    const commitRevoked = await owner.mutation(commitDiscoveryDeliveryAuthorityRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      teachingScope: { kind: 'blueprint', ...scope },
      acceptedSnapshotPins: prepared.acceptedSnapshotPins,
      deliverHelp: true,
      idempotencyKey: 'atomic-commit-revoked-2',
      nowMs: now + 3_200,
    }) as Record<string, unknown>
    expect(commitRevoked).toMatchObject({ admitted: false, reason: 'accepted_source_revoked_before_delivery' })
  })

  test('M1 & #23: off-mode replay compatibility for legacy args/envelopes and 0-DB-read contract for every new learnPhaseGSearch endpoint', async () => {
    const t = convexTest(schema, modules)
    const now = Date.UTC(2026, 11, 9, 12, 0, 0)
    const { scope } = await seedEntitledOwnerAndVoid(t, OWNER_A, { now, seedProfiles: false })

    phaseGFlags.enabled = false
    const owner = t.withIdentity(OWNER_A)

    const metrics = await owner.mutation(async (ctx) => {
      // M1: prepareDiscoveryContext returns exact 5-key base disabled envelope
      const prep = await ctx.runQuery(prepareDiscoveryContextRef, {
        tokenIdentifier: OWNER_A.tokenIdentifier,
        learningVoidId: scope.learningVoidId,
        blueprintRevisionId: scope.blueprintRevisionId,
        expectedVoidRevision: 1,
        expectedBlueprintRecordRevision: 1,
        nowMs: now,
      })
      // M1: reserveAndSealDispatchPermit accepts legacy queryDigest alongside queryFingerprint
      const resLegacy = await ctx.runMutation(reserveAndSealDispatchPermitRef, {
        tokenIdentifier: OWNER_A.tokenIdentifier,
        learningVoidId: scope.learningVoidId,
        blueprintRevisionId: scope.blueprintRevisionId,
        expectedVoidRevision: 1,
        expectedBlueprintRecordRevision: 1,
        provider: 'web_exa_lite',
        idempotencyKeyHash: hexHash('m101'),
        requestFingerprint: hexHash('m102'),
        queryDigest: hexHash('m103'),
        nowMs: now,
      })
      // #23: All newly added learnPhaseGSearch endpoints execute 0 DB queries/reads/writes when off
      const prof = await ctx.runMutation(upsertApprovedProviderProfileRef, {
        provider: 'web_exa_lite',
        providerAccountKey: TEST_EXA_ACCOUNT,
        profileVersion: 'v-off-1',
        approvalStatus: 'approved',
        approvedBy: 'ops',
        billingMode: 'paid',
        windowKind: 'utc_month',
        windowStartsAt: now,
        windowEndsAt: now + 86_400_000,
        providerWindowKey: '2026-12',
        maxRequestsPerWindow: 100,
        maxSpendMicroUsdPerWindow: 100_000,
        maxChargeMicroUsdPerRequest: 4_000,
        costHeadroomMicroUsd: 0,
        maxConcurrentDispatches: 1,
        rateLimitRequests: 10,
        rateLimitWindowMs: 60_000,
        requireDispatchLease: true,
        enabled: true,
        nowMs: now,
      })
      const sharedStore = await ctx.runMutation(internal.learnPhaseGSearch.storeVerifiedSharedPublicSource, {
        canonicalUrl: 'https://openstax.org/books/off-check',
        publicLocator: 'https://openstax.org/books/off-check',
        title: 'Off Check',
        attribution: 'OpenStax',
        rightsProvenance: 'html_license',
        contentHash: 'h-off',
        contentType: 'text/html',
        verifiedExcerpt: 'Off check excerpt',
        nowMs: now,
      })
      const inv = await ctx.runMutation(internal.learnPhaseGSearch.invalidateSharedPublicSourceRights, {
        urls: ['https://openstax.org/books/off-check'],
      })
      const commitOff = await ctx.runMutation(commitDiscoveryDeliveryAuthorityRef, {
        tokenIdentifier: OWNER_A.tokenIdentifier,
        teachingScope: { kind: 'blueprint', ...scope },
        acceptedSnapshotPins: [],
        deliverHelp: true,
        idempotencyKey: 'off-commit-1',
        nowMs: now,
      })
      const tx = await ctx.meta.getTransactionMetrics()
      return {
        prep,
        resLegacy,
        prof,
        sharedStore,
        inv,
        commitOff,
        queries: tx.databaseQueries.used,
        reads: tx.documentsRead.used,
        writes: tx.documentsWritten.used,
      }
    })

    expect(metrics.queries).toBe(0)
    expect(metrics.reads).toBe(0)
    expect(metrics.writes).toBe(0)
    expect(Object.keys(metrics.prep as Record<string, unknown>).sort()).toEqual([
      'admitted',
      'enabled',
      'existingAcceptedCandidates',
      'existingAcceptedExcludeUrls',
      'reason',
    ])
    expect(metrics.prep).toEqual({
      enabled: false,
      admitted: false,
      reason: 'phase_g_disabled',
      existingAcceptedExcludeUrls: [],
      existingAcceptedCandidates: [],
    })
    expect(metrics.resLegacy).toMatchObject({ kind: 'denied', reason: 'phase_g_disabled' })
    expect(metrics.prof).toEqual({ kind: 'disabled' })
    expect(metrics.sharedStore).toEqual({ kind: 'disabled' })
    expect(metrics.inv).toEqual({ kind: 'disabled', invalidatedShared: 0, invalidatedOwnerSources: 0 })
    expect(metrics.commitOff).toEqual({ admitted: false, reason: 'phase_g_disabled' })
  })

  test('M2: rollback replay of pinned-base (v1) settlement & reconciliation receipts succeeds without false idempotency mismatch', async () => {
    const t = convexTest(schema, modules)
    const now = Date.UTC(2026, 11, 9, 12, 0, 0)
    const { scope } = await seedEntitledOwnerAndVoid(t, OWNER_A, { now })

    // 1. Legacy v1 settlement replay (stored receipt digest omitted estimatedChargeMicroUsd & settlementReceiptVersion)
    const res1 = await t.mutation(reserveAndSealDispatchPermitRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      ...scope,
      provider: 'web_exa_lite',
      idempotencyKeyHash: hexHash('m201'),
      requestFingerprint: hexHash('m202'),
      queryFingerprint: keyedFingerprint('m203'),
      nowMs: now,
    }) as { reservationId: Id<'phaseGSearchReservations'>, permitToken: string, revision: number }
    await t.mutation(markPermitDispatchedRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      reservationId: res1.reservationId,
      permitToken: res1.permitToken,
      expectedRevision: res1.revision,
      nowMs: now + 50,
    })
    await t.mutation(settleReservationRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      reservationId: res1.reservationId,
      permitToken: res1.permitToken,
      settlementIdempotencyKey: 'v1-settle-key',
      outcome: 'charged',
      actualChargeMicroUsd: 4_000,
      resultCount: 2,
      nowMs: now + 100,
    })
    // Simulate a pinned-base v1 stored settlement receipt digest (pre-estimatedChargeMicroUsd, sha256: prefixed)
    const legacySettleDigest = await (async (payload: string) => {
      const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(payload))
      return `sha256:${Array.from(new Uint8Array(buf), b => b.toString(16).padStart(2, '0')).join('')}`
    })(JSON.stringify({
      outcome: 'charged',
      actualChargeMicroUsd: 4_000,
      outcomeCode: null,
    }))
    await t.run(async (ctx) => {
      await ctx.db.patch(res1.reservationId, {
        settlementReceiptVersion: undefined,
        settlementOutcomeDigest: legacySettleDigest,
      })
    })
    phaseGFlags.enabled = false
    const v1SettleReplay = await t.mutation(settleReservationRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      reservationId: res1.reservationId,
      permitToken: res1.permitToken,
      settlementIdempotencyKey: 'v1-settle-key',
      outcome: 'charged',
      actualChargeMicroUsd: 4_000,
      resultCount: 2,
      nowMs: now + 150,
    }) as Record<string, unknown>
    expect(v1SettleReplay).toMatchObject({ kind: 'replayed', status: 'settled_charged' })

    // 2. Legacy v1 reconciliation replay (pre-billingEvidenceId & pre-providerAccountKey)
    phaseGFlags.enabled = true
    const res2 = await t.mutation(reserveAndSealDispatchPermitRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      ...scope,
      provider: 'web_exa_lite',
      idempotencyKeyHash: hexHash('m211'),
      requestFingerprint: hexHash('m212'),
      queryFingerprint: keyedFingerprint('m213'),
      nowMs: now + 200,
    }) as { reservationId: Id<'phaseGSearchReservations'>, permitToken: string, revision: number }
    await t.mutation(markPermitDispatchedRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      reservationId: res2.reservationId,
      permitToken: res2.permitToken,
      expectedRevision: res2.revision,
      nowMs: now + 250,
    })
    await t.mutation(settleReservationRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      reservationId: res2.reservationId,
      permitToken: res2.permitToken,
      settlementIdempotencyKey: 'v1-ambig-key',
      outcome: 'ambiguous_timeout',
      nowMs: now + 300,
    })
    await t.mutation(reconcileAmbiguousHoldRef, {
      reservationId: res2.reservationId,
      reconciliationIdempotencyKey: 'v1-reconcile-key',
      billingEvidenceId: 'v2-ev-initial',
      provider: 'web_exa_lite',
      providerAccountKey: TEST_EXA_ACCOUNT,
      providerWindowKey: '2026-12',
      productMonthKey: '2026-12',
      confirmedChargeMicroUsd: 0,
      evidenceSource: 'legacy_invoice',
      observedIntervalStartAt: now + 200,
      observedIntervalEndAt: now + 300,
      nowMs: now + 400,
    })
    // Simulate a pinned-base v1 stored reconciliation receipt digest (no billingEvidenceId / providerAccountKey, sha256: prefixed)
    const legacyReconcileDigest = await (async (payload: string) => {
      const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(payload))
      return `sha256:${Array.from(new Uint8Array(buf), b => b.toString(16).padStart(2, '0')).join('')}`
    })(JSON.stringify({
      provider: 'web_exa_lite',
      providerWindowKey: '2026-12',
      productMonthKey: '2026-12',
      billedProductMonthKey: '2026-12',
      confirmedChargeMicroUsd: 0,
      evidenceSource: 'legacy_invoice',
    }))
    await t.run(async (ctx) => {
      await ctx.db.patch(res2.reservationId, {
        reconciliationReceiptVersion: undefined,
        reconciliationEvidenceDigest: legacyReconcileDigest,
      })
    })
    phaseGFlags.enabled = false
    const v1ReconcileReplay = await t.mutation(reconcileAmbiguousHoldRef, {
      reservationId: res2.reservationId,
      reconciliationIdempotencyKey: 'v1-reconcile-key',
      provider: 'web_exa_lite',
      providerWindowKey: '2026-12',
      productMonthKey: '2026-12',
      confirmedChargeMicroUsd: 0,
      evidenceSource: 'legacy_invoice',
      nowMs: now + 450,
    }) as Record<string, unknown>
    expect(v1ReconcileReplay).toMatchObject({ kind: 'replayed', status: 'settled_no_charge' })
  })

  test('M5, M6, M7, M9: rejects underfunded Exa profile, tracks boundary-independent plausibleChargeMonthKeys rollover, requires bound billing evidence, and enforces immutable profile revisions', async () => {
    const t = convexTest(schema, modules)
    const novNearEnd = Date.UTC(2026, 10, 30, 23, 55, 0) // 5 minutes before UTC month end!
    const novExactEnd = utcMonthEndMs('2026-11') // NO window overlap into 2026-12!
    const decStart = Date.UTC(2026, 11, 1, 0, 1, 0)
    const { scope: scopeA } = await seedEntitledOwnerAndVoid(t, OWNER_A, { now: novNearEnd, seedProfiles: false })
    const { scope: scopeB } = await seedEntitledOwnerAndVoid(t, OWNER_B, { now: novNearEnd, seedProfiles: false })

    // M5: Reject underfunded paid Exa profile (< 4,000 micro-USD) at profile approval!
    await expect(t.mutation(upsertApprovedProviderProfileRef, {
      provider: 'web_exa_lite',
      providerAccountKey: 'exa-underfunded',
      profileVersion: 'exa-bad-v1',
      approvalStatus: 'approved',
      approvedBy: 'ops',
      billingMode: 'paid',
      windowKind: 'utc_month',
      windowStartsAt: utcMonthStartMs('2026-11'),
      windowEndsAt: novExactEnd,
      providerWindowKey: '2026-11',
      maxRequestsPerWindow: 100,
      maxSpendMicroUsdPerWindow: PHASE_G_MONTHLY_BUDGET_MICRO_USD,
      maxChargeMicroUsdPerRequest: 2_500, // underfunded!
      costHeadroomMicroUsd: 0,
      maxConcurrentDispatches: 1,
      rateLimitRequests: 10,
      rateLimitWindowMs: 60_000,
      requireDispatchLease: true,
      enabled: true,
      nowMs: novNearEnd,
    })).rejects.toThrow(/maxChargeMicroUsdPerRequest >= 4000/u)

    // Seed valid November + December profiles where November's windowEndsAt === utcMonthEndMs('2026-11') (NO overlap!)
    await seedApprovedProfiles(t, { now: novNearEnd, monthKeys: ['2026-11', '2026-12'], exaAccountKey: 'exa-m6-acct' })

    // M9: In-place mutation of pricing/limits/endpoint/credential on an existing approved profileVersion MUST be rejected!
    await expect(t.mutation(upsertApprovedProviderProfileRef, {
      provider: 'web_exa_lite',
      providerAccountKey: 'exa-m6-acct',
      profileVersion: 'exa-2026-11-v1',
      approvalStatus: 'approved',
      approvedBy: 'ops',
      billingMode: 'paid',
      windowKind: 'utc_month',
      windowStartsAt: utcMonthStartMs('2026-11'),
      windowEndsAt: novExactEnd,
      providerWindowKey: '2026-11',
      maxRequestsPerWindow: 999, // mutated!
      maxSpendMicroUsdPerWindow: PHASE_G_MONTHLY_BUDGET_MICRO_USD,
      maxChargeMicroUsdPerRequest: 4_000,
      costHeadroomMicroUsd: 0,
      maxConcurrentDispatches: 1,
      rateLimitRequests: 10,
      rateLimitWindowMs: 60_000,
      requireDispatchLease: true,
      enabled: true,
      nowMs: novNearEnd + 1,
    })).rejects.toThrow(/immutable/u)

    // M5 defense-in-depth at reserve time: if a corrupted/legacy DB profile row has < 4_000, reserve denies it!
    const tCorruptProf = convexTest(schema, modules)
    const { scope: corruptScope } = await seedEntitledOwnerAndVoid(tCorruptProf, OWNER_A, { now: novNearEnd })
    await tCorruptProf.run(async (ctx) => {
      const profiles = await ctx.db.query('phaseGProviderProfiles').collect()
      for (const p of profiles) {
        if (p.provider === 'web_exa_lite') await ctx.db.patch(p._id, { maxChargeMicroUsdPerRequest: 2_000 })
      }
    })
    const deniedUnderfunded = await tCorruptProf.mutation(reserveAndSealDispatchPermitRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      ...corruptScope,
      provider: 'web_exa_lite',
      idempotencyKeyHash: hexHash('m501'),
      requestFingerprint: hexHash('m502'),
      queryFingerprint: keyedFingerprint('m503'),
      nowMs: novNearEnd + 5,
    })
    expect(deniedUnderfunded).toMatchObject({ kind: 'denied', reason: 'provider_profile_corrupt' })

    // M6: Dispatch at 23:55 UTC (within 15-min UTC boundary window) even though providerWindowEndsAt === novExactEnd
    // persists plausibleChargeMonthKeys: ['2026-11', '2026-12'], carries exposure into 2026-12, and reconciles to 2026-12!
    const m6Res = await t.mutation(reserveAndSealDispatchPermitRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      ...scopeA,
      provider: 'web_exa_lite',
      providerAccountKey: 'exa-m6-acct',
      idempotencyKeyHash: hexHash('m601'),
      requestFingerprint: hexHash('m602'),
      queryFingerprint: keyedFingerprint('m603'),
      nowMs: novNearEnd,
    }) as { reservationId: Id<'phaseGSearchReservations'>, permitToken: string, revision: number }
    await t.mutation(markPermitDispatchedRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      reservationId: m6Res.reservationId,
      permitToken: m6Res.permitToken,
      expectedRevision: m6Res.revision,
      nowMs: novNearEnd + 1_000,
    })
    await t.mutation(settleReservationRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      reservationId: m6Res.reservationId,
      permitToken: m6Res.permitToken,
      settlementIdempotencyKey: 'm6-settle-rollover',
      outcome: 'charged',
      actualChargeMicroUsd: 3_000,
      providerRequestId: 'exa-req-m6-exact',
      resultCount: 2,
      nowMs: decStart,
    })
    const m6Doc = await t.run(ctx => ctx.db.get(m6Res.reservationId))
    expect(m6Doc?.plausibleChargeMonthKeys).toEqual(['2026-11', '2026-12'])
    expect(m6Doc?.rolloverCarryoverUntilMonthKey).toBe('2026-12')

    const decCarry = await t.query(getBudgetLedgerStatusRef, { productMonthKey: '2026-12' })
    expect(decCarry).toMatchObject({ carryoverMicroUsd: 4_000, carryoverCount: 1 })

    // M7: Reconciling without providerAccountKey or without requestId/interval binding MUST fail closed!
    await expect(t.mutation(reconcileAmbiguousHoldRef, {
      reservationId: m6Res.reservationId,
      reconciliationIdempotencyKey: 'm7-no-acct',
      billingEvidenceId: 'm7-ev-1',
      provider: 'web_exa_lite',
      providerWindowKey: '2026-11',
      productMonthKey: '2026-11',
      billedProductMonthKey: '2026-12',
      confirmedChargeMicroUsd: 3_000,
      evidenceSource: 'exa_invoice',
      nowMs: decStart + 1_000,
    })).rejects.toThrow(/requires explicit providerAccountKey/u)

    await expect(t.mutation(reconcileAmbiguousHoldRef, {
      reservationId: m6Res.reservationId,
      reconciliationIdempotencyKey: 'm7-no-binding',
      billingEvidenceId: 'm7-ev-2',
      provider: 'web_exa_lite',
      providerAccountKey: 'exa-m6-acct',
      providerWindowKey: '2026-11',
      productMonthKey: '2026-11',
      billedProductMonthKey: '2026-12',
      confirmedChargeMicroUsd: 3_000,
      evidenceSource: 'exa_invoice',
      nowMs: decStart + 1_000,
    })).rejects.toThrow(/requires binding to reservation providerRequestId/u)

    // M7: Overlapping unattributed dispatch in interval rejects interval-based binding!
    const overlapRes = await t.mutation(reserveAndSealDispatchPermitRef, {
      tokenIdentifier: OWNER_B.tokenIdentifier,
      ...scopeB,
      provider: 'web_exa_lite',
      providerAccountKey: 'exa-m6-acct',
      idempotencyKeyHash: hexHash('m701'),
      requestFingerprint: hexHash('m702'),
      queryFingerprint: keyedFingerprint('m703'),
      nowMs: novNearEnd + 2_000,
    }) as { reservationId: Id<'phaseGSearchReservations'>, permitToken: string, revision: number }
    await t.mutation(markPermitDispatchedRef, {
      tokenIdentifier: OWNER_B.tokenIdentifier,
      reservationId: overlapRes.reservationId,
      permitToken: overlapRes.permitToken,
      expectedRevision: overlapRes.revision,
      nowMs: novNearEnd + 2_500,
    })
    await t.mutation(settleReservationRef, {
      tokenIdentifier: OWNER_B.tokenIdentifier,
      reservationId: overlapRes.reservationId,
      permitToken: overlapRes.permitToken,
      settlementIdempotencyKey: 'm7-overlap-ambig',
      outcome: 'ambiguous_timeout',
      nowMs: novNearEnd + 3_000,
    })
    await expect(t.mutation(reconcileAmbiguousHoldRef, {
      reservationId: overlapRes.reservationId,
      reconciliationIdempotencyKey: 'm7-ambig-overlap-reject',
      billingEvidenceId: 'm7-ev-overlap',
      provider: 'web_exa_lite',
      providerAccountKey: 'exa-m6-acct',
      providerWindowKey: '2026-11',
      productMonthKey: '2026-11',
      confirmedChargeMicroUsd: 0,
      evidenceSource: 'exa_invoice',
      observedIntervalStartAt: novNearEnd,
      observedIntervalEndAt: novNearEnd + 5_000, // encloses BOTH m6Res and overlapRes!
      nowMs: decStart + 1_500,
    })).rejects.toThrow(/overlaps another unattributed dispatch/u)

    // M6 + M7 + A14: Reconcile m6Res into 2026-12 via exact providerRequestId binding -> updates BOTH budget AND lane counters!
    await t.mutation(reconcileAmbiguousHoldRef, {
      reservationId: m6Res.reservationId,
      reconciliationIdempotencyKey: 'm6-reconcile-dec-ok',
      billingEvidenceId: 'm6-ev-dec-ok',
      provider: 'web_exa_lite',
      providerAccountKey: 'exa-m6-acct',
      providerWindowKey: '2026-11',
      productMonthKey: '2026-11',
      billedProductMonthKey: '2026-12',
      providerRequestId: 'exa-req-m6-exact',
      confirmedChargeMicroUsd: 3_000,
      evidenceSource: 'exa_invoice',
      nowMs: decStart + 2_000,
    })
    const [novLane, decLane] = await t.run(async ctx => Promise.all([
      ctx.db.query('phaseGSearchLaneCounters').withIndex('by_productMonthKey_and_lane', q => q.eq('productMonthKey', '2026-11').eq('lane', 'web_exa_lite')).unique(),
      ctx.db.query('phaseGSearchLaneCounters').withIndex('by_productMonthKey_and_lane', q => q.eq('productMonthKey', '2026-12').eq('lane', 'web_exa_lite')).unique(),
    ]))
    expect(novLane?.totalChargedMicroUsd).toBe(0)
    expect(decLane?.totalChargedMicroUsd).toBe(3_000)
  })

  test('A1, A3, A11, A12, A14: native Crossref 3/s cap, account-scoped >1h cooldown pause, bidirectional learnV2Search fair-use, rollback retention, indexed scans >16/32 rows, and configurable alert policy', async () => {
    const t = convexTest(schema, modules)
    const now = Date.UTC(2026, 11, 10, 12, 0, 0)
    const { scope } = await seedEntitledOwnerAndVoid(t, OWNER_A, { now })

    // A1: Override Crossref profile with loose 60/60s window; native <= 3 req/1s ceiling STILL enforces cap on 4th dispatch!
    await t.mutation(upsertApprovedProviderProfileRef, {
      provider: 'open_database_crossref',
      providerAccountKey: 'keyless-approved',
      profileVersion: 'crossref-loose-v2',
      approvalStatus: 'approved',
      approvedBy: 'ops',
      billingMode: 'free',
      windowKind: 'utc_month',
      windowStartsAt: utcMonthStartMs('2026-12'),
      windowEndsAt: utcMonthEndMs('2026-12'),
      providerWindowKey: '2026-12',
      maxRequestsPerWindow: 100_000,
      maxSpendMicroUsdPerWindow: 0,
      maxChargeMicroUsdPerRequest: 0,
      costHeadroomMicroUsd: 0,
      maxConcurrentDispatches: 3,
      rateLimitRequests: 60,
      rateLimitWindowMs: 60_000,
      requireDispatchLease: false,
      enabled: true,
      supersedeActive: true,
      nowMs: now,
    })
    for (let i = 0; i < 3; i++) {
      const p = await t.mutation(reserveAndSealDispatchPermitRef, {
        tokenIdentifier: OWNER_A.tokenIdentifier,
        ...scope,
        provider: 'open_database_crossref',
        idempotencyKeyHash: hexHash(`a1c${i}`),
        requestFingerprint: hexHash(`a1f${i}`),
        queryFingerprint: keyedFingerprint(`a1q${i}`),
        nowMs: now + i * 10,
      }) as { reservationId: Id<'phaseGSearchReservations'>, permitToken: string, revision: number }
      const d = await t.mutation(markPermitDispatchedRef, {
        tokenIdentifier: OWNER_A.tokenIdentifier,
        reservationId: p.reservationId,
        permitToken: p.permitToken,
        expectedRevision: p.revision,
        nowMs: now + i * 10 + 5,
      })
      expect(d.kind).toBe('dispatched')
      // Settle immediately so concurrency stays < 3 and the 4th dispatch hits the native 3 req/1s rolling ceiling!
      await t.mutation(settleReservationRef, {
        tokenIdentifier: OWNER_A.tokenIdentifier,
        reservationId: p.reservationId,
        permitToken: p.permitToken,
        settlementIdempotencyKey: `a1-crossref-settle-${i}`,
        outcome: 'charged',
        actualChargeMicroUsd: 0,
        resultCount: 1,
        nowMs: now + i * 10 + 7,
      })
    }
    const p4 = await t.mutation(reserveAndSealDispatchPermitRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      ...scope,
      provider: 'open_database_crossref',
      idempotencyKeyHash: hexHash('a1c4'),
      requestFingerprint: hexHash('a1f4'),
      queryFingerprint: keyedFingerprint('a1q4'),
      nowMs: now + 50,
    }) as { reservationId: Id<'phaseGSearchReservations'>, permitToken: string, revision: number }
    const d4 = await t.mutation(markPermitDispatchedRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      reservationId: p4.reservationId,
      permitToken: p4.permitToken,
      expectedRevision: p4.revision,
      nowMs: now + 55,
    })
    expect(d4).toMatchObject({ kind: 'denied', reason: 'provider_rate_limited' })

    // A1: >1h Retry-After (7200s) honors FULL 2h cooldown on account state AND sets account status to review_required!
    const wRes = await t.mutation(reserveAndSealDispatchPermitRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      ...scope,
      provider: 'open_database_wikimedia',
      idempotencyKeyHash: hexHash('a1w1'),
      requestFingerprint: hexHash('a1w2'),
      queryFingerprint: keyedFingerprint('a1w3'),
      nowMs: now + 100,
    }) as { reservationId: Id<'phaseGSearchReservations'>, permitToken: string, revision: number }
    await t.mutation(markPermitDispatchedRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      reservationId: wRes.reservationId,
      permitToken: wRes.permitToken,
      expectedRevision: wRes.revision,
      nowMs: now + 110,
    })
    await t.mutation(settleReservationRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      reservationId: wRes.reservationId,
      permitToken: wRes.permitToken,
      settlementIdempotencyKey: 'a1-2h-cooldown',
      outcome: 'definitive_no_charge',
      retryAfterMs: 7_200_000,
      nowMs: now + 120,
    })
    const acctState = await t.run(ctx => ctx.db
      .query('phaseGProviderAccountStates')
      .withIndex('by_provider_and_providerAccountKey', q => q
        .eq('provider', 'open_database_wikimedia')
        .eq('providerAccountKey', 'keyless-approved'))
      .unique())
    expect(acctState?.cooldownUntil).toBe(now + 120 + 7_200_000)
    expect(acctState?.status).toBe('review_required')

    // A3: Bidirectional fair-use between Phase G and legacy learnV2Search:
    // Reserve 5 Phase G Exa permits (PHASE_G_PAID_VOID_LIFETIME_LIMIT = 5) -> legacy learnV2Search.replayOrReserve sees shared quota exhausted!
    vi.stubEnv('LEARN_V2_TAVILY_SEARCH_ENABLED', 'true')
    const tFair = convexTest(schema, modules)
    const { scope: fairScope } = await seedEntitledOwnerAndVoid(tFair, OWNER_A, { now })
    for (let i = 0; i < PHASE_G_PAID_VOID_LIFETIME_LIMIT; i++) {
      const r = await tFair.mutation(reserveAndSealDispatchPermitRef, {
        tokenIdentifier: OWNER_A.tokenIdentifier,
        ...fairScope,
        provider: 'web_exa_lite',
        idempotencyKeyHash: hexHash(`a30${i}`),
        requestFingerprint: hexHash(`a31${i}`),
        queryFingerprint: keyedFingerprint(`a32${i}`),
        nowMs: now + i * 10,
      }) as { kind: string }
      expect(r.kind).toBe('admitted')
    }
    await expect(tFair.mutation(internal.learnV2Search.replayOrReserve, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      learningVoidId: fairScope.learningVoidId,
      blueprintRevisionId: fairScope.blueprintRevisionId,
      expectedVoidRevision: 1,
      expectedBlueprintRecordRevision: 1,
      idempotencyKeyHash: hexHash('a399'),
      requestFingerprint: hexHash('a398'),
      queryDigest: hexHash('a397'),
    })).rejects.toThrow('Public search quota exhausted')

    // A12: 16 closed assessments CANNOT hide the 17th live open assessment!
    const tScan = convexTest(schema, modules)
    const { scope: scanScope } = await seedEntitledOwnerAndVoid(tScan, OWNER_A, { now, title: 'Eigenvalues and eigenvectors of matrices' })
    await tScan.run(async (ctx) => {
      const seeded = await seedMeasurementStorage(ctx, OWNER_A.tokenIdentifier)
      const template = await ctx.db.get(seeded.rows.learnAssessmentOpportunities)
      if (!template) throw new Error('expected template')
      const { _id: _omitId, _creationTime: _omitCt, ...baseOpp } = template
      // Insert 16 expired/cancelled test_open rows first
      await ctx.db.patch(seeded.rows.learnAssessmentOpportunities, {
        phase: 'test_open',
        submissionId: undefined,
        closeAt: now - 10_000,
      })
      for (let i = 0; i < 15; i++) {
        await ctx.db.insert('learnAssessmentOpportunities', {
          ...baseOpp,
          phase: 'test_open',
          submissionId: undefined,
          closeAt: now - 1_000 - i,
        })
      }
      // 17th row is LIVE!
      await ctx.db.insert('learnAssessmentOpportunities', {
        ...baseOpp,
        phase: 'test_open',
        submissionId: undefined,
        pilotLearnerCancelledAt: undefined,
        closeAt: now + 60_000,
      })
    })
    const prepWith17 = await tScan.query(prepareDiscoveryContextRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      ...scanScope,
      nowMs: now,
    }) as Record<string, unknown>
    expect(prepWith17).toMatchObject({ admitted: false, reason: 'assessment_help_denied' })

    // A11: Rollback retention physically purges expired phaseGSharedPublicSources excerpts!
    const tRet = convexTest(schema, modules)
    await tRet.mutation(internal.learnPhaseGSearch.storeVerifiedSharedPublicSource, {
      canonicalUrl: 'https://openstax.org/books/retention-purge-check',
      publicLocator: 'https://openstax.org/books/retention-purge-check',
      title: 'Retention Purge Check',
      attribution: 'OpenStax',
      rightsProvenance: 'html_license',
      contentHash: 'ret-hash-1',
      contentType: 'text/html',
      verifiedExcerpt: 'Temporary excerpt that must be purged after TTL.',
      nowMs: now,
    })
    phaseGFlags.enabled = false
    const retResult = await tRet.mutation(expireUndispatchedReservationsRef, {
      nowMs: now + 31 * 86_400_000,
    }) as { purgedSharedSources: number }
    expect(retResult.purgedSharedSources).toBe(1)
    expect(await tRet.run(ctx => ctx.db.query('phaseGSharedPublicSources').collect())).toMatchObject([
      { canonicalUrl: expect.stringMatching(/^sha256:/u), verifiedExcerpt: '', title: '', publicLocator: '' },
      { canonicalUrl: expect.stringMatching(/^repr:sha256:/u), verifiedExcerpt: '', title: '', publicLocator: '' },
    ])
    phaseGFlags.enabled = true

    // A14: Configurable alert thresholds & recipients persisted on budget period and recorded on phaseGSearchAlerts!
    const tAlert = convexTest(schema, modules)
    const { scope: alertScope } = await seedEntitledOwnerAndVoid(tAlert, OWNER_A, { now })
    await tAlert.mutation(setBudgetPeriodStatusRef, {
      productMonthKey: '2026-12',
      ledgerStatus: 'active',
      earlyAlertThresholdRatio: 0.0001, // triggers on first 4_000 micro-USD spend!
      nearCapAlertThresholdRatio: 0.9,
      alertRecipients: ['billing-ops@example.org', 'oncall@example.org'],
      nowMs: now,
    })
    const alertRes = await tAlert.mutation(reserveAndSealDispatchPermitRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      ...alertScope,
      provider: 'web_exa_lite',
      idempotencyKeyHash: hexHash('a1401'),
      requestFingerprint: hexHash('a1402'),
      queryFingerprint: keyedFingerprint('a1403'),
      nowMs: now + 10,
    }) as { reservationId: Id<'phaseGSearchReservations'>, permitToken: string, revision: number }
    await tAlert.mutation(markPermitDispatchedRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      reservationId: alertRes.reservationId,
      permitToken: alertRes.permitToken,
      expectedRevision: alertRes.revision,
      nowMs: now + 20,
    })
    await tAlert.mutation(settleReservationRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      reservationId: alertRes.reservationId,
      permitToken: alertRes.permitToken,
      settlementIdempotencyKey: 'a14-alert-trigger',
      outcome: 'charged',
      actualChargeMicroUsd: 4_000,
      resultCount: 1,
      nowMs: now + 30,
    })
    const alerts = await tAlert.run(ctx => ctx.db.query('phaseGSearchAlerts').collect())
    expect(alerts.some(a => a.severity === 'early' && JSON.stringify(a.recipients) === JSON.stringify(['billing-ops@example.org', 'oncall@example.org']))).toBe(true)
  })

  test('F1: multi-month plausibleChargeMonthKeys carryover, strict reconciliation bounds, 13-month profile cap, and billedPeriod ceiling fail-closed', async () => {
    const t = convexTest(schema, modules)
    const janMid = Date.UTC(2026, 0, 16, 12, 0, 0)
    const { scope: scopeA } = await seedEntitledOwnerAndVoid(t, OWNER_A, { now: janMid })

    // 1. Profile spanning > 13 UTC months is rejected by upsertApprovedProviderProfile
    await expect(t.mutation(upsertApprovedProviderProfileRef, {
      provider: 'web_exa_lite',
      providerAccountKey: 'exa-too-long',
      profileVersion: 'v1',
      approvalStatus: 'approved',
      approvedBy: 'ops',
      billingMode: 'paid',
      windowKind: 'billing_cycle',
      windowStartsAt: Date.UTC(2026, 0, 15, 0, 0, 0),
      windowEndsAt: Date.UTC(2027, 1, 15, 0, 0, 0), // 14 UTC months: 2026-01 .. 2027-02
      providerWindowKey: 'cycle-14m',
      maxRequestsPerWindow: 100,
      maxSpendMicroUsdPerWindow: PHASE_G_MONTHLY_BUDGET_MICRO_USD,
      maxChargeMicroUsdPerRequest: PHASE_G_EXA_LITE_MAX_CHARGE_MICRO_USD,
      costHeadroomMicroUsd: 0,
      maxConcurrentDispatches: 1,
      rateLimitRequests: 10,
      rateLimitWindowMs: 60_000,
      requireDispatchLease: true,
      enabled: true,
      nowMs: janMid,
    })).rejects.toThrow(/13 UTC months/u)

    // 2. 4-month window (2026-01-15 .. 2026-04-15) produces plausibleChargeMonthKeys for ALL 4 months
    await seedApprovedProfiles(t, {
      now: janMid,
      exaAccountKey: 'exa-multi-month',
      exaWindowKey: 'cycle-2026-01-15_2026-04-15',
      exaWindowStartsAt: Date.UTC(2026, 0, 15, 0, 0, 0),
      exaWindowEndsAt: Date.UTC(2026, 3, 15, 0, 0, 0),
    })

    const permit = await t.mutation(reserveAndSealDispatchPermitRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      ...scopeA,
      provider: 'web_exa_lite',
      providerAccountKey: 'exa-multi-month',
      idempotencyKeyHash: hexHash('f101'),
      requestFingerprint: hexHash('f102'),
      queryFingerprint: keyedFingerprint('f103'),
      nowMs: janMid,
    }) as { reservationId: Id<'phaseGSearchReservations'>, permitToken: string, revision: number }

    await t.mutation(markPermitDispatchedRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      reservationId: permit.reservationId,
      permitToken: permit.permitToken,
      expectedRevision: permit.revision,
      nowMs: janMid + 1_000,
    })
    await t.mutation(settleReservationRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      reservationId: permit.reservationId,
      permitToken: permit.permitToken,
      settlementIdempotencyKey: 'f1-ambiguous',
      outcome: 'ambiguous_timeout',
      nowMs: janMid + 2_000,
    })

    const heldDoc = await t.run(ctx => ctx.db.get(permit.reservationId))
    expect(heldDoc?.plausibleChargeMonthKeys).toEqual(['2026-01', '2026-02', '2026-03', '2026-04'])
    expect(heldDoc?.rolloverCarryoverUntilMonthKey).toBe('2026-04')

    // Carryover exposure is preserved in 2026-02, 2026-03, AND 2026-04, but NOT 2026-05
    const [febStatus, marStatus, aprStatus, mayStatus] = await Promise.all([
      t.query(getBudgetLedgerStatusRef, { productMonthKey: '2026-02' }),
      t.query(getBudgetLedgerStatusRef, { productMonthKey: '2026-03' }),
      t.query(getBudgetLedgerStatusRef, { productMonthKey: '2026-04' }),
      t.query(getBudgetLedgerStatusRef, { productMonthKey: '2026-05' }),
    ])
    expect(febStatus).toMatchObject({ carryoverMicroUsd: PHASE_G_EXA_LITE_MAX_CHARGE_MICRO_USD })
    expect(marStatus).toMatchObject({ carryoverMicroUsd: PHASE_G_EXA_LITE_MAX_CHARGE_MICRO_USD })
    expect(aprStatus).toMatchObject({ carryoverMicroUsd: PHASE_G_EXA_LITE_MAX_CHARGE_MICRO_USD })
    expect(mayStatus).toMatchObject({ carryoverMicroUsd: 0 })

    // 3. Ceiling fail-closed: if 2026-04 already sits at ceiling, reconciling into 2026-04 MUST throw
    //    without mutating 2026-04 into a corrupt consumedMicroUsd > ceilingMicroUsd state!
    const aprId = await t.run(async ctx => await ctx.db.insert('phaseGSearchBudgetPeriods', {
      storageVersion: LEARN_PHASE_G_STORAGE_VERSION,
      productMonthKey: '2026-04',
      ceilingMicroUsd: PHASE_G_MONTHLY_BUDGET_MICRO_USD,
      reservedMicroUsd: 0,
      consumedMicroUsd: PHASE_G_MONTHLY_BUDGET_MICRO_USD - 1_000,
      unresolvedHoldCount: 0,
      ledgerStatus: 'active',
      revision: 1,
      createdAt: janMid,
      updatedAt: janMid,
    }))
    await expect(t.mutation(reconcileAmbiguousHoldRef, {
      reservationId: permit.reservationId,
      reconciliationIdempotencyKey: 'f1-ceiling-exceeded',
      billingEvidenceId: 'f1-ev-ceiling-1',
      provider: 'web_exa_lite',
      providerAccountKey: 'exa-multi-month',
      providerWindowKey: 'cycle-2026-01-15_2026-04-15',
      productMonthKey: '2026-01',
      billedProductMonthKey: '2026-04',
      confirmedChargeMicroUsd: 4_000,
      evidenceSource: 'exa_invoice',
      observedIntervalStartAt: janMid,
      observedIntervalEndAt: janMid + 2_000,
      nowMs: janMid + 3_000,
    })).rejects.toThrow(/ceiling exceeded/u)

    const [aprAfterFail, resAfterFail] = await Promise.all([
      t.run(ctx => ctx.db.get(aprId)),
      t.run(ctx => ctx.db.get(permit.reservationId)),
    ])
    expect(aprAfterFail?.consumedMicroUsd).toBe(PHASE_G_MONTHLY_BUDGET_MICRO_USD - 1_000)
    expect(resAfterFail?.status).toBe('ambiguous_hold')

    // 4. Standard utc_month profile (windowEndsAt === utcMonthEndMs('2026-01') === utcMonthStartMs('2026-02')):
    //    mid-month reservation has plausibleChargeMonthKeys: ['2026-01'] ONLY, and even a legacy row lacking
    //    plausibleChargeMonthKeys MUST reject 2026-02 (strict windowEndsAt > billedMonthStart, NOT >=)!
    const tUtc = convexTest(schema, modules)
    const { scope: utcScope } = await seedEntitledOwnerAndVoid(tUtc, OWNER_A, { now: janMid })
    const utcPermit = await tUtc.mutation(reserveAndSealDispatchPermitRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      ...utcScope,
      provider: 'web_exa_lite',
      idempotencyKeyHash: hexHash('f111'),
      requestFingerprint: hexHash('f112'),
      queryFingerprint: keyedFingerprint('f113'),
      nowMs: janMid,
    }) as { reservationId: Id<'phaseGSearchReservations'>, permitToken: string, revision: number }
    await tUtc.mutation(markPermitDispatchedRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      reservationId: utcPermit.reservationId,
      permitToken: utcPermit.permitToken,
      expectedRevision: utcPermit.revision,
      nowMs: janMid + 1_000,
    })
    await tUtc.mutation(settleReservationRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      reservationId: utcPermit.reservationId,
      permitToken: utcPermit.permitToken,
      settlementIdempotencyKey: 'f1-utc-ambig',
      outcome: 'ambiguous_timeout',
      nowMs: janMid + 2_000,
    })
    const utcDoc = await tUtc.run(ctx => ctx.db.get(utcPermit.reservationId))
    expect(utcDoc?.plausibleChargeMonthKeys).toEqual(['2026-01'])

    // Strictly rejects 2026-02 when plausibleChargeMonthKeys is populated (no overlapsWindow fallback!)
    await expect(tUtc.mutation(reconcileAmbiguousHoldRef, {
      reservationId: utcPermit.reservationId,
      reconciliationIdempotencyKey: 'f1-utc-bad-feb',
      billingEvidenceId: 'f1-ev-utc-feb',
      provider: 'web_exa_lite',
      providerAccountKey: utcDoc!.providerAccountKey,
      providerWindowKey: utcDoc!.providerWindowKey,
      productMonthKey: '2026-01',
      billedProductMonthKey: '2026-02',
      confirmedChargeMicroUsd: 2_000,
      evidenceSource: 'exa_invoice',
      observedIntervalStartAt: janMid,
      observedIntervalEndAt: janMid + 2_000,
      nowMs: janMid + 3_000,
    })).rejects.toThrow(/does not match plausible charge months/u)

    // Also verify legacy row lacking plausibleChargeMonthKeys rejects exclusive upper bound 2026-02!
    await tUtc.run(ctx => ctx.db.patch(utcPermit.reservationId, { plausibleChargeMonthKeys: undefined }))
    await expect(tUtc.mutation(reconcileAmbiguousHoldRef, {
      reservationId: utcPermit.reservationId,
      reconciliationIdempotencyKey: 'f1-legacy-bad-feb',
      billingEvidenceId: 'f1-ev-legacy-feb',
      provider: 'web_exa_lite',
      providerAccountKey: utcDoc!.providerAccountKey,
      providerWindowKey: utcDoc!.providerWindowKey,
      productMonthKey: '2026-01',
      billedProductMonthKey: '2026-02',
      confirmedChargeMicroUsd: 2_000,
      evidenceSource: 'exa_invoice',
      observedIntervalStartAt: janMid,
      observedIntervalEndAt: janMid + 2_000,
      nowMs: janMid + 3_000,
    })).rejects.toThrow(/does not match plausible charge months or pinned provider accounting window/u)
  })

  test('F4: 300+ mid-month billing_cycle settled calls do not saturate carryover, while boundary/ambiguous calls still carry exposure', async () => {
    const t = convexTest(schema, modules)
    const octMid = Date.UTC(2026, 9, 20, 12, 0, 0)
    const novMid = Date.UTC(2026, 10, 5, 12, 0, 0)
    const octBoundary = Date.UTC(2026, 9, 31, 23, 55, 0)
    const { scope: scopeA } = await seedEntitledOwnerAndVoid(t, OWNER_A, { now: octMid })

    await seedApprovedProfiles(t, {
      now: octMid,
      exaAccountKey: 'exa-cycle-f4',
      exaWindowKey: 'cycle-2026-10-15_2026-11-15',
      exaWindowStartsAt: Date.UTC(2026, 9, 15, 0, 0, 0),
      exaWindowEndsAt: Date.UTC(2026, 10, 15, 0, 0, 0),
    })

    // 1. Normal mid-month charged settlement on billing_cycle profile does NOT set reconciliationRequired or rollover carryover
    const midPermit = await t.mutation(reserveAndSealDispatchPermitRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      ...scopeA,
      provider: 'web_exa_lite',
      providerAccountKey: 'exa-cycle-f4',
      idempotencyKeyHash: hexHash('f401'),
      requestFingerprint: hexHash('f402'),
      queryFingerprint: keyedFingerprint('f403'),
      nowMs: octMid,
    }) as { reservationId: Id<'phaseGSearchReservations'>, permitToken: string, revision: number }
    await t.mutation(markPermitDispatchedRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      reservationId: midPermit.reservationId,
      permitToken: midPermit.permitToken,
      expectedRevision: midPermit.revision,
      nowMs: octMid + 1_000,
    })
    const midSettled = await t.mutation(settleReservationRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      reservationId: midPermit.reservationId,
      permitToken: midPermit.permitToken,
      settlementIdempotencyKey: 'f4-mid-settle',
      outcome: 'charged',
      actualChargeMicroUsd: 4_000,
      resultCount: 2,
      nowMs: octMid + 2_000,
    }) as Record<string, unknown>
    expect(midSettled).toMatchObject({
      kind: 'settled',
      status: 'settled_charged',
      billingAttributionStatus: 'not_applicable',
      reconciliationRequired: false,
      rolloverCarryoverMicroUsd: 0,
    })

    // 2. Seed 300 settled mid-month billing_cycle calls (> MAX_CARRYOVER_SCAN = 256!) and verify zero saturation
    const baseRow = await t.run(ctx => ctx.db.get(midPermit.reservationId))
    await t.run(async (ctx) => {
      for (let i = 0; i < 300; i++) {
        await ctx.db.insert('phaseGSearchReservations', {
          storageVersion: LEARN_PHASE_G_STORAGE_VERSION,
          userId: `https://auth.example.com|f4-user-${i}`,
          lane: 'web_exa_lite',
          provider: 'web_exa_lite',
          providerAccountKey: 'exa-cycle-f4',
          budgetPeriodId: baseRow!.budgetPeriodId,
          providerWindowId: baseRow!.providerWindowId,
          productMonthKey: '2026-10',
          providerWindowKey: 'cycle-2026-10-15_2026-11-15',
          providerWindowEndsAt: Date.UTC(2026, 10, 15, 0, 0, 0),
          plausibleChargeMonthKeys: ['2026-10', '2026-11'],
          rolloverCarryoverUntilMonthKey: '2026-11',
          maxChargeMicroUsd: 4_000,
          heldMicroUsd: 0,
          settledMicroUsd: 4_000,
          billingAttributionStatus: 'not_applicable',
          rolloverCarryoverMicroUsd: 0,
          status: 'settled_charged',
          dispatchState: 'dispatched',
          reconciliationRequired: false,
          permitNonceHash: hexHash(`f4p${i}`),
          idempotencyKeyHash: hexHash(`f4k${i}`),
          requestFingerprint: hexHash(`f4r${i}`),
          expiresAt: octMid + 300_000,
          dispatchedAt: octMid + 1_000 + i,
          settledAt: octMid + 2_000 + i,
          revision: 3,
          createdAt: octMid,
          updatedAt: octMid + 2_000 + i,
        })
      }
    })

    const [octStatus, novStatus] = await Promise.all([
      t.query(getBudgetLedgerStatusRef, { productMonthKey: '2026-10' }),
      t.query(getBudgetLedgerStatusRef, { productMonthKey: '2026-11' }),
    ])
    expect(octStatus).toMatchObject({ carryoverMicroUsd: 0, carryoverCount: 0 })
    expect(novStatus).toMatchObject({ carryoverMicroUsd: 0, carryoverCount: 0 })

    // 3. Genuine boundary-window call on the SAME billing_cycle profile STILL flags rollover carryover into 2026-11!
    const { scope: scopeB } = await seedEntitledOwnerAndVoid(t, OWNER_B, { now: octBoundary, seedProfiles: false })
    const boundaryPermit = await t.mutation(reserveAndSealDispatchPermitRef, {
      tokenIdentifier: OWNER_B.tokenIdentifier,
      ...scopeB,
      provider: 'web_exa_lite',
      providerAccountKey: 'exa-cycle-f4',
      idempotencyKeyHash: hexHash('f451'),
      requestFingerprint: hexHash('f452'),
      queryFingerprint: keyedFingerprint('f453'),
      nowMs: octBoundary,
    }) as { reservationId: Id<'phaseGSearchReservations'>, permitToken: string, revision: number }
    await t.mutation(markPermitDispatchedRef, {
      tokenIdentifier: OWNER_B.tokenIdentifier,
      reservationId: boundaryPermit.reservationId,
      permitToken: boundaryPermit.permitToken,
      expectedRevision: boundaryPermit.revision,
      nowMs: octBoundary + 1_000,
    })
    const boundarySettled = await t.mutation(settleReservationRef, {
      tokenIdentifier: OWNER_B.tokenIdentifier,
      reservationId: boundaryPermit.reservationId,
      permitToken: boundaryPermit.permitToken,
      settlementIdempotencyKey: 'f4-boundary-settle',
      outcome: 'charged',
      actualChargeMicroUsd: 4_000,
      resultCount: 1,
      nowMs: octBoundary + 2_000,
    }) as Record<string, unknown>
    expect(boundarySettled).toMatchObject({
      billingAttributionStatus: 'estimated_pending_rollover_reconciliation',
      reconciliationRequired: true,
      rolloverCarryoverMicroUsd: 4_000,
    })

    const novStatusAfterBoundary = await t.query(getBudgetLedgerStatusRef, { productMonthKey: '2026-11' })
    expect(novStatusAfterBoundary).toMatchObject({ carryoverMicroUsd: 4_000, carryoverCount: 1 })
    // And a fresh November reservation still succeeds (not saturated!)
    const novPermit = await t.mutation(reserveAndSealDispatchPermitRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      ...scopeA,
      provider: 'web_exa_lite',
      providerAccountKey: 'exa-cycle-f4',
      idempotencyKeyHash: hexHash('f461'),
      requestFingerprint: hexHash('f462'),
      queryFingerprint: keyedFingerprint('f463'),
      nowMs: novMid,
    }) as Record<string, unknown>
    expect(novPermit).toMatchObject({ kind: 'admitted' })
  })

  test('F5, F6, F7, F8: live ready/preparing/todayAdmission open checks, folderless revision bump on rights revocation, cron continuation inside enabled branch, and 17th profile supersession', async () => {
    const now = Date.UTC(2026, 11, 15, 12, 0, 0)

    // F5: hasOpenAssessmentTest detects live preparing, ready (openAt <= now < closeAt), and todayAdmission === 'open',
    // while NOT falsely blocking on future ready checks (openAt > now)!
    const tF5 = convexTest(schema, modules)
    const { scope: f5Scope } = await seedEntitledOwnerAndVoid(tF5, OWNER_A, { now, title: 'Differential geometry manifolds' })
    const oppId = await tF5.run(async (ctx) => {
      const seeded = await seedMeasurementStorage(ctx, OWNER_A.tokenIdentifier)
      await ctx.db.patch(seeded.rows.learnAssessmentOpportunities, {
        phase: 'ready',
        submissionId: undefined,
        openAt: now + 60_000, // future!
        closeAt: now + 120_000,
        todayAdmission: undefined,
      })
      return seeded.rows.learnAssessmentOpportunities
    })
    const prepFuture = await tF5.query(prepareDiscoveryContextRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      ...f5Scope,
      nowMs: now,
    }) as Record<string, unknown>
    expect(prepFuture).toMatchObject({ admitted: true })

    // Live 'ready' (openAt <= now < closeAt) MUST block!
    await tF5.run(ctx => ctx.db.patch(oppId, { phase: 'ready', openAt: now - 1_000, closeAt: now + 60_000 }))
    expect(await tF5.query(prepareDiscoveryContextRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      ...f5Scope,
      nowMs: now,
    })).toMatchObject({ admitted: false, reason: 'assessment_help_denied' })

    // Live 'preparing' (openAt <= now < closeAt) MUST block!
    await tF5.run(ctx => ctx.db.patch(oppId, { phase: 'preparing', openAt: now - 1_000, closeAt: now + 60_000 }))
    expect(await tF5.query(prepareDiscoveryContextRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      ...f5Scope,
      nowMs: now,
    })).toMatchObject({ admitted: false, reason: 'assessment_help_denied' })

    // Live todayAdmission === 'open' MUST block even if openAt is future!
    await tF5.run(ctx => ctx.db.patch(oppId, { phase: 'ready', todayAdmission: 'open', openAt: now + 30_000, closeAt: now + 60_000 }))
    expect(await tF5.query(prepareDiscoveryContextRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      ...f5Scope,
      nowMs: now,
    })).toMatchObject({ admitted: false, reason: 'assessment_help_denied' })

    // F6: invalidateSharedPublicSourceRights bumps parent phaseGFolderlessVoids.revision so in-flight
    // commitDiscoveryDeliveryAuthority fails closed with scope_changed_before_delivery!
    const tF6 = convexTest(schema, modules)
    await seedEntitledOwnerAndVoid(tF6, OWNER_A, { now })
    const { folderlessVoidId, initialRevision } = await tF6.run(async (ctx) => {
      const vid = await ctx.db.insert('phaseGFolderlessVoids', {
        storageVersion: LEARN_PHASE_G_STORAGE_VERSION,
        userId: OWNER_A.tokenIdentifier,
        title: 'Quantum harmonic oscillator',
        familiarity: 'Heard the terms',
        focus: 'Ladder operators',
        stage: 'lesson',
        intentRevision: 1,
        status: 'active',
        revision: 3,
        createdAt: now,
        updatedAt: now,
      })
      await ctx.db.insert('phaseGFolderlessSources', {
        storageVersion: LEARN_PHASE_G_STORAGE_VERSION,
        userId: OWNER_A.tokenIdentifier,
        folderlessVoidId: vid,
        sourceKey: 'cand:1234567890abcdef',
        publicSourceId: 'cand:1234567890abcdef',
        canonicalUrl: 'https://openstax.org/books/quantum-oscillator',
        intentRevision: 1,
        tier: 'T0',
        originalTier: 'T1',
        title: 'Quantum Oscillator',
        displayHost: 'openstax.org',
        publicLocator: 'https://openstax.org/books/quantum-oscillator',
        attribution: 'OpenStax',
        rightsStatus: 'permitted',
        verifiedContentHash: 'sha256:abc',
        verifiedContentType: 'text/html',
        verifiedExcerpt: 'Zero point energy is half h-bar omega.',
        hasEntailmentVerifiedT0Block: true,
        promotedAt: now,
        revision: 2,
        createdAt: now,
        updatedAt: now,
      })
      return { folderlessVoidId: vid, initialRevision: 3 }
    })
    await tF6.mutation(internal.learnPhaseGSearch.invalidateSharedPublicSourceRights, {
      urls: ['https://openstax.org/books/quantum-oscillator'],
      tokenIdentifier: OWNER_A.tokenIdentifier,
      nowMs: now + 500,
    })
    const voidAfterRevoke = await tF6.run(ctx => ctx.db.get(folderlessVoidId))
    expect(voidAfterRevoke?.revision).toBe(initialRevision + 1)

    const ownerF6 = tF6.withIdentity(OWNER_A)
    const commitAfterRevoke = await ownerF6.mutation(commitDiscoveryDeliveryAuthorityRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      teachingScope: {
        kind: 'folderless_first_lesson',
        folderlessVoidId,
        expectedVoidRevision: initialRevision,
      },
      acceptedSnapshotPins: [],
      idempotencyKey: 'f6-inflight-delivery',
      deliverHelp: true,
      nowMs: now + 600,
    }) as Record<string, unknown>
    expect(commitAfterRevoke).toEqual({
      admitted: false,
      reason: 'scope_changed_before_delivery',
    })

    // F7: expireUndispatchedReservationsCron schedules continuation inside isLedgerEnabled() when hasMore === true
    // and stays 0-read / 0-write / 0-scheduler when off!
    const tF7 = convexTest(schema, modules)
    await tF7.run(async (ctx) => {
      for (let i = 0; i < 40; i++) {
        await ctx.db.insert('phaseGSearchRateEvents', {
          storageVersion: LEARN_PHASE_G_STORAGE_VERSION,
          provider: 'open_database_wikimedia',
          providerAccountKey: 'keyless-approved',
          reservationId: `f7-res-${i}`,
          dispatchedAt: now - 10_000 - i,
          expiresAt: now - 1_000 - i,
        })
      }
    })
    // Off-mode: 0 reads, 0 writes, 0 scheduled jobs!
    phaseGFlags.enabled = false
    const cronOff = await tF7.mutation(expireUndispatchedReservationsCronRef, { nowMs: now })
    expect(cronOff).toEqual({ released: 0, hasMore: false })
    expect(await tF7.run(ctx => ctx.db.query('phaseGSearchRateEvents').collect())).toHaveLength(40)
    expect(await tF7.run(ctx => ctx.db.system.query('_scheduled_functions').collect())).toHaveLength(0)

    // Enabled mode: drains 32 rows, returns hasMore: true & continuationScheduled: true, schedules depth 1!
    phaseGFlags.enabled = true
    const cronOn = await tF7.mutation(expireUndispatchedReservationsCronRef, { nowMs: now }) as Record<string, unknown>
    expect(cronOn).toMatchObject({
      purgedRateEvents: 32,
      hasMore: true,
      continuationScheduled: true,
    })
    const scheduled = await tF7.run(ctx => ctx.db.system.query('_scheduled_functions').collect())
    expect(scheduled.length).toBeGreaterThanOrEqual(1)

    // Depth cap (depth === 10): does NOT schedule another continuation!
    await tF7.run(async (ctx) => {
      for (let i = 0; i < 32; i++) {
        await ctx.db.insert('phaseGSearchRateEvents', {
          storageVersion: LEARN_PHASE_G_STORAGE_VERSION,
          provider: 'open_database_wikimedia',
          providerAccountKey: 'keyless-approved',
          reservationId: `f7-cap-res-${i}`,
          dispatchedAt: now - 20_000 - i,
          expiresAt: now - 5_000 - i,
        })
      }
    })
    const scheduledBeforeCap = (await tF7.run(ctx => ctx.db.system.query('_scheduled_functions').collect())).length
    const cronAtCap = await tF7.mutation(expireUndispatchedReservationsCronRef, {
      nowMs: now,
      continuationDepth: 10,
    }) as Record<string, unknown>
    expect(cronAtCap.hasMore).toBe(true)
    expect(cronAtCap.continuationScheduled).toBeUndefined()
    expect((await tF7.run(ctx => ctx.db.system.query('_scheduled_functions').collect())).length).toBe(scheduledBeforeCap)

    // F8: 16 historical approved+enabled profiles CANNOT hide the 17th overlapping active profile!
    const tF8 = convexTest(schema, modules)
    const decStart = utcMonthStartMs('2026-12')
    const decEnd = utcMonthEndMs('2026-12')
    const seventeenthId = await tF8.run(async (ctx) => {
      // Insert 16 historical approved+enabled profiles ending BEFORE decStart
      for (let i = 0; i < 16; i++) {
        const wStart = Date.UTC(2024, i, 1, 0, 0, 0)
        const wEnd = Date.UTC(2024, i + 1, 1, 0, 0, 0)
        await ctx.db.insert('phaseGProviderProfiles', {
          storageVersion: LEARN_PHASE_G_STORAGE_VERSION,
          provider: 'web_exa_lite',
          providerAccountKey: `exa-hist-${i}`,
          profileVersion: `v-hist-${i}`,
          approvalStatus: 'approved',
          approvedBy: 'ops',
          approvedAt: wStart,
          billingMode: 'paid',
          windowKind: 'utc_month',
          windowStartsAt: wStart,
          windowEndsAt: wEnd,
          providerWindowKey: `hist-${i}`,
          maxRequestsPerWindow: 100,
          maxSpendMicroUsdPerWindow: PHASE_G_MONTHLY_BUDGET_MICRO_USD,
          maxChargeMicroUsdPerRequest: PHASE_G_EXA_LITE_MAX_CHARGE_MICRO_USD,
          costHeadroomMicroUsd: 0,
          maxConcurrentDispatches: 1,
          rateLimitRequests: 10,
          rateLimitWindowMs: 60_000,
          requireDispatchLease: true,
          credentialRef: 'env:EXA_API_KEY',
          endpointOrigin: 'https://api.exa.ai',
          enabled: true,
          revision: 1,
          createdAt: wStart,
          updatedAt: wStart,
        })
      }
      // 17th profile overlaps 2026-12!
      return await ctx.db.insert('phaseGProviderProfiles', {
        storageVersion: LEARN_PHASE_G_STORAGE_VERSION,
        provider: 'web_exa_lite',
        providerAccountKey: 'exa-dec-active',
        profileVersion: 'v-dec-1',
        approvalStatus: 'approved',
        approvedBy: 'ops',
        approvedAt: decStart,
        billingMode: 'paid',
        windowKind: 'utc_month',
        windowStartsAt: decStart,
        windowEndsAt: decEnd,
        providerWindowKey: '2026-12',
        maxRequestsPerWindow: 100,
        maxSpendMicroUsdPerWindow: PHASE_G_MONTHLY_BUDGET_MICRO_USD,
        maxChargeMicroUsdPerRequest: PHASE_G_EXA_LITE_MAX_CHARGE_MICRO_USD,
        costHeadroomMicroUsd: 0,
        maxConcurrentDispatches: 1,
        rateLimitRequests: 10,
        rateLimitWindowMs: 60_000,
        requireDispatchLease: true,
        credentialRef: 'env:EXA_API_KEY',
        endpointOrigin: 'https://api.exa.ai',
        enabled: true,
        revision: 1,
        createdAt: decStart,
        updatedAt: decStart,
      })
    })

    // With supersedeActive: false, MUST detect the 17th overlapping active profile and throw!
    await expect(tF8.mutation(upsertApprovedProviderProfileRef, {
      provider: 'web_exa_lite',
      providerAccountKey: 'exa-dec-new',
      profileVersion: 'v-dec-2',
      approvalStatus: 'approved',
      approvedBy: 'ops',
      billingMode: 'paid',
      windowKind: 'utc_month',
      windowStartsAt: decStart,
      windowEndsAt: decEnd,
      providerWindowKey: '2026-12',
      maxRequestsPerWindow: 100,
      maxSpendMicroUsdPerWindow: PHASE_G_MONTHLY_BUDGET_MICRO_USD,
      maxChargeMicroUsdPerRequest: PHASE_G_EXA_LITE_MAX_CHARGE_MICRO_USD,
      costHeadroomMicroUsd: 0,
      maxConcurrentDispatches: 1,
      rateLimitRequests: 10,
      rateLimitWindowMs: 60_000,
      requireDispatchLease: true,
      enabled: true,
      supersedeActive: false,
      nowMs: now,
    })).rejects.toThrow(/Another active approved profile already exists/u)

    // With supersedeActive: true (default), supersedes the 17th profile!
    const activated = await tF8.mutation(upsertApprovedProviderProfileRef, {
      provider: 'web_exa_lite',
      providerAccountKey: 'exa-dec-new',
      profileVersion: 'v-dec-2',
      approvalStatus: 'approved',
      approvedBy: 'ops',
      billingMode: 'paid',
      windowKind: 'utc_month',
      windowStartsAt: decStart,
      windowEndsAt: decEnd,
      providerWindowKey: '2026-12',
      maxRequestsPerWindow: 100,
      maxSpendMicroUsdPerWindow: PHASE_G_MONTHLY_BUDGET_MICRO_USD,
      maxChargeMicroUsdPerRequest: PHASE_G_EXA_LITE_MAX_CHARGE_MICRO_USD,
      costHeadroomMicroUsd: 0,
      maxConcurrentDispatches: 1,
      rateLimitRequests: 10,
      rateLimitWindowMs: 60_000,
      requireDispatchLease: true,
      enabled: true,
      nowMs: now,
    }) as { profileId: Id<'phaseGProviderProfiles'>, supersededCount: number }
    expect(activated.supersededCount).toBe(1)
    const oldSeventeenth = await tF8.run(ctx => ctx.db.get(seventeenthId))
    expect(oldSeventeenth?.enabled).toBe(false)
    expect(oldSeventeenth?.supersededByProfileId).toBe(activated.profileId)
  })

  test('P2 #2: hasOpenAssessmentTest does not saturate on 20 future preparing checks and flips true when a 21st live ready or test_open check is added', async () => {
    const now = Date.UTC(2026, 11, 15, 12, 0, 0)
    const t = convexTest(schema, modules)
    await seedEntitledOwnerAndVoid(t, OWNER_A, { now, title: 'Statistical mechanics' })

    const seeded = await t.run(async (ctx) => {
      const f = await seedMeasurementStorage(ctx, OWNER_A.tokenIdentifier)
      for (let i = 0; i < 20; i++) {
        await ctx.db.insert('learnAssessmentOpportunities', {
          ...f.base,
          ...f.scope,
          evidenceStatus: 'available',
          delayedCheckId: `future-preparing-${i}`,
          purpose: { kind: 'measurement_cold', assignmentId: f.rows.learnMeasurementAssignments, protocolVersion: 'protocol.fixture' },
          assessmentPins: { kind: 'measurement', itemPins: f.itemPins },
          scoringBinding: f.scoringBinding,
          assignmentId: f.rows.learnMeasurementAssignments,
          phase: 'preparing',
          revision: 1,
          eligibilityPolicyVersion: 'eligibility.v1',
          operationalEligibility: 'eligible',
          dueAt: now + 60_000 + i * 1_000,
          openAt: now + 60_000 + i * 1_000,
          closeAt: now + 120_000 + i * 1_000,
          checkSequence: i + 1,
          originalSlot: true,
        })
      }
      return {
        base: f.base,
        scope: f.scope,
        itemPins: f.itemPins,
        scoringBinding: f.scoringBinding,
        assignmentId: f.rows.learnMeasurementAssignments,
      }
    })

    // 20 future unopened preparing checks with 0 live open assessments MUST return false!
    expect(await t.run(ctx => hasOpenAssessmentTest(ctx, OWNER_A.tokenIdentifier, now))).toBe(false)

    // Adding a 21st live 'ready' check (openAt <= now < closeAt) MUST flip to true!
    const liveOppId = await t.run(async (ctx) => {
      return await ctx.db.insert('learnAssessmentOpportunities', {
        ...seeded.base,
        ...seeded.scope,
        evidenceStatus: 'available',
        delayedCheckId: 'live-21st-check',
        purpose: { kind: 'measurement_cold', assignmentId: seeded.assignmentId, protocolVersion: 'protocol.fixture' },
        assessmentPins: { kind: 'measurement', itemPins: seeded.itemPins },
        scoringBinding: seeded.scoringBinding,
        assignmentId: seeded.assignmentId,
        phase: 'ready',
        revision: 1,
        eligibilityPolicyVersion: 'eligibility.v1',
        operationalEligibility: 'eligible',
        dueAt: now - 1_000,
        openAt: now - 1_000,
        closeAt: now + 300_000,
        checkSequence: 21,
        originalSlot: true,
      })
    })
    expect(await t.run(ctx => hasOpenAssessmentTest(ctx, OWNER_A.tokenIdentifier, now))).toBe(true)

    // Switching the 21st check to 'test_open' MUST also return true!
    await t.run(ctx => ctx.db.patch(liveOppId, { phase: 'test_open' }))
    expect(await t.run(ctx => hasOpenAssessmentTest(ctx, OWNER_A.tokenIdentifier, now))).toBe(true)
  })

  test('P3 #3: isProfileCorrupt guards out-of-range JS Date and year-9999+ timestamps without throwing', async () => {
    const now = Date.UTC(2026, 11, 15, 12, 0, 0)
    const decStart = utcMonthStartMs('2026-12')
    const decEnd = utcMonthEndMs('2026-12')

    const validProfile = {
      _id: 'phaseGProviderProfiles:unit' as Id<'phaseGProviderProfiles'>,
      _creationTime: now,
      storageVersion: LEARN_PHASE_G_STORAGE_VERSION,
      provider: 'web_exa_lite',
      providerAccountKey: 'exa-unit',
      profileVersion: 'v1',
      approvalStatus: 'approved',
      approvedBy: 'ops',
      approvedAt: decStart,
      billingMode: 'paid',
      windowKind: 'utc_month',
      windowStartsAt: decStart,
      windowEndsAt: decEnd,
      providerWindowKey: '2026-12',
      maxRequestsPerWindow: 100,
      maxSpendMicroUsdPerWindow: PHASE_G_MONTHLY_BUDGET_MICRO_USD,
      maxChargeMicroUsdPerRequest: PHASE_G_EXA_LITE_MAX_CHARGE_MICRO_USD,
      costHeadroomMicroUsd: 0,
      maxConcurrentDispatches: 1,
      rateLimitRequests: 10,
      rateLimitWindowMs: 60_000,
      requireDispatchLease: true,
      credentialRef: 'env:EXA_API_KEY',
      endpointOrigin: 'https://api.exa.ai',
      enabled: true,
      revision: 1,
      createdAt: decStart,
      updatedAt: decStart,
    } satisfies Doc<'phaseGProviderProfiles'>

    expect(isProfileCorrupt(validProfile)).toBe(false)

    // Exceeds valid JS Date range (+/-8.64e15 ms) -> returns true instead of throwing RangeError
    expect(isProfileCorrupt({
      ...validProfile,
      windowStartsAt: Number.MAX_SAFE_INTEGER - 1_000,
      windowEndsAt: Number.MAX_SAFE_INTEGER,
    })).toBe(true)

    // Exceeds year-9999 bounds (valid JS Date, invalid 4-digit UTC month key) -> returns true instead of throwing
    expect(isProfileCorrupt({
      ...validProfile,
      windowStartsAt: Date.UTC(10_000, 0, 1),
      windowEndsAt: Date.UTC(10_000, 0, 2),
    })).toBe(true)

    // Valid windowStartsAt with out-of-range windowEndsAt -> returns true instead of throwing
    expect(isProfileCorrupt({
      ...validProfile,
      windowStartsAt: decStart,
      windowEndsAt: Number.MAX_SAFE_INTEGER,
    })).toBe(true)

    // Year 9999 December rollover (nextUtcMonthKey('9999-12') crosses year 10000) -> returns true instead of throwing
    expect(isProfileCorrupt({
      ...validProfile,
      windowStartsAt: Date.UTC(9999, 11, 1),
      windowEndsAt: Date.UTC(9999, 11, 31, 23, 59, 59, 999),
    })).toBe(true)

    // End-to-end check: a corrupt stored profile with out-of-range timestamps fails closed at reserve time!
    const t = convexTest(schema, modules)
    const { scope } = await seedEntitledOwnerAndVoid(t, OWNER_A, { now })
    await t.run(async (ctx) => {
      const profiles = await ctx.db.query('phaseGProviderProfiles').collect()
      for (const p of profiles) {
        if (p.provider === 'web_exa_lite') {
          await ctx.db.patch(p._id, {
            windowStartsAt: Number.MAX_SAFE_INTEGER - 1_000,
            windowEndsAt: Number.MAX_SAFE_INTEGER,
          })
        }
      }
    })
    const denied = await t.mutation(reserveAndSealDispatchPermitRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      ...scope,
      provider: 'web_exa_lite',
      idempotencyKeyHash: hexHash('p301'),
      requestFingerprint: hexHash('p302'),
      queryFingerprint: keyedFingerprint('p303'),
      nowMs: now,
    })
    expect(denied).toMatchObject({ kind: 'denied', reason: 'provider_profile_corrupt' })
  })

  test('R4a P2+P3: invalidateSharedPublicSourceRights is idempotent on already-prohibited rows and commitDiscoveryDeliveryAuthority refreshes reinstated rights for unchanged hash', async () => {
    const t = convexTest(schema, modules)
    const now = Date.UTC(2026, 11, 20, 12, 0, 0)
    await seedEntitledOwnerAndVoid(t, OWNER_A, { now })

    const { folderlessVoidId, sourceId, unrelatedVoidId, unrelatedSourceId } = await t.run(async (ctx) => {
      const vid = await ctx.db.insert('phaseGFolderlessVoids', {
        storageVersion: LEARN_PHASE_G_STORAGE_VERSION,
        userId: OWNER_A.tokenIdentifier,
        title: 'Quantum harmonic oscillator',
        familiarity: 'Heard the terms',
        focus: 'Ladder operators',
        stage: 'lesson',
        intentRevision: 1,
        lastDiscoveryIntentRevision: 1,
        status: 'active',
        revision: 3,
        createdAt: now,
        updatedAt: now,
      })
      const sid = await ctx.db.insert('phaseGFolderlessSources', {
        storageVersion: LEARN_PHASE_G_STORAGE_VERSION,
        userId: OWNER_A.tokenIdentifier,
        folderlessVoidId: vid,
        sourceKey: 'cand:1111111111111111',
        publicSourceId: 'cand:1111111111111111',
        canonicalUrl: 'https://openstax.org/books/quantum-oscillator',
        intentRevision: 1,
        tier: 'T0',
        originalTier: 'T1',
        title: 'Quantum Oscillator',
        displayHost: 'openstax.org',
        publicLocator: 'https://openstax.org/books/quantum-oscillator',
        attribution: 'OpenStax',
        license: 'CC BY 4.0',
        licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
        rightsStatus: 'permitted',
        rightsProvenance: 'html_license',
        verifiedContentHash: 'sha256:same-hash-p2-p3',
        verifiedContentType: 'text/html',
        verifiedExcerpt: 'Initial verified excerpt.',
        hasEntailmentVerifiedT0Block: true,
        verifiedTeachingBlockId: 'blk-1',
        verifiedBlockAt: now,
        promotedAt: now,
        revision: 2,
        createdAt: now,
        updatedAt: now,
      })
      const olderVid = await ctx.db.insert('phaseGFolderlessVoids', {
        storageVersion: LEARN_PHASE_G_STORAGE_VERSION,
        userId: OWNER_A.tokenIdentifier,
        title: 'Older unrelated Void',
        familiarity: 'Heard the terms',
        focus: 'Basics',
        stage: 'lesson',
        intentRevision: 1,
        lastDiscoveryIntentRevision: 1,
        status: 'active',
        revision: 7,
        createdAt: now - 10_000,
        updatedAt: now - 10_000,
      })
      const olderSid = await ctx.db.insert('phaseGFolderlessSources', {
        storageVersion: LEARN_PHASE_G_STORAGE_VERSION,
        userId: OWNER_A.tokenIdentifier,
        folderlessVoidId: olderVid,
        sourceKey: 'cand:2222222222222222',
        publicSourceId: 'cand:2222222222222222',
        canonicalUrl: 'https://openstax.org/books/quantum-oscillator',
        intentRevision: 1,
        tier: 'T1',
        originalTier: 'T1',
        title: 'Quantum Oscillator',
        displayHost: 'openstax.org',
        publicLocator: 'https://openstax.org/books/quantum-oscillator',
        attribution: 'OpenStax',
        rightsStatus: 'prohibited',
        verifiedContentHash: 'sha256:older-hash',
        verifiedContentType: 'text/html',
        verifiedExcerpt: '',
        hasEntailmentVerifiedT0Block: false,
        revision: 5,
        createdAt: now - 10_000,
        updatedAt: now - 5_000,
      })
      return { folderlessVoidId: vid, sourceId: sid, unrelatedVoidId: olderVid, unrelatedSourceId: olderSid }
    })

    // First invalidation: transitions active T0 row -> prohibited T1, bumps active source & Void revisions,
    // and leaves already-invalidated older Void + source untouched.
    const firstInv = await t.mutation(internal.learnPhaseGSearch.invalidateSharedPublicSourceRights, {
      urls: ['https://openstax.org/books/quantum-oscillator'],
      tokenIdentifier: OWNER_A.tokenIdentifier,
      nowMs: now + 100,
    })
    expect(firstInv).toMatchObject({ kind: 'invalidated', invalidatedOwnerSources: 1 })
    const afterFirst = await t.run(async ctx => ({
      voidRow: await ctx.db.get(folderlessVoidId),
      sourceRow: await ctx.db.get(sourceId),
      unrelatedVoid: await ctx.db.get(unrelatedVoidId),
      unrelatedSource: await ctx.db.get(unrelatedSourceId),
    }))
    expect(afterFirst.voidRow?.revision).toBe(4)
    expect(afterFirst.sourceRow).toMatchObject({
      rightsStatus: 'prohibited',
      verifiedExcerpt: '',
      tier: 'T1',
      hasEntailmentVerifiedT0Block: false,
      revision: 3,
    })
    expect(afterFirst.sourceRow?.promotedAt).toBeUndefined()
    expect(afterFirst.sourceRow?.verifiedTeachingBlockId).toBeUndefined()
    expect(afterFirst.sourceRow?.verifiedBlockAt).toBeUndefined()
    expect(afterFirst.unrelatedVoid?.revision).toBe(7)
    expect(afterFirst.unrelatedSource?.revision).toBe(5)

    // Second invalidation on same already-prohibited URL: strict no-op (0 owner rows, no revision bumps).
    const secondInv = await t.mutation(internal.learnPhaseGSearch.invalidateSharedPublicSourceRights, {
      urls: ['https://openstax.org/books/quantum-oscillator'],
      tokenIdentifier: OWNER_A.tokenIdentifier,
      nowMs: now + 200,
    })
    expect(secondInv).toMatchObject({ kind: 'invalidated', invalidatedOwnerSources: 0 })
    const afterSecond = await t.run(async ctx => ({
      voidRow: await ctx.db.get(folderlessVoidId),
      sourceRow: await ctx.db.get(sourceId),
    }))
    expect(afterSecond.voidRow?.revision).toBe(4)
    expect(afterSecond.sourceRow?.revision).toBe(3)

    // Publisher reinstates rights with unchanged content hash -> commitDiscoveryDeliveryAuthority refreshes
    // the stale prohibited row in place and bumps folderlessVoid.revision once.
    const owner = t.withIdentity(OWNER_A)
    await t.mutation(internal.learnPhaseGSearch.storeVerifiedSharedPublicSource, {
      canonicalUrl: 'https://openstax.org/books/quantum-oscillator', publicLocator: 'https://openstax.org/books/quantum-oscillator',
      title: 'Quantum oscillator', attribution: 'OpenStax', rightsProvenance: 'link_license',
      contentHash: 'sha256:same-hash-p2-p3', contentType: 'text/html', verifiedExcerpt: 'Reinstated verified excerpt.',
      expectedRightsRevision: 2,
    })
    const commitRes = await owner.mutation(commitDiscoveryDeliveryAuthorityRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      teachingScope: {
        kind: 'folderless_first_lesson',
        folderlessVoidId,
        expectedVoidRevision: 4,
      },
      acceptedSnapshotPins: [],
      idempotencyKey: 'r4a-p3-reinstate',
      deliverHelp: true,
      folderlessDelivery: {
        stage: 'lesson',
        candidates: [
          {
            rightsRevision: 2,
            canonicalUrl: 'https://openstax.org/books/quantum-oscillator',
            publicLocator: 'https://openstax.org/books/quantum-oscillator',
            title: 'Quantum Oscillator (Reinstated)',
            attribution: 'OpenStax',
            license: 'CC BY 4.0',
            licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
            rightsStatus: 'permitted',
            rightsProvenance: 'link_license',
            verifiedContentHash: 'sha256:same-hash-p2-p3',
            verifiedContentType: 'text/html',
            verifiedExcerpt: 'Reinstated verified excerpt.',
          },
        ],
      },
      nowMs: now + 300,
    }) as {
      admitted: boolean
      folderlessVoidRevision?: number
      persistedFolderlessSources?: Array<{ sourceId: Id<'phaseGFolderlessSources'>, revision: number }>
    }
    expect(commitRes.admitted).toBe(true)
    expect(commitRes.folderlessVoidRevision).toBe(5)
    expect(commitRes.persistedFolderlessSources).toHaveLength(1)
    expect(commitRes.persistedFolderlessSources![0]).toMatchObject({
      sourceId,
      revision: 4,
    })

    const afterReinstate = await t.run(async ctx => ({
      voidRow: await ctx.db.get(folderlessVoidId),
      sourceRow: await ctx.db.get(sourceId),
    }))
    expect(afterReinstate.voidRow?.revision).toBe(5)
    expect(afterReinstate.sourceRow).toMatchObject({
      title: 'Quantum Oscillator (Reinstated)',
      rightsStatus: 'permitted',
      rightsProvenance: 'link_license',
      license: 'CC BY 4.0',
      licenseUrl: 'https://creativecommons.org/licenses/by/4.0',
      verifiedExcerpt: 'Reinstated verified excerpt.',
      tier: 'T1',
      hasEntailmentVerifiedT0Block: false,
      revision: 4,
    })
  })

  test('issue #839 P2 #1: prevents duplicate publicSourceId across intentRevision edits (Path A rights-withdrawal and Path B undoDiscoveredSourcePromotion) and allows in-place refresh at MAX_FOLDERLESS_SOURCES_PER_VOID', async () => {
    const t = convexTest(schema, modules)
    const now = Date.UTC(2026, 11, 21, 12, 0, 0)
    await seedEntitledOwnerAndVoid(t, OWNER_A, { now })
    const owner = t.withIdentity(OWNER_A)

    // --- Path A: T0 -> updateFolderlessVoidIntent -> invalidateSharedPublicSourceRights -> rediscovery ---
    const createdA = await owner.mutation(api.learnPhaseGEmptyKb.createOrResumeFolderlessVoid, {
      title: 'Quantum harmonic oscillator',
      familiarity: 'Heard the terms',
      focus: 'Ladder operators',
    }) as { voidId: Id<'phaseGFolderlessVoids'>, revision: number }

    const urlA = 'https://openstax.org/books/quantum-oscillator-path-a'
    const hashA = 'sha256:path-a-same-content-hash-839'
    const initialA = await owner.mutation(commitDiscoveryDeliveryAuthorityRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      teachingScope: {
        kind: 'folderless_first_lesson',
        folderlessVoidId: createdA.voidId,
        expectedVoidRevision: createdA.revision,
      },
      acceptedSnapshotPins: [],
      idempotencyKey: '839-p1-path-a-initial',
      deliverHelp: true,
      folderlessDelivery: {
        stage: 'lesson',
        candidates: [
          {
            canonicalUrl: urlA,
            publicLocator: urlA,
            title: 'Quantum Oscillator Path A (v1)',
            attribution: 'OpenStax v1',
            publisher: 'OpenStax',
            license: 'CC BY 4.0',
            licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
            rightsStatus: 'permitted',
            rightsProvenance: 'html_license',
            verifiedContentHash: hashA,
            verifiedContentType: 'text/html',
            verifiedExcerpt: 'Initial verified excerpt for Path A.',
          },
        ],
      },
      nowMs: now,
    }) as {
      admitted: boolean
      folderlessVoidRevision?: number
      persistedFolderlessSources?: Array<{ sourceId: Id<'phaseGFolderlessSources'>, publicSourceId: string, revision: number }>
    }
    expect(initialA.admitted).toBe(true)
    const sourceA = initialA.persistedFolderlessSources![0]!

    const promotedA1 = await owner.mutation(api.learnPhaseGEmptyKb.promoteDiscoveredSourceToT0, {
      folderlessVoidId: createdA.voidId,
      publicSourceId: sourceA.publicSourceId,
      expectedSourceRevision: sourceA.revision,
    }) as { promoted: boolean, voidRevision: number }
    expect(promotedA1.promoted).toBe(true)

    // Edit focus -> bumps intentRevision to 2 while retaining T0 source with intentRevision 1.
    const editedA = await owner.mutation(api.learnPhaseGEmptyKb.updateFolderlessVoidIntent, {
      folderlessVoidId: createdA.voidId,
      expectedRevision: promotedA1.voidRevision,
      title: 'Quantum harmonic oscillator',
      familiarity: 'Heard the terms',
      focus: 'Zero-point energy eigenvalues',
    }) as { revision: number, intentRevision: number }
    expect(editedA.intentRevision).toBe(2)

    // Rights withdrawal demotes the retained T0 source to prohibited T1 (still intentRevision 1).
    await t.mutation(internal.learnPhaseGSearch.invalidateSharedPublicSourceRights, {
      urls: [urlA],
      tokenIdentifier: OWNER_A.tokenIdentifier,
      folderlessVoidId: createdA.voidId,
      nowMs: now + 100,
    })
    const voidAfterRevokeA = await t.run(ctx => ctx.db.get(createdA.voidId))
    expect(voidAfterRevokeA?.revision).toBe(editedA.revision + 1)

    // Rediscovery at intentRevision 2 refreshes the SAME row in place with zero duplicate publicSourceId!
    await t.mutation(internal.learnPhaseGSearch.storeVerifiedSharedPublicSource, {
      canonicalUrl: urlA, publicLocator: urlA,
      title: 'Quantum oscillator', attribution: 'OpenStax', rightsProvenance: 'link_license',
      contentHash: hashA, contentType: 'text/html', verifiedExcerpt: 'Reinstated verified excerpt for Path A at intentRevision 2.',
      expectedRightsRevision: 1,
    })
    const refreshedA = await owner.mutation(commitDiscoveryDeliveryAuthorityRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      teachingScope: {
        kind: 'folderless_first_lesson',
        folderlessVoidId: createdA.voidId,
        expectedVoidRevision: voidAfterRevokeA!.revision,
      },
      acceptedSnapshotPins: [],
      idempotencyKey: '839-p1-path-a-rediscover',
      deliverHelp: true,
      folderlessDelivery: {
        stage: 'lesson',
        candidates: [
          {
            rightsRevision: 1,
            canonicalUrl: urlA,
            publicLocator: `${urlA}?section=eigenvalues`,
            title: 'Quantum Oscillator Path A (v2)',
            attribution: 'OpenStax v2',
            publisher: 'OpenStax Press',
            license: 'CC BY-SA 4.0',
            licenseUrl: 'https://creativecommons.org/licenses/by-sa/4.0/',
            rightsStatus: 'permitted',
            rightsProvenance: 'link_license',
            verifiedContentHash: hashA,
            verifiedContentType: 'text/plain',
            verifiedExcerpt: 'Reinstated verified excerpt for Path A at intentRevision 2.',
          },
        ],
      },
      nowMs: now + 200,
    }) as {
      admitted: boolean
      folderlessVoidRevision?: number
      persistedFolderlessSources?: Array<{ sourceId: Id<'phaseGFolderlessSources'>, publicSourceId: string, revision: number }>
    }
    expect(refreshedA.admitted).toBe(true)
    expect(refreshedA.folderlessVoidRevision).toBe(voidAfterRevokeA!.revision + 1)
    expect(refreshedA.persistedFolderlessSources).toHaveLength(1)
    expect(refreshedA.persistedFolderlessSources![0]!.sourceId).toBe(sourceA.sourceId)
    expect(refreshedA.persistedFolderlessSources![0]!.publicSourceId).toBe(sourceA.publicSourceId)

    const allRowsA = await t.run(ctx =>
      ctx.db.query('phaseGFolderlessSources')
        .withIndex('by_userId_and_folderlessVoidId', q => q
          .eq('userId', OWNER_A.tokenIdentifier)
          .eq('folderlessVoidId', createdA.voidId))
        .collect(),
    )
    expect(allRowsA).toHaveLength(1)
    expect(allRowsA[0]).toMatchObject({
      _id: sourceA.sourceId,
      publicSourceId: sourceA.publicSourceId,
      intentRevision: 2,
      tier: 'T1',
      title: 'Quantum Oscillator Path A (v2)',
      // #848 Fix #8: Raw query strings are stripped before persisting publicLocator on folderless rows.
      publicLocator: urlA,
      attribution: 'OpenStax v2',
      publisher: 'OpenStax Press',
      license: 'CC BY-SA 4.0',
      licenseUrl: 'https://creativecommons.org/licenses/by-sa/4.0',
      rightsStatus: 'permitted',
      rightsProvenance: 'link_license',
      verifiedContentType: 'text/plain',
      verifiedExcerpt: 'Reinstated verified excerpt for Path A at intentRevision 2.',
      hasEntailmentVerifiedT0Block: false,
    })
    expect(allRowsA[0]?.promotedAt).toBeUndefined()

    // Promote by publicSourceId MUST succeed cleanly via .unique()!
    const promotedA2 = await owner.mutation(api.learnPhaseGEmptyKb.promoteDiscoveredSourceToT0, {
      folderlessVoidId: createdA.voidId,
      publicSourceId: sourceA.publicSourceId,
      expectedSourceRevision: refreshedA.persistedFolderlessSources![0]!.revision,
    }) as { promoted: boolean }
    expect(promotedA2.promoted).toBe(true)

    // --- Path B: T0 -> updateFolderlessVoidIntent -> undoDiscoveredSourcePromotion -> rediscovery ---
    const createdB = await owner.mutation(api.learnPhaseGEmptyKb.createOrResumeFolderlessVoid, {
      title: 'Fourier series convergence',
      familiarity: 'Heard the terms',
      focus: 'Dirichlet kernel',
    }) as { voidId: Id<'phaseGFolderlessVoids'>, revision: number }

    const urlB = 'https://openstax.org/books/fourier-series-path-b'
    const hashB = 'sha256:path-b-same-content-hash-839'
    const initialB = await owner.mutation(commitDiscoveryDeliveryAuthorityRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      teachingScope: {
        kind: 'folderless_first_lesson',
        folderlessVoidId: createdB.voidId,
        expectedVoidRevision: createdB.revision,
      },
      acceptedSnapshotPins: [],
      idempotencyKey: '839-p1-path-b-initial',
      deliverHelp: true,
      folderlessDelivery: {
        stage: 'lesson',
        candidates: [
          {
            canonicalUrl: urlB,
            publicLocator: urlB,
            title: 'Fourier Series Path B (v1)',
            attribution: 'OpenStax v1',
            rightsStatus: 'permitted',
            rightsProvenance: 'html_license',
            verifiedContentHash: hashB,
            verifiedContentType: 'text/html',
            verifiedExcerpt: 'Initial verified excerpt for Path B.',
          },
        ],
      },
      nowMs: now + 300,
    }) as {
      admitted: boolean
      persistedFolderlessSources?: Array<{ sourceId: Id<'phaseGFolderlessSources'>, publicSourceId: string, revision: number }>
    }
    const sourceB = initialB.persistedFolderlessSources![0]!

    const promotedB1 = await owner.mutation(api.learnPhaseGEmptyKb.promoteDiscoveredSourceToT0, {
      folderlessVoidId: createdB.voidId,
      publicSourceId: sourceB.publicSourceId,
      expectedSourceRevision: sourceB.revision,
    }) as { promoted: boolean, sourceRevision: number, voidRevision: number }
    expect(promotedB1.promoted).toBe(true)

    // Edit focus -> bumps intentRevision to 2 while retaining T0 source with intentRevision 1.
    const editedB = await owner.mutation(api.learnPhaseGEmptyKb.updateFolderlessVoidIntent, {
      folderlessVoidId: createdB.voidId,
      expectedRevision: promotedB1.voidRevision,
      title: 'Fourier series convergence',
      familiarity: 'Heard the terms',
      focus: 'Gibbs phenomenon',
    }) as { revision: number, intentRevision: number }
    expect(editedB.intentRevision).toBe(2)

    // Learner undoes T0 promotion -> row becomes T1 with stale intentRevision 1 (still permitted).
    const undoneB = await owner.mutation(api.learnPhaseGEmptyKb.undoDiscoveredSourcePromotion, {
      folderlessVoidId: createdB.voidId,
      publicSourceId: sourceB.publicSourceId,
      expectedSourceRevision: promotedB1.sourceRevision,
    }) as { undone: boolean, voidRevision: number, sourceRevision: number }
    expect(undoneB.undone).toBe(true)

    // Rediscovery at intentRevision 2 refreshes the SAME row in place with intentRevision 2!
    const refreshedB = await owner.mutation(commitDiscoveryDeliveryAuthorityRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      teachingScope: {
        kind: 'folderless_first_lesson',
        folderlessVoidId: createdB.voidId,
        expectedVoidRevision: undoneB.voidRevision,
      },
      acceptedSnapshotPins: [],
      idempotencyKey: '839-p1-path-b-rediscover',
      deliverHelp: true,
      folderlessDelivery: {
        stage: 'lesson',
        candidates: [
          {
            canonicalUrl: urlB,
            publicLocator: `${urlB}?section=gibbs`,
            title: 'Fourier Series Path B (v2)',
            attribution: 'OpenStax v2',
            publisher: 'OpenStax Math',
            rightsStatus: 'permitted',
            rightsProvenance: 'link_license',
            verifiedContentHash: hashB,
            verifiedContentType: 'text/html',
            verifiedExcerpt: 'Refreshed verified excerpt for Path B at intentRevision 2.',
          },
        ],
      },
      nowMs: now + 400,
    }) as {
      admitted: boolean
      folderlessVoidRevision?: number
      persistedFolderlessSources?: Array<{ sourceId: Id<'phaseGFolderlessSources'>, publicSourceId: string, revision: number }>
    }
    expect(refreshedB.admitted).toBe(true)
    expect(refreshedB.folderlessVoidRevision).toBe(undoneB.voidRevision + 1)
    expect(refreshedB.persistedFolderlessSources).toHaveLength(1)
    expect(refreshedB.persistedFolderlessSources![0]!.sourceId).toBe(sourceB.sourceId)
    expect(refreshedB.persistedFolderlessSources![0]!.revision).toBe(undoneB.sourceRevision + 1)

    const allRowsB = await t.run(ctx =>
      ctx.db.query('phaseGFolderlessSources')
        .withIndex('by_userId_and_folderlessVoidId', q => q
          .eq('userId', OWNER_A.tokenIdentifier)
          .eq('folderlessVoidId', createdB.voidId))
        .collect(),
    )
    expect(allRowsB).toHaveLength(1)
    expect(allRowsB[0]).toMatchObject({
      _id: sourceB.sourceId,
      intentRevision: 2,
      tier: 'T1',
      title: 'Fourier Series Path B (v2)',
      // #848 Fix #8: Raw query strings are stripped before persisting publicLocator on folderless rows.
      publicLocator: urlB,
      publisher: 'OpenStax Math',
      revision: undoneB.sourceRevision + 1,
    })

    // Promote by publicSourceId succeeds cleanly via .unique()!
    const promotedB2 = await owner.mutation(api.learnPhaseGEmptyKb.promoteDiscoveredSourceToT0, {
      folderlessVoidId: createdB.voidId,
      publicSourceId: sourceB.publicSourceId,
      expectedSourceRevision: refreshedB.persistedFolderlessSources![0]!.revision,
    }) as { promoted: boolean }
    expect(promotedB2.promoted).toBe(true)

    // --- Cap check: MAX_FOLDERLESS_SOURCES_PER_VOID (12) must NOT block in-place refresh ---
    const { cappedVoidId, targetProhibitedSourceId, targetUrl, targetHash } = await t.run(async (ctx) => {
      const vid = await ctx.db.insert('phaseGFolderlessVoids', {
        storageVersion: LEARN_PHASE_G_STORAGE_VERSION,
        userId: OWNER_A.tokenIdentifier,
        title: 'Capped Void',
        familiarity: 'Heard the terms',
        focus: 'Capacity test',
        stage: 'lesson',
        intentRevision: 1,
        lastDiscoveryIntentRevision: 1,
        status: 'active',
        revision: 2,
        createdAt: now,
        updatedAt: now,
      })
      for (let i = 0; i < 11; i++) {
        await ctx.db.insert('phaseGFolderlessSources', {
          storageVersion: LEARN_PHASE_G_STORAGE_VERSION,
          userId: OWNER_A.tokenIdentifier,
          folderlessVoidId: vid,
          sourceKey: `cand:${String(i).padStart(16, '0')}`,
          publicSourceId: `cand:${String(i).padStart(16, '0')}`,
          canonicalUrl: `https://example.org/cap-${i}`,
          intentRevision: 1,
          tier: 'T1',
          originalTier: 'T1',
          title: `Cap source ${i}`,
          displayHost: 'example.org',
          publicLocator: `https://example.org/cap-${i}`,
          attribution: 'Example',
          rightsStatus: 'permitted',
          verifiedContentHash: `sha256:cap-hash-${i}`,
          verifiedContentType: 'text/html',
          verifiedExcerpt: `Excerpt ${i}`,
          hasEntailmentVerifiedT0Block: false,
          revision: 1,
          createdAt: now + i,
          updatedAt: now + i,
        })
      }
      const tUrl = 'https://example.org/cap-target'
      const tHash = 'sha256:cap-target-hash'
      const tSid = await ctx.db.insert('phaseGFolderlessSources', {
        storageVersion: LEARN_PHASE_G_STORAGE_VERSION,
        userId: OWNER_A.tokenIdentifier,
        folderlessVoidId: vid,
        sourceKey: 'cand:aaaaaaaaaaaaaaaa',
        publicSourceId: 'cand:aaaaaaaaaaaaaaaa',
        canonicalUrl: tUrl,
        intentRevision: 1,
        tier: 'T1',
        originalTier: 'T1',
        title: 'Target Prohibited',
        displayHost: 'example.org',
        publicLocator: tUrl,
        attribution: 'Example',
        rightsStatus: 'prohibited',
        verifiedContentHash: tHash,
        verifiedContentType: 'text/html',
        verifiedExcerpt: '',
        hasEntailmentVerifiedT0Block: false,
        revision: 3,
        createdAt: now + 20,
        updatedAt: now + 20,
      })
      return { cappedVoidId: vid, targetProhibitedSourceId: tSid, targetUrl: tUrl, targetHash: tHash }
    })

    const cappedCommit = await owner.mutation(commitDiscoveryDeliveryAuthorityRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      teachingScope: {
        kind: 'folderless_first_lesson',
        folderlessVoidId: cappedVoidId,
        expectedVoidRevision: 2,
      },
      acceptedSnapshotPins: [],
      idempotencyKey: '839-p1-capped-refresh',
      deliverHelp: true,
      folderlessDelivery: {
        stage: 'lesson',
        candidates: [
          // Brand-new candidate placed FIRST must NOT short-circuit loop with break!
          {
            canonicalUrl: 'https://example.org/cap-brand-new-13',
            publicLocator: 'https://example.org/cap-brand-new-13',
            title: 'Brand New 13th',
            attribution: 'Example',
            rightsStatus: 'permitted',
            rightsProvenance: 'html_license',
            verifiedContentHash: 'sha256:brand-new-13',
            verifiedContentType: 'text/html',
            verifiedExcerpt: 'Should be skipped at cap without blocking refresh.',
          },
          // Existing prohibited row placed SECOND must STILL refresh in place!
          {
            canonicalUrl: targetUrl,
            publicLocator: targetUrl,
            title: 'Target Reinstated At Cap',
            attribution: 'Example',
            rightsStatus: 'permitted',
            rightsProvenance: 'link_license',
            verifiedContentHash: targetHash,
            verifiedContentType: 'text/html',
            verifiedExcerpt: 'Reinstated even when void already holds 12 rows.',
          },
        ],
      },
      nowMs: now + 500,
    }) as {
      admitted: boolean
      folderlessVoidRevision?: number
      persistedFolderlessSources?: Array<{ sourceId: Id<'phaseGFolderlessSources'>, revision: number }>
    }
    expect(cappedCommit.admitted).toBe(true)
    expect(cappedCommit.folderlessVoidRevision).toBe(3)
    expect(cappedCommit.persistedFolderlessSources).toHaveLength(1)
    expect(cappedCommit.persistedFolderlessSources![0]).toMatchObject({
      sourceId: targetProhibitedSourceId,
      revision: 4,
    })
    const cappedRows = await t.run(ctx =>
      ctx.db.query('phaseGFolderlessSources')
        .withIndex('by_userId_and_folderlessVoidId', q => q
          .eq('userId', OWNER_A.tokenIdentifier)
          .eq('folderlessVoidId', cappedVoidId))
        .collect(),
    )
    expect(cappedRows).toHaveLength(12)
    expect(await t.run(ctx => ctx.db.get(targetProhibitedSourceId))).toMatchObject({
      rightsStatus: 'permitted',
      title: 'Target Reinstated At Cap',
      verifiedExcerpt: 'Reinstated even when void already holds 12 rows.',
      revision: 4,
    })
  })

  test('issue #839 P2 #2: invalidateSharedPublicSourceRights synchronously invalidates active Void 13+ without starving behind prohibited rows, drains >64 live Voids via continuation, and stays 0-read/0-write/0-scheduler when off', async () => {
    const t = convexTest(schema, modules)
    const now = Date.UTC(2026, 11, 22, 12, 0, 0)
    const sharedUrl = 'https://openstax.org/books/shared-starvation-url'

    const { prohibitedVoidIds, liveVoidIds, activeVoidId, activeSourceId } = await t.run(async (ctx) => {
      const pVoidIds: Id<'phaseGFolderlessVoids'>[] = []
      const lVoidIds: Id<'phaseGFolderlessVoids'>[] = []

      // 20 older Voids already prohibited for sharedUrl (would previously saturate .take(12) completely!)
      for (let i = 0; i < 20; i++) {
        const vid = await ctx.db.insert('phaseGFolderlessVoids', {
          storageVersion: LEARN_PHASE_G_STORAGE_VERSION,
          userId: OWNER_A.tokenIdentifier,
          title: `Historical Prohibited Void ${i}`,
          familiarity: 'Heard the terms',
          focus: 'History',
          stage: 'lesson',
          intentRevision: 1,
          status: 'active',
          revision: 5,
          createdAt: now - 100_000 + i,
          updatedAt: now - 100_000 + i,
        })
        pVoidIds.push(vid)
        await ctx.db.insert('phaseGFolderlessSources', {
          storageVersion: LEARN_PHASE_G_STORAGE_VERSION,
          userId: OWNER_A.tokenIdentifier,
          folderlessVoidId: vid,
          sourceKey: `cand:p${String(i).padStart(15, '0')}`,
          publicSourceId: `cand:p${String(i).padStart(15, '0')}`,
          canonicalUrl: sharedUrl,
          intentRevision: 1,
          tier: 'T1',
          originalTier: 'T1',
          title: `Prohibited ${i}`,
          displayHost: 'openstax.org',
          publicLocator: sharedUrl,
          attribution: 'OpenStax',
          rightsStatus: 'prohibited',
          verifiedContentHash: `sha256:prohibited-${i}`,
          verifiedContentType: 'text/html',
          verifiedExcerpt: '',
          hasEntailmentVerifiedT0Block: false,
          revision: 2,
          createdAt: now - 100_000 + i,
          updatedAt: now - 100_000 + i,
        })
      }

      // 70 older Voids with live permitted (66) and unknown (4) rows for sharedUrl (> 64 batch limit!)
      for (let i = 0; i < 70; i++) {
        const vid = await ctx.db.insert('phaseGFolderlessVoids', {
          storageVersion: LEARN_PHASE_G_STORAGE_VERSION,
          userId: OWNER_A.tokenIdentifier,
          title: `Live Older Void ${i}`,
          familiarity: 'Heard the terms',
          focus: 'Live',
          stage: 'lesson',
          intentRevision: 1,
          status: 'active',
          revision: 3,
          createdAt: now - 50_000 + i,
          updatedAt: now - 50_000 + i,
        })
        lVoidIds.push(vid)
        await ctx.db.insert('phaseGFolderlessSources', {
          storageVersion: LEARN_PHASE_G_STORAGE_VERSION,
          userId: OWNER_A.tokenIdentifier,
          folderlessVoidId: vid,
          sourceKey: `cand:a${String(i).padStart(15, '0')}`,
          publicSourceId: `cand:a${String(i).padStart(15, '0')}`,
          canonicalUrl: sharedUrl,
          intentRevision: 1,
          tier: 'T0',
          originalTier: 'T1',
          title: `Live ${i}`,
          displayHost: 'openstax.org',
          publicLocator: sharedUrl,
          attribution: 'OpenStax',
          rightsStatus: i < 66 ? 'permitted' : 'unknown',
          verifiedContentHash: `sha256:live-${i}`,
          verifiedContentType: 'text/html',
          verifiedExcerpt: `Live excerpt ${i}`,
          hasEntailmentVerifiedT0Block: true,
          promotedAt: now - 50_000 + i,
          revision: 2,
          createdAt: now - 50_000 + i,
          updatedAt: now - 50_000 + i,
        })
      }

      // Active Void (Void 91, well past Void 13!)
      const activeVid = await ctx.db.insert('phaseGFolderlessVoids', {
        storageVersion: LEARN_PHASE_G_STORAGE_VERSION,
        userId: OWNER_A.tokenIdentifier,
        title: 'Active Void 91',
        familiarity: 'Heard the terms',
        focus: 'Current lesson',
        stage: 'lesson',
        intentRevision: 1,
        status: 'active',
        revision: 4,
        createdAt: now,
        updatedAt: now,
      })
      const activeSid = await ctx.db.insert('phaseGFolderlessSources', {
        storageVersion: LEARN_PHASE_G_STORAGE_VERSION,
        userId: OWNER_A.tokenIdentifier,
        folderlessVoidId: activeVid,
        sourceKey: 'cand:ffffffffffffffff',
        publicSourceId: 'cand:ffffffffffffffff',
        canonicalUrl: sharedUrl,
        intentRevision: 1,
        tier: 'T0',
        originalTier: 'T1',
        title: 'Active Void Source',
        displayHost: 'openstax.org',
        publicLocator: sharedUrl,
        attribution: 'OpenStax',
        rightsStatus: 'permitted',
        verifiedContentHash: 'sha256:active-void-91',
        verifiedContentType: 'text/html',
        verifiedExcerpt: 'Active Void 91 verified excerpt.',
        hasEntailmentVerifiedT0Block: true,
        promotedAt: now,
        revision: 2,
        createdAt: now,
        updatedAt: now,
      })
      return {
        prohibitedVoidIds: pVoidIds,
        liveVoidIds: lVoidIds,
        activeVoidId: activeVid,
        activeSourceId: activeSid,
      }
    })

    // 1. Disabled mode: 0 reads, 0 writes, 0 scheduled continuations!
    phaseGFlags.enabled = false
    const offRes = await t.mutation(internal.learnPhaseGSearch.invalidateSharedPublicSourceRights, {
      urls: [sharedUrl],
      tokenIdentifier: OWNER_A.tokenIdentifier,
      folderlessVoidId: activeVoidId,
      nowMs: now + 50,
    })
    expect(offRes).toEqual({ kind: 'disabled', invalidatedShared: 0, invalidatedOwnerSources: 0 })
    expect((await t.run(ctx => ctx.db.get(activeSourceId)))?.rightsStatus).toBe('permitted')
    expect((await t.run(ctx => ctx.db.get(activeVoidId)))?.revision).toBe(4)
    expect(await t.run(ctx => ctx.db.system.query('_scheduled_functions').collect())).toHaveLength(0)

    // 2. Enabled mode: synchronously invalidates activeVoidId FIRST + bumps activeVoidId.revision,
    //    shares one eight-row budget with the cross-Void drain and schedules continuation!
    vi.useFakeTimers()
    try {
      phaseGFlags.enabled = true
      const firstBatch = await t.mutation(internal.learnPhaseGSearch.invalidateSharedPublicSourceRights, {
        urls: [sharedUrl],
        tokenIdentifier: OWNER_A.tokenIdentifier,
        folderlessVoidId: activeVoidId,
        nowMs: now + 100,
      })
      expect(firstBatch).toMatchObject({
        kind: 'invalidated',
        invalidatedOwnerSources: 8, // 1 active Void + 7 cross-Void
        continuationScheduled: true,
      })

      // Active Void 91 MUST be invalidated synchronously on the first call with F6 revision bump!
      const activeAfterFirst = await t.run(async ctx => ({
        voidRow: await ctx.db.get(activeVoidId),
        sourceRow: await ctx.db.get(activeSourceId),
      }))
      expect(activeAfterFirst.voidRow?.revision).toBe(5)
      expect(activeAfterFirst.sourceRow).toMatchObject({
        rightsStatus: 'prohibited',
        tier: 'T1',
        verifiedExcerpt: '',
        hasEntailmentVerifiedT0Block: false,
        revision: 3,
      })
      expect(activeAfterFirst.sourceRow?.promotedAt).toBeUndefined()

      const scheduledAfterFirst = await t.run(ctx => ctx.db.system.query('_scheduled_functions').collect())
      expect(scheduledAfterFirst.length).toBeGreaterThanOrEqual(1)

      expect(JSON.stringify(scheduledAfterFirst)).not.toContain(sharedUrl)
      phaseGFlags.enabled = false
      await t.finishAllScheduledFunctions(vi.runAllTimers)
    }
    finally {
      vi.useRealTimers()
    }

    // Every single live Void across all 91 Voids is now prohibited with empty excerpt & bumped revision,
    // while none of the 20 pre-existing prohibited Voids had spurious revision bumps!
    const remainingLive = await t.run(async (ctx) => {
      const permitted = await ctx.db
        .query('phaseGFolderlessSources')
        .withIndex('by_userId_and_canonicalUrl_and_rightsStatus', q => q
          .eq('userId', OWNER_A.tokenIdentifier)
          .eq('canonicalUrl', sharedUrl)
          .eq('rightsStatus', 'permitted'))
        .collect()
      const unknown = await ctx.db
        .query('phaseGFolderlessSources')
        .withIndex('by_userId_and_canonicalUrl_and_rightsStatus', q => q
          .eq('userId', OWNER_A.tokenIdentifier)
          .eq('canonicalUrl', sharedUrl)
          .eq('rightsStatus', 'unknown'))
        .collect()
      return { permitted, unknown }
    })
    expect(remainingLive.permitted).toHaveLength(0)
    expect(remainingLive.unknown).toHaveLength(0)

    const sampleLiveVoid = await t.run(ctx => ctx.db.get(liveVoidIds[69]!))
    expect(sampleLiveVoid?.revision).toBe(4)
    const sampleProhibitedVoid = await t.run(ctx => ctx.db.get(prohibitedVoidIds[0]!))
    expect(sampleProhibitedVoid?.revision).toBe(5)
  })

  test('issue #839 P3 #4: prepareDiscoveryContext retains relevant T0 sources across intentRevision edits and commitDiscoveryDeliveryAuthority admits mirror URL U2 with unchanged hash after U1 becomes prohibited', async () => {
    const t = convexTest(schema, modules)
    const now = Date.UTC(2026, 11, 23, 12, 0, 0)
    await seedEntitledOwnerAndVoid(t, OWNER_A, { now })
    const owner = t.withIdentity(OWNER_A)

    const created = await owner.mutation(api.learnPhaseGEmptyKb.createOrResumeFolderlessVoid, {
      title: 'Quantum harmonic oscillator',
      familiarity: 'Heard the terms',
      focus: 'Ladder operators',
    }) as { voidId: Id<'phaseGFolderlessVoids'>, revision: number }

    const url1 = 'https://primary.openstax.org/quantum-harmonic-oscillator'
    const sharedHash = 'sha256:mirror-content-hash-839'
    const committed1 = await owner.mutation(commitDiscoveryDeliveryAuthorityRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      teachingScope: {
        kind: 'folderless_first_lesson',
        folderlessVoidId: created.voidId,
        expectedVoidRevision: created.revision,
      },
      acceptedSnapshotPins: [],
      idempotencyKey: '839-p4-initial',
      deliverHelp: true,
      folderlessDelivery: {
        stage: 'lesson',
        candidates: [
          {
            canonicalUrl: url1,
            publicLocator: url1,
            title: 'Quantum Harmonic Oscillator Eigenstates',
            attribution: 'OpenStax',
            rightsStatus: 'permitted',
            rightsProvenance: 'html_license',
            verifiedContentHash: sharedHash,
            verifiedContentType: 'text/html',
            verifiedExcerpt: 'The quantum harmonic oscillator has discrete eigenstates and zero-point energy.',
          },
        ],
      },
      nowMs: now,
    }) as {
      admitted: boolean
      persistedFolderlessSources?: Array<{ sourceId: Id<'phaseGFolderlessSources'>, publicSourceId: string, revision: number }>
    }
    expect(committed1.admitted).toBe(true)
    const s1 = committed1.persistedFolderlessSources![0]!

    // Promote S1 to T0 at intentRevision 1 and settle scheduled T0 verification before subsequent edits.
    vi.useFakeTimers()
    let voidRevAfterPromote: number
    try {
      const promoted = await owner.mutation(api.learnPhaseGEmptyKb.promoteDiscoveredSourceToT0, {
        folderlessVoidId: created.voidId,
        publicSourceId: s1.publicSourceId,
        expectedSourceRevision: s1.revision,
      }) as { promoted: boolean, voidRevision: number }
      expect(promoted.promoted).toBe(true)
      await t.finishAllScheduledFunctions(vi.runAllTimers)
      voidRevAfterPromote = (await t.run(ctx => ctx.db.get(created.voidId)))!.revision
    }
    finally {
      vi.useRealTimers()
    }

    // Edit focus (still relevant to quantum harmonic oscillator eigenstates) -> intentRevision becomes 2.
    const editedRelated = await owner.mutation(api.learnPhaseGEmptyKb.updateFolderlessVoidIntent, {
      folderlessVoidId: created.voidId,
      expectedRevision: voidRevAfterPromote,
      title: 'Quantum harmonic oscillator',
      familiarity: 'Heard the terms',
      focus: 'Zero-point energy and eigenstates',
    }) as { revision: number, intentRevision: number }
    expect(editedRelated.intentRevision).toBe(2)

    // prepareDiscoveryContext MUST retain & exclude the accepted T0 source across intentRevision 1 -> 2!
    const ctxRelated = await t.query(prepareDiscoveryContextRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      teachingScope: {
        kind: 'folderless_first_lesson',
        folderlessVoidId: created.voidId,
        expectedVoidRevision: editedRelated.revision,
      },
      nowMs: now + 100,
    }) as {
      admitted: boolean
      existingAcceptedCandidates: Array<{ url: string, provenanceTier: string }>
      existingAcceptedExcludeUrls: string[]
    }
    expect(ctxRelated.admitted).toBe(true)
    expect(ctxRelated.existingAcceptedCandidates).toHaveLength(1)
    expect(ctxRelated.existingAcceptedCandidates[0]).toMatchObject({
      url: url1,
      provenanceTier: 'T0',
    })
    expect(ctxRelated.existingAcceptedExcludeUrls).toContain(url1)

    // Unrelated topic pivot still filters out S1 via matchesObjectiveGapRelevance.
    const editedUnrelated = await owner.mutation(api.learnPhaseGEmptyKb.updateFolderlessVoidIntent, {
      folderlessVoidId: created.voidId,
      expectedRevision: editedRelated.revision,
      title: 'Renaissance Florentine architecture',
      familiarity: 'First time seeing this',
      focus: 'Brunelleschi dome masonry',
    }) as { revision: number, intentRevision: number }
    expect(editedUnrelated.intentRevision).toBe(3)
    const ctxUnrelated = await t.query(prepareDiscoveryContextRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      teachingScope: {
        kind: 'folderless_first_lesson',
        folderlessVoidId: created.voidId,
        expectedVoidRevision: editedUnrelated.revision,
      },
      nowMs: now + 200,
    }) as {
      admitted: boolean
      existingAcceptedCandidates: Array<{ url: string }>
      existingAcceptedExcludeUrls: string[]
    }
    expect(ctxUnrelated.admitted).toBe(true)
    expect(ctxUnrelated.existingAcceptedCandidates).toHaveLength(0)
    expect(ctxUnrelated.existingAcceptedExcludeUrls).toHaveLength(0)

    // Now withdraw rights on U1 -> U1 becomes prohibited; mirror URL U2 with identical content hash H
    // MUST be admitted as permitted (prohibited U1 excluded from seenHashes)!
    await t.mutation(internal.learnPhaseGSearch.invalidateSharedPublicSourceRights, {
      urls: [url1],
      tokenIdentifier: OWNER_A.tokenIdentifier,
      folderlessVoidId: created.voidId,
      nowMs: now + 300,
    })
    const voidAfterRevoke = await t.run(ctx => ctx.db.get(created.voidId))
    const url2 = 'https://mirror.openstax.org/quantum-harmonic-oscillator'
    const mirrorCommit = await owner.mutation(commitDiscoveryDeliveryAuthorityRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      teachingScope: {
        kind: 'folderless_first_lesson',
        folderlessVoidId: created.voidId,
        expectedVoidRevision: voidAfterRevoke!.revision,
      },
      acceptedSnapshotPins: [],
      idempotencyKey: '839-p4-mirror-url',
      deliverHelp: true,
      folderlessDelivery: {
        stage: 'lesson',
        candidates: [
          {
            canonicalUrl: url2,
            publicLocator: url2,
            title: 'Quantum Harmonic Oscillator Mirror',
            attribution: 'OpenStax Mirror',
            rightsStatus: 'permitted',
            rightsProvenance: 'link_license',
            verifiedContentHash: sharedHash,
            verifiedContentType: 'text/html',
            verifiedExcerpt: 'Mirror verified excerpt with same content hash.',
          },
        ],
      },
      nowMs: now + 400,
    }) as {
      admitted: boolean
      persistedFolderlessSources?: Array<{ canonicalUrl: string, sourceId: Id<'phaseGFolderlessSources'> }>
    }
    expect(mirrorCommit.admitted).toBe(true)
    expect(mirrorCommit.persistedFolderlessSources).toHaveLength(1)
    expect(mirrorCommit.persistedFolderlessSources![0]!.canonicalUrl).toBe(url2)

    const mirrorRow = await t.run(ctx => ctx.db.get(mirrorCommit.persistedFolderlessSources![0]!.sourceId))
    expect(mirrorRow).toMatchObject({
      canonicalUrl: url2,
      rightsStatus: 'permitted',
      verifiedContentHash: sharedHash,
      verifiedExcerpt: 'Mirror verified excerpt with same content hash.',
    })
  })
})

test.each([
  ['legacy-owner-a', 3044, 2080, 981],
  [OWNER_A.tokenIdentifier, 3096, 2106, 1007],
] as const)('#848 first legacy Exa settlement preserves d57f7910 cost and receipt for %s', async (userId, read, written, replayRead) => {
  phaseGFlags.enabled = false
  const t = convexTest(schema, modules)
  const now = Date.UTC(2026, 11, 5)
  const productMonthKey = '2026-12'
  const permitToken = 'legacy-permit'
  const digest = async (value: string) => {
    const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))
    return 'sha256:' + Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('')
  }
  const prior = await t.run(async (ctx) => {
    const common = { storageVersion: LEARN_PHASE_G_STORAGE_VERSION, createdAt: now, updatedAt: now, revision: 1 }
    const balance = { reservedMicroUsd: 4000, consumedMicroUsd: 0, unresolvedHoldCount: 0 }
    const provider = { provider: 'web_exa_lite' as const, providerAccountKey: 'exa', providerWindowKey: productMonthKey }
    const budgetPeriodId = await ctx.db.insert('phaseGSearchBudgetPeriods', {
      ...common, ...balance, productMonthKey, ceilingMicroUsd: 25_000_000, ledgerStatus: 'active',
    })
    const providerWindowId = await ctx.db.insert('phaseGSearchProviderWindows', {
      ...common, ...balance, ...provider, windowStartsAt: utcMonthStartMs(productMonthKey), windowEndsAt: utcMonthEndMs(productMonthKey),
      maxRequests: 1000, maxSpendMicroUsd: 25_000_000, reservedRequests: 1, consumedRequests: 0, status: 'active',
    })
    const id = await ctx.db.insert('phaseGSearchReservations', {
      ...common, ...provider, budgetPeriodId, providerWindowId, productMonthKey, lane: 'web_exa_lite',
      userId, providerWindowEndsAt: utcMonthEndMs(productMonthKey),
      maxChargeMicroUsd: 4000, heldMicroUsd: 4000, settledMicroUsd: 0, status: 'dispatched',
      dispatchState: 'dispatched', reconciliationRequired: true, permitNonceHash: await digest(permitToken),
      permitUsedAt: now, dispatchedAt: now, expiresAt: now + 300_000,
    })
    return (await ctx.db.get(id))!
  })
  const args = {
    tokenIdentifier: prior.userId, reservationId: prior._id, permitToken, settlementIdempotencyKey: 'settle-legacy',
    outcome: 'charged' as const, actualChargeMicroUsd: 4000, resultCount: 1, nowMs: now + 100,
  }
  const measured = await t.mutation(async (ctx) => {
    const receipt = await ctx.runMutation(settleReservationRef, args)
    const m = await ctx.meta.getTransactionMetrics()
    return { receipt, cost: [m.databaseQueries.used, m.documentsRead.used, m.bytesRead.used, m.documentsWritten.used, m.bytesWritten.used] }
  })
  expect(measured.receipt).toEqual({
    kind: 'settled', reservationId: prior._id, status: 'settled_charged', heldMicroUsd: 0,
    settledMicroUsd: 4000, reconciliationRequired: false, revision: 2, settledAt: now + 100,
  })
  expect(await t.run(ctx => ctx.db.get(prior._id))).toEqual({
    ...prior, status: 'settled_charged', heldMicroUsd: 0, settledMicroUsd: 4000, reconciliationRequired: false,
    outcomeCode: 'settled_charged', settledAt: now + 100, updatedAt: now + 100, revision: 2,
    settlementIdempotencyKeyHash: await digest('settle:settle-legacy'),
    settlementOutcomeDigest: await digest(JSON.stringify({ outcome: 'charged', actualChargeMicroUsd: 4000, outcomeCode: null })),
  })
  expect(measured.cost).toEqual([4, 6, read, 4, written])
  const replay = await t.mutation(async (ctx) => {
    const receipt = await ctx.runMutation(settleReservationRef, args)
    const m = await ctx.meta.getTransactionMetrics()
    return { receipt, cost: [m.databaseQueries.used, m.documentsRead.used, m.bytesRead.used, m.documentsWritten.used, m.bytesWritten.used] }
  })
  expect.soft(replay.receipt).toEqual({
    ...measured.receipt, kind: 'replayed', dispatchState: 'dispatched', productMonthKey, providerWindowKey: productMonthKey,
    maxChargeMicroUsd: 4000, outcomeCode: 'settled_charged', createdAt: now, dispatchedAt: now,
  })
  expect(replay.cost).toEqual([1, 1, replayRead, 0, 0])
  for (const estimatedChargeMicroUsd of [100, 200]) {
    await expect.soft(t.mutation(settleReservationRef, { ...args, estimatedChargeMicroUsd })).rejects.toThrow('different outcome')
  }
})

test('#848 paid-only rollback denies reserve, releases unused holds and preserves dispatched v2 settlement', async () => {
  const t = convexTest(schema, modules)
  const now = Date.UTC(2026, 11, 5, 12)
  const { scope } = await seedEntitledOwnerAndVoid(t, OWNER_A, { now })
  const tokenIdentifier = OWNER_A.tokenIdentifier
  const reserve = (key: string) => t.mutation(reserveAndSealDispatchPermitRef, {
    tokenIdentifier, ...scope, provider: 'web_exa_lite', nowMs: now,
    idempotencyKeyHash: hexHash(key), requestFingerprint: hexHash(key), queryFingerprint: keyedFingerprint(key),
  })
  phaseGFlags.paid = false
  expect(await reserve('a1')).toMatchObject({ kind: 'denied', reason: 'provider_lane_disabled' })
  expect(await t.run(ctx => ctx.db.query('phaseGSearchReservations').first())).toBeNull()
  phaseGFlags.paid = true
  const reserved = await reserve('b2')
  if (reserved.kind !== 'admitted') throw new Error('missing permit')
  phaseGFlags.paid = false
  const dispatch = (permit: typeof reserved) => t.mutation(markPermitDispatchedRef, {
    tokenIdentifier, reservationId: permit.reservationId, permitToken: permit.permitToken, expectedRevision: permit.revision, nowMs: now + 1,
  })
  expect(await dispatch(reserved)).toMatchObject({ kind: 'denied', reason: 'provider_lane_disabled' })
  const released = await t.run(ctx => ctx.db.get(reserved.reservationId))
  expect(released).toMatchObject({ status: 'released_undispatched', heldMicroUsd: 0 })
  expect(await t.run(ctx => ctx.db.get(released!.budgetPeriodId))).toMatchObject({ reservedMicroUsd: 0 })
  expect(await t.run(ctx => ctx.db.get(released!.providerWindowId))).toMatchObject({ reservedRequests: 0, reservedMicroUsd: 0 })
  phaseGFlags.paid = true
  const live = await reserve('c3')
  if (live.kind !== 'admitted') throw new Error('missing permit')
  expect(await dispatch(live)).toMatchObject({ kind: 'dispatched' })
  phaseGFlags.enabled = false
  expect(await t.mutation(settleReservationRef, {
    tokenIdentifier, reservationId: live.reservationId, permitToken: live.permitToken, nowMs: now + 2,
    settlementIdempotencyKey: 'rollback-v2', outcome: 'charged', actualChargeMicroUsd: 4000,
  })).toMatchObject({ kind: 'settled', settledMicroUsd: 4000, billingAttributionStatus: 'not_applicable' })
  expect(await t.run(ctx => ctx.db.query('phaseGProviderDispatchLeases').first())).toBeNull()
})

test('legacy settlement rejects unsupported estimatedChargeMicroUsd before settlement, allows identical retry rejection, and preserves legacy + v2 replay parity', async () => {
  phaseGFlags.enabled = false
  const t = convexTest(schema, modules)
  const now = Date.UTC(2026, 11, 5)
  const productMonthKey = '2026-12'
  const permitToken = 'legacy-permit'
  const legacyUserId = 'legacy-owner-a'
  const digest = async (value: string) => {
    const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))
    return 'sha256:' + Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('')
  }
  const legacyRes = await t.run(async (ctx) => {
    const common = { storageVersion: 'learn-v2.phase-g-storage.v1' as const, revision: 1, createdAt: now, updatedAt: now }
    const provider = { provider: 'web_exa_lite' as const, providerAccountKey: 'exa', providerWindowKey: productMonthKey }
    const balance = { reservedMicroUsd: 4000, consumedMicroUsd: 0, unresolvedHoldCount: 0 }
    const budgetPeriodId = await ctx.db.insert('phaseGSearchBudgetPeriods', {
      ...common, ...balance, productMonthKey, ceilingMicroUsd: 25_000_000, ledgerStatus: 'active',
    })
    const providerWindowId = await ctx.db.insert('phaseGSearchProviderWindows', {
      ...common, ...balance, ...provider, windowStartsAt: utcMonthStartMs(productMonthKey), windowEndsAt: utcMonthEndMs(productMonthKey),
      maxRequests: 1000, maxSpendMicroUsd: 25_000_000, reservedRequests: 1, consumedRequests: 0, status: 'active',
    })
    const id = await ctx.db.insert('phaseGSearchReservations', {
      ...common, ...provider, budgetPeriodId, providerWindowId, productMonthKey, lane: 'web_exa_lite',
      userId: legacyUserId, providerWindowEndsAt: utcMonthEndMs(productMonthKey),
      maxChargeMicroUsd: 4000, heldMicroUsd: 4000, settledMicroUsd: 0, status: 'dispatched',
      dispatchState: 'dispatched', reconciliationRequired: true, permitNonceHash: await digest(permitToken),
      permitUsedAt: now, dispatchedAt: now, expiresAt: now + 300_000,
    })
    return (await ctx.db.get(id))!
  })

  const badArgs = {
    tokenIdentifier: legacyUserId,
    reservationId: legacyRes._id,
    permitToken,
    settlementIdempotencyKey: 'settle-legacy',
    outcome: 'charged' as const,
    actualChargeMicroUsd: 4000,
    estimatedChargeMicroUsd: 3200,
    resultCount: 1,
    nowMs: now + 100,
  }
  await expect(t.mutation(settleReservationRef, badArgs)).rejects.toThrow(/Estimated charge is not supported/u)
  await expect(t.mutation(settleReservationRef, badArgs)).rejects.toThrow(/Estimated charge is not supported/u)
  const afterReject = await t.run(ctx => ctx.db.get(legacyRes._id))
  expect(afterReject).toMatchObject({
    status: 'dispatched',
    heldMicroUsd: 4000,
    settledMicroUsd: 0,
  })
  expect(afterReject?.settlementIdempotencyKeyHash).toBeUndefined()

  const { estimatedChargeMicroUsd: _omit, ...goodArgs } = badArgs
  const settled = await t.mutation(async (ctx) => {
    const receipt = await ctx.runMutation(settleReservationRef, goodArgs)
    const m = await ctx.meta.getTransactionMetrics()
    return { receipt, queries: m.databaseQueries.used, docs: m.documentsRead.used, writes: m.documentsWritten.used, bytesWritten: m.bytesWritten.used }
  })
  expect(settled.receipt).toMatchObject({ kind: 'settled', status: 'settled_charged', settledMicroUsd: 4000 })
  expect([settled.queries, settled.docs, settled.writes, settled.bytesWritten]).toEqual([4, 6, 4, 2_080])
  const replayed = await t.mutation(async (ctx) => {
    const receipt = await ctx.runMutation(settleReservationRef, goodArgs)
    const m = await ctx.meta.getTransactionMetrics()
    return { receipt, queries: m.databaseQueries.used, docs: m.documentsRead.used, writes: m.documentsWritten.used }
  })
  expect(replayed.receipt).toMatchObject({ kind: 'replayed', status: 'settled_charged', settledMicroUsd: 4000 })
  expect([replayed.queries, replayed.docs, replayed.writes]).toEqual([1, 1, 0])

  const tV2 = convexTest(schema, modules)
  phaseGFlags.enabled = true
  phaseGFlags.paid = true
  const { scope } = await seedEntitledOwnerAndVoid(tV2, OWNER_A, { now })
  const reserved = await tV2.mutation(reserveAndSealDispatchPermitRef, {
    tokenIdentifier: OWNER_A.tokenIdentifier, ...scope, provider: 'web_exa_lite', nowMs: now,
    idempotencyKeyHash: hexHash('v2-est'), requestFingerprint: hexHash('v2-est'), queryFingerprint: keyedFingerprint('v2-est'),
  })
  if (reserved.kind !== 'admitted') throw new Error('Expected admitted v2 reservation')
  expect(await tV2.mutation(markPermitDispatchedRef, {
    tokenIdentifier: OWNER_A.tokenIdentifier, reservationId: reserved.reservationId,
    permitToken: reserved.permitToken, expectedRevision: reserved.revision, nowMs: now + 1,
  })).toMatchObject({ kind: 'dispatched' })
  const v2SettleArgs = {
    tokenIdentifier: OWNER_A.tokenIdentifier, reservationId: reserved.reservationId, permitToken: reserved.permitToken,
    settlementIdempotencyKey: 'v2-est-settle', outcome: 'charged' as const,
    actualChargeMicroUsd: 4000, estimatedChargeMicroUsd: 3200, resultCount: 1, nowMs: now + 2,
  }
  expect(await tV2.mutation(settleReservationRef, v2SettleArgs)).toMatchObject({ kind: 'settled', settledMicroUsd: 4000 })
  expect(await tV2.mutation(settleReservationRef, v2SettleArgs)).toMatchObject({ kind: 'replayed', settledMicroUsd: 4000 })
})

test('#848 Fix #9: different-key legacy settlement terminal branches omit providerAccountKey (exact d57f7910 shape) while v2 retains it', async () => {
  phaseGFlags.enabled = false
  const t = convexTest(schema, modules)
  const now = Date.UTC(2026, 11, 5)
  const productMonthKey = '2026-12'
  const permitToken = 'legacy-diff-key-permit'
  const legacyUserId = 'legacy-owner-diff-key'
  const digest = async (value: string) => {
    const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))
    return 'sha256:' + Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('')
  }
  const seedLegacyDispatched = async () => t.run(async (ctx) => {
    const common = { storageVersion: LEARN_PHASE_G_STORAGE_VERSION, createdAt: now, updatedAt: now, revision: 1 }
    const balance = { reservedMicroUsd: 4000, consumedMicroUsd: 0, unresolvedHoldCount: 0 }
    const provider = { provider: 'web_exa_lite' as const, providerAccountKey: 'exa', providerWindowKey: productMonthKey }
    const budgetPeriodId = await ctx.db.insert('phaseGSearchBudgetPeriods', {
      ...common, ...balance, productMonthKey, ceilingMicroUsd: 25_000_000, ledgerStatus: 'active',
    })
    const providerWindowId = await ctx.db.insert('phaseGSearchProviderWindows', {
      ...common, ...balance, ...provider, windowStartsAt: utcMonthStartMs(productMonthKey), windowEndsAt: utcMonthEndMs(productMonthKey),
      maxRequests: 1000, maxSpendMicroUsd: 25_000_000, reservedRequests: 1, consumedRequests: 0, status: 'active',
    })
    const id = await ctx.db.insert('phaseGSearchReservations', {
      ...common, ...provider, budgetPeriodId, providerWindowId, productMonthKey, lane: 'web_exa_lite',
      userId: legacyUserId, providerWindowEndsAt: utcMonthEndMs(productMonthKey),
      maxChargeMicroUsd: 4000, heldMicroUsd: 4000, settledMicroUsd: 0, status: 'dispatched',
      dispatchState: 'dispatched', reconciliationRequired: true, permitNonceHash: await digest(permitToken),
      permitUsedAt: now, dispatchedAt: now, expiresAt: now + 300_000,
    })
    return (await ctx.db.get(id))!
  })

  // 1. Settled legacy reservation -> different-key retry returns `already_settled` WITHOUT `providerAccountKey`.
  const settledLegacy = await seedLegacyDispatched()
  await t.mutation(settleReservationRef, {
    tokenIdentifier: legacyUserId,
    reservationId: settledLegacy._id,
    permitToken,
    settlementIdempotencyKey: 'legacy-settle-primary',
    outcome: 'charged',
    actualChargeMicroUsd: 4000,
    resultCount: 1,
    nowMs: now + 100,
  })
  const alreadySettled = await t.mutation(settleReservationRef, {
    tokenIdentifier: legacyUserId,
    reservationId: settledLegacy._id,
    permitToken,
    settlementIdempotencyKey: 'legacy-settle-different-key',
    outcome: 'charged',
    actualChargeMicroUsd: 4000,
    resultCount: 1,
    nowMs: now + 200,
  }) as Record<string, unknown>
  expect('providerAccountKey' in alreadySettled).toBe(false)
  expect(alreadySettled).toEqual({
    kind: 'already_settled',
    reservationId: settledLegacy._id,
    status: 'settled_charged',
    dispatchState: 'dispatched',
    reconciliationRequired: false,
    productMonthKey,
    providerWindowKey: productMonthKey,
    maxChargeMicroUsd: 4000,
    heldMicroUsd: 0,
    settledMicroUsd: 4000,
    revision: 2,
    outcomeCode: 'settled_charged',
    createdAt: now,
    dispatchedAt: now,
    settledAt: now + 100,
  })

  // 2. Ambiguous-hold legacy reservation -> different-key retry returns `already_held_for_reconciliation` WITHOUT `providerAccountKey`.
  const heldLegacy = await seedLegacyDispatched()
  await t.mutation(settleReservationRef, {
    tokenIdentifier: legacyUserId,
    reservationId: heldLegacy._id,
    permitToken,
    settlementIdempotencyKey: 'legacy-ambig-primary',
    outcome: 'ambiguous_timeout',
    outcomeCode: 'ambiguous_timeout',
    nowMs: now + 100,
  })
  const alreadyHeld = await t.mutation(settleReservationRef, {
    tokenIdentifier: legacyUserId,
    reservationId: heldLegacy._id,
    permitToken,
    settlementIdempotencyKey: 'legacy-ambig-different-key',
    outcome: 'definitive_no_charge',
    nowMs: now + 200,
  }) as Record<string, unknown>
  expect('providerAccountKey' in alreadyHeld).toBe(false)
  expect(alreadyHeld).toMatchObject({
    kind: 'already_held_for_reconciliation',
    reservationId: heldLegacy._id,
    status: 'ambiguous_hold',
    dispatchState: 'dispatched',
    reconciliationRequired: true,
    productMonthKey,
    providerWindowKey: productMonthKey,
    maxChargeMicroUsd: 4000,
    heldMicroUsd: 4000,
    settledMicroUsd: 0,
    revision: 2,
    outcomeCode: 'ambiguous_timeout',
    allowLabelledT2Teaching: true,
    fallbackTier: 'T2',
    reason: 'ambiguous_timeout',
  })

  // 3. V2 reservation different-key retries still retain `providerAccountKey`.
  const tV2 = convexTest(schema, modules)
  phaseGFlags.enabled = true
  phaseGFlags.paid = true
  const { scope } = await seedEntitledOwnerAndVoid(tV2, OWNER_A, { now })
  const reserved = await tV2.mutation(reserveAndSealDispatchPermitRef, {
    tokenIdentifier: OWNER_A.tokenIdentifier, ...scope, provider: 'web_exa_lite', nowMs: now,
    idempotencyKeyHash: hexHash('v2-diff-1'), requestFingerprint: hexHash('v2-diff-1'), queryFingerprint: keyedFingerprint('v2-diff-1'),
  })
  if (reserved.kind !== 'admitted') throw new Error('Expected admitted v2 reservation')
  await tV2.mutation(markPermitDispatchedRef, {
    tokenIdentifier: OWNER_A.tokenIdentifier, reservationId: reserved.reservationId,
    permitToken: reserved.permitToken, expectedRevision: reserved.revision, nowMs: now + 1,
  })
  await tV2.mutation(settleReservationRef, {
    tokenIdentifier: OWNER_A.tokenIdentifier, reservationId: reserved.reservationId, permitToken: reserved.permitToken,
    settlementIdempotencyKey: 'v2-diff-primary', outcome: 'charged', actualChargeMicroUsd: 4000, resultCount: 1, nowMs: now + 2,
  })
  const v2AlreadySettled = await tV2.mutation(settleReservationRef, {
    tokenIdentifier: OWNER_A.tokenIdentifier, reservationId: reserved.reservationId, permitToken: reserved.permitToken,
    settlementIdempotencyKey: 'v2-diff-retry', outcome: 'charged', actualChargeMicroUsd: 4000, resultCount: 1, nowMs: now + 3,
  }) as Record<string, unknown>
  expect(v2AlreadySettled.kind).toBe('already_settled')
  expect(v2AlreadySettled.providerAccountKey).toBe(TEST_EXA_ACCOUNT)
})

test('#848 R2 M1: legacy depth-1 invalidation preserves 0-query disabled parity on empty DB and prohibits 65th folderless record without sweepPending when enabled', async () => {
  const now = Date.UTC(2026, 11, 10, 16, 0, 0)
  const targetUrl = 'https://legacy-continuation.example.org/guide'

  // 1. Disabled mode on empty DB with continuationDepth: 1 -> exact disabled envelope + 0 DB queries/reads/writes!
  const tOff = convexTest(schema, modules)
  phaseGFlags.enabled = false
  const offProbe = await tOff.mutation(async (ctx) => {
    const result = await ctx.runMutation(internal.learnPhaseGSearch.invalidateSharedPublicSourceRights, {
      urls: [targetUrl],
      tokenIdentifier: OWNER_A.tokenIdentifier,
      continuationDepth: 1,
      nowMs: now,
    })
    const m = await ctx.meta.getTransactionMetrics()
    return {
      result,
      queries: m.databaseQueries.used,
      reads: m.documentsRead.used,
      writes: m.documentsWritten.used,
    }
  })
  expect(offProbe.result).toEqual({
    kind: 'disabled',
    invalidatedShared: 0,
    invalidatedOwnerSources: 0,
  })
  expect(offProbe.queries).toBe(0)
  expect(offProbe.reads).toBe(0)
  expect(offProbe.writes).toBe(0)
  expect(await tOff.run(ctx => ctx.db.system.query('_scheduled_functions').collect())).toHaveLength(0)

  // 2. Enabled mode: legacy depth-1 continuation scheduled by base (64 already prohibited + 65th live,
  //    NO sweepPending cache row) MUST prohibit record 65, withhold excerpt, and block T0 promotion!
  const tOn = convexTest(schema, modules)
  phaseGFlags.enabled = true
  await tOn.run(async (ctx) => {
    await ctx.db.insert('users', {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      name: OWNER_A.name,
      learnV2Entitlement: { enabled: true, updatedAt: now },
    })
  })
  const { record65VoidId, record65SourceId } = await tOn.run(async (ctx) => {
    let lastVoidId: Id<'phaseGFolderlessVoids'> | null = null
    let lastSourceId: Id<'phaseGFolderlessSources'> | null = null
    for (let i = 0; i < 65; i++) {
      const voidId = await ctx.db.insert('phaseGFolderlessVoids', {
        storageVersion: LEARN_PHASE_G_STORAGE_VERSION,
        userId: OWNER_A.tokenIdentifier,
        title: `Legacy continuation void ${i}`,
        familiarity: 'Heard the terms',
        focus: 'Testing legacy continuation',
        stage: 'lesson',
        status: 'active',
        revision: 1,
        createdAt: now,
        updatedAt: now,
      })
      const isRecord65 = i === 64
      const sourceId = await ctx.db.insert('phaseGFolderlessSources', {
        storageVersion: LEARN_PHASE_G_STORAGE_VERSION,
        userId: OWNER_A.tokenIdentifier,
        folderlessVoidId: voidId,
        sourceKey: `legacy-cont-key-${i}`,
        publicSourceId: `cand:legacycont${String(i).padStart(4, '0')}`,
        canonicalUrl: targetUrl,
        tier: 'T1',
        originalTier: 'T1',
        title: `Legacy source ${i}`,
        displayHost: 'legacy-continuation.example.org',
        publicLocator: targetUrl,
        attribution: 'Legacy Publisher',
        rightsStatus: isRecord65 ? 'permitted' : 'prohibited',
        verifiedContentHash: 'a'.repeat(64),
        verifiedContentType: 'text/html',
        verifiedExcerpt: isRecord65 ? 'Record 65 live excerpt that must be withdrawn.' : '',
        hasEntailmentVerifiedT0Block: false,
        revision: 1,
        createdAt: now,
        updatedAt: now,
      })
      if (isRecord65) {
        lastVoidId = voidId
        lastSourceId = sourceId
      }
    }
    return { record65VoidId: lastVoidId!, record65SourceId: lastSourceId! }
  })

  // Confirm NO shared cache/sweepPending row exists (base deleted cache at depth 0).
  expect(await tOn.run(ctx => ctx.db.query('phaseGSharedPublicSources').collect())).toHaveLength(0)

  const depth1Result = await tOn.mutation(internal.learnPhaseGSearch.invalidateSharedPublicSourceRights, {
    urls: [targetUrl],
    tokenIdentifier: OWNER_A.tokenIdentifier,
    continuationDepth: 1,
    nowMs: now + 100,
  })
  expect(depth1Result).toMatchObject({
    kind: 'invalidated',
    invalidatedOwnerSources: 1,
  })

  const record65After = await tOn.run(ctx => ctx.db.get(record65SourceId))
  expect(record65After).toMatchObject({
    rightsStatus: 'prohibited',
    verifiedExcerpt: '',
    tier: 'T1',
    hasEntailmentVerifiedT0Block: false,
    revision: 2,
  })

  const ownerA = tOn.withIdentity(OWNER_A)
  const workspace = await ownerA.query(api.learnPhaseGEmptyKb.getFolderlessVoidWorkspace, {
    folderlessVoidId: record65VoidId,
  }) as { workspace: { sources: Array<{ id: Id<'phaseGFolderlessSources'>, rightsStatus: string, verifiedExcerpt: string }> } }
  const wsSource = workspace.workspace.sources.find(s => s.id === record65SourceId)
  expect(wsSource).toMatchObject({ rightsStatus: 'prohibited', verifiedExcerpt: '' })

  await expect(ownerA.mutation(api.learnPhaseGEmptyKb.promoteDiscoveredSourceToT0, {
    folderlessVoidId: record65VoidId,
    sourceId: record65SourceId,
    expectedSourceRevision: record65After!.revision,
  })).rejects.toThrow(/prohibited/u)
})

test('#848 R2 M2 & A5: legacy terminal settleReservation (with estimatedChargeMicroUsd) and reconcileAmbiguousHold (d57f7910 envelope) preserve already_settled parity while non-terminal calls stay strict', async () => {
  const t = convexTest(schema, modules)
  phaseGFlags.enabled = false
  const now = Date.UTC(2026, 11, 10, 17, 0, 0)
  const productMonthKey = utcMonthKeyFromTimestamp(now)
  const permitToken = 'legacy-terminal-permit-token-1234'
  const legacyUserId = 'https://auth.example.com|legacy-terminal-owner'
  const digest = async (value: string) => {
    const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)))
    return `sha256:${[...bytes].map(b => b.toString(16).padStart(2, '0')).join('')}`
  }

  const seedLegacyReservation = async (status: 'dispatched' | 'ambiguous_hold') => t.run(async (ctx) => {
    const common = { storageVersion: LEARN_PHASE_G_STORAGE_VERSION, createdAt: now, updatedAt: now, revision: 1 }
    const balance = { reservedMicroUsd: 4000, consumedMicroUsd: 0, unresolvedHoldCount: status === 'ambiguous_hold' ? 1 : 0 }
    const provider = { provider: 'web_exa_lite' as const, providerAccountKey: 'exa', providerWindowKey: productMonthKey }
    const budgetPeriodId = await ctx.db.insert('phaseGSearchBudgetPeriods', {
      ...common, ...balance, productMonthKey, ceilingMicroUsd: PHASE_G_MONTHLY_BUDGET_MICRO_USD, ledgerStatus: 'active',
    })
    const providerWindowId = await ctx.db.insert('phaseGSearchProviderWindows', {
      ...common, ...balance, ...provider, windowStartsAt: utcMonthStartMs(productMonthKey), windowEndsAt: utcMonthEndMs(productMonthKey),
      maxRequests: 100, reservedRequests: 1, consumedRequests: 0, maxSpendMicroUsd: PHASE_G_MONTHLY_BUDGET_MICRO_USD,
      status: 'active',
    })
    const id = await ctx.db.insert('phaseGSearchReservations', {
      ...common, ...provider, budgetPeriodId, providerWindowId, productMonthKey, lane: 'web_exa_lite',
      userId: legacyUserId, providerWindowEndsAt: utcMonthEndMs(productMonthKey),
      maxChargeMicroUsd: 4000, heldMicroUsd: 4000, settledMicroUsd: 0, status,
      dispatchState: 'dispatched', reconciliationRequired: true, permitNonceHash: await digest(permitToken),
      permitUsedAt: now, dispatchedAt: now, expiresAt: now + 300_000,
      ...(status === 'ambiguous_hold' ? { outcomeCode: 'ambiguous_timeout' } : {}),
    })
    return (await ctx.db.get(id))!
  })

  // 1. Settle a legacy reservation cleanly, then retry with a DIFFERENT key AND estimatedChargeMicroUsd: 3200
  //    while capabilities are OFF -> must return `already_settled` with 0 writes and NO `providerAccountKey`!
  const settledLegacy = await seedLegacyReservation('dispatched')
  await t.mutation(settleReservationRef, {
    tokenIdentifier: legacyUserId,
    reservationId: settledLegacy._id,
    permitToken,
    settlementIdempotencyKey: 'legacy-m2-primary',
    outcome: 'charged',
    actualChargeMicroUsd: 4000,
    resultCount: 1,
    nowMs: now + 100,
  })
  const m2Retry = await t.mutation(async (ctx) => {
    const result = await ctx.runMutation(settleReservationRef, {
      tokenIdentifier: legacyUserId,
      reservationId: settledLegacy._id,
      permitToken,
      settlementIdempotencyKey: 'legacy-m2-different-key-with-estimate',
      outcome: 'charged',
      actualChargeMicroUsd: 4000,
      estimatedChargeMicroUsd: 3200,
      resultCount: 1,
      nowMs: now + 200,
    }) as Record<string, unknown>
    const m = await ctx.meta.getTransactionMetrics()
    return { result, writes: m.documentsWritten.used }
  })
  expect(m2Retry.writes).toBe(0)
  expect('providerAccountKey' in m2Retry.result).toBe(false)
  expect(m2Retry.result).toEqual({
    kind: 'already_settled',
    reservationId: settledLegacy._id,
    status: 'settled_charged',
    dispatchState: 'dispatched',
    reconciliationRequired: false,
    productMonthKey,
    providerWindowKey: productMonthKey,
    maxChargeMicroUsd: 4000,
    heldMicroUsd: 0,
    settledMicroUsd: 4000,
    revision: 2,
    outcomeCode: 'settled_charged',
    createdAt: now,
    dispatchedAt: now,
    settledAt: now + 100,
  })

  // Same-key replay with unbound estimatedChargeMicroUsd still fails the digest check!
  await expect(t.mutation(settleReservationRef, {
    tokenIdentifier: legacyUserId,
    reservationId: settledLegacy._id,
    permitToken,
    settlementIdempotencyKey: 'legacy-m2-primary',
    outcome: 'charged',
    actualChargeMicroUsd: 4000,
    estimatedChargeMicroUsd: 3200,
    resultCount: 1,
    nowMs: now + 200,
  })).rejects.toThrow(/different outcome/u)

  // Non-terminal legacy reservation with estimatedChargeMicroUsd STILL throws!
  const openLegacy = await seedLegacyReservation('dispatched')
  await expect(t.mutation(settleReservationRef, {
    tokenIdentifier: legacyUserId,
    reservationId: openLegacy._id,
    permitToken,
    settlementIdempotencyKey: 'legacy-m2-non-terminal-estimate',
    outcome: 'charged',
    actualChargeMicroUsd: 4000,
    estimatedChargeMicroUsd: 3200,
    resultCount: 1,
    nowMs: now + 200,
  })).rejects.toThrow(/Estimated charge is not supported for legacy Phase G reservations/u)

  // 2. A5: Different-key reconcileAmbiguousHold on already-settled legacy reservation using original d57f7910 envelope
  //    (omitting billingEvidenceId, providerAccountKey, binding args) -> byte-identical legacy `already_settled` with 0 writes!
  const a5Retry = await t.mutation(async (ctx) => {
    const result = await ctx.runMutation(reconcileAmbiguousHoldRef, {
      reservationId: settledLegacy._id,
      reconciliationIdempotencyKey: 'legacy-a5-different-key',
      provider: 'web_exa_lite',
      providerWindowKey: productMonthKey,
      productMonthKey,
      confirmedChargeMicroUsd: 4000,
      evidenceSource: 'exa_invoice_2026_12',
      nowMs: now + 300,
    }) as Record<string, unknown>
    const m = await ctx.meta.getTransactionMetrics()
    return { result, writes: m.documentsWritten.used }
  })
  expect(a5Retry.writes).toBe(0)
  expect('providerAccountKey' in a5Retry.result).toBe(false)
  expect(a5Retry.result).toEqual({
    kind: 'already_settled',
    reservationId: settledLegacy._id,
    status: 'settled_charged',
    dispatchState: 'dispatched',
    reconciliationRequired: false,
    productMonthKey,
    providerWindowKey: productMonthKey,
    maxChargeMicroUsd: 4000,
    heldMicroUsd: 0,
    settledMicroUsd: 4000,
    revision: 2,
    outcomeCode: 'settled_charged',
    createdAt: now,
    dispatchedAt: now,
    settledAt: now + 100,
  })

  // Non-terminal legacy reconciliation STILL strictly requires verified billing evidence ID!
  const openHold = await seedLegacyReservation('ambiguous_hold')
  await expect(t.mutation(reconcileAmbiguousHoldRef, {
    reservationId: openHold._id,
    reconciliationIdempotencyKey: 'legacy-a5-open-hold-no-evidence',
    provider: 'web_exa_lite',
    providerWindowKey: productMonthKey,
    productMonthKey,
    confirmedChargeMicroUsd: 4000,
    evidenceSource: 'exa_invoice_2026_12',
    nowMs: now + 300,
  })).rejects.toThrow(/Invalid verified billing evidence ID/u)

  // R3 P2-low: Non-terminal legacy `ambiguous_hold` rejects `estimatedChargeMicroUsd` on a different-key retry
  // just like `dispatched`, while without an estimate it still returns `already_held_for_reconciliation` cleanly.
  await expect(t.mutation(settleReservationRef, {
    tokenIdentifier: legacyUserId,
    reservationId: openHold._id,
    permitToken,
    settlementIdempotencyKey: 'legacy-ambiguous-hold-with-estimate',
    outcome: 'charged',
    actualChargeMicroUsd: 4000,
    estimatedChargeMicroUsd: 3200,
    resultCount: 1,
    nowMs: now + 310,
  })).rejects.toThrow(/Estimated charge is not supported for legacy Phase G reservations/u)

  const holdWithoutEstimate = await t.mutation(settleReservationRef, {
    tokenIdentifier: legacyUserId,
    reservationId: openHold._id,
    permitToken,
    settlementIdempotencyKey: 'legacy-ambiguous-hold-no-estimate',
    outcome: 'charged',
    actualChargeMicroUsd: 4000,
    resultCount: 1,
    nowMs: now + 320,
  }) as Record<string, unknown>
  expect(holdWithoutEstimate.kind).toBe('already_held_for_reconciliation')
  expect('providerAccountKey' in holdWithoutEstimate).toBe(false)
})

test('#848 R3 M1: storeVerifiedSharedPublicSource and invalidateSharedPublicSourceRights return disabled with 0 DB queries/reads/writes even for nowMs 0 or fractional when Phase G is off without authenticated rollback work', async () => {
  const t = convexTest(schema, modules)
  phaseGFlags.enabled = false

  for (const badNowMs of [0, 1797000000000.5]) {
    const storeProbe = await t.mutation(async (ctx) => {
      const result = await ctx.runMutation(internal.learnPhaseGSearch.storeVerifiedSharedPublicSource, {
        canonicalUrl: 'https://openstax.org/books/off-mode-m1',
        publicLocator: 'https://openstax.org/books/off-mode-m1',
        title: 'Off-mode M1 Probe',
        attribution: 'OpenStax',
        rightsProvenance: 'html_license',
        contentHash: 'a'.repeat(64),
        contentType: 'text/html',
        verifiedExcerpt: 'Off-mode probe excerpt.',
        nowMs: badNowMs,
      })
      const m = await ctx.meta.getTransactionMetrics()
      return {
        result,
        queries: m.databaseQueries.used,
        reads: m.documentsRead.used,
        writes: m.documentsWritten.used,
      }
    })
    expect(storeProbe).toEqual({
      result: { kind: 'disabled' },
      queries: 0,
      reads: 0,
      writes: 0,
    })

    const invalidateProbe = await t.mutation(async (ctx) => {
      const result = await ctx.runMutation(internal.learnPhaseGSearch.invalidateSharedPublicSourceRights, {
        urls: ['https://openstax.org/books/off-mode-m1'],
        nowMs: badNowMs,
      })
      const m = await ctx.meta.getTransactionMetrics()
      return {
        result,
        queries: m.databaseQueries.used,
        reads: m.documentsRead.used,
        writes: m.documentsWritten.used,
      }
    })
    expect(invalidateProbe).toEqual({
      result: { kind: 'disabled', invalidatedShared: 0, invalidatedOwnerSources: 0 },
      queries: 0,
      reads: 0,
      writes: 0,
    })
  }

  // Strict timestamp validation remains enforced when authenticated rollback work is supplied while off...
  await expect(t.mutation(internal.learnPhaseGSearch.storeVerifiedSharedPublicSource, {
    canonicalUrl: 'https://openstax.org/books/off-mode-m1',
    publicLocator: 'https://openstax.org/books/off-mode-m1',
    title: 'Off-mode M1 Probe',
    attribution: 'OpenStax',
    rightsProvenance: 'html_license',
    contentHash: 'a'.repeat(64),
    contentType: 'text/html',
    verifiedExcerpt: 'Off-mode probe excerpt.',
    fetchLeaseToken: 'rollback-lease-token',
    nowMs: 0,
  })).rejects.toThrow(/Invalid timestamp/u)

  await expect(t.mutation(internal.learnPhaseGSearch.invalidateSharedPublicSourceRights, {
    urls: ['https://openstax.org/books/off-mode-m1'],
    fetchLeaseToken: 'rollback-lease-token',
    nowMs: 1797000000000.5,
  })).rejects.toThrow(/Invalid timestamp/u)

  // ...and when Phase G capabilities are enabled.
  phaseGFlags.enabled = true
  await expect(t.mutation(internal.learnPhaseGSearch.storeVerifiedSharedPublicSource, {
    canonicalUrl: 'https://openstax.org/books/off-mode-m1',
    publicLocator: 'https://openstax.org/books/off-mode-m1',
    title: 'Active M1 Probe',
    attribution: 'OpenStax',
    rightsProvenance: 'html_license',
    contentHash: 'a'.repeat(64),
    contentType: 'text/html',
    verifiedExcerpt: 'Active probe excerpt.',
    nowMs: 0,
  })).rejects.toThrow(/Invalid timestamp/u)

  await expect(t.mutation(internal.learnPhaseGSearch.invalidateSharedPublicSourceRights, {
    urls: ['https://openstax.org/books/off-mode-m1'],
    nowMs: 1797000000000.5,
  })).rejects.toThrow(/Invalid timestamp/u)
})

test('#863 Item 3: withdrawing /manual purges legacy 75f1cb91 percent-encoded /%6Danual shared-cache bytes while protecting replacement content', async () => {
  vi.useFakeTimers()
  try {
    phaseGFlags.enabled = true
    const t = convexTest(schema, modules)
    const now = Date.UTC(2026, 11, 13, 2, 0, 0)
    const canonicalUrl = 'https://legacy-cache-863.example.org/manual'
    const encodedLegacyUrl = 'https://legacy-cache-863.example.org/%6Danual'
    const unrelatedUrl = 'https://unrelated-cache-863.example.org/keep'

    // 1. Seed a legacy 75f1cb91 shared-cache row with percent-encoded path and NO redirect markers / rightsRevision / rightsGrants,
    //    plus an unrelated cached row that must stay untouched.
    const { legacyId, unrelatedId } = await t.run(async (ctx) => {
      const legacyId = await ctx.db.insert('phaseGSharedPublicSources', {
        storageVersion: 'learn-v2.phase-g-storage.v1',
        canonicalUrl: encodedLegacyUrl,
        publicLocator: 'https://legacy-cache-863.example.org/',
        title: 'Legacy Manual',
        attribution: 'legacy-cache-863.example.org (CC0-1.0)',
        license: 'CC0-1.0',
        rightsStatus: 'permitted',
        rightsProvenance: 'html_license',
        contentHash: 'a'.repeat(64),
        contentType: 'text/html',
        verifiedExcerpt: 'LEGACY_SECRET_EXCERPT_BYTES_863',
        topicTokens: ['legacy', 'manual'],
        searchText: 'Legacy Manual legacy manual',
        verifiedAt: now - 10_000,
        expiresAt: now + 86_400_000,
      })
      const unrelatedId = await ctx.db.insert('phaseGSharedPublicSources', {
        storageVersion: 'learn-v2.phase-g-storage.v1',
        canonicalUrl: unrelatedUrl,
        publicLocator: 'https://unrelated-cache-863.example.org/',
        title: 'Unrelated Manual',
        attribution: 'unrelated-cache-863.example.org (CC0-1.0)',
        license: 'CC0-1.0',
        rightsStatus: 'permitted',
        rightsProvenance: 'html_license',
        contentHash: 'b'.repeat(64),
        contentType: 'text/html',
        verifiedExcerpt: 'UNRELATED_KEEP_EXCERPT',
        topicTokens: ['unrelated', 'manual'],
        searchText: 'Unrelated Manual unrelated manual',
        verifiedAt: now - 10_000,
        expiresAt: now + 86_400_000,
      })
      return { legacyId, unrelatedId }
    })

    // 2. Withdraw canonical /manual and drain all scheduled continuations.
    const withdrawn = await t.mutation(internal.learnPhaseGSearch.invalidateSharedPublicSourceRights, {
      urls: [canonicalUrl],
      reason: 'rights_prohibited',
      nowMs: now,
    })
    expect(withdrawn.kind).toBe('invalidated')
    await t.finishAllScheduledFunctions(vi.runAllTimers)

    // 3. Assert legacy /%6Danual cache row and its stored bytes are completely purged, while unrelated row stays intact.
    expect(await t.run(ctx => ctx.db.get(legacyId))).toBeNull()
    const remaining = await t.run(ctx => ctx.db.query('phaseGSharedPublicSources').collect())
    expect(JSON.stringify(remaining)).not.toContain('LEGACY_SECRET_EXCERPT_BYTES_863')
    expect(await t.run(ctx => ctx.db.get(unrelatedId))).toMatchObject({
      rightsStatus: 'permitted',
      verifiedExcerpt: 'UNRELATED_KEEP_EXCERPT',
    })

    // 4. Replacement-content protection: seed a fresh legacy /%6Danual row behind >8 same-origin cache rows so withdrawal
    //    defers shared_hops_v2 to a continuation, then regrant /manual with replacement content at the new revision BEFORE
    //    draining continuations. After draining, stale legacy bytes are purged while the replacement cache row survives!
    const regrantUrl = 'https://replacement-863.example.org/manual'
    const regrantEncodedUrl = 'https://replacement-863.example.org/%6Danual'
    const staleLegacyId = await t.run(async (ctx) => {
      for (let i = 0; i < 10; i++) {
        await ctx.db.insert('phaseGSharedPublicSources', {
          storageVersion: 'learn-v2.phase-g-storage.v1',
          canonicalUrl: `https://replacement-863.example.org/!filler-${String(i).padStart(2, '0')}`,
          publicLocator: 'https://replacement-863.example.org/',
          title: `Filler ${i}`,
          attribution: 'filler',
          license: 'CC0-1.0',
          rightsStatus: 'permitted',
          rightsProvenance: 'html_license',
          contentHash: 'c'.repeat(64),
          contentType: 'text/html',
          verifiedExcerpt: `Filler excerpt ${i}`,
          topicTokens: ['filler'],
          searchText: `Filler ${i}`,
          verifiedAt: now - 10_000,
          expiresAt: now + 86_400_000,
        })
      }
      return await ctx.db.insert('phaseGSharedPublicSources', {
        storageVersion: 'learn-v2.phase-g-storage.v1',
        canonicalUrl: regrantEncodedUrl,
        publicLocator: 'https://replacement-863.example.org/',
        title: 'Stale Legacy Replacement Manual',
        attribution: 'replacement-863.example.org (CC0-1.0)',
        license: 'CC0-1.0',
        rightsStatus: 'permitted',
        rightsProvenance: 'html_license',
        contentHash: 'd'.repeat(64),
        contentType: 'text/html',
        verifiedExcerpt: 'STALE_PRE_REGRANT_BYTES',
        topicTokens: ['stale'],
        searchText: 'Stale Legacy Replacement Manual',
        verifiedAt: now - 10_000,
        expiresAt: now + 86_400_000,
      })
    })

    const withdrawnRegrant = await t.mutation(internal.learnPhaseGSearch.invalidateSharedPublicSourceRights, {
      urls: [regrantUrl],
      reason: 'robots_denied',
      nowMs: now + 100,
    })
    expect(withdrawnRegrant).toMatchObject({ kind: 'invalidated', continuationScheduled: true })

    // Regrant /manual with replacement content at revision 1 BEFORE continuation drains!
    const storedReplacement = await t.mutation(internal.learnPhaseGSearch.storeVerifiedSharedPublicSource, {
      canonicalUrl: regrantUrl,
      publicLocator: regrantUrl,
      title: 'Replacement Permitted Manual',
      attribution: 'replacement-863.example.org (CC0-1.0)',
      license: 'CC0-1.0',
      licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
      rightsProvenance: 'html_license',
      contentHash: 'e'.repeat(64),
      contentType: 'text/html',
      verifiedExcerpt: 'FRESH_REPLACEMENT_EXCERPT_BYTES',
      expectedRightsRevision: 1,
      nowMs: now + 200,
    })
    expect(storedReplacement).toMatchObject({ kind: 'updated', rightsRevision: 1 })

    // Drain all scheduled continuations.
    await t.finishAllScheduledFunctions(vi.runAllTimers)

    // Stale legacy row (rev 0 < 1) MUST be deleted, while replacement cache row (rev 1) MUST survive!
    expect(await t.run(ctx => ctx.db.get(staleLegacyId))).toBeNull()
    const replacementRow = await t.run(ctx => ctx.db.query('phaseGSharedPublicSources')
      .withIndex('by_canonicalUrl', q => q.eq('canonicalUrl', regrantUrl))
      .unique())
    expect(replacementRow).toMatchObject({
      rightsStatus: 'permitted',
      rightsRevision: 1,
      verifiedExcerpt: 'FRESH_REPLACEMENT_EXCERPT_BYTES',
    })
    const allAfter = await t.run(ctx => ctx.db.query('phaseGSharedPublicSources').collect())
    expect(JSON.stringify(allAfter)).not.toContain('STALE_PRE_REGRANT_BYTES')
  }
  finally {
    vi.useRealTimers()
  }
})

test('R1b #3: legacy 0618dda5 shared_hops continuation cursor (by_hasRedirectHops_and_rightsStatus) restarts cleanly at shared_hops_v2 without cursor rejection', async () => {
  vi.useFakeTimers()
  try {
    phaseGFlags.enabled = true
    const t = convexTest(schema, modules)
    const now = Date.UTC(2026, 11, 13, 2, 10, 0)
    const targetUrl = 'https://legacy-cursor-864.example.org/manual'
    const encodedLegacyUrl = 'https://legacy-cursor-864.example.org/%6Danual'
    const redirectedUrl = 'https://redirect-target-864.example.org/article'

    // 1. Seed a canonical withdrawal sweep row (rev 1, sweepPending: true), a legacy /%6Danual cache row,
    //    and multi-hop redirected cache rows so we can mint a REAL by_hasRedirectHops_and_rightsStatus cursor.
    const { sweepId, legacyEncodedId, redirectedCacheId, legacyCursor } = await t.run(async (ctx) => {
      const targetKey = await sourceRightsKey(targetUrl)
      if (!targetKey) throw new Error('Expected targetKey')
      const sweepId = await ctx.db.insert('phaseGSharedPublicSources', {
        storageVersion: 'learn-v2.phase-g-storage.v1',
        canonicalUrl: targetKey,
        publicLocator: '',
        title: '',
        attribution: '',
        rightsStatus: 'prohibited',
        rightsProvenance: 'robots_denied',
        rightsRevision: 1,
        observationVersion: 1,
        rightsWithdrawnAt: now,
        sweepPending: true,
        contentHash: '',
        contentType: 'text/html',
        verifiedExcerpt: '',
        topicTokens: [],
        searchText: '',
        verifiedAt: now,
        expiresAt: Number.MAX_SAFE_INTEGER,
      })
      const legacyEncodedId = await ctx.db.insert('phaseGSharedPublicSources', {
        storageVersion: 'learn-v2.phase-g-storage.v1',
        canonicalUrl: encodedLegacyUrl,
        publicLocator: 'https://legacy-cursor-864.example.org/',
        title: 'Legacy Encoded Manual',
        attribution: 'legacy-cursor-864.example.org',
        license: 'CC0-1.0',
        rightsStatus: 'permitted',
        rightsProvenance: 'html_license',
        contentHash: 'a'.repeat(64),
        contentType: 'text/html',
        verifiedExcerpt: 'LEGACY_CURSOR_SECRET_EXCERPT',
        topicTokens: ['legacy'],
        searchText: 'Legacy Encoded Manual',
        verifiedAt: now - 5_000,
        expiresAt: now + 86_400_000,
      })
      // Seed 2 rows with hasRedirectHops: true so paginating numItems: 1 issues a genuine non-null cursor!
      await ctx.db.insert('phaseGSharedPublicSources', {
        storageVersion: 'learn-v2.phase-g-storage.v1',
        canonicalUrl: 'https://unrelated-hop-864.example.org/keep',
        publicLocator: 'https://unrelated-hop-864.example.org/',
        title: 'Unrelated Hop',
        attribution: 'unrelated',
        rightsStatus: 'permitted',
        rightsProvenance: 'html_license',
        hasRedirectHops: true,
        rightsGrants: [{ key: 'unrelated-key', revision: 0 }],
        contentHash: 'b'.repeat(64),
        contentType: 'text/html',
        verifiedExcerpt: 'Keep unrelated hop.',
        topicTokens: ['unrelated'],
        searchText: 'Unrelated Hop',
        verifiedAt: now - 5_000,
        expiresAt: now + 86_400_000,
      })
      const redirectedCacheId = await ctx.db.insert('phaseGSharedPublicSources', {
        storageVersion: 'learn-v2.phase-g-storage.v1',
        canonicalUrl: redirectedUrl,
        publicLocator: 'https://redirect-target-864.example.org/',
        title: 'Redirected Matching Hop',
        attribution: 'redirected',
        rightsStatus: 'permitted',
        rightsProvenance: 'html_license',
        hasRedirectHops: true,
        rightsGrants: [{ key: targetKey, revision: 0, pathOnly: true }],
        contentHash: 'c'.repeat(64),
        contentType: 'text/html',
        verifiedExcerpt: 'REDIRECTED_HOP_SECRET_EXCERPT',
        topicTokens: ['redirected'],
        searchText: 'Redirected Matching Hop',
        verifiedAt: now - 5_000,
        expiresAt: now + 86_400_000,
      })
      const page1 = await ctx.db.query('phaseGSharedPublicSources')
        .withIndex('by_hasRedirectHops_and_rightsStatus', q => q.eq('hasRedirectHops', true).eq('rightsStatus', 'permitted'))
        .paginate({ cursor: null, numItems: 1 })
      if (page1.isDone || !page1.continueCursor) throw new Error('Expected non-null legacy cursor')
      return { sweepId, legacyEncodedId, redirectedCacheId, legacyCursor: page1.continueCursor }
    })

    // 2. Deliver an already-queued 0618dda5 legacy continuation job with an opaque production-format
    //    by_hasRedirectHops_and_rightsStatus cursor AND >8 cache rows so shared_hops_v2 must itself paginate!
    //    Also confirm a live convex-test by_hasRedirectHops_and_rightsStatus cursor is accepted cleanly.
    await t.run(async (ctx) => {
      for (let i = 0; i < 9; i++) {
        await ctx.db.insert('phaseGSharedPublicSources', {
          storageVersion: 'learn-v2.phase-g-storage.v1',
          canonicalUrl: `https://aaa-cursor-filler-${String(i).padStart(2, '0')}.example.org/doc`,
          publicLocator: 'https://aaa-cursor-filler.example.org/',
          title: `Cursor Filler ${i}`,
          attribution: 'filler',
          rightsStatus: 'permitted',
          rightsProvenance: 'html_license',
          contentHash: 'd'.repeat(64),
          contentType: 'text/html',
          verifiedExcerpt: `Cursor filler ${i}`,
          topicTokens: ['filler'],
          searchText: `Cursor Filler ${i}`,
          verifiedAt: now - 5_000,
          expiresAt: now + 86_400_000,
        })
      }
    })
    const resumedOpaque = await t.mutation(internal.learnPhaseGSearch.invalidateSharedPublicSourceRights, {
      sweeps: [{ id: sweepId, revision: 1 }],
      continuation: { stage: 'shared_hops', cursor: 'opaque-0618dda5-by_hasRedirectHops_and_rightsStatus-cursor' },
      nowMs: now + 100,
    })
    expect(resumedOpaque).toMatchObject({ kind: 'invalidated', continuationScheduled: true })
    const scheduledAfterReset = await t.run(ctx => ctx.db.system.query('_scheduled_functions').collect())
    const nextJobArgs = scheduledAfterReset
      .filter(j => j.name === 'learnPhaseGSearch:invalidateSharedPublicSourceRights')
      .map(j => j.args[0] as { continuation?: { stage?: string, sweepFormatVersion?: number } })
    expect(nextJobArgs.some(a => a.continuation?.stage === 'shared_hops_v2' && a.continuation?.sweepFormatVersion === 2)).toBe(true)
    expect(nextJobArgs.every(a => a.continuation?.stage !== 'shared_hops')).toBe(true)

    const resumedLiveCursor = await t.mutation(internal.learnPhaseGSearch.invalidateSharedPublicSourceRights, {
      sweeps: [{ id: sweepId, revision: 1 }],
      continuation: { stage: 'shared_hops', cursor: legacyCursor },
      nowMs: now + 110,
    })
    expect(resumedLiveCursor.kind).toBe('invalidated')
    await t.finishAllScheduledFunctions(vi.runAllTimers)

    // 3. Both the legacy /%6Danual row AND the cross-origin multi-hop row MUST be purged cleanly, sweepPending cleared!
    expect(await t.run(ctx => ctx.db.get(legacyEncodedId))).toBeNull()
    expect(await t.run(ctx => ctx.db.get(redirectedCacheId))).toBeNull()
    expect((await t.run(ctx => ctx.db.get(sweepId)))?.sweepPending).toBeUndefined()
    const remaining = await t.run(ctx => ctx.db.query('phaseGSharedPublicSources').collect())
    expect(JSON.stringify(remaining)).not.toContain('LEGACY_CURSOR_SECRET_EXCERPT')
    expect(JSON.stringify(remaining)).not.toContain('REDIRECTED_HOP_SECRET_EXCERPT')
  }
  finally {
    vi.useRealTimers()
  }
})

test.each([
  ['changed_bytes', 'admit'],
  ['identical_bytes_pdm', 'admit'],
  ['changed_bytes', 'corrections_only'],
  ['identical_bytes_pdm', 'corrections_only'],
] as const)(
  'R1a A3: cache-only legacy /%6Danual row (0 owner snapshots) triggers cleanup on %s (%s) and never duplicates in prepareDiscoveryContext',
  async (variant, mode) => {
    vi.useFakeTimers()
    try {
      phaseGFlags.enabled = true
      const t = convexTest(schema, modules)
      const now = Date.UTC(2026, 11, 13, 2, 20, 0)
      const ownerIdentity = { tokenIdentifier: `https://auth.example.com|a3-owner-${variant}-${mode}`, name: 'A3 Owner' }
      const owner = t.withIdentity(ownerIdentity)
      await owner.mutation(api.users.upsertUser, {})
      await t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: ownerIdentity.tokenIdentifier, enabled: true })
      const voidRes = await owner.mutation(api.learnPhaseGEmptyKb.createOrResumeFolderlessVoid, {
        title: 'Topology manifolds',
        familiarity: 'Heard the terms',
        focus: 'Compact manifolds handbook',
      })
      if (!voidRes.enabled) throw new Error('Expected enabled folderless void')

      const canonicalUrl = `https://cache-only-a3-${variant}-${mode}.example.org/manual`
      const encodedLegacyUrl = `https://cache-only-a3-${variant}-${mode}.example.org/%6Danual`
      const h1 = '1'.repeat(64)
      const h2 = '2'.repeat(64)

      // 1. Seed ONLY a legacy permitted /%6Danual cache row (ZERO owner snapshots, ZERO folderless sources).
      const legacyCacheId = await t.run(ctx => ctx.db.insert('phaseGSharedPublicSources', {
        storageVersion: 'learn-v2.phase-g-storage.v1',
        canonicalUrl: encodedLegacyUrl,
        publicLocator: `https://cache-only-a3-${variant}-${mode}.example.org/`,
        title: 'Topology Manifolds Legacy Handbook',
        attribution: 'cache-only-a3 (CC0-1.0)',
        license: 'CC0-1.0',
        licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
        rightsStatus: 'permitted',
        rightsProvenance: 'html_license',
        contentHash: h1,
        contentType: 'text/html',
        verifiedExcerpt: 'STALE_LEGACY_CC0_TOPOLOGY_MANIFOLDS_EXCERPT',
        topicTokens: ['topology', 'manifolds', 'compact', 'handbook'],
        searchText: 'Topology Manifolds Legacy Handbook topology manifolds compact handbook',
        verifiedAt: now - 10_000,
        expiresAt: now + 86_400_000,
      }))
      expect(await t.run(ctx => ctx.db.query('learnSourceSnapshots').collect())).toHaveLength(0)
      expect(await t.run(ctx => ctx.db.query('phaseGFolderlessSources').collect())).toHaveLength(0)

      // 2. Observe /manual with changed bytes or identical bytes + PDM.
      const newHash = variant === 'changed_bytes' ? h2 : h1
      const newLicense = variant === 'identical_bytes_pdm' ? 'PDM-1.0' : 'CC0-1.0'
      const newLicenseUrl = variant === 'identical_bytes_pdm'
        ? 'https://creativecommons.org/publicdomain/mark/1.0/'
        : 'https://creativecommons.org/publicdomain/zero/1.0/'
      const newExcerpt = variant === 'changed_bytes'
        ? 'FRESH_UPDATED_TOPOLOGY_MANIFOLDS_EXCERPT'
        : 'FRESH_PDM_TOPOLOGY_MANIFOLDS_EXCERPT'

      if (mode === 'admit') {
        const stored = await t.mutation(internal.learnPhaseGSearch.storeVerifiedSharedPublicSource, {
          canonicalUrl,
          publicLocator: canonicalUrl,
          title: 'Topology Manifolds Fresh Handbook',
          attribution: `cache-only-a3 (${newLicense})`,
          license: newLicense,
          licenseUrl: newLicenseUrl,
          rightsProvenance: 'html_license',
          contentHash: newHash,
          contentType: 'text/html',
          verifiedExcerpt: newExcerpt,
          fetch: { observationVersion: 0, urls: [canonicalUrl] },
          nowMs: now,
        })
        expect(stored.kind).toMatch(/stored|updated/u)

        // Cleanup MUST have been scheduled even with ZERO owner snapshots!
        const scheduled = await t.run(ctx => ctx.db.system.query('_scheduled_functions').collect())
        expect(scheduled.length).toBeGreaterThanOrEqual(1)

        // PRE-DRAIN: prepareDiscoveryContext MUST return ONLY the new canonical candidate (NEVER the stale /%6Danual duplicate!).
        const preDrainCtx = await t.query(internal.learnPhaseGSearch.prepareDiscoveryContext, {
          tokenIdentifier: ownerIdentity.tokenIdentifier,
          teachingScope: {
            kind: 'folderless_first_lesson',
            folderlessVoidId: voidRes.voidId,
            expectedVoidRevision: voidRes.revision,
          },
          nowMs: now + 50,
        })
        expect(preDrainCtx.admitted).toBe(true)
        const matchingPre = (preDrainCtx.sharedPublicCandidates ?? []).filter(c => c.url.includes(`cache-only-a3-${variant}-${mode}`))
        expect(matchingPre).toHaveLength(1)
        expect(matchingPre[0]).toMatchObject({
          url: canonicalUrl,
          license: newLicense,
          verifiedExcerpt: newExcerpt,
        })
        expect(JSON.stringify(preDrainCtx)).not.toContain('STALE_LEGACY_CC0_TOPOLOGY_MANIFOLDS_EXCERPT')
      }
      else {
        // Reserve and dispatch a REAL publisher_safe_fetch permit through registered mutations, then flip Phase G OFF (corrections_only).
        await seedApprovedProfiles(t, { now })
        const monthKey = utcMonthKeyFromTimestamp(now)
        const reserved = await t.mutation(reserveAndSealDispatchPermitRef, {
          tokenIdentifier: ownerIdentity.tokenIdentifier,
          teachingScope: {
            kind: 'folderless_first_lesson',
            folderlessVoidId: voidRes.voidId,
            expectedVoidRevision: voidRes.revision,
          },
          provider: 'publisher_safe_fetch',
          discoveryRunKey: hexHash(`a3run${variant === 'changed_bytes' ? '01' : '02'}`),
          idempotencyKeyHash: hexHash(`a3id${variant === 'changed_bytes' ? '01' : '02'}`),
          requestFingerprint: hexHash(`a3fp${variant === 'changed_bytes' ? '01' : '02'}`),
          queryFingerprint: keyedFingerprint(`a3qf${variant === 'changed_bytes' ? '01' : '02'}`),
          nowMs: now - 500,
        }) as { kind: string, reservationId: Id<'phaseGSearchReservations'>, permitToken: string, revision: number }
        expect(reserved.kind).toBe('admitted')
        const dispatched = await t.mutation(internal.learnPhaseGSearch.markPermitDispatched, {
          tokenIdentifier: ownerIdentity.tokenIdentifier,
          reservationId: reserved.reservationId,
          permitToken: reserved.permitToken,
          expectedRevision: reserved.revision,
          publisherUrl: canonicalUrl,
          nowMs: now - 100,
        }) as { kind: string, observationVersion?: number }
        expect(dispatched.kind).toBe('dispatched')
        void monthKey
        phaseGFlags.enabled = false
        await t.mutation(internal.learnPhaseGSearch.storeVerifiedSharedPublicSource, {
          canonicalUrl,
          publicLocator: canonicalUrl,
          title: 'Topology Manifolds Fresh Handbook',
          attribution: `cache-only-a3 (${newLicense})`,
          license: newLicense,
          licenseUrl: newLicenseUrl,
          rightsProvenance: 'html_license',
          contentHash: newHash,
          contentType: 'text/html',
          verifiedExcerpt: newExcerpt,
          publisherReservationId: reserved.reservationId,
          tokenIdentifier: ownerIdentity.tokenIdentifier,
          fetch: { observationVersion: dispatched.observationVersion ?? 0, urls: [canonicalUrl] },
          nowMs: now,
        })
      }

      // 3. Drain all scheduled functions -> stale legacy /%6Danual row & excerpt MUST be completely deleted!
      await t.finishAllScheduledFunctions(vi.runAllTimers)
      expect(await t.run(ctx => ctx.db.get(legacyCacheId))).toBeNull()
      const allShared = await t.run(ctx => ctx.db.query('phaseGSharedPublicSources').collect())
      expect(JSON.stringify(allShared)).not.toContain('STALE_LEGACY_CC0_TOPOLOGY_MANIFOLDS_EXCERPT')
      if (mode === 'admit') {
        const canonicalRow = allShared.find(r => r.canonicalUrl === canonicalUrl)
        expect(canonicalRow).toMatchObject({
          rightsStatus: 'permitted',
          license: newLicense,
          verifiedExcerpt: newExcerpt,
        })
      }
      else {
        // Re-enable and verify prepareDiscoveryContext never returns the purged legacy row.
        phaseGFlags.enabled = true
        const postCtx = await t.query(internal.learnPhaseGSearch.prepareDiscoveryContext, {
          tokenIdentifier: ownerIdentity.tokenIdentifier,
          teachingScope: {
            kind: 'folderless_first_lesson',
            folderlessVoidId: voidRes.voidId,
            expectedVoidRevision: voidRes.revision,
          },
          nowMs: now + 200,
        })
        expect(JSON.stringify(postCtx)).not.toContain('STALE_LEGACY_CC0_TOPOLOGY_MANIFOLDS_EXCERPT')
      }
    }
    finally {
      vi.useRealTimers()
    }
  },
)

test('#866 Item 4: unversioned 0618dda5 folderless_hops continuation past shared_hops restarts once at shared_hops_v2 (sweepFormatVersion: 2), purges legacy /%6Danual cache bytes, protects rev-1 replacement content, and drains folderless_hops cleanly', async () => {
  vi.useFakeTimers()
  try {
    phaseGFlags.enabled = true
    const t = convexTest(schema, modules)
    const now = Date.UTC(2026, 11, 13, 3, 0, 0)
    const targetUrl = 'https://legacy-folderless-handoff-866.example.org/manual'
    const encodedLegacyUrl = 'https://legacy-folderless-handoff-866.example.org/%6Danual'

    const { sweepId, legacyEncodedId, replacementCacheId, targetFolderlessId, folderlessCursor } = await t.run(async (ctx) => {
      const targetKey = (await sourceRightsKey(targetUrl))!
      const sweepId = await ctx.db.insert('phaseGSharedPublicSources', {
        storageVersion: LEARN_PHASE_G_STORAGE_VERSION,
        canonicalUrl: targetKey,
        publicLocator: '',
        title: '',
        attribution: '',
        rightsStatus: 'prohibited',
        rightsProvenance: 'robots_denied',
        rightsRevision: 1,
        observationVersion: 1,
        rightsWithdrawnAt: now,
        sweepPending: true,
        contentHash: '',
        contentType: 'text/html',
        verifiedExcerpt: '',
        topicTokens: [],
        searchText: '',
        verifiedAt: now,
        expiresAt: Number.MAX_SAFE_INTEGER,
      })

      // Seed 9 filler cache rows before legacy /%6Danual so shared_hops_v2 itself must paginate with sweepFormatVersion: 2!
      for (let i = 0; i < 9; i++) {
        await ctx.db.insert('phaseGSharedPublicSources', {
          storageVersion: LEARN_PHASE_G_STORAGE_VERSION,
          canonicalUrl: `https://aaa-handoff-filler-${String(i).padStart(2, '0')}.example.org/doc`,
          publicLocator: 'https://aaa-handoff-filler.example.org/',
          title: `Filler ${i}`,
          attribution: 'filler',
          rightsStatus: 'permitted',
          rightsProvenance: 'html_license',
          contentHash: 'd'.repeat(64),
          contentType: 'text/html',
          verifiedExcerpt: `Filler ${i}`,
          topicTokens: ['filler'],
          searchText: `Filler ${i}`,
          verifiedAt: now - 5_000,
          expiresAt: now + 86_400_000,
        })
      }

      const legacyEncodedId = await ctx.db.insert('phaseGSharedPublicSources', {
        storageVersion: LEARN_PHASE_G_STORAGE_VERSION,
        canonicalUrl: encodedLegacyUrl,
        publicLocator: 'https://legacy-folderless-handoff-866.example.org/',
        title: 'Legacy Encoded Manual',
        attribution: 'Publisher',
        license: 'CC0-1.0',
        rightsStatus: 'permitted',
        rightsProvenance: 'html_license',
        contentHash: 'a'.repeat(64),
        contentType: 'text/html',
        verifiedExcerpt: 'LEGACY_FOLDERLESS_HANDOFF_SECRET_866',
        topicTokens: ['manual'],
        searchText: 'Legacy Encoded Manual',
        verifiedAt: now - 5_000,
        expiresAt: now + 86_400_000,
      })

      // Replacement rev-1 canonical cache row (e.g. regranted after sweep started) MUST survive!
      const replacementCacheId = await ctx.db.insert('phaseGSharedPublicSources', {
        storageVersion: LEARN_PHASE_G_STORAGE_VERSION,
        canonicalUrl: targetUrl,
        publicLocator: targetUrl,
        title: 'Fresh Replacement Manual',
        attribution: 'Publisher',
        license: 'CC0-1.0',
        rightsStatus: 'permitted',
        rightsProvenance: 'html_license',
        rightsRevision: 1,
        rightsGrants: [{ key: targetKey, revision: 1, pathOnly: true }],
        contentHash: 'e'.repeat(64),
        contentType: 'text/html',
        verifiedExcerpt: 'REPLACEMENT_MANUAL_SURVIVES_866',
        topicTokens: ['manual'],
        searchText: 'Fresh Replacement Manual',
        verifiedAt: now + 10,
        expiresAt: now + 86_400_000,
      })

      // Seed 8 unrelated + 1 matching redirected folderless sources and mint a REAL 0618dda5 folderless_hops cursor!
      const voidId = await ctx.db.insert('phaseGFolderlessVoids', {
        storageVersion: LEARN_PHASE_G_STORAGE_VERSION,
        userId: OWNER_A.tokenIdentifier,
        title: 'Handoff Void',
        familiarity: 'Heard the terms',
        focus: 'Handoff test',
        stage: 'lesson',
        status: 'active',
        revision: 1,
        createdAt: now,
        updatedAt: now,
      })
      for (let i = 0; i < 8; i++) {
        await ctx.db.insert('phaseGFolderlessSources', {
          storageVersion: LEARN_PHASE_G_STORAGE_VERSION,
          userId: OWNER_A.tokenIdentifier,
          folderlessVoidId: voidId,
          sourceKey: `handoff-unrelated-${i}`,
          canonicalUrl: `https://unrelated-folderless-${i}.example.org/doc`,
          rightsKey: `sha256:${String(i).padStart(64, '0')}`,
          rightsRevision: 0,
          hasRedirectHops: true,
          tier: 'T1',
          originalTier: 'T1',
          title: `Unrelated ${i}`,
          displayHost: `unrelated-folderless-${i}.example.org`,
          publicLocator: `https://unrelated-folderless-${i}.example.org/`,
          attribution: 'Publisher',
          rightsStatus: 'permitted',
          rightsProvenance: 'html_license',
          verifiedContentHash: 'b'.repeat(64),
          verifiedContentType: 'text/html',
          verifiedExcerpt: `Unrelated folderless ${i}`,
          hasEntailmentVerifiedT0Block: false,
          revision: 1,
          createdAt: now - 1_000 + i,
          updatedAt: now - 1_000 + i,
        })
      }
      const targetFolderlessId = await ctx.db.insert('phaseGFolderlessSources', {
        storageVersion: LEARN_PHASE_G_STORAGE_VERSION,
        userId: OWNER_A.tokenIdentifier,
        folderlessVoidId: voidId,
        sourceKey: 'handoff-matching-target',
        canonicalUrl: 'https://redirect-dest-866.example.org/article',
        rightsKey: 'sha256:destkey',
        rightsRevision: 0,
        rightsGrants: [{ key: targetKey, revision: 0, pathOnly: true }],
        hasRedirectHops: true,
        tier: 'T1',
        originalTier: 'T1',
        title: 'Redirected Target Folderless',
        displayHost: 'redirect-dest-866.example.org',
        publicLocator: 'https://redirect-dest-866.example.org/',
        attribution: 'Publisher',
        rightsStatus: 'permitted',
        rightsProvenance: 'html_license',
        verifiedContentHash: 'c'.repeat(64),
        verifiedContentType: 'text/html',
        verifiedExcerpt: 'FOLDERLESS_TARGET_SECRET_866',
        hasEntailmentVerifiedT0Block: false,
        revision: 1,
        createdAt: now - 500,
        updatedAt: now - 500,
      })

      const page1 = await ctx.db.query('phaseGFolderlessSources')
        .withIndex('by_hasRedirectHops_and_rightsStatus', q => q.eq('hasRedirectHops', true).eq('rightsStatus', 'permitted'))
        .paginate({ cursor: null, numItems: 8 })
      if (page1.isDone || !page1.continueCursor) throw new Error('Expected non-null folderless_hops cursor')
      return { sweepId, legacyEncodedId, replacementCacheId, targetFolderlessId, folderlessCursor: page1.continueCursor }
    })

    // Resume an unversioned 0618dda5 continuation that already advanced past shared_hops into folderless_hops!
    const resumed = await t.mutation(internal.learnPhaseGSearch.invalidateSharedPublicSourceRights, {
      sweeps: [{ id: sweepId, revision: 1 }],
      continuation: { stage: 'folderless_hops', cursor: folderlessCursor },
      nowMs: now + 100,
    })
    expect(resumed).toMatchObject({ kind: 'invalidated', continuationScheduled: true })

    // Verify it restarted ONCE at shared_hops_v2 and stamped sweepFormatVersion: 2 on the scheduled continuation!
    const scheduledAfterFirst = await t.run(ctx => ctx.db.system.query('_scheduled_functions').collect())
    const nextArgs = scheduledAfterFirst
      .filter(j => j.name === 'learnPhaseGSearch:invalidateSharedPublicSourceRights')
      .map(j => j.args[0] as { continuation?: { stage?: string, sweepFormatVersion?: number } })
    expect(nextArgs).toHaveLength(1)
    expect(nextArgs[0]?.continuation).toMatchObject({
      sweepFormatVersion: 2,
      stage: 'shared_hops_v2',
    })

    // Drain ALL remaining scheduled continuations (must terminate cleanly without looping!).
    await t.finishAllScheduledFunctions(vi.runAllTimers)

    // 1. Legacy /%6Danual cache row and its excerpt bytes MUST be completely removed!
    expect(await t.run(ctx => ctx.db.get(legacyEncodedId))).toBeNull()
    const allShared = await t.run(ctx => ctx.db.query('phaseGSharedPublicSources').collect())
    expect(JSON.stringify(allShared)).not.toContain('LEGACY_FOLDERLESS_HANDOFF_SECRET_866')

    // 2. Replacement rev-1 canonical cache row MUST survive untouched!
    expect(await t.run(ctx => ctx.db.get(replacementCacheId))).toMatchObject({
      rightsStatus: 'permitted',
      rightsRevision: 1,
      verifiedExcerpt: 'REPLACEMENT_MANUAL_SURVIVES_866',
    })

    // 3. Redirected folderless target MUST also be prohibited and sweepPending cleared!
    expect(await t.run(ctx => ctx.db.get(targetFolderlessId))).toMatchObject({
      rightsStatus: 'prohibited',
      verifiedExcerpt: '',
    })
    expect((await t.run(ctx => ctx.db.get(sweepId)))?.sweepPending).toBeUndefined()
  }
  finally {
    vi.useRealTimers()
  }
})

test('#866 Item 2(a): carried paid Exa Lite dispatch permit sealed before rollback fails closed with provenance_backfill_required and releases its 4,000 micro-USD hold on 17 new unkeyed rows', async () => {
  phaseGFlags.enabled = true
  const t = convexTest(schema, modules)
  const now = Date.UTC(2026, 11, 13, 3, 15, 0)
  const { learningVoidId, blueprintRevisionId } = await seedEntitledOwnerAndVoid(t, OWNER_A, { now })

  const reserved = await t.mutation(reserveAndSealDispatchPermitRef, {
    tokenIdentifier: OWNER_A.tokenIdentifier,
    teachingScope: {
      kind: 'blueprint',
      learningVoidId,
      blueprintRevisionId,
      expectedVoidRevision: 1,
      expectedBlueprintRecordRevision: 1,
    },
    provider: 'web_exa_lite',
    discoveryRunKey: hexHash('866paidrun01'),
    idempotencyKeyHash: hexHash('866paidid01'),
    requestFingerprint: hexHash('866paidfp01'),
    queryFingerprint: keyedFingerprint('866paidqf01'),
    nowMs: now,
  }) as { kind: string, reservationId: Id<'phaseGSearchReservations'>, permitToken: string, revision: number }
  expect(reserved.kind).toBe('admitted')

  // Roll back Phase G -> create 17 new unkeyed ordinary permitted snapshots -> re-enable Phase G!
  phaseGFlags.enabled = false
  await t.run(async (ctx) => {
    for (let i = 0; i < 17; i++) {
      const url = `https://item2-paid-unkeyed.example.org/doc-${i}`
      const idRow = await ctx.db.insert('learnSourceIdentities', {
        userId: OWNER_A.tokenIdentifier,
        learningVoidId,
        origin: 'user_url',
        externalKey: `item2-paid-ext-${i}`,
        canonicalUrl: url,
        publicLocator: 'https://item2-paid-unkeyed.example.org/',
        privateLocator: url,
      })
      await ctx.db.insert('learnSourceSnapshots', {
        userId: OWNER_A.tokenIdentifier,
        sourceIdentityId: idRow,
        learningVoidId,
        blueprintRevisionId,
        revision: 1,
        recordRevision: 2,
        status: 'evaluated',
        effectiveStatus: 'evaluated',
        contentHash: '7'.repeat(64),
        publicLocator: 'https://item2-paid-unkeyed.example.org/',
        privateLocator: url,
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
  })

  phaseGFlags.enabled = true
  const denied = await t.mutation(internal.learnPhaseGSearch.markPermitDispatched, {
    tokenIdentifier: OWNER_A.tokenIdentifier,
    reservationId: reserved.reservationId,
    permitToken: reserved.permitToken,
    expectedRevision: reserved.revision,
    nowMs: now + 500,
  })
  expect(denied).toMatchObject({
    kind: 'denied',
    reason: 'provenance_backfill_required',
    allowLabelledT2Teaching: false,
  })
  expect(await t.run(ctx => ctx.db.get(reserved.reservationId))).toMatchObject({
    status: 'released_undispatched',
    heldMicroUsd: 0,
    outcomeCode: 'provenance_backfill_required',
  })
  const budgetPeriods = await t.run(ctx => ctx.db.query('phaseGSearchBudgetPeriods').collect())
  expect(budgetPeriods.every(p => p.reservedMicroUsd === 0)).toBe(true)
  const providerWindows = await t.run(ctx => ctx.db.query('phaseGSearchProviderWindows').collect())
  expect(providerWindows.every(w => w.reservedMicroUsd === 0 && w.reservedRequests === 0)).toBe(true)
  expect(await t.run(ctx => ctx.db.query('phaseGProviderDispatchLeases').collect())).toHaveLength(0)
})

test('M1 closed-beta cutover operator provider profile payloads (Exa Starter + Wikimedia) are accepted by upsertApprovedProviderProfile', async () => {
  phaseGFlags.enabled = true
  const t = convexTest(schema, modules)
  const dec2026Start = Date.UTC(2026, 11, 1, 0, 0, 0)
  const dec2026End = Date.UTC(2027, 0, 1, 0, 0, 0)
  expect(dec2026Start).toBe(1_796_083_200_000)
  expect(dec2026End).toBe(1_798_761_600_000)

  const exa = await t.mutation(internal.learnPhaseGSearch.upsertApprovedProviderProfile, {
    provider: 'web_exa_lite',
    providerAccountKey: 'exa-starter-dev-primary',
    profileVersion: 'm1-closed-beta.v1',
    approvalStatus: 'approved',
    approvedBy: 'owner',
    billingMode: 'paid',
    windowKind: 'utc_month',
    windowStartsAt: dec2026Start,
    windowEndsAt: dec2026End,
    providerWindowKey: '2026-12',
    maxRequestsPerWindow: 6250,
    maxSpendMicroUsdPerWindow: 25_000_000,
    maxChargeMicroUsdPerRequest: 4_000,
    costHeadroomMicroUsd: 0,
    maxConcurrentDispatches: 1,
    rateLimitRequests: 10,
    rateLimitWindowMs: 60_000,
    requireDispatchLease: true,
    credentialRef: 'env:EXA_API_KEY',
    endpointOrigin: 'https://api.exa.ai',
    supersedeActive: true,
    enabled: true,
  })
  expect(exa).toMatchObject({ kind: 'created' })
  if (exa.kind !== 'created') throw new Error('Expected created Exa profile')
  expect(await t.run(ctx => ctx.db.get(exa.profileId))).toMatchObject({
    approvalStatus: 'approved',
    enabled: true,
    maxSpendMicroUsdPerWindow: 25_000_000,
    maxChargeMicroUsdPerRequest: 4_000,
    maxConcurrentDispatches: 1,
  })

  const wikimedia = await t.mutation(internal.learnPhaseGSearch.upsertApprovedProviderProfile, {
    provider: 'open_database_wikimedia',
    providerAccountKey: 'wikimedia-free-dev',
    profileVersion: 'm1-closed-beta.v1',
    approvalStatus: 'approved',
    approvedBy: 'owner',
    billingMode: 'free',
    windowKind: 'utc_month',
    windowStartsAt: dec2026Start,
    windowEndsAt: dec2026End,
    providerWindowKey: '2026-12',
    maxRequestsPerWindow: 50_000,
    maxSpendMicroUsdPerWindow: 0,
    maxChargeMicroUsdPerRequest: 0,
    costHeadroomMicroUsd: 0,
    maxConcurrentDispatches: 3,
    rateLimitRequests: 60,
    rateLimitWindowMs: 60_000,
    requireDispatchLease: true,
    credentialRef: 'keyless',
    endpointOrigin: 'https://en.wikipedia.org',
    supersedeActive: true,
    enabled: true,
  })
  expect(wikimedia).toMatchObject({ kind: 'created' })
  if (wikimedia.kind !== 'created') throw new Error('Expected created Wikimedia profile')
  expect(await t.run(ctx => ctx.db.get(wikimedia.profileId))).toMatchObject({
    approvalStatus: 'approved',
    enabled: true,
    maxSpendMicroUsdPerWindow: 0,
    maxChargeMicroUsdPerRequest: 0,
    maxConcurrentDispatches: 3,
  })

  await expect(t.mutation(internal.learnPhaseGSearch.upsertApprovedProviderProfile, {
    provider: 'open_database_wikimedia',
    providerAccountKey: 'wikimedia-free-dev',
    profileVersion: 'm1-closed-beta.v2',
    approvalStatus: 'approved',
    approvedBy: 'owner',
    billingMode: 'free',
    windowKind: 'utc_month',
    windowStartsAt: dec2026Start,
    windowEndsAt: dec2026End,
    providerWindowKey: '2026-12',
    maxRequestsPerWindow: 50_000,
    maxSpendMicroUsdPerWindow: 0,
    maxChargeMicroUsdPerRequest: 0,
    costHeadroomMicroUsd: 0,
    maxConcurrentDispatches: 4,
    rateLimitRequests: 60,
    rateLimitWindowMs: 60_000,
    requireDispatchLease: true,
    credentialRef: 'keyless',
    endpointOrigin: 'https://en.wikipedia.org',
    supersedeActive: true,
    enabled: true,
  })).rejects.toThrow('Wikimedia concurrency exceeds hard limit of 3')
})
