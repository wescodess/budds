<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import {
  ArrowRight,
  Calendar,
  FileCheck2,
  Moon,
  Shield,
  Sun,
} from '@lucide/vue'
import type { M3BillingInterval, M3BillingPlanTier } from '~~/shared/learn-m3-billing'
import {
  MAX_PROSPECTUS_TOPIC_LENGTH,
  PROSPECTUS_ACCESS_DENIED_NOTICE,
  PROSPECTUS_BTN_GHOST,
  PROSPECTUS_BTN_OUTLINE,
  PROSPECTUS_BTN_PRIMARY,
  PROSPECTUS_FOCUS_RING,
  PROSPECTUS_PENDING_STARTER_TRACKS,
  PROSPECTUS_UNAVAILABLE_STARTER_TRACKS,
  buildProspectusPlanRoute,
  buildProspectusTopicRoute,
  formatProspectusTierLabel,
  getProspectusTrackBySlug,
  normalizeProspectusTopic,
  requestProspectusBillingPortalSession,
  requestProspectusCheckoutSession,
  type ProspectusBillingEntitlementState,
  type ProspectusCadencePreset,
  type ProspectusLearnAccessState,
  type ProspectusRouteTarget,
  type ProspectusTrackCardView,
  type ProspectusWithdrawalAuthorityStatus,
} from '~/utils/learn-m3-prospectus'
import ProspectusArchitectureBands from './ProspectusArchitectureBands.vue'
import ProspectusFaqSection from './ProspectusFaqSection.vue'
import ProspectusPricingLedger from './ProspectusPricingLedger.vue'
import ProspectusSyllabusSpecimen from './ProspectusSyllabusSpecimen.vue'
import ProspectusTrackCatalog from './ProspectusTrackCatalog.vue'

const props = withDefaults(defineProps<{
  isSignedIn: boolean
  checkingAccess: boolean
  learnAccessState?: ProspectusLearnAccessState
  learnerLabel?: string | null
  serverTracks?: readonly ProspectusTrackCardView[] | null
  withdrawalAuthorityStatus?: ProspectusWithdrawalAuthorityStatus
  initialBillingInterval?: M3BillingInterval
  initialTrackSlug?: string
  themeMode?: 'dark' | 'light'
  billingEnabled?: boolean
  checkingBilling?: boolean
  billingEntitlement?: ProspectusBillingEntitlementState | null
  externalRedirect?: ((url: string) => void) | null
}>(), {
  learnAccessState: undefined,
  learnerLabel: null,
  serverTracks: null,
  withdrawalAuthorityStatus: 'pending',
  initialBillingInterval: 'monthly',
  initialTrackSlug: 'linear-algebra',
  themeMode: 'dark',
  billingEnabled: false,
  checkingBilling: false,
  billingEntitlement: null,
  externalRedirect: null,
})

const emit = defineEmits<{
  navigate: [target: ProspectusRouteTarget]
  'toggle-theme': []
  'external-redirect': [url: string]
}>()

const resolvedLearnAccessState = computed<ProspectusLearnAccessState>(() => {
  if (props.learnAccessState) return props.learnAccessState
  if (props.checkingAccess) return 'checking'
  return props.isSignedIn ? 'allowed' : 'guest'
})

const isCheckingAccess = computed(() => resolvedLearnAccessState.value === 'checking')
const isLearnAllowed = computed(() => resolvedLearnAccessState.value === 'allowed')
const isLearnDenied = computed(() => resolvedLearnAccessState.value === 'denied')

const effectiveWithdrawalAuthorityStatus = computed<ProspectusWithdrawalAuthorityStatus>(() => {
  if (props.withdrawalAuthorityStatus === 'pending') return 'pending'
  if (props.withdrawalAuthorityStatus === 'unavailable') return 'unavailable'
  return props.serverTracks && props.serverTracks.length > 0 ? 'resolved' : 'unavailable'
})

const catalog = computed(() => {
  if (effectiveWithdrawalAuthorityStatus.value === 'pending') {
    return PROSPECTUS_PENDING_STARTER_TRACKS
  }
  if (effectiveWithdrawalAuthorityStatus.value === 'unavailable') {
    return PROSPECTUS_UNAVAILABLE_STARTER_TRACKS
  }
  return props.serverTracks!
})

