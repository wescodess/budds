<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { api } from '#convex/api'
import type { M3BillingInterval, M3BillingPlanTier } from '~~/shared/learn-m3-billing'
import {
  isLearnM3BillingEnabled,
  isLearnM3StripeCheckoutEnabled,
} from '~~/shared/learn-m3-billing-capabilities'
import UniversityProspectusShell from '~/components/learn/prospectus/UniversityProspectusShell.vue'
import { useLearnDeepLinkQuery } from '~/composables/useLearnDeepLinkQuery'
import {
  PROSPECTUS_FLAGSHIP_SLUGS,
  formatLearnerDisplayLabel,
  type ProspectusBillingEntitlementState,
  type ProspectusLearnAccessState,
  type ProspectusRouteTarget,
  type ProspectusTrackCardView,
  type ProspectusWithdrawalAuthorityStatus,
} from '~/utils/learn-m3-prospectus'

definePageMeta({ layout: false })

useHead({
  htmlAttrs: {
    lang: 'en',
  },
  title: 'Budds Personal University — Open Education Harness, Starter Tracks & Pricing',
  meta: [
    {
      name: 'description',
      content: 'Your personal university, built on real sources. Inspect 10 commercially cleared CC BY 4.0 and Public Domain starter tracks, 4 BYO-AI harness lanes, and transparent monthly or annual pricing.',
    },
  ],
})

type PublicStarterTrackCatalogResponse = {
  tracks: readonly ProspectusTrackCardView[]
  checkedAt: number
}

type EffectiveBillingEntitlementResponse =
  | {
    enabled: false
    reason: 'm3_billing_disabled'
  }
  | {
    enabled: true
    hasBillingProfile: boolean
    entitlement: {
      effectiveTier: M3BillingPlanTier
      isPaidActive: boolean
      billingInterval: M3BillingInterval | null
      cancelAtPeriodEnd: boolean
    }
    subscriptionSummary: {
      currentPeriodEndMs: number | null
    }
  }

function isValidTrackCardView(value: unknown): value is ProspectusTrackCardView {
  if (!value || typeof value !== 'object') return false
  const card = value as Record<string, unknown>
  if (!card.preview || typeof card.preview !== 'object') return false
  const preview = card.preview as Record<string, unknown>
  return typeof preview.slug === 'string'
    && typeof preview.title === 'string'
    && (preview.availability === 'available' || preview.availability === 'source_withdrawn_suppressed')
    && typeof preview.enrollmentAllowed === 'boolean'
    && Array.isArray(preview.sourceAttributionBadges)
    && Array.isArray(preview.syllabusOutline)
    && typeof card.catalogNumber === 'string'
    && typeof card.licenseSummaryLine === 'string'
    && (card.specimen === null || typeof card.specimen === 'object')
}

function isValidCatalogResponse(value: unknown): value is PublicStarterTrackCatalogResponse {
  if (!value || typeof value !== 'object') return false
  const candidate = value as Record<string, unknown>
  return typeof candidate.checkedAt === 'number'
    && Array.isArray(candidate.tracks)
    && candidate.tracks.length > 0
    && candidate.tracks.every(isValidTrackCardView)
}

function isValidBillingEntitlementResponse(value: unknown): value is Extract<EffectiveBillingEntitlementResponse, { enabled: true }> {
  if (!value || typeof value !== 'object') return false
  const candidate = value as Record<string, unknown>
  if (candidate.enabled !== true || !candidate.entitlement || typeof candidate.entitlement !== 'object') return false
  const entitlement = candidate.entitlement as Record<string, unknown>
  return (
    (entitlement.effectiveTier === 'free' || entitlement.effectiveTier === 'harness_pro' || entitlement.effectiveTier === 'studio')
    && typeof entitlement.isPaidActive === 'boolean'
  )
}

function createStarterTrackCatalogQuery() {
  if (!import.meta.client) {
    return {
      data: ref<PublicStarterTrackCatalogResponse | null>(null),
      pending: ref(true),
      error: ref<unknown>(null),
    }
  }
  try {
    return useLearnDeepLinkQuery(api.learnM3StarterTracks.getPublicStarterTrackCatalog, {}, { enabled: true })
  }
  catch (error) {
    return {
      data: ref<PublicStarterTrackCatalogResponse | null>(null),
      pending: ref(false),
      error: ref<unknown>(error),
    }
  }
}

const route = useRoute()
const router = useRouter()
const { mode: themeMode, toggleTheme } = useAppTheme()
const { loggedIn, ready, user } = useUserSession()
const { allowed: learnAccessAllowed, checkingAccess: checkingLearnAccess } = useLearnV2Access()
const catalogQuery = createStarterTrackCatalogQuery()

const hydrated = ref(false)
onMounted(() => {
  hydrated.value = true
})
const renderedThemeMode = computed<'dark' | 'light'>(() => (hydrated.value ? themeMode.value : 'light'))

