// @vitest-environment node
/// <reference types="vite/client" />
import { convexTest } from 'convex-test'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { LEARN_PHASE_G_STORAGE_VERSION } from '../shared/learn-phase-g-capabilities'
import {
  FLAGSHIP_STARTER_TRACKS,
  STARTER_TRACK_FLAGSHIP_SLUGS,
  scanStarterTrackStandard20,
  type FlagshipStarterTrackSlug,
} from '../shared/learn-m3-starter-tracks'
import { api } from './_generated/api'
import {
  assertServerProspectusCatalogInvariants,
  buildServerProspectusTrackCatalog,
  getServerTrackSpecimen,
} from './lib/learnM3StarterTrackProspectus'
import {
  sourceRepresentationRightsKey,
  sourceRightsKey,
  withdrawObservedPublicAccess,
} from './lib/learnPhaseGSourceAuthority'
import schema from './schema'

const modules = import.meta.glob(['./**/*.ts', '!./**/*.test.ts'])
const BASE_TIME = Date.UTC(2026, 11, 15, 10, 0, 0)

function buildProhibitedSharedSourceRow(canonicalKey: string, now: number) {
  return {
    storageVersion: LEARN_PHASE_G_STORAGE_VERSION,
    canonicalUrl: canonicalKey,
    normalizedPathKey: 'authority',
    publicLocator: '',
    title: '',
    attribution: '',
    rightsStatus: 'prohibited' as const,
    rightsProvenance: 'robots_denied' as const,
    rightsWithdrawnAt: now,
    rightsRevision: 1,
    observationVersion: 1,
    contentHash: '',
    contentType: 'text/html' as const,
    verifiedExcerpt: '',
    topicTokens: [],
    searchText: '',
    verifiedAt: now,
    expiresAt: Number.MAX_SAFE_INTEGER,
  }
}

function assertWithdrawnTrackRedactedInSerializedPayload(
  serialized: string,
  slug: FlagshipStarterTrackSlug,
  withdrawnCanonicalUrl: string,
  suppressedCard?: unknown,
) {
  const track = FLAGSHIP_STARTER_TRACKS.find(item => item.slug === slug)!
  const specimen = getServerTrackSpecimen(slug)

  expect(serialized).not.toContain(specimen.passageExcerpt)
  expect(serialized).not.toContain(specimen.passageReference)
  for (const step of specimen.hintSteps) {
    expect(serialized).not.toContain(step.guidanceText)
  }
  expect(serialized).not.toContain(track.publicDemonstration.prompt)
  expect(serialized).not.toContain(track.publicDemonstration.guidedPreviewNote)
  expect(serialized).not.toContain(withdrawnCanonicalUrl)
  const withdrawnSource = track.sources.find(source => source.canonicalUrl === withdrawnCanonicalUrl)!
  expect(serialized).not.toContain(withdrawnSource.attribution)
  expect(serialized).not.toContain(withdrawnSource.title)
  expect(serialized).not.toContain(withdrawnSource.creator)

  if (suppressedCard !== undefined) {
    const serializedCard = JSON.stringify(suppressedCard)
    expect(serializedCard).not.toContain(track.summary)
    for (const source of track.sources) {
      expect(serializedCard).not.toContain(source.sourceAlias)
      expect(serializedCard).not.toContain(source.title)
      expect(serializedCard).not.toContain(source.creator)
      expect(serializedCard).not.toContain(source.publisher)
      expect(serializedCard).not.toContain(source.attribution)
      expect(serializedCard).not.toContain(source.canonicalUrl)
      expect(serializedCard).not.toContain(source.publicLocator)
    }
  }
}

