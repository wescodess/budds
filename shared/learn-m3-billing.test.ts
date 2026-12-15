import { describe, expect, it } from 'vitest'
import {
  M3_BILLING_PLAN_CATALOG,
  M3_BILLING_PLAN_TIERS,
  M3_BILLING_POLICY_VERSION,
  M3_BILLING_PROVIDERS,
  MAX_PORTFOLIO_SUBJECTS,
  evaluateDailyTutorTurnQuota,
  evaluateHarnessLaneAccess,
  evaluateStudioCapabilityAccess,
  evaluateSubjectEnrollmentQuota,
  getM3BillingPlanDefinition,
  getM3BillingPlanPriceCents,
  m3BillingCheckoutRequestSchema,
  m3BillingCheckoutResultSchema,
  m3BillingEntitlementSnapshotSchema,
  m3BillingNormalizedWebhookEventSchema,
  m3BillingPortalRequestSchema,
  m3BillingPortalResultSchema,
  resolveEffectiveEntitlement,
  resolveFreeDefaultEntitlement,
} from './learn-m3-billing'

const BASE_NOW_MS = 1_797_300_000_000 // 2026-12-15T03:00:00Z
const FUTURE_PERIOD_END_MS = BASE_NOW_MS + 14 * 24 * 60 * 60 * 1000

