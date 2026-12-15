import { nextTick, ref } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import { M3_BILLING_PLAN_CATALOG, MAX_PORTFOLIO_SUBJECTS } from '~~/shared/learn-m3-billing'
import {
  FLAGSHIP_STARTER_TRACKS,
  STARTER_TRACK_FLAGSHIP_SLUGS,
  scanStarterTrackStandard20,
} from '~~/shared/learn-m3-starter-tracks'
import UniversityProspectusShell from '~/components/learn/prospectus/UniversityProspectusShell.vue'
import UniversityPage from '~/pages/university.vue'
import {
  findForbiddenProspectusNcMatches,
  findForbiddenProspectusScopeMatches,
} from '~/utils/learn-m3-prospectus'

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

mockNuxtImport('useUserSession', () => () => authState)
mockNuxtImport('useLearnV2Access', () => () => learnAccessState)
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
  })

  afterEach(() => {
    document.body.innerHTML = ''
  })

  it('renders all 10 commercially cleared starter tracks, 3 pricing tiers, and zero Void Lab / NC / Standard #20 leakage', async () => {
    const wrapper = await mountSuspended(UniversityProspectusShell, {
      props: {
        isSignedIn: false,
        checkingAccess: false,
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

    // Exact 10 starter tracks rendered from shared/learn-m3-starter-tracks.ts
    const trackRows = wrapper.findAll('[data-testid^="prospectus-track-row-"]')
    expect(trackRows).toHaveLength(10)
    for (const slug of STARTER_TRACK_FLAGSHIP_SLUGS) {
      expect(wrapper.find(`[data-testid="prospectus-track-row-${slug}"]`).exists()).toBe(true)
    }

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

  it('switches Monthly <-> Annual pricing accurately and preserves keyboard focus across toggles', async () => {
    const wrapper = await mountSuspended(UniversityProspectusShell, {
      attachTo: document.body,
      props: {
        isSignedIn: false,
        checkingAccess: false,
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

  it('routes guests cleanly to /login with redirect=/app/learn/create and swaps CTAs cleanly for signed-in learners', async () => {
    const guestWrapper = await mountSuspended(UniversityProspectusShell, {
      props: {
        isSignedIn: false,
        checkingAccess: false,
      },
    })

    expect(guestWrapper.find('[data-testid="header-signin-link"]').exists()).toBe(true)
    expect(guestWrapper.find('[data-testid="header-guest-start-cta"]').exists()).toBe(true)
    expect(guestWrapper.find('[data-testid="header-resume-desk-cta"]').exists()).toBe(false)

    await guestWrapper.get('[data-testid="prospectus-topic-input"]').setValue('  Distributed   Consensus  ')
    await guestWrapper.get('[data-testid="prospectus-topic-form"]').trigger('submit')

    expect(guestWrapper.emitted('navigate')?.[0]).toEqual([
      {
        path: '/login',
        query: {
          redirect: '/app/learn/create',
          topic: 'Distributed Consensus',
        },
      },
    ])

    await guestWrapper.get('[data-testid="dossier-start-track-btn"]').trigger('click')
    expect(guestWrapper.emitted('navigate')?.[1]).toEqual([
      {
        path: '/login',
        query: {
          redirect: '/app/learn/create',
          topic: 'Linear Algebra for Engineers & ML',
          track: 'linear-algebra',
        },
      },
    ])

    // Signed-in learner parity: zero duplicate sign-up/sign-in prompts, direct desk resume + honest checkout notice
    const signedInWrapper = await mountSuspended(UniversityProspectusShell, {
      props: {
        isSignedIn: true,
        checkingAccess: false,
        learnerLabel: 'M. Okafor',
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

    await signedInWrapper.get('[data-testid="header-resume-desk-cta"]').trigger('click')
    expect(signedInWrapper.emitted('navigate')?.[1]).toEqual([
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

  it('suppresses withdrawn starter tracks fail-closed in the dossier UI (G-01)', async () => {
    const csTrack = FLAGSHIP_STARTER_TRACKS.find(track => track.slug === 'cs-foundations')!
    const withdrawnUrl = csTrack.sources[0]!.canonicalUrl

    const wrapper = await mountSuspended(UniversityProspectusShell, {
      props: {
        isSignedIn: false,
        checkingAccess: false,
        initialTrackSlug: 'cs-foundations',
        withdrawnCanonicalUrls: [withdrawnUrl],
      },
    })

    expect(wrapper.find('[data-testid="dossier-withdrawal-alert"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="dossier-public-demo"]').exists()).toBe(false)
    expect((wrapper.get('[data-testid="dossier-start-track-btn"]').element as HTMLButtonElement).disabled).toBe(true)
    expect(wrapper.get('[data-testid="dossier-start-track-btn"]').text()).toContain('Temporarily paused')
  })

  it('handles worst-case unbreakable input, control-char input, omitted optional props, and rapid clicks cleanly', async () => {
    const wrapper = await mountSuspended(UniversityProspectusShell, {
      props: {
        isSignedIn: false,
        checkingAccess: false,
      },
    })

    // Control-chars-only input surfaces inline error without navigating
    await wrapper.get('[data-testid="prospectus-topic-input"]').setValue('\u202E\u200B\u0007')
    await wrapper.get('[data-testid="prospectus-topic-form"]').trigger('submit')
    await nextTick()
    expect(wrapper.find('[data-testid="prospectus-topic-error"]').exists()).toBe(true)
    expect(wrapper.emitted('navigate')).toBeUndefined()

    // Long unbreakable stress topic is sanitized & truncated to <= 200 chars
    const stressTopic = `DistributedConsensusAlgorithmsAndByzantineFaultTolerance_${'X'.repeat(300)}`
    await wrapper.get('[data-testid="prospectus-topic-input"]').setValue(stressTopic)
    await wrapper.get('[data-testid="prospectus-topic-form"]').trigger('submit')
    const navCall = wrapper.emitted('navigate')?.[0]?.[0] as { path: string, query?: Record<string, string> }
    expect(navCall.path).toBe('/login')
    expect(navCall.query?.topic?.length).toBeLessThanOrEqual(200)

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
      query: {
        redirect: '/app/learn/create',
        topic: 'SQL & Relational Data Modeling',
      },
    })

    // 3. Signed-in with Learn V2 access still checking -> CTAs stay disabled until confirmed
    authState.loggedIn.value = true
    authState.user.value = { id: 'usr_1', name: 'Ada Lovelace' }
    learnAccessState.checkingAccess.value = true
    await nextTick()
    expect((wrapper.get('[data-testid="hero-primary-cta"]').element as HTMLButtonElement).disabled).toBe(true)

    // 4. Signed-in access confirmed -> swaps cleanly to signed-in learner desk CTAs
    learnAccessState.checkingAccess.value = false
    learnAccessState.allowed.value = true
    await nextTick()
    expect(wrapper.get('[data-testid="header-learner-pill"]').text()).toBe('Ada Lovelace · Explorer')
    expect((wrapper.get('[data-testid="hero-primary-cta"]').element as HTMLButtonElement).disabled).toBe(false)

    // 5. Theme toggle wires directly to useAppTheme().toggleTheme
    await wrapper.get('[data-testid="prospectus-theme-toggle"]').trigger('click')
    expect(themeState.toggleTheme).toHaveBeenCalledTimes(1)

    pushSpy.mockRestore()
  })
})
