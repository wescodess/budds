/// <reference types="vite/client" />
import { convexTest } from 'convex-test'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { api, internal } from './_generated/api'
import type { Id } from './_generated/dataModel'
import schema from './schema'
import { authorizeExport } from '../tests/fixtures/learn-v2-personal-export'
import { LEARN_PHASE_G_COLLECTIONS, LEARN_PHASE_G_STORAGE_VERSION } from '../shared/learn-phase-g-capabilities'
import {
  drainPhaseGReservationsForAccountDeletion,
  PHASE_G_DELETED_OWNER,
  PHASE_G_EXA_LITE_MAX_CHARGE_MICRO_USD,
  PHASE_G_MONTHLY_BUDGET_MICRO_USD,
  PHASE_G_PAID_OWNER_DAILY_LIMIT,
  PHASE_G_PAID_VOID_LIFETIME_LIMIT,
  PHASE_G_RESERVATION_TTL_MS,
  projectPhaseGReservationForOwnerExport,
  utcMonthStartMs,
} from './learnPhaseGSearch'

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

const prepareDiscoveryContextRef = internal.learnPhaseGSearch.prepareDiscoveryContext
const verifyDiscoveryDeliveryAuthorityRef = internal.learnPhaseGSearch.verifyDiscoveryDeliveryAuthority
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

function hexHash(seed: string): string {
  const repeated = seed.replace(/[^a-f0-9]/gu, 'a').padEnd(64, '0').slice(0, 64)
  return `sha256:${repeated}`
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
  } = {},
) {
  const now = options.now ?? Date.UTC(2026, 11, 5, 12, 0, 0)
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
      title: `${identity.name} Void`,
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
  phaseGFlags.enabled = true
  vi.stubEnv('LEARN_V2_ENABLED', 'true')
  vi.stubEnv('NUXT_BETTER_AUTH_SECRET', 'synthetic-phase-g-export-secret')
})

afterEach(() => {
  phaseGFlags.enabled = true
  vi.unstubAllEnvs()
})

