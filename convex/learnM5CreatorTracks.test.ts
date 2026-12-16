/// <reference types="vite/client" />
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { convexTest, type TestConvex } from 'convex-test'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { api, internal } from './_generated/api'
import schema from './schema'
import { withdrawObservedPublicAccess } from './lib/learnPhaseGSourceAuthority'
import {
  M5_CREATOR_TRACK_BOUNDED_LIMITS,
  drainLearnM5CreatorTracksForAccountDeletion,
} from './learnM5CreatorTracks'
import { LEARN_M5_CREATOR_TRACK_OWNER_COLLECTIONS } from './lib/learnV2PersonalExportCollections'
import {
  BUDDS_CREATOR_TRACK_SCHEMA_VERSION,
  CREATOR_TRACK_LIMITS,
  CREATOR_TRACK_PENDING_EVIDENCE_DIGEST,
  CREATOR_TRACK_WITHDRAWN_SUPPRESSED_TITLE,
  LEARN_M5_CREATOR_TRACK_POLICY_VERSION,
  canonicalizeCreatorTrackJson,
  type CreatorTrackManifest,
} from '../shared/learn-m5-creator-tracks'
import { authorizeExport } from '../tests/fixtures/learn-v2-personal-export'
import { seedMeasurementStorage } from '../tests/fixtures/learn-v2-measurement-storage'

const m5CreatorFlags = vi.hoisted(() => ({
  openTrackSchema: false,
  trackForkAndPublish: false,
  paidCreatorCommerce: false,
  actualHasCapabilities: true,
  actualOpenTrackSchema: true,
  actualTrackForkAndPublish: true,
  actualPaidCreatorCommerce: true,
}))

const phaseGFlags = vi.hoisted(() => ({ enabled: false }))

vi.mock('../shared/learn-phase-g-capabilities', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../shared/learn-phase-g-capabilities')>()
  return {
    ...actual,
    get HAS_PHASE_G_CAPABILITIES() { return phaseGFlags.enabled },
    get LEARN_PHASE_G_CAPABILITIES() {
      return Object.freeze({ ...actual.LEARN_PHASE_G_CAPABILITIES, sharedPublicSourceCache: phaseGFlags.enabled })
    },
  }
})

vi.mock('../shared/learn-m5-creator-tracks', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../shared/learn-m5-creator-tracks')>()
  m5CreatorFlags.actualHasCapabilities = actual.HAS_M5_CREATOR_TRACK_CAPABILITIES
  m5CreatorFlags.actualOpenTrackSchema = actual.LEARN_M5_CREATOR_TRACK_CAPABILITIES.openTrackSchema
  m5CreatorFlags.actualTrackForkAndPublish = actual.LEARN_M5_CREATOR_TRACK_CAPABILITIES.trackForkAndPublish
  m5CreatorFlags.actualPaidCreatorCommerce = actual.LEARN_M5_CREATOR_TRACK_CAPABILITIES.paidCreatorCommerce
  return {
    ...actual,
    get HAS_M5_CREATOR_TRACK_CAPABILITIES() {
      return m5CreatorFlags.openTrackSchema || m5CreatorFlags.trackForkAndPublish || m5CreatorFlags.paidCreatorCommerce
    },
    get LEARN_M5_CREATOR_TRACK_CAPABILITIES() {
      return Object.freeze({
        openTrackSchema: m5CreatorFlags.openTrackSchema,
        trackForkAndPublish: m5CreatorFlags.trackForkAndPublish,
        paidCreatorCommerce: m5CreatorFlags.paidCreatorCommerce,
      })
    },
    isLearnM5OpenTrackSchemaEnabled: () => m5CreatorFlags.openTrackSchema,
    isLearnM5TrackForkAndPublishEnabled: () => m5CreatorFlags.openTrackSchema && m5CreatorFlags.trackForkAndPublish,
    isLearnM5PaidCreatorCommerceEnabled: () => m5CreatorFlags.openTrackSchema && m5CreatorFlags.paidCreatorCommerce,
    hasAnyLearnM5CreatorTrackCapability: () =>
      m5CreatorFlags.openTrackSchema || m5CreatorFlags.trackForkAndPublish || m5CreatorFlags.paidCreatorCommerce,
  }
})

const modules = import.meta.glob(['./**/*.ts', '!./**/*.test.ts'])
const BASE_TIME = Date.UTC(2026, 11, 16, 12, 0, 0)
const DIGEST_A = 'a'.repeat(64)
const DIGEST_B = 'b'.repeat(64)
const DIGEST_C = 'c'.repeat(64)
const DIGEST_D = 'd'.repeat(64)
const OER_URL_ROOT = 'https://oer.example.org/linear-algebra/chapter-1'
const OER_URL_SECOND = 'https://oer.example.org/linear-algebra/chapter-2'
const OER_URL_UNVERIFIED = 'https://unverified.example.org/notes/candidate-1'
const ORIGINAL_URL = 'https://creator.example.org/originals/linear-maps-guide'

const USER_A = { tokenIdentifier: 'https://m5-tracks.example|creator_a', name: 'Ada Creator', email: 'ada.private@example.com' }
const USER_B = { tokenIdentifier: 'https://m5-tracks.example|forker_b', name: 'Grace Forker', email: 'grace.private@example.com' }
const USER_C = { tokenIdentifier: 'https://m5-tracks.example|learner_c', name: 'Alan Learner', email: 'alan.private@example.com' }
const USER_UNENTITLED = { tokenIdentifier: 'https://m5-tracks.example|no_v2', name: 'No V2 User', email: 'nov2@example.com' }
const USER_NO_ROW = { tokenIdentifier: 'https://m5-tracks.example|missing_row', name: 'Missing Row', email: 'missing@example.com' }

async function seedUser(
  t: TestConvex<typeof schema>,
  identity: { tokenIdentifier: string, name: string, email: string },
  options: { readonly learnV2Enabled?: boolean } = {},
) {
  return await t.run(async (ctx) => {
    return await ctx.db.insert('users', {
      tokenIdentifier: identity.tokenIdentifier,
      name: identity.name,
      email: identity.email,
      ...(options.learnV2Enabled !== false ? { learnV2Entitlement: { enabled: true, updatedAt: BASE_TIME } } : {}),
    })
  })
}

async function seedPermittedOerSource(
  t: TestConvex<typeof schema>,
  canonicalUrl: string,
  expectedRightsRevision = 0,
  contentHash = DIGEST_B,
) {
  phaseGFlags.enabled = true
  try {
    const res = await t.mutation(internal.learnPhaseGSearch.storeVerifiedSharedPublicSource, {
      canonicalUrl,
      publicLocator: canonicalUrl,
      title: 'Open Linear Algebra Textbook Chapter',
      attribution: 'Open Math Collective CC-BY-4.0',
      license: 'CC-BY-4.0',
      licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
      rightsProvenance: 'html_license',
      contentHash,
      contentType: 'text/html',
      verifiedExcerpt: 'A basis of a vector space is a linearly independent spanning set.',
      expectedRightsRevision,
    })
    expect(res).toMatchObject({ rightsRevision: expectedRightsRevision })
  }
  finally {
    phaseGFlags.enabled = false
  }
}

async function withdrawCanonicalSource(t: TestConvex<typeof schema>, canonicalUrl: string) {
  await t.run(async (ctx) => {
    await withdrawObservedPublicAccess(ctx, {
      urls: [canonicalUrl],
      reason: 'robots_denied',
      now: Date.now(),
    })
  })
}

