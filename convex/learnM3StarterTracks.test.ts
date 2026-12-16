// @vitest-environment node
/// <reference types="vite/client" />
import { convexTest } from 'convex-test'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { deriveCanonicalRightsUrl } from '../shared/learn-phase-g-discovery'
import { LEARN_PHASE_G_STORAGE_VERSION } from '../shared/learn-phase-g-capabilities'
import { LEARN_MEASUREMENT_CAPABILITIES } from '../shared/learn-v2-measurement-storage-manifest'
import { LEARN_M3_STARTER_TRACK_POLICY_VERSION } from '../shared/learn-m3-capabilities'
import {
  FLAGSHIP_STARTER_TRACKS,
  STARTER_TRACK_FLAGSHIP_SLUGS,
  scanStarterTrackStandard20,
  type FlagshipStarterTrackSlug,
} from '../shared/learn-m3-starter-tracks'
import { api, internal } from './_generated/api'
import type { Id } from './_generated/dataModel'
import {
  assertServerProspectusCatalogInvariants,
  buildServerProspectusTrackCatalog,
  getServerTrackSpecimen,
} from './lib/learnM3StarterTrackProspectus'
import {
  commitVerifiedPublicAccess,
  sourceRepresentationRightsKey,
  sourceRightsKey,
  withdrawObservedPublicAccess,
} from './lib/learnPhaseGSourceAuthority'
import { encodeM3ExternalId } from './learnM3McpTools'
import {
  LEARN_TEACHING_CONTRACTS,
  LEARN_TEACHING_EXECUTION_REF_VERSION,
  LEARN_TEACHING_MEMBERSHIP_VERSION,
} from './lib/learnV2TeachingEpochContract'
import {
  M1_CLOSED_BETA_TEACHING_EPOCH_DIGEST,
  M1_CLOSED_BETA_TEACHING_EPOCH_ID,
} from './lib/learnV2TeachingEpochRegistry'
import schema from './schema'

const starterTrackTestFlags = vi.hoisted(() => ({
  enrollmentEnabled: false,
  billingEnabled: false,
  tutorEnabled: false,
  remoteMcpEnabled: false,
}))

vi.mock('../shared/learn-m2-capabilities', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../shared/learn-m2-capabilities')>()
  return {
    ...actual,
    get HAS_M2_DAILY_LOOP_CAPABILITIES() { return starterTrackTestFlags.tutorEnabled },
    get LEARN_M2_CAPABILITIES() {
      return {
        ...actual.LEARN_M2_CAPABILITIES,
        inSessionTutor: starterTrackTestFlags.tutorEnabled,
      }
    },
    get LEARN_M2_DAILY_LOOP_CAPABILITIES() {
      return {
        ...actual.LEARN_M2_DAILY_LOOP_CAPABILITIES,
        inSessionTutor: starterTrackTestFlags.tutorEnabled,
      }
    },
  }
})

vi.mock('../shared/learn-m3-capabilities', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../shared/learn-m3-capabilities')>()
  return {
    ...actual,
    get HAS_M3_STARTER_TRACK_CAPABILITIES() { return starterTrackTestFlags.enrollmentEnabled },
    get LEARN_M3_STARTER_TRACK_CAPABILITIES() {
      return { starterTrackEnrollment: starterTrackTestFlags.enrollmentEnabled }
    },
    isLearnM3StarterTrackEnrollmentEnabled: () => starterTrackTestFlags.enrollmentEnabled,
    get HAS_M3_HARNESS_CAPABILITIES() { return starterTrackTestFlags.remoteMcpEnabled },
    get LEARN_M3_HARNESS_CAPABILITIES() {
      return {
        ...actual.LEARN_M3_HARNESS_CAPABILITIES,
        remoteMcp: starterTrackTestFlags.remoteMcpEnabled,
      }
    },
    isLearnM3RemoteMcpEnabled: () => starterTrackTestFlags.remoteMcpEnabled,
  }
})

vi.mock('../shared/learn-m3-billing-capabilities', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../shared/learn-m3-billing-capabilities')>()
  return {
    ...actual,
    get HAS_M3_BILLING_CAPABILITIES() { return starterTrackTestFlags.billingEnabled },
    get LEARN_M3_BILLING_CAPABILITIES() {
      return {
        billingVault: starterTrackTestFlags.billingEnabled,
        stripeCheckout: starterTrackTestFlags.billingEnabled,
        stripeWebhooks: starterTrackTestFlags.billingEnabled,
      }
    },
    isLearnM3BillingEnabled: () => starterTrackTestFlags.billingEnabled,
    isLearnM3StripeCheckoutEnabled: () => starterTrackTestFlags.billingEnabled,
    isLearnM3StripeWebhooksEnabled: () => starterTrackTestFlags.billingEnabled,
  }
})

vi.mock('../server/utils/ai-gateway', () => ({
  classifyAiGatewayFailure: vi.fn(() => 'definitive_failure'),
  isKnownAiGatewayFailure: vi.fn(() => true),
  generateCompletion: vi.fn(async () => ({
    id: 'starter-calibration-provider-1',
    model: 'mock-calibration',
    choices: [{
      message: {
        content: JSON.stringify({
          criterionResults: [{ key: 'correct', awarded: true, rationale: 'Supported by the pinned open-licensed evidence.' }],
        }),
      },
    }],
  })),
}))

const modules = import.meta.glob(['./**/*.ts', '!./**/*.test.ts'])
const BASE_TIME = Date.UTC(2026, 11, 15, 10, 0, 0)

async function seedVerifiedStarterSource(
  t: ReturnType<typeof convexTest>,
  source: typeof FLAGSHIP_STARTER_TRACKS[number]['sources'][number],
  options: { digest: string, excerpt: string, now?: number },
) {
  const now = options.now ?? BASE_TIME
  await t.run(async (ctx) => {
    const committed = await commitVerifiedPublicAccess(ctx, {
      submitted: source.canonicalUrl,
      fetched: source.canonicalUrl,
      hash: options.digest,
      rightsProvenance: 'link_license',
      license: source.licenseId,
      licenseUrl: source.licenseUrl,
      rightsPolicyVersion: 'budds.oer-commercial-rights.v1',
      now,
      mode: 'admit',
    })
    if (committed.kind !== 'ok') throw new Error(`Expected canonical admit, got ${committed.kind}`)
    const canonicalCacheUrl = deriveCanonicalRightsUrl(source.canonicalUrl)
    if (!canonicalCacheUrl) throw new Error(`Invalid canonical URL: ${source.canonicalUrl}`)
    await ctx.db.insert('phaseGSharedPublicSources', {
      storageVersion: LEARN_PHASE_G_STORAGE_VERSION,
      canonicalUrl: canonicalCacheUrl,
      normalizedPathKey: committed.targetPathEntry.key,
      publicLocator: source.publicLocator,
      title: source.title,
      publisher: source.publisher,
      attribution: source.attribution,
      license: source.licenseId,
      licenseUrl: source.licenseUrl,
      rightsStatus: 'permitted',
      rightsProvenance: 'link_license',
      rightsRevision: committed.primaryRightsRevision,
      rightsMetadataHash: committed.rightsMetadataHash,
      rightsGrants: committed.grants.map(({ key, revision, pathOnly }) => ({
        key,
        revision,
        ...(pathOnly ? { pathOnly } : {}),
      })),
      contentHash: options.digest,
      contentType: 'text/html',
      verifiedExcerpt: options.excerpt,
      topicTokens: ['starter', 'oer'],
      searchText: `${source.title} ${source.publisher}`,
      verifiedAt: now,
      expiresAt: now + 7 * 24 * 60 * 60 * 1000,
    })
  })
}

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

const STARTER_LEARNER = {
  tokenIdentifier: 'https://auth.example.com|starter_track_learner_a',
  name: 'Ada Starter',
  email: 'ada.starter@example.edu',
}

async function seedStarterLearner(
  t: ReturnType<typeof convexTest>,
  options: { entitled?: boolean, tombstoned?: boolean } = {},
): Promise<Id<'users'>> {
  return await t.run(async (ctx) => {
    const userId = await ctx.db.insert('users', {
      tokenIdentifier: STARTER_LEARNER.tokenIdentifier,
      name: STARTER_LEARNER.name,
      email: STARTER_LEARNER.email,
      ...(options.entitled !== false ? { learnV2Entitlement: { enabled: true, updatedAt: BASE_TIME } } : {}),
    })
    if (options.tombstoned) {
      await ctx.db.insert('accountDeletionJobs', {
        userId: STARTER_LEARNER.tokenIdentifier,
        status: 'active',
        phase: 'learnV2',
        startedAt: BASE_TIME,
        updatedAt: BASE_TIME,
      })
    }
    return userId
  })
}

