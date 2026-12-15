import { CONVEX_INJECTION_KEY } from '@convex-vue/core'
import { getFunctionName } from 'convex/server'
import { nextTick, ref } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import { M3_BILLING_PLAN_CATALOG, MAX_PORTFOLIO_SUBJECTS } from '~~/shared/learn-m3-billing'
import {
  FLAGSHIP_STARTER_TRACKS,
  STARTER_TRACK_FLAGSHIP_SLUGS,
  scanStarterTrackStandard20,
} from '~~/shared/learn-m3-starter-tracks'
import { buildServerProspectusTrackCatalog } from '~~/convex/lib/learnM3StarterTrackProspectus'
import UniversityProspectusShell from '~/components/learn/prospectus/UniversityProspectusShell.vue'
import LearnCreatePage from '~/pages/app/learn/create.vue'
import LearnCalibrationPage from '~/pages/app/learn/[learningVoidId]/calibration.vue'
import UniversityPage from '~/pages/university.vue'
import {
  PROSPECTUS_ACCESS_DENIED_NOTICE,
  PROSPECTUS_AUTHORITY_PENDING_NOTICE,
  PROSPECTUS_AUTHORITY_UNAVAILABLE_NOTICE,
  findForbiddenProspectusNcMatches,
  findForbiddenProspectusScopeMatches,
  getProspectusTrackBySlug,
  type ProspectusTrackCardView,
} from '~/utils/learn-m3-prospectus'

const CLEAN_SERVER_TRACKS = buildServerProspectusTrackCatalog()

const authState = {
  loggedIn: ref(false),
  ready: ref(true),
  user: ref<{ id?: string, name?: string | null, email?: string | null } | null>(null),
}

const learnAccessState = {
  allowed: ref(false),
  checkingAccess: ref(false),
  treatmentContract: ref(null),
}

const themeState = {
  mode: ref<'dark' | 'light'>('dark'),
  toggleTheme: vi.fn(() => {
    themeState.mode.value = themeState.mode.value === 'dark' ? 'light' : 'dark'
  }),
}

const routerPushSpy = vi.fn(async () => undefined)
const createFoldersState = ref<Array<{ _id: string, name: string }>>([{ _id: 'folder_1', name: 'Linear Algebra' }])
const createMissionState = ref<{
  currentBlueprint?: { desiredOutcome?: string } | null
  learningVoid?: { title?: string, status?: string, folderId?: string } | null
  calibration?: { attempts?: Array<{ objectiveId: string }> }
} | null>(null)
const createObjectivesState = ref<Array<{
  id: string
  capability: string
  coverage: 'strong' | 'partial' | 'gap'
  sourceLinks: Array<{ coverage: 'strong' | 'partial' | 'gap', evidenceStatus?: string }>
}>>([])
const createAllowedState = ref(true)
const createCheckingState = ref(false)

const catalogQueryState = {
  data: ref<{ tracks: readonly ProspectusTrackCardView[], checkedAt: number } | null>({
    tracks: CLEAN_SERVER_TRACKS,
    checkedAt: 1_800_000_000_001,
  }),
  pending: ref(false),
  error: ref<unknown>(null),
}

const billingQueryState = {
  data: ref<unknown>(null),
  pending: ref(false),
  error: ref<unknown>(null),
}

const billingFlags = vi.hoisted(() => ({
  enabled: false,
}))

vi.mock('~~/shared/learn-m3-billing-capabilities', async (importOriginal) => {
  const actual = await importOriginal<typeof import('~~/shared/learn-m3-billing-capabilities')>()
  return {
    ...actual,
    get HAS_M3_BILLING_CAPABILITIES() { return billingFlags.enabled },
    get LEARN_M3_BILLING_CAPABILITIES() {
      return {
        billingVault: billingFlags.enabled,
        stripeCheckout: billingFlags.enabled,
        stripeWebhooks: billingFlags.enabled,
      }
    },
    isLearnM3BillingEnabled: () => billingFlags.enabled,
    isLearnM3StripeCheckoutEnabled: () => billingFlags.enabled,
    isLearnM3StripeWebhooksEnabled: () => billingFlags.enabled,
  }
})

const enrollStarterTrackSpy = vi.fn<(...args: unknown[]) => Promise<unknown>>(async () => ({
  enabled: true,
  enrolled: true,
  idempotentReplay: false,
  slug: 'linear-algebra',
  title: 'Linear Algebra for Engineers & ML',
  learningVoidId: 'void_starter_1',
  route: '/app/learn/void_starter_1?section=map',
}))

mockNuxtImport('useUserSession', () => () => authState)
mockNuxtImport('useLearnV2Access', () => () => learnAccessState)
mockNuxtImport('useFolders', () => () => ({ allFolders: createFoldersState }))
mockNuxtImport('useConvexQuery', () => (queryRef: unknown) => {
  const refStr = typeof queryRef === 'string'
    ? queryRef
    : JSON.stringify(queryRef ?? '')
  if (refStr.includes('getEffectiveBillingEntitlement')) {
    return billingQueryState
  }
  return catalogQueryState
})
mockNuxtImport('useConvexMutation', () => () => ({
  error: ref(null),
  isLoading: ref(false),
  mutate: enrollStarterTrackSpy,
}))
mockNuxtImport('useConvexAction', () => () => ({ error: ref(null), isLoading: ref(false), mutate: vi.fn() }))
mockNuxtImport('useLearnV2Journey', () => () => ({
  allowed: createAllowedState,
  checkingAccess: createCheckingState,
  createMission: vi.fn(),
  saveOutcomeDraft: vi.fn(),
  mission: createMissionState,
  objectives: createObjectivesState,
  busy: ref(false),
  error: ref(null),
  readFailure: ref(null),
  retryRead: vi.fn(),
  submitCalibrationAttempt: vi.fn(),
  completeCalibration: vi.fn(),
}))
mockNuxtImport('useAppTheme', () => () => ({
  mode: themeState.mode,
  setTheme: (next: 'dark' | 'light') => {
    themeState.mode.value = next
  },
  toggleTheme: themeState.toggleTheme,
  folderThemeEnabled: ref(true),
  toggleFolderTheme: vi.fn(),
}))