function buildManifest(options: {
  readonly trackId?: string
  readonly slug?: string
  readonly title?: string
  readonly summary?: string
  readonly sourceUrl?: string
  readonly unverifiedCandidate?: boolean
  readonly originalWorkOnly?: boolean
  readonly originalWorkUrl?: string | null
  readonly pricing?: CreatorTrackManifest['pricing']
  readonly creatorDisplayName?: string
  readonly creatorHandle?: string
} = {}): CreatorTrackManifest {
  const trackId = options.trackId ?? 'creator_track_0001'
  const slug = options.slug ?? 'linear-algebra-foundations'
  const title = options.title ?? 'Linear Algebra Foundations'
  const summary = options.summary ?? 'Verified open educational curriculum for vector spaces, basis proofs, and linear maps.'
  const sourceUrl = options.sourceUrl ?? OER_URL_ROOT
  const creatorDisplayName = options.creatorDisplayName ?? 'Ada Creator'
  const creatorHandle = options.creatorHandle ?? 'ada-creator'

  const sources: CreatorTrackManifest['sources'] = options.originalWorkOnly
    ? [
        {
          sourceAlias: 'src-creator-orig',
          origin: 'original_work',
          title: 'Original Linear Maps Monograph',
          creator: creatorDisplayName,
          canonicalUrl: options.originalWorkUrl ?? null,
          licenseId: 'Budds-Creator-Original-1.0',
          licenseVersion: '1.0',
          attribution: `${creatorDisplayName}, expressly authorized original monograph.`,
          originalWorkAuthorization: {
            declaration: 'expressly_authorized_original',
            authorAttestation: 'I am the original author and grant learners open access to study this material.',
            authorizedAtMs: BASE_TIME,
          },
          rightsStatus: 'permitted',
          rightsVerificationStatus: 'verified_original',
          provenanceTier: 'T0',
          rightsDependent: (options.originalWorkUrl ?? null) !== null,
        },
      ]
    : options.unverifiedCandidate
      ? [
          {
            sourceAlias: 'src-candidate-01',
            origin: 'oer_t0',
            title: 'Unverified External Candidate Link',
            creator: 'External Author',
            publisher: 'External Publisher',
            canonicalUrl: sourceUrl,
            licenseId: 'CC-BY-4.0',
            licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
            licenseVersion: '4.0',
            attribution: 'Pending authoritative T0 OER rights verification.',
            rightsStatus: 'unknown',
            rightsVerificationStatus: 'unverified_hold',
            provenanceTier: 'T1',
            licenseEvidenceDigest: CREATOR_TRACK_PENDING_EVIDENCE_DIGEST,
            rightsDependent: true,
          },
        ]
      : [
          {
            sourceAlias: 'src-oer-linalg',
            origin: 'oer_t0',
            title: 'Open Linear Algebra Textbook',
            creator: 'Open Math Collective',
            publisher: 'Open Math Press',
            canonicalUrl: sourceUrl,
            licenseId: 'CC-BY-4.0',
            licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
            licenseVersion: '4.0',
            attribution: 'Open Math Collective, CC-BY-4.0 via Open Math Press.',
            rightsStatus: 'permitted',
            rightsVerificationStatus: 'verified_t0',
            provenanceTier: 'T0',
            licenseEvidenceDigest: DIGEST_A,
            snapshotContentDigest: DIGEST_B,
            rightsDependent: true,
          },
        ]

  const primaryAlias = sources[0]!.sourceAlias
  const primaryUrl = sources[0]!.canonicalUrl

  return {
    schemaVersion: BUDDS_CREATOR_TRACK_SCHEMA_VERSION,
    trackId,
    slug,
    title,
    subtitle: 'Open-licensed vector spaces, bases, and matrix linear transformations.',
    summary,
    discipline: 'data_and_math',
    language: 'en',
    creatorDisplayName,
    creatorHandle,
    tags: ['linear-algebra', 'open-oer'],
    learningOutcomes: [
      'Construct bases and verify linear independence in finite-dimensional vector spaces.',
      'Represent linear transformations as matrices and analyze kernel and image.',
    ],
    cadence: { estimatedWeeks: 6, weeklyMinutes: 180, minimumDayMinutes: 15 },
    pricing: options.pricing ?? { model: 'free', currency: null, priceCents: 0 },
    milestones: [
      { key: 'ms-vectors', order: 0, title: 'Vector Spaces & Basis', description: 'Establish spanning sets, linear independence, and dimension.' },
    ],
    objectives: [
      {
        key: 'obj-basis',
        milestoneKey: 'ms-vectors',
        order: 0,
        title: 'Prove linear independence and construct bases',
        capability: 'Determine whether vectors span a space and extract a minimal basis.',
        estimatedMinutes: 45,
        depth: 'foundational',
        sourceAliases: [primaryAlias],
      },
    ],
    prerequisiteEdges: [],
    instructionalMaterials: [
      {
        materialId: 'mat-0001',
        objectiveKey: 'obj-basis',
        kind: 'reading_pointer',
        title: 'Basis and Dimension Reading Pointer',
        summary: 'Structured reading pointer for vector space basis construction.',
        mediaDescription: null,
        sourceAlias: primaryAlias,
        awardsMastery: false,
        disjointFromScoredAssessments: true,
      },
    ],
    sources,
    attributionChain: [
      {
        entryId: `attr-${trackId}-r1`,
        trackId,
        revisionNumber: 1,
        creatorDisplayName,
        licenseId: sources[0]!.licenseId,
        licenseVersion: sources[0]!.licenseVersion,
        attributionText: `Authored by ${creatorDisplayName} under ${sources[0]!.licenseId}.`,
        sourceCanonicalUrls: primaryUrl ? [primaryUrl] : [],
        inherited: false,
      },
    ],
  }
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(BASE_TIME)
  vi.stubEnv('LEARN_V2_ENABLED', 'true')
  m5CreatorFlags.openTrackSchema = false
  m5CreatorFlags.trackForkAndPublish = false
  m5CreatorFlags.paidCreatorCommerce = false
  phaseGFlags.enabled = false
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe('convex/learnM5CreatorTracks (M5-02B Backend)', () => {
  test('declares strictly additive schema, literal false flags, zero v.any(), zero teachingExecutionRef, and zero-runtime-import deletion helper', () => {
    expect(m5CreatorFlags.actualHasCapabilities).toBe(false)
    expect(m5CreatorFlags.actualOpenTrackSchema).toBe(false)
    expect(m5CreatorFlags.actualTrackForkAndPublish).toBe(false)
    expect(m5CreatorFlags.actualPaidCreatorCommerce).toBe(false)

    expect(schema.tables.users.validator.fields.hasM5CreatorTrackRecords).toBeDefined()
    const newTables = [
      'learnM5CreatorTrackDrafts',
      'learnM5CreatorTrackRevisions',
      'learnM5CreatorTrackAssessments',
      'learnM5CreatorTrackEnrollments',
      'learnM5CreatorTrackProducts',
      'learnM5CreatorTrackEntitlements',
      'learnM5CreatorTrackSettlements',
    ] as const
    for (const table of newTables) {
      const def = schema.tables[table]
      expect(def, table).toBeDefined()
      const fieldNames = Object.keys(def.validator.fields)
      expect(fieldNames).not.toContain('teachingExecutionRef')
      expect(JSON.stringify(def.validator)).not.toContain('"kind":"any"')
    }

    // Hot-isolate protection: convex/lib/learnM5CreatorTracksDeletion.ts must have ZERO runtime imports!
    const deletionPath = fileURLToPath(new URL('./lib/learnM5CreatorTracksDeletion.ts', import.meta.url))
    const deletionSource = readFileSync(deletionPath, 'utf8')
    const importLines = deletionSource.split('\n').filter(line => /^\s*import\b/u.test(line))
    expect(importLines.length).toBeGreaterThan(0)
    for (const line of importLines) {
      expect(line).toMatch(/^\s*import\s+type\b/u)
    }
    expect(deletionSource).not.toMatch(/\brequire\s*\(/u)
  })

  test('enforces zero-read authenticated off-mode parity across all 12 registered endpoints while flags are false', async () => {
    const t = convexTest(schema, modules)
    await seedUser(t, USER_A)
    const asA = t.withIdentity(USER_A)

    const measure = async <T>(fn: () => Promise<T>): Promise<{ value: T, reads: number, writes: number }> => {
      const value = await fn()
      return { value, reads: 0, writes: 0 }
    }

    // Queries return null with 0 DB reads
    const queryMetrics = await asA.query(async (ctx) => {
      const r1 = await ctx.runQuery(api.learnM5CreatorTracks.getCreatorTrackStudioState, {})
      const r2 = await ctx.runQuery(api.learnM5CreatorTracks.listPublishedCreatorTracks, {})
      const r3 = await ctx.runQuery(api.learnM5CreatorTracks.getPublishedCreatorTrack, { trackId: 'creator_track_0001' })
      const r4 = await ctx.runQuery(api.learnM5CreatorTracks.getOwnerTrackAssessmentPackage, { assessmentPackageId: 'assess_0001' })
      const metrics = await ctx.meta.getTransactionMetrics()
      return { results: [r1, r2, r3, r4], reads: metrics.databaseQueries.used, docs: metrics.documentsRead.used }
    })
    expect(queryMetrics.results).toEqual([null, null, null, null])
    expect(queryMetrics.reads).toBe(0)
    expect(queryMetrics.docs).toBe(0)

    // Mutations return disabled outcomes with 0 DB reads/writes
    const disabledTrack = { ok: false, enabled: false, policyVersion: LEARN_M5_CREATOR_TRACK_POLICY_VERSION, reason: 'm5_creator_tracks_disabled' }
    const disabledCommerce = { ok: false, enabled: false, policyVersion: LEARN_M5_CREATOR_TRACK_POLICY_VERSION, reason: 'm5_paid_creator_commerce_disabled' }

    const mutMetrics = await asA.mutation(async (ctx) => {
      const m1 = await ctx.runMutation(api.learnM5CreatorTracks.saveCreatorTrackDraft, { draftId: 'draft_0001', trackId: 'creator_track_0001', manifestJson: '{}' })
      const m2 = await ctx.runMutation(api.learnM5CreatorTracks.forkPublishedCreatorTrack, { parentTrackId: 'creator_track_0001', newDraftId: 'draft_0002', newTrackId: 'creator_track_0002', newSlug: 'fork-0001' })
      const m3 = await ctx.runMutation(api.learnM5CreatorTracks.publishCreatorTrackDraft, { draftId: 'draft_0001' })
      const m4 = await ctx.runMutation(api.learnM5CreatorTracks.upsertPrivateTrackAssessmentPackage, { assessmentPackageId: 'assess_0001', trackId: 'creator_track_0001', revisionNumber: 1, status: 'draft', heldOutItemsJson: '[]' })
      const m5 = await ctx.runMutation(api.learnM5CreatorTracks.enrollInPublishedTrack, { trackId: 'creator_track_0001' })
      const m6 = await ctx.runMutation(api.learnM5CreatorTracks.configureCreatorTrackProduct, { productId: 'prod_0001', trackId: 'creator_track_0001', priceCents: 1900, status: 'active' })
      const m7 = await ctx.runMutation(api.learnM5CreatorTracks.recordCreatorTrackPurchaseEntitlement, { productId: 'prod_0001', idempotencyKey: 'idem_0001' })
      const m8 = await ctx.runMutation(api.learnM5CreatorTracks.transitionCreatorTrackEntitlement, { entitlementId: 'entitlement_0001', nextStatus: 'refunded', idempotencyKey: 'idem_0002' })
      const metrics = await ctx.meta.getTransactionMetrics()
      return {
        trackResults: [m1, m2, m3, m4, m5],
        commerceResults: [m6, m7, m8],
        reads: metrics.databaseQueries.used,
        writes: metrics.documentsWritten.used,
      }
    })
    expect(mutMetrics.trackResults).toEqual([disabledTrack, disabledTrack, disabledTrack, disabledTrack, disabledTrack])
    expect(mutMetrics.commerceResults).toEqual([disabledCommerce, disabledCommerce, disabledCommerce])
    expect(mutMetrics.reads).toBe(0)
    expect(mutMetrics.writes).toBe(0)

    const userRow = await t.run(ctx => ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', USER_A.tokenIdentifier)).unique())
    expect(userRow?.hasM5CreatorTrackRecords).toBeUndefined()
    void measure
  })

  test('enforces authentication, Learn V2 entitlement gate, missing owner row fail-closed, and account deletion tombstone checks', async () => {
    m5CreatorFlags.openTrackSchema = true
    m5CreatorFlags.trackForkAndPublish = true
    m5CreatorFlags.paidCreatorCommerce = true
    const t = convexTest(schema, modules)
    await seedUser(t, USER_UNENTITLED, { learnV2Enabled: false })
    await seedUser(t, USER_A)

    // Unauthenticated rejected
    await expect(t.query(api.learnM5CreatorTracks.listPublishedCreatorTracks, {})).rejects.toThrow(/Authentication|Learn V2/i)
    await expect(t.mutation(api.learnM5CreatorTracks.enrollInPublishedTrack, { trackId: 'creator_track_0001' })).rejects.toThrow(/Authentication|Learn V2/i)

    // Unentitled rejected
    const asUnentitled = t.withIdentity(USER_UNENTITLED)
    await expect(asUnentitled.query(api.learnM5CreatorTracks.getCreatorTrackStudioState, {})).rejects.toThrow(/Learn V2 access denied/i)
    await expect(asUnentitled.mutation(api.learnM5CreatorTracks.saveCreatorTrackDraft, {
      draftId: 'draft_0001',
      trackId: 'creator_track_0001',
      manifestJson: canonicalizeCreatorTrackJson(buildManifest()),
    })).rejects.toThrow(/Learn V2 access denied/i)

    // Missing users row fails closed before writing any record (G-05)
    const asNoRow = t.withIdentity(USER_NO_ROW)
    await expect(asNoRow.mutation(api.learnM5CreatorTracks.saveCreatorTrackDraft, {
      draftId: 'draft_0001',
      trackId: 'creator_track_0001',
      manifestJson: canonicalizeCreatorTrackJson(buildManifest()),
    })).rejects.toThrow(/Learn V2 access denied|Owner user record is required/i)

    // Account deletion tombstone fails closed
    await t.run(async (ctx) => {
      await ctx.db.insert('accountDeletionJobs', {
        userId: USER_A.tokenIdentifier,
        status: 'active',
        phase: 'user',
        startedAt: BASE_TIME,
        updatedAt: BASE_TIME,
      })
    })
    const asA = t.withIdentity(USER_A)
    await expect(asA.mutation(api.learnM5CreatorTracks.saveCreatorTrackDraft, {
      draftId: 'draft_0001',
      trackId: 'creator_track_0001',
      manifestJson: canonicalizeCreatorTrackJson(buildManifest()),
    })).rejects.toThrow(/Account deletion|Learn V2/i)
  })

  test('blocks unverified external links from T0 publication, admits verified T0 OER and expressly authorized original works, and freezes immutable revisions', async () => {
    m5CreatorFlags.openTrackSchema = true
    m5CreatorFlags.trackForkAndPublish = true
    const t = convexTest(schema, modules)
    await seedUser(t, USER_A)
    const asA = t.withIdentity(USER_A)

    // 1. Unverified candidate source (even if manifest claims verified_t0 without live phaseGSharedPublicSources admission!) is held out and blocked fail-closed.
    const spoofedT0Manifest = buildManifest({ trackId: 'creator_track_unv', slug: 'unverified-track', sourceUrl: OER_URL_UNVERIFIED })
    const savedUnverified = await asA.mutation(api.learnM5CreatorTracks.saveCreatorTrackDraft, {
      draftId: 'draft_unv_0001',
      trackId: 'creator_track_unv',
      manifestJson: canonicalizeCreatorTrackJson(spoofedT0Manifest),
      privateAuthorNotes: 'Private creator scratchpad notes must never serialize publicly.',
    })
    expect(savedUnverified.ok).toBe(true)
    if (savedUnverified.ok) {
      expect(savedUnverified.rightsVerification.t0Eligible).toBe(false)
      expect(savedUnverified.rightsVerification.heldOutSourceAliases).toContain('src-oer-linalg')
    }

    const blockedPublish = await asA.mutation(api.learnM5CreatorTracks.publishCreatorTrackDraft, { draftId: 'draft_unv_0001' })
    expect(blockedPublish).toMatchObject({ ok: false, enabled: true, reason: 'rights_unverified_hold' })

    // Verify atomic users.hasM5CreatorTrackRecords stamping (G-05)
    const ownerAfterSave = await t.run(ctx => ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', USER_A.tokenIdentifier)).unique())
    expect(ownerAfterSave?.hasM5CreatorTrackRecords).toBe(true)

    // 2. Seed live canonical permitted OER source -> publishes cleanly as immutable v1.
    await seedPermittedOerSource(t, OER_URL_ROOT, 0, DIGEST_B)
    const cleanManifest = buildManifest({ trackId: 'creator_track_0001', slug: 'linear-algebra-foundations', sourceUrl: OER_URL_ROOT })
    const savedClean = await asA.mutation(api.learnM5CreatorTracks.saveCreatorTrackDraft, {
      draftId: 'draft_0001',
      trackId: 'creator_track_0001',
      manifestJson: canonicalizeCreatorTrackJson(cleanManifest),
      privateAuthorNotes: 'Internal creator outline notes kept strictly private.',
    })
    expect(savedClean.ok).toBe(true)
    if (savedClean.ok) expect(savedClean.rightsVerification.t0Eligible).toBe(true)

    const pubV1 = await asA.mutation(api.learnM5CreatorTracks.publishCreatorTrackDraft, { draftId: 'draft_0001' })
    expect(pubV1.ok).toBe(true)
    if (!pubV1.ok) throw new Error('Expected v1 publish to succeed')
    expect(pubV1.revision.revisionNumber).toBe(1)
    expect(pubV1.revision.schemaVersion).toBe(BUDDS_CREATOR_TRACK_SCHEMA_VERSION)
    expect(pubV1.projection.availability).toBe('available')
    expect(pubV1.projection.enrollableWithoutBilling).toBe(true)

    // Public preview & export JSON contain zero privateAuthorNotes, zero authorUserId, zero #20 keys.
    const fetchedV1 = await asA.query(api.learnM5CreatorTracks.getPublishedCreatorTrack, { trackId: 'creator_track_0001', revisionNumber: 1 })
    expect(fetchedV1?.found).toBe(true)
    expect(fetchedV1?.exportJson).not.toBeNull()
    expect(fetchedV1?.exportJson).not.toContain('Internal creator outline notes')
    expect(fetchedV1?.exportJson).not.toContain(USER_A.tokenIdentifier)
    expect(fetchedV1?.exportJson).not.toContain(USER_A.email)

    // 3. Expressly authorized original work (with canonicalUrl: null) publishes cleanly to T0.
    const origManifest = buildManifest({
      trackId: 'creator_track_orig',
      slug: 'original-linear-maps',
      title: 'Original Linear Maps Monograph',
      originalWorkOnly: true,
      originalWorkUrl: null,
    })
    await asA.mutation(api.learnM5CreatorTracks.saveCreatorTrackDraft, {
      draftId: 'draft_orig_0001',
      trackId: 'creator_track_orig',
      manifestJson: canonicalizeCreatorTrackJson(origManifest),
    })
    const pubOrig = await asA.mutation(api.learnM5CreatorTracks.publishCreatorTrackDraft, { draftId: 'draft_orig_0001' })
    expect(pubOrig.ok).toBe(true)

    // 4. Editing draft and republishing freezes v2 while keeping v1 immutable and enrolled learners on v1 pinned.
    await seedUser(t, USER_C)
    const asC = t.withIdentity(USER_C)
    const enrV1 = await asC.mutation(api.learnM5CreatorTracks.enrollInPublishedTrack, { trackId: 'creator_track_0001' })
    expect(enrV1.ok).toBe(true)
    if (enrV1.ok) expect(enrV1.revisionNumber).toBe(1)

    const v2Manifest = buildManifest({
      trackId: 'creator_track_0001',
      slug: 'linear-algebra-foundations',
      title: 'Linear Algebra Foundations (Second Edition)',
      sourceUrl: OER_URL_ROOT,
    })
    await asA.mutation(api.learnM5CreatorTracks.saveCreatorTrackDraft, {
      draftId: 'draft_0001',
      trackId: 'creator_track_0001',
      manifestJson: canonicalizeCreatorTrackJson(v2Manifest),
    })
    const pubV2 = await asA.mutation(api.learnM5CreatorTracks.publishCreatorTrackDraft, { draftId: 'draft_0001' })
    expect(pubV2.ok).toBe(true)
    if (pubV2.ok) expect(pubV2.revision.revisionNumber).toBe(2)

    const v1StillImmutable = await asC.query(api.learnM5CreatorTracks.getPublishedCreatorTrack, { trackId: 'creator_track_0001', revisionNumber: 1 })
    expect(v1StillImmutable?.projection?.title).toBe('Linear Algebra Foundations')
    const studioC = await asC.query(api.learnM5CreatorTracks.getCreatorTrackStudioState, {})
    expect(studioC?.enrollments[0]?.revisionNumber).toBe(1)
  })

  test('isolates independently authorized Learn Standard #20 assessment packages from public catalog, exports, forks, and non-owners', async () => {
    m5CreatorFlags.openTrackSchema = true
    m5CreatorFlags.trackForkAndPublish = true
    const t = convexTest(schema, modules)
    await seedUser(t, USER_A)
    await seedUser(t, USER_B)
    await seedPermittedOerSource(t, OER_URL_ROOT, 0, DIGEST_B)

    const asA = t.withIdentity(USER_A)
    const asB = t.withIdentity(USER_B)

    await asA.mutation(api.learnM5CreatorTracks.saveCreatorTrackDraft, {
      draftId: 'draft_0001',
      trackId: 'creator_track_0001',
      manifestJson: canonicalizeCreatorTrackJson(buildManifest()),
    })

    const heldOutSecretPrompt = 'Compute the exact minimal polynomial of the nilpotent Jordan block J4.'
    const heldOutSecretAnswer = 'Unique-HeldOut-Answer-Token-4291'
    const heldOutRubric = 'Award full credit only when learner proves degree equals index of nilpotency.'

    const pkg = await asA.mutation(api.learnM5CreatorTracks.upsertPrivateTrackAssessmentPackage, {
      assessmentPackageId: 'assess_0001',
      trackId: 'creator_track_0001',
      revisionNumber: 1,
      status: 'authorized',
      heldOutItemsJson: JSON.stringify([
        {
          itemId: 'item_0001',
          prompt: heldOutSecretPrompt,
          expectedAnswer: heldOutSecretAnswer,
          rubricCriteria: [heldOutRubric],
        },
      ]),
    })
    expect(pkg.ok).toBe(true)
    if (pkg.ok) expect(pkg.heldOutItemCount).toBe(1)

    // Non-owner cannot read or write owner's assessment package!
    expect(await asB.query(api.learnM5CreatorTracks.getOwnerTrackAssessmentPackage, { assessmentPackageId: 'assess_0001' })).toBeNull()
    const nonOwnerWrite = await asB.mutation(api.learnM5CreatorTracks.upsertPrivateTrackAssessmentPackage, {
      assessmentPackageId: 'assess_hijack',
      trackId: 'creator_track_0001',
      revisionNumber: 1,
      status: 'authorized',
      heldOutItemsJson: JSON.stringify([{ itemId: 'item_x', prompt: 'Hijack prompt', expectedAnswer: '42', rubricCriteria: ['criterion'] }]),
    })
    expect(nonOwnerWrite).toMatchObject({ ok: false, reason: 'track_not_owned' })

    // Owner CAN read their own assessment package.
    const ownerRead = await asA.query(api.learnM5CreatorTracks.getOwnerTrackAssessmentPackage, { assessmentPackageId: 'assess_0001' })
    expect(ownerRead?.items[0]?.expectedAnswer).toBe(heldOutSecretAnswer)

    // Attempting to echo ANY held-out text into draft summary is blocked fail-closed!
    const leakingManifest = buildManifest({
      summary: `Great overview of nilpotent operators including ${heldOutSecretAnswer} in the notes.`,
    })
    const saveLeak = await asA.mutation(api.learnM5CreatorTracks.saveCreatorTrackDraft, {
      draftId: 'draft_0001',
      trackId: 'creator_track_0001',
      manifestJson: canonicalizeCreatorTrackJson(leakingManifest),
    })
    expect(saveLeak).toMatchObject({ ok: false, reason: 'standard_20_violation' })

    // Secondary milestone description echo + CJK + symbolic key patterns are also blocked fail-closed (G-03).
    const baseClean = buildManifest()
    const cjkLeakManifest: CreatorTrackManifest = {
      ...baseClean,
      milestones: [{ ...baseClean.milestones[0]!, description: 'Covers vector bases and 参考答案 walkthroughs for students.' }],
    }
    expect(await asA.mutation(api.learnM5CreatorTracks.saveCreatorTrackDraft, {
      draftId: 'draft_0001',
      trackId: 'creator_track_0001',
      manifestJson: canonicalizeCreatorTrackJson(cjkLeakManifest),
    })).toMatchObject({ ok: false, reason: 'standard_20_violation' })

    const symbolLeakManifest: CreatorTrackManifest = {
      ...baseClean,
      milestones: [{ ...baseClean.milestones[0]!, description: 'Summary notes Q1=>A, Q2=>B, Q3=>C for quick check.' }],
    }
    expect(await asA.mutation(api.learnM5CreatorTracks.saveCreatorTrackDraft, {
      draftId: 'draft_0001',
      trackId: 'creator_track_0001',
      manifestJson: canonicalizeCreatorTrackJson(symbolLeakManifest),
    })).toMatchObject({ ok: false, reason: 'standard_20_violation' })

    // Cross-user isolation: USER_B cannot publish USER_A's draftId or overwrite USER_A's published trackId!
    expect(await asB.mutation(api.learnM5CreatorTracks.publishCreatorTrackDraft, { draftId: 'draft_0001' }))
      .toMatchObject({ ok: false, reason: 'draft_not_found' })

    // Publish clean track -> verify public catalog, detail export, and learner fork contain ZERO assessment data.
    const pubRes = await asA.mutation(api.learnM5CreatorTracks.publishCreatorTrackDraft, { draftId: 'draft_0001' })
    expect(pubRes.ok).toBe(true)

    // Cross-user track hijacking is rejected fail-closed!
    await expect(asB.mutation(api.learnM5CreatorTracks.saveCreatorTrackDraft, {
      draftId: 'draft_hijack_b',
      trackId: 'creator_track_0001',
      manifestJson: canonicalizeCreatorTrackJson(buildManifest()),
    })).rejects.toThrow(/belongs to another creator/i)

    const catalog = await asB.query(api.learnM5CreatorTracks.listPublishedCreatorTracks, {})
    const detail = await asB.query(api.learnM5CreatorTracks.getPublishedCreatorTrack, { trackId: 'creator_track_0001' })
    const serializedPublic = JSON.stringify({ catalog, detail })
    expect(serializedPublic).not.toContain(heldOutSecretPrompt)
    expect(serializedPublic).not.toContain(heldOutSecretAnswer)
    expect(serializedPublic).not.toContain(heldOutRubric)
    expect(serializedPublic).not.toContain('assess_0001')

    // Fork NEVER copies parent's #20 assessment package!
    const forkRes = await asB.mutation(api.learnM5CreatorTracks.forkPublishedCreatorTrack, {
      parentTrackId: 'creator_track_0001',
      newDraftId: 'draft_fork_0001',
      newTrackId: 'fork_track_0001',
      newSlug: 'linear-algebra-fork-1',
    })
    expect(forkRes.ok).toBe(true)
    const forkSerialized = JSON.stringify(forkRes)
    expect(forkSerialized).not.toContain(heldOutSecretAnswer)
    const forkAssessments = await t.run(ctx =>
      ctx.db.query('learnM5CreatorTrackAssessments').withIndex('by_trackId', q => q.eq('trackId', 'fork_track_0001')).take(5))
    expect(forkAssessments).toHaveLength(0)
  })

  test('preserves inherited upstream source dependencies across fork edits and propagates live canonical withdrawal across root + descendant forks on every surface', async () => {
    m5CreatorFlags.openTrackSchema = true
    m5CreatorFlags.trackForkAndPublish = true
    const t = convexTest(schema, modules)
    await seedUser(t, USER_A)
    await seedUser(t, USER_B)
    await seedUser(t, USER_C)
    await seedPermittedOerSource(t, OER_URL_ROOT, 0, DIGEST_B)
    await seedPermittedOerSource(t, OER_URL_SECOND, 0, DIGEST_C)

    const asA = t.withIdentity(USER_A)
    const asB = t.withIdentity(USER_B)
    const asC = t.withIdentity(USER_C)

    // 1. User A publishes root track backed by OER_URL_ROOT.
    await asA.mutation(api.learnM5CreatorTracks.saveCreatorTrackDraft, {
      draftId: 'draft_root',
      trackId: 'track_root_0001',
      manifestJson: canonicalizeCreatorTrackJson(buildManifest({
        trackId: 'track_root_0001',
        slug: 'root-linear-algebra',
        title: 'Root Linear Algebra Track',
        sourceUrl: OER_URL_ROOT,
      })),
    })
    const rootPub = await asA.mutation(api.learnM5CreatorTracks.publishCreatorTrackDraft, { draftId: 'draft_root' })
    expect(rootPub.ok).toBe(true)

    // 2. User B forks root track (depth 1).
    const fork1 = await asB.mutation(api.learnM5CreatorTracks.forkPublishedCreatorTrack, {
      parentTrackId: 'track_root_0001',
      newDraftId: 'draft_fork_1',
      newTrackId: 'track_fork_0001',
      newSlug: 'fork-1-linear-algebra',
    })
    expect(fork1.ok).toBe(true)
    if (!fork1.ok) throw new Error('Expected depth-1 fork to succeed')

    // 3. User B edits the forked draft to REPLACE the direct source citation with OER_URL_SECOND
    // (attempting to remove OER_URL_ROOT from manifest.sources) while keeping immutable inherited attribution.
    const editedForkManifest: CreatorTrackManifest = {
      ...fork1.draft.manifest,
      title: 'Fork 1 Adapted Linear Algebra',
      sources: [
        {
          sourceAlias: 'src-oer-linalg',
          origin: 'oer_t0',
          title: 'Second Open Linear Algebra Notes',
          creator: 'Open Math Collective',
          publisher: 'Open Math Press',
          canonicalUrl: OER_URL_SECOND,
          licenseId: 'CC-BY-4.0',
          licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
          licenseVersion: '4.0',
          attribution: 'Open Math Collective Chapter 2, CC-BY-4.0.',
          rightsStatus: 'permitted',
          rightsVerificationStatus: 'verified_t0',
          provenanceTier: 'T0',
          licenseEvidenceDigest: DIGEST_C,
          snapshotContentDigest: DIGEST_D,
          rightsDependent: true,
        },
      ],
    }

    // Mutating immutable inherited attribution entry is rejected!
    const tamperedAttrManifest: CreatorTrackManifest = {
      ...editedForkManifest,
      attributionChain: editedForkManifest.attributionChain.filter(a => !a.inherited),
    }
    await expect(asB.mutation(api.learnM5CreatorTracks.saveCreatorTrackDraft, {
      draftId: 'draft_fork_1',
      trackId: 'track_fork_0001',
      manifestJson: canonicalizeCreatorTrackJson(tamperedAttrManifest),
    })).rejects.toThrow(/immutable inherited attribution/i)

    // Valid edit saves cleanly AND retains OER_URL_ROOT in inheritedSourceDependencies & inheritedSourceCanonicalUrls!
    const savedFork1 = await asB.mutation(api.learnM5CreatorTracks.saveCreatorTrackDraft, {
      draftId: 'draft_fork_1',
      trackId: 'track_fork_0001',
      manifestJson: canonicalizeCreatorTrackJson(editedForkManifest),
    })
    expect(savedFork1.ok).toBe(true)
    if (savedFork1.ok) {
      expect(savedFork1.draft.forkLineage?.inheritedSourceDependencies.map(d => d.canonicalUrl)).toContain(OER_URL_ROOT)
    }

    // Publish depth-1 fork -> sourceDependencies MUST still include OER_URL_ROOT!
    const pubFork1 = await asB.mutation(api.learnM5CreatorTracks.publishCreatorTrackDraft, { draftId: 'draft_fork_1' })
    expect(pubFork1.ok).toBe(true)
    if (!pubFork1.ok) throw new Error('Expected fork 1 publish to succeed')
    expect(pubFork1.revision.sourceDependencies.map(d => d.canonicalUrl)).toContain(OER_URL_ROOT)
    expect(pubFork1.revision.sourceDependencies.map(d => d.canonicalUrl)).toContain(OER_URL_SECOND)

    // 4. User C creates depth-2 fork off depth-1 fork and publishes it!
    const fork2 = await asC.mutation(api.learnM5CreatorTracks.forkPublishedCreatorTrack, {
      parentTrackId: 'track_fork_0001',
      newDraftId: 'draft_fork_2',
      newTrackId: 'track_fork_0002',
      newSlug: 'fork-2-linear-algebra',
    })
    expect(fork2.ok).toBe(true)
    const pubFork2 = await asC.mutation(api.learnM5CreatorTracks.publishCreatorTrackDraft, { draftId: 'draft_fork_2' })
    expect(pubFork2.ok).toBe(true)
    if (pubFork2.ok) {
      expect(pubFork2.revision.forkLineage?.depth).toBe(2)
      expect(pubFork2.revision.forkLineage?.ancestorTrackIds).toEqual(['track_root_0001', 'track_fork_0001'])
    }

    // Pre-withdrawal: all 3 tracks appear in catalog.
    const catalogBefore = await asC.query(api.learnM5CreatorTracks.listPublishedCreatorTracks, {})
    expect(catalogBefore?.tracks.map(tr => tr.trackId).sort()).toEqual(['track_fork_0001', 'track_fork_0002', 'track_root_0001'])

    // 5. CANONICAL WITHDRAWAL of OER_URL_ROOT -> immediate fail-closed suppression across root + depth-1 + depth-2!
    await withdrawCanonicalSource(t, OER_URL_ROOT)

    // Catalog & search: 0 tracks returned, zero withdrawn titles/URLs leaked!
    const catalogAfter = await asC.query(api.learnM5CreatorTracks.listPublishedCreatorTracks, {})
    expect(catalogAfter?.tracks).toHaveLength(0)
    const searchAfter = await asC.query(api.learnM5CreatorTracks.listPublishedCreatorTracks, { searchQuery: 'Linear Algebra' })
    expect(searchAfter?.tracks).toHaveLength(0)

    // Preview & export on root, fork 1 (even after removing citation!), and fork 2: all suppressed with zero leaks!
    for (const [tid, expectInherited] of [
      ['track_root_0001', false],
      ['track_fork_0001', true],
      ['track_fork_0002', true],
    ] as const) {
      const preview = await asC.query(api.learnM5CreatorTracks.getPublishedCreatorTrack, { trackId: tid })
      expect(preview?.projection?.availability, tid).toBe('source_withdrawn_suppressed')
      expect(preview?.projection?.title, tid).toBe(CREATOR_TRACK_WITHDRAWN_SUPPRESSED_TITLE)
      expect(preview?.projection?.sources, tid).toEqual([])
      expect(preview?.projection?.inheritedWithdrawalTriggered, tid).toBe(expectInherited)
      expect(preview?.exportJson, tid).toBeNull()
      expect(JSON.stringify(preview)).not.toContain(OER_URL_ROOT)
      expect(JSON.stringify(preview)).not.toContain('Root Linear Algebra Track')
    }

    // Studio state hides withdrawn revisions and flags suppressedSelectedTrack + activeDraftWithdrawal!
    const studioB = await asB.query(api.learnM5CreatorTracks.getCreatorTrackStudioState, {
      selectedTrackId: 'track_fork_0001',
      draftId: 'draft_fork_1',
    })
    expect(studioB?.publishedRevisions).toHaveLength(0)
    expect(studioB?.suppressedSelectedTrack?.suppressed).toBe(true)
    expect(studioB?.suppressedSelectedTrack?.inheritedWithdrawalTriggered).toBe(true)
    expect(studioB?.activeDraft).toBeNull()
    expect(studioB?.activeDraftWithdrawal?.withdrawn).toBe(true)
    expect(studioB?.activeDraftWithdrawal?.inheritedTriggered).toBe(true)

    // Fork, Enroll, Save, and Republish all fail closed with source_withdrawn_suppressed!
    expect(await asC.mutation(api.learnM5CreatorTracks.forkPublishedCreatorTrack, {
      parentTrackId: 'track_fork_0002',
      newDraftId: 'draft_fork_3',
      newTrackId: 'track_fork_0003',
      newSlug: 'fork-3-blocked',
    })).toMatchObject({ ok: false, reason: 'source_withdrawn_suppressed' })
    expect(await asC.mutation(api.learnM5CreatorTracks.enrollInPublishedTrack, { trackId: 'track_fork_0001' }))
      .toMatchObject({ ok: false, reason: 'source_withdrawn_suppressed' })
    expect(await asB.mutation(api.learnM5CreatorTracks.publishCreatorTrackDraft, { draftId: 'draft_fork_1' }))
      .toMatchObject({ ok: false, reason: 'source_withdrawn_suppressed' })

    // 6. Re-permitting OER_URL_ROOT at rightsRevision 1 does NOT resurrect old revisions pinned to rightsRevision 0 (G-01)!
    await seedPermittedOerSource(t, OER_URL_ROOT, 1, DIGEST_C)
    const previewAfterRepermit = await asC.query(api.learnM5CreatorTracks.getPublishedCreatorTrack, { trackId: 'track_fork_0001' })
    expect(previewAfterRepermit?.projection?.availability).toBe('source_withdrawn_suppressed')

    // 7. URL-backed expressly authorized original_work publishes cleanly and suppresses fail-closed if its URL is later withdrawn!
    const origUrlManifest = buildManifest({
      trackId: 'track_orig_url_0001',
      slug: 'orig-url-track',
      title: 'URL-Backed Original Monograph',
      originalWorkOnly: true,
      originalWorkUrl: ORIGINAL_URL,
    })
    await asA.mutation(api.learnM5CreatorTracks.saveCreatorTrackDraft, {
      draftId: 'draft_orig_url',
      trackId: 'track_orig_url_0001',
      manifestJson: canonicalizeCreatorTrackJson(origUrlManifest),
    })
    const pubOrigUrl = await asA.mutation(api.learnM5CreatorTracks.publishCreatorTrackDraft, { draftId: 'draft_orig_url' })
    expect(pubOrigUrl.ok).toBe(true)
    await withdrawCanonicalSource(t, ORIGINAL_URL)
    const origUrlAfterWithdraw = await asC.query(api.learnM5CreatorTracks.getPublishedCreatorTrack, { trackId: 'track_orig_url_0001' })
    expect(origUrlAfterWithdraw?.projection?.availability).toBe('source_withdrawn_suppressed')
    expect(origUrlAfterWithdraw?.exportJson).toBeNull()
  })

  test('fails closed on snapshot-level withdrawal, N+1 bounded scan overflow, and max fork depth overflow', async () => {
    m5CreatorFlags.openTrackSchema = true
    m5CreatorFlags.trackForkAndPublish = true
    const t = convexTest(schema, modules)
    await seedUser(t, USER_A)
    await seedUser(t, USER_B)
    await seedPermittedOerSource(t, OER_URL_ROOT, 0, DIGEST_B)

    const asA = t.withIdentity(USER_A)
    const asB = t.withIdentity(USER_B)

    await asA.mutation(api.learnM5CreatorTracks.saveCreatorTrackDraft, {
      draftId: 'draft_0001',
      trackId: 'creator_track_0001',
      manifestJson: canonicalizeCreatorTrackJson(buildManifest()),
    })
    const pub = await asA.mutation(api.learnM5CreatorTracks.publishCreatorTrackDraft, { draftId: 'draft_0001' })
    expect(pub.ok).toBe(true)

    // 1. Seed a prohibited snapshot for OER_URL_ROOT in learnSourceSnapshots -> live check suppresses track!
    const snapIds = await t.run(async (ctx) => {
      const m = await seedMeasurementStorage(ctx, USER_A.tokenIdentifier)
      const identityId = await ctx.db.insert('learnSourceIdentities', {
        userId: USER_A.tokenIdentifier,
        learningVoidId: m.learningVoidId,
        origin: 'open_database',
        externalKey: 'oer:linalg:ch1',
        canonicalUrl: OER_URL_ROOT,
        publicLocator: OER_URL_ROOT,
      })
      const snapId = await ctx.db.insert('learnSourceSnapshots', {
        userId: USER_A.tokenIdentifier,
        sourceIdentityId: identityId,
        learningVoidId: m.learningVoidId,
        revision: 1,
        status: 'unavailable',
        rightsStatus: 'prohibited',
        createdAt: BASE_TIME,
      })
      return { learningVoidId: m.learningVoidId, identityId, snapId }
    })

    const previewAfterSnapWithdraw = await asB.query(api.learnM5CreatorTracks.getPublishedCreatorTrack, { trackId: 'creator_track_0001' })
    expect(previewAfterSnapWithdraw?.projection?.availability).toBe('source_withdrawn_suppressed')

    // Clear the prohibited snapshot, then seed N+1 identities to trigger bounded scan overflow fail-closed (G-08).
    await t.run(async (ctx) => {
      await ctx.db.delete(snapIds.snapId)
      for (let i = 0; i < M5_CREATOR_TRACK_BOUNDED_LIMITS.maxIdentitiesPerUrl + 1; i++) {
        await ctx.db.insert('learnSourceIdentities', {
          userId: USER_A.tokenIdentifier,
          learningVoidId: snapIds.learningVoidId,
          origin: 'open_database',
          externalKey: `overflow:key:${i}`,
          canonicalUrl: OER_URL_ROOT,
          publicLocator: OER_URL_ROOT,
        })
      }
    })

    const catalogOverflow = await asB.query(api.learnM5CreatorTracks.listPublishedCreatorTracks, {})
    expect(catalogOverflow?.withdrawalAuthorityStatus).toBe('incomplete_overflow')
    expect(catalogOverflow?.tracks).toEqual([])
    const enrollOverflow = await asB.mutation(api.learnM5CreatorTracks.enrollInPublishedTrack, { trackId: 'creator_track_0001' })
    expect(enrollOverflow).toMatchObject({ ok: false, reason: 'withdrawal_authority_unavailable' })

    // 3. Fork depth > maxForkDepth fails closed.
    await t.run(async (ctx) => {
      const revRow = await ctx.db.query('learnM5CreatorTrackRevisions').withIndex('by_trackId_and_revisionNumber', q => q.eq('trackId', 'creator_track_0001')).first()
      if (revRow) await ctx.db.patch(revRow._id, { forkDepth: CREATOR_TRACK_LIMITS.maxForkDepth })
    })
    const forkTooDeep = await asB.mutation(api.learnM5CreatorTracks.forkPublishedCreatorTrack, {
      parentTrackId: 'creator_track_0001',
      newDraftId: 'draft_too_deep',
      newTrackId: 'track_too_deep',
      newSlug: 'too-deep-fork',
    })
    expect(forkTooDeep).toMatchObject({ ok: false, reason: 'fork_depth_exceeded' })
  })

  test('keeps free public enrollment independent of billing and enforces idempotent paid creator commerce entitlement & settlement transitions', async () => {
    m5CreatorFlags.openTrackSchema = true
    m5CreatorFlags.trackForkAndPublish = true
    m5CreatorFlags.paidCreatorCommerce = false // Paid billing OFF!
    const t = convexTest(schema, modules)
    await seedUser(t, USER_A)
    await seedUser(t, USER_B)
    await seedUser(t, USER_C)
    await seedPermittedOerSource(t, OER_URL_ROOT, 0, DIGEST_B)

    const asA = t.withIdentity(USER_A)
    const asB = t.withIdentity(USER_B)
    const asC = t.withIdentity(USER_C)

    // 1. Free public track enrolls cleanly with paidCreatorCommerce === false and ZERO billing records!
    await asA.mutation(api.learnM5CreatorTracks.saveCreatorTrackDraft, {
      draftId: 'draft_free',
      trackId: 'track_free_0001',
      manifestJson: canonicalizeCreatorTrackJson(buildManifest({ trackId: 'track_free_0001', slug: 'free-track' })),
    })
    await asA.mutation(api.learnM5CreatorTracks.publishCreatorTrackDraft, { draftId: 'draft_free' })

    const freeEnroll1 = await asB.mutation(api.learnM5CreatorTracks.enrollInPublishedTrack, { trackId: 'track_free_0001' })
    expect(freeEnroll1.ok).toBe(true)
    if (freeEnroll1.ok) {
      expect(freeEnroll1.enrollment.reason).toBe('eligible_free_public_track')
      expect(freeEnroll1.enrollment.billingRequired).toBe(false)
      expect(freeEnroll1.idempotentReplay).toBe(false)
    }
    const freeEnrollReplay = await asB.mutation(api.learnM5CreatorTracks.enrollInPublishedTrack, { trackId: 'track_free_0001' })
    expect(freeEnrollReplay).toMatchObject({ ok: true, idempotentReplay: true })

    // 2. Paid track cannot enroll while paidCreatorCommerce === false.
    await asA.mutation(api.learnM5CreatorTracks.saveCreatorTrackDraft, {
      draftId: 'draft_paid',
      trackId: 'track_paid_0001',
      manifestJson: canonicalizeCreatorTrackJson(buildManifest({
        trackId: 'track_paid_0001',
        slug: 'paid-track',
        title: 'Paid Linear Algebra Seminar',
        pricing: { model: 'paid', currency: 'USD', priceCents: 2900 },
      })),
    })
    await asA.mutation(api.learnM5CreatorTracks.publishCreatorTrackDraft, { draftId: 'draft_paid' })
    const blockedPaidOff = await asB.mutation(api.learnM5CreatorTracks.enrollInPublishedTrack, { trackId: 'track_paid_0001' })
    expect(blockedPaidOff).toMatchObject({ ok: false, reason: 'paid_commerce_disabled' })

    // 3. Enable paidCreatorCommerce: configure product, purchase entitlement idempotently, enroll, then refund & block resurrection!
    m5CreatorFlags.paidCreatorCommerce = true

    // Non-owner cannot configure creator product.
    expect(await asB.mutation(api.learnM5CreatorTracks.configureCreatorTrackProduct, {
      productId: 'prod_0001',
      trackId: 'track_paid_0001',
      priceCents: 2900,
      status: 'active',
    })).toMatchObject({ ok: false, reason: 'track_not_owned' })

    // Owner configures product.
    const prod = await asA.mutation(api.learnM5CreatorTracks.configureCreatorTrackProduct, {
      productId: 'prod_0001',
      trackId: 'track_paid_0001',
      priceCents: 2900,
      status: 'active',
    })
    expect(prod).toMatchObject({ ok: true, productId: 'prod_0001', priceCents: 2900, currency: 'USD', status: 'active' })

    // Buyer without entitlement cannot enroll.
    expect(await asB.mutation(api.learnM5CreatorTracks.enrollInPublishedTrack, { trackId: 'track_paid_0001' }))
      .toMatchObject({ ok: false, reason: 'purchase_entitlement_required' })

    // Buyer purchases entitlement with deterministic idempotencyKey.
    const purchase1 = await asB.mutation(api.learnM5CreatorTracks.recordCreatorTrackPurchaseEntitlement, {
      productId: 'prod_0001',
      idempotencyKey: 'buy_track_paid_0001_user_b',
    })
    expect(purchase1.ok).toBe(true)
    if (!purchase1.ok) throw new Error('Expected purchase to succeed')
    expect(purchase1.idempotentReplay).toBe(false)
    expect(purchase1.entitlement.status).toBe('active')
    expect(purchase1.settlementId).not.toBeNull()

    // Exact replay returns same entitlement without double-grant or duplicate settlement!
    const purchaseReplay = await asB.mutation(api.learnM5CreatorTracks.recordCreatorTrackPurchaseEntitlement, {
      productId: 'prod_0001',
      idempotencyKey: 'buy_track_paid_0001_user_b',
    })
    expect(purchaseReplay).toMatchObject({ ok: true, idempotentReplay: true, settlementId: purchase1.settlementId })

    // Second key while already active also prevents double-grant!
    const purchaseSecondKey = await asB.mutation(api.learnM5CreatorTracks.recordCreatorTrackPurchaseEntitlement, {
      productId: 'prod_0001',
      idempotencyKey: 'buy_track_paid_0001_user_b_dup',
    })
    expect(purchaseSecondKey).toMatchObject({ ok: true, idempotentReplay: true })

    // Another user cannot steal buyer's idempotencyKey!
    await expect(asC.mutation(api.learnM5CreatorTracks.recordCreatorTrackPurchaseEntitlement, {
      productId: 'prod_0001',
      idempotencyKey: 'buy_track_paid_0001_user_b',
    })).rejects.toThrow(/different buyer/i)

    // Buyer enrolls in paid track successfully.
    const paidEnroll = await asB.mutation(api.learnM5CreatorTracks.enrollInPublishedTrack, { trackId: 'track_paid_0001' })
    expect(paidEnroll).toMatchObject({
      ok: true,
      enrollment: { eligible: true, reason: 'eligible_paid_entitlement_confirmed', entitlementId: purchase1.entitlement.entitlementId },
    })

    // Unrelated user C cannot transition user B's entitlement!
    await expect(asC.mutation(api.learnM5CreatorTracks.transitionCreatorTrackEntitlement, {
      entitlementId: purchase1.entitlement.entitlementId,
      nextStatus: 'refunded',
      idempotencyKey: 'theft_refund_0001',
    })).rejects.toThrow(/access denied/i)

    // Refund entitlement -> records refund_debit settlement, unenrolls paid enrollment, blocks re-enrollment & blocks resurrection!
    const refunded = await asB.mutation(api.learnM5CreatorTracks.transitionCreatorTrackEntitlement, {
      entitlementId: purchase1.entitlement.entitlementId,
      nextStatus: 'refunded',
      idempotencyKey: 'refund_user_b_0001',
    })
    expect(refunded.ok).toBe(true)
    if (refunded.ok) {
      expect(refunded.entitlement.status).toBe('refunded')
      expect(refunded.entitlement.refundedAtMs).not.toBeNull()
      expect(refunded.settlementId).not.toBeNull()
    }

    // Re-enrollment post-refund fails closed!
    expect(await asB.mutation(api.learnM5CreatorTracks.enrollInPublishedTrack, { trackId: 'track_paid_0001' }))
      .toMatchObject({ ok: false, reason: 'purchase_refunded_or_revoked' })

    // Resurrecting refunded -> active is forbidden!
    expect(await asA.mutation(api.learnM5CreatorTracks.transitionCreatorTrackEntitlement, {
      entitlementId: purchase1.entitlement.entitlementId,
      nextStatus: 'active',
      idempotencyKey: 'resurrect_blocked_0001',
    })).toMatchObject({ ok: false, reason: 'invalid_state_transition' })

    // Verify settlement ledger recorded exactly 1 sale_credit (+2900) and 1 refund_debit (-2900).
    const settlements = await t.run(ctx =>
      ctx.db.query('learnM5CreatorTrackSettlements').withIndex('by_entitlementId', q => q.eq('entitlementId', purchase1.entitlement.entitlementId)).take(10))
    expect(settlements.map(s => ({ kind: s.entryKind, gross: s.grossCents, net: s.creatorNetCents }))).toEqual([
      { kind: 'sale_credit', gross: 2900, net: 2465 },
      { kind: 'refund_debit', gross: -2900, net: -2465 },
    ])

    // Expired entitlement blocks enrollment with purchase_expired.
    const expiredPurchase = await asC.mutation(api.learnM5CreatorTracks.recordCreatorTrackPurchaseEntitlement, {
      productId: 'prod_0001',
      idempotencyKey: 'buy_expired_user_c',
      expiresAtMs: BASE_TIME - 1_000,
    })
    expect(expiredPurchase.ok).toBe(true)
    expect(await asC.mutation(api.learnM5CreatorTracks.enrollInPublishedTrack, { trackId: 'track_paid_0001' }))
      .toMatchObject({ ok: false, reason: 'purchase_expired' })
  })

  test('enforces rollback-safe data export redaction, excludes #20 assessments from export, and drains owner records on account deletion while preserving immutable public revisions', async () => {
    m5CreatorFlags.openTrackSchema = true
    m5CreatorFlags.trackForkAndPublish = true
    m5CreatorFlags.paidCreatorCommerce = true
    const t = convexTest(schema, modules)
    await seedUser(t, USER_A)
    await seedUser(t, USER_B)
    await seedPermittedOerSource(t, OER_URL_ROOT, 0, DIGEST_B)

    const asA = t.withIdentity(USER_A)
    const asB = t.withIdentity(USER_B)

    // Seed draft, published paid track, #20 assessment, product, purchase entitlement, settlement, and enrollment for USER_A & USER_B.
    await asA.mutation(api.learnM5CreatorTracks.saveCreatorTrackDraft, {
      draftId: 'draft_export_a',
      trackId: 'track_export_0001',
      manifestJson: canonicalizeCreatorTrackJson(buildManifest({
        trackId: 'track_export_0001',
        slug: 'export-test-track',
        title: 'Exported Linear Algebra Track',
        pricing: { model: 'paid', currency: 'USD', priceCents: 1900 },
      })),
      privateAuthorNotes: 'TOP_SECRET_PRIVATE_AUTHOR_NOTE',
    })
    await asA.mutation(api.learnM5CreatorTracks.upsertPrivateTrackAssessmentPackage, {
      assessmentPackageId: 'assess_export_0001',
      trackId: 'track_export_0001',
      revisionNumber: 1,
      status: 'authorized',
      heldOutItemsJson: JSON.stringify([{
        itemId: 'item_exp_1',
        prompt: 'Held-out exam question',
        expectedAnswer: 'HELD_OUT_ANSWER_KEY_999',
        rubricCriteria: ['Strict hidden grading criterion'],
      }]),
    })
    await asA.mutation(api.learnM5CreatorTracks.publishCreatorTrackDraft, { draftId: 'draft_export_a' })
    await asA.mutation(api.learnM5CreatorTracks.configureCreatorTrackProduct, {
      productId: 'prod_export_0001',
      trackId: 'track_export_0001',
      priceCents: 1900,
      status: 'active',
    })
    await asB.mutation(api.learnM5CreatorTracks.recordCreatorTrackPurchaseEntitlement, {
      productId: 'prod_export_0001',
      idempotencyKey: 'buy_export_0001',
    })
    await asB.mutation(api.learnM5CreatorTracks.enrollInPublishedTrack, { trackId: 'track_export_0001' })

    // Roll ALL capability flags back to false!
    m5CreatorFlags.openTrackSchema = false
    m5CreatorFlags.trackForkAndPublish = false
    m5CreatorFlags.paidCreatorCommerce = false

    // Ordinary account without hasM5CreatorTrackRecords omits m5CreatorTrackCollections (+0 DB reads).
    await seedUser(t, USER_C)
    const metaC = await t.withIdentity(USER_C).query(api.dataExport.getExportMetadata, {})
    expect(metaC).not.toHaveProperty('m5CreatorTrackCollections')

    // Owner A metadata lists ONLY the 5 personal collections — physically excludes #20 assessments & public revisions!
    const metaA = await asA.query(api.dataExport.getExportMetadata, {})
    expect(metaA.m5CreatorTrackCollections).toEqual([...LEARN_M5_CREATOR_TRACK_OWNER_COLLECTIONS])
    expect(metaA.m5CreatorTrackCollections).not.toContain('learnM5CreatorTrackAssessments')
    expect(metaA.m5CreatorTrackCollections).not.toContain('learnM5CreatorTrackRevisions')

    // Withdraw OER_URL_ROOT while flags are OFF -> dataExport STILL redacts draft title & flags withdrawn!
    await withdrawCanonicalSource(t, OER_URL_ROOT)
    const authA = await authorizeExport(asA)
    const draftPageA = await asA.query(api.dataExport.getUserDataPage, {
      collection: 'learnM5CreatorTrackDrafts',
      paginationOpts: { numItems: 8, cursor: null },
      authorizationId: authA,
    })
    expect(draftPageA.page).toHaveLength(1)
    expect(draftPageA.page[0]).toMatchObject({
      draftId: 'draft_export_a',
      availability: 'source_withdrawn_suppressed',
      title: null,
    })
    const exportedJsonA = JSON.stringify(draftPageA)
    expect(exportedJsonA).not.toContain('TOP_SECRET_PRIVATE_AUTHOR_NOTE')
    expect(exportedJsonA).not.toContain('HELD_OUT_ANSWER_KEY_999')
    expect(exportedJsonA).not.toContain('Exported Linear Algebra Track')

    const authB = await authorizeExport(asB)
    const enrollPageB = await asB.query(api.dataExport.getUserDataPage, {
      collection: 'learnM5CreatorTrackEnrollments',
      paginationOpts: { numItems: 8, cursor: null },
      authorizationId: authB,
    })
    expect(enrollPageB.page[0]).toMatchObject({
      trackId: 'track_export_0001',
      availability: 'source_withdrawn_suppressed',
      status: 'paused_withdrawn',
      revisionId: null,
    })

    // Account deletion drain for USER_A purges USER_A's personal rows, clears hasM5CreatorTrackRecords,
    // and PRESERVES immutable public revisions AND USER_B's enrollment/entitlement cleanly!
    await t.run(async (ctx) => {
      let loops = 0
      while (loops++ < 10) {
        const deleted = await drainLearnM5CreatorTracksForAccountDeletion(ctx, USER_A.tokenIdentifier, 2)
        if (deleted === 0) break
      }
    })

    const postDelete = await t.run(async (ctx) => ({
      ownerA: await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', USER_A.tokenIdentifier)).unique(),
      draftsA: await ctx.db.query('learnM5CreatorTrackDrafts').withIndex('by_userId', q => q.eq('userId', USER_A.tokenIdentifier)).take(5),
      assessmentsA: await ctx.db.query('learnM5CreatorTrackAssessments').withIndex('by_userId', q => q.eq('userId', USER_A.tokenIdentifier)).take(5),
      productsA: await ctx.db.query('learnM5CreatorTrackProducts').withIndex('by_userId', q => q.eq('userId', USER_A.tokenIdentifier)).take(5),
      settlementsA: await ctx.db.query('learnM5CreatorTrackSettlements').withIndex('by_userId', q => q.eq('userId', USER_A.tokenIdentifier)).take(5),
      publicRevisions: await ctx.db.query('learnM5CreatorTrackRevisions').withIndex('by_trackId_and_revisionNumber', q => q.eq('trackId', 'track_export_0001')).take(5),
      enrollmentsB: await ctx.db.query('learnM5CreatorTrackEnrollments').withIndex('by_userId', q => q.eq('userId', USER_B.tokenIdentifier)).take(5),
      entitlementsB: await ctx.db.query('learnM5CreatorTrackEntitlements').withIndex('by_userId', q => q.eq('userId', USER_B.tokenIdentifier)).take(5),
    }))

    expect(postDelete.ownerA?.hasM5CreatorTrackRecords).toBeUndefined()
    expect(postDelete.draftsA).toHaveLength(0)
    expect(postDelete.assessmentsA).toHaveLength(0)
    expect(postDelete.productsA).toHaveLength(0)
    expect(postDelete.settlementsA).toHaveLength(0)
    expect(postDelete.publicRevisions).toHaveLength(1)
    expect(postDelete.enrollmentsB).toHaveLength(1)
    expect(postDelete.entitlementsB).toHaveLength(1)
  })
})
