<script setup lang="ts">
import { computed } from 'vue'
import { AlertTriangle, Check } from '@lucide/vue'
import type { M3BillingInterval, M3BillingPlanTier } from '~~/shared/learn-m3-billing'
import {
  MAX_PORTFOLIO_SUBJECTS,
  PROSPECTUS_BTN_GHOST,
  PROSPECTUS_BTN_OUTLINE,
  PROSPECTUS_BTN_PRIMARY,
  PROSPECTUS_CITE_PILL,
  PROSPECTUS_FOCUS_RING,
  buildProspectusPricingTiers,
  formatProspectusTierLabel,
  getMaxAnnualSavingsDollars,
  type ProspectusBillingEntitlementState,
  type ProspectusLearnAccessState,
  type ProspectusPricingTierView,
} from '~/utils/learn-m3-prospectus'

const props = withDefaults(defineProps<{
  billingInterval: M3BillingInterval
  isSignedIn: boolean
  checkingAccess: boolean
  learnAccessState?: ProspectusLearnAccessState
  checkoutNotice: string | null
  billingEnabled?: boolean
  checkingBilling?: boolean
  billingEntitlement?: ProspectusBillingEntitlementState | null
  billingActionPending?: 'checkout' | 'portal' | null
  billingActionError?: string | null
}>(), {
  learnAccessState: undefined,
  billingEnabled: false,
  checkingBilling: false,
  billingEntitlement: null,
  billingActionPending: null,
  billingActionError: null,
})

const emit = defineEmits<{
  'update:billingInterval': [interval: M3BillingInterval]
  'select-plan': [tier: M3BillingPlanTier]
  'open-portal': []
  'dismiss-checkout-notice': []
  'dismiss-billing-error': []
}>()

const resolvedLearnAccessState = computed<ProspectusLearnAccessState>(() => {
  if (props.learnAccessState) return props.learnAccessState
  if (props.checkingAccess) return 'checking'
  return props.isSignedIn ? 'allowed' : 'guest'
})

const isCheckingAccess = computed(() => resolvedLearnAccessState.value === 'checking')
const isLearnAllowed = computed(() => resolvedLearnAccessState.value === 'allowed')
const isLearnDenied = computed(() => resolvedLearnAccessState.value === 'denied')
const isBillingBusy = computed(() => props.checkingBilling || props.billingActionPending !== null)

const effectiveTier = computed<M3BillingPlanTier>(() => (
  props.billingEnabled && isLearnAllowed.value && props.billingEntitlement
    ? props.billingEntitlement.effectiveTier
    : 'free'
))

const effectiveTierLabel = computed(() => formatProspectusTierLabel(effectiveTier.value))

const showManageBillingBar = computed(() => (
  props.billingEnabled
  && isLearnAllowed.value
  && !props.checkingBilling
  && Boolean(props.billingEntitlement?.isPaidActive || props.billingEntitlement?.hasBillingProfile)
))

const tiers = computed(() => buildProspectusPricingTiers(props.billingInterval, isLearnAllowed.value, effectiveTier.value))
const maxAnnualSavings = getMaxAnnualSavingsDollars()

function isTierCtaDisabled(tier: ProspectusPricingTierView): boolean {
  if (isCheckingAccess.value || isLearnDenied.value || isBillingBusy.value) return true
  if (tier.isCurrentPlan) return true
  if (tier.requiresPortalChange && !props.billingEnabled) return true
  return false
}

function handleTierAction(tier: ProspectusPricingTierView) {
  if (isTierCtaDisabled(tier)) return
  if (tier.requiresPortalChange) {
    emit('open-portal')
    return
  }
  emit('select-plan', tier.plan.tier)
}

function handleOpenPortal() {
  if (isCheckingAccess.value || isLearnDenied.value || isBillingBusy.value || !props.billingEnabled) return
  emit('open-portal')
}
</script>

