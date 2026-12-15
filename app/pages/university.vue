<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import type { M3BillingInterval } from '~~/shared/learn-m3-billing'
import { STARTER_TRACK_FLAGSHIP_SLUGS } from '~~/shared/learn-m3-starter-tracks'
import UniversityProspectusShell from '~/components/learn/prospectus/UniversityProspectusShell.vue'
import {
  formatLearnerDisplayLabel,
  type ProspectusRouteTarget,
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

const route = useRoute()
const router = useRouter()
const { mode: themeMode, toggleTheme } = useAppTheme()
const { loggedIn, ready, user } = useUserSession()
const { checkingAccess: checkingLearnAccess } = useLearnV2Access()
const hydrated = ref(false)
onMounted(() => {
  hydrated.value = true
})
const renderedThemeMode = computed<'dark' | 'light'>(() => (hydrated.value ? themeMode.value : 'light'))

const isSignedIn = computed(() => ready.value === true && loggedIn.value === true)
const checkingAccess = computed(() => {
  if (ready.value !== true) return true
  if (loggedIn.value === true && checkingLearnAccess.value) return true
  return false
})

const learnerLabel = computed(() =>
  isSignedIn.value ? formatLearnerDisplayLabel(user.value) : null,
)

const initialBillingInterval = computed<M3BillingInterval>(() =>
  route.query.billing === 'annual' ? 'annual' : 'monthly',
)

const initialTrackSlug = computed<string>(() => {
  const raw = typeof route.query.track === 'string' ? route.query.track : ''
  return (STARTER_TRACK_FLAGSHIP_SLUGS as readonly string[]).includes(raw) ? raw : 'linear-algebra'
})

let navigationGeneration = 0

async function handleNavigate(target: ProspectusRouteTarget) {
  if (checkingAccess.value) return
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
    :learner-label="learnerLabel"
    :initial-billing-interval="initialBillingInterval"
    :initial-track-slug="initialTrackSlug"
    :theme-mode="renderedThemeMode"
    @navigate="handleNavigate"
    @toggle-theme="toggleTheme"
  />
</template>