const selectedTrackSlug = ref<string>(getProspectusTrackBySlug(props.initialTrackSlug, catalog.value).preview.slug)
const selectedCadence = ref<ProspectusCadencePreset>('25m')
const activeHintIndex = ref<number>(0)
const billingInterval = ref<M3BillingInterval>(props.initialBillingInterval)
const topicInput = ref<string>('Linear Algebra — orthogonal projections & eigenvalues')
const checkoutNotice = ref<string | null>(null)
const billingActionPending = ref<'checkout' | 'portal' | null>(null)
const billingActionError = ref<string | null>(null)
const topicValidationError = ref<string | null>(null)

// Monotonic interaction generation token to guard rapid clicks (G-08).
let interactionGeneration = 0
let billingActionGeneration = 0

watch(
  () => props.initialBillingInterval,
  (nextInterval) => {
    billingInterval.value = nextInterval
  },
)

watch(
  () => props.initialTrackSlug,
  (nextSlug) => {
    const resolved = getProspectusTrackBySlug(nextSlug, catalog.value).preview.slug
    if (selectedTrackSlug.value !== resolved) {
      selectedTrackSlug.value = resolved
      activeHintIndex.value = 0
    }
  },
)

watch(
  [resolvedLearnAccessState, () => props.billingEnabled],
  ([state, enabled]) => {
    if (state !== 'allowed' || !enabled) {
      billingActionGeneration += 1
      checkoutNotice.value = null
      billingActionError.value = null
      billingActionPending.value = null
    }
  },
)

onBeforeUnmount(() => {
  interactionGeneration += 1
  billingActionGeneration += 1
})

const activeTrack = computed<ProspectusTrackCardView>(() =>
  getProspectusTrackBySlug(selectedTrackSlug.value, catalog.value),
)

const activeTierLabel = computed(() => (
  props.billingEnabled && isLearnAllowed.value && props.billingEntitlement
    ? formatProspectusTierLabel(props.billingEntitlement.effectiveTier)
    : 'Explorer'
))

const learnerBadgeText = computed(() => {
  const cleaned = props.learnerLabel ? normalizeProspectusTopic(props.learnerLabel) : ''
  return cleaned.length > 0 ? `${cleaned} · ${activeTierLabel.value}` : `Signed-in learner · ${activeTierLabel.value}`
})

const deniedLearnerBadgeText = computed(() => {
  const cleaned = props.learnerLabel ? normalizeProspectusTopic(props.learnerLabel) : ''
  return cleaned.length > 0 ? cleaned : 'Signed-in account'
})

function handleSelectTrack(slug: string) {
  interactionGeneration += 1
  selectedTrackSlug.value = getProspectusTrackBySlug(slug, catalog.value).preview.slug
  activeHintIndex.value = 0
}

function handleUpdateCadence(preset: ProspectusCadencePreset) {
  interactionGeneration += 1
  selectedCadence.value = preset
}

function handleUpdateHintIndex(index: number) {
  interactionGeneration += 1
  const stepCount = activeTrack.value.specimen?.hintSteps.length ?? 0
  if (stepCount === 0) {
    activeHintIndex.value = 0
    return
  }
  activeHintIndex.value = Math.max(0, Math.min(index, stepCount - 1))
}

function handleUpdateBillingInterval(interval: M3BillingInterval) {
  interactionGeneration += 1
  billingInterval.value = interval
}

function handleTopicSubmit() {
  if (isCheckingAccess.value || isLearnDenied.value) return
  const currentGen = ++interactionGeneration
  const normalizedTopic = normalizeProspectusTopic(topicInput.value)
  topicValidationError.value = null
  if (topicInput.value.trim().length > 0 && normalizedTopic.length === 0) {
    topicValidationError.value = 'Enter a plain text subject or topic name to continue.'
    return
  }
  const target = buildProspectusTopicRoute({
    isSignedIn: isLearnAllowed.value,
    topic: normalizedTopic,
  })
  if (currentGen !== interactionGeneration) return
  emit('navigate', target)
}