describe('Phase G Transactional USD 25/mo Shared Reservation Ledger (#482, ADR-0014)', () => {
  test('ships default-off and incurs ZERO reads/writes when HAS_PHASE_G_CAPABILITIES === false (#642 parity)', async () => {
    expect(phaseGFlags.actualHasPhaseG).toBe(false)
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
      queryDigest: hexHash('3333'),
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
        queryDigest: hexHash('cccc1'),
        nowMs: now,
      }),
      t.mutation(reserveAndSealDispatchPermitRef, {
        tokenIdentifier: OWNER_B.tokenIdentifier,
        ...scopeB,
        provider: 'web_exa_lite',
        idempotencyKeyHash: hexHash('aaaa2'),
        requestFingerprint: hexHash('bbbb2'),
        queryDigest: hexHash('cccc2'),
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
      queryDigest: hexHash('e001'),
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
    expect(dupSameKey).toMatchObject({ kind: 'replayed', settledMicroUsd: 4_000 })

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
      queryDigest: hexHash('e002'),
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
      queryDigest: hexHash('3001'),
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
      queryDigest: hexHash('3002'),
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
      queryDigest: hexHash('3003'),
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
        .eq('providerAccountKey', 'default')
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
      queryDigest: hexHash('7001'),
      nowMs: now,
    }) as { reservationId: Id<'phaseGSearchReservations'>, permitToken: string }

    const expiredRes = await t.mutation(reserveAndSealDispatchPermitRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      ...scopeA1,
      provider: 'web_exa_lite',
      idempotencyKeyHash: hexHash('5002'),
      requestFingerprint: hexHash('6002'),
      queryDigest: hexHash('7002'),
      nowMs: now,
    }) as { reservationId: Id<'phaseGSearchReservations'>, permitToken: string }

    const dispatchedRes = await t.mutation(reserveAndSealDispatchPermitRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      ...scopeA2,
      provider: 'web_exa_lite',
      idempotencyKeyHash: hexHash('5003'),
      requestFingerprint: hexHash('6003'),
      queryDigest: hexHash('7003'),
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
    const { scope: scopeA } = await seedEntitledOwnerAndVoid(t, OWNER_A, { now: novTime })
    const { scope: scopeB } = await seedEntitledOwnerAndVoid(t, OWNER_B, { now: novTime })

    // Create an ambiguous hold in November on a provider window spanning into December.
    const novRes = await t.mutation(reserveAndSealDispatchPermitRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      ...scopeA,
      provider: 'web_exa_lite',
      providerWindowKey: windowKey,
      providerWindowStartsAt: windowStartsAt,
      providerWindowEndsAt: windowEndsAt,
      idempotencyKeyHash: hexHash('8001'),
      requestFingerprint: hexHash('8002'),
      queryDigest: hexHash('8003'),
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
      providerWindowKey: windowKey,
      providerWindowStartsAt: windowStartsAt,
      providerWindowEndsAt: windowEndsAt,
      idempotencyKeyHash: hexHash('9001'),
      requestFingerprint: hexHash('9002'),
      queryDigest: hexHash('9003'),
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
      provider: 'web_exa_lite',
      providerWindowKey: windowKey,
      productMonthKey: '2026-12', // wrong original UTC month!
      confirmedChargeMicroUsd: 0,
      evidenceSource: 'provider_invoice',
      nowMs: decTime + 1_000,
    })).rejects.toThrow(/does not match/u)

    // Reconciling against the ORIGINAL provider, window, and UTC month succeeds and releases carryover!
    const reconciled = await t.mutation(reconcileAmbiguousHoldRef, {
      reservationId: novRes.reservationId,
      reconciliationIdempotencyKey: 'good-reconcile',
      provider: 'web_exa_lite',
      providerWindowKey: windowKey,
      productMonthKey: '2026-11',
      confirmedChargeMicroUsd: 0,
      evidenceSource: 'provider_billing_api',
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
      queryDigest: hexHash('a103'),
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
        queryDigest: hexHash(`d${provider.length}`),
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
      queryDigest: hexHash('e103'),
      nowMs: now,
    }) as { reservationId: Id<'phaseGSearchReservations'>, permitToken: string }

    // Unresolved ambiguous billing hold (must survive anonymized with aggregate dollar hold intact!)
    const unresolved = await t.mutation(reserveAndSealDispatchPermitRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      ...scopeA,
      provider: 'web_exa_lite',
      providerAccountKey: 'exa-prod-acct-7',
      idempotencyKeyHash: hexHash('f101'),
      requestFingerprint: hexHash('f102'),
      queryDigest: hexHash('f103'),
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
      'createdAt',
      'dispatchedAt',
      'reconciliationRequired',
      'status',
      'updatedAt',
    ])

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
      provider: 'web_exa_lite',
      providerWindowKey: '2026-12',
      productMonthKey: '2026-12',
      confirmedChargeMicroUsd: 4_000,
      evidenceSource: 'exa_monthly_statement',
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
      'by_productMonthKey_and_status',
      'by_provider_and_reconciliationRequired_and_updatedAt',
      'by_reconciliationRequired_and_providerWindowEndsAt',
      'by_status_and_dispatchState_and_expiresAt',
      'by_userId',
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
      queryDigest: hexHash('cc03'),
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

    // 1. Undispatched permit sealed in November cannot dispatch after UTC month rollover into December.
    const lateNovPermit = await t.mutation(reserveAndSealDispatchPermitRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      ...scopeA,
      provider: 'web_exa_lite',
      idempotencyKeyHash: hexHash('dd01'),
      requestFingerprint: hexHash('dd02'),
      queryDigest: hexHash('dd03'),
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
      queryDigest: hexHash('ee03'),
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
      queryDigest: hexHash('ff03'),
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
        .eq('providerAccountKey', 'default')
        .eq('providerWindowKey', '2026-12'))
      .unique())
    expect(exaWindow?.status).toBe('review_required')

    const reconciledDuringRollback = await t.mutation(reconcileAmbiguousHoldRef, {
      reservationId: driftRes.reservationId,
      reconciliationIdempotencyKey: 'rollback-reconcile',
      provider: 'web_exa_lite',
      providerWindowKey: '2026-12',
      productMonthKey: '2026-12',
      confirmedChargeMicroUsd: 4_000,
      evidenceSource: 'exa_invoice',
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
      queryDigest: hexHash('1a03'),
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
    const { scope: scopeA1 } = await seedEntitledOwnerAndVoid(t, OWNER_A, { now: novTime })
    const { scope: scopeA2 } = await seedEntitledOwnerAndVoid(t, OWNER_A, { now: novTime })

    // 1. Spanning provider window: 2026-10-15 -> 2026-12-15 (overlaps Oct, Nov, Dec; does NOT overlap Jan)
    const spanStart = Date.UTC(2026, 9, 15, 0, 0, 0)
    const spanEnd = Date.UTC(2026, 11, 15, 0, 0, 0)
    const spanRes = await t.mutation(reserveAndSealDispatchPermitRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      ...scopeA1,
      provider: 'web_exa_lite',
      providerWindowKey: 'span-oct-dec',
      providerWindowStartsAt: spanStart,
      providerWindowEndsAt: spanEnd,
      idempotencyKeyHash: hexHash('b101'),
      requestFingerprint: hexHash('b102'),
      queryDigest: hexHash('b103'),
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
      provider: 'web_exa_lite',
      providerWindowKey: 'span-oct-dec',
      productMonthKey: '2026-11',
      billedProductMonthKey: '2026-10',
      confirmedChargeMicroUsd: 4_000,
      evidenceSource: 'exa_invoice',
      nowMs: novTime + 300,
    })).rejects.toThrow(/cannot precede reservation product month/u)

    // Negative: out-of-window future month (2027-01 when window ends 2026-12-15) MUST be rejected!
    await expect(t.mutation(reconcileAmbiguousHoldRef, {
      reservationId: spanRes.reservationId,
      reconciliationIdempotencyKey: 'out-of-window-reject',
      provider: 'web_exa_lite',
      providerWindowKey: 'span-oct-dec',
      productMonthKey: '2026-11',
      billedProductMonthKey: '2027-01',
      confirmedChargeMicroUsd: 4_000,
      evidenceSource: 'exa_invoice',
      nowMs: novTime + 400,
    })).rejects.toThrow(/does not overlap pinned provider accounting window/u)

    // Positive: valid forward overlapping month (2026-12) debits 2026-12 consumedMicroUsd and releases 2026-11 reservedMicroUsd!
    const forwardOk = await t.mutation(reconcileAmbiguousHoldRef, {
      reservationId: spanRes.reservationId,
      reconciliationIdempotencyKey: 'forward-month-ok',
      provider: 'web_exa_lite',
      providerWindowKey: 'span-oct-dec',
      productMonthKey: '2026-11',
      billedProductMonthKey: '2026-12',
      confirmedChargeMicroUsd: 4_000,
      evidenceSource: 'exa_invoice',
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

    // 2. Exact boundary equality: providerWindowEndsAt === utcMonthStartMs('2026-12') MUST be accepted for 2026-12!
    const exactBoundaryEnd = utcMonthStartMs('2026-12')
    const boundaryRes = await t.mutation(reserveAndSealDispatchPermitRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      ...scopeA2,
      provider: 'web_exa_lite',
      providerWindowKey: 'exact-nov-boundary',
      providerWindowStartsAt: utcMonthStartMs('2026-11'),
      providerWindowEndsAt: exactBoundaryEnd,
      idempotencyKeyHash: hexHash('b201'),
      requestFingerprint: hexHash('b202'),
      queryDigest: hexHash('b203'),
      nowMs: novTime + 600,
    }) as { reservationId: Id<'phaseGSearchReservations'>, permitToken: string, revision: number }

    await t.mutation(markPermitDispatchedRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      reservationId: boundaryRes.reservationId,
      permitToken: boundaryRes.permitToken,
      expectedRevision: boundaryRes.revision,
      nowMs: novTime + 700,
    })
    await t.mutation(settleReservationRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      reservationId: boundaryRes.reservationId,
      permitToken: boundaryRes.permitToken,
      settlementIdempotencyKey: 'boundary-timeout',
      outcome: 'ambiguous_timeout',
      nowMs: novTime + 800,
    })

    const boundaryReconciled = await t.mutation(reconcileAmbiguousHoldRef, {
      reservationId: boundaryRes.reservationId,
      reconciliationIdempotencyKey: 'boundary-ok',
      provider: 'web_exa_lite',
      providerWindowKey: 'exact-nov-boundary',
      productMonthKey: '2026-11',
      billedProductMonthKey: '2026-12',
      confirmedChargeMicroUsd: 4_000,
      evidenceSource: 'exa_boundary_invoice',
      nowMs: novTime + 900,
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
      queryDigest: hexHash('u103'),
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
      queryDigest: hexHash('fo03'),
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
        queryDigest: hexHash(`v12${i}`),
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
      queryDigest: hexHash('v123'),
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
        queryDigest: hexHash(`v22${i}`),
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
      queryDigest: hexHash('v321'),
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
      queryDigest: hexHash('w321'),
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
      queryDigest: hexHash('v322'),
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
      queryDigest: hexHash('t903'),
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

    // Seed Phase G reservations for both OWNER_A and OWNER_B.
    await t.mutation(reserveAndSealDispatchPermitRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      ...scopeA,
      provider: 'web_exa_lite',
      providerAccountKey: 'exa-secret-account-alpha',
      idempotencyKeyHash: hexHash('ea01'),
      requestFingerprint: hexHash('ea02'),
      queryDigest: hexHash('ea03'),
      nowMs: now,
    })
    await t.mutation(reserveAndSealDispatchPermitRef, {
      tokenIdentifier: OWNER_B.tokenIdentifier,
      ...scopeB,
      provider: 'web_exa_lite',
      providerAccountKey: 'exa-secret-account-beta',
      idempotencyKeyHash: hexHash('eb01'),
      requestFingerprint: hexHash('eb02'),
      queryDigest: hexHash('eb03'),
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
      'createdAt',
      'reconciliationRequired',
      'status',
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
      queryDigest: hexHash('f103'),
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

    // 1. Trigger provider_charge_exceeded in 2026-12 -> 2027-01 still fails closed with provider_review_required
    const p1 = await t.mutation(reserveAndSealDispatchPermitRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      ...scopeA,
      provider: 'web_exa_lite',
      idempotencyKeyHash: hexHash('cc01'),
      requestFingerprint: hexHash('cc02'),
      queryDigest: hexHash('cc03'),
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
      queryDigest: hexHash('cc06'),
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
      queryDigest: hexHash('dd03'),
      nowMs: now2,
    }) as { reservationId: Id<'phaseGSearchReservations'>, permitToken: string, revision: number }
    const exp = await t2.mutation(expireUndispatchedReservationsRef, { nowMs: now2 + PHASE_G_RESERVATION_TTL_MS })
    expect(exp).toEqual({ released: 1, hasMore: false })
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
      queryDigest: hexHash('ee03'),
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
    const { scope: scopeCarry } = await seedEntitledOwnerAndVoid(tCarry, OWNER_A, { now: decMs })
    const decRes = await tCarry.mutation(reserveAndSealDispatchPermitRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      ...scopeCarry,
      provider: 'web_exa_lite',
      providerWindowKey: '2026-12-cross',
      providerWindowStartsAt: Date.UTC(2026, 11, 1),
      providerWindowEndsAt: Date.UTC(2027, 1, 1),
      idempotencyKeyHash: hexHash('c001'),
      requestFingerprint: hexHash('c002'),
      queryDigest: hexHash('c003'),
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
    const janRes = await tCarry.mutation(reserveAndSealDispatchPermitRef, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      ...scopeCarry,
      provider: 'web_exa_lite',
      idempotencyKeyHash: hexHash('c011'),
      requestFingerprint: hexHash('c012'),
      queryDigest: hexHash('c013'),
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
      queryDigest: hexHash('e103'),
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
    expect(sweep1).toEqual({ released: 0, hasMore: true })
    const sweep2 = await tExp.mutation(expireUndispatchedReservationsRef, { nowMs: expNow + PHASE_G_RESERVATION_TTL_MS })
    expect(sweep2).toEqual({ released: 1, hasMore: false })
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
      provider: 'open_database_crossref',
      providerWindowKey: '2026-11',
      productMonthKey: '2026-11',
      confirmedChargeMicroUsd: 0,
      evidenceSource: 'operator_ledger_repair',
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
      queryDigest: hexHash('uf03'),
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
    expect(await tUsed.mutation(expireUndispatchedReservationsRef, { nowMs: expNow + PHASE_G_RESERVATION_TTL_MS })).toEqual({ released: 0, hasMore: true })
    expect(await tUsed.mutation(expireUndispatchedReservationsRef, { nowMs: expNow + PHASE_G_RESERVATION_TTL_MS })).toEqual({ released: 1, hasMore: false })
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
      queryDigest: hexHash('op03'),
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
      queryDigest: hexHash('op06'),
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
      queryDigest: hexHash('lc03'),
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
      provider: 'open_database_wikimedia',
      providerWindowKey: '2026-12',
      productMonthKey: '2026-12',
      confirmedChargeMicroUsd: 0,
      evidenceSource: 'operator_ledger_repair',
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
      queryDigest: hexHash('rb03'),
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
      queryDigest: hexHash('mp03'),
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
      queryDigest: hexHash('cc03'),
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
      provider: 'web_exa_lite',
      providerWindowKey: '2026-12',
      productMonthKey: '2026-12',
      confirmedChargeMicroUsd: 0,
      evidenceSource: 'billing_statement_verified_no_charge',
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
      queryDigest: hexHash('up03'),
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
    })).toEqual({ released: 0, hasMore: false })
    phaseGFlags.enabled = false
    await tUsedPermitReconcile.mutation(reconcileAmbiguousHoldRef, {
      reservationId: usedPermitRes.reservationId,
      reconciliationIdempotencyKey: 'used-permit-reconcile-0',
      provider: 'web_exa_lite',
      providerWindowKey: '2026-12',
      productMonthKey: '2026-12',
      confirmedChargeMicroUsd: 0,
      evidenceSource: 'billing_statement_verified_no_charge',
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
})