describe('shared/learn-m3-billing', () => {
  describe('3-tier plan catalog & Option 1 scope truthfulness', () => {
    it('defines exact owner-approved pricing, limits, and capabilities across all 3 tiers', () => {
      expect(M3_BILLING_PROVIDERS).toEqual(['stripe', 'polar'])
      expect(M3_BILLING_PLAN_TIERS).toEqual(['free', 'harness_pro', 'studio'])
      expect(MAX_PORTFOLIO_SUBJECTS).toBe(64)

      const free = getM3BillingPlanDefinition('free')
      expect(free.displayName).toBe('Explorer')
      expect(free.monthlyPriceCents).toBe(0)
      expect(free.annualPriceCents).toBe(0)
      expect(free.maxActiveSubjects).toBe(2)
      expect(free.effectivePortfolioSubjectCeiling).toBe(2)
      expect(free.dailyHostedTutorTurns).toBe(25)
      expect(free.allowedHarnessLanes).toEqual(['web_open_weight'])
      expect(free.managedFrontierReasoningAllowed).toBe(false)
      expect(free.audioOverviewsAllowed).toBe(false)
      expect(free.oralDefensePacksAllowed).toBe(false)
      expect(free.requiresPaymentProvider).toBe(false)

      const pro = getM3BillingPlanDefinition('harness_pro')
      expect(pro.displayName).toBe('Harness Pro')
      expect(getM3BillingPlanPriceCents('harness_pro', 'monthly')).toBe(1000)
      expect(getM3BillingPlanPriceCents('harness_pro', 'annual')).toBe(8900)
      expect(pro.maxActiveSubjects).toBeNull()
      expect(pro.effectivePortfolioSubjectCeiling).toBe(64)
      expect(pro.dailyHostedTutorTurns).toBe(150)
      expect(pro.allowedHarnessLanes).toEqual([
        'web_open_weight',
        'budds_bridge',
        'remote_mcp',
        'byok_openrouter',
      ])
      expect(pro.managedFrontierReasoningAllowed).toBe(false)
      expect(pro.audioOverviewsAllowed).toBe(false)
      expect(pro.oralDefensePacksAllowed).toBe(false)
      expect(pro.requiresPaymentProvider).toBe(true)

      const studio = getM3BillingPlanDefinition('studio')
      expect(studio.displayName).toBe('Studio')
      expect(getM3BillingPlanPriceCents('studio', 'monthly')).toBe(2200)
      expect(getM3BillingPlanPriceCents('studio', 'annual')).toBe(19900)
      expect(studio.maxActiveSubjects).toBeNull()
      expect(studio.effectivePortfolioSubjectCeiling).toBe(64)
      expect(studio.dailyHostedTutorTurns).toBe(300)
      expect(studio.allowedHarnessLanes).toEqual([
        'web_open_weight',
        'budds_bridge',
        'remote_mcp',
        'byok_openrouter',
      ])
      expect(studio.managedFrontierReasoningAllowed).toBe(true)
      expect(studio.audioOverviewsAllowed).toBe(true)
      expect(studio.oralDefensePacksAllowed).toBe(true)
      expect(studio.requiresPaymentProvider).toBe(true)
    })

    it('contains zero mentions of deferred Tier 3 Void Lab or sandbox.budds.app in plan copy (Option 1 truthfulness)', () => {
      const serializedCatalog = JSON.stringify(M3_BILLING_PLAN_CATALOG).toLowerCase()
      expect(serializedCatalog).not.toContain('tier 3')
      expect(serializedCatalog).not.toContain('void lab')
      expect(serializedCatalog).not.toContain('sandbox.budds.app')
      expect(serializedCatalog).not.toContain('sandboxed')
    })
  })

  describe('server-owned Free admission & strict fail-closed entitlement state machine', () => {
    it('admits Free Explorer tier independently of Stripe when no billing record exists', () => {
      const directFree = resolveFreeDefaultEntitlement(BASE_NOW_MS)
      const nullRecord = resolveEffectiveEntitlement({ record: null, nowMs: BASE_NOW_MS })
      const omittedRecord = resolveEffectiveEntitlement({ nowMs: BASE_NOW_MS })

      for (const snapshot of [directFree, nullRecord, omittedRecord]) {
        expect(m3BillingEntitlementSnapshotSchema.safeParse(snapshot).success).toBe(true)
        expect(snapshot.policyVersion).toBe(M3_BILLING_POLICY_VERSION)
        expect(snapshot.effectiveTier).toBe('free')
        expect(snapshot.displayName).toBe('Explorer')
        expect(snapshot.subscriptionStatus).toBe('free_default')
        expect(snapshot.reason).toBe('server_owned_free_default')
        expect(snapshot.isPaidActive).toBe(false)
        expect(snapshot.provider).toBeNull()
        expect(snapshot.maxActiveSubjects).toBe(2)
        expect(snapshot.effectivePortfolioSubjectCeiling).toBe(2)
        expect(snapshot.dailyHostedTutorTurns).toBe(25)
        expect(snapshot.allowedHarnessLanes).toEqual(['web_open_weight'])
      }
    })

    it('grants paid tier for active and trialing records with valid non-expired period end', () => {
      const proActive = resolveEffectiveEntitlement({
        nowMs: BASE_NOW_MS,
        record: {
          provider: 'stripe',
          planTier: 'harness_pro',
          billingInterval: 'annual',
          status: 'active',
          currentPeriodEndAt: FUTURE_PERIOD_END_MS,
        },
      })
      expect(proActive.effectiveTier).toBe('harness_pro')
      expect(proActive.reason).toBe('paid_active')
      expect(proActive.isPaidActive).toBe(true)
      expect(proActive.billingInterval).toBe('annual')
      expect(proActive.dailyHostedTutorTurns).toBe(150)
      expect(m3BillingEntitlementSnapshotSchema.safeParse(proActive).success).toBe(true)

      const studioTrialing = resolveEffectiveEntitlement({
        nowMs: BASE_NOW_MS,
        record: {
          provider: 'stripe',
          planTier: 'studio',
          billingInterval: 'monthly',
          status: 'trialing',
          currentPeriodEndAt: FUTURE_PERIOD_END_MS,
        },
      })
      expect(studioTrialing.effectiveTier).toBe('studio')
      expect(studioTrialing.reason).toBe('paid_trialing')
      expect(studioTrialing.isPaidActive).toBe(true)
      expect(studioTrialing.audioOverviewsAllowed).toBe(true)
      expect(studioTrialing.managedFrontierReasoningAllowed).toBe(true)
      expect(studioTrialing.oralDefensePacksAllowed).toBe(true)

      // Active with omitted periodEndAt (e.g. immediately after checkout.completed before subscription sync)
      const activeWithoutPeriod = resolveEffectiveEntitlement({
        nowMs: BASE_NOW_MS,
        record: {
          provider: 'stripe',
          planTier: 'harness_pro',
          billingInterval: 'monthly',
          status: 'active',
          currentPeriodEndAt: null,
        },
      })
      expect(activeWithoutPeriod.effectiveTier).toBe('harness_pro')
      expect(activeWithoutPeriod.isPaidActive).toBe(true)

      // Active whose currentPeriodEndAt has already passed fails closed
      const expiredActive = resolveEffectiveEntitlement({
        nowMs: FUTURE_PERIOD_END_MS,
        record: {
          provider: 'stripe',
          planTier: 'studio',
          billingInterval: 'monthly',
          status: 'active',
          currentPeriodEndAt: FUTURE_PERIOD_END_MS,
        },
      })
      expect(expiredActive.effectiveTier).toBe('free')
      expect(expiredActive.reason).toBe('period_expired')
      expect(expiredActive.isPaidActive).toBe(false)
    })

    it('enforces exact boundary on canceled_at_period_end: retains at currentPeriodEndAt - 1 and drops to free at currentPeriodEndAt', () => {
      const record = {
        provider: 'stripe' as const,
        planTier: 'studio' as const,
        billingInterval: 'annual' as const,
        status: 'canceled_at_period_end' as const,
        currentPeriodEndAt: FUTURE_PERIOD_END_MS,
        cancelAtPeriodEnd: true,
      }

      const oneMsBefore = resolveEffectiveEntitlement({
        nowMs: FUTURE_PERIOD_END_MS - 1,
        record,
      })
      expect(oneMsBefore.effectiveTier).toBe('studio')
      expect(oneMsBefore.subscriptionStatus).toBe('canceled_at_period_end')
      expect(oneMsBefore.reason).toBe('canceled_at_period_end_grace')
      expect(oneMsBefore.isPaidActive).toBe(true)
      expect(oneMsBefore.cancelAtPeriodEnd).toBe(true)
      expect(oneMsBefore.dailyHostedTutorTurns).toBe(300)

      const atExactBoundary = resolveEffectiveEntitlement({
        nowMs: FUTURE_PERIOD_END_MS,
        record,
      })
      expect(atExactBoundary.effectiveTier).toBe('free')
      expect(atExactBoundary.subscriptionStatus).toBe('canceled_at_period_end')
      expect(atExactBoundary.reason).toBe('canceled_at_period_end_expired')
      expect(atExactBoundary.isPaidActive).toBe(false)
      expect(atExactBoundary.dailyHostedTutorTurns).toBe(25)
      expect(atExactBoundary.allowedHarnessLanes).toEqual(['web_open_weight'])

      const oneMsAfter = resolveEffectiveEntitlement({
        nowMs: FUTURE_PERIOD_END_MS + 1,
        record,
      })
      expect(oneMsAfter.effectiveTier).toBe('free')
      expect(oneMsAfter.reason).toBe('canceled_at_period_end_expired')
      expect(oneMsAfter.isPaidActive).toBe(false)
    })

    it('fails closed on canceled_at_period_end when currentPeriodEndAt is missing', () => {
      const missingBoundary = resolveEffectiveEntitlement({
        nowMs: BASE_NOW_MS,
        record: {
          provider: 'stripe',
          planTier: 'harness_pro',
          billingInterval: 'monthly',
          status: 'canceled_at_period_end',
          currentPeriodEndAt: null,
          cancelAtPeriodEnd: true,
        },
      })
      expect(missingBoundary.effectiveTier).toBe('free')
      expect(missingBoundary.reason).toBe('invalid_billing_record')
      expect(missingBoundary.isPaidActive).toBe(false)
    })

    it('treats active record with cancelAtPeriodEnd=true identically to canceled_at_period_end', () => {
      const beforeEnd = resolveEffectiveEntitlement({
        nowMs: FUTURE_PERIOD_END_MS - 1,
        record: {
          provider: 'stripe',
          planTier: 'harness_pro',
          billingInterval: 'monthly',
          status: 'active',
          cancelAtPeriodEnd: true,
          currentPeriodEndAt: FUTURE_PERIOD_END_MS,
        },
      })
      expect(beforeEnd.effectiveTier).toBe('harness_pro')
      expect(beforeEnd.subscriptionStatus).toBe('canceled_at_period_end')
      expect(beforeEnd.reason).toBe('canceled_at_period_end_grace')

      const atEnd = resolveEffectiveEntitlement({
        nowMs: FUTURE_PERIOD_END_MS,
        record: {
          provider: 'stripe',
          planTier: 'harness_pro',
          billingInterval: 'monthly',
          status: 'active',
          cancelAtPeriodEnd: true,
          currentPeriodEndAt: FUTURE_PERIOD_END_MS,
        },
      })
      expect(atEnd.effectiveTier).toBe('free')
      expect(atEnd.reason).toBe('canceled_at_period_end_expired')
    })

    it.each([
      ['canceled_immediately', 'revoked_canceled_immediately'],
      ['refunded', 'revoked_refunded'],
      ['chargeback_revoked', 'revoked_chargeback'],
      ['unpaid', 'revoked_unpaid'],
      ['incomplete_expired', 'revoked_incomplete_expired'],
      ['past_due', 'revoked_past_due'],
    ] as const)(
      'immediately revokes %s fail-closed to free even when currentPeriodEndAt is far in the future',
      (status, expectedReason) => {
        const farFuture = BASE_NOW_MS + 365 * 24 * 60 * 60 * 1000
        const snapshot = resolveEffectiveEntitlement({
          nowMs: BASE_NOW_MS,
          record: {
            provider: 'stripe',
            planTier: 'studio',
            billingInterval: 'annual',
            status,
            currentPeriodEndAt: farFuture,
            cancelAtPeriodEnd: true,
          },
        })
        expect(snapshot.effectiveTier).toBe('free')
        expect(snapshot.subscriptionStatus).toBe(status)
        expect(snapshot.reason).toBe(expectedReason)
        expect(snapshot.isPaidActive).toBe(false)
        expect(snapshot.maxActiveSubjects).toBe(2)
        expect(snapshot.dailyHostedTutorTurns).toBe(25)
        expect(snapshot.allowedHarnessLanes).toEqual(['web_open_weight'])
        expect(snapshot.managedFrontierReasoningAllowed).toBe(false)
        expect(snapshot.audioOverviewsAllowed).toBe(false)
        expect(snapshot.oralDefensePacksAllowed).toBe(false)
        expect(m3BillingEntitlementSnapshotSchema.safeParse(snapshot).success).toBe(true)
      },
    )

    it('fails closed without throwing on unknown status, tampered tier, invalid/NaN/negative timestamps, or contradictory revokedAt', () => {
      const adversarialCases = [
        null,
        undefined,
        { nowMs: Number.NaN, record: { planTier: 'studio', status: 'active' } },
        { nowMs: -1, record: { planTier: 'studio', status: 'active' } },
        { nowMs: Number.POSITIVE_INFINITY, record: { planTier: 'studio', status: 'active' } },
        { nowMs: BASE_NOW_MS, record: { planTier: 'enterprise_god_mode', status: 'active' } },
        { nowMs: BASE_NOW_MS, record: { planTier: 'studio', status: 'vip_override' } },
        { nowMs: BASE_NOW_MS, record: { planTier: 'studio', status: 'active', provider: 'paypal' } },
        { nowMs: BASE_NOW_MS, record: { planTier: 'studio', status: 'active', billingInterval: 'weekly' } },
        { nowMs: BASE_NOW_MS, record: { planTier: 'studio', status: 'active', currentPeriodEndAt: Number.NaN } },
        { nowMs: BASE_NOW_MS, record: { planTier: 'studio', status: 'active', currentPeriodEndAt: -1000 } },
        { nowMs: BASE_NOW_MS, record: { planTier: 'studio', status: 'active', currentPeriodEndAt: 1.5 } },
        { nowMs: BASE_NOW_MS, record: { planTier: 'studio', status: 'active', revokedAt: BASE_NOW_MS - 10 } },
        { nowMs: BASE_NOW_MS, record: { planTier: 'free', status: 'active', currentPeriodEndAt: FUTURE_PERIOD_END_MS } },
      ]

      for (const testCase of adversarialCases) {
        const snapshot = resolveEffectiveEntitlement(testCase as never)
        expect(snapshot.effectiveTier).toBe('free')
        expect(snapshot.isPaidActive).toBe(false)
        expect(snapshot.reason).toBe('invalid_billing_record')
        expect(snapshot.dailyHostedTutorTurns).toBe(25)
        expect(m3BillingEntitlementSnapshotSchema.safeParse(snapshot).success).toBe(true)
      }
    })
  })

  describe('deterministic quota & capability evaluators', () => {
    const freeEntitlement = resolveFreeDefaultEntitlement(BASE_NOW_MS)
    const proEntitlement = resolveEffectiveEntitlement({
      nowMs: BASE_NOW_MS,
      record: {
        provider: 'stripe',
        planTier: 'harness_pro',
        billingInterval: 'monthly',
        status: 'active',
        currentPeriodEndAt: FUTURE_PERIOD_END_MS,
      },
    })
    const studioEntitlement = resolveEffectiveEntitlement({
      nowMs: BASE_NOW_MS,
      record: {
        provider: 'stripe',
        planTier: 'studio',
        billingInterval: 'annual',
        status: 'active',
        currentPeriodEndAt: FUTURE_PERIOD_END_MS,
      },
    })

    it('enforces Free 2-subject limit with tier_subject_limit_reached and paid truthful 64-subject ceiling with portfolio_subject_ceiling_reached', () => {
      // Free tier: 0, 1 allowed; 2 denied with upgradeRequired: true
      expect(evaluateSubjectEnrollmentQuota({ entitlement: freeEntitlement, currentActiveSubjects: 0 })).toMatchObject({
        allowed: true,
        reason: 'within_quota',
        remainingSubjects: 2,
        tierSubjectLimit: 2,
        effectivePortfolioSubjectCeiling: 2,
        upgradeRequired: false,
      })
      expect(evaluateSubjectEnrollmentQuota({ entitlement: freeEntitlement, currentActiveSubjects: 1 })).toMatchObject({
        allowed: true,
        reason: 'within_quota',
        remainingSubjects: 1,
      })
      expect(evaluateSubjectEnrollmentQuota({ entitlement: freeEntitlement, currentActiveSubjects: 2 })).toMatchObject({
        allowed: false,
        reason: 'tier_subject_limit_reached',
        remainingSubjects: 0,
        upgradeRequired: true,
      })

      // Harness Pro & Studio: 63 allowed; 64 denied with distinct portfolio_subject_ceiling_reached (upgradeRequired: false)
      for (const paidEntitlement of [proEntitlement, studioEntitlement]) {
        expect(evaluateSubjectEnrollmentQuota({ entitlement: paidEntitlement, currentActiveSubjects: 63 })).toMatchObject({
          allowed: true,
          reason: 'within_quota',
          tierSubjectLimit: null,
          effectivePortfolioSubjectCeiling: 64,
          remainingSubjects: 1,
          upgradeRequired: false,
        })
        expect(evaluateSubjectEnrollmentQuota({ entitlement: paidEntitlement, currentActiveSubjects: 64 })).toMatchObject({
          allowed: false,
          reason: 'portfolio_subject_ceiling_reached',
          tierSubjectLimit: null,
          effectivePortfolioSubjectCeiling: 64,
          remainingSubjects: 0,
          upgradeRequired: false,
        })
      }

      // Invalid counts fail closed
      expect(evaluateSubjectEnrollmentQuota({ entitlement: proEntitlement, currentActiveSubjects: -1 })).toMatchObject({
        allowed: false,
        reason: 'invalid_quota_input',
      })
      expect(evaluateSubjectEnrollmentQuota({ entitlement: proEntitlement, currentActiveSubjects: Number.NaN })).toMatchObject({
        allowed: false,
        reason: 'invalid_quota_input',
      })

      // Total portfolio ceiling (64 total rows with 1 inactive row): blocks creating a 65th row, allows reactivating an existing row
      expect(evaluateSubjectEnrollmentQuota({
        entitlement: proEntitlement,
        currentActiveSubjects: 63,
        currentTotalSubjects: 64,
        creatingNewSubject: true,
      })).toMatchObject({
        allowed: false,
        reason: 'portfolio_subject_ceiling_reached',
        currentActiveSubjects: 63,
        currentTotalSubjects: 64,
        effectivePortfolioSubjectCeiling: 64,
        remainingSubjects: 0,
        upgradeRequired: false,
      })
      expect(evaluateSubjectEnrollmentQuota({
        entitlement: freeEntitlement,
        currentActiveSubjects: 0,
        currentTotalSubjects: 64,
        creatingNewSubject: true,
      })).toMatchObject({
        allowed: false,
        reason: 'portfolio_subject_ceiling_reached',
        currentTotalSubjects: 64,
        upgradeRequired: false,
      })
      expect(evaluateSubjectEnrollmentQuota({
        entitlement: proEntitlement,
        currentActiveSubjects: 63,
        currentTotalSubjects: 64,
        creatingNewSubject: false,
      })).toMatchObject({
        allowed: true,
        reason: 'within_quota',
        currentActiveSubjects: 63,
        currentTotalSubjects: 64,
        remainingSubjects: 1,
      })
    })

    it('enforces exact daily hosted tutor turn boundaries (25 / 150 / 300)', () => {
      expect(evaluateDailyTutorTurnQuota({ entitlement: freeEntitlement, turnsUsedToday: 24 })).toMatchObject({
        allowed: true,
        dailyLimit: 25,
        remainingTurns: 1,
      })
      expect(evaluateDailyTutorTurnQuota({ entitlement: freeEntitlement, turnsUsedToday: 25 })).toMatchObject({
        allowed: false,
        reason: 'daily_tutor_turn_limit_reached',
        dailyLimit: 25,
        remainingTurns: 0,
        upgradeRequired: true,
      })

      expect(evaluateDailyTutorTurnQuota({ entitlement: proEntitlement, turnsUsedToday: 149 })).toMatchObject({
        allowed: true,
        dailyLimit: 150,
        remainingTurns: 1,
      })
      expect(evaluateDailyTutorTurnQuota({ entitlement: proEntitlement, turnsUsedToday: 150 })).toMatchObject({
        allowed: false,
        reason: 'daily_tutor_turn_limit_reached',
        dailyLimit: 150,
        remainingTurns: 0,
        upgradeRequired: true,
      })

      expect(evaluateDailyTutorTurnQuota({ entitlement: studioEntitlement, turnsUsedToday: 299 })).toMatchObject({
        allowed: true,
        dailyLimit: 300,
        remainingTurns: 1,
      })
      expect(evaluateDailyTutorTurnQuota({ entitlement: studioEntitlement, turnsUsedToday: 300 })).toMatchObject({
        allowed: false,
        reason: 'daily_tutor_turn_limit_reached',
        dailyLimit: 300,
        remainingTurns: 0,
        upgradeRequired: false,
      })

      expect(evaluateDailyTutorTurnQuota({ entitlement: studioEntitlement, turnsUsedToday: -3 })).toMatchObject({
        allowed: false,
        reason: 'invalid_quota_input',
      })
    })

    it('gates BYO-AI harness lanes and Studio capabilities canonically per tier', () => {
      // Free: web_open_weight allowed, all 3 BYO-AI lanes require harness_pro
      expect(evaluateHarnessLaneAccess({ entitlement: freeEntitlement, lane: 'web_open_weight' })).toMatchObject({
        allowed: true,
        reason: 'lane_allowed',
        zeroBuddsLlmCost: false,
      })
      for (const lane of ['budds_bridge', 'remote_mcp', 'byok_openrouter'] as const) {
        expect(evaluateHarnessLaneAccess({ entitlement: freeEntitlement, lane })).toMatchObject({
          allowed: false,
          reason: 'harness_pro_required',
          requiredTier: 'harness_pro',
          zeroBuddsLlmCost: true,
        })
        expect(evaluateHarnessLaneAccess({ entitlement: proEntitlement, lane })).toMatchObject({
          allowed: true,
          reason: 'lane_allowed',
          requiredTier: null,
          zeroBuddsLlmCost: true,
        })
        expect(evaluateHarnessLaneAccess({ entitlement: studioEntitlement, lane })).toMatchObject({
          allowed: true,
          reason: 'lane_allowed',
          requiredTier: null,
          zeroBuddsLlmCost: true,
        })
      }
      expect(evaluateHarnessLaneAccess({ entitlement: studioEntitlement, lane: 'rogue_lane' })).toMatchObject({
        allowed: false,
        reason: 'unknown_harness_lane',
      })

      // Studio capabilities: denied on free and harness_pro, allowed on studio
      for (const capability of ['managed_frontier_reasoning', 'audio_overviews', 'oral_defense_packs'] as const) {
        expect(evaluateStudioCapabilityAccess({ entitlement: freeEntitlement, capability })).toMatchObject({
          allowed: false,
          reason: 'studio_tier_required',
          requiredTier: 'studio',
        })
        expect(evaluateStudioCapabilityAccess({ entitlement: proEntitlement, capability })).toMatchObject({
          allowed: false,
          reason: 'studio_tier_required',
          requiredTier: 'studio',
        })
        expect(evaluateStudioCapabilityAccess({ entitlement: studioEntitlement, capability })).toMatchObject({
          allowed: true,
          reason: 'capability_allowed',
          requiredTier: null,
        })
      }
      expect(evaluateStudioCapabilityAccess({ entitlement: studioEntitlement, capability: 'void_lab' })).toMatchObject({
        allowed: false,
        reason: 'unknown_studio_capability',
      })
    })

    it('uses canonical tier definitions even if a caller mutates numeric fields on a copied snapshot object', () => {
      const tamperedFree = {
        ...freeEntitlement,
        maxActiveSubjects: 999,
        dailyHostedTutorTurns: 9999,
        audioOverviewsAllowed: true,
      }
      expect(evaluateSubjectEnrollmentQuota({ entitlement: tamperedFree, currentActiveSubjects: 2 })).toMatchObject({
        allowed: false,
        reason: 'tier_subject_limit_reached',
      })
      expect(evaluateDailyTutorTurnQuota({ entitlement: tamperedFree, turnsUsedToday: 25 })).toMatchObject({
        allowed: false,
        reason: 'daily_tutor_turn_limit_reached',
      })
      expect(evaluateStudioCapabilityAccess({ entitlement: tamperedFree, capability: 'audio_overviews' })).toMatchObject({
        allowed: false,
        reason: 'studio_tier_required',
      })
    })
  })

  describe('strict Zod v4 schemas & Learn Standard #12 identity rejection', () => {
    it('rejects caller-supplied identity or pricing override fields on checkout & portal requests', () => {
      expect(m3BillingCheckoutRequestSchema.safeParse({
        planTier: 'harness_pro',
        billingInterval: 'annual',
      }).success).toBe(true)

      expect(m3BillingCheckoutRequestSchema.safeParse({
        planTier: 'free',
        billingInterval: 'monthly',
      }).success).toBe(false)

      for (const forbiddenField of [
        { userId: 'user_123' },
        { ownerUserId: 'user_123' },
        { ownerUserRef: 'user_123' },
        { customerId: 'cus_123' },
        { stripeCustomerId: 'cus_123' },
        { priceId: 'price_override' },
        { amountCents: 1 },
      ]) {
        expect(m3BillingCheckoutRequestSchema.safeParse({
          planTier: 'studio',
          billingInterval: 'monthly',
          ...forbiddenField,
        }).success).toBe(false)
      }

      expect(m3BillingPortalRequestSchema.safeParse({}).success).toBe(true)
      expect(m3BillingPortalRequestSchema.safeParse({
        returnUrl: 'https://budds.app/app/settings/billing',
      }).success).toBe(true)
      expect(m3BillingPortalRequestSchema.safeParse({
        userId: 'user_123',
      }).success).toBe(false)
      expect(m3BillingPortalRequestSchema.safeParse({
        customerId: 'cus_123',
      }).success).toBe(false)
    })

    it('rejects extra/PII/payment-method fields on entitlement snapshots and normalized webhook events', () => {
      const validSnapshot = resolveFreeDefaultEntitlement(BASE_NOW_MS)
      expect(m3BillingEntitlementSnapshotSchema.safeParse(validSnapshot).success).toBe(true)
      expect(m3BillingEntitlementSnapshotSchema.safeParse({
        ...validSnapshot,
        cardLast4: '4242',
      }).success).toBe(false)
      expect(m3BillingEntitlementSnapshotSchema.safeParse({
        ...validSnapshot,
        customerEmail: 'learner@example.com',
      }).success).toBe(false)
      expect(m3BillingEntitlementSnapshotSchema.safeParse({
        ...validSnapshot,
        stripeCustomerId: 'cus_secret123',
      }).success).toBe(false)

      const validCheckoutRes = m3BillingCheckoutResultSchema.safeParse({
        ok: true,
        provider: 'stripe',
        sessionId: 'cs_test_123456',
        checkoutUrl: 'https://checkout.stripe.com/c/pay/cs_test_123456',
        planTier: 'harness_pro',
        billingInterval: 'monthly',
        expiresAt: FUTURE_PERIOD_END_MS,
      })
      expect(validCheckoutRes.success).toBe(true)

      const validPortalRes = m3BillingPortalResultSchema.safeParse({
        ok: true,
        provider: 'stripe',
        sessionId: 'bps_test123',
        portalUrl: 'https://billing.stripe.com/p/session/test',
      })
      expect(validPortalRes.success).toBe(true)

      const validNormalizedDispute = m3BillingNormalizedWebhookEventSchema.safeParse({
        provider: 'stripe',
        eventId: 'evt_dispute_schema_001',
        eventType: 'charge.disputed',
        occurredAt: BASE_NOW_MS,
        customerRef: null,
        subscriptionRef: null,
        checkoutSessionRef: null,
        chargeRef: 'ch_unexpanded_001',
        paymentIntentRef: 'pi_unexpanded_001',
        ownerUserRef: null,
        planTier: null,
        billingInterval: null,
        subscriptionStatus: 'chargeback_revoked',
        currentPeriodEndAt: null,
        cancelAtPeriodEnd: false,
        revokedImmediately: true,
        refundScope: 'none',
        currency: 'usd',
        amountCents: 1000,
        refundedAmountCents: null,
      })
      expect(validNormalizedDispute.success).toBe(true)

      const normalizedWithExtraPii = m3BillingNormalizedWebhookEventSchema.safeParse({
        provider: 'stripe',
        eventId: 'evt_123456',
        eventType: 'subscription.updated',
        occurredAt: BASE_NOW_MS,
        customerRef: 'cus_123456',
        subscriptionRef: 'sub_123456',
        checkoutSessionRef: null,
        chargeRef: null,
        paymentIntentRef: null,
        ownerUserRef: 'usr_abc123',
        planTier: 'harness_pro',
        billingInterval: 'monthly',
        subscriptionStatus: 'active',
        currentPeriodEndAt: FUTURE_PERIOD_END_MS,
        cancelAtPeriodEnd: false,
        revokedImmediately: false,
        refundScope: 'none',
        currency: 'usd',
        amountCents: null,
        refundedAmountCents: null,
        customerEmail: 'pii@example.com',
      })
      expect(normalizedWithExtraPii.success).toBe(false)
    })
  })
})