describe('M3-C Personal University Prospectus UI', () => {
  beforeEach(() => {
    authState.loggedIn.value = false
    authState.ready.value = true
    authState.user.value = null
    learnAccessState.allowed.value = false
    learnAccessState.checkingAccess.value = false
    themeState.mode.value = 'dark'
    themeState.toggleTheme.mockClear()
    routerPushSpy.mockClear()
    createFoldersState.value = [{ _id: 'folder_1', name: 'Linear Algebra' }]
    createMissionState.value = null
    createObjectivesState.value = []
    createAllowedState.value = true
    createCheckingState.value = false
    catalogQueryState.data.value = {
      tracks: CLEAN_SERVER_TRACKS,
      checkedAt: 1_800_000_000_001,
    }
    catalogQueryState.pending.value = false
    catalogQueryState.error.value = null
    billingFlags.enabled = false
    billingQueryState.data.value = null
    billingQueryState.pending.value = false
    billingQueryState.error.value = null
    enrollStarterTrackSpy.mockClear()
    enrollStarterTrackSpy.mockResolvedValue({
      enabled: true,
      enrolled: true,
      idempotentReplay: false,
      slug: 'linear-algebra',
      title: 'Linear Algebra for Engineers & ML',
      learningVoidId: 'void_starter_1',
      route: '/app/learn/void_starter_1?section=map',
    })
  })

  afterEach(() => {
    document.body.innerHTML = ''
  })

  it('renders all 10 commercially cleared server-projected starter tracks, 3 pricing tiers, and zero Void Lab / NC / Standard #20 leakage', async () => {
    const wrapper = await mountSuspended(UniversityProspectusShell, {
      props: {
        isSignedIn: false,
        checkingAccess: false,
        serverTracks: CLEAN_SERVER_TRACKS,
        withdrawalAuthorityStatus: 'resolved',
      },
    })

    const html = wrapper.html()
    const text = wrapper.text()

    // Headline thesis & Warm Focus layout constraints
    expect(text).toContain('Your personal university, built on real sources.')
    expect(html).not.toMatch(/100d?vh|\bh-screen\b|\bmin-h-screen\b|<style/iu)

    // Option 1 truthfulness: zero Void Lab / sandbox.budds.app mentions anywhere
    expect(findForbiddenProspectusScopeMatches(text)).toEqual([])
    expect(findForbiddenProspectusScopeMatches(html)).toEqual([])
    expect(text).not.toMatch(/void\s+lab|sandbox\.budds\.app|tier\s*3\s+sandbox/iu)

    // Commercial OER purity: zero CC BY-NC-SA or non-commercial placeholders
    expect(findForbiddenProspectusNcMatches(text)).toEqual([])
    expect(text).not.toMatch(/CC\s*BY-NC|MIT\s+OCW|OpenStax|CS50|Think\s+Python|GFDL/iu)

    // Learn Standard #20 structural cleanliness across full rendered text
    expect(scanStarterTrackStandard20(text)).toEqual({ ok: true, violations: [] })

    // Exact 10 starter tracks rendered from server projection
    const trackRows = wrapper.findAll('[data-testid^="prospectus-track-row-"]')
    expect(trackRows).toHaveLength(10)
    for (const slug of STARTER_TRACK_FLAGSHIP_SLUGS) {
      const row = wrapper.find(`[data-testid="prospectus-track-row-${slug}"]`)
      expect(row.exists()).toBe(true)
      expect(row.attributes('aria-controls')).toBe('track-dossier')
    }

    // Semantic token usage in pricing checkmarks (zero raw Tailwind green classes)
    expect(html).toContain('text-success')
    expect(html).not.toContain('text-green-')

    // Exact 3 pricing tiers rendered from shared/learn-m3-billing.ts
    expect(wrapper.find('[data-testid="pricing-tier-free"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="pricing-tier-harness_pro"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="pricing-tier-studio"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="pricing-price-free"]').text()).toBe('$0')
    expect(wrapper.get('[data-testid="pricing-price-harness_pro"]').text()).toBe('$10')
    expect(wrapper.get('[data-testid="pricing-price-studio"]').text()).toBe('$22')
    expect(text).toContain(`${MAX_PORTFOLIO_SUBJECTS}-subject portfolio ceiling`)
    expect(text).toContain(`${M3_BILLING_PLAN_CATALOG.free.dailyHostedTutorTurns} hosted tutor turns/day`)
    expect(text).toContain(`${M3_BILLING_PLAN_CATALOG.harness_pro.dailyHostedTutorTurns} hosted tutor turns/day`)
    expect(text).toContain(`${M3_BILLING_PLAN_CATALOG.studio.dailyHostedTutorTurns} hosted tutor turns/day`)

    // All 4 BYO-AI lanes & Convex server authority statement
    expect(wrapper.findAll('[data-testid^="prospectus-lane-"]')).toHaveLength(4)
    expect(wrapper.get('[data-testid="prospectus-authority-bar"]').text()).toContain('Convex remains the sole server authority')
  })

  it('fails closed to unavailable placeholders if withdrawalAuthorityStatus is resolved without serverTracks', async () => {
    const wrapper = await mountSuspended(UniversityProspectusShell, {
      props: {
        isSignedIn: false,
        checkingAccess: false,
        serverTracks: null,
        withdrawalAuthorityStatus: 'resolved',
      },
    })

    expect(wrapper.get('[data-testid="specimen-authority-notice"]').attributes('role')).toBe('alert')
    expect(wrapper.get('[data-testid="specimen-authority-notice"]').text()).toContain(PROSPECTUS_AUTHORITY_UNAVAILABLE_NOTICE)
    expect(wrapper.find('[data-testid="specimen-passage-excerpt"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="dossier-sources-list"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="dossier-public-demo"]').exists()).toBe(false)
    expect((wrapper.get('[data-testid="dossier-start-track-btn"]').element as HTMLButtonElement).disabled).toBe(true)
  })

  it('switches Monthly <-> Annual pricing accurately and preserves keyboard focus across toggles', async () => {
    const wrapper = await mountSuspended(UniversityProspectusShell, {
      attachTo: document.body,
      props: {
        isSignedIn: false,
        checkingAccess: false,
        serverTracks: CLEAN_SERVER_TRACKS,
        withdrawalAuthorityStatus: 'resolved',
      },
    })

    const annualBtn = wrapper.get('[data-testid="billing-toggle-annual"]')
    ;(annualBtn.element as HTMLButtonElement).focus()
    await annualBtn.trigger('click')
    await nextTick()

    expect(annualBtn.attributes('aria-pressed')).toBe('true')
    expect(wrapper.get('[data-testid="billing-toggle-monthly"]').attributes('aria-pressed')).toBe('false')
    expect(wrapper.get('[data-testid="pricing-price-harness_pro"]').text()).toBe('$89')
    expect(wrapper.get('[data-testid="pricing-period-harness_pro"]').text()).toBe('/yr')
    expect(wrapper.get('[data-testid="pricing-note-harness_pro"]').text()).toContain('Save $31/yr')
    expect(wrapper.get('[data-testid="pricing-price-studio"]').text()).toBe('$199')
    expect(wrapper.get('[data-testid="pricing-note-studio"]').text()).toContain('Save $65/yr')
    expect(document.activeElement).toBe(annualBtn.element)

    const monthlyBtn = wrapper.get('[data-testid="billing-toggle-monthly"]')
    ;(monthlyBtn.element as HTMLButtonElement).focus()
    await monthlyBtn.trigger('click')
    await nextTick()

    expect(monthlyBtn.attributes('aria-pressed')).toBe('true')
    expect(wrapper.get('[data-testid="pricing-price-harness_pro"]').text()).toBe('$10')
    expect(wrapper.get('[data-testid="pricing-price-studio"]').text()).toBe('$22')
    expect(document.activeElement).toBe(monthlyBtn.element)

    wrapper.unmount()
  })

  it('handles interactive syllabus specimen cadence, H1-H4 hints, and track dossier switches with focus retention', async () => {
    const wrapper = await mountSuspended(UniversityProspectusShell, {
      attachTo: document.body,
      props: {
        isSignedIn: false,
        checkingAccess: false,
        serverTracks: CLEAN_SERVER_TRACKS,
        withdrawalAuthorityStatus: 'resolved',
      },
    })

    // 1. Cadence toggle 25m -> 15m Minimum Day -> 45m
    const minDayBtn = wrapper.get('[data-testid="specimen-cadence-15m"]')
    ;(minDayBtn.element as HTMLButtonElement).focus()
    await minDayBtn.trigger('click')
    await nextTick()
    expect(minDayBtn.attributes('aria-pressed')).toBe('true')
    expect(wrapper.get('[data-testid="specimen-cadence-note"]').text()).toContain('15m Minimum Day')
    expect(document.activeElement).toBe(minDayBtn.element)

    const full45Btn = wrapper.get('[data-testid="specimen-cadence-45m"]')
    ;(full45Btn.element as HTMLButtonElement).focus()
    await full45Btn.trigger('click')
    await nextTick()
    expect(full45Btn.attributes('aria-pressed')).toBe('true')
    expect(wrapper.get('[data-testid="specimen-cadence-note"]').text()).toContain('Full 45m')
    expect(document.activeElement).toBe(full45Btn.element)

    // 2. Progressive H1-H4 hint reveal
    const h3Btn = wrapper.get('[data-testid="specimen-hint-h3"]')
    ;(h3Btn.element as HTMLButtonElement).focus()
    await h3Btn.trigger('click')
    await nextTick()
    expect(h3Btn.attributes('aria-pressed')).toBe('true')
    expect(wrapper.get('[data-testid="specimen-hint-heading"]').text()).toContain('H3')
    expect(document.activeElement).toBe(h3Btn.element)

    const h4Btn = wrapper.get('[data-testid="specimen-hint-h4"]')
    await h4Btn.trigger('click')
    await nextTick()
    expect(wrapper.get('[data-testid="specimen-hint-heading"]').text()).toContain('H4')
    expect(wrapper.get('[data-testid="specimen-provenance-disclosure"]').text()).toContain('Disjoint from scored checks')

    // 3. Switch track -> updates both Dossier & Hero Specimen, resets hint to H1, retains focus on clicked track row
    const statsTrackBtn = wrapper.get('[data-testid="prospectus-track-row-introductory-statistics"]')
    ;(statsTrackBtn.element as HTMLButtonElement).focus()
    await statsTrackBtn.trigger('click')
    await nextTick()

    expect(statsTrackBtn.attributes('aria-pressed')).toBe('true')
    expect(wrapper.get('[data-testid="dossier-title"]').text()).toBe('Introductory Statistics & Probability')
    expect(wrapper.get('[data-testid="dossier-license-pill"]').text()).toBe('Public-Domain')
    expect(wrapper.get('[data-testid="specimen-track-title"]').text()).toBe('Introductory Statistics & Probability')
    expect(wrapper.get('[data-testid="specimen-hint-h1"]').attributes('aria-pressed')).toBe('true')
    expect(document.activeElement).toBe(statsTrackBtn.element)

    wrapper.unmount()
  })

  it('disables all gated action CTAs while checkingAccess is pending and blocks form submission (G-06 / G-08)', async () => {
    const wrapper = await mountSuspended(UniversityProspectusShell, {
      props: {
        isSignedIn: false,
        checkingAccess: true,
        serverTracks: CLEAN_SERVER_TRACKS,
        withdrawalAuthorityStatus: 'resolved',
      },
    })

    expect(wrapper.find('[data-testid="header-checking-status"]').exists()).toBe(true)
    expect((wrapper.get('[data-testid="header-pending-cta"]').element as HTMLButtonElement).disabled).toBe(true)
    expect((wrapper.get('[data-testid="hero-primary-cta"]').element as HTMLButtonElement).disabled).toBe(true)
    expect((wrapper.get('[data-testid="dossier-start-track-btn"]').element as HTMLButtonElement).disabled).toBe(true)
    expect((wrapper.get('[data-testid="pricing-cta-free"]').element as HTMLButtonElement).disabled).toBe(true)
    expect((wrapper.get('[data-testid="pricing-cta-harness_pro"]').element as HTMLButtonElement).disabled).toBe(true)
    expect((wrapper.get('[data-testid="pricing-cta-studio"]').element as HTMLButtonElement).disabled).toBe(true)

    await wrapper.get('[data-testid="prospectus-topic-form"]').trigger('submit')
    await wrapper.get('[data-testid="dossier-start-track-btn"]').trigger('click')
    await wrapper.get('[data-testid="pricing-cta-harness_pro"]').trigger('click')

    expect(wrapper.emitted('navigate')).toBeUndefined()
  })

  it('routes guests cleanly to /login without dead query params and wires signed-in /app/learn/create?topic handoff', async () => {
    const guestWrapper = await mountSuspended(UniversityProspectusShell, {
      props: {
        isSignedIn: false,
        checkingAccess: false,
        serverTracks: CLEAN_SERVER_TRACKS,
        withdrawalAuthorityStatus: 'resolved',
      },
    })

    expect(guestWrapper.find('[data-testid="header-signin-link"]').exists()).toBe(true)
    expect(guestWrapper.find('[data-testid="header-guest-start-cta"]').exists()).toBe(true)
    expect(guestWrapper.find('[data-testid="header-resume-desk-cta"]').exists()).toBe(false)

    await guestWrapper.get('[data-testid="header-guest-start-cta"]').trigger('click')
    expect(guestWrapper.emitted('navigate')?.[0]).toEqual([{ path: '/login' }])

    await guestWrapper.get('[data-testid="prospectus-topic-input"]').setValue('  Distributed   Consensus  ')
    await guestWrapper.get('[data-testid="prospectus-topic-form"]').trigger('submit')
    expect(guestWrapper.emitted('navigate')?.[1]).toEqual([{ path: '/login' }])

    await guestWrapper.get('[data-testid="dossier-start-track-btn"]').trigger('click')
    expect(guestWrapper.emitted('navigate')?.[2]).toEqual([{
      path: '/login',
      query: {
        redirect: '/app/learn/create?track=linear-algebra',
      },
    }])

    await guestWrapper.get('[data-testid="pricing-cta-harness_pro"]').trigger('click')
    expect(guestWrapper.emitted('navigate')?.[3]).toEqual([{ path: '/login' }])

    // Signed-in learner parity: zero duplicate sign-up/sign-in prompts, direct desk resume + real topic handoff + honest checkout notice
    const signedInWrapper = await mountSuspended(UniversityProspectusShell, {
      props: {
        isSignedIn: true,
        checkingAccess: false,
        learnerLabel: 'M. Okafor',
        serverTracks: CLEAN_SERVER_TRACKS,
        withdrawalAuthorityStatus: 'resolved',
      },
    })

    expect(signedInWrapper.find('[data-testid="header-signin-link"]').exists()).toBe(false)
    expect(signedInWrapper.find('[data-testid="header-guest-start-cta"]').exists()).toBe(false)
    expect(signedInWrapper.get('[data-testid="header-learner-pill"]').text()).toBe('M. Okafor · Explorer')
    expect(signedInWrapper.find('[data-testid="header-resume-desk-cta"]').exists()).toBe(true)
    expect((signedInWrapper.get('[data-testid="pricing-cta-free"]').element as HTMLButtonElement).disabled).toBe(true)

    await signedInWrapper.get('[data-testid="prospectus-topic-input"]').setValue('Bayesian Statistics')
    await signedInWrapper.get('[data-testid="prospectus-topic-form"]').trigger('submit')
    expect(signedInWrapper.emitted('navigate')?.[0]).toEqual([
      {
        path: '/app/learn/create',
        query: {
          topic: 'Bayesian Statistics',
        },
      },
    ])

    // Signed-in starter track CTA forwards the authoritative ?track=<slug> param
    await signedInWrapper.get('[data-testid="dossier-start-track-btn"]').trigger('click')
    expect(signedInWrapper.emitted('navigate')?.[1]).toEqual([
      {
        path: '/app/learn/create',
        query: {
          track: 'linear-algebra',
        },
      },
    ])

    // Signed-in empty topic submits clean /app/learn/create
    await signedInWrapper.get('[data-testid="prospectus-topic-input"]').setValue('   ')
    await signedInWrapper.get('[data-testid="prospectus-topic-form"]').trigger('submit')
    expect(signedInWrapper.emitted('navigate')?.[2]).toEqual([
      { path: '/app/learn/create' },
    ])

    await signedInWrapper.get('[data-testid="header-resume-desk-cta"]').trigger('click')
    expect(signedInWrapper.emitted('navigate')?.[3]).toEqual([
      { path: '/app/learn/today' },
    ])

    // Signed-in paid upgrade triggers calm recoverable checkout notice instead of broken dead end
    await signedInWrapper.get('[data-testid="pricing-cta-harness_pro"]').trigger('click')
    await nextTick()
    expect(signedInWrapper.find('[data-testid="pricing-checkout-notice"]').exists()).toBe(true)
    await signedInWrapper.get('[data-testid="checkout-notice-dismiss"]').trigger('click')
    await nextTick()
    expect(signedInWrapper.find('[data-testid="pricing-checkout-notice"]').exists()).toBe(false)
  })

  it('suppresses withdrawn starter tracks fail-closed across BOTH the hero specimen and the dossier UI (G-01 / Invariant #2)', async () => {
    const csTrack = FLAGSHIP_STARTER_TRACKS.find(track => track.slug === 'cs-foundations')!
    const withdrawnUrl = csTrack.sources[0]!.canonicalUrl
    const baselineSpecimen = getProspectusTrackBySlug('cs-foundations', CLEAN_SERVER_TRACKS).specimen!
    const serverTracksWithWithdrawal = buildServerProspectusTrackCatalog([withdrawnUrl])
    const suppressedCard = getProspectusTrackBySlug('cs-foundations', serverTracksWithWithdrawal)
    expect(suppressedCard.specimen).toBeNull()

    const wrapper = await mountSuspended(UniversityProspectusShell, {
      props: {
        isSignedIn: false,
        checkingAccess: false,
        initialTrackSlug: 'cs-foundations',
        serverTracks: serverTracksWithWithdrawal,
        withdrawalAuthorityStatus: 'resolved',
      },
    })

    const renderedText = wrapper.text()
    const renderedHtml = wrapper.html()

    // Both hero syllabus specimen and track dossier display the fail-closed withdrawal alert
    const specimenAlert = wrapper.find('[data-testid="specimen-withdrawal-alert"]')
    const dossierAlert = wrapper.find('[data-testid="dossier-withdrawal-alert"]')
    expect(specimenAlert.exists()).toBe(true)
    expect(specimenAlert.attributes('role')).toBe('alert')
    expect(specimenAlert.text()).toContain(suppressedCard.preview.suppressionNotice!)
    expect(dossierAlert.exists()).toBe(true)
    expect(dossierAlert.text()).toContain(suppressedCard.preview.suppressionNotice!)

    // Specimen passage & H1-H4 hint ladder elements are completely hidden
    expect(wrapper.find('[data-testid="specimen-passage-ref"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="specimen-passage-excerpt"]').exists()).toBe(false)
    expect(wrapper.findAll('[data-testid^="specimen-hint-"]')).toHaveLength(0)

    // Full rendered text and HTML leak ZERO passageReference, passageExcerpt, or H1-H4 hint copy
    expect(renderedText).not.toContain(baselineSpecimen.passageReference)
    expect(renderedHtml).not.toContain(baselineSpecimen.passageReference)
    expect(renderedText).not.toContain(baselineSpecimen.passageExcerpt)
    expect(renderedHtml).not.toContain(baselineSpecimen.passageExcerpt)
    for (const step of baselineSpecimen.hintSteps) {
      expect(renderedText).not.toContain(step.stepHeading)
      expect(renderedHtml).not.toContain(step.stepHeading)
      expect(renderedText).not.toContain(step.guidanceText)
      expect(renderedHtml).not.toContain(step.guidanceText)
    }

    // Dossier demo & enrollment remain fail-closed
    expect(wrapper.find('[data-testid="dossier-public-demo"]').exists()).toBe(false)
    expect((wrapper.get('[data-testid="dossier-start-track-btn"]').element as HTMLButtonElement).disabled).toBe(true)
    expect(wrapper.get('[data-testid="dossier-start-track-btn"]').text()).toContain('Temporarily paused')

    // Switching to an untouched track and back via initialTrackSlug prop updates selection cleanly without throwing
    await wrapper.setProps({ initialTrackSlug: 'python-programming' })
    await nextTick()
    expect(wrapper.get('[data-testid="dossier-title"]').text()).toBe('Python Programming')
    expect(wrapper.find('[data-testid="specimen-passage-excerpt"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="specimen-withdrawal-alert"]').exists()).toBe(false)

    await wrapper.setProps({ initialTrackSlug: 'cs-foundations' })
    await nextTick()
    expect(wrapper.find('[data-testid="specimen-withdrawal-alert"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="specimen-passage-excerpt"]').exists()).toBe(false)
  })

  it('handles worst-case unbreakable input, control-char input, omitted optional props, and rapid clicks cleanly', async () => {
    const wrapper = await mountSuspended(UniversityProspectusShell, {
      props: {
        isSignedIn: true,
        checkingAccess: false,
        serverTracks: CLEAN_SERVER_TRACKS,
        withdrawalAuthorityStatus: 'resolved',
      },
    })

    expect(wrapper.get('[data-testid="prospectus-topic-input"]').attributes('maxlength')).toBe('160')

    // Control-chars-only input surfaces inline error without navigating
    await wrapper.get('[data-testid="prospectus-topic-input"]').setValue('\u202E\u200B\u0007')
    await wrapper.get('[data-testid="prospectus-topic-form"]').trigger('submit')
    await nextTick()
    expect(wrapper.find('[data-testid="prospectus-topic-error"]').exists()).toBe(true)
    expect(wrapper.emitted('navigate')).toBeUndefined()

    // Long unbreakable stress topic is sanitized & truncated to <= 160 chars matching /app/learn/create
    const stressTopic = `DistributedConsensusAlgorithmsAndByzantineFaultTolerance_${'X'.repeat(300)}`
    await wrapper.get('[data-testid="prospectus-topic-input"]').setValue(stressTopic)
    await wrapper.get('[data-testid="prospectus-topic-form"]').trigger('submit')
    const navCall = wrapper.emitted('navigate')?.[0]?.[0] as { path: string, query?: Record<string, string> }
    expect(navCall.path).toBe('/app/learn/create')
    expect(navCall.query?.topic?.length).toBe(160)

    // Rapid clicks settle monotonically on final selection without throwing
    await Promise.all([
      wrapper.get('[data-testid="prospectus-track-row-python-programming"]').trigger('click'),
      wrapper.get('[data-testid="prospectus-track-row-sql-data-modeling"]').trigger('click'),
      wrapper.get('[data-testid="prospectus-track-row-distributed-systems-design"]').trigger('click'),
      wrapper.get('[data-testid="specimen-cadence-15m"]').trigger('click'),
      wrapper.get('[data-testid="specimen-cadence-45m"]').trigger('click'),
      wrapper.get('[data-testid="billing-toggle-annual"]').trigger('click'),
    ])
    await nextTick()

    expect(wrapper.get('[data-testid="dossier-title"]').text()).toBe('Systems & Distributed Architecture')
    expect(wrapper.get('[data-testid="specimen-cadence-45m"]').attributes('aria-pressed')).toBe('true')
    expect(wrapper.get('[data-testid="billing-toggle-annual"]').attributes('aria-pressed')).toBe('true')
  })

  it('wires the real /university Nuxt page with auth session pending lock, signed-in parity, and theme toggle', async () => {
    // 1. Session pending (`ready: false`) -> checkingAccess locks gated CTAs
    authState.ready.value = false
    authState.loggedIn.value = false
    const wrapper = await mountSuspended(UniversityPage)
    const router = wrapper.vm.$router
    const pushSpy = vi.spyOn(router, 'push').mockImplementation(routerPushSpy as never)

    expect(wrapper.find('[data-testid="header-checking-status"]').exists()).toBe(true)
    expect((wrapper.get('[data-testid="hero-primary-cta"]').element as HTMLButtonElement).disabled).toBe(true)

    // 2. Guest resolved (`ready: true, loggedIn: false`) -> enabled guest CTAs navigate via real router
    authState.ready.value = true
    await nextTick()
    expect((wrapper.get('[data-testid="hero-primary-cta"]').element as HTMLButtonElement).disabled).toBe(false)

    await wrapper.get('[data-testid="prospectus-topic-input"]').setValue('SQL & Relational Data Modeling')
    await wrapper.get('[data-testid="prospectus-topic-form"]').trigger('submit')
    expect(pushSpy).toHaveBeenCalledWith({
      path: '/login',
    })

    // 3. Signed-in with Learn V2 access still checking -> CTAs stay disabled until confirmed
    authState.loggedIn.value = true
    authState.user.value = { id: 'usr_1', name: 'Ada Lovelace' }
    learnAccessState.checkingAccess.value = true
    await nextTick()
    expect((wrapper.get('[data-testid="hero-primary-cta"]').element as HTMLButtonElement).disabled).toBe(true)

    // 4. Signed-in access confirmed -> swaps cleanly to signed-in learner desk CTAs & sends ?topic= to /app/learn/create
    learnAccessState.checkingAccess.value = false
    learnAccessState.allowed.value = true
    await nextTick()
    expect(wrapper.get('[data-testid="header-learner-pill"]').text()).toBe('Ada Lovelace · Explorer')
    expect((wrapper.get('[data-testid="hero-primary-cta"]').element as HTMLButtonElement).disabled).toBe(false)

    await wrapper.get('[data-testid="prospectus-topic-form"]').trigger('submit')
    expect(pushSpy).toHaveBeenCalledWith({
      path: '/app/learn/create',
      query: {
        topic: 'SQL & Relational Data Modeling',
      },
    })

    // 5. Theme toggle wires directly to useAppTheme().toggleTheme
    await wrapper.get('[data-testid="prospectus-theme-toggle"]').trigger('click')
    expect(themeState.toggleTheme).toHaveBeenCalledTimes(1)

    pushSpy.mockRestore()
  })

  it('fails closed on /university while server catalog authority is pending or unavailable, then unlocks on clean resolution (G-01 / Invariant #2)', async () => {
    const baselineLinear = getProspectusTrackBySlug('linear-algebra', CLEAN_SERVER_TRACKS)
    const baselineSpecimen = baselineLinear.specimen!
    const baselineSource = baselineLinear.preview.sourceAttributionBadges[0]!
    const baselineDemo = baselineLinear.preview.publicDemonstration!

    // 1. Pending state renders lightweight placeholders only; zero OER passages, attributions, or demos
    catalogQueryState.pending.value = true
    catalogQueryState.data.value = null
    catalogQueryState.error.value = null

    const wrapper = await mountSuspended(UniversityPage)
    const pendingHtml = wrapper.html()
    const pendingText = wrapper.text()

    expect(wrapper.get('[data-testid="specimen-authority-notice"]').attributes('role')).toBe('status')
    expect(wrapper.get('[data-testid="specimen-authority-notice"]').text()).toContain(PROSPECTUS_AUTHORITY_PENDING_NOTICE)
    expect(wrapper.get('[data-testid="dossier-authority-notice"]').text()).toContain(PROSPECTUS_AUTHORITY_PENDING_NOTICE)
    expect(wrapper.find('[data-testid="specimen-passage-excerpt"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="dossier-sources-list"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="dossier-public-demo"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="dossier-milestones-list"]').exists()).toBe(false)
    expect((wrapper.get('[data-testid="dossier-start-track-btn"]').element as HTMLButtonElement).disabled).toBe(true)

    expect(pendingText).not.toContain(baselineSpecimen.passageExcerpt)
    expect(pendingHtml).not.toContain(baselineSpecimen.passageExcerpt)
    expect(pendingText).not.toContain(baselineSpecimen.passageReference)
    expect(pendingText).not.toContain(baselineSource.attribution)
    expect(pendingText).not.toContain(baselineDemo.prompt)

    // Non-OER overview, 4-lane architecture, pricing ledger, and FAQ remain readable
    expect(wrapper.find('[data-testid="prospectus-hero-section"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="prospectus-lanes-section"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="prospectus-pricing-section"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="prospectus-faq-section"]').exists()).toBe(true)

    // 2. Query error transitions to 'unavailable' and remains fail-closed
    catalogQueryState.pending.value = false
    catalogQueryState.error.value = new Error('Convex network unreachable')
    await nextTick()

    const errorHtml = wrapper.html()
    expect(wrapper.get('[data-testid="specimen-authority-notice"]').attributes('role')).toBe('alert')
    expect(wrapper.get('[data-testid="specimen-authority-notice"]').text()).toContain(PROSPECTUS_AUTHORITY_UNAVAILABLE_NOTICE)
    expect(wrapper.find('[data-testid="specimen-passage-excerpt"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="dossier-sources-list"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="dossier-public-demo"]').exists()).toBe(false)
    expect((wrapper.get('[data-testid="dossier-start-track-btn"]').element as HTMLButtonElement).disabled).toBe(true)
    expect(errorHtml).not.toContain(baselineSpecimen.passageExcerpt)
    expect(errorHtml).not.toContain(baselineDemo.prompt)

    // 3. Clean server catalog resolution restores specimen, attributions, milestones, public demo, and enrollment CTA
    catalogQueryState.error.value = null
    catalogQueryState.data.value = {
      tracks: CLEAN_SERVER_TRACKS,
      checkedAt: 1_800_000_000_500,
    }
    await nextTick()

    expect(wrapper.find('[data-testid="specimen-authority-notice"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="specimen-passage-excerpt"]').text()).toContain(baselineSpecimen.passageExcerpt)
    expect(wrapper.find('[data-testid="dossier-sources-list"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="dossier-milestones-list"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="dossier-public-demo"]').exists()).toBe(true)
    expect((wrapper.get('[data-testid="dossier-start-track-btn"]').element as HTMLButtonElement).disabled).toBe(false)
  })

  it('projects server-redacted canonical withdrawals through /university and suppresses both hero specimen and track dossier with zero leaked strings (G-01 / Invariant #2)', async () => {
    const linearTrack = FLAGSHIP_STARTER_TRACKS.find(track => track.slug === 'linear-algebra')!
    const withdrawnUrl = linearTrack.sources[0]!.canonicalUrl
    const baselineLinear = getProspectusTrackBySlug('linear-algebra', CLEAN_SERVER_TRACKS)
    const baselineSpecimen = baselineLinear.specimen!
    const baselineDemo = baselineLinear.preview.publicDemonstration!

    catalogQueryState.pending.value = false
    catalogQueryState.error.value = null
    catalogQueryState.data.value = {
      tracks: buildServerProspectusTrackCatalog([withdrawnUrl]),
      checkedAt: 1_800_000_001_000,
    }

    const wrapper = await mountSuspended(UniversityPage)
    const renderedHtml = wrapper.html()
    const renderedText = wrapper.text()

    expect(wrapper.get('[data-testid="specimen-withdrawal-alert"]').attributes('role')).toBe('alert')
    expect(wrapper.get('[data-testid="dossier-withdrawal-alert"]').attributes('role')).toBe('alert')
    expect(wrapper.find('[data-testid="specimen-passage-excerpt"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="dossier-sources-list"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="dossier-public-demo"]').exists()).toBe(false)
    expect((wrapper.get('[data-testid="dossier-start-track-btn"]').element as HTMLButtonElement).disabled).toBe(true)

    expect(renderedText).not.toContain(baselineSpecimen.passageReference)
    expect(renderedHtml).not.toContain(baselineSpecimen.passageReference)
    expect(renderedText).not.toContain(baselineSpecimen.passageExcerpt)
    expect(renderedHtml).not.toContain(baselineSpecimen.passageExcerpt)
    expect(renderedHtml).not.toContain(baselineDemo.prompt)
    for (const step of baselineSpecimen.hintSteps) {
      expect(renderedHtml).not.toContain(step.stepHeading)
      expect(renderedHtml).not.toContain(step.guidanceText)
    }

    // Switching to an unaffected track still renders its specimen and attributions normally
    await wrapper.get('[data-testid="prospectus-track-row-python-programming"]').trigger('click')
    await nextTick()
    expect(wrapper.get('[data-testid="dossier-title"]').text()).toBe('Python Programming')
    expect(wrapper.find('[data-testid="specimen-passage-excerpt"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="dossier-sources-list"]').exists()).toBe(true)
    expect((wrapper.get('[data-testid="dossier-start-track-btn"]').element as HTMLButtonElement).disabled).toBe(false)
  })

  it('handles resolved-denied signed-in users on /university without /app/learn dead-ends while keeping prospectus browsable (Invariant #4)', async () => {
    authState.ready.value = true
    authState.loggedIn.value = true
    authState.user.value = { id: 'usr_denied', name: 'Grace Hopper' }
    learnAccessState.checkingAccess.value = false
    learnAccessState.allowed.value = false

    const wrapper = await mountSuspended(UniversityPage)
    const router = wrapper.vm.$router
    const pushSpy = vi.spyOn(router, 'push').mockImplementation(routerPushSpy as never)

    // Accessible status notice rendered and topbar routes safely to /app (not /app/learn/*)
    const deniedNotice = wrapper.get('[data-testid="prospectus-access-denied-notice"]')
    expect(deniedNotice.attributes('role')).toBe('status')
    expect(deniedNotice.text()).toContain(PROSPECTUS_ACCESS_DENIED_NOTICE)

    const workspaceLink = wrapper.get('[data-testid="header-workspace-link"]')
    expect(workspaceLink.text()).toContain('Return to workspace')
    expect(workspaceLink.attributes('href')).toBe('/app')
    expect(wrapper.find('[data-testid="header-resume-desk-cta"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="hero-signed-in-shortcuts"]').exists()).toBe(false)

    // All /app/learn/* creation, track-enrollment, and pricing plan CTAs are disabled
    expect((wrapper.get('[data-testid="hero-primary-cta"]').element as HTMLButtonElement).disabled).toBe(true)
    expect((wrapper.get('[data-testid="dossier-start-track-btn"]').element as HTMLButtonElement).disabled).toBe(true)
    expect((wrapper.get('[data-testid="pricing-cta-free"]').element as HTMLButtonElement).disabled).toBe(true)
    expect((wrapper.get('[data-testid="pricing-cta-harness_pro"]').element as HTMLButtonElement).disabled).toBe(true)
    expect((wrapper.get('[data-testid="pricing-cta-studio"]').element as HTMLButtonElement).disabled).toBe(true)

    // Submitting form or clicking disabled CTAs never navigates to /app/learn/*
    await wrapper.get('[data-testid="prospectus-topic-form"]').trigger('submit')
    await wrapper.get('[data-testid="dossier-start-track-btn"]').trigger('click')
    await wrapper.get('[data-testid="pricing-cta-harness_pro"]').trigger('click')
    expect(pushSpy).not.toHaveBeenCalled()
    expect(wrapper.find('[data-testid="pricing-checkout-notice"]').exists()).toBe(false)

    // Public prospectus browsing (track switching, cadence toggles, billing switch) stays fully interactive
    await wrapper.get('[data-testid="prospectus-track-row-cs-foundations"]').trigger('click')
    await wrapper.get('[data-testid="billing-toggle-annual"]').trigger('click')
    await nextTick()
    expect(wrapper.get('[data-testid="dossier-title"]').text()).toBe('Computer Science Foundations')
    expect(wrapper.get('[data-testid="pricing-price-harness_pro"]').text()).toBe('$89')

    pushSpy.mockRestore()
  })

  it('pre-fills /app/learn/create outcome from sanitized ?topic= query as lowest-priority fallback', async () => {
    authState.ready.value = true
    authState.loggedIn.value = true
    authState.user.value = { id: 'usr_1', name: 'Ada Lovelace' }

    const OutcomeCanvasStub = {
      name: 'LearnV2OutcomeCanvas',
      props: ['draft'],
      template: '<div data-testid="outcome-canvas-stub">{{ draft.outcome }}</div>',
    }

    // 1. Signed-in folder-mode prefill with whitespace & >160-char truncation
    const longTopic = `  Bayesian Inference ${'Z'.repeat(200)}  `
    const folderWrapper = await mountSuspended(LearnCreatePage, {
      route: `/app/learn/create?folderId=folder_1&topic=${encodeURIComponent(longTopic)}`,
      global: {
        stubs: {
          LearnV2OutcomeCanvas: OutcomeCanvasStub,
          LearnOpenCheckNotice: { template: '<div />' },
        },
      },
    })
    const folderOutcomeText = folderWrapper.get('[data-testid="outcome-canvas-stub"]').text()
    expect(folderOutcomeText.startsWith('Bayesian Inference ZZZ')).toBe(true)
    expect(folderOutcomeText.length).toBe(160)
    folderWrapper.unmount()

    // 2. Signed-in Empty KB cold-start prefill receives ?topic= cleanly in the real EmptyKbCreateEntry input
    const emptyKbWrapper = await mountSuspended(LearnCreatePage, {
      route: '/app/learn/create?topic=Linear%20Algebra%20for%20Engineers%20%26%20ML',
      global: {
        stubs: {
          LearnV2OutcomeCanvas: OutcomeCanvasStub,
          LearnOpenCheckNotice: { template: '<div />' },
        },
      },
    })
    const emptyKbInput = emptyKbWrapper.find('[data-testid="empty-kb-topic-input"]')
    if (emptyKbInput.exists()) {
      expect((emptyKbInput.element as HTMLInputElement).value).toBe('Linear Algebra for Engineers & ML')
    }
    else {
      expect(emptyKbWrapper.get('[data-testid="outcome-canvas-stub"]').text()).toBe('Linear Algebra for Engineers & ML')
    }
    emptyKbWrapper.unmount()

    // 3. Saved mission outcome / void title takes strict precedence over ?topic=
    createMissionState.value = {
      currentBlueprint: { desiredOutcome: 'Saved Blueprint Outcome' },
      learningVoid: { title: 'Saved Void Title', status: 'draft', folderId: 'folder_1' },
    }
    const missionWrapper = await mountSuspended(LearnCreatePage, {
      route: '/app/learn/create?folderId=folder_1&topic=Ignored%20Query%20Topic',
      global: {
        stubs: {
          LearnV2OutcomeCanvas: OutcomeCanvasStub,
          LearnOpenCheckNotice: { template: '<div />' },
        },
      },
    })
    expect(missionWrapper.get('[data-testid="outcome-canvas-stub"]').text()).toBe('Saved Blueprint Outcome')
    missionWrapper.unmount()

    // 4. Absent ?topic= preserves empty string behavior
    createMissionState.value = null
    const absentWrapper = await mountSuspended(LearnCreatePage, {
      route: '/app/learn/create?folderId=folder_1',
      global: {
        stubs: {
          LearnV2OutcomeCanvas: OutcomeCanvasStub,
          LearnOpenCheckNotice: { template: '<div />' },
        },
      },
    })
    expect(absentWrapper.get('[data-testid="outcome-canvas-stub"]').text()).toBe('')
    absentWrapper.unmount()
  })

  it('wires billing-enabled reactive tier rendering, checkout POST + error recovery, billing portal POST, and revocation fallback to Explorer (B2)', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
    const redirectSpy = vi.fn()

    // 1. Default-off mode: clicking paid CTA shows calm rollout notice and NEVER calls checkout/portal fetch
    const offWrapper = await mountSuspended(UniversityProspectusShell, {
      props: {
        isSignedIn: true,
        checkingAccess: false,
        learnerLabel: 'M. Okafor',
        serverTracks: CLEAN_SERVER_TRACKS,
        withdrawalAuthorityStatus: 'resolved',
        billingEnabled: false,
        externalRedirect: redirectSpy,
      },
    })
    await offWrapper.get('[data-testid="pricing-cta-harness_pro"]').trigger('click')
    await nextTick()
    expect(offWrapper.find('[data-testid="pricing-checkout-notice"]').exists()).toBe(true)
    expect(offWrapper.find('[data-testid="pricing-manage-billing-btn"]').exists()).toBe(false)
    expect(fetchSpy).not.toHaveBeenCalled()
    offWrapper.unmount()

    // 2. Enabled mode on Free Explorer: checkingBilling disables paid CTAs cleanly
    const wrapper = await mountSuspended(UniversityProspectusShell, {
      props: {
        isSignedIn: true,
        checkingAccess: false,
        learnerLabel: 'M. Okafor',
        serverTracks: CLEAN_SERVER_TRACKS,
        withdrawalAuthorityStatus: 'resolved',
        billingEnabled: true,
        checkingBilling: true,
        billingEntitlement: {
          effectiveTier: 'free',
          isPaidActive: false,
          hasBillingProfile: false,
          billingInterval: null,
          cancelAtPeriodEnd: false,
          currentPeriodEndMs: null,
        },
        externalRedirect: redirectSpy,
      },
    })
    expect((wrapper.get('[data-testid="pricing-cta-harness_pro"]').element as HTMLButtonElement).disabled).toBe(true)
    expect((wrapper.get('[data-testid="pricing-cta-studio"]').element as HTMLButtonElement).disabled).toBe(true)

    // 3. Enabled mode settled on Free Explorer: checkout POST redirects to verified Stripe Checkout URL
    await wrapper.setProps({ checkingBilling: false })
    await nextTick()
    expect(wrapper.get('[data-testid="header-learner-pill"]').text()).toBe('M. Okafor · Explorer')

    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({
        enabled: true,
        checkoutUrl: 'https://checkout.stripe.com/c/pay/cs_live_pro_monthly',
      }), { status: 200, headers: { 'content-type': 'application/json' } }),
    )
    await wrapper.get('[data-testid="pricing-cta-harness_pro"]').trigger('click')
    await vi.waitFor(() => {
      expect(redirectSpy).toHaveBeenCalledWith('https://checkout.stripe.com/c/pay/cs_live_pro_monthly')
    })
    expect(fetchSpy).toHaveBeenCalledWith(
      '/api/learn/m3/billing/checkout',
      expect.objectContaining({
        method: 'POST',
        credentials: 'same-origin',
      }),
    )
    const sentBody = JSON.parse(String(fetchSpy.mock.calls[0]?.[1]?.body ?? '{}')) as Record<string, unknown>
    expect(sentBody).toMatchObject({ planTier: 'harness_pro', billingInterval: 'monthly' })

    // 4. Recoverable checkout error renders alert banner cleanly and can be dismissed
    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({ message: 'Stripe temporarily unavailable' }), {
        status: 503,
        headers: { 'content-type': 'application/json' },
      }),
    )
    await wrapper.get('[data-testid="pricing-cta-studio"]').trigger('click')
    await vi.waitFor(() => {
      expect(wrapper.find('[data-testid="pricing-billing-error"]').exists()).toBe(true)
    })
    expect(wrapper.get('[data-testid="pricing-billing-error"]').text()).toContain('Stripe temporarily unavailable')
    await wrapper.get('[data-testid="billing-error-dismiss"]').trigger('click')
    await nextTick()
    expect(wrapper.find('[data-testid="pricing-billing-error"]').exists()).toBe(false)

    // 5. Active paid tier (Harness Pro): reactive header pill, active plan bar, and Manage billing portal POST
    await wrapper.setProps({
      billingEntitlement: {
        effectiveTier: 'harness_pro',
        isPaidActive: true,
        hasBillingProfile: true,
        billingInterval: 'annual',
        cancelAtPeriodEnd: false,
        currentPeriodEndMs: 1_900_000_000_000,
      },
    })
    await nextTick()
    expect(wrapper.get('[data-testid="header-learner-pill"]').text()).toBe('M. Okafor · Harness Pro')
    expect(wrapper.get('[data-testid="pricing-active-plan-summary"]').text()).toContain('Current plan: Harness Pro')
    expect((wrapper.get('[data-testid="pricing-cta-harness_pro"]').element as HTMLButtonElement).disabled).toBe(true)
    expect(wrapper.get('[data-testid="pricing-cta-harness_pro"]').text()).toContain('Current plan · Harness Pro')

    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({
        enabled: true,
        portalUrl: 'https://billing.stripe.com/p/session/bps_test_portal_123',
      }), { status: 200, headers: { 'content-type': 'application/json' } }),
    )
    await wrapper.get('[data-testid="pricing-manage-billing-btn"]').trigger('click')
    await vi.waitFor(() => {
      expect(redirectSpy).toHaveBeenCalledWith('https://billing.stripe.com/p/session/bps_test_portal_123')
    })
    expect(fetchSpy).toHaveBeenLastCalledWith(
      '/api/learn/m3/billing/portal',
      expect.objectContaining({
        method: 'POST',
        credentials: 'same-origin',
      }),
    )

    // 6. Subscription revocation / expiry reactively reverts badge to Explorer & restores upgrade CTAs
    await wrapper.setProps({
      billingEntitlement: {
        effectiveTier: 'free',
        isPaidActive: false,
        hasBillingProfile: false,
        billingInterval: null,
        cancelAtPeriodEnd: false,
        currentPeriodEndMs: null,
      },
    })
    await nextTick()
    expect(wrapper.get('[data-testid="header-learner-pill"]').text()).toBe('M. Okafor · Explorer')
    expect(wrapper.find('[data-testid="pricing-active-plan-bar"]').exists()).toBe(false)
    expect((wrapper.get('[data-testid="pricing-cta-harness_pro"]').element as HTMLButtonElement).disabled).toBe(false)
    expect(wrapper.get('[data-testid="pricing-cta-harness_pro"]').text()).toContain('Upgrade to Harness Pro')
    expect((wrapper.get('[data-testid="pricing-cta-studio"]').element as HTMLButtonElement).disabled).toBe(false)

    wrapper.unmount()
    fetchSpy.mockRestore()
  })

  it('hydrates /app/learn/create?track=<slug> server-side, submits enrollInStarterTrack -> journey route, and handles withdrawal, quota, disabled, and invalid slug states (B4)', async () => {
    authState.ready.value = true
    authState.loggedIn.value = true
    authState.user.value = { id: 'usr_1', name: 'Ada Lovelace' }
    createAllowedState.value = true
    createCheckingState.value = false

    const OutcomeCanvasStub = {
      name: 'LearnV2OutcomeCanvas',
      props: ['draft'],
      template: '<div data-testid="outcome-canvas-stub">{{ draft.outcome }}</div>',
    }

    // 1. Valid ?track=linear-algebra hydrates server track preview & enrolls directly into journey route
    const wrapper = await mountSuspended(LearnCreatePage, {
      route: '/app/learn/create?track=linear-algebra',
      global: {
        stubs: {
          LearnV2OutcomeCanvas: OutcomeCanvasStub,
          LearnOpenCheckNotice: { template: '<div />' },
        },
      },
    })
    const router = wrapper.vm.$router
    const pushSpy = vi.spyOn(router, 'push').mockImplementation(routerPushSpy as never)

    expect(wrapper.find('[data-testid="starter-track-enrollment-card"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="starter-track-title"]').text()).toBe('Linear Algebra for Engineers & ML')
    expect(wrapper.find('[data-testid="starter-track-sources-list"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="starter-track-milestones-list"]').exists()).toBe(true)

    await wrapper.get('[data-testid="starter-track-enroll-btn"]').trigger('click')
    await vi.waitFor(() => {
      expect(enrollStarterTrackSpy).toHaveBeenCalledWith(expect.objectContaining({
        slug: 'linear-algebra',
        idempotencyKey: expect.stringMatching(/^starter-track:linear-algebra:/u),
      }))
    })
    expect(pushSpy).toHaveBeenCalledWith('/app/learn/void_starter_1?section=map')

    // 2. Quota denial surfaces recoverable quota alert with upgrade CTA
    enrollStarterTrackSpy.mockResolvedValueOnce({
      enabled: true,
      enrolled: false,
      reason: 'tier_subject_limit_reached',
      upgradeRequired: true,
      message: 'Active subject limit reached (2/2) for your current plan.',
    })
    await wrapper.get('[data-testid="starter-track-enroll-btn"]').trigger('click')
    await vi.waitFor(() => {
      expect(wrapper.find('[data-testid="starter-track-quota-alert"]').exists()).toBe(true)
    })
    expect(wrapper.find('[data-testid="starter-track-quota-upgrade-link"]').exists()).toBe(true)

    // 3. Pending live ingestion fails closed with recoverable retry & custom subject option, then retry succeeds cleanly (B4 / Invariant #4)
    enrollStarterTrackSpy.mockResolvedValueOnce({
      enabled: true,
      enrolled: false,
      code: 'starter_sources_pending_ingestion',
      reason: 'starter_sources_pending_ingestion',
      retryable: true,
      verifiedSourceCount: 0,
      pendingSourceCount: 1,
      message: 'Open-licensed source verification for Linear Algebra for Engineers & ML is still in progress. Retry enrollment shortly or start a custom subject plan now — no subject slot was used.',
    })
    pushSpy.mockClear()
    await wrapper.get('[data-testid="starter-track-enroll-btn"]').trigger('click')
    await vi.waitFor(() => {
      expect(wrapper.find('[data-testid="starter-track-pending-ingestion-notice"]').exists()).toBe(true)
    })
    expect(wrapper.get('[data-testid="starter-track-pending-ingestion-notice"]').attributes('role')).toBe('status')
    expect(wrapper.get('[data-testid="starter-track-pending-ingestion-notice"]').text()).toContain('no subject slot was used')
    expect(wrapper.find('[data-testid="starter-track-retry-enroll-btn"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="starter-track-pending-custom-btn"]').exists()).toBe(true)
    expect(pushSpy).not.toHaveBeenCalled()

    // Retrying after live source verification succeeds navigates directly to the enrolled workspace
    enrollStarterTrackSpy.mockResolvedValueOnce({
      enabled: true,
      enrolled: true,
      idempotentReplay: false,
      slug: 'linear-algebra',
      title: 'Linear Algebra for Engineers & ML',
      learningVoidId: 'void_starter_retry_ok',
      route: '/app/learn/void_starter_retry_ok?section=map',
    })
    await wrapper.get('[data-testid="starter-track-retry-enroll-btn"]').trigger('click')
    await vi.waitFor(() => {
      expect(pushSpy).toHaveBeenCalledWith('/app/learn/void_starter_retry_ok?section=map')
    })
    expect(wrapper.find('[data-testid="starter-track-pending-ingestion-notice"]').exists()).toBe(false)

    // 4. Disabled enrollment flag surfaces calm notice with custom subject fallback
    enrollStarterTrackSpy.mockResolvedValueOnce({
      enabled: false,
      reason: 'm3_starter_track_enrollment_disabled',
    })
    await wrapper.get('[data-testid="starter-track-enroll-btn"]').trigger('click')
    await vi.waitFor(() => {
      expect(wrapper.find('[data-testid="starter-track-disabled-notice"]').exists()).toBe(true)
    })
    pushSpy.mockRestore()
    wrapper.unmount()

    // 4b. Calibration page skips gap-only objectives and selects the first objective backed by non-gap evidence
    createMissionState.value = {
      learningVoid: { title: 'CS Foundations', status: 'calibration', folderId: 'folder_1' },
      calibration: { attempts: [] },
    }
    createObjectivesState.value = [
      {
        id: 'obj_gap_only',
        capability: 'Pending unverified capability that must be skipped',
        coverage: 'gap',
        sourceLinks: [{ coverage: 'gap', evidenceStatus: 'evidence_available' }],
      },
      {
        id: 'obj_verified_1',
        capability: 'Verified capability ready for cold calibration',
        coverage: 'strong',
        sourceLinks: [{ coverage: 'strong', evidenceStatus: 'evidence_available' }],
      },
    ]
    const calWrapper = await mountSuspended(LearnCalibrationPage, {
      route: '/app/learn/void_cs_1/calibration',
    })
    expect(calWrapper.text()).toContain('Verified capability ready for cold calibration')
    expect(calWrapper.text()).not.toContain('Pending unverified capability that must be skipped')
    calWrapper.unmount()
    createMissionState.value = null
    createObjectivesState.value = []

    // 4. Withdrawn starter track fails closed on /app/learn/create?track=... with enroll button disabled
    const linearTrack = FLAGSHIP_STARTER_TRACKS.find(track => track.slug === 'linear-algebra')!
    catalogQueryState.data.value = {
      tracks: buildServerProspectusTrackCatalog([linearTrack.sources[0]!.canonicalUrl]),
      checkedAt: 1_800_000_002_000,
    }
    const withdrawnWrapper = await mountSuspended(LearnCreatePage, {
      route: '/app/learn/create?track=linear-algebra',
      global: {
        stubs: {
          LearnV2OutcomeCanvas: OutcomeCanvasStub,
          LearnOpenCheckNotice: { template: '<div />' },
        },
      },
    })
    expect(withdrawnWrapper.find('[data-testid="starter-track-withdrawal-alert"]').exists()).toBe(true)
    expect((withdrawnWrapper.get('[data-testid="starter-track-enroll-btn"]').element as HTMLButtonElement).disabled).toBe(true)
    withdrawnWrapper.unmount()

    // 5. Invalid track slug renders calm invalid alert without querying
    const invalidWrapper = await mountSuspended(LearnCreatePage, {
      route: '/app/learn/create?track=INVALID_SLUG!!',
      global: {
        stubs: {
          LearnV2OutcomeCanvas: OutcomeCanvasStub,
          LearnOpenCheckNotice: { template: '<div />' },
        },
      },
    })
    expect(invalidWrapper.find('[data-testid="starter-track-invalid-alert"]').exists()).toBe(true)
    invalidWrapper.unmount()
  })

  it('P1 #3: routes active Harness Pro -> Studio upgrade through billing portal (never duplicate checkout) and cancels late redirects on unmount', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
    const redirectSpy = vi.fn()

    // 1. Active Harness Pro subscriber clicking Studio CTA routes strictly to /api/learn/m3/billing/portal
    const wrapper = await mountSuspended(UniversityProspectusShell, {
      props: {
        isSignedIn: true,
        checkingAccess: false,
        learnerLabel: 'M. Okafor',
        serverTracks: CLEAN_SERVER_TRACKS,
        withdrawalAuthorityStatus: 'resolved',
        billingEnabled: true,
        checkingBilling: false,
        billingEntitlement: {
          effectiveTier: 'harness_pro',
          isPaidActive: true,
          hasBillingProfile: true,
          billingInterval: 'monthly',
          cancelAtPeriodEnd: false,
          currentPeriodEndMs: 1_900_000_000_000,
        },
        externalRedirect: redirectSpy,
      },
    })

    const studioCta = wrapper.get('[data-testid="pricing-cta-studio"]')
    expect((studioCta.element as HTMLButtonElement).disabled).toBe(false)
    expect(studioCta.text()).toContain('Upgrade to Studio in billing portal')

    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({
        enabled: true,
        portalUrl: 'https://billing.stripe.com/p/session/bps_pro_to_studio_upgrade',
      }), { status: 200, headers: { 'content-type': 'application/json' } }),
    )
    await studioCta.trigger('click')
    await vi.waitFor(() => {
      expect(redirectSpy).toHaveBeenCalledWith('https://billing.stripe.com/p/session/bps_pro_to_studio_upgrade')
    })
    expect(fetchSpy).toHaveBeenCalledTimes(1)
    expect(fetchSpy).toHaveBeenCalledWith(
      '/api/learn/m3/billing/portal',
      expect.objectContaining({ method: 'POST', credentials: 'same-origin' }),
    )
    // Must NEVER hit /api/learn/m3/billing/checkout for an existing paid-active subscriber!
    expect(fetchSpy.mock.calls.some(call => call[0] === '/api/learn/m3/billing/checkout')).toBe(false)

    // 2. Unmounting while a portal/checkout request is in flight suppresses any late externalRedirect
    let resolveDeferred!: (response: Response) => void
    const deferredPromise = new Promise<Response>((resolve) => {
      resolveDeferred = resolve
    })
    fetchSpy.mockReturnValueOnce(deferredPromise)
    redirectSpy.mockClear()

    await studioCta.trigger('click')
    wrapper.unmount()

    resolveDeferred(new Response(JSON.stringify({
      enabled: true,
      portalUrl: 'https://billing.stripe.com/p/session/bps_late_after_unmount',
    }), { status: 200, headers: { 'content-type': 'application/json' } }))
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(redirectSpy).not.toHaveBeenCalled()

    fetchSpy.mockRestore()
  })

  it('P2 #6: exercises real useLearnDeepLinkQuery + CONVEX_INJECTION_KEY client watch subscriptions on /app/learn/create and /university (0 wasted subscriptions, clean disposal, clean error settling)', async () => {
    interface CapturedSub {
      fnName: string
      args: unknown
      onUpdate: (value: unknown) => void
      onError: (err: Error) => void
      unsubscribed: boolean
      unsubscribe: ReturnType<typeof vi.fn>
    }

    const createFakeConvexClient = () => {
      const subs: CapturedSub[] = []
      const onUpdate = vi.fn((
        queryRef: unknown,
        args: unknown,
        cb: (value: unknown) => void,
        errCb: (err: Error) => void,
      ) => {
        const entry: CapturedSub = {
          fnName: getFunctionName(queryRef as never),
          args,
          onUpdate: cb,
          onError: errCb,
          unsubscribed: false,
          unsubscribe: vi.fn(),
        }
        entry.unsubscribe.mockImplementation(() => {
          entry.unsubscribed = true
        })
        subs.push(entry)
        return entry.unsubscribe
      })
      return { client: { onUpdate }, subs, onUpdate }
    }

    const OutcomeCanvasStub = {
      name: 'LearnV2OutcomeCanvas',
      props: ['draft'],
      template: '<div data-testid="outcome-canvas-stub">{{ draft.outcome }}</div>',
    }

    // --- Part A: /app/learn/create ---
    authState.ready.value = true
    authState.loggedIn.value = true
    authState.user.value = { id: 'usr_p2_6', name: 'Ada Lovelace' }
    createAllowedState.value = true
    createCheckingState.value = false

    // 1. Ordinary /app/learn/create visit (no ?track=) -> ZERO subscriptions!
    const ordinaryConvex = createFakeConvexClient()
    const ordinaryWrapper = await mountSuspended(LearnCreatePage, {
      route: '/app/learn/create?folderId=folder_1',
      global: {
        provide: { [CONVEX_INJECTION_KEY as symbol]: ordinaryConvex.client },
        stubs: {
          LearnV2OutcomeCanvas: OutcomeCanvasStub,
          LearnOpenCheckNotice: { template: '<div />' },
        },
      },
    })
    expect(ordinaryConvex.onUpdate).not.toHaveBeenCalled()
    ordinaryWrapper.unmount()

    // 2. Denied learner even with valid ?track= -> ZERO subscriptions!
    createAllowedState.value = false
    const deniedConvex = createFakeConvexClient()
    const deniedWrapper = await mountSuspended(LearnCreatePage, {
      route: '/app/learn/create?track=linear-algebra',
      global: {
        provide: { [CONVEX_INJECTION_KEY as symbol]: deniedConvex.client },
        stubs: {
          LearnV2OutcomeCanvas: OutcomeCanvasStub,
          LearnOpenCheckNotice: { template: '<div />' },
        },
      },
    })
    expect(deniedConvex.onUpdate).not.toHaveBeenCalled()
    deniedWrapper.unmount()

    // 3. Allowed learner with valid ?track=linear-algebra -> subscribes once, pending settles cleanly on onError, disposes cleanly on unmount!
    createAllowedState.value = true
    const createConvex = createFakeConvexClient()
    const createWrapper = await mountSuspended(LearnCreatePage, {
      route: '/app/learn/create?track=linear-algebra',
      global: {
        provide: { [CONVEX_INJECTION_KEY as symbol]: createConvex.client },
        stubs: {
          LearnV2OutcomeCanvas: OutcomeCanvasStub,
          LearnOpenCheckNotice: { template: '<div />' },
        },
      },
    })
    expect(createConvex.subs).toHaveLength(1)
    expect(createConvex.subs[0]!.fnName).toBe('learnM3StarterTracks:getPublicStarterTrackCatalog')
    expect(createWrapper.find('[data-testid="starter-track-loading-status"]').exists()).toBe(true)

    // Query error settles pending -> unavailable alert immediately!
    createConvex.subs[0]!.onError(new Error('Catalog query transient failure'))
    await nextTick()
    expect(createWrapper.find('[data-testid="starter-track-loading-status"]').exists()).toBe(false)
    expect(createWrapper.find('[data-testid="starter-track-unavailable-alert"]').exists()).toBe(true)

    // Dropping access disposes the live subscription cleanly
    createAllowedState.value = false
    await nextTick()
    expect(createConvex.subs[0]!.unsubscribed).toBe(true)
    createWrapper.unmount()

    // --- Part B: /university ---
    billingFlags.enabled = true
    authState.ready.value = true
    authState.loggedIn.value = false
    authState.user.value = null
    learnAccessState.checkingAccess.value = false
    learnAccessState.allowed.value = false

    const uniConvex = createFakeConvexClient()
    const uniWrapper = await mountSuspended(UniversityPage, {
      global: {
        provide: { [CONVEX_INJECTION_KEY as symbol]: uniConvex.client },
      },
    })
    await nextTick()

    // Guest visitor: subscribes ONLY to public starter catalog; ZERO subscriptions to authenticated billing entitlement!
    const billingSubsForGuest = uniConvex.subs.filter(s => s.fnName === 'learnM3Billing:getEffectiveBillingEntitlement')
    const catalogSubs = uniConvex.subs.filter(s => s.fnName === 'learnM3StarterTracks:getPublicStarterTrackCatalog')
    expect(catalogSubs).toHaveLength(1)
    expect(billingSubsForGuest).toHaveLength(0)

    // Catalog error settles pending -> 'unavailable' (fail-closed)
    catalogSubs[0]!.onError(new Error('Public catalog offline'))
    await nextTick()
    expect(uniWrapper.get('[data-testid="specimen-authority-notice"]').attributes('role')).toBe('alert')
    expect(uniWrapper.get('[data-testid="specimen-authority-notice"]').text()).toContain(PROSPECTUS_AUTHORITY_UNAVAILABLE_NOTICE)

    // Catalog update restores resolved state
    catalogSubs[0]!.onUpdate({ tracks: CLEAN_SERVER_TRACKS, checkedAt: 1_800_000_005_000 })
    await nextTick()
    expect(uniWrapper.find('[data-testid="specimen-passage-excerpt"]').exists()).toBe(true)

    // Signed-in DENIED learner STILL creates ZERO billing subscriptions!
    authState.loggedIn.value = true
    authState.user.value = { id: 'usr_denied_p2_6', name: 'Grace Hopper' }
    learnAccessState.allowed.value = false
    await nextTick()
    expect(uniConvex.subs.filter(s => s.fnName === 'learnM3Billing:getEffectiveBillingEntitlement')).toHaveLength(0)

    // Signed-in ALLOWED learner subscribes once to billing entitlement; pending locks CTAs until resolved or errored!
    learnAccessState.allowed.value = true
    await nextTick()
    const billingSubs = uniConvex.subs.filter(s => s.fnName === 'learnM3Billing:getEffectiveBillingEntitlement')
    expect(billingSubs).toHaveLength(1)
    expect((uniWrapper.get('[data-testid="pricing-cta-harness_pro"]').element as HTMLButtonElement).disabled).toBe(true)

    // Billing query failure settles checkingBilling -> false (no infinite spinner/lock!)
    billingSubs[0]!.onError(new Error('Billing query unavailable'))
    await nextTick()
    expect((uniWrapper.get('[data-testid="pricing-cta-harness_pro"]').element as HTMLButtonElement).disabled).toBe(false)

    // Billing query update hydrates Harness Pro tier
    billingSubs[0]!.onUpdate({
      enabled: true,
      hasBillingProfile: true,
      entitlement: {
        effectiveTier: 'harness_pro',
        isPaidActive: true,
        billingInterval: 'monthly',
        cancelAtPeriodEnd: false,
      },
      subscriptionSummary: { currentPeriodEndMs: 1_900_000_000_000 },
    })
    await nextTick()
    expect(uniWrapper.get('[data-testid="header-learner-pill"]').text()).toBe('Grace Hopper · Harness Pro')

    // Access drop disposes billing subscription cleanly; unmount disposes catalog subscription cleanly
    learnAccessState.allowed.value = false
    await nextTick()
    expect(billingSubs[0]!.unsubscribed).toBe(true)

    uniWrapper.unmount()
    expect(catalogSubs[0]!.unsubscribed).toBe(true)
  })
})
