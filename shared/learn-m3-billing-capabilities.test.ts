import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'
import ts from 'typescript'
import { describe, expect, test } from 'vitest'
import {
  HAS_M3_BILLING_CAPABILITIES,
  LEARN_M3_BILLING_CAPABILITIES,
  LEARN_M3_BILLING_CLEANUP_BATCH_SIZE,
  LEARN_M3_BILLING_COLLECTIONS,
  LEARN_M3_BILLING_DATA_EXPORT_EXCLUDED_COLLECTIONS,
  LEARN_M3_BILLING_OWNER_COLLECTIONS,
  LEARN_M3_BILLING_STORAGE_VERSION,
  isLearnM3BillingCollection,
  isLearnM3BillingEnabled,
  isLearnM3BillingOwnerCollection,
  isLearnM3StripeCheckoutEnabled,
  isLearnM3StripeWebhooksEnabled,
} from './learn-m3-billing-capabilities'
import { PERSONAL_EXPORT_COLLECTIONS } from '../convex/lib/learnV2PersonalExportCollections'

describe('shared/learn-m3-billing-capabilities (default-off parity lock)', () => {
  test('locks all M3 billing capability flags and getters to literal false by default', () => {
    expect(Object.isFrozen(LEARN_M3_BILLING_CAPABILITIES)).toBe(true)
    expect(LEARN_M3_BILLING_CAPABILITIES).toEqual({
      billingVault: false,
      stripeCheckout: false,
      stripeWebhooks: false,
    })
    expect(HAS_M3_BILLING_CAPABILITIES).toBe(false)
    expect(Object.values(LEARN_M3_BILLING_CAPABILITIES).some(Boolean)).toBe(HAS_M3_BILLING_CAPABILITIES)
    expect(isLearnM3BillingEnabled()).toBe(false)
    expect(isLearnM3StripeCheckoutEnabled()).toBe(false)
    expect(isLearnM3StripeWebhooksEnabled()).toBe(false)
  })

  test('pins storage version, cleanup batch size, and child-first additive collection inventory', () => {
    expect(LEARN_M3_BILLING_STORAGE_VERSION).toBe('learn-v2.m3-billing-storage.v1')
    expect(LEARN_M3_BILLING_CLEANUP_BATCH_SIZE).toBe(8)

    expect(Object.isFrozen(LEARN_M3_BILLING_OWNER_COLLECTIONS)).toBe(true)
    expect(LEARN_M3_BILLING_OWNER_COLLECTIONS).toEqual([
      'learnM3BillingHostedTutorReservations',
      'learnM3BillingWebhookEvents',
      'learnM3BillingSubscriptions',
      'learnM3BillingCustomers',
    ])
    expect(LEARN_M3_BILLING_COLLECTIONS).toHaveLength(4)

    for (const table of LEARN_M3_BILLING_OWNER_COLLECTIONS) {
      expect(isLearnM3BillingOwnerCollection(table)).toBe(true)
      expect(isLearnM3BillingCollection(table)).toBe(true)
    }
    expect(isLearnM3BillingOwnerCollection('users')).toBe(false)
    expect(isLearnM3BillingCollection('users')).toBe(false)
    expect(isLearnM3BillingCollection('learnM3HarnessPreferences')).toBe(false)
  })

  test('keeps every M3 billing collection strictly excluded from PERSONAL_EXPORT_COLLECTIONS', () => {
    const exportSet = new Set<string>(PERSONAL_EXPORT_COLLECTIONS)
    expect(LEARN_M3_BILLING_DATA_EXPORT_EXCLUDED_COLLECTIONS).toEqual(LEARN_M3_BILLING_COLLECTIONS)
    for (const table of LEARN_M3_BILLING_DATA_EXPORT_EXCLUDED_COLLECTIONS) {
      expect(exportSet.has(table), `${table} must never be included in PERSONAL_EXPORT_COLLECTIONS`).toBe(false)
    }
  })

  test('remains strictly module-load-pure (zero imports or env/runtime references) and evaluates each flag independently', () => {
    const sourcePath = fileURLToPath(new URL('./learn-m3-billing-capabilities.ts', import.meta.url))
    const originalSource = readFileSync(sourcePath, 'utf8')

    expect(originalSource).not.toMatch(/^\s*import\s/mu)
    expect(originalSource).not.toContain('process.env')
    expect(originalSource).toMatch(/billingVault:\s*false/u)
    expect(originalSource).toMatch(/stripeCheckout:\s*false/u)
    expect(originalSource).toMatch(/stripeWebhooks:\s*false/u)
    expect(originalSource).toMatch(/export const HAS_M3_BILLING_CAPABILITIES\s*=\s*false/u)

    const evaluateProductionPredicates = (flags: {
      hasAny: boolean
      billingVault: boolean
      stripeCheckout: boolean
      stripeWebhooks: boolean
    }) => {
      const substitutedSource = originalSource
        .replace(/(billingVault:\s*)false/u, `$1${flags.billingVault}`)
        .replace(/(stripeCheckout:\s*)false/u, `$1${flags.stripeCheckout}`)
        .replace(/(stripeWebhooks:\s*)false/u, `$1${flags.stripeWebhooks}`)
        .replace(/(export const HAS_M3_BILLING_CAPABILITIES\s*=\s*)false/u, `$1${flags.hasAny}`)

      const compiled = ts.transpileModule(substitutedSource, {
        compilerOptions: {
          module: ts.ModuleKind.CommonJS,
          target: ts.ScriptTarget.ES2022,
        },
      }).outputText

      const mod = { exports: {} as Record<string, unknown> }
      vm.runInNewContext(compiled, { exports: mod.exports, module: mod })

      const isBilling = mod.exports.isLearnM3BillingEnabled as () => boolean
      const isCheckout = mod.exports.isLearnM3StripeCheckoutEnabled as () => boolean
      const isWebhooks = mod.exports.isLearnM3StripeWebhooksEnabled as () => boolean

      return {
        billingVault: isBilling(),
        stripeCheckout: isCheckout(),
        stripeWebhooks: isWebhooks(),
      }
    }

    expect(evaluateProductionPredicates({ hasAny: false, billingVault: false, stripeCheckout: false, stripeWebhooks: false })).toEqual({
      billingVault: isLearnM3BillingEnabled(),
      stripeCheckout: isLearnM3StripeCheckoutEnabled(),
      stripeWebhooks: isLearnM3StripeWebhooksEnabled(),
    })
    expect(evaluateProductionPredicates({ hasAny: true, billingVault: true, stripeCheckout: false, stripeWebhooks: false })).toEqual({
      billingVault: true,
      stripeCheckout: false,
      stripeWebhooks: false,
    })
    expect(evaluateProductionPredicates({ hasAny: true, billingVault: false, stripeCheckout: true, stripeWebhooks: false })).toEqual({
      billingVault: false,
      stripeCheckout: true,
      stripeWebhooks: false,
    })
    expect(evaluateProductionPredicates({ hasAny: true, billingVault: false, stripeCheckout: false, stripeWebhooks: true })).toEqual({
      billingVault: false,
      stripeCheckout: false,
      stripeWebhooks: true,
    })
    expect(evaluateProductionPredicates({ hasAny: false, billingVault: true, stripeCheckout: true, stripeWebhooks: true })).toEqual({
      billingVault: false,
      stripeCheckout: false,
      stripeWebhooks: false,
    })
  })
})