function handleStartTrack(track: ProspectusTrackCardView) {
  if (
    isCheckingAccess.value
    || isLearnDenied.value
    || effectiveWithdrawalAuthorityStatus.value !== 'resolved'
    || !track.preview.enrollmentAllowed
  ) {
    return
  }
  const currentGen = ++interactionGeneration
  const target = buildProspectusTopicRoute({
    isSignedIn: isLearnAllowed.value,
    topic: track.preview.title,
    trackSlug: track.preview.slug,
  })
  if (currentGen !== interactionGeneration) return
  emit('navigate', target)
}

function dispatchExternalRedirect(url: string) {
  emit('external-redirect', url)
  if (props.externalRedirect) {
    props.externalRedirect(url)
    return
  }
  if (typeof window !== 'undefined' && window.location) {
    window.location.assign(url)
  }
}

async function handleSelectPlan(tier: M3BillingPlanTier) {
  if (isCheckingAccess.value || isLearnDenied.value || props.checkingBilling || billingActionPending.value !== null) return
  const currentGen = ++interactionGeneration

  if (isLearnAllowed.value) {
    if (tier === 'free') return
    if (!props.billingEnabled) {
      const tierLabel = tier === 'studio' ? 'Studio' : 'Harness Pro'
      checkoutNotice.value = `${tierLabel} (${billingInterval.value}) self-serve billing activation is rolling out for beta accounts. Your Free Explorer tier ($0) and Personal University desk work normally—open your desk or continue on Explorer.`
      return
    }
    const hasActivePaidSubscription = Boolean(
      props.billingEntitlement?.isPaidActive
      || (props.billingEntitlement?.effectiveTier !== undefined && props.billingEntitlement.effectiveTier !== 'free'),
    )
    if (hasActivePaidSubscription) {
      await handleOpenBillingPortal()
      return
    }
    const actionToken = ++billingActionGeneration
    billingActionPending.value = 'checkout'
    billingActionError.value = null
    checkoutNotice.value = null
    try {
      const result = await requestProspectusCheckoutSession({
        planTier: tier,
        billingInterval: billingInterval.value,
      })
      if (actionToken !== billingActionGeneration || !isLearnAllowed.value || !props.billingEnabled) return
      if (!result.ok) {
        billingActionError.value = result.message
        return
      }
      dispatchExternalRedirect(result.redirectUrl)
    }
    finally {
      if (actionToken === billingActionGeneration) {
        billingActionPending.value = null
      }
    }
    return
  }

  const target = buildProspectusPlanRoute({
    isSignedIn: false,
    tier,
    interval: billingInterval.value,
  })
  if (currentGen !== interactionGeneration) return
  emit('navigate', target)
}

async function handleOpenBillingPortal() {
  if (
    isCheckingAccess.value
    || isLearnDenied.value
    || !isLearnAllowed.value
    || !props.billingEnabled
    || props.checkingBilling
    || billingActionPending.value !== null
  ) {
    return
  }
  const actionToken = ++billingActionGeneration
  billingActionPending.value = 'portal'
  billingActionError.value = null
  checkoutNotice.value = null
  try {
    const result = await requestProspectusBillingPortalSession()
    if (actionToken !== billingActionGeneration || !isLearnAllowed.value || !props.billingEnabled) return
    if (!result.ok) {
      billingActionError.value = result.message
      return
    }
    dispatchExternalRedirect(result.redirectUrl)
  }
  finally {
    if (actionToken === billingActionGeneration) {
      billingActionPending.value = null
    }
  }
}

function handleNavigateDirect(path: '/login' | '/app' | '/app/learn' | '/app/learn/today') {
  if (isCheckingAccess.value) return
  if (isLearnDenied.value && path.startsWith('/app/learn')) return
  const currentGen = ++interactionGeneration
  const target: ProspectusRouteTarget = { path }
  if (currentGen !== interactionGeneration) return
  emit('navigate', target)
}
</script>