<template>
  <section
    id="pricing-section"
    aria-labelledby="pricing-heading"
    data-testid="prospectus-pricing-section"
    class="border-b border-border py-9 sm:py-13"
  >
    <div class="mx-auto w-full max-w-[1120px] px-3.5 sm:px-6">
      <div class="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div class="min-w-0">
          <p class="font-inter text-xs font-medium text-muted-foreground">
            Transparent pricing
          </p>
          <h2
            id="pricing-heading"
            class="mt-1 break-words text-2xl font-bold leading-tight tracking-tight text-foreground"
          >
            Monetize the harness, not token markup.
          </h2>
          <p class="mt-1.5 max-w-[60ch] break-words text-sm text-muted-foreground">
            Pay for durable learning infrastructure—multi-subject scheduling, retention verification, calendar sync, MCP connectors, and transcripts. Keep your existing AI subscription or use open defaults.
          </p>
        </div>

        <div
          role="group"
          aria-label="Billing interval"
          data-testid="pricing-billing-switch"
          class="inline-flex max-w-full flex-wrap items-center rounded-2xl border border-input bg-card p-1"
        >
          <button
            type="button"
            data-testid="billing-toggle-monthly"
            :aria-pressed="billingInterval === 'monthly'"
            class="inline-flex min-h-11 items-center justify-center rounded-xl px-3.5 py-2 font-inter text-xs font-medium transition-colors motion-reduce:transition-none"
            :class="[
              PROSPECTUS_FOCUS_RING,
              billingInterval === 'monthly'
                ? 'bg-primary font-semibold text-primary-foreground'
                : 'text-muted-foreground hover:text-foreground',
            ]"
            @click="emit('update:billingInterval', 'monthly')"
          >
            Monthly
          </button>
          <button
            type="button"
            data-testid="billing-toggle-annual"
            :aria-pressed="billingInterval === 'annual'"
            class="inline-flex min-h-11 items-center justify-center rounded-xl px-3.5 py-2 font-inter text-xs font-medium transition-colors motion-reduce:transition-none"
            :class="[
              PROSPECTUS_FOCUS_RING,
              billingInterval === 'annual'
                ? 'bg-primary font-semibold text-primary-foreground'
                : 'text-muted-foreground hover:text-foreground',
            ]"
            @click="emit('update:billingInterval', 'annual')"
          >
            Annual (Save up to ${{ maxAnnualSavings }})
          </button>
        </div>
      </div>

      <div
        v-if="showManageBillingBar"
        data-testid="pricing-active-plan-bar"
        class="mb-5 flex flex-wrap items-center justify-between gap-4 rounded-xl border border-border bg-card px-4 py-3.5"
      >
        <div class="min-w-0 space-y-0.5">
          <p class="font-inter text-xs font-medium text-muted-foreground">
            Active subscription status
          </p>
          <p class="break-words text-sm font-semibold text-foreground" data-testid="pricing-active-plan-summary">
            Current plan: {{ effectiveTierLabel }}
            <template v-if="billingEntitlement?.billingInterval">
              ({{ billingEntitlement.billingInterval }})
            </template>
            <template v-if="billingEntitlement?.cancelAtPeriodEnd">
              · Ends at current billing period
            </template>
          </p>
        </div>
        <button
          type="button"
          data-testid="pricing-manage-billing-btn"
          :disabled="isCheckingAccess || isLearnDenied || isBillingBusy"
          :class="PROSPECTUS_BTN_OUTLINE"
          @click="handleOpenPortal"
        >
          {{ billingActionPending === 'portal' ? 'Opening billing portal…' : 'Manage billing' }}
        </button>
      </div>

      <div
        v-if="billingActionError && isLearnAllowed"
        role="alert"
        data-testid="pricing-billing-error"
        class="mb-5 flex flex-wrap items-start justify-between gap-4 rounded-xl border border-destructive/40 bg-card p-4 text-foreground"
      >
        <div class="flex min-w-0 flex-1 basis-56 items-start gap-2.5">
          <AlertTriangle class="mt-0.5 size-5 shrink-0 text-destructive" aria-hidden="true" />
          <div class="min-w-0 space-y-0.5">
            <p class="font-semibold text-foreground">
              Billing action could not be completed
            </p>
            <p class="break-words text-sm text-foreground">
              {{ billingActionError }}
            </p>
          </div>
        </div>
        <button
          type="button"
          data-testid="billing-error-dismiss"
          :class="PROSPECTUS_BTN_GHOST"
          @click="emit('dismiss-billing-error')"
        >
          Dismiss
        </button>
      </div>

      <div
        v-if="checkoutNotice && isLearnAllowed"
        role="alert"
        data-testid="pricing-checkout-notice"
        class="mb-5 flex flex-wrap items-start justify-between gap-4 rounded-xl border border-input border-l-[3px] border-l-[var(--learn-attention)] bg-card p-4 text-foreground"
      >
        <div class="flex min-w-0 flex-1 basis-56 items-start gap-2.5">
          <AlertTriangle class="mt-0.5 size-5 shrink-0 text-[var(--learn-attention)]" aria-hidden="true" />
          <div class="min-w-0 space-y-0.5">
            <p class="font-semibold text-foreground">
              Paid checkout is rolling out for beta accounts
            </p>
            <p class="break-words text-sm text-foreground">
              {{ checkoutNotice }}
            </p>
          </div>
        </div>
        <div class="flex flex-wrap items-center gap-2">
          <NuxtLink
            to="/app/learn"
            data-testid="checkout-notice-desk-link"
            :class="PROSPECTUS_BTN_OUTLINE"
          >
            Open Personal University desk
          </NuxtLink>
          <button
            type="button"
            data-testid="checkout-notice-dismiss"
            :class="PROSPECTUS_BTN_GHOST"
            @click="emit('dismiss-checkout-notice')"
          >
            Continue on Explorer ($0)
          </button>
        </div>
      </div>

      <div class="grid grid-cols-1 items-stretch gap-4.5 lg:grid-cols-3">
        <article
          v-for="tier in tiers"
          :key="tier.plan.tier"
          :data-testid="`pricing-tier-${tier.plan.tier}`"
          class="flex min-w-0 flex-col gap-4 rounded-xl border bg-card p-5"
          :class="tier.recommended ? 'border-input border-t-[3px] border-t-primary' : 'border-border'"
        >
          <div class="flex flex-wrap items-center justify-between gap-2">
            <h3 class="text-lg font-semibold text-foreground">
              {{ tier.plan.fullTitle }}
            </h3>
            <span
              v-if="tier.isCurrentPlan && billingEnabled"
              data-testid="pricing-current-plan-pill"
              :class="PROSPECTUS_CITE_PILL"
            >
              Active plan
            </span>
            <span v-else-if="tier.recommended" :class="PROSPECTUS_CITE_PILL">
              Recommended
            </span>
          </div>

          <p class="break-words text-sm text-muted-foreground">
            {{ tier.plan.tagline }}
          </p>

          <div>
            <div class="flex flex-wrap items-baseline gap-1">
              <span
                class="text-[32px] font-bold leading-none tracking-tight tabular-nums text-foreground"
                :data-testid="`pricing-price-${tier.plan.tier}`"
              >
                {{ tier.priceDisplay }}
              </span>
              <span
                v-if="tier.periodDisplay"
                class="text-sm text-muted-foreground"
                :data-testid="`pricing-period-${tier.plan.tier}`"
              >
                {{ tier.periodDisplay }}
              </span>
            </div>
            <p
              class="mt-1 font-inter text-xs font-medium text-muted-foreground"
              :data-testid="`pricing-note-${tier.plan.tier}`"
            >
              {{ tier.billingNote }}
            </p>
          </div>

          <button
            type="button"
            :data-testid="`pricing-cta-${tier.plan.tier}`"
            :disabled="isTierCtaDisabled(tier)"
            :class="tier.recommended ? PROSPECTUS_BTN_PRIMARY : PROSPECTUS_BTN_OUTLINE"
            @click="handleTierAction(tier)"
          >
            <template v-if="isCheckingAccess">
              Checking session…
            </template>
            <template v-else-if="checkingBilling && isLearnAllowed">
              Checking plan…
            </template>
            <template v-else-if="isLearnDenied">
              Enrollment unavailable
            </template>
            <template v-else-if="billingActionPending === 'checkout' && !tier.isCurrentPlan && !tier.requiresPortalChange">
              Opening checkout…
            </template>
            <template v-else-if="billingActionPending === 'portal' && tier.requiresPortalChange">
              Opening billing portal…
            </template>
            <template v-else>
              {{ isLearnAllowed ? tier.signedInCtaLabel : tier.guestCtaLabel }}
            </template>
          </button>

          <p
            class="border-y border-border py-2 font-inter text-xs font-medium tabular-nums text-muted-foreground"
            :data-testid="`pricing-quota-${tier.plan.tier}`"
          >
            {{ tier.plan.maxActiveSubjects !== null ? `${tier.plan.maxActiveSubjects} active subjects` : `Up to ${tier.plan.effectivePortfolioSubjectCeiling} subjects` }}
            · {{ tier.plan.dailyHostedTutorTurns }} hosted tutor turns/day
            · {{ tier.plan.allowedHarnessLanes.length === 1 ? '1 built-in AI lane' : '4 AI lanes ($0 BYO-AI cost)' }}
          </p>

          <ul class="flex flex-1 flex-col gap-2.5">
            <li
              v-for="feature in tier.plan.features"
              :key="feature"
              class="flex items-start gap-2 text-sm leading-normal text-foreground"
            >
              <Check class="mt-0.5 size-4 shrink-0 text-success" aria-hidden="true" />
              <span class="min-w-0 flex-1 break-words">{{ feature }}</span>
            </li>
          </ul>
        </article>
      </div>

      <div
        data-testid="pricing-footnote"
        class="mt-5 flex flex-wrap items-start justify-between gap-x-5 gap-y-2.5 rounded-xl border border-border bg-background px-4 py-3.5"
      >
        <p class="font-inter text-xs font-medium text-muted-foreground">
          <strong class="text-foreground">Metered top-up packs:</strong>
          Add one-time $9 packs for extra Audio Overview hours or managed frontier compute anytime—no forced tier jumps.
        </p>
        <p class="font-inter text-xs font-medium text-muted-foreground">
          <strong class="text-foreground">Teams &amp; Academies ($29/seat/mo):</strong>
          Private verified tracks, cohort retention reporting, org BYOK, and Zero Data Retention (coming soon).
        </p>
        <p class="w-full font-inter text-xs font-medium text-muted-foreground" data-testid="pricing-ceiling-footnote">
          <strong class="text-foreground">Portfolio ceiling:</strong>
          Paid unlimited active subject tiers enforce the real {{ MAX_PORTFOLIO_SUBJECTS }}-subject active portfolio ceiling truthfully across scheduling and retention engines.
        </p>
      </div>
    </div>
  </section>
</template>
