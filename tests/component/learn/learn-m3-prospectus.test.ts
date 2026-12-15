import { describe, expect, it } from 'vitest'
import {
  M3_BILLING_PLAN_CATALOG,
  MAX_PORTFOLIO_SUBJECTS,
} from '~~/shared/learn-m3-billing'
import {
  FLAGSHIP_STARTER_TRACKS,
  STARTER_TRACK_ALLOWED_LICENSE_IDS,
  STARTER_TRACK_FLAGSHIP_SLUGS,
  scanStarterTrackStandard20,
} from '~~/shared/learn-m3-starter-tracks'
import {
  MAX_PROSPECTUS_TOPIC_LENGTH,
  PROSPECTUS_AUTHORITY_PENDING_NOTICE,
  PROSPECTUS_AUTHORITY_STATEMENT,
  PROSPECTUS_AUTHORITY_UNAVAILABLE_NOTICE,
  PROSPECTUS_CADENCE_OPTIONS,
  PROSPECTUS_FAQ_ITEMS,
  PROSPECTUS_HARNESS_LANES,
  PROSPECTUS_MAX_TOPIC_LENGTH,
  PROSPECTUS_MODALITIES,
  PROSPECTUS_STARTER_TRACKS,
  assertProspectusStaticDataInvariants,
  buildProspectusPlanRoute,
  buildProspectusPricingTiers,
  buildProspectusTopicRoute,
  buildProspectusTrackCatalog,
  computeAnnualSavingsDollars,
  findForbiddenProspectusNcMatches,
  findForbiddenProspectusScopeMatches,
  formatCatalogNumber,
  formatLearnerDisplayLabel,
  formatPriceDollars,
  formatWeeklyCadence,
  getMaxAnnualSavingsDollars,
  getProspectusTrackBySlug,
  normalizeProspectusTopic,
} from '~/utils/learn-m3-prospectus'