const learnAccessState = computed<ProspectusLearnAccessState>(() => {
  if (ready.value !== true || (loggedIn.value === true && checkingLearnAccess.value)) {
    return 'checking'
  }
  if (loggedIn.value !== true) {
    return 'guest'
  }
  return learnAccessAllowed.value === true ? 'allowed' : 'denied'
})

const isSignedIn = computed(() => learnAccessState.value === 'allowed')
const checkingAccess = computed(() => learnAccessState.value === 'checking')

const billingEnabled = computed(() => isLearnM3BillingEnabled() && isLearnM3StripeCheckoutEnabled())
const billingQueryEnabled = computed(() => isLearnM3BillingEnabled() && learnAccessState.value === 'allowed')

function createBillingEntitlementQuery() {
  if (!import.meta.client || !isLearnM3BillingEnabled()) {
    return {
      data: ref<EffectiveBillingEntitlementResponse | null>(null),
      pending: ref(false),
      error: ref<unknown>(null),
    }
  }
  try {
    return useLearnDeepLinkQuery(
      api.learnM3Billing.getEffectiveBillingEntitlement,
      {},
      { enabled: billingQueryEnabled },
    )
  }
  catch (error) {
    return {
      data: ref<EffectiveBillingEntitlementResponse | null>(null),
      pending: ref(false),
      error: ref<unknown>(error),
    }
  }
}

const billingQuery = createBillingEntitlementQuery()

const checkingBilling = computed(() => (
  billingQueryEnabled.value
  && !billingQuery.error?.value
  && (billingQuery.pending?.value === true || billingQuery.data?.value === undefined)
))

const billingEntitlement = computed<ProspectusBillingEntitlementState | null>(() => {
  if (!billingQueryEnabled.value) return null
  const raw = billingQuery.data?.value
  if (!isValidBillingEntitlementResponse(raw)) {
    return {
      effectiveTier: 'free',
      isPaidActive: false,
      hasBillingProfile: false,
      billingInterval: null,
      cancelAtPeriodEnd: false,
      currentPeriodEndMs: null,
    }
  }
  return {
    effectiveTier: raw.entitlement.effectiveTier,
    isPaidActive: raw.entitlement.isPaidActive,
    hasBillingProfile: raw.hasBillingProfile === true,
    billingInterval: raw.entitlement.billingInterval ?? null,
    cancelAtPeriodEnd: raw.entitlement.cancelAtPeriodEnd === true,
    currentPeriodEndMs: raw.subscriptionSummary?.currentPeriodEndMs ?? null,
  }
})

const learnerLabel = computed(() =>
  ready.value === true && loggedIn.value === true ? formatLearnerDisplayLabel(user.value) : null,
)

const withdrawalAuthorityStatus = computed<ProspectusWithdrawalAuthorityStatus>(() => {
  if (!import.meta.client || !hydrated.value) return 'pending'
  if (catalogQuery.error?.value) return 'unavailable'
  if (catalogQuery.pending?.value) return 'pending'
  if (isValidCatalogResponse(catalogQuery.data?.value)) return 'resolved'
  return catalogQuery.data?.value === undefined ? 'pending' : 'unavailable'
})

const serverTracks = computed<readonly ProspectusTrackCardView[] | null>(() => (
  withdrawalAuthorityStatus.value === 'resolved'
    ? (catalogQuery.data?.value as PublicStarterTrackCatalogResponse).tracks
    : null
))

const initialBillingInterval = computed<M3BillingInterval>(() =>
  route.query.billing === 'annual' ? 'annual' : 'monthly',
)

const initialTrackSlug = computed<string>(() => {
  const raw = typeof route.query.track === 'string' ? route.query.track : ''
  return (PROSPECTUS_FLAGSHIP_SLUGS as readonly string[]).includes(raw) ? raw : 'linear-algebra'
})

let navigationGeneration = 0

async function handleNavigate(target: ProspectusRouteTarget) {
  if (checkingAccess.value) return
  if (learnAccessState.value === 'denied' && target.path.startsWith('/app/learn')) return
  const token = ++navigationGeneration
  try {
    await router.push({
      path: target.path,
      ...(target.query ? { query: { ...target.query } } : {}),
    })
  }
  finally {
    if (token !== navigationGeneration) {
      // Newer navigation superseded this request.
    }
  }
}
</script>

<template>
  <UniversityProspectusShell
    :is-signed-in="isSignedIn"
    :checking-access="checkingAccess"
    :learn-access-state="learnAccessState"
    :learner-label="learnerLabel"
    :server-tracks="serverTracks"
    :withdrawal-authority-status="withdrawalAuthorityStatus"
    :initial-billing-interval="initialBillingInterval"
    :initial-track-slug="initialTrackSlug"
    :theme-mode="renderedThemeMode"
    :billing-enabled="billingEnabled"
    :checking-billing="checkingBilling"
    :billing-entitlement="billingEntitlement"
    @navigate="handleNavigate"
    @toggle-theme="toggleTheme"
  />
</template>