<template>
  <div
    id="top-prospectus"
    data-testid="university-prospectus-shell"
    class="flex min-h-[760px] flex-col overflow-x-clip bg-background text-foreground"
  >
    <header class="border-b border-border bg-background">
      <div class="mx-auto flex min-h-16 w-full max-w-[1120px] flex-wrap items-center justify-between gap-x-5 gap-y-3 px-3.5 py-2.5 sm:px-6">
        <a
          href="#top-prospectus"
          class="inline-flex min-h-11 items-center gap-2.5 rounded-lg text-base font-bold tracking-tight text-foreground"
          :class="PROSPECTUS_FOCUS_RING"
        >
          <span aria-hidden="true" class="size-[9px] shrink-0 rounded-full bg-primary" />
          <span>Budds</span>
          <span class="text-[13px] font-medium text-muted-foreground">· Personal University</span>
        </a>

        <nav aria-label="Primary sections" class="flex flex-wrap items-center gap-1">
          <a
            href="#harness-section"
            class="inline-flex min-h-11 items-center rounded-lg px-3 py-1.5 text-sm font-medium text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground motion-reduce:transition-none"
            :class="PROSPECTUS_FOCUS_RING"
          >
            How it works
          </a>
          <a
            href="#lanes-section"
            class="inline-flex min-h-11 items-center rounded-lg px-3 py-1.5 text-sm font-medium text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground motion-reduce:transition-none"
            :class="PROSPECTUS_FOCUS_RING"
          >
            Bring your AI
          </a>
          <a
            href="#tracks-section"
            class="inline-flex min-h-11 items-center rounded-lg px-3 py-1.5 text-sm font-medium text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground motion-reduce:transition-none"
            :class="PROSPECTUS_FOCUS_RING"
          >
            Starter tracks
          </a>
          <a
            href="#pricing-section"
            class="inline-flex min-h-11 items-center rounded-lg px-3 py-1.5 text-sm font-medium text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground motion-reduce:transition-none"
            :class="PROSPECTUS_FOCUS_RING"
          >
            Pricing
          </a>
        </nav>

        <div class="flex flex-wrap items-center gap-2" data-testid="prospectus-header-auth-slot">
          <button
            type="button"
            data-testid="prospectus-theme-toggle"
            :aria-label="themeMode === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'"
            :aria-pressed="themeMode === 'light'"
            :class="PROSPECTUS_BTN_GHOST"
            @click="emit('toggle-theme')"
          >
            <Sun v-if="themeMode === 'dark'" class="size-4 shrink-0" aria-hidden="true" />
            <Moon v-else class="size-4 shrink-0" aria-hidden="true" />
            <span class="font-inter text-xs font-medium">{{ themeMode === 'dark' ? 'Light' : 'Dark' }}</span>
          </button>

          <template v-if="isCheckingAccess">
            <span
              role="status"
              data-tone="neutral"
              data-testid="header-checking-status"
              class="inline-flex min-h-10 items-center rounded-xl border border-border bg-card px-3 py-1.5 font-inter text-xs font-medium text-muted-foreground"
            >
              Checking session…
            </span>
            <button
              type="button"
              data-testid="header-pending-cta"
              :disabled="isCheckingAccess"
              :class="PROSPECTUS_BTN_OUTLINE"
            >
              Start learning free
            </button>
          </template>

          <template v-else-if="isLearnAllowed">
            <span
              data-testid="header-learner-pill"
              class="inline-flex min-h-10 max-w-full items-center gap-2 break-words rounded-xl border border-border bg-card px-3 py-1.5 font-inter text-xs font-medium text-foreground"
            >
              {{ learnerBadgeText }}
            </span>
            <button
              type="button"
              data-testid="header-resume-desk-cta"
              :class="PROSPECTUS_BTN_OUTLINE"
              @click="handleNavigateDirect('/app/learn/today')"
            >
              Open Today’s Desk
            </button>
          </template>

          <template v-else-if="isLearnDenied">
            <span
              data-testid="header-learner-pill"
              class="inline-flex min-h-10 max-w-full items-center gap-2 break-words rounded-xl border border-border bg-card px-3 py-1.5 font-inter text-xs font-medium text-foreground"
            >
              {{ deniedLearnerBadgeText }}
            </span>
            <NuxtLink
              to="/app"
              data-testid="header-workspace-link"
              :class="PROSPECTUS_BTN_OUTLINE"
            >
              Return to workspace
            </NuxtLink>
          </template>

          <template v-else>
            <NuxtLink
              to="/login"
              data-testid="header-signin-link"
              :class="PROSPECTUS_BTN_GHOST"
            >
              Sign in
            </NuxtLink>
            <button
              type="button"
              data-testid="header-guest-start-cta"
              :class="PROSPECTUS_BTN_OUTLINE"
              @click="handleNavigateDirect('/login')"
            >
              Start learning free
            </button>
          </template>
        </div>
      </div>
    </header>

    <main class="flex-1">
      <section
        aria-labelledby="hero-heading"
        data-testid="prospectus-hero-section"
        class="border-b border-border py-9 sm:py-13"
      >
        <div class="mx-auto grid w-full max-w-[1120px] grid-cols-1 items-start gap-x-11 gap-y-9 px-3.5 sm:px-6 lg:grid-cols-[minmax(0,1.12fr)_minmax(0,0.92fr)]">
          <div class="flex min-w-0 flex-col gap-4.5">
            <p class="font-inter text-xs font-medium text-muted-foreground">
              Open Education Harness · Learn Anything
            </p>
            <h1
              id="hero-heading"
              class="break-words text-[28px] font-bold leading-[1.18] tracking-tight text-foreground sm:text-[40px]"
            >
              Your personal university, built on real sources.
            </h1>
            <p class="max-w-[54ch] break-words text-base leading-relaxed text-muted-foreground">
              Teach yourself any subject from zero with commercially cleared CC BY 4.0 open textbooks or your own folders. Budds wraps any AI model in server-verified mastery, progressive H1–H4 hints, 15-minute Minimum Days, and delayed 7d, 14d, and 30d recall checks.
            </p>

            <form
              data-testid="prospectus-topic-form"
              class="mt-1.5 flex flex-col gap-2.5 rounded-xl border border-border bg-card p-4"
              @submit.prevent="handleTopicSubmit"
            >
              <label
                for="prospectus-topic-input"
                class="font-inter text-xs font-medium text-foreground"
              >
                Start from a topic, a folder, or an open textbook
              </label>

              <div class="flex flex-wrap items-stretch gap-2.5">
                <input
                  id="prospectus-topic-input"
                  v-model="topicInput"
                  type="text"
                  :maxlength="MAX_PROSPECTUS_TOPIC_LENGTH"
                  autocomplete="off"
                  data-testid="prospectus-topic-input"
                  aria-describedby="prospectus-topic-help"
                  placeholder="e.g., Linear Algebra — orthogonal projections & eigenvalues"
                  class="min-h-11 min-w-0 flex-1 basis-[220px] rounded-xl border border-input bg-background px-3.5 py-2.5 text-sm text-foreground placeholder:text-muted-foreground"
                  :class="PROSPECTUS_FOCUS_RING"
                >
                <button
                  type="submit"
                  data-testid="hero-primary-cta"
                  :disabled="isCheckingAccess || isLearnDenied"
                  :class="PROSPECTUS_BTN_PRIMARY"
                >
                  <template v-if="isCheckingAccess">
                    Checking session…
                  </template>
                  <template v-else-if="isLearnDenied">
                    Enrollment unavailable
                  </template>
                  <template v-else-if="isLearnAllowed">
                    <span>Build subject plan</span>
                    <ArrowRight class="size-4 shrink-0" aria-hidden="true" />
                  </template>
                  <template v-else>
                    <span>Start learning free</span>
                    <ArrowRight class="size-4 shrink-0" aria-hidden="true" />
                  </template>
                </button>
              </div>

              <p
                v-if="isLearnDenied"
                role="status"
                data-testid="prospectus-access-denied-notice"
                class="rounded-lg border border-border bg-background px-3 py-2 font-inter text-xs font-medium text-foreground"
              >
                {{ PROSPECTUS_ACCESS_DENIED_NOTICE }}
              </p>

              <p
                v-if="topicValidationError"
                role="alert"
                data-testid="prospectus-topic-error"
                class="font-inter text-xs font-medium text-destructive"
              >
                {{ topicValidationError }}
              </p>

              <div class="flex flex-wrap items-center justify-between gap-2">
                <p
                  id="prospectus-topic-help"
                  data-testid="prospectus-topic-help"
                  class="min-w-0 flex-1 break-words font-inter text-xs font-medium text-muted-foreground"
                >
                  <template v-if="isCheckingAccess">
                    Confirming your Budds session before enabling subject creation actions…
                  </template>
                  <template v-else-if="isLearnDenied">
                    You can browse the prospectus, starter track index, and pricing below, or return to your workspace.
                  </template>
                  <template v-else-if="isLearnAllowed">
                    Signed in on {{ activeTierLabel === 'Explorer' ? 'Free Explorer' : activeTierLabel }}. Create a new subject plan above or jump straight back into your Personal University desk.
                  </template>
                  <template v-else>
                    Free Explorer includes 2 active subjects, curated CC BY 4.0 OER, and built-in open-weight tutoring. No double-paying if you already subscribe to ChatGPT or Claude.
                  </template>
                </p>

                <div
                  v-if="isLearnAllowed"
                  class="flex flex-wrap items-center gap-2"
                  data-testid="hero-signed-in-shortcuts"
                >
                  <button
                    type="button"
                    data-testid="hero-open-desk-btn"
                    :class="PROSPECTUS_BTN_OUTLINE"
                    @click="handleNavigateDirect('/app/learn/today')"
                  >
                    Open Today’s Desk
                  </button>
                  <button
                    type="button"
                    data-testid="hero-learn-hub-btn"
                    :class="PROSPECTUS_BTN_GHOST"
                    @click="handleNavigateDirect('/app/learn')"
                  >
                    All subjects
                  </button>
                </div>
              </div>
            </form>

            <ul class="flex flex-wrap gap-x-4.5 gap-y-2 font-inter text-xs font-medium text-muted-foreground">
              <li class="inline-flex items-center gap-1.5">
                <Shield class="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                <span>T0 / T1 / T2 source provenance</span>
              </li>
              <li class="inline-flex items-center gap-1.5">
                <Calendar class="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                <span>15-min Minimum Day &amp; auto-reflow</span>
              </li>
              <li class="inline-flex items-center gap-1.5">
                <FileCheck2 class="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                <span>Verified Academic Transcript</span>
              </li>
            </ul>
          </div>

          <ProspectusSyllabusSpecimen
            :track="activeTrack"
            :cadence="selectedCadence"
            :hint-index="activeHintIndex"
            :withdrawal-authority-status="effectiveWithdrawalAuthorityStatus"
            @update:cadence="handleUpdateCadence"
            @update:hint-index="handleUpdateHintIndex"
          />
        </div>
      </section>

      <ProspectusArchitectureBands />

      <ProspectusTrackCatalog
        :tracks="catalog"
        :selected-slug="selectedTrackSlug"
        :active-track="activeTrack"
        :is-signed-in="isLearnAllowed"
        :checking-access="isCheckingAccess"
        :learn-access-state="resolvedLearnAccessState"
        :withdrawal-authority-status="effectiveWithdrawalAuthorityStatus"
        @select-track="handleSelectTrack"
        @start-track="handleStartTrack"
      />

      <ProspectusPricingLedger
        :billing-interval="billingInterval"
        :is-signed-in="isLearnAllowed"
        :checking-access="isCheckingAccess"
        :learn-access-state="resolvedLearnAccessState"
        :checkout-notice="checkoutNotice"
        :billing-enabled="billingEnabled"
        :checking-billing="checkingBilling"
        :billing-entitlement="billingEntitlement"
        :billing-action-pending="billingActionPending"
        :billing-action-error="billingActionError"
        @update:billing-interval="handleUpdateBillingInterval"
        @select-plan="handleSelectPlan"
        @open-portal="handleOpenBillingPortal"
        @dismiss-checkout-notice="checkoutNotice = null"
        @dismiss-billing-error="billingActionError = null"
      />

      <ProspectusFaqSection />
    </main>

    <footer class="py-7 pb-10">
      <div class="mx-auto flex w-full max-w-[1120px] flex-wrap items-center justify-between gap-x-6 gap-y-3 px-3.5 sm:px-6">
        <p class="font-inter text-xs font-medium text-muted-foreground">
          Budds · Open Education Harness. Built for calm, verifiable self-directed study.
        </p>
        <div class="flex flex-wrap items-center gap-1.5">
          <a href="#top-prospectus" :class="PROSPECTUS_BTN_GHOST">
            Back to top
          </a>
          <NuxtLink to="/terms" :class="PROSPECTUS_BTN_GHOST">
            Terms of Service
          </NuxtLink>
          <NuxtLink to="/privacy" :class="PROSPECTUS_BTN_GHOST">
            Privacy Policy
          </NuxtLink>
        </div>
      </div>
    </footer>
  </div>
</template>