describe('learnM3StarterTracks.enrollInStarterTrack (B4 server-side enrollment)', () => {
  beforeEach(() => {
    vi.stubEnv('LEARN_V2_ENABLED', 'true')
    starterTrackTestFlags.enrollmentEnabled = true
    starterTrackTestFlags.billingEnabled = false
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllEnvs()
    starterTrackTestFlags.enrollmentEnabled = false
    starterTrackTestFlags.billingEnabled = false
    starterTrackTestFlags.tutorEnabled = false
    starterTrackTestFlags.remoteMcpEnabled = false
  })

  test('short-circuits fail-closed with ZERO DB writes when starterTrackEnrollment capability is false', async () => {
    starterTrackTestFlags.enrollmentEnabled = false
    const t = convexTest(schema, modules)
    await seedStarterLearner(t)
    const asLearner = t.withIdentity(STARTER_LEARNER)

    const result = await asLearner.mutation(api.learnM3StarterTracks.enrollInStarterTrack, {
      slug: 'linear-algebra',
    })
    expect(result).toEqual({
      enabled: false,
      policyVersion: LEARN_M3_STARTER_TRACK_POLICY_VERSION,
      reason: 'm3_starter_track_enrollment_disabled',
    })

    const voids = await t.run(ctx => ctx.db.query('learningVoids').collect())
    const folders = await t.run(ctx => ctx.db.query('folders').collect())
    expect(voids).toHaveLength(0)
    expect(folders).toHaveLength(0)
  })

  test('enforces authentication, Learn V2 access, non-tombstoned owner, and unknown slug rejection with ZERO DB writes', async () => {
    const t = convexTest(schema, modules)

    // Anonymous caller rejected
    await expect(
      t.mutation(api.learnM3StarterTracks.enrollInStarterTrack, { slug: 'linear-algebra' }),
    ).rejects.toThrow(/Authentication|Learn V2/i)

    // Unentitled learner rejected
    await seedStarterLearner(t, { entitled: false })
    const asUnentitled = t.withIdentity(STARTER_LEARNER)
    await expect(
      asUnentitled.mutation(api.learnM3StarterTracks.enrollInStarterTrack, { slug: 'linear-algebra' }),
    ).rejects.toThrow(/Learn V2 access denied/i)

    // Tombstoned learner rejected
    const tTomb = convexTest(schema, modules)
    await seedStarterLearner(tTomb, { entitled: true, tombstoned: true })
    await expect(
      tTomb.withIdentity(STARTER_LEARNER).mutation(api.learnM3StarterTracks.enrollInStarterTrack, { slug: 'linear-algebra' }),
    ).rejects.toThrow(/Account deletion|Learn V2 access denied/i)

    // Entitled learner with unknown or malformed slug fails closed with ZERO DB writes
    const tEnt = convexTest(schema, modules)
    await seedStarterLearner(tEnt)
    const asEnt = tEnt.withIdentity(STARTER_LEARNER)

    expect(await asEnt.mutation(api.learnM3StarterTracks.enrollInStarterTrack, {
      slug: 'nonexistent-track',
    })).toMatchObject({
      enabled: true,
      enrolled: false,
      reason: 'unknown_starter_track',
    })
    expect(await asEnt.mutation(api.learnM3StarterTracks.enrollInStarterTrack, {
      slug: '../etc/passwd',
    })).toMatchObject({
      enabled: true,
      enrolled: false,
      reason: 'unknown_starter_track',
    })
    expect(await tEnt.run(ctx => ctx.db.query('learningVoids').collect())).toHaveLength(0)
  })

  test('fails closed with ZERO DB writes when any track source is canonically withdrawn (path, representation, or withdrawObservedPublicAccess)', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(BASE_TIME)
    const t = convexTest(schema, modules)
    await seedStarterLearner(t)
    const asLearner = t.withIdentity(STARTER_LEARNER)

    const csTrack = FLAGSHIP_STARTER_TRACKS.find(track => track.slug === 'cs-foundations')!
    const linearTrack = FLAGSHIP_STARTER_TRACKS.find(track => track.slug === 'linear-algebra')!
    const distTrack = FLAGSHIP_STARTER_TRACKS.find(track => track.slug === 'distributed-systems-design')!

    const csPathKey = await sourceRightsKey(csTrack.sources[0]!.canonicalUrl)
    const linearReprKey = await sourceRepresentationRightsKey(linearTrack.sources[0]!.canonicalUrl)

    await t.run(async (ctx) => {
      await ctx.db.insert('phaseGSharedPublicSources', buildProhibitedSharedSourceRow(csPathKey!, BASE_TIME))
      await ctx.db.insert('phaseGSharedPublicSources', buildProhibitedSharedSourceRow(linearReprKey!, BASE_TIME))
      await withdrawObservedPublicAccess(ctx, {
        urls: [distTrack.sources[1]!.canonicalUrl],
        reason: 'robots_denied',
        now: BASE_TIME,
      })
    })

    for (const withdrawnSlug of ['cs-foundations', 'linear-algebra', 'distributed-systems-design']) {
      const outcome = await asLearner.mutation(api.learnM3StarterTracks.enrollInStarterTrack, {
        slug: withdrawnSlug,
      })
      expect(outcome, withdrawnSlug).toMatchObject({
        enabled: true,
        enrolled: false,
        reason: 'source_withdrawn_suppressed',
        slug: withdrawnSlug,
      })
    }

    expect(await t.run(ctx => ctx.db.query('learningVoids').collect())).toHaveLength(0)
    expect(await t.run(ctx => ctx.db.query('folders').collect())).toHaveLength(0)
    expect(await t.run(ctx => ctx.db.query('learnSourceSnapshots').collect())).toHaveLength(0)
  })

  test('fails closed with explicit retry and ZERO DB writes / ZERO quota consumption on cold enrollment (empty live cache or < 3 calibratable capabilities), then succeeds on retry once verified (B4 / Invariant #4)', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(BASE_TIME)
    starterTrackTestFlags.billingEnabled = true
    const t = convexTest(schema, modules)
    const ownerId = await seedStarterLearner(t)
    const asLearner = t.withIdentity(STARTER_LEARNER)

    // 1. Cold enrollment with empty phaseGSharedPublicSources fails closed with ZERO DB writes
    const coldLinear = await asLearner.mutation(api.learnM3StarterTracks.enrollInStarterTrack, {
      slug: 'linear-algebra',
      idempotencyKey: 'cold-retry-linear-001',
    })
    expect(coldLinear).toMatchObject({
      enabled: true,
      enrolled: false,
      policyVersion: LEARN_M3_STARTER_TRACK_POLICY_VERSION,
      code: 'starter_sources_pending_ingestion',
      reason: 'starter_sources_pending_ingestion',
      retryable: true,
      slug: 'linear-algebra',
      verifiedSourceCount: 0,
      pendingSourceCount: 1,
      calibratableObjectiveCount: 0,
    })

    // ZERO DB writes and ZERO Free-tier quota consumed
    expect(await t.run(ctx => ctx.db.query('learningVoids').collect())).toHaveLength(0)
    expect(await t.run(ctx => ctx.db.query('folders').collect())).toHaveLength(0)
    expect(await t.run(ctx => ctx.db.query('learnSourceSnapshots').collect())).toHaveLength(0)
    expect(await t.run(ctx => ctx.db.query('learnLifecycleReceipts').collect())).toHaveLength(0)
    expect(await t.run(ctx => ctx.db.query('learnSubjectPortfolioProfiles').collect())).toHaveLength(0)
    expect((await t.run(ctx => ctx.db.get(ownerId)))?.hasM2DailyLoopRecords).toBeUndefined()

    // 2. Under-covered partial cache (< 3 calibratable objectives on a 2-source track) also fails closed with ZERO DB writes
    const distTrack = FLAGSHIP_STARTER_TRACKS.find(item => item.slug === 'distributed-systems-design')!
    await seedVerifiedStarterSource(t, distTrack.sources[1]!, {
      digest: '12'.repeat(32),
      excerpt: 'Deterministic message-passing rounds require symmetry breaking via unique node identifiers.',
    })
    const underCovered = await asLearner.mutation(api.learnM3StarterTracks.enrollInStarterTrack, {
      slug: 'distributed-systems-design',
      idempotencyKey: 'cold-under-covered-dist-001',
    })
    expect(underCovered).toMatchObject({
      enabled: true,
      enrolled: false,
      code: 'starter_sources_pending_ingestion',
      reason: 'starter_sources_pending_ingestion',
      retryable: true,
      slug: 'distributed-systems-design',
      verifiedSourceCount: 1,
      pendingSourceCount: 1,
      calibratableObjectiveCount: 2,
      minimumCalibrationObjectives: 3,
    })
    expect(await t.run(ctx => ctx.db.query('learningVoids').collect())).toHaveLength(0)

    // 3. Once live canonical source is verified, retrying with the SAME idempotency key succeeds cleanly
    const linearTrack = FLAGSHIP_STARTER_TRACKS.find(item => item.slug === 'linear-algebra')!
    await seedVerifiedStarterSource(t, linearTrack.sources[0]!, {
      digest: '34'.repeat(32),
      excerpt: 'Gaussian elimination reduces linear systems to reduced row echelon form to inspect span and rank.',
    })
    const retried = await asLearner.mutation(api.learnM3StarterTracks.enrollInStarterTrack, {
      slug: 'linear-algebra',
      idempotencyKey: 'cold-retry-linear-001',
    })
    expect(retried).toMatchObject({
      enabled: true,
      enrolled: true,
      idempotentReplay: false,
      slug: 'linear-algebra',
      verifiedSourceCount: 1,
      pendingSourceCount: 0,
      masteryAuthorityReady: true,
    })
    expect(await t.run(ctx => ctx.db.query('learningVoids').collect())).toHaveLength(1)
  })

  test('materializes verified + co-present pending starter track end-to-end through REAL acceptBlueprintMap -> REAL submitCalibrationAttempt -> REAL completeCalibration, and keeps withdrawn source identity redacted AFTER live withdrawal, invalidateSharedPublicSourceRights sweep, AND scheduled purge (B4 / Invariant #2 + #4)', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(BASE_TIME)
    vi.stubEnv('LEARN_V2_CALIBRATION_MODEL', 'mock-calibration')
    const t = convexTest(schema, modules)
    const ownerId = await seedStarterLearner(t)
    const asLearner = t.withIdentity(STARTER_LEARNER)

    // Seed verified live canonical cache for source[0] of `cs-foundations` (covers 5 >= 3 objectives),
    // leaving source[1] uncached (`pending_live_ingestion`, non-T0) to prove mixed partial verification!
    const track = FLAGSHIP_STARTER_TRACKS.find(item => item.slug === 'cs-foundations')!
    const verifiedSource = track.sources[0]!
    const pendingSource = track.sources[1]!
    const expectedObjectiveCount = track.objectives.length

    await seedVerifiedStarterSource(t, verifiedSource, {
      digest: '56'.repeat(32),
      excerpt: 'Mathematical induction proves universal statements over integers via a base case and inductive step.',
    })

    const enrolled = await asLearner.mutation(api.learnM3StarterTracks.enrollInStarterTrack, {
      slug: 'cs-foundations',
      idempotencyKey: 'enroll-cs-foundations-001',
    })

    expect(enrolled).toMatchObject({
      enabled: true,
      enrolled: true,
      idempotentReplay: false,
      slug: 'cs-foundations',
      title: track.title,
      milestoneCount: track.milestones.length,
      objectiveCount: expectedObjectiveCount,
      sourceCount: track.sources.length,
      verifiedSourceCount: 1,
      pendingSourceCount: 1,
      masteryAuthorityReady: false,
      prerequisiteEdgeCount: track.prerequisiteEdges.length,
    })
    if (!('enrolled' in enrolled) || !enrolled.enrolled) throw new Error('Expected enrollment to succeed')
    expect(enrolled.route).toBe(`/app/learn/${String(enrolled.learningVoidId)}?section=map`)

    // Atomic M2 owner deletion marker stamped (G-05)
    const ownerDoc = await t.run(ctx => ctx.db.get(ownerId))
    expect(ownerDoc?.hasM2DailyLoopRecords).toBe(true)

    // Idempotent replay returns exact same void with zero duplicate rows
    const replay = await asLearner.mutation(api.learnM3StarterTracks.enrollInStarterTrack, {
      slug: 'cs-foundations',
      idempotencyKey: 'enroll-cs-foundations-001',
    })
    expect(replay).toMatchObject({
      enabled: true,
      enrolled: true,
      idempotentReplay: true,
      learningVoidId: enrolled.learningVoidId,
      route: enrolled.route,
    })
    expect(await t.run(ctx => ctx.db.query('learningVoids').collect())).toHaveLength(1)

    // Conflicting slug on same idempotencyKey rejects
    await expect(
      asLearner.mutation(api.learnM3StarterTracks.enrollInStarterTrack, {
        slug: 'python-programming',
        idempotencyKey: 'enroll-cs-foundations-001',
      }),
    ).rejects.toThrow(/Idempotency key was already used/i)

    // Verified end-to-end through real registered Learn V2 journey projections:
    // verified source is `user_accepted`/`permitted`, co-present pending source stays strictly non-T0 `candidate`/`unknown`.
    const mission = await asLearner.query(api.learnV2Journey.getMission, {
      learningVoidId: enrolled.learningVoidId,
    })
    expect(mission).not.toBeNull()
    expect(mission!.learningVoid.title).toBe(track.title)
    expect(mission!.learningVoid.status).toBe('map_review')
    expect(mission!.nextAction).toBe('map_review')
    expect(mission!.map?.milestones).toHaveLength(track.milestones.length)
    expect(mission!.map?.objectives).toHaveLength(expectedObjectiveCount)
    expect(mission!.sources.counts.accepted).toBe(1)
    expect(mission!.sources.counts.pending).toBe(1)
    const missionVerifiedItem = mission!.sources.items.find(item => item.status === 'user_accepted')
    const missionPendingItem = mission!.sources.items.find(item => item.status === 'candidate')
    expect(missionVerifiedItem).toMatchObject({
      status: 'user_accepted',
      effectiveStatus: 'user_accepted',
      rightsStatus: 'permitted',
      conflictStatus: 'clear',
    })
    expect(missionVerifiedItem?.excerpt?.text).toContain('Mathematical induction')
    expect(missionPendingItem).toMatchObject({
      status: 'candidate',
      effectiveStatus: 'candidate',
      rightsStatus: 'unknown',
      conflictStatus: null,
      excerpt: null,
    })
    expect(scanStarterTrackStandard20(mission)).toEqual({ ok: true, violations: [] })

    const hub = await asLearner.query(api.learnV2Journey.listHub, {})
    expect(hub.items.some(item => item._id === enrolled.learningVoidId)).toBe(true)

    // 1. REAL acceptBlueprintMap transitions void cleanly to `calibration` (no manual DB patching!)
    const accepted = await asLearner.mutation(api.learnV2MapCalibration.acceptBlueprintMap, {
      blueprintRevisionId: enrolled.blueprintRevisionId!,
      expectedVoidRevision: 1,
      expectedRecordRevision: 1,
      idempotencyKey: 'accept-starter-map-001',
    })
    expect(accepted.status).toBe('accepted')
    expect(accepted.recordRevision).toBe(2)

    const missionAfterAccept = await asLearner.query(api.learnV2Journey.getMission, {
      learningVoidId: enrolled.learningVoidId,
    })
    expect(missionAfterAccept!.learningVoid.status).toBe('calibration')
    expect(missionAfterAccept!.learningVoid.revision).toBe(2)

    // 2. REAL learnV2MapCalibration.submitCalibrationAttempt:
    //    - Gap-only objective (backed ONLY by pending source[1]) fails closed with `Calibration evidence is unavailable`
    //    - 3 verified objectives (backed by verified source[0]) score and record cleanly -> completeCalibration -> `plan_review`!
    const mapObjectives = missionAfterAccept!.map!.objectives
    const verifiedObjectives = mapObjectives.filter(obj =>
      obj.coverage !== 'gap' && obj.sourceLinks.some(link => link.coverage !== 'gap'),
    )
    const gapOnlyObjective = mapObjectives.find(obj => obj.coverage === 'gap')
    expect(verifiedObjectives.length).toBeGreaterThanOrEqual(3)
    expect(gapOnlyObjective).toBeDefined()

    await expect(
      asLearner.action(api.learnV2MapCalibration.submitCalibrationAttempt, {
        blueprintRevisionId: enrolled.blueprintRevisionId!,
        objectiveId: gapOnlyObjective!._id,
        expectedBlueprintRecordRevision: accepted.recordRevision,
        expectedVoidRevision: 2,
        response: 'Attempting calibration on a gap-only pending source objective.',
        confidence: 3,
        idempotencyKey: 'starter-cal-gap-fail-001',
      }),
    ).rejects.toThrow(/Calibration evidence is unavailable/i)

    for (let index = 0; index < 3; index++) {
      const targetObjective = verifiedObjectives[index]!
      const scored = await asLearner.action(api.learnV2MapCalibration.submitCalibrationAttempt, {
        blueprintRevisionId: enrolled.blueprintRevisionId!,
        objectiveId: targetObjective._id,
        expectedBlueprintRecordRevision: accepted.recordRevision,
        expectedVoidRevision: 2,
        response: `Cold calibration response for ${targetObjective.title}.`,
        confidence: 4,
        idempotencyKey: `starter-cal-verified-00${index + 1}`,
      })
      expect(scored).toMatchObject({
        result: 'provisionally_known',
        replayed: false,
      })
    }

    const completedCalibration = await asLearner.mutation(api.learnV2MapCalibration.completeCalibration, {
      blueprintRevisionId: enrolled.blueprintRevisionId!,
      expectedBlueprintRecordRevision: accepted.recordRevision,
      expectedVoidRevision: 2,
      idempotencyKey: 'starter-cal-complete-001',
    })
    expect(completedCalibration).toMatchObject({
      _id: enrolled.learningVoidId,
      status: 'plan_review',
      revision: 3,
    })

    // 3. Blocker 1 P1 regression: live withdrawal + ACTUAL invalidateSharedPublicSourceRights sweep + scheduled purge
    //    MUST keep withdrawn source title, publisher, and domain completely redacted across BOTH getMission AND listSourceReview!
    const withdrawnVerifiedHost = new URL(verifiedSource.canonicalUrl).hostname.toLowerCase()
    const assertVerifiedSourceRedactedEverywhere = async (stageLabel: string) => {
      const m = await asLearner.query(api.learnV2Journey.getMission, {
        learningVoidId: enrolled.learningVoidId,
      })
      const mItem = m?.sources.items.find(item => item._id === missionVerifiedItem!._id)
      expect(mItem, `${stageLabel} getMission item`).toBeDefined()
      expect(m!.sources.counts.accepted, `${stageLabel} accepted count`).toBe(0)
      expect(m!.sources.counts.unavailable, `${stageLabel} unavailable count`).toBeGreaterThanOrEqual(1)
      expect(mItem?.effectiveStatus, `${stageLabel} getMission effectiveStatus`).toBe('unavailable')
      expect(mItem?.publicLocator, `${stageLabel} getMission publicLocator`).toBeNull()
      expect(mItem?.title, `${stageLabel} getMission title`).toBeNull()
      expect(mItem?.excerpt, `${stageLabel} getMission excerpt`).toBeNull()
      expect(mItem?.rightsStatus, `${stageLabel} getMission rightsStatus`).toBe('prohibited')
      const serializedMissionItem = JSON.stringify(mItem)
      expect(serializedMissionItem, `${stageLabel} getMission no title`).not.toContain(verifiedSource.title)
      expect(serializedMissionItem, `${stageLabel} getMission no publisher`).not.toContain(verifiedSource.publisher)
      expect(serializedMissionItem, `${stageLabel} getMission no host`).not.toContain(withdrawnVerifiedHost)

      const review = await asLearner.query(api.learnV2Sources.listSourceReview, {
        blueprintRevisionId: enrolled.blueprintRevisionId!,
        paginationOpts: { numItems: 10, cursor: null },
      })
      const rItem = review.page.find(item => item._id === missionVerifiedItem!._id)
      expect(rItem, `${stageLabel} listSourceReview item`).toBeDefined()
      expect(rItem?.identity.title, `${stageLabel} listSourceReview title`).toBeNull()
      expect(rItem?.identity.publisherDomain, `${stageLabel} listSourceReview domain`).toBeNull()
      expect(rItem?.publicLocator, `${stageLabel} listSourceReview locator`).toBeUndefined()
      expect(rItem?.excerpt, `${stageLabel} listSourceReview excerpt`).toBeNull()
      expect(rItem?.retrieval.status, `${stageLabel} listSourceReview retrieval`).toBe('unavailable')
      expect(rItem?.rights.status, `${stageLabel} listSourceReview rights`).toBe('prohibited')
      expect(rItem?.rights.access, `${stageLabel} listSourceReview access`).toBe('evidence_unavailable')
      const serializedReviewItem = JSON.stringify(rItem)
      expect(serializedReviewItem, `${stageLabel} listSourceReview no title`).not.toContain(verifiedSource.title)
      expect(serializedReviewItem, `${stageLabel} listSourceReview no publisher`).not.toContain(verifiedSource.publisher)
      expect(serializedReviewItem, `${stageLabel} listSourceReview no host`).not.toContain(withdrawnVerifiedHost)
    }

    // Stage 3a: Immediately after withdrawObservedPublicAccess (pre-sweep)
    await t.run(async (ctx) => {
      await withdrawObservedPublicAccess(ctx, {
        urls: [verifiedSource.canonicalUrl],
        reason: 'robots_denied',
        now: BASE_TIME + 5_000,
      })
    })
    await assertVerifiedSourceRedactedEverywhere('pre-sweep live withdrawal')

    // Stage 3b: Immediately after ACTUAL registered invalidateSharedPublicSourceRights sweep
    const sweepResult = await t.mutation(internal.learnPhaseGSearch.invalidateSharedPublicSourceRights, {
      urls: [verifiedSource.canonicalUrl],
    })
    expect(sweepResult.invalidatedOwnerSources).toBeGreaterThanOrEqual(1)
    const rawSweptSnapshot = await t.run(ctx => ctx.db.get(missionVerifiedItem!._id))
    expect(rawSweptSnapshot).toMatchObject({
      effectiveStatus: 'unavailable',
      rightsStatus: 'prohibited',
      publicRightsKey: 'denied',
    })
    await assertVerifiedSourceRedactedEverywhere('post-invalidateSharedPublicSourceRights sweep')

    // Stage 3c: After scheduled purgeSourceEvidence completes (`publicRightsKey: 'purged'`)
    await t.finishAllScheduledFunctions(vi.runAllTimers)
    const rawPurgedSnapshot = await t.run(ctx => ctx.db.get(missionVerifiedItem!._id))
    expect(rawPurgedSnapshot).toMatchObject({
      effectiveStatus: 'unavailable',
      rightsStatus: 'prohibited',
      publicRightsKey: 'purged',
    })
    await assertVerifiedSourceRedactedEverywhere('post-scheduled purgeSourceEvidence')

    // Stage 3d: Co-present pending candidate source withdrawal also redacts identity title, publisher, and domain
    const withdrawnPendingHost = new URL(pendingSource.canonicalUrl).hostname.toLowerCase()
    await t.run(async (ctx) => {
      await withdrawObservedPublicAccess(ctx, {
        urls: [pendingSource.canonicalUrl],
        reason: 'robots_denied',
        now: BASE_TIME + 10_000,
      })
    })
    const missionAfterPendingWithdrawal = await asLearner.query(api.learnV2Journey.getMission, {
      learningVoidId: enrolled.learningVoidId,
    })
    const withdrawnPendingMissionItem = missionAfterPendingWithdrawal?.sources.items.find(
      item => item._id === missionPendingItem!._id,
    )
    expect(withdrawnPendingMissionItem).toMatchObject({
      effectiveStatus: 'unavailable',
      publicLocator: null,
      title: null,
      excerpt: null,
      rightsStatus: 'prohibited',
    })
    expect(JSON.stringify(withdrawnPendingMissionItem)).not.toContain(pendingSource.title)
    expect(JSON.stringify(withdrawnPendingMissionItem)).not.toContain(pendingSource.publisher)
    expect(JSON.stringify(withdrawnPendingMissionItem)).not.toContain(withdrawnPendingHost)

    const reviewAfterPendingWithdrawal = await asLearner.query(api.learnV2Sources.listSourceReview, {
      blueprintRevisionId: enrolled.blueprintRevisionId!,
      paginationOpts: { numItems: 10, cursor: null },
    })
    const withdrawnPendingReview = reviewAfterPendingWithdrawal.page.find(
      item => item._id === missionPendingItem!._id,
    )
    expect(withdrawnPendingReview?.identity.title).toBeNull()
    expect(withdrawnPendingReview?.identity.publisherDomain).toBeNull()
    expect(withdrawnPendingReview?.publicLocator).toBeUndefined()
    expect(withdrawnPendingReview?.excerpt).toBeNull()
    expect(withdrawnPendingReview?.retrieval.status).toBe('unavailable')
    expect(withdrawnPendingReview?.rights.status).toBe('prohibited')
    expect(withdrawnPendingReview?.rights.access).toBe('evidence_unavailable')
    expect(JSON.stringify(withdrawnPendingReview)).not.toContain(pendingSource.title)
    expect(JSON.stringify(withdrawnPendingReview)).not.toContain(pendingSource.publisher)
    expect(JSON.stringify(withdrawnPendingReview)).not.toContain(withdrawnPendingHost)
  })

  test('preserves co-present pending_live_ingestion starter sources as non-T0 across tutor and MCP, while binding verified canonical sources with real digest/excerpt/publicAccess and post-sweep withdrawal fail-closed (P1 #2)', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(BASE_TIME)
    starterTrackTestFlags.tutorEnabled = true
    starterTrackTestFlags.remoteMcpEnabled = true

    const t = convexTest(schema, modules)
    const ownerId = await seedStarterLearner(t)
    const asLearner = t.withIdentity(STARTER_LEARNER)

    const seedSessionForEnrolledVoid = async (
      learningVoidId: Id<'learningVoids'>,
      blueprintRevisionId: Id<'learnBlueprintRevisions'>,
      objectiveIndex = 0,
    ) => {
      return await t.run(async (ctx) => {
        const objectives = await ctx.db
          .query('learnObjectives')
          .withIndex('by_userId_and_blueprintRevisionId_and_order', q =>
            q.eq('userId', STARTER_LEARNER.tokenIdentifier).eq('blueprintRevisionId', blueprintRevisionId))
          .take(8)
        const primaryObjectiveId = objectives[objectiveIndex]!._id
        const snapshots = await ctx.db
          .query('learnSourceSnapshots')
          .withIndex('by_userId_and_blueprintRevisionId', q =>
            q.eq('userId', STARTER_LEARNER.tokenIdentifier).eq('blueprintRevisionId', blueprintRevisionId))
          .take(8)
        const studyPlanId = await ctx.db.insert('studyPlans', {
          userId: STARTER_LEARNER.tokenIdentifier,
          learningVoidId,
          revision: 1,
          createdAt: BASE_TIME,
        })
        const studyPlanRevisionId = await ctx.db.insert('studyPlanRevisions', {
          userId: STARTER_LEARNER.tokenIdentifier,
          studyPlanId,
          learningVoidId,
          blueprintRevisionId,
          revision: 1,
          recordRevision: 1,
          status: 'active',
          createdAt: BASE_TIME,
          updatedAt: BASE_TIME,
        })
        const studySessionId = await ctx.db.insert('studySessions', {
          userId: STARTER_LEARNER.tokenIdentifier,
          studyPlanRevisionId,
          primaryObjectiveId,
          placementKind: 'learning',
          status: 'in_progress',
          scheduledStartAt: BASE_TIME,
          scheduledEndAt: BASE_TIME + 25 * 60_000,
          timezone: 'UTC',
          offsetMinutes: 0,
          effectiveDurationMinutes: 25,
          revision: 1,
        })
        await ctx.db.patch(learningVoidId, {
          status: 'active',
          activeBlueprintRevisionId: blueprintRevisionId,
        })
        await ctx.db.patch(blueprintRevisionId, {
          status: 'accepted',
        })
        return { studySessionId, primaryObjectiveId, snapshots }
      })
    }

    // Seed verified live canonical cache for source[0] of 2-source `cs-foundations`,
    // keeping source[1] uncached (`pending_live_ingestion` non-T0) in the same enrolled subject!
    const csTrack = FLAGSHIP_STARTER_TRACKS.find(item => item.slug === 'cs-foundations')!
    const verifiedSource = csTrack.sources[0]!
    const realCanonicalDigest = 'a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90'
    const realCanonicalExcerpt = 'Propositional logic models truth-functional connectives with deterministic truth tables.'

    await seedVerifiedStarterSource(t, verifiedSource, {
      digest: realCanonicalDigest,
      excerpt: realCanonicalExcerpt,
    })

    const mixedEnrolled = await asLearner.mutation(api.learnM3StarterTracks.enrollInStarterTrack, {
      slug: 'cs-foundations',
      idempotencyKey: 'p1-2-mixed-cs-track',
    })
    if (!('enrolled' in mixedEnrolled) || !mixedEnrolled.enrolled) throw new Error('Expected mixed track enrollment')
    expect(mixedEnrolled.verifiedSourceCount).toBe(1)
    expect(mixedEnrolled.pendingSourceCount).toBe(1)
    expect(mixedEnrolled.masteryAuthorityReady).toBe(false)

    // Objective index 3 (`cs-foundations`) links BOTH verified source[0] AND pending source[1],
    // proving Tutor and MCP pin ONLY the verified T0 source and never promote the co-present pending source!
    const mixedFixture = await seedSessionForEnrolledVoid(
      mixedEnrolled.learningVoidId,
      mixedEnrolled.blueprintRevisionId!,
      3,
    )
    const verifiedSnapshot = mixedFixture.snapshots.find(s => s.status === 'user_accepted')!
    const pendingSnapshot = mixedFixture.snapshots.find(s => s.status === 'candidate')!
    expect(verifiedSnapshot).toBeDefined()
    expect(pendingSnapshot).toBeDefined()

    // Co-present pending source stays strictly non-T0 candidate metadata with ZERO excerpts
    expect(pendingSnapshot.status).toBe('candidate')
    expect(pendingSnapshot.rightsStatus).toBe('unknown')
    expect(pendingSnapshot.contentHash).toBeUndefined()
    expect(pendingSnapshot.publicAccess).toBeUndefined()
    expect(pendingSnapshot.conflictStatus).toBeUndefined()

    const pendingExcerpts = await t.run(ctx =>
      ctx.db
        .query('learnSourceExcerpts')
        .withIndex('by_userId_and_sourceSnapshotId', q =>
          q.eq('userId', STARTER_LEARNER.tokenIdentifier).eq('sourceSnapshotId', pendingSnapshot._id))
        .collect(),
    )
    expect(pendingExcerpts).toHaveLength(0)

    // Verified canonical source carries real digest, excerpt, and live publicAccess grants
    expect(verifiedSnapshot.status).toBe('user_accepted')
    expect(verifiedSnapshot.rightsStatus).toBe('permitted')
    expect(verifiedSnapshot.conflictStatus).toBe('clear')
    expect(verifiedSnapshot.contentHash).toBe(realCanonicalDigest)
    expect(verifiedSnapshot.publicAccess).toBeDefined()
    expect(verifiedSnapshot.publicAccess?.backfilled).toBeUndefined()
    expect(verifiedSnapshot.publicAccess?.hops?.length).toBeGreaterThanOrEqual(2)

    // 1. Tutor classifies ONLY the verified source as T0 (NEVER the co-present pending source!)
    const verifiedTutorCtx = await asLearner.query(api.learnM2Tutor.getSessionTutorContext, {
      studySessionId: mixedFixture.studySessionId,
      includeGroundingExcerpts: true,
    })
    expect(verifiedTutorCtx).toMatchObject({ enabled: true })
    if (!verifiedTutorCtx || !verifiedTutorCtx.enabled) throw new Error('Expected enabled tutor context')
    expect(verifiedTutorCtx.pinnedSources).toHaveLength(1)
    expect(verifiedTutorCtx.pinnedSources[0]?.sourceSnapshotId).toBe(verifiedSnapshot._id)
    expect(verifiedTutorCtx.pinnedSources[0]?.provenanceTier).toBe('T0')
    expect(verifiedTutorCtx.pinnedSources[0]?.verifiedExcerpts?.[0]?.excerpt).toBe(realCanonicalExcerpt)

    // Tutor recordTutorInteraction claiming T0 with the co-present pending snapshot MUST FAIL CLOSED
    await expect(
      asLearner.mutation(api.learnM2Tutor.recordTutorInteraction, {
        studySessionId: mixedFixture.studySessionId,
        objectiveId: mixedFixture.primaryObjectiveId,
        action: 'explain_simpler',
        provenanceTier: 'T0',
        tutorResponse: 'Attempting to cite unverified pending starter source as T0.',
        pinnedSourceSnapshotIds: [pendingSnapshot._id],
        citedSourceSnapshotIds: [pendingSnapshot._id],
      }),
    ).rejects.toThrow(/withdrawn or unavailable/i)

    // Tutor recordTutorInteraction citing the verified snapshot succeeds as T0
    const t0Recorded = await asLearner.mutation(api.learnM2Tutor.recordTutorInteraction, {
      studySessionId: mixedFixture.studySessionId,
      objectiveId: mixedFixture.primaryObjectiveId,
      action: 'explain_simpler',
      provenanceTier: 'T0',
      tutorResponse: 'Truth tables evaluate propositional connectives deterministically.',
      pinnedSourceSnapshotIds: [verifiedSnapshot._id],
      citedSourceSnapshotIds: [verifiedSnapshot._id],
    })
    expect(t0Recorded).toMatchObject({ enabled: true, turn: { provenanceTier: 'T0' } })

    // 2. Registered MCP get_session_context returns ONLY the verified canonical source as T0 (NEVER the pending source!)
    const mcpVerifiedCtx = await t.mutation(internal.learnM3McpTools.internalGetSessionContext, {
      ownerUserId: ownerId,
      grantId: 'grant_p1_2_test',
      lane: 'remote_mcp',
      input: {
        studySessionId: encodeM3ExternalId(String(mixedFixture.studySessionId)),
        idempotencyKey: 'mcp-p1-2-verified-ctx',
      },
    })
    expect(mcpVerifiedCtx.ok).toBe(true)
    if (mcpVerifiedCtx.ok) {
      expect(mcpVerifiedCtx.data.permittedExcerpts).toHaveLength(1)
      expect(mcpVerifiedCtx.data.permittedExcerpts[0]).toMatchObject({
        provenanceTier: 'T0',
        excerptText: realCanonicalExcerpt,
      })
    }

    // 3. Live canonical withdrawal + ACTUAL invalidateSharedPublicSourceRights sweep immediately invalidates T0 across Tutor, MCP, Journey, and Sources
    const sweep = await t.mutation(internal.learnPhaseGSearch.invalidateSharedPublicSourceRights, {
      urls: [verifiedSource.canonicalUrl],
    })
    expect(sweep.invalidatedOwnerSources).toBeGreaterThanOrEqual(1)

    const tutorAfterWithdrawal = await asLearner.query(api.learnM2Tutor.getSessionTutorContext, {
      studySessionId: mixedFixture.studySessionId,
      includeGroundingExcerpts: true,
    })
    expect(tutorAfterWithdrawal).toMatchObject({
      enabled: true,
      pinnedSources: [],
    })
    await expect(
      asLearner.mutation(api.learnM2Tutor.recordTutorInteraction, {
        studySessionId: mixedFixture.studySessionId,
        objectiveId: mixedFixture.primaryObjectiveId,
        action: 'explain_simpler',
        provenanceTier: 'T0',
        tutorResponse: 'Trying to cite withdrawn canonical source.',
        pinnedSourceSnapshotIds: [verifiedSnapshot._id],
        citedSourceSnapshotIds: [verifiedSnapshot._id],
      }),
    ).rejects.toThrow(/withdrawn or unavailable/i)

    const mcpAfterWithdrawal = await t.mutation(internal.learnM3McpTools.internalGetSessionContext, {
      ownerUserId: ownerId,
      grantId: 'grant_p1_2_test',
      lane: 'remote_mcp',
      input: {
        studySessionId: encodeM3ExternalId(String(mixedFixture.studySessionId)),
        idempotencyKey: 'mcp-p1-2-after-withdraw',
      },
    })
    expect(mcpAfterWithdrawal.ok).toBe(true)
    if (mcpAfterWithdrawal.ok) {
      expect(mcpAfterWithdrawal.data.permittedExcerpts).toEqual([])
    }

    const withdrawnVerifiedHost = new URL(verifiedSource.canonicalUrl).hostname.toLowerCase()
    const verifiedMissionAfterSweep = await asLearner.query(api.learnV2Journey.getMission, {
      learningVoidId: mixedEnrolled.learningVoidId,
    })
    const withdrawnVerifiedMissionItem = verifiedMissionAfterSweep?.sources.items.find(
      item => item._id === verifiedSnapshot._id,
    )
    expect(withdrawnVerifiedMissionItem).toBeDefined()
    expect(withdrawnVerifiedMissionItem?.effectiveStatus).toBe('unavailable')
    expect(withdrawnVerifiedMissionItem?.publicLocator).toBeNull()
    expect(withdrawnVerifiedMissionItem?.title).toBeNull()
    expect(withdrawnVerifiedMissionItem?.excerpt).toBeNull()
    expect(withdrawnVerifiedMissionItem?.rightsStatus).toBe('prohibited')
    const serializedVerifiedMission = JSON.stringify(withdrawnVerifiedMissionItem)
    expect(serializedVerifiedMission).not.toContain(verifiedSource.title)
    expect(serializedVerifiedMission).not.toContain(verifiedSource.publisher)
    expect(serializedVerifiedMission).not.toContain(withdrawnVerifiedHost)

    const verifiedReviewAfterSweep = await asLearner.query(api.learnV2Sources.listSourceReview, {
      blueprintRevisionId: mixedEnrolled.blueprintRevisionId!,
      paginationOpts: { numItems: 10, cursor: null },
    })
    const withdrawnVerifiedReview = verifiedReviewAfterSweep.page.find(
      item => item._id === verifiedSnapshot._id,
    )
    expect(withdrawnVerifiedReview).toBeDefined()
    expect(withdrawnVerifiedReview?.identity.title).toBeNull()
    expect(withdrawnVerifiedReview?.identity.publisherDomain).toBeNull()
    expect(withdrawnVerifiedReview?.publicLocator).toBeUndefined()
    expect(withdrawnVerifiedReview?.excerpt).toBeNull()
    expect(withdrawnVerifiedReview?.retrieval.status).toBe('unavailable')
    expect(withdrawnVerifiedReview?.rights.status).toBe('prohibited')
    expect(withdrawnVerifiedReview?.rights.access).toBe('evidence_unavailable')
    const serializedVerifiedReview = JSON.stringify(withdrawnVerifiedReview)
    expect(serializedVerifiedReview).not.toContain(verifiedSource.title)
    expect(serializedVerifiedReview).not.toContain(verifiedSource.publisher)
    expect(serializedVerifiedReview).not.toContain(withdrawnVerifiedHost)
  })

  test('enforces authoritative B2 active-subject admission quota when billing is enabled (Free 2 -> Pro 64 -> Revoked 2) and never consumes quota on cold unverified tracks', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(BASE_TIME)
    starterTrackTestFlags.billingEnabled = true
    const t = convexTest(schema, modules)
    const ownerId = await seedStarterLearner(t)
    const asLearner = t.withIdentity(STARTER_LEARNER)

    // Seed verified live canonical sources for the 4 tracks we will enroll
    const quotaSlugs = ['linear-algebra', 'python-programming', 'cs-foundations', 'sql-data-modeling'] as const
    for (let i = 0; i < quotaSlugs.length; i++) {
      const tr = FLAGSHIP_STARTER_TRACKS.find(item => item.slug === quotaSlugs[i])!
      await seedVerifiedStarterSource(t, tr.sources[0]!, {
        digest: `${(i + 1).toString(16).padStart(2, '0')}`.repeat(32),
        excerpt: `Verified open-licensed study excerpt for ${tr.title}.`,
      })
    }

    // A cold unverified track does NOT consume a Free-tier quota slot
    const coldSkipped = await asLearner.mutation(api.learnM3StarterTracks.enrollInStarterTrack, { slug: 'technical-writing' })
    expect(coldSkipped).toMatchObject({
      enabled: true,
      enrolled: false,
      code: 'starter_sources_pending_ingestion',
      retryable: true,
    })
    expect(await t.run(ctx => ctx.db.query('learningVoids').collect())).toHaveLength(0)

    // Free Explorer allows 2 active starter tracks
    const first = await asLearner.mutation(api.learnM3StarterTracks.enrollInStarterTrack, { slug: 'linear-algebra' })
    const second = await asLearner.mutation(api.learnM3StarterTracks.enrollInStarterTrack, { slug: 'python-programming' })
    expect(first).toMatchObject({ enabled: true, enrolled: true })
    expect(second).toMatchObject({ enabled: true, enrolled: true })

    // 3rd active starter track on Free Explorer fails closed with ZERO DB writes
    const thirdBlocked = await asLearner.mutation(api.learnM3StarterTracks.enrollInStarterTrack, { slug: 'cs-foundations' })
    expect(thirdBlocked).toMatchObject({
      enabled: true,
      enrolled: false,
      reason: 'tier_subject_limit_reached',
      effectiveTier: 'free',
      currentActiveSubjects: 2,
      limit: 2,
      upgradeRequired: true,
    })
    expect(await t.run(ctx => ctx.db.query('learningVoids').collect())).toHaveLength(2)

    // Upgrading to Harness Pro via authoritative webhook immediately unlocks 3rd active track
    await t.mutation(internal.learnM3Billing.internalRecordBillingCustomer, {
      userId: ownerId,
      provider: 'stripe',
      providerCustomerId: 'cus_starter_quota_001',
    })
    await t.mutation(internal.learnM3Billing.internalApplyNormalizedBillingWebhookEvent, {
      payloadDigest: 'b'.repeat(64),
      event: {
        provider: 'stripe',
        eventId: 'evt_starter_pro_active',
        eventType: 'subscription.created',
        occurredAt: BASE_TIME + 1_000,
        customerRef: 'cus_starter_quota_001',
        subscriptionRef: 'sub_starter_quota_001',
        checkoutSessionRef: null,
        chargeRef: null,
        paymentIntentRef: null,
        ownerUserRef: String(ownerId),
        planTier: 'harness_pro',
        billingInterval: 'monthly',
        subscriptionStatus: 'active',
        currentPeriodEndAt: BASE_TIME + 30 * 24 * 60 * 60 * 1000,
        cancelAtPeriodEnd: false,
        revokedImmediately: false,
        refundScope: 'none',
        currency: 'usd',
        amountCents: 1000,
        refundedAmountCents: null,
      },
    })

    const thirdAllowed = await asLearner.mutation(api.learnM3StarterTracks.enrollInStarterTrack, { slug: 'cs-foundations' })
    expect(thirdAllowed).toMatchObject({ enabled: true, enrolled: true, slug: 'cs-foundations' })
    expect(await t.run(ctx => ctx.db.query('learningVoids').collect())).toHaveLength(3)

    // Immediate revocation (refund) drops learner back to Free (2-subject limit) so 4th enrollment fails closed
    await t.mutation(internal.learnM3Billing.internalApplyNormalizedBillingWebhookEvent, {
      payloadDigest: 'c'.repeat(64),
      event: {
        provider: 'stripe',
        eventId: 'evt_starter_pro_refunded',
        eventType: 'charge.refunded',
        occurredAt: BASE_TIME + 2_000,
        customerRef: 'cus_starter_quota_001',
        subscriptionRef: 'sub_starter_quota_001',
        checkoutSessionRef: null,
        chargeRef: 'ch_starter_refund_001',
        paymentIntentRef: null,
        ownerUserRef: String(ownerId),
        planTier: 'harness_pro',
        billingInterval: 'monthly',
        subscriptionStatus: 'refunded',
        currentPeriodEndAt: BASE_TIME + 30 * 24 * 60 * 60 * 1000,
        cancelAtPeriodEnd: false,
        revokedImmediately: true,
        refundScope: 'full',
        currency: 'usd',
        amountCents: 1000,
        refundedAmountCents: 1000,
      },
    })

    const fourthBlockedAfterRevoke = await asLearner.mutation(api.learnM3StarterTracks.enrollInStarterTrack, { slug: 'sql-data-modeling' })
    expect(fourthBlockedAfterRevoke).toMatchObject({
      enabled: true,
      enrolled: false,
      reason: 'tier_subject_limit_reached',
      effectiveTier: 'free',
      currentActiveSubjects: 3,
      limit: 2,
      upgradeRequired: true,
    })
    expect(await t.run(ctx => ctx.db.query('learningVoids').collect())).toHaveLength(3)
  })

  test('redacts permitted fetched provenance-tracked source identity immediately after withdrawObservedPublicAccess before owner sweep (P1 Invariant #2)', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(BASE_TIME)
    const t = convexTest(schema, modules)
    await seedStarterLearner(t)
    const asLearner = t.withIdentity(STARTER_LEARNER)

    const track = FLAGSHIP_STARTER_TRACKS.find(item => item.slug === 'python-programming')!
    const source = track.sources[0]!
    const fetchedUrl = 'https://fetched-immediate-withdraw.example.org/guide/chapter-1'
    const fetchedTitle = 'Immediate Fetched Guide — Example Open Press'
    await seedVerifiedStarterSource(t, source, {
      digest: '1a'.repeat(32),
      excerpt: 'Verified Python starter excerpt enabling enrollment.',
    })
    const enrolled = await asLearner.mutation(api.learnM3StarterTracks.enrollInStarterTrack, {
      slug: 'python-programming',
      idempotencyKey: 'fetched-immediate-withdraw-001',
    })
    if (!('enrolled' in enrolled) || !enrolled.enrolled) throw new Error('Expected enrollment')

    // Insert a permitted, provenance-tracked snapshot in `fetched` status (as left by `fetchSource`)
    const fetchedSnapshotId = await t.run(async (ctx) => {
      const committed = await commitVerifiedPublicAccess(ctx, {
        submitted: fetchedUrl,
        fetched: fetchedUrl,
        hash: '2b'.repeat(32),
        rightsProvenance: 'link_license',
        license: 'CC-BY-4.0',
        licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
        rightsPolicyVersion: 'budds.oer-commercial-rights.v1',
        now: BASE_TIME,
        mode: 'admit',
      })
      if (committed.kind !== 'ok') throw new Error(`Expected canonical admit, got ${committed.kind}`)
      const identityId = await ctx.db.insert('learnSourceIdentities', {
        userId: STARTER_LEARNER.tokenIdentifier,
        learningVoidId: enrolled.learningVoidId,
        origin: 'open_database',
        externalKey: 'fetched-immediate-test',
        canonicalUrl: fetchedUrl,
        publicLocator: fetchedUrl,
        privateLocator: fetchedUrl,
        title: fetchedTitle,
      })
      return await ctx.db.insert('learnSourceSnapshots', {
        userId: STARTER_LEARNER.tokenIdentifier,
        sourceIdentityId: identityId,
        learningVoidId: enrolled.learningVoidId,
        blueprintRevisionId: enrolled.blueprintRevisionId!,
        revision: 1,
        recordRevision: 1,
        status: 'fetched',
        effectiveStatus: 'fetched',
        contentHash: '2b'.repeat(32),
        sourceRevision: `sha256:${'2b'.repeat(32)}`,
        publicLocator: fetchedUrl,
        privateLocator: fetchedUrl,
        contentType: 'text/html',
        rightsStatus: 'permitted',
        rightsProvenance: 'link_license',
        rightsPolicyVersion: 'budds.oer-commercial-rights.v1',
        conflictStatus: 'clear',
        trustClassification: 'untrusted_source_data',
        publicAccess: {
          submitted: { key: committed.targetPathEntry.key, revision: committed.targetPathEntry.revision },
          fetched: { key: committed.targetPathEntry.key, revision: committed.targetPathEntry.revision },
          hops: committed.grants.map(({ key, revision, pathOnly }) => ({
            key,
            revision,
            ...(pathOnly ? { pathOnly } : {}),
          })),
          rightsMetadataHash: committed.rightsMetadataHash,
        },
        publicRightsKey: committed.primaryRightsKey,
        publicRightsRevision: committed.primaryRightsRevision,
        rightsKeysIndexed: true as const,
        fetchedAt: BASE_TIME,
        createdAt: BASE_TIME,
        updatedAt: BASE_TIME,
      })
    })

    // Before withdrawal, `fetched` snapshot title is visible
    const beforeMission = await asLearner.query(api.learnV2Journey.getMission, {
      learningVoidId: enrolled.learningVoidId,
    })
    const beforeFetched = beforeMission?.sources.items.find(item => item._id === fetchedSnapshotId)
    expect(beforeFetched?.effectiveStatus).toBe('fetched')
    expect(beforeFetched?.title).toBe(fetchedTitle)

    // Immediately withdraw canonical access WITHOUT running the owner sweep yet
    await t.run(async (ctx) => {
      await withdrawObservedPublicAccess(ctx, {
        urls: [fetchedUrl],
        reason: 'robots_denied',
        now: BASE_TIME + 1_000,
      })
    })

    const afterImmediateMission = await asLearner.query(api.learnV2Journey.getMission, {
      learningVoidId: enrolled.learningVoidId,
    })
    const afterImmediateFetched = afterImmediateMission?.sources.items.find(item => item._id === fetchedSnapshotId)
    expect(afterImmediateFetched).toBeDefined()
    expect(afterImmediateFetched?.effectiveStatus).toBe('unavailable')
    expect(afterImmediateFetched?.rightsStatus).toBe('prohibited')
    expect(afterImmediateFetched?.title).toBeNull()
    expect(afterImmediateFetched?.publicLocator).toBeNull()
    expect(afterImmediateFetched?.excerpt).toBeNull()
    const serialized = JSON.stringify(afterImmediateFetched)
    expect(serialized).not.toContain('Immediate Fetched Guide')
    expect(serialized).not.toContain('Example Open Press')
    expect(serialized).not.toContain('fetched-immediate-withdraw.example.org')
  })

  test('completes calibration on 3 remaining supported objectives after discrete mathematics source is withdrawn mid-flow on CS Foundations (P2 Invariant #4)', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(BASE_TIME)
    vi.stubEnv('LEARN_V2_CALIBRATION_MODEL', 'mock-calibration')
    const t = convexTest(schema, modules)
    await seedStarterLearner(t)
    const asLearner = t.withIdentity(STARTER_LEARNER)

    const csTrack = FLAGSHIP_STARTER_TRACKS.find(item => item.slug === 'cs-foundations')!
    expect(csTrack.sources.length).toBeGreaterThanOrEqual(2)
    await seedVerifiedStarterSource(t, csTrack.sources[0]!, {
      digest: '3c'.repeat(32),
      excerpt: 'Algorithms, data structures, recursion, and complexity analysis.',
    })
    await seedVerifiedStarterSource(t, csTrack.sources[1]!, {
      digest: '4d'.repeat(32),
      excerpt: 'Discrete mathematics induction and graph theory proofs.',
    })

    const enrolled = await asLearner.mutation(api.learnM3StarterTracks.enrollInStarterTrack, {
      slug: 'cs-foundations',
      idempotencyKey: 'cs-foundations-mid-calibration-withdraw',
    })
    if (!('enrolled' in enrolled) || !enrolled.enrolled) throw new Error('Expected CS Foundations enrollment')

    const accepted = await asLearner.mutation(api.learnV2MapCalibration.acceptBlueprintMap, {
      blueprintRevisionId: enrolled.blueprintRevisionId!,
      expectedVoidRevision: 1,
      expectedRecordRevision: 1,
      idempotencyKey: 'cs-foundations-accept-map',
    })
    expect(accepted.status).toBe('accepted')

    const missionBeforeWithdraw = await asLearner.query(api.learnV2Journey.getMission, {
      learningVoidId: enrolled.learningVoidId,
    })
    expect(missionBeforeWithdraw?.learningVoid.status).toBe('calibration')

    const withdrawnSourceId = String(
      missionBeforeWithdraw?.sources.items.find(item => item.title?.includes(csTrack.sources[1]!.title))?._id ?? '',
    )
    const survivingSourceId = String(
      missionBeforeWithdraw?.sources.items.find(item => item.title?.includes(csTrack.sources[0]!.title))?._id ?? '',
    )
    expect(withdrawnSourceId).not.toBe('')
    expect(survivingSourceId).not.toBe('')

    const unsupportedObjectives = (missionBeforeWithdraw?.map?.objectives ?? []).filter(obj =>
      obj.sourceLinks.some(link => String(link.sourceSnapshotId) === withdrawnSourceId)
      && !obj.sourceLinks.some(link => link.coverage !== 'gap' && String(link.sourceSnapshotId) === survivingSourceId),
    )
    const supportedObjectives = (missionBeforeWithdraw?.map?.objectives ?? []).filter(obj =>
      obj.sourceLinks.some(link => link.coverage !== 'gap' && String(link.sourceSnapshotId) === survivingSourceId),
    )
    expect(unsupportedObjectives.length).toBeGreaterThanOrEqual(1)
    expect(supportedObjectives.length).toBeGreaterThanOrEqual(3)

    // Withdraw discrete mathematics source (`sources[1]`, supporting the first 2 objectives) BEFORE calibration starts
    await t.run(async (ctx) => {
      await withdrawObservedPublicAccess(ctx, {
        urls: [csTrack.sources[1]!.canonicalUrl],
        reason: 'robots_denied',
        now: BASE_TIME + 2_000,
      })
    })

    // Under `responses: true`, getMission preserves learnV2TeachingSourceScope fail-closed denial on a broken required map dependency
    await expect(
      asLearner.query(api.learnV2Journey.getMission, {
        learningVoidId: enrolled.learningVoidId,
      }),
    ).rejects.toMatchObject({ data: { admission: { status: 'denied', reasonCode: 'unavailable' } } })

    // Attempting calibration on an objective whose sole source was withdrawn fails closed
    await expect(
      asLearner.action(api.learnV2MapCalibration.submitCalibrationAttempt, {
        blueprintRevisionId: enrolled.blueprintRevisionId!,
        objectiveId: unsupportedObjectives[0]!._id,
        expectedBlueprintRecordRevision: accepted.recordRevision,
        expectedVoidRevision: 2,
        idempotencyKey: 'cal-attempt-withdrawn-obj',
        response: 'Proof by strong induction.',
        confidence: 3,
      }),
    ).rejects.toThrow(/Calibration evidence is unavailable/i)

    // Submitting 3 real calibration attempts on the remaining supported objectives completes calibration cleanly
    for (let i = 0; i < 3; i++) {
      const scored = await asLearner.action(api.learnV2MapCalibration.submitCalibrationAttempt, {
        blueprintRevisionId: enrolled.blueprintRevisionId!,
        objectiveId: supportedObjectives[i]!._id,
        expectedBlueprintRecordRevision: accepted.recordRevision,
        expectedVoidRevision: 2,
        idempotencyKey: `cal-attempt-supported-${i}`,
        response: `Structured algorithmic analysis for objective ${i + 1}.`,
        confidence: 4,
      })
      expect(scored).toMatchObject({
        result: 'provisionally_known',
        replayed: false,
      })
    }

    const completed = await asLearner.mutation(api.learnV2MapCalibration.completeCalibration, {
      blueprintRevisionId: enrolled.blueprintRevisionId!,
      expectedBlueprintRecordRevision: accepted.recordRevision,
      expectedVoidRevision: 2,
      idempotencyKey: 'cs-foundations-complete-calibration',
    })
    expect(completed).toMatchObject({
      _id: enrolled.learningVoidId,
      status: 'plan_review',
      revision: 3,
    })
  })

  test('recovers calibration end-to-end via content-redacted learnV2Journey.getCalibrationState after partial source withdrawal under responses: true', async () => {
    expect(LEARN_MEASUREMENT_CAPABILITIES.responses).toBe(true)
    vi.useFakeTimers()
    vi.setSystemTime(BASE_TIME)
    vi.stubEnv('LEARN_V2_CALIBRATION_MODEL', 'mock-calibration')
    const t = convexTest(schema, modules)
    await seedStarterLearner(t)
    const asLearner = t.withIdentity(STARTER_LEARNER)

    const csTrack = FLAGSHIP_STARTER_TRACKS.find(item => item.slug === 'cs-foundations')!
    const survivingExcerpt = 'Algorithms, data structures, recursion, and complexity analysis.'
    const withdrawnExcerpt = 'Discrete mathematics induction and graph theory proofs.'
    await seedVerifiedStarterSource(t, csTrack.sources[0]!, {
      digest: '5e'.repeat(32),
      excerpt: survivingExcerpt,
    })
    await seedVerifiedStarterSource(t, csTrack.sources[1]!, {
      digest: '6f'.repeat(32),
      excerpt: withdrawnExcerpt,
    })

    const enrolled = await asLearner.mutation(api.learnM3StarterTracks.enrollInStarterTrack, {
      slug: 'cs-foundations',
      idempotencyKey: 'cs-foundations-calibration-projection-recovery',
    })
    if (!('enrolled' in enrolled) || !enrolled.enrolled) throw new Error('Expected CS Foundations enrollment')

    const accepted = await asLearner.mutation(api.learnV2MapCalibration.acceptBlueprintMap, {
      blueprintRevisionId: enrolled.blueprintRevisionId!,
      expectedVoidRevision: 1,
      expectedRecordRevision: 1,
      idempotencyKey: 'cs-foundations-calibration-projection-accept',
    })
    expect(accepted.status).toBe('accepted')

    // Withdraw discrete mathematics source (`sources[1]`) while surviving source (`sources[0]`) remains live
    await t.run(async (ctx) => {
      await withdrawObservedPublicAccess(ctx, {
        urls: [csTrack.sources[1]!.canonicalUrl],
        reason: 'robots_denied',
        now: BASE_TIME + 2_000,
      })
    })

    // 1. `getMission` remains fail-closed (`unavailable`) — teaching-read scope is NOT weakened
    await expect(
      asLearner.query(api.learnV2Journey.getMission, {
        learningVoidId: enrolled.learningVoidId,
      }),
    ).rejects.toMatchObject({ data: { admission: { status: 'denied', reasonCode: 'unavailable' } } })

    // 2. Fresh registered `getCalibrationState` AFTER withdrawal exposes ONLY safe revision pins + surviving calibratable objectives
    const initialCalibration = await asLearner.query(api.learnV2Journey.getCalibrationState, {
      learningVoidId: enrolled.learningVoidId,
    })
    expect(initialCalibration).not.toBeNull()
    expect(initialCalibration!.learningVoid).toEqual({
      _id: enrolled.learningVoidId,
      status: 'calibration',
      revision: 2,
    })
    expect(initialCalibration!.currentBlueprint).toEqual({
      _id: enrolled.blueprintRevisionId,
      status: 'accepted',
      revision: 1,
      recordRevision: accepted.recordRevision,
    })
    expect(initialCalibration!.calibration).toEqual({
      attempts: [],
      completed: false,
    })

    const withdrawnObjectives = initialCalibration!.objectives.filter(obj => !obj.calibratable)
    const calibratableObjectives = initialCalibration!.objectives.filter(obj => obj.calibratable)
    expect(withdrawnObjectives.length).toBeGreaterThanOrEqual(1)
    expect(calibratableObjectives.length).toBeGreaterThanOrEqual(3)

    // Strict Invariant #1 & #2 redaction: zero withdrawn/surviving source titles, locators, domains, excerpts, or rubrics/answer keys
    const serializedInitial = JSON.stringify(initialCalibration)
    assertWithdrawnTrackRedactedInSerializedPayload(serializedInitial, 'cs-foundations', csTrack.sources[1]!.canonicalUrl)
    expect(scanStarterTrackStandard20(initialCalibration).ok).toBe(true)
    for (const source of csTrack.sources) {
      const host = new URL(source.canonicalUrl).hostname
      expect(serializedInitial).not.toContain(source.title)
      expect(serializedInitial).not.toContain(source.canonicalUrl)
      expect(serializedInitial).not.toContain(source.publicLocator)
      expect(serializedInitial).not.toContain(host)
    }
    expect(serializedInitial).not.toContain(withdrawnExcerpt)
    expect(serializedInitial).not.toContain(survivingExcerpt)
    expect(serializedInitial).not.toContain('rubric')
    expect(serializedInitial).not.toContain('assessmentContract')
    expect(serializedInitial).not.toContain('answerKey')

    // Non-calibratable objective rejected by registered `submitCalibrationAttempt`
    await expect(
      asLearner.action(api.learnV2MapCalibration.submitCalibrationAttempt, {
        blueprintRevisionId: initialCalibration!.currentBlueprint._id,
        objectiveId: withdrawnObjectives[0]!._id,
        expectedBlueprintRecordRevision: initialCalibration!.currentBlueprint.recordRevision,
        expectedVoidRevision: initialCalibration!.learningVoid.revision,
        idempotencyKey: 'cal-proj-withdrawn-attempt',
        response: 'Proof by induction.',
        confidence: 3,
      }),
    ).rejects.toThrow(/Calibration evidence is unavailable/i)

    // 3. Submit 3 registered `submitCalibrationAttempt` calls using ONLY IDs and revision pins from `getCalibrationState`
    for (let i = 0; i < 3; i++) {
      const target = calibratableObjectives[i]!
      const scored = await asLearner.action(api.learnV2MapCalibration.submitCalibrationAttempt, {
        blueprintRevisionId: initialCalibration!.currentBlueprint._id,
        objectiveId: target._id,
        expectedBlueprintRecordRevision: initialCalibration!.currentBlueprint.recordRevision,
        expectedVoidRevision: initialCalibration!.learningVoid.revision,
        idempotencyKey: `cal-proj-supported-${i}`,
        response: `Structured cold response for ${target.title}.`,
        confidence: 4,
      })
      expect(scored).toMatchObject({
        result: 'provisionally_known',
        replayed: false,
      })
    }

    // 4. Fresh read after 3 attempts reflects projected attempts with zero private rubric/answer key, and drives `completeCalibration`
    const afterAttempts = await asLearner.query(api.learnV2Journey.getCalibrationState, {
      learningVoidId: enrolled.learningVoidId,
    })
    expect(afterAttempts).not.toBeNull()
    expect(afterAttempts!.calibration.attempts).toHaveLength(3)
    expect(afterAttempts!.calibration.completed).toBe(false)
    expect(afterAttempts!.calibration.attempts.map(attempt => attempt.objectiveId).sort()).toEqual(
      calibratableObjectives.slice(0, 3).map(objective => objective._id).sort(),
    )
    const serializedAfterAttempts = JSON.stringify(afterAttempts)
    assertWithdrawnTrackRedactedInSerializedPayload(serializedAfterAttempts, 'cs-foundations', csTrack.sources[1]!.canonicalUrl)
    expect(scanStarterTrackStandard20(afterAttempts).ok).toBe(true)
    expect(serializedAfterAttempts).not.toContain('rubric')
    expect(serializedAfterAttempts).not.toContain('criterionResults')
    expect(serializedAfterAttempts).not.toContain(withdrawnExcerpt)
    expect(serializedAfterAttempts).not.toContain(survivingExcerpt)

    const completed = await asLearner.mutation(api.learnV2MapCalibration.completeCalibration, {
      blueprintRevisionId: afterAttempts!.currentBlueprint._id,
      expectedBlueprintRecordRevision: afterAttempts!.currentBlueprint.recordRevision,
      expectedVoidRevision: afterAttempts!.learningVoid.revision,
      idempotencyKey: 'cs-foundations-cal-proj-complete',
    })
    expect(completed).toMatchObject({
      _id: enrolled.learningVoidId,
      status: 'plan_review',
      revision: 3,
    })

    const afterComplete = await asLearner.query(api.learnV2Journey.getCalibrationState, {
      learningVoidId: enrolled.learningVoidId,
    })
    expect(afterComplete).not.toBeNull()
    expect(afterComplete!.learningVoid).toEqual({
      _id: enrolled.learningVoidId,
      status: 'plan_review',
      revision: 3,
    })
    expect(afterComplete!.calibration.completed).toBe(true)
    expect(scanStarterTrackStandard20(afterComplete).ok).toBe(true)

    // 4. Plan handoff via createPlanPreview + acceptPlanPreview succeeds using only `getCalibrationState` pins
    // while `getMission` remains fail-closed unavailable on the withdrawn source.
    const planPreview = await asLearner.mutation(api.learnV2Plans.createPlanPreview, {
      learningVoidId: afterComplete!.learningVoid._id,
      blueprintRevisionId: afterComplete!.currentBlueprint._id,
      expectedVoidRevision: afterComplete!.learningVoid.revision,
      expectedBlueprintRecordRevision: afterComplete!.currentBlueprint.recordRevision,
      idempotencyKey: 'cs-foundations-cal-proj-plan-preview',
      schedulingInput: {
        version: 'learn-v2.schedule-input.v1',
        timezone: 'America/Toronto',
        startLocalDate: '2026-12-16',
        targetLocalDate: null,
        sessionMinutes: 60,
        availability: [
          { weekday: 1, start: '18:00', end: '20:00' },
          { weekday: 3, start: '18:00', end: '20:00' },
          { weekday: 6, start: '10:00', end: '12:00' },
        ],
        blackoutDates: [],
        reviewIntervalsDays: [1, 3],
        minRestMinutes: 720,
      },
    })
    expect(planPreview).toMatchObject({
      status: 'draft',
      feasibility: 'feasible',
    })
    // Simulate reload after creating preview: `getCalibrationState` hydrates the draft receipt + safe scheduleInput
    // with zero withdrawn source metadata or #20 leaks, and `editPlanPreview` -> `acceptPlanPreview` succeed
    // using ONLY those re-queried pins while `getMission` remains fail-closed unavailable.
    const reloadedAfterPreview = await asLearner.query(api.learnV2Journey.getCalibrationState, {
      learningVoidId: enrolled.learningVoidId,
    })
    expect(reloadedAfterPreview).not.toBeNull()
    expect(reloadedAfterPreview!.planPreview).toMatchObject({
      _id: (planPreview as { _id: Id<'studyPlanRevisions'> })._id,
      status: 'draft',
      revision: 1,
      recordRevision: 1,
      feasibility: 'feasible',
      scheduleInput: {
        version: 'learn-v2.schedule-input.v1',
        timezone: 'America/Toronto',
        startLocalDate: '2026-12-16',
        targetLocalDate: null,
        sessionMinutes: 60,
      },
    })
    const serializedPreviewReload = JSON.stringify(reloadedAfterPreview)
    assertWithdrawnTrackRedactedInSerializedPayload(serializedPreviewReload, 'cs-foundations', csTrack.sources[1]!.canonicalUrl)
    expect(scanStarterTrackStandard20(reloadedAfterPreview).ok).toBe(true)
    expect(serializedPreviewReload).not.toContain('workloadPins')
    expect(serializedPreviewReload).not.toContain('rubric')

    const editedPreview = await asLearner.mutation(api.learnV2Plans.editPlanPreview, {
      studyPlanRevisionId: reloadedAfterPreview!.planPreview!._id,
      expectedPlanRecordRevision: reloadedAfterPreview!.planPreview!.recordRevision,
      expectedVoidRevision: reloadedAfterPreview!.learningVoid.revision,
      expectedBlueprintRecordRevision: reloadedAfterPreview!.currentBlueprint.recordRevision,
      changeReason: 'availability_changed',
      idempotencyKey: 'cs-foundations-cal-proj-plan-edit',
      schedulingInput: {
        ...reloadedAfterPreview!.planPreview!.scheduleInput!,
        availability: [
          { weekday: 2, start: '18:00', end: '20:00' },
          { weekday: 4, start: '18:00', end: '20:00' },
          { weekday: 6, start: '10:00', end: '12:00' },
        ],
      },
    })
    expect(editedPreview).toMatchObject({
      status: 'draft',
      revision: 2,
      feasibility: 'feasible',
    })
    const reloadedAfterEdit = await asLearner.query(api.learnV2Journey.getCalibrationState, {
      learningVoidId: enrolled.learningVoidId,
    })
    expect(reloadedAfterEdit!.planPreview).toMatchObject({
      _id: (editedPreview as { _id: Id<'studyPlanRevisions'> })._id,
      status: 'draft',
      revision: 2,
      recordRevision: 1,
      feasibility: 'feasible',
    })

    const acceptedPlan = await asLearner.mutation(api.learnV2Plans.acceptPlanPreview, {
      studyPlanRevisionId: reloadedAfterEdit!.planPreview!._id,
      expectedVoidRevision: reloadedAfterEdit!.learningVoid.revision,
      expectedPlanRecordRevision: reloadedAfterEdit!.planPreview!.recordRevision,
      idempotencyKey: 'cs-foundations-cal-proj-plan-accept',
    })
    expect(acceptedPlan).toMatchObject({
      status: 'accepted',
    })
    const afterPlanAccept = await asLearner.query(api.learnV2Journey.getCalibrationState, {
      learningVoidId: enrolled.learningVoidId,
    })
    expect(afterPlanAccept).not.toBeNull()
    expect(afterPlanAccept!.learningVoid.status).toBe('scheduled')
    expect(afterPlanAccept!.calibration.completed).toBe(true)
    expect(afterPlanAccept!.planPreview).toBeUndefined()
    await expect(asLearner.query(api.learnV2Journey.getMission, {
      learningVoidId: enrolled.learningVoidId,
    })).rejects.toThrow(/unavailable/)
  })

  test('fails closed on learnV2Journey.getCalibrationState for access, foreign owner, invalid/archived void, open check, < 3 surviving objectives, and treatment mirror', async () => {
    expect(LEARN_MEASUREMENT_CAPABILITIES.responses).toBe(true)
    vi.useFakeTimers()
    vi.setSystemTime(BASE_TIME)
    vi.stubEnv('LEARN_V2_CALIBRATION_MODEL', 'mock-calibration')
    const t = convexTest(schema, modules)
    await seedStarterLearner(t)
    const asLearner = t.withIdentity(STARTER_LEARNER)

    const FOREIGN_LEARNER = {
      tokenIdentifier: 'https://auth.example.com|starter-foreign-learner',
      name: 'Foreign Learner',
    }
    const UNENTITLED_LEARNER = {
      tokenIdentifier: 'https://auth.example.com|starter-unentitled-learner',
      name: 'Unentitled Learner',
    }
    const asForeign = t.withIdentity(FOREIGN_LEARNER)
    const asUnentitled = t.withIdentity(UNENTITLED_LEARNER)
    await asForeign.mutation(api.users.upsertUser, {})
    await t.mutation(internal.learnV2Access.setCohortEntitlement, {
      tokenIdentifier: FOREIGN_LEARNER.tokenIdentifier,
      enabled: true,
    })
    await asUnentitled.mutation(api.users.upsertUser, {})

    const csTrack = FLAGSHIP_STARTER_TRACKS.find(item => item.slug === 'cs-foundations')!
    await seedVerifiedStarterSource(t, csTrack.sources[0]!, {
      digest: '7a'.repeat(32),
      excerpt: 'Algorithms, data structures, recursion, and complexity analysis.',
    })
    await seedVerifiedStarterSource(t, csTrack.sources[1]!, {
      digest: '8b'.repeat(32),
      excerpt: 'Discrete mathematics induction and graph theory proofs.',
    })

    const enrolled = await asLearner.mutation(api.learnM3StarterTracks.enrollInStarterTrack, {
      slug: 'cs-foundations',
      idempotencyKey: 'cs-foundations-cal-proj-fail-closed',
    })
    if (!('enrolled' in enrolled) || !enrolled.enrolled) throw new Error('Expected CS Foundations enrollment')
    await asLearner.mutation(api.learnV2MapCalibration.acceptBlueprintMap, {
      blueprintRevisionId: enrolled.blueprintRevisionId!,
      expectedVoidRevision: 1,
      expectedRecordRevision: 1,
      idempotencyKey: 'cs-foundations-cal-proj-fail-closed-accept',
    })

    // 1. Anonymous & unentitled callers are rejected
    await expect(
      t.query(api.learnV2Journey.getCalibrationState, { learningVoidId: enrolled.learningVoidId }),
    ).rejects.toThrow(/Learn V2 access denied/i)
    await expect(
      asUnentitled.query(api.learnV2Journey.getCalibrationState, { learningVoidId: enrolled.learningVoidId }),
    ).rejects.toThrow(/Learn V2 access denied/i)

    // 2. Foreign entitled owner gets `null` (zero leak)
    expect(await asForeign.query(api.learnV2Journey.getCalibrationState, { learningVoidId: enrolled.learningVoidId })).toBeNull()

    // 3. Malformed, wrong-table, and null IDs return `null`
    expect(await asLearner.query(api.learnV2Journey.getCalibrationState, { learningVoidId: 'not-a-valid-void-id' })).toBeNull()
    expect(await asLearner.query(api.learnV2Journey.getCalibrationState, { learningVoidId: String(enrolled.folderId) })).toBeNull()
    expect(await asLearner.query(api.learnV2Journey.getCalibrationState, { learningVoidId: null })).toBeNull()

    // 4. Treatment mirror fails closed (`unavailable`) for ordinary void/account
    expect(await asLearner.query(api.learnV2Teaching.getCalibrationState, {
      contract: 'learn-v2.teaching.v1',
      learningVoidId: enrolled.learningVoidId,
    })).toEqual({ status: 'unavailable' })

    // 5. Active `test_open` check denies `getCalibrationState` without leaking objectives
    const openCheckId = await t.run(async (ctx) => {
      const firstObjective = await ctx.db.query('learnObjectives')
        .withIndex('by_userId_and_blueprintRevisionId_and_order', q =>
          q.eq('userId', STARTER_LEARNER.tokenIdentifier).eq('blueprintRevisionId', enrolled.blueprintRevisionId!))
        .first()
      const studyPlanId = await ctx.db.insert('studyPlans', {
        userId: STARTER_LEARNER.tokenIdentifier,
        learningVoidId: enrolled.learningVoidId!,
        revision: 1,
        createdAt: BASE_TIME,
      })
      const studyPlanRevisionId = await ctx.db.insert('studyPlanRevisions', {
        userId: STARTER_LEARNER.tokenIdentifier,
        studyPlanId,
        learningVoidId: enrolled.learningVoidId!,
        revision: 1,
        recordRevision: 1,
        status: 'accepted',
        blueprintRevisionId: enrolled.blueprintRevisionId!,
        blueprintRecordRevision: 2,
        createdAt: BASE_TIME,
      })
      const scoringBinding = {
        kind: 'model' as const,
        configurationId: 'starter-check',
        configurationVersion: 'config.v1',
        configurationDigest: 'a'.repeat(64),
        requestedModel: 'mock-calibration',
        routingMode: 'legacy_auto' as const,
        endpoint: null,
        scorerVersion: 'learn-v2.mastery-scorer.v1',
        promptVersion: 'prompt.v1',
        responseSchemaVersion: 'verdict.v1',
        parserVersion: 'parser.v1',
        guardVersion: 'guard.v1',
        thresholdVersion: 'threshold.v1',
        thresholdPercent: 80 as const,
        transitionVersion: 'learn-v2.mastery-transition.v1' as const,
      }
      const familyId = await ctx.db.insert('learnMeasurementFamilies', {
        userId: STARTER_LEARNER.tokenIdentifier,
        storageVersion: 'learn-v2.measurement-storage.v1',
        createdAt: BASE_TIME,
        learningVoidId: enrolled.learningVoidId!,
        blueprintRevisionId: enrolled.blueprintRevisionId!,
        objectiveId: firstObjective!._id,
        blueprintRecordRevision: 2,
        assessmentContractVersion: 'learn-v2.assessment.v1',
        assessmentContractDigest: 'digest-1',
        depth: 'working',
        evidenceStatus: 'available',
        familyKey: 'open-check-family',
        revision: 1,
        recordRevision: 1,
        equivalenceVersion: 'equivalence.v1',
        equivalenceDescriptor: {
          operation: 'apply',
          contentCoverage: 'single',
          transferDemand: 'near',
          responseModality: 'text',
          scoreScale: 'percent_0_100',
          criteriaDigest: 'c'.repeat(64),
          thresholdVersion: 'threshold.v1',
          rationale: 'Fixture',
          difficultyPrior: 'unknown',
        },
        coreFormCount: 3,
        totalFormCount: 3,
        validationArtifactDigest: 'v'.repeat(64),
        status: 'quarantined',
        reasonCode: 'fixture',
      })
      const caseId = await ctx.db.insert('learnAssessmentCases', {
        userId: STARTER_LEARNER.tokenIdentifier,
        storageVersion: 'learn-v2.measurement-storage.v1',
        createdAt: BASE_TIME,
        caseKey: 'open-check-case',
        scenarioFingerprint: 's'.repeat(64),
        solutionFingerprint: 't'.repeat(64),
        identityPolicyVersion: 'identity.v1',
        usageClass: 'unknown',
      })
      const jobId = await ctx.db.insert('learnJobs', {
        userId: STARTER_LEARNER.tokenIdentifier,
        learningVoidId: enrolled.learningVoidId!,
        type: 'measurement_fixture',
        status: 'succeeded',
        revision: 1,
        idempotencyKey: 'open-check-job',
      })
      const itemId = await ctx.db.insert('learnMeasurementItems', {
        userId: STARTER_LEARNER.tokenIdentifier,
        storageVersion: 'learn-v2.measurement-storage.v1',
        createdAt: BASE_TIME,
        learningVoidId: enrolled.learningVoidId!,
        blueprintRevisionId: enrolled.blueprintRevisionId!,
        objectiveId: firstObjective!._id,
        blueprintRecordRevision: 2,
        assessmentContractVersion: 'learn-v2.assessment.v1',
        assessmentContractDigest: 'digest-1',
        depth: 'working',
        evidenceStatus: 'available',
        familyId,
        familyRevision: 1,
        itemKey: 'open-check-item',
        revision: 1,
        caseId,
        formLabel: 'A',
        reserve: false,
        prompt: 'Held-out prompt',
        declaredStimulus: 'Held-out stimulus',
        promptDigest: 'p'.repeat(64),
        responseSpec: { kind: 'bounded_rubric', version: 'response.v1', maxCodeUnits: 12000 },
        scoringSpecRevision: 1,
        scoringSpecDigest: 'd'.repeat(64),
        generatorVersion: 'generator.v1',
        generationJobId: jobId,
        inputDigest: 'i'.repeat(64),
        catalogRevision: 1,
        supportManifestDigest: 'm'.repeat(64),
        status: 'candidate',
      })
      const scoringSpecId = await ctx.db.insert('learnMeasurementScoringSpecs', {
        userId: STARTER_LEARNER.tokenIdentifier,
        storageVersion: 'learn-v2.measurement-storage.v1',
        createdAt: BASE_TIME,
        learningVoidId: enrolled.learningVoidId!,
        blueprintRevisionId: enrolled.blueprintRevisionId!,
        objectiveId: firstObjective!._id,
        blueprintRecordRevision: 2,
        assessmentContractVersion: 'learn-v2.assessment.v1',
        assessmentContractDigest: 'digest-1',
        depth: 'working',
        evidenceStatus: 'available',
        itemId,
        revision: 1,
        digest: 'd'.repeat(64),
        payload: { kind: 'keyed', acceptedSets: [['answer']], normalizationVersion: 'norm.v1' },
        referenceSolution: 'ref',
        scoringBinding,
      })
      const validationId = await ctx.db.insert('learnMeasurementValidations', {
        userId: STARTER_LEARNER.tokenIdentifier,
        storageVersion: 'learn-v2.measurement-storage.v1',
        createdAt: BASE_TIME,
        learningVoidId: enrolled.learningVoidId!,
        blueprintRevisionId: enrolled.blueprintRevisionId!,
        objectiveId: firstObjective!._id,
        blueprintRecordRevision: 2,
        assessmentContractVersion: 'learn-v2.assessment.v1',
        assessmentContractDigest: 'digest-1',
        depth: 'working',
        evidenceStatus: 'available',
        subject: { kind: 'item', itemId },
        subjectRevision: 1,
        subjectDigest: 'p'.repeat(64),
        check: 'publication',
        decision: 'pass',
        reasonCode: 'fixture',
        validatorVersion: 'validator.v1',
        validatorModel: null,
        promptVersion: 'validation.v1',
        harnessArtifactDigest: 'h'.repeat(64),
        comparedCatalogRevision: 1,
        corpusDigest: 'c'.repeat(64),
        coverageWatermark: 'coverage',
      })
      await ctx.db.patch(familyId, { validationId, status: 'provisional_equivalent' })
      await ctx.db.patch(caseId, { identityValidationId: validationId, reservedAt: BASE_TIME })
      await ctx.db.patch(itemId, { scoringSpecId, publicationValidationId: validationId, status: 'published' })
      const itemPins = {
        itemId,
        itemRevision: 1,
        promptDigest: 'p'.repeat(64),
        caseId,
        familyId,
        familyRevision: 1,
        formLabel: 'A' as const,
        equivalenceVersion: 'equivalence.v1',
        noveltyPolicyVersion: 'novelty.v1',
        scoringSpecId,
        scoringSpecRevision: 1,
        scoringSpecDigest: 'd'.repeat(64),
        supportManifestDigest: 'm'.repeat(64),
        publicationValidationId: validationId,
      }
      const assignmentId = await ctx.db.insert('learnMeasurementAssignments', {
        userId: STARTER_LEARNER.tokenIdentifier,
        storageVersion: 'learn-v2.measurement-storage.v1',
        createdAt: BASE_TIME,
        learningVoidId: enrolled.learningVoidId!,
        blueprintRevisionId: enrolled.blueprintRevisionId!,
        objectiveId: firstObjective!._id,
        blueprintRecordRevision: 2,
        assessmentContractVersion: 'learn-v2.assessment.v1',
        assessmentContractDigest: 'digest-1',
        depth: 'working',
        evidenceStatus: 'available',
        assignmentKey: 'open-check-assignment',
        epoch: 'fixture-epoch',
        baselineSha: 'a'.repeat(40),
        flow: 'v2_today',
        entryPoint: 'today',
        cohortVersion: 'cohort.v1',
        historyStatus: 'prospectively_unexposed',
        historyBasisVersion: 'history.v1',
        instrumentationEpoch: 'fixture-epoch',
        exclusionReasons: [],
        status: 'admitted',
        protocolStatus: 'frozen',
        responseKind: 'bounded_rubric',
        familyId,
        familyRevision: 1,
        allocation: { kind: 'three_case', order: 'ABC', cold: itemPins, day7: itemPins, day30: itemPins },
        randomizationSeed: 'seed',
        allocationVersion: 'allocation.v1',
        sequenceIndex: 0,
        protocolVersion: 'protocol.v1',
        schedulingPolicyVersion: 'schedule.v1',
        enrollmentAt: BASE_TIME,
        enrollmentTimezone: 'UTC',
        anchorKind: 'sealed_cold',
        anchorEventId: null,
        anchorAt: null,
        windowPolicyDigest: 'w'.repeat(64),
        scoringBinding,
      })
      return await ctx.db.insert('learnAssessmentOpportunities', {
        userId: STARTER_LEARNER.tokenIdentifier,
        storageVersion: 'learn-v2.measurement-storage.v1',
        createdAt: BASE_TIME,
        scopeKind: 'v2',
        learningVoidId: enrolled.learningVoidId!,
        blueprintRevisionId: enrolled.blueprintRevisionId!,
        objectiveId: firstObjective!._id,
        blueprintRecordRevision: 2,
        assessmentContractVersion: 'learn-v2.assessment.v1',
        assessmentContractDigest: 'digest-1',
        depth: 'working',
        evidenceStatus: 'available',
        delayedCheckId: 'open-check-1',
        purpose: { kind: 'measurement_cold', assignmentId, protocolVersion: 'protocol.v1' },
        contextPins: {
          kind: 'planned_measurement',
          studyPlanId,
          studyPlanRevisionId,
          planRevision: 1,
          planRecordRevision: 1,
        },
        assessmentPins: { kind: 'measurement', itemPins },
        scoringBinding,
        assignmentId,
        phase: 'test_open',
        revision: 1,
        eligibilityPolicyVersion: 'eligibility.v1',
        operationalEligibility: 'eligible',
        dueAt: BASE_TIME,
        openAt: BASE_TIME - 1_000,
        closeAt: BASE_TIME + 3_600_000,
        checkSequence: 0,
        originalSlot: true,
      })
    })
    await expect(
      asLearner.query(api.learnV2Journey.getCalibrationState, { learningVoidId: enrolled.learningVoidId }),
    ).rejects.toMatchObject({ data: { admission: { status: 'denied', reasonCode: 'test_open' } } })

    // Clear the open check so we can verify < 3 surviving objectives & archived void fail-closed behavior
    await t.run(async (ctx) => {
      await ctx.db.patch(openCheckId, { phase: 'scored_pass' })
    })

    // 6. When < 3 surviving objectives remain (both sources withdrawn), zero objectives are calibratable and zero withdrawn metadata leaks
    await t.run(async (ctx) => {
      await withdrawObservedPublicAccess(ctx, {
        urls: [csTrack.sources[0]!.canonicalUrl, csTrack.sources[1]!.canonicalUrl],
        reason: 'robots_denied',
        now: BASE_TIME + 5_000,
      })
    })
    const insufficient = await asLearner.query(api.learnV2Journey.getCalibrationState, {
      learningVoidId: enrolled.learningVoidId,
    })
    expect(insufficient).not.toBeNull()
    expect(insufficient!.objectives.filter(obj => obj.calibratable)).toHaveLength(0)
    const serializedInsufficient = JSON.stringify(insufficient)
    assertWithdrawnTrackRedactedInSerializedPayload(serializedInsufficient, 'cs-foundations', csTrack.sources[0]!.canonicalUrl)
    assertWithdrawnTrackRedactedInSerializedPayload(serializedInsufficient, 'cs-foundations', csTrack.sources[1]!.canonicalUrl)
    expect(scanStarterTrackStandard20(insufficient).ok).toBe(true)
    await expect(
      asLearner.mutation(api.learnV2MapCalibration.completeCalibration, {
        blueprintRevisionId: insufficient!.currentBlueprint._id,
        expectedBlueprintRecordRevision: insufficient!.currentBlueprint.recordRevision,
        expectedVoidRevision: insufficient!.learningVoid.revision,
        idempotencyKey: 'cs-foundations-insufficient-complete',
      }),
    ).rejects.toThrow(/Calibration requires between three and seven items/i)

    // 7. Archived void returns `null`
    await t.run(async (ctx) => {
      await ctx.db.patch(enrolled.learningVoidId!, { status: 'archived' })
    })
    expect(await asLearner.query(api.learnV2Journey.getCalibrationState, { learningVoidId: enrolled.learningVoidId })).toBeNull()
  })

  test('enrolls an approved treatment learner into CS Foundations with stamped teachingExecutionRef and completes listHub -> getMission -> acceptBlueprintMap -> partial withdrawal -> getCalibrationState -> calibration -> plan preview -> plan acceptance end-to-end (P1 B4)', async () => {
    expect(LEARN_MEASUREMENT_CAPABILITIES.responses).toBe(true)
    vi.useFakeTimers()
    vi.setSystemTime(BASE_TIME)
    vi.stubEnv('LEARN_V2_CALIBRATION_MODEL', 'mock-calibration')
    const [contract] = LEARN_TEACHING_CONTRACTS
    const t = convexTest(schema, modules)
    const ownerUserId = await seedStarterLearner(t)
    await t.run(async (ctx) => {
      await ctx.db.patch(ownerUserId, {
        learnTeachingMembership: {
          version: LEARN_TEACHING_MEMBERSHIP_VERSION,
          arm: 'treatment',
          epochId: M1_CLOSED_BETA_TEACHING_EPOCH_ID,
          digest: M1_CLOSED_BETA_TEACHING_EPOCH_DIGEST,
          boundAt: BASE_TIME,
        },
      })
    })
    const asTreatment = t.withIdentity(STARTER_LEARNER)

    const csTrack = FLAGSHIP_STARTER_TRACKS.find(item => item.slug === 'cs-foundations')!
    const survivingExcerpt = 'Algorithms, data structures, recursion, and complexity analysis.'
    const withdrawnExcerpt = 'Discrete mathematics induction and graph theory proofs.'
    await seedVerifiedStarterSource(t, csTrack.sources[0]!, {
      digest: '9a'.repeat(32),
      excerpt: survivingExcerpt,
    })
    await seedVerifiedStarterSource(t, csTrack.sources[1]!, {
      digest: '9b'.repeat(32),
      excerpt: withdrawnExcerpt,
    })

    // 1. Enroll via real registered `enrollInStarterTrack`
    const enrolled = await asTreatment.mutation(api.learnM3StarterTracks.enrollInStarterTrack, {
      slug: 'cs-foundations',
      idempotencyKey: 'cs-foundations-treatment-e2e',
    })
    if (!('enrolled' in enrolled) || !enrolled.enrolled) throw new Error('Expected treatment CS Foundations enrollment')
    expect(enrolled.idempotentReplay).toBe(false)

    // Verify canonical treatment stamp on every treatment-scoped row created during enrollment
    const expectedRef = {
      version: LEARN_TEACHING_EXECUTION_REF_VERSION,
      kind: 'treatment' as const,
      epochId: M1_CLOSED_BETA_TEACHING_EPOCH_ID,
      digest: M1_CLOSED_BETA_TEACHING_EPOCH_DIGEST,
    }
    const storedRows = await t.run(async (ctx) => {
      const voidRow = await ctx.db.get(enrolled.learningVoidId!)
      const blueprintRow = await ctx.db.get(enrolled.blueprintRevisionId!)
      const receiptRow = await ctx.db.query('learnLifecycleReceipts')
        .withIndex('by_userId_and_idempotencyKey', q =>
          q.eq('userId', STARTER_LEARNER.tokenIdentifier).eq('idempotencyKey', 'cs-foundations-treatment-e2e'))
        .unique()
      const objectives = await ctx.db.query('learnObjectives')
        .withIndex('by_userId_and_blueprintRevisionId_and_order', q =>
          q.eq('userId', STARTER_LEARNER.tokenIdentifier).eq('blueprintRevisionId', enrolled.blueprintRevisionId!))
        .take(20)
      return { voidRow, blueprintRow, receiptRow, objectives }
    })
    expect(storedRows.voidRow?.teachingExecutionRef).toEqual(expectedRef)
    expect(storedRows.blueprintRow?.teachingExecutionRef).toEqual(expectedRef)
    expect(storedRows.receiptRow?.teachingExecutionRef).toEqual(expectedRef)
    expect(storedRows.objectives.length).toBeGreaterThanOrEqual(6)
    expect(storedRows.objectives.every(obj =>
      typeof obj.assessmentContract === 'object'
      && obj.assessmentContract !== null
      && obj.assessmentContract.version === 'learn-v2.assessment.v2',
    )).toBe(true)

    // Idempotent replay succeeds cleanly for the same treatment learner and does not create a duplicate void
    const replayed = await asTreatment.mutation(api.learnM3StarterTracks.enrollInStarterTrack, {
      slug: 'cs-foundations',
      idempotencyKey: 'cs-foundations-treatment-e2e',
    })
    expect(replayed).toMatchObject({
      enabled: true,
      enrolled: true,
      idempotentReplay: true,
      learningVoidId: enrolled.learningVoidId,
      blueprintRevisionId: enrolled.blueprintRevisionId,
    })
    expect(await t.run(ctx => ctx.db.query('learningVoids').collect())).toHaveLength(1)

    // 2. Visible in treatment `learnV2Teaching.listHub`, isolated from ordinary `learnV2Journey.listHub`
    const treatmentHub = await asTreatment.query(api.learnV2Teaching.listHub, { contract })
    expect(treatmentHub).toMatchObject({
      status: 'available',
      contract,
      hub: {
        items: [{
          _id: enrolled.learningVoidId,
          title: csTrack.title,
          status: 'map_review',
          nextAction: 'map_review',
        }],
      },
    })
    const ordinaryHub = await asTreatment.query(api.learnV2Journey.listHub, {})
    expect(ordinaryHub).toEqual({ items: [] })

    // 3. Opens cleanly in treatment `learnV2Teaching.getMission`, isolated from ordinary `learnV2Journey.getMission`
    const missionBeforeAccept = await asTreatment.query(api.learnV2Teaching.getMission, {
      contract,
      learningVoidId: enrolled.learningVoidId,
    })
    expect(missionBeforeAccept).toMatchObject({
      status: 'available',
      contract,
      mission: {
        learningVoid: { _id: enrolled.learningVoidId, status: 'map_review', revision: 1 },
        currentBlueprint: { _id: enrolled.blueprintRevisionId, status: 'map_review', recordRevision: 1 },
      },
    })
    expect(await asTreatment.query(api.learnV2Journey.getMission, { learningVoidId: enrolled.learningVoidId })).toBeNull()

    // 4. Complete `learnV2Teaching.acceptBlueprintMap`
    const acceptedMap = await asTreatment.mutation(api.learnV2Teaching.acceptBlueprintMap, {
      contract,
      blueprintRevisionId: enrolled.blueprintRevisionId!,
      expectedRecordRevision: 1,
      expectedVoidRevision: 1,
      idempotencyKey: 'cs-foundations-treatment-accept-map',
    })
    expect(acceptedMap).toMatchObject({
      status: 'ok',
      contract,
      blueprintRevision: {
        _id: enrolled.blueprintRevisionId,
        status: 'accepted',
        revision: 1,
        recordRevision: 2,
      },
    })
    if (acceptedMap.status !== 'ok') throw new Error('Expected acceptBlueprintMap ok')

    // 5. Withdraw `sources[1]` -> `learnV2Teaching.getMission` returns `{ status: 'unavailable', recovery: 'calibration_state' }`
    await t.run(async (ctx) => {
      await withdrawObservedPublicAccess(ctx, {
        urls: [csTrack.sources[1]!.canonicalUrl],
        reason: 'robots_denied',
        now: BASE_TIME + 2_000,
      })
    })
    const missionAfterWithdraw = await asTreatment.query(api.learnV2Teaching.getMission, {
      contract,
      learningVoidId: enrolled.learningVoidId,
    })
    expect(missionAfterWithdraw).toEqual({
      status: 'unavailable',
      recovery: 'calibration_state',
    })

    // 6. Load `learnV2Teaching.getCalibrationState` -> verify surviving calibratable objectives & strict redaction
    const calStateRes = await asTreatment.query(api.learnV2Teaching.getCalibrationState, {
      contract,
      learningVoidId: enrolled.learningVoidId,
    })
    expect(calStateRes).toMatchObject({
      status: 'available',
      contract,
      calibrationState: {
        learningVoid: { _id: enrolled.learningVoidId, status: 'calibration', revision: 2 },
        currentBlueprint: { _id: enrolled.blueprintRevisionId, status: 'accepted', recordRevision: acceptedMap.blueprintRevision.recordRevision },
        calibration: { attempts: [], completed: false },
      },
    })
    if (calStateRes.status !== 'available') throw new Error('Expected calibration state available')
    const serializedCal = JSON.stringify(calStateRes)
    assertWithdrawnTrackRedactedInSerializedPayload(serializedCal, 'cs-foundations', csTrack.sources[1]!.canonicalUrl)
    expect(scanStarterTrackStandard20(calStateRes).ok).toBe(true)
    expect(serializedCal).not.toContain(withdrawnExcerpt)
    expect(serializedCal).not.toContain(survivingExcerpt)
    const survivingObjectives = calStateRes.calibrationState.objectives.filter(obj => obj.calibratable)
    expect(survivingObjectives.length).toBeGreaterThanOrEqual(3)

    // 7. Complete 3 treatment `submitCalibrationAttempt` calls using ONLY pins from `getCalibrationState`
    for (let i = 0; i < 3; i++) {
      const target = survivingObjectives[i]!
      const scored = await asTreatment.action(api.learnV2Teaching.submitCalibrationAttempt, {
        contract,
        blueprintRevisionId: calStateRes.calibrationState.currentBlueprint._id,
        objectiveId: target._id,
        expectedBlueprintRecordRevision: calStateRes.calibrationState.currentBlueprint.recordRevision,
        expectedVoidRevision: calStateRes.calibrationState.learningVoid.revision,
        idempotencyKey: `cs-foundations-treatment-cal-attempt-${i}`,
        response: `Structured algorithmic analysis for ${target.title}.`,
        confidence: 4,
      })
      expect(scored).toMatchObject({
        status: 'ok',
        contract,
        attempt: { result: 'provisionally_known', replayed: false },
      })
    }

    // 8. Complete treatment `completeCalibration`
    const completedCal = await asTreatment.mutation(api.learnV2Teaching.completeCalibration, {
      contract,
      blueprintRevisionId: calStateRes.calibrationState.currentBlueprint._id,
      expectedBlueprintRecordRevision: calStateRes.calibrationState.currentBlueprint.recordRevision,
      expectedVoidRevision: calStateRes.calibrationState.learningVoid.revision,
      idempotencyKey: 'cs-foundations-treatment-complete-cal',
    })
    expect(completedCal).toMatchObject({
      status: 'ok',
      contract,
      learningVoid: { _id: enrolled.learningVoidId, status: 'plan_review', revision: 3 },
    })

    // Under `plan_review`, `getMission` continues to signal `recovery: 'calibration_state'`
    expect(await asTreatment.query(api.learnV2Teaching.getMission, {
      contract,
      learningVoidId: enrolled.learningVoidId,
    })).toEqual({
      status: 'unavailable',
      recovery: 'calibration_state',
    })

    const calAfterComplete = await asTreatment.query(api.learnV2Teaching.getCalibrationState, {
      contract,
      learningVoidId: enrolled.learningVoidId,
    })
    if (calAfterComplete.status !== 'available') throw new Error('Expected calibration state after complete')
    expect(calAfterComplete.calibrationState.learningVoid.status).toBe('plan_review')
    expect(calAfterComplete.calibrationState.calibration.completed).toBe(true)

    // 9. Complete treatment `createPlanPreview` + `acceptPlanPreview`
    const previewRes = await asTreatment.mutation(api.learnV2Teaching.createPlanPreview, {
      contract,
      learningVoidId: calAfterComplete.calibrationState.learningVoid._id,
      blueprintRevisionId: calAfterComplete.calibrationState.currentBlueprint._id,
      expectedVoidRevision: calAfterComplete.calibrationState.learningVoid.revision,
      expectedBlueprintRecordRevision: calAfterComplete.calibrationState.currentBlueprint.recordRevision,
      idempotencyKey: 'cs-foundations-treatment-plan-preview',
      schedulingInput: {
        version: 'learn-v2.schedule-input.v1',
        timezone: 'America/Toronto',
        startLocalDate: '2026-12-16',
        targetLocalDate: null,
        sessionMinutes: 60,
        availability: [
          { weekday: 1, start: '18:00', end: '20:00' },
          { weekday: 3, start: '18:00', end: '20:00' },
          { weekday: 6, start: '10:00', end: '12:00' },
        ],
        blackoutDates: [],
        reviewIntervalsDays: [1, 3],
        minRestMinutes: 720,
      },
    })
    expect(previewRes).toMatchObject({
      status: 'ok',
      contract,
      receipt: { status: 'draft', feasibility: 'feasible' },
    })
    if (previewRes.status !== 'ok') throw new Error('Expected treatment createPlanPreview ok')
    if (!previewRes.receipt._id || previewRes.receipt.recordRevision === undefined) {
      throw new Error('Expected plan preview receipt id and recordRevision')
    }

    const acceptedPlanRes = await asTreatment.mutation(api.learnV2Teaching.acceptPlanPreview, {
      contract,
      studyPlanRevisionId: previewRes.receipt._id as Id<'studyPlanRevisions'>,
      expectedVoidRevision: calAfterComplete.calibrationState.learningVoid.revision,
      expectedPlanRecordRevision: previewRes.receipt.recordRevision,
      idempotencyKey: 'cs-foundations-treatment-plan-accept',
    })
    expect(acceptedPlanRes).toMatchObject({
      status: 'ok',
      contract,
      receipt: { status: 'accepted' },
    })

    // Once scheduled, treatment `getMission` drops `recovery: 'calibration_state'` and returns plain `{ status: 'unavailable' }`
    expect(await asTreatment.query(api.learnV2Teaching.getMission, {
      contract,
      learningVoidId: enrolled.learningVoidId,
    })).toEqual({ status: 'unavailable' })
    const calAfterAccept = await asTreatment.query(api.learnV2Teaching.getCalibrationState, {
      contract,
      learningVoidId: enrolled.learningVoidId,
    })
    expect(calAfterAccept).toMatchObject({
      status: 'available',
      contract,
      calibrationState: {
        learningVoid: { _id: enrolled.learningVoidId, status: 'scheduled' },
        calibration: { completed: true },
      },
    })
  })

  test('fails closed on enrollInStarterTrack for corrupt membership, unapproved treatment epoch, and cross-cohort or pilot-scoped idempotency replay while keeping baseline/ordinary unstamped (P1 B4)', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(BASE_TIME)
    const [contract] = LEARN_TEACHING_CONTRACTS
    const csTrack = FLAGSHIP_STARTER_TRACKS.find(item => item.slug === 'cs-foundations')!

    // 1. Corrupt `learnTeachingMembership` fails closed with ZERO DB writes
    const tCorrupt = convexTest(schema, modules)
    const corruptUserId = await seedStarterLearner(tCorrupt)
    await seedVerifiedStarterSource(tCorrupt, csTrack.sources[0]!, { digest: 'a1'.repeat(32), excerpt: 'Verified CS text.' })
    await tCorrupt.run(async (ctx) => {
      await ctx.db.patch(corruptUserId, {
        learnTeachingMembership: {
          version: LEARN_TEACHING_MEMBERSHIP_VERSION,
          arm: 'treatment',
          epochId: M1_CLOSED_BETA_TEACHING_EPOCH_ID,
          digest: 'not-a-sha256-digest',
          boundAt: BASE_TIME,
        },
      })
    })
    await expect(
      tCorrupt.withIdentity(STARTER_LEARNER).mutation(api.learnM3StarterTracks.enrollInStarterTrack, {
        slug: 'cs-foundations',
        idempotencyKey: 'corrupt-membership-key',
      }),
    ).rejects.toThrow(/Teaching membership is invalid/i)
    expect(await tCorrupt.run(ctx => ctx.db.query('learningVoids').collect())).toHaveLength(0)

    // 2. Unapproved treatment epoch fails closed with ZERO DB writes
    const tUnapproved = convexTest(schema, modules)
    const unapprovedUserId = await seedStarterLearner(tUnapproved)
    await seedVerifiedStarterSource(tUnapproved, csTrack.sources[0]!, { digest: 'a2'.repeat(32), excerpt: 'Verified CS text.' })
    await tUnapproved.run(async (ctx) => {
      await ctx.db.patch(unapprovedUserId, {
        learnTeachingMembership: {
          version: LEARN_TEACHING_MEMBERSHIP_VERSION,
          arm: 'treatment',
          epochId: 'learn-v2.unapproved.epoch.99',
          digest: `sha256:${'f'.repeat(64)}`,
          boundAt: BASE_TIME,
        },
      })
    })
    await expect(
      tUnapproved.withIdentity(STARTER_LEARNER).mutation(api.learnM3StarterTracks.enrollInStarterTrack, {
        slug: 'cs-foundations',
        idempotencyKey: 'unapproved-epoch-key',
      }),
    ).rejects.toThrow(/Starter track enrollment is unavailable/i)
    expect(await tUnapproved.run(ctx => ctx.db.query('learningVoids').collect())).toHaveLength(0)

    // 3. Explicit baseline account remains unstamped ordinary, and cross-cohort idempotency replay fails closed
    const tCross = convexTest(schema, modules)
    const crossUserId = await seedStarterLearner(tCross)
    await seedVerifiedStarterSource(tCross, csTrack.sources[0]!, { digest: 'a3'.repeat(32), excerpt: 'Verified CS text.' })
    await tCross.run(async (ctx) => {
      await ctx.db.patch(crossUserId, {
        learnTeachingMembership: {
          version: LEARN_TEACHING_MEMBERSHIP_VERSION,
          arm: 'baseline',
          epochId: M1_CLOSED_BETA_TEACHING_EPOCH_ID,
          digest: M1_CLOSED_BETA_TEACHING_EPOCH_DIGEST,
          boundAt: BASE_TIME,
        },
      })
    })
    const asLearner = tCross.withIdentity(STARTER_LEARNER)
    const baselineEnrolled = await asLearner.mutation(api.learnM3StarterTracks.enrollInStarterTrack, {
      slug: 'cs-foundations',
      idempotencyKey: 'cross-cohort-shared-key',
    })
    if (!('enrolled' in baselineEnrolled) || !baselineEnrolled.enrolled) throw new Error('Expected baseline enrollment')
    const baselineVoid = await tCross.run(ctx => ctx.db.get(baselineEnrolled.learningVoidId!))
    expect(baselineVoid?.teachingExecutionRef).toBeUndefined()
    expect(await asLearner.query(api.learnV2Journey.listHub, {})).toMatchObject({
      items: [{ _id: baselineEnrolled.learningVoidId }],
    })
    expect(await asLearner.query(api.learnV2Teaching.listHub, { contract })).toEqual({ status: 'unavailable' })

    // Rebinding account to treatment must refuse replaying the ordinary receipt (zero cross-cohort lineage mixing)
    await tCross.run(async (ctx) => {
      await ctx.db.patch(crossUserId, {
        learnTeachingMembership: {
          version: LEARN_TEACHING_MEMBERSHIP_VERSION,
          arm: 'treatment',
          epochId: M1_CLOSED_BETA_TEACHING_EPOCH_ID,
          digest: M1_CLOSED_BETA_TEACHING_EPOCH_DIGEST,
          boundAt: BASE_TIME + 1_000,
        },
      })
    })
    await expect(
      asLearner.mutation(api.learnM3StarterTracks.enrollInStarterTrack, {
        slug: 'cs-foundations',
        idempotencyKey: 'cross-cohort-shared-key',
      }),
    ).rejects.toThrow(/Learning Void is unavailable/i)

    // Pilot-scoped receipt/void must also fail closed on replay (both treatment and ordinary/baseline callers)
    const pilotKey = 'pilot-scoped-replay-key'
    const treatmentEnrolled = await asLearner.mutation(api.learnM3StarterTracks.enrollInStarterTrack, {
      slug: 'cs-foundations',
      idempotencyKey: pilotKey,
    })
    if (!('enrolled' in treatmentEnrolled) || !treatmentEnrolled.enrolled) throw new Error('Expected treatment enrollment')
    await tCross.run(async (ctx) => {
      await ctx.db.patch(treatmentEnrolled.learningVoidId!, { pilotScoped: true })
    })
    await expect(
      asLearner.mutation(api.learnM3StarterTracks.enrollInStarterTrack, {
        slug: 'cs-foundations',
        idempotencyKey: pilotKey,
      }),
    ).rejects.toThrow(/Learning Void is unavailable/i)

    // Ordinary/baseline caller replaying an unstamped pilot-scoped void or receipt MUST ALSO fail closed
    await tCross.run(async (ctx) => {
      await ctx.db.patch(crossUserId, {
        learnTeachingMembership: {
          version: LEARN_TEACHING_MEMBERSHIP_VERSION,
          arm: 'baseline',
          epochId: M1_CLOSED_BETA_TEACHING_EPOCH_ID,
          digest: M1_CLOSED_BETA_TEACHING_EPOCH_DIGEST,
          boundAt: BASE_TIME + 2_000,
        },
      })
      await ctx.db.patch(baselineEnrolled.learningVoidId!, { pilotScoped: true })
    })
    await expect(
      asLearner.mutation(api.learnM3StarterTracks.enrollInStarterTrack, {
        slug: 'cs-foundations',
        idempotencyKey: 'cross-cohort-shared-key',
      }),
    ).rejects.toThrow(/Learning Void is unavailable/i)

    await tCross.run(async (ctx) => {
      await ctx.db.patch(baselineEnrolled.learningVoidId!, { pilotScoped: undefined })
      const receipts = await ctx.db
        .query('learnLifecycleReceipts')
        .withIndex('by_userId_and_idempotencyKey', q =>
          q.eq('userId', STARTER_LEARNER.tokenIdentifier).eq('idempotencyKey', 'cross-cohort-shared-key'))
        .collect()
      for (const r of receipts) {
        await ctx.db.patch(r._id, { pilotScoped: true })
      }
    })
    await expect(
      asLearner.mutation(api.learnM3StarterTracks.enrollInStarterTrack, {
        slug: 'cs-foundations',
        idempotencyKey: 'cross-cohort-shared-key',
      }),
    ).rejects.toThrow(/Learning Void is unavailable/i)
  })
})