describe('learn-m3-prospectus pure catalog & guardrail helpers', () => {
  it('loads all 10 commercially cleared flagship starter tracks directly from shared/learn-m3-starter-tracks.ts', () => {
    expect(PROSPECTUS_STARTER_TRACKS).toHaveLength(10)
    expect(PROSPECTUS_STARTER_TRACKS.map(t => t.preview.slug)).toEqual([...STARTER_TRACK_FLAGSHIP_SLUGS])
    expect(PROSPECTUS_STARTER_TRACKS.map(t => t.catalogNumber)).toEqual([
      '01', '02', '03', '04', '05', '06', '07', '08', '09', '10',
    ])

    const allowedLicenses = new Set<string>(STARTER_TRACK_ALLOWED_LICENSE_IDS)
    for (const track of PROSPECTUS_STARTER_TRACKS) {
      expect(track.preview.sourceAttributionBadges.length).toBeGreaterThan(0)
      expect(track.uniqueLicenseIds.length).toBeGreaterThan(0)
      for (const licenseId of track.uniqueLicenseIds) {
        expect(allowedLicenses.has(licenseId)).toBe(true)
      }
      expect(track.preview.cadence.minimumDayMinutes).toBe(15)
      expect(track.totalObjectives).toBeGreaterThanOrEqual(6)
    }
  })

  it('derives all 3 pricing tiers directly from M3_BILLING_PLAN_CATALOG and MAX_PORTFOLIO_SUBJECTS = 64', () => {
    const monthly = buildProspectusPricingTiers('monthly', false)
    const annual = buildProspectusPricingTiers('annual', true)

    expect(monthly.map(t => t.plan.tier)).toEqual(['free', 'harness_pro', 'studio'])
    expect(monthly.map(t => t.priceDisplay)).toEqual(['$0', '$10', '$22'])
    expect(monthly.map(t => t.periodDisplay)).toEqual(['', '/mo', '/mo'])

    expect(annual.map(t => t.priceDisplay)).toEqual(['$0', '$89', '$199'])
    expect(annual.map(t => t.periodDisplay)).toEqual(['', '/yr', '/yr'])
    expect(annual[0]!.isCurrentFreeDefault).toBe(true)
    expect(annual[1]!.isCurrentFreeDefault).toBe(false)

    expect(computeAnnualSavingsDollars(M3_BILLING_PLAN_CATALOG.free)).toBe(0)
    expect(computeAnnualSavingsDollars(M3_BILLING_PLAN_CATALOG.harness_pro)).toBe(31)
    expect(computeAnnualSavingsDollars(M3_BILLING_PLAN_CATALOG.studio)).toBe(65)
    expect(getMaxAnnualSavingsDollars()).toBe(65)

    expect(MAX_PORTFOLIO_SUBJECTS).toBe(64)
    expect(monthly[1]!.plan.features.some(f => f.includes('64-subject portfolio ceiling'))).toBe(true)
    expect(monthly.map(t => t.plan.dailyHostedTutorTurns)).toEqual([25, 150, 300])
  })

  it('enforces Option 1 truthfulness, commercial OER purity, and Learn Standard #20 isolation across all static data', () => {
    expect(() => assertProspectusStaticDataInvariants()).not.toThrow()

    const fullStaticSurface = {
      cadence: PROSPECTUS_CADENCE_OPTIONS,
      modalities: PROSPECTUS_MODALITIES,
      lanes: PROSPECTUS_HARNESS_LANES,
      authority: PROSPECTUS_AUTHORITY_STATEMENT,
      faq: PROSPECTUS_FAQ_ITEMS,
      tracks: PROSPECTUS_STARTER_TRACKS,
      monthly: buildProspectusPricingTiers('monthly', false),
      annual: buildProspectusPricingTiers('annual', true),
    }

    expect(findForbiddenProspectusScopeMatches(fullStaticSurface)).toEqual([])
    expect(findForbiddenProspectusNcMatches(fullStaticSurface)).toEqual([])
    expect(scanStarterTrackStandard20(fullStaticSurface)).toEqual({ ok: true, violations: [] })

    for (const track of PROSPECTUS_STARTER_TRACKS) {
      expect(track.specimen).not.toBeNull()
      expect(track.specimen!.disjointFromScoredAssessments).toBe(true)
      expect(track.specimen!.awardsMastery).toBe(false)
      expect(track.specimen!.hintSteps).toHaveLength(4)
      expect(track.specimen!.hintSteps.map(s => s.levelCode)).toEqual(['H1', 'H2', 'H3', 'H4'])
      expect(scanStarterTrackStandard20(track.specimen)).toEqual({ ok: true, violations: [] })
    }
  })

  it('detects deferred Void Lab and disallowed NC license strings fail-closed', () => {
    expect(findForbiddenProspectusScopeMatches('Includes Tier 3 Sandboxed Void Lab at sandbox.budds.app')).toEqual([
      'Void Lab',
      'sandbox.budds.app',
      'Tier 3 sandboxed',
    ])
    expect(findForbiddenProspectusNcMatches('Licensed under CC BY-NC-SA 4.0 from MIT OCW and OpenStax')).toEqual([
      'CC BY-NC',
      'MIT OCW',
      'OpenStax',
    ])
  })

  it('fails closed immediately when a starter track source canonical URL is withdrawn (G-01)', () => {
    const linearAlgebra = FLAGSHIP_STARTER_TRACKS.find(track => track.slug === 'linear-algebra')!
    const withdrawnUrl = linearAlgebra.sources[0]!.canonicalUrl

    const catalog = buildProspectusTrackCatalog([withdrawnUrl])
    const withdrawnCard = getProspectusTrackBySlug('linear-algebra', catalog)
    const untouchedCard = getProspectusTrackBySlug('python-programming', catalog)

    expect(withdrawnCard.preview.availability).toBe('source_withdrawn_suppressed')
    expect(withdrawnCard.preview.enrollmentAllowed).toBe(false)
    expect(withdrawnCard.preview.publicDemonstration).toBeNull()
    expect(withdrawnCard.preview.sourceAttributionBadges).toEqual([])
    expect(withdrawnCard.verificationBadgeLabel).toBe('Source withdrawn')
    expect(withdrawnCard.specimen).toBeNull()

    expect(untouchedCard.preview.availability).toBe('available')
    expect(untouchedCard.preview.enrollmentAllowed).toBe(true)
    expect(untouchedCard.preview.publicDemonstration).not.toBeNull()
    expect(untouchedCard.specimen).not.toBeNull()

    // Unresolved authority ('pending' & 'unavailable') fails closed across all 10 tracks
    for (const [status, expectedNotice] of [
      ['pending', PROSPECTUS_AUTHORITY_PENDING_NOTICE],
      ['unavailable', PROSPECTUS_AUTHORITY_UNAVAILABLE_NOTICE],
    ] as const) {
      const unresolvedCatalog = buildProspectusTrackCatalog(undefined, status)
      expect(unresolvedCatalog).toHaveLength(10)
      for (const card of unresolvedCatalog) {
        expect(card.specimen).toBeNull()
        expect(card.preview.sourceAttributionBadges).toEqual([])
        expect(card.preview.publicDemonstration).toBeNull()
        expect(card.preview.enrollmentAllowed).toBe(false)
        expect(card.preview.suppressionNotice).toBe(expectedNotice)
      }
    }
  })

  it('sanitizes worst-case topic inputs with 160-char create-page alignment and generates strict internal guest vs signed-in routes', () => {
    expect(MAX_PROSPECTUS_TOPIC_LENGTH).toBe(160)
    expect(PROSPECTUS_MAX_TOPIC_LENGTH).toBe(160)
    const hostile = `  \u202E\u0000Distributed\n\tConsensus   ${'A'.repeat(300)}  `
    const normalized = normalizeProspectusTopic(hostile)
    expect(normalized.length).toBe(160)
    expect(normalized.length).toBe(MAX_PROSPECTUS_TOPIC_LENGTH)
    expect(normalized.startsWith('Distributed Consensus ')).toBe(true)
    expect(/[\p{Cc}\p{Cf}]/u.test(normalized)).toBe(false)

    // Exact 160-character topic survives without silent truncation
    const exact160 = `Linear Algebra ${'B'.repeat(145)}`
    expect(exact160.length).toBe(160)
    expect(normalizeProspectusTopic(exact160)).toBe(exact160)
    expect(buildProspectusTopicRoute({
      isSignedIn: true,
      topic: exact160,
    })).toEqual({
      path: '/app/learn/create',
      query: { topic: exact160 },
    })

    // Signed-out routes stay clean /login without rejected redirect or dropped params
    expect(buildProspectusTopicRoute({
      isSignedIn: false,
      topic: 'Linear Algebra',
      trackSlug: 'linear-algebra',
    })).toEqual({
      path: '/login',
    })

    // Signed-in topic handoff sends only the live consumed topic param (drops dead track param)
    expect(buildProspectusTopicRoute({
      isSignedIn: true,
      topic: 'Linear Algebra',
      trackSlug: 'linear-algebra',
    })).toEqual({
      path: '/app/learn/create',
      query: {
        topic: 'Linear Algebra',
      },
    })

    expect(buildProspectusTopicRoute({
      isSignedIn: true,
      topic: '   ',
      trackSlug: 'linear-algebra',
    })).toEqual({
      path: '/app/learn/create',
    })

    expect(buildProspectusPlanRoute({
      isSignedIn: false,
      tier: 'harness_pro',
      interval: 'annual',
    })).toEqual({
      path: '/login',
    })

    expect(buildProspectusPlanRoute({
      isSignedIn: false,
      tier: 'free',
      interval: 'monthly',
    })).toEqual({
      path: '/login',
    })

    expect(buildProspectusPlanRoute({
      isSignedIn: true,
      tier: 'harness_pro',
      interval: 'annual',
    })).toEqual({
      path: '/app/learn',
    })

    expect(buildProspectusPlanRoute({
      isSignedIn: true,
      tier: 'free',
      interval: 'monthly',
    })).toEqual({
      path: '/app/learn',
    })
  })

  it('formats cadence, prices, catalog indices, and learner labels cleanly', () => {
    expect(formatCatalogNumber(1)).toBe('01')
    expect(formatCatalogNumber(10)).toBe('10')
    expect(formatWeeklyCadence(240, 8)).toBe('4 hrs/wk · 8 weeks')
    expect(formatWeeklyCadence(150, 5)).toBe('2.5 hrs/wk · 5 weeks')
    expect(formatWeeklyCadence(180, 1)).toBe('3 hrs/wk · 1 week')
    expect(formatPriceDollars(0)).toBe('$0')
    expect(formatPriceDollars(1000)).toBe('$10')
    expect(formatPriceDollars(8900)).toBe('$89')
    expect(formatLearnerDisplayLabel({ name: '  Ada Lovelace  ' })).toBe('Ada Lovelace')
    expect(formatLearnerDisplayLabel({ name: '', email: 'ada@example.edu' })).toBe('ada@example.edu')
    expect(formatLearnerDisplayLabel(null)).toBe('Signed-in learner')
  })
})