describe('learnM3StarterTracks.getPublicStarterTrackCatalog', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  test('returns all 10 permitted tracks in a clean state with exact allowlisted keys, specimens, and zero user or #20 data', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(BASE_TIME)
    const t = convexTest(schema, modules)

    expect(() => assertServerProspectusCatalogInvariants()).not.toThrow()

    // Seed unrelated private user data to confirm zero user-private leakage.
    await t.run(async (ctx) => {
      await ctx.db.insert('users', {
        tokenIdentifier: 'https://auth.example.com|private-learner',
        name: 'Private Learner',
        email: 'private@example.edu',
      })
    })

    const result = await t.query(api.learnM3StarterTracks.getPublicStarterTrackCatalog, {})

    expect(Object.keys(result).sort()).toEqual(['checkedAt', 'tracks'])
    expect(result.checkedAt).toBe(BASE_TIME)
    expect(result.tracks).toHaveLength(10)
    expect(result.tracks.map(item => item.preview.slug)).toEqual([...STARTER_TRACK_FLAGSHIP_SLUGS])

    for (const card of result.tracks) {
      expect(card.preview.availability).toBe('available')
      expect(card.preview.enrollmentAllowed).toBe(true)
      expect(card.preview.withdrawnSourceCount).toBe(0)
      expect(card.preview.sourceAttributionBadges.length).toBeGreaterThan(0)
      expect(card.preview.publicDemonstration).not.toBeNull()
      expect(card.specimen).not.toBeNull()
      expect(card.specimen!.hintSteps).toHaveLength(4)
    }

    expect(scanStarterTrackStandard20(result)).toEqual({ ok: true, violations: [] })
    const serialized = JSON.stringify(result)
    expect(serialized).not.toContain('private-learner')
    expect(serialized).not.toContain('private@example.edu')
  })

  test('suppresses path-level prohibited canonical authority rows server-side with ZERO leaked passages, hints, URLs, attributions, or demos', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(BASE_TIME)
    const t = convexTest(schema, modules)

    const csTrack = FLAGSHIP_STARTER_TRACKS.find(track => track.slug === 'cs-foundations')!
    const targetUrl = csTrack.sources[0]!.canonicalUrl
    const pathKey = await sourceRightsKey(targetUrl)
    expect(pathKey).toBeTruthy()

    await t.run(async (ctx) => {
      await ctx.db.insert('phaseGSharedPublicSources', buildProhibitedSharedSourceRow(pathKey!, BASE_TIME))
    })

    const result = await t.query(api.learnM3StarterTracks.getPublicStarterTrackCatalog, {})
    const csCard = result.tracks.find(item => item.preview.slug === 'cs-foundations')!
    const pythonCard = result.tracks.find(item => item.preview.slug === 'python-programming')!

    expect(result.checkedAt).toBe(BASE_TIME)
    expect(csCard.preview.availability).toBe('source_withdrawn_suppressed')
    expect(csCard.preview.enrollmentAllowed).toBe(false)
    expect(csCard.preview.withdrawnSourceCount).toBeGreaterThan(0)
    expect(csCard.preview.suppressionNotice).toBeTruthy()
    expect(csCard.preview.sourceAttributionBadges).toEqual([])
    expect(csCard.preview.publicDemonstration).toBeNull()
    expect(csCard.specimen).toBeNull()
    expect(csCard.verificationBadgeLabel).toBe('Source withdrawn')

    expect(pythonCard.preview.availability).toBe('available')
    expect(pythonCard.preview.enrollmentAllowed).toBe(true)
    expect(pythonCard.specimen).not.toBeNull()
    expect(pythonCard.preview.publicDemonstration).not.toBeNull()

    const serialized = JSON.stringify(result)
    assertWithdrawnTrackRedactedInSerializedPayload(serialized, 'cs-foundations', targetUrl, csCard)
    expect(scanStarterTrackStandard20(result)).toEqual({ ok: true, violations: [] })
  })

  test('suppresses representation-level prohibited canonical authority rows server-side with ZERO leaked content', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(BASE_TIME)
    const t = convexTest(schema, modules)

    const linearTrack = FLAGSHIP_STARTER_TRACKS.find(track => track.slug === 'linear-algebra')!
    const targetUrl = linearTrack.sources[0]!.canonicalUrl
    const reprKey = await sourceRepresentationRightsKey(targetUrl)
    expect(reprKey).toBeTruthy()

    await t.run(async (ctx) => {
      await ctx.db.insert('phaseGSharedPublicSources', buildProhibitedSharedSourceRow(reprKey!, BASE_TIME))
    })

    const result = await t.query(api.learnM3StarterTracks.getPublicStarterTrackCatalog, {})
    const linearCard = result.tracks.find(item => item.preview.slug === 'linear-algebra')!

    expect(linearCard.preview.availability).toBe('source_withdrawn_suppressed')
    expect(linearCard.preview.enrollmentAllowed).toBe(false)
    expect(linearCard.preview.withdrawnSourceCount).toBeGreaterThan(0)
    expect(linearCard.preview.sourceAttributionBadges).toEqual([])
    expect(linearCard.preview.publicDemonstration).toBeNull()
    expect(linearCard.specimen).toBeNull()

    const serialized = JSON.stringify(result)
    assertWithdrawnTrackRedactedInSerializedPayload(serialized, 'linear-algebra', targetUrl, linearCard)
  })

  test('reflects live withdrawObservedPublicAccess tombstones deterministically (including multi-source tracks) and ignores unrelated URLs', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(BASE_TIME)
    const t = convexTest(schema, modules)

    const statsTrack = FLAGSHIP_STARTER_TRACKS.find(track => track.slug === 'introductory-statistics')!
    const distTrack = FLAGSHIP_STARTER_TRACKS.find(track => track.slug === 'distributed-systems-design')!
    const statsUrl = statsTrack.sources[0]!.canonicalUrl
    // Withdraw the second (unique to distributed-systems-design) source on a 2-source track.
    const distUrl = distTrack.sources[1]!.canonicalUrl

    await t.run(async (ctx) => {
      await withdrawObservedPublicAccess(ctx, {
        urls: [statsUrl, distUrl, 'https://unrelated-external-site.example.org/notes'],
        reason: 'robots_denied',
        now: BASE_TIME,
      })
    })

    const result = await t.query(api.learnM3StarterTracks.getPublicStarterTrackCatalog, {})
    const statsCard = result.tracks.find(item => item.preview.slug === 'introductory-statistics')!
    const distCard = result.tracks.find(item => item.preview.slug === 'distributed-systems-design')!
    const sqlCard = result.tracks.find(item => item.preview.slug === 'sql-data-modeling')!

    expect(statsCard.preview.availability).toBe('source_withdrawn_suppressed')
    expect(statsCard.preview.sourceAttributionBadges).toEqual([])
    expect(statsCard.preview.publicDemonstration).toBeNull()
    expect(statsCard.specimen).toBeNull()

    expect(distCard.preview.availability).toBe('source_withdrawn_suppressed')
    expect(distCard.preview.sourceAttributionBadges).toEqual([])
    expect(distCard.preview.publicDemonstration).toBeNull()
    expect(distCard.specimen).toBeNull()

    expect(sqlCard.preview.availability).toBe('available')
    expect(sqlCard.specimen).not.toBeNull()
    expect(result.checkedAt).toBe(BASE_TIME)

    const serialized = JSON.stringify(result)
    expect(serialized).not.toContain('https://unrelated-external-site.example.org/notes')
    assertWithdrawnTrackRedactedInSerializedPayload(serialized, 'introductory-statistics', statsUrl, statsCard)
    assertWithdrawnTrackRedactedInSerializedPayload(serialized, 'distributed-systems-design', distUrl, distCard)
    expect(scanStarterTrackStandard20(result)).toEqual({ ok: true, violations: [] })
  })

  test('redacts source titles, creators, publishers, aliases, and summaries across every single flagship track when suppressed', () => {
    for (const track of FLAGSHIP_STARTER_TRACKS) {
      for (const source of track.sources) {
        const catalog = buildServerProspectusTrackCatalog([source.canonicalUrl])
        const suppressedCard = catalog.find(item => item.preview.slug === track.slug)!

        expect(suppressedCard.preview.availability).toBe('source_withdrawn_suppressed')
        expect(suppressedCard.preview.enrollmentAllowed).toBe(false)
        expect(suppressedCard.preview.sourceAttributionBadges).toEqual([])
        expect(suppressedCard.preview.publicDemonstration).toBeNull()
        expect(suppressedCard.specimen).toBeNull()
        for (const milestone of suppressedCard.preview.syllabusOutline) {
          for (const objective of milestone.objectives) {
            expect(objective.sourceAliases).toEqual([])
            expect(objective.evidenceStatus).toBe('source_withdrawn_suppressed')
          }
        }

        const serializedCard = JSON.stringify(suppressedCard)
        assertWithdrawnTrackRedactedInSerializedPayload(
          serializedCard,
          track.slug as FlagshipStarterTrackSlug,
          source.canonicalUrl,
          suppressedCard,
        )
      }
    }
  })
})
