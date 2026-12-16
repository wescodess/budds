import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, test } from 'vitest'
import { normalizeMicroLabCanonicalUrl } from './learn-m4-microlabs'
import {
  BUDDS_CREATOR_TRACK_SCHEMA_VERSION,
  CREATOR_TRACK_LIMITS,
  CREATOR_TRACK_PENDING_EVIDENCE_DIGEST,
  CREATOR_TRACK_WITHDRAWN_SUPPRESSED_TITLE,
  HAS_M5_CREATOR_TRACK_CAPABILITIES,
  LEARN_M5_CREATOR_TRACK_CAPABILITIES,
  assertCreatorTrackStandard20Clean,
  buildWithdrawnCanonicalUrlIndex,
  canonicalizeCreatorTrackJson,
  computeCreatorTrackCanonicalDigest,
  creatorTrackDraftSchema,
  creatorTrackForkLineageSchema,
  creatorTrackManifestSchema,
  deriveForkedTrackDraft,
  detectCreatorTrackStandard20Violation,
  evaluateCreatorTrackEnrollment,
  evaluateForkTreeWithdrawalCascade,
  evaluateTrackAndForkRights,
  hasAnyLearnM5CreatorTrackCapability,
  hasPrerequisiteCycle,
  isCanonicalSourceUrlWithdrawn,
  isLearnM5OpenTrackSchemaEnabled,
  isLearnM5PaidCreatorCommerceEnabled,
  isLearnM5TrackForkAndPublishEnabled,
  normalizeCanonicalSourceUrl,
  projectPublicCreatorTrack,
  publishCreatorTrackDraft,
  publishedCreatorTrackRevisionSchema,
  sha256CreatorTrackHex,
  validatePublishedCreatorTrackRevision,
  verifyCreatorTrackSourceRights,
  type CreatorTrackDraft,
  type CreatorTrackManifest,
  type CreatorTrackPurchaseEntitlement,
  type PublishedCreatorTrackRevision,
} from './learn-m5-creator-tracks'
import { LearnInputValidationError } from './learn-v2-errors'

const REPO_ROOT = resolve(import.meta.dirname, '..')
const NOW_MS = 1_795_000_000_000
const DIGEST_A = 'a'.repeat(64)
const DIGEST_B = 'b'.repeat(64)
const DIGEST_C = 'c'.repeat(64)
const DIGEST_D = 'd'.repeat(64)

function buildOerSource(overrides: Record<string, unknown> = {}) {
  return {
    sourceAlias: 'src-open-linear',
    origin: 'oer_t0' as const,
    title: 'Open Linear Algebra Foundations',
    creator: 'Open Math Collective',
    publisher: 'Open Educational Press',
    canonicalUrl: 'https://oer.example.org/math/Linear-Algebra/Ch1?a=1&b=2',
    licenseId: 'CC-BY-4.0' as const,
    licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
    licenseVersion: '4.0',
    attribution: 'Open Math Collective, Open Linear Algebra Foundations, CC-BY-4.0',
    rightsVerificationStatus: 'verified_t0' as const,
    provenanceTier: 'T0' as const,
    licenseEvidenceDigest: DIGEST_A,
    snapshotContentDigest: DIGEST_B,
    rightsDependent: true as const,
    ...overrides,
  }
}

function buildOriginalSource(overrides: Record<string, unknown> = {}) {
  return {
    sourceAlias: 'src-original-notes',
    origin: 'original_work' as const,
    title: 'Visual Intuition for Vector Spaces',
    creator: 'Creator Fixture One',
    canonicalUrl: null as string | null,
    licenseId: 'Budds-Creator-Original-1.0' as const,
    licenseVersion: '1.0',
    attribution: 'Original educational notes authored by Creator Fixture One',
    originalWorkAuthorization: {
      declaration: 'expressly_authorized_original' as const,
      authorAttestation: 'I authored this instructional work and authorize public Budds track distribution.',
      authorizedAtMs: NOW_MS - 60_000,
    },
    rightsVerificationStatus: 'verified_original' as const,
    provenanceTier: 'T0' as const,
    rightsDependent: false,
    ...overrides,
  }
}

function buildValidManifest(overrides: Partial<CreatorTrackManifest> = {}): CreatorTrackManifest {
  const trackId = overrides.trackId ?? 'track-fixture-01'
  return {
    schemaVersion: BUDDS_CREATOR_TRACK_SCHEMA_VERSION,
    trackId,
    slug: 'linear-algebra-foundations',
    title: 'Linear Algebra Foundations',
    subtitle: 'Build geometric and algebraic intuition for vectors, matrices, and transformations.',
    summary: 'A structured open-licensed track covering vector spaces, linear maps, and eigen-decomposition through worked visual guides.',
    discipline: 'data_and_math',
    language: 'en',
    creatorDisplayName: 'Creator Fixture One',
    creatorHandle: 'creator-fixture-01',
    tags: ['linear-algebra', 'matrices'],
    learningOutcomes: [
      'Represent geometric transformations using matrix multiplication cleanly.',
      'Decompose linear systems into basis vectors and span relationships.',
    ],
    cadence: {
      estimatedWeeks: 6,
      weeklyMinutes: 180,
      minimumDayMinutes: 20,
    },
    pricing: { model: 'free', currency: null, priceCents: 0 },
    milestones: [
      { key: 'ms-vectors', order: 0, title: 'Vectors and Span', description: 'Develop intuition for vector addition, scaling, and linear combinations.' },
      { key: 'ms-matrices', order: 1, title: 'Matrices as Maps', description: 'Interpret matrix multiplication as composition of linear transformations.' },
    ],
    objectives: [
      {
        key: 'obj-vectors',
        milestoneKey: 'ms-vectors',
        order: 0,
        title: 'Linear Combinations',
        capability: 'Express points in a plane as linear combinations of basis vectors.',
        estimatedMinutes: 45,
        depth: 'foundational',
        sourceAliases: ['src-open-linear'],
      },
      {
        key: 'obj-matrices',
        milestoneKey: 'ms-matrices',
        order: 1,
        title: 'Matrix Composition',
        capability: 'Compose sequential linear maps using matrix products.',
        estimatedMinutes: 60,
        depth: 'working',
        sourceAliases: ['src-open-linear'],
      },
    ],
    prerequisiteEdges: [
      { fromObjectiveKey: 'obj-vectors', toObjectiveKey: 'obj-matrices' },
    ],
    instructionalMaterials: [
      {
        materialId: 'mat-fixture-01',
        objectiveKey: 'obj-vectors',
        kind: 'concept_diagram',
        title: 'Basis Vectors in Two Dimensions',
        summary: 'Interactive visual guide showing how scaling two basis vectors spans the plane.',
        mediaDescription: 'Diagram of two arrows originating at zero spanning a coordinate grid.',
        sourceAlias: 'src-open-linear',
        awardsMastery: false,
        disjointFromScoredAssessments: true,
      },
    ],
    sources: [buildOerSource()],
    attributionChain: [
      {
        entryId: `attr-${trackId}-r1`,
        trackId,
        revisionNumber: 1,
        creatorDisplayName: 'Creator Fixture One',
        licenseId: 'CC-BY-4.0',
        licenseVersion: '4.0',
        attributionText: 'Curated by Creator Fixture One from Open Math Collective (CC-BY-4.0).',
        sourceCanonicalUrls: ['https://oer.example.org/math/Linear-Algebra/Ch1?a=1&b=2'],
        inherited: false,
      },
    ],
    ...overrides,
  }
}

function buildValidDraft(overrides: Partial<CreatorTrackDraft> = {}): CreatorTrackDraft {
  const trackId = overrides.trackId ?? overrides.manifest?.trackId ?? 'track-fixture-01'
  return {
    status: 'draft',
    draftId: 'draft-fixture-01',
    trackId,
    ownerWorkspaceRef: 'ws-private-fixture-01',
    privateAuthorNotes: 'Private draft note: reorganize milestone two examples next week.',
    basePublishedRevisionNumber: null,
    forkLineage: null,
    manifest: buildValidManifest({ trackId }),
    updatedAtMs: NOW_MS - 10_000,
    ...overrides,
  }
}

function publishFixtureTrack(overrides: Partial<CreatorTrackDraft> = {}, revNumber = 1): PublishedCreatorTrackRevision {
  const draft = buildValidDraft(overrides)
  return publishCreatorTrackDraft(draft, {
    revisionId: `rev-${draft.trackId}-v${revNumber}`,
    revisionNumber: revNumber,
    publishedAtMs: NOW_MS,
  })
}

function buildValidEntitlement(overrides: Partial<CreatorTrackPurchaseEntitlement> = {}): CreatorTrackPurchaseEntitlement {
  return {
    entitlementId: 'ent-fixture-01',
    trackId: 'track-paid-01',
    serverConfirmed: true,
    status: 'active',
    confirmedAtMs: NOW_MS - 5_000,
    refundedAtMs: null,
    expiresAtMs: NOW_MS + 86_400_000,
    ...overrides,
  }
}

describe('M5-02A pure creator track contracts: purity & capability gate', () => {
  test('module source is 100% pure (zero convex/values, Convex, Nitro, Vue, DOM, Node, eval, or Math.random)', () => {
    const source = readFileSync(resolve(REPO_ROOT, 'shared/learn-m5-creator-tracks.ts'), 'utf8')
    const codeOnly = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
    const lineCount = source.split('\n').length
    expect(lineCount).toBeLessThanOrEqual(950)
    expect(codeOnly).not.toMatch(/from\s+['"]convex\//)
    expect(codeOnly).not.toMatch(/from\s+['"]nitropack/)
    expect(codeOnly).not.toMatch(/from\s+['"]vue['"]/)
    expect(codeOnly).not.toMatch(/from\s+['"]nuxt/)
    expect(codeOnly).not.toMatch(/from\s+['"]node:/)
    expect(codeOnly).not.toMatch(/\bMath\.random\s*\(/)
    expect(codeOnly).not.toMatch(/\b(?:eval|Function)\s*\(/)
    expect(codeOnly).not.toMatch(/\b(?:window|document|fetch)\s*[.(]/)
  })

  test('default-off capability gate exports frozen literal false flags and guards', () => {
    expect(Object.isFrozen(LEARN_M5_CREATOR_TRACK_CAPABILITIES)).toBe(true)
    expect(LEARN_M5_CREATOR_TRACK_CAPABILITIES).toEqual({
      openTrackSchema: false,
      trackForkAndPublish: false,
      paidCreatorCommerce: false,
    })
    expect(HAS_M5_CREATOR_TRACK_CAPABILITIES).toBe(false)
    expect(isLearnM5OpenTrackSchemaEnabled()).toBe(false)
    expect(isLearnM5TrackForkAndPublishEnabled()).toBe(false)
    expect(isLearnM5PaidCreatorCommerceEnabled()).toBe(false)
    expect(hasAnyLearnM5CreatorTrackCapability()).toBe(false)
  })
})

describe('M5-02A pure FIPS 180-4 SHA-256 & canonical digest', () => {
  test('matches exact NIST FIPS 180-4 test vectors and multi-byte UTF-8', () => {
    expect(sha256CreatorTrackHex('')).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855')
    expect(sha256CreatorTrackHex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
    expect(sha256CreatorTrackHex('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq')).toBe(
      '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1',
    )
    // Multi-byte CJK + emoji UTF-8 parity with Node OpenSSL FIPS 180-4 SHA-256
    for (const sample of ['学習📘', 'budds.track.v1:λ→∀x', 'a'.repeat(128)]) {
      expect(sha256CreatorTrackHex(sample)).toBe(createHash('sha256').update(sample, 'utf8').digest('hex'))
    }
  })

  test('canonical JSON sorting produces deterministic canonicalDigest and rejects tampered digests', () => {
    expect(canonicalizeCreatorTrackJson({ b: 1, a: [2, { d: true, c: -0 }] })).toBe('{"a":[2,{"c":0,"d":true}],"b":1}')
    expect(() => canonicalizeCreatorTrackJson({ x: Number.NaN })).toThrow(LearnInputValidationError)

    const rev = publishFixtureTrack()
    const recomputed = computeCreatorTrackCanonicalDigest({
      schemaVersion: rev.schemaVersion,
      trackId: rev.trackId,
      revisionNumber: rev.revisionNumber,
      manifest: rev.manifest,
      forkLineage: rev.forkLineage,
    })
    expect(rev.canonicalDigest).toBe(recomputed)
    expect(rev.canonicalDigest).toMatch(/^[a-f0-9]{64}$/)

    const tampered = { ...rev, canonicalDigest: DIGEST_D }
    expect(() => validatePublishedCreatorTrackRevision(tampered)).toThrow(/canonicalDigest mismatch/)
  })
})

describe('M5-02A budds.track.v1 schema, DAG, T0 rights & physical separation', () => {
  test('validates strict manifest, rejects extra properties, and validates cycle-free prerequisite DAG', () => {
    const valid = buildValidManifest()
    expect(creatorTrackManifestSchema.safeParse(valid).success).toBe(true)
    expect(creatorTrackManifestSchema.safeParse({ ...valid, extraField: 'unexpected' }).success).toBe(false)

    // Cycle detection (2-node and 3-node cycles)
    expect(hasPrerequisiteCycle(['a', 'b'], [
      { fromObjectiveKey: 'a', toObjectiveKey: 'b' },
      { fromObjectiveKey: 'b', toObjectiveKey: 'a' },
    ])).toBe(true)

    const cyclicManifest = buildValidManifest({
      objectives: [
        { key: 'obj-a', milestoneKey: 'ms-vectors', order: 0, title: 'Step A', capability: 'Explain step A clearly.', estimatedMinutes: 20, depth: 'foundational', sourceAliases: ['src-open-linear'] },
        { key: 'obj-b', milestoneKey: 'ms-vectors', order: 1, title: 'Step B', capability: 'Explain step B clearly.', estimatedMinutes: 20, depth: 'foundational', sourceAliases: ['src-open-linear'] },
        { key: 'obj-c', milestoneKey: 'ms-matrices', order: 2, title: 'Step C', capability: 'Explain step C clearly.', estimatedMinutes: 20, depth: 'working', sourceAliases: ['src-open-linear'] },
      ],
      prerequisiteEdges: [
        { fromObjectiveKey: 'obj-a', toObjectiveKey: 'obj-b' },
        { fromObjectiveKey: 'obj-b', toObjectiveKey: 'obj-c' },
        { fromObjectiveKey: 'obj-c', toObjectiveKey: 'obj-a' },
      ],
      instructionalMaterials: [
        { materialId: 'mat-fixture-01', objectiveKey: 'obj-a', kind: 'worked_guide', title: 'Step A Guide', summary: 'Worked guide explaining step A with clear examples.', mediaDescription: null, sourceAlias: 'src-open-linear', awardsMastery: false, disjointFromScoredAssessments: true },
      ],
    })
    const cyclicParsed = creatorTrackManifestSchema.safeParse(cyclicManifest)
    expect(cyclicParsed.success).toBe(false)
    expect(cyclicParsed.error?.issues.some(i => i.message.includes('cycle-free DAG'))).toBe(true)

    // Self-loop rejected
    const selfLoop = buildValidManifest({ prerequisiteEdges: [{ fromObjectiveKey: 'obj-vectors', toObjectiveKey: 'obj-vectors' }] })
    expect(creatorTrackManifestSchema.safeParse(selfLoop).success).toBe(false)
  })

  test('enforces T0 OER license verification, admits expressly authorized originals, and holds unverified material out of T0', () => {
    // Rejects NC/SA/GFDL/AI-restricted OER metadata and disallowed OpenStax host
    const ncManifest = buildValidManifest({
      sources: [buildOerSource({ attribution: 'Sample Courseware (CC-BY-NC 4.0)' })],
    })
    expect(creatorTrackManifestSchema.safeParse(ncManifest).success).toBe(false)

    const openStaxManifest = buildValidManifest({
      sources: [buildOerSource({ canonicalUrl: 'https://openstax.org/books/calculus-volume-1/pages/1-1' })],
    })
    expect(creatorTrackManifestSchema.safeParse(openStaxManifest).success).toBe(false)

    // Rejects mismatched license URL
    const badLicenseUrl = buildValidManifest({
      sources: [buildOerSource({ licenseId: 'CC0-1.0', licenseUrl: 'https://creativecommons.org/licenses/by/4.0/' })],
    })
    expect(creatorTrackManifestSchema.safeParse(badLicenseUrl).success).toBe(false)

    // Unverified material cannot claim provenanceTier T0
    const fakeT0 = buildValidManifest({
      sources: [buildOerSource({
        rightsVerificationStatus: 'unverified_hold',
        provenanceTier: 'T0',
        licenseEvidenceDigest: CREATOR_TRACK_PENDING_EVIDENCE_DIGEST,
        snapshotContentDigest: undefined,
      })],
    })
    expect(creatorTrackManifestSchema.safeParse(fakeT0).success).toBe(false)

    // Unverified material with T1 parses in draft, is held out of T0, and cannot publish
    const unverifiedDraft = buildValidDraft({
      manifest: buildValidManifest({
        sources: [buildOerSource({
          rightsVerificationStatus: 'unverified_hold',
          provenanceTier: 'T1',
          licenseEvidenceDigest: CREATOR_TRACK_PENDING_EVIDENCE_DIGEST,
          snapshotContentDigest: undefined,
        })],
      }),
    })
    expect(creatorTrackDraftSchema.safeParse(unverifiedDraft).success).toBe(true)
    const verification = verifyCreatorTrackSourceRights(unverifiedDraft.manifest)
    expect(verification.t0Eligible).toBe(false)
    expect(verification.heldOutSourceAliases).toEqual(['src-open-linear'])
    expect(() => publishCreatorTrackDraft(unverifiedDraft, {
      revisionId: 'rev-unverified-01',
      revisionNumber: 1,
      publishedAtMs: NOW_MS,
    })).toThrow(/cannot publish to T0/)

    // Expressly authorized original work publishes cleanly to T0
    const originalManifest = buildValidManifest({
      sources: [buildOriginalSource()],
      objectives: [
        { key: 'obj-vectors', milestoneKey: 'ms-vectors', order: 0, title: 'Linear Combinations', capability: 'Express points as combinations of basis vectors.', estimatedMinutes: 45, depth: 'foundational', sourceAliases: ['src-original-notes'] },
      ],
      prerequisiteEdges: [],
      instructionalMaterials: [
        { materialId: 'mat-orig-01', objectiveKey: 'obj-vectors', kind: 'worked_guide', title: 'Original Vector Guide', summary: 'Worked visual intuition authored originally for this track.', mediaDescription: null, sourceAlias: 'src-original-notes', awardsMastery: false, disjointFromScoredAssessments: true },
      ],
      attributionChain: [
        { entryId: 'attr-track-orig-r1', trackId: 'track-orig-01', revisionNumber: 1, creatorDisplayName: 'Creator Fixture One', licenseId: 'Budds-Creator-Original-1.0', licenseVersion: '1.0', attributionText: 'Original work by Creator Fixture One.', sourceCanonicalUrls: [], inherited: false },
      ],
      trackId: 'track-orig-01',
    })
    const origRev = publishFixtureTrack({ trackId: 'track-orig-01', manifest: originalManifest })
    expect(verifyCreatorTrackSourceRights(origRev.manifest).t0Eligible).toBe(true)
    expect(projectPublicCreatorTrack(origRev).availability).toBe('available')
  })

  test('physically separates private draft state from immutable published revisions and public projections', () => {
    const draft = buildValidDraft()
    const published = publishCreatorTrackDraft(draft, {
      revisionId: 'rev-fixture-01',
      revisionNumber: 1,
      publishedAtMs: NOW_MS,
    })
    const projection = projectPublicCreatorTrack(published)

    expect(Object.isFrozen(published)).toBe(true)
    expect(Object.isFrozen(projection)).toBe(true)

    const serializedRev = JSON.stringify(published)
    const serializedProj = JSON.stringify(projection)
    for (const secret of ['ownerWorkspaceRef', 'ws-private-fixture-01', 'privateAuthorNotes', 'Private draft note', 'draft-fixture-01']) {
      expect(serializedRev).not.toContain(secret)
      expect(serializedProj).not.toContain(secret)
    }

    // Passing a private draft directly to public projection or enrollment fails closed
    expect(() => projectPublicCreatorTrack(draft)).toThrow(LearnInputValidationError)
    expect(() => evaluateCreatorTrackEnrollment({ revision: draft, nowMs: NOW_MS })).toThrow(LearnInputValidationError)
  })
})

describe('M5-02A fork lineage, depth/cycle bounds & inherited canonical withdrawal cascade', () => {
  test('reuses exact URL normalization parity with learn-m4-microlabs.ts and learn-m4-multimodal-voids.ts', () => {
    const raw = 'HTTPS://OER.EXAMPLE.ORG:443/math/Linear-Algebra/Ch1/?b=2&a=1#section'
    expect(normalizeCanonicalSourceUrl(raw)).toBe(normalizeMicroLabCanonicalUrl(raw))
    const idx = buildWithdrawnCanonicalUrlIndex(['https://oer.example.org/math/Linear-Algebra/Ch1?a=1&b=2'])
    expect(isCanonicalSourceUrlWithdrawn(raw, idx)).toBe(true)
    // Queryless tombstone suppresses query-bearing URLs
    const querylessIdx = buildWithdrawnCanonicalUrlIndex(['https://oer.example.org/math/Linear-Algebra/Ch1'])
    expect(isCanonicalSourceUrlWithdrawn('https://oer.example.org/math/Linear-Algebra/Ch1?a=1&b=2', querylessIdx)).toBe(true)
  })

  test('forks ALWAYS retain upstream sourceDependencies through edits and cascade inherited withdrawals fail-closed', () => {
    const rootRev = publishFixtureTrack({ trackId: 'track-root-01', manifest: buildValidManifest({ trackId: 'track-root-01' }) })
    const childDraft = deriveForkedTrackDraft(rootRev, {
      newDraftId: 'draft-child-01',
      newTrackId: 'track-child-01',
      newSlug: 'linear-algebra-applied',
      newCreatorDisplayName: 'Creator Fixture Two',
      newCreatorHandle: 'creator-fixture-02',
      ownerWorkspaceRef: 'ws-private-fixture-02',
      updatedAtMs: NOW_MS + 1_000,
    })

    // Child creator edits manifest to completely replace the original OER source with a brand-new clean source
    // and attempts to omit inherited attribution from manifest.attributionChain
    const replacementSource = buildOerSource({
      sourceAlias: 'src-clean-replacement',
      title: 'Independent Vector Notes',
      canonicalUrl: 'https://clean-oer.example.net/vectors/unit-1',
      licenseEvidenceDigest: DIGEST_C,
      snapshotContentDigest: DIGEST_D,
    })
    const editedChildDraft: CreatorTrackDraft = {
      ...childDraft,
      manifest: {
        ...childDraft.manifest,
        sources: [replacementSource],
        objectives: childDraft.manifest.objectives.map(o => ({ ...o, sourceAliases: ['src-clean-replacement'] })),
        instructionalMaterials: childDraft.manifest.instructionalMaterials.map(m => ({ ...m, sourceAlias: 'src-clean-replacement' })),
        attributionChain: childDraft.manifest.attributionChain.filter(a => !a.inherited),
      },
    }

    const childRev = publishCreatorTrackDraft(editedChildDraft, {
      revisionId: 'rev-child-01',
      revisionNumber: 1,
      publishedAtMs: NOW_MS + 2_000,
    })

    // Upstream source dependency and attribution are retained despite child replacing manifest.sources!
    expect(childRev.sourceDependencies.map(d => d.canonicalUrl)).toContain('https://oer.example.org/math/Linear-Algebra/Ch1?a=1&b=2')
    expect(childRev.sourceDependencies.map(d => d.canonicalUrl)).toContain('https://clean-oer.example.net/vectors/unit-1')
    expect(childRev.manifest.attributionChain.some(a => a.inherited && a.trackId === 'track-root-01')).toBe(true)

    // Grandchild fork depth 2
    const grandChildDraft = deriveForkedTrackDraft(childRev, {
      newDraftId: 'draft-grandchild-01',
      newTrackId: 'track-grandchild-01',
      newSlug: 'linear-algebra-robotics',
      newCreatorDisplayName: 'Creator Fixture Three',
      newCreatorHandle: 'creator-fixture-03',
      ownerWorkspaceRef: 'ws-private-fixture-03',
      updatedAtMs: NOW_MS + 3_000,
    })
    const grandChildRev = publishCreatorTrackDraft(grandChildDraft, {
      revisionId: 'rev-grandchild-01',
      revisionNumber: 1,
      publishedAtMs: NOW_MS + 4_000,
    })
    expect(grandChildRev.forkLineage?.depth).toBe(2)
    expect(grandChildRev.forkLineage?.ancestorTrackIds).toEqual(['track-root-01', 'track-child-01'])

    // Canonical withdrawal of root's OER source (reordered query + uppercase host + :443) suppresses root, child, AND grandchild!
    const withdrawn = ['HTTPS://OER.EXAMPLE.ORG:443/math/Linear-Algebra/Ch1/?b=2&a=1#frag']
    const rootRights = evaluateTrackAndForkRights(rootRev, withdrawn)
    const childRights = evaluateTrackAndForkRights(childRev, withdrawn)
    const grandChildRights = evaluateTrackAndForkRights(grandChildRev, withdrawn)

    expect(rootRights.availability).toBe('source_withdrawn_suppressed')
    expect(rootRights.enrollable).toBe(false)
    expect(rootRights.forkable).toBe(false)

    expect(childRights.availability).toBe('source_withdrawn_suppressed')
    expect(childRights.inheritedWithdrawalTriggered).toBe(true)
    expect(childRights.enrollable).toBe(false)
    expect(childRights.forkable).toBe(false)

    expect(grandChildRights.availability).toBe('source_withdrawn_suppressed')
    expect(grandChildRights.inheritedWithdrawalTriggered).toBe(true)
    expect(grandChildRights.enrollable).toBe(false)
    expect(grandChildRights.forkable).toBe(false)

    // Public projection strips ALL withdrawn titles, URLs, domains, excerpts, materials, and forkable/enrollable projections
    const suppressedProj = projectPublicCreatorTrack(grandChildRev, { withdrawnCanonicalUrls: withdrawn })
    expect(suppressedProj.availability).toBe('source_withdrawn_suppressed')
    expect(suppressedProj.title).toBe(CREATOR_TRACK_WITHDRAWN_SUPPRESSED_TITLE)
    expect(suppressedProj.enrollable).toBe(false)
    expect(suppressedProj.forkable).toBe(false)
    expect(suppressedProj.inheritedWithdrawalTriggered).toBe(true)
    expect(suppressedProj.sources).toEqual([])
    expect(suppressedProj.sourceDependencies).toEqual([])
    expect(suppressedProj.attributionChain).toEqual([])
    expect(suppressedProj.instructionalMaterials).toEqual([])
    expect(suppressedProj.forkSummary).toBeNull()
    const suppressedJson = JSON.stringify(suppressedProj)
    expect(suppressedJson).not.toContain('oer.example.org')
    expect(suppressedJson).not.toContain('Open Linear Algebra Foundations')
    expect(suppressedJson).not.toContain('clean-oer.example.net')

    // Forking or publishing against a withdrawn source fails closed
    expect(() => deriveForkedTrackDraft(rootRev, {
      newDraftId: 'draft-blocked-01',
      newTrackId: 'track-blocked-01',
      newSlug: 'blocked-fork',
      newCreatorDisplayName: 'Creator Fixture Four',
      newCreatorHandle: 'creator-fixture-04',
      ownerWorkspaceRef: 'ws-private-fixture-04',
      updatedAtMs: NOW_MS + 5_000,
      withdrawnCanonicalUrls: withdrawn,
    })).toThrow(/Cannot fork track/)

    expect(() => publishCreatorTrackDraft(editedChildDraft, {
      revisionId: 'rev-blocked-01',
      revisionNumber: 2,
      publishedAtMs: NOW_MS + 5_000,
      withdrawnCanonicalUrls: withdrawn,
    })).toThrow(/canonically withdrawn/)

    // Tree cascade suppresses descendants while leaving unrelated clean tracks available
    const unrelatedRev = publishFixtureTrack({
      trackId: 'track-clean-01',
      manifest: buildValidManifest({
        trackId: 'track-clean-01',
        sources: [replacementSource],
        objectives: [{ key: 'obj-vectors', milestoneKey: 'ms-vectors', order: 0, title: 'Clean Vectors', capability: 'Build clean vector intuition cleanly.', estimatedMinutes: 30, depth: 'foundational', sourceAliases: ['src-clean-replacement'] }],
        prerequisiteEdges: [],
        instructionalMaterials: [{ materialId: 'mat-clean-01', objectiveKey: 'obj-vectors', kind: 'worked_guide', title: 'Clean Guide', summary: 'Clean worked guide from independent OER.', mediaDescription: null, sourceAlias: 'src-clean-replacement', awardsMastery: false, disjointFromScoredAssessments: true }],
        attributionChain: [{ entryId: 'attr-clean-r1', trackId: 'track-clean-01', revisionNumber: 1, creatorDisplayName: 'Creator Fixture One', licenseId: 'CC-BY-4.0', licenseVersion: '4.0', attributionText: 'Independent clean OER attribution.', sourceCanonicalUrls: ['https://clean-oer.example.net/vectors/unit-1'], inherited: false }],
      }),
    })
    const treeEval = evaluateForkTreeWithdrawalCascade([rootRev, childRev, grandChildRev, unrelatedRev], withdrawn)
    expect(treeEval.get('track-root-01')?.availability).toBe('source_withdrawn_suppressed')
    expect(treeEval.get('track-child-01')?.availability).toBe('source_withdrawn_suppressed')
    expect(treeEval.get('track-grandchild-01')?.availability).toBe('source_withdrawn_suppressed')
    expect(treeEval.get('track-clean-01')?.availability).toBe('available')
  })

  test('enforces bounded fork depth (<= 16), explicit cycle detection, and rejects dropped inherited dependencies', () => {
    let current = publishFixtureTrack({ trackId: 'track-d0', manifest: buildValidManifest({ trackId: 'track-d0' }) })
    for (let depth = 1; depth <= CREATOR_TRACK_LIMITS.maxForkDepth; depth++) {
      const nextDraft = deriveForkedTrackDraft(current, {
        newDraftId: `draft-d${depth}`,
        newTrackId: `track-d${depth}`,
        newSlug: `linear-fork-d${depth}`,
        newTitle: `Linear Fork Depth ${depth}`,
        newCreatorDisplayName: `Creator Depth ${depth}`,
        newCreatorHandle: `creator-depth-${depth}`,
        ownerWorkspaceRef: `ws-depth-${depth}`,
        updatedAtMs: NOW_MS + depth * 1_000,
      })
      current = publishCreatorTrackDraft(nextDraft, {
        revisionId: `rev-d${depth}`,
        revisionNumber: 1,
        publishedAtMs: NOW_MS + depth * 1_000 + 500,
      })
    }

    expect(current.forkLineage?.depth).toBe(16)
    const depth16Rights = evaluateTrackAndForkRights(current)
    expect(depth16Rights.availability).toBe('available')
    expect(depth16Rights.enrollable).toBe(true)
    expect(depth16Rights.forkable).toBe(false)

    // Depth 17 overflows fail-closed
    expect(() => deriveForkedTrackDraft(current, {
      newDraftId: 'draft-d17',
      newTrackId: 'track-d17',
      newSlug: 'linear-fork-d17',
      newCreatorDisplayName: 'Creator Depth 17',
      newCreatorHandle: 'creator-depth-17',
      ownerWorkspaceRef: 'ws-depth-17',
      updatedAtMs: NOW_MS + 99_000,
    })).toThrow(/exceeds maximum 16/)

    // Cycle detection (forking back into root trackId)
    expect(() => deriveForkedTrackDraft(current, {
      newDraftId: 'draft-cycle',
      newTrackId: 'track-d0',
      newSlug: 'linear-cycle',
      newCreatorDisplayName: 'Creator Cycle',
      newCreatorHandle: 'creator-cycle-01',
      ownerWorkspaceRef: 'ws-cycle-01',
      updatedAtMs: NOW_MS + 100_000,
    })).toThrow(/exceeds maximum 16|cycle/)

    const root = publishFixtureTrack({ trackId: 'track-cyc-root', manifest: buildValidManifest({ trackId: 'track-cyc-root' }) })
    expect(() => deriveForkedTrackDraft(root, {
      newDraftId: 'draft-self-cycle',
      newTrackId: 'track-cyc-root',
      newSlug: 'self-cycle',
      newCreatorDisplayName: 'Creator Self',
      newCreatorHandle: 'creator-self-01',
      ownerWorkspaceRef: 'ws-self-01',
      updatedAtMs: NOW_MS + 10_000,
    })).toThrow(/cycle detected/)

    // Schema rejects duplicate ancestors and depth > 16
    expect(creatorTrackForkLineageSchema.safeParse({
      ...current.forkLineage!,
      ancestorTrackIds: [...current.forkLineage!.ancestorTrackIds.slice(0, 15), 'track-d0'],
    }).success).toBe(false)

    // Schema rejects fork revision that dropped an inherited sourceDependency
    const tamperedDrop = { ...current, sourceDependencies: [] }
    expect(publishedCreatorTrackRevisionSchema.safeParse(tamperedDrop).success).toBe(false)
  })
})

describe('M5-02A Learn Standard #20 & private-boundary isolation', () => {
  test('accepts clean public manifests and rejects private keys, Latin, CJK, symbol-only, obfuscated keys & split concatenations', () => {
    const clean = buildValidManifest()
    expect(detectCreatorTrackStandard20Violation(clean)).toEqual([])
    expect(() => assertCreatorTrackStandard20Clean(clean)).not.toThrow()

    // Private boundary keys
    expect(detectCreatorTrackStandard20Violation({ ...clean, ownerUserId: 'user-fixture-01' }).some(v => v.kind === 'forbidden_private_boundary_key')).toBe(true)
    expect(detectCreatorTrackStandard20Violation({ ...clean, privateFolderId: 'folder-fixture-01' }).some(v => v.kind === 'forbidden_private_boundary_key')).toBe(true)
    expect(detectCreatorTrackStandard20Violation({ ...clean, learnerResponses: ['draft'] }).some(v => v.kind === 'forbidden_private_boundary_key')).toBe(true)

    // Nested mediaDescription Latin #20 leak
    const mediaLeak = buildValidManifest({
      instructionalMaterials: [{
        ...clean.instructionalMaterials[0]!,
        mediaDescription: 'Diagram with hidden answerKey: B and grading rubric thresholds.',
      }],
    })
    expect(detectCreatorTrackStandard20Violation(mediaLeak).length).toBeGreaterThan(0)

    // Obfuscated keys: leetspeak, Cyrillic homoglyph, zero-width, spaced letters
    expect(detectCreatorTrackStandard20Violation({ note: 'Hidden 4nsw3r_k3y inside notes' }).length).toBeGreaterThan(0)
    expect(detectCreatorTrackStandard20Violation({ note: 'Check the rubrіс before submitting' }).length).toBeGreaterThan(0) // Cyrillic і and с
    expect(detectCreatorTrackStandard20Violation({ note: 'Reveal a n s w e r k e y below' }).length).toBeGreaterThan(0)
    expect(detectCreatorTrackStandard20Violation({ 'an\u200BswerKey': 'B' }).length).toBeGreaterThan(0)

    // CJK Standard #20 disclosures (Chinese, Japanese, Korean)
    expect(detectCreatorTrackStandard20Violation({ mediaDescription: '本节包含参考答案与评分标准' }).some(v => v.kind === 'forbidden_cjk_disclosure')).toBe(true)
    expect(detectCreatorTrackStandard20Violation({ mediaDescription: 'この図には模範解答と採点基準が含まれます' }).some(v => v.kind === 'forbidden_cjk_disclosure')).toBe(true)
    expect(detectCreatorTrackStandard20Violation({ mediaDescription: '이 문서에는 모범답안과 채점기준이 있습니다' }).some(v => v.kind === 'forbidden_cjk_disclosure')).toBe(true)

    // Symbol-only answer-key patterns and symbol-only heldOutTexts
    expect(detectCreatorTrackStandard20Violation({ note: 'Q1→B; Q2→D; Q3→A' }).some(v => v.kind === 'forbidden_symbol_key_pattern')).toBe(true)
    expect(detectCreatorTrackStandard20Violation({ note: '✓=A ✗=B ✗=C' }).some(v => v.kind === 'forbidden_symbol_key_pattern')).toBe(true)
    expect(
      detectCreatorTrackStandard20Violation(
        { mediaDescription: 'Evaluate symbolic relation ⊕⊗≡≠⇒ carefully.' },
        { heldOutTexts: ['⊕⊗≡≠⇒'] },
      ).some(v => v.kind === 'forbidden_held_out_echo'),
    ).toBe(true)

    // Cross-field split concatenations (Latin, CJK, and symbol-only)
    expect(detectCreatorTrackStandard20Violation({ a: 'ans', b: 'werKey' }).length).toBeGreaterThan(0)
    expect(detectCreatorTrackStandard20Violation({ a: '参考', b: '答案' }).some(v => v.kind === 'forbidden_cjk_disclosure')).toBe(true)
    expect(
      detectCreatorTrackStandard20Violation({ a: '⊕⊗', b: '≡≠⇒' }, { heldOutTexts: ['⊕⊗≡≠⇒'] }).some(v => v.kind === 'forbidden_held_out_echo'),
    ).toBe(true)

    // Circular reference & max depth fail-closed
    const circular: Record<string, unknown> = { title: 'loop' }
    circular.self = circular
    expect(detectCreatorTrackStandard20Violation(circular).some(v => v.kind === 'circular_reference')).toBe(true)
    expect(detectCreatorTrackStandard20Violation({ a: { b: { c: 'deep' } } }, { maxDepth: 1 }).some(v => v.kind === 'max_depth_exceeded')).toBe(true)
  })
})

describe('M5-02A commerce separation & enrollment eligibility', () => {
  test('free public tracks remain enrollable completely independently of paid billing availability', () => {
    const freeRev = publishFixtureTrack({ trackId: 'track-free-01', manifest: buildValidManifest({ trackId: 'track-free-01' }) })

    const res = evaluateCreatorTrackEnrollment({
      revision: freeRev,
      nowMs: NOW_MS,
      paidCreatorCommerceEnabled: false,
      billingServiceAvailable: false,
      purchaseEntitlement: null,
    })
    expect(res).toEqual({
      eligible: true,
      reason: 'eligible_free_public_track',
      pricingModel: 'free',
      availability: 'available',
      billingRequired: false,
      entitlementId: null,
    })

    // Capability-off openTrackSchema gate denies explicitly
    expect(evaluateCreatorTrackEnrollment({
      revision: freeRev,
      nowMs: NOW_MS,
      openTrackSchemaEnabled: false,
    }).reason).toBe('open_track_schema_disabled')

    // Canonical withdrawal denies even free public tracks
    expect(evaluateCreatorTrackEnrollment({
      revision: freeRev,
      nowMs: NOW_MS,
      withdrawnCanonicalUrls: ['https://oer.example.org/math/Linear-Algebra/Ch1'],
    })).toMatchObject({
      eligible: false,
      reason: 'source_withdrawn_suppressed',
      availability: 'source_withdrawn_suppressed',
    })
  })

  test('paid creator tracks require paidCreatorCommerce capability + live server-confirmed active entitlement', () => {
    const paidManifest = buildValidManifest({
      trackId: 'track-paid-01',
      pricing: { model: 'paid', currency: 'USD', priceCents: 2_900 },
    })
    const paidRev = publishFixtureTrack({ trackId: 'track-paid-01', manifest: paidManifest })

    // Default capability-off paidCreatorCommerce denies even with a valid entitlement
    expect(evaluateCreatorTrackEnrollment({
      revision: paidRev,
      nowMs: NOW_MS,
      purchaseEntitlement: buildValidEntitlement(),
    })).toMatchObject({ eligible: false, reason: 'paid_commerce_disabled', billingRequired: true })

    // Billing service outage denies paid tracks
    expect(evaluateCreatorTrackEnrollment({
      revision: paidRev,
      nowMs: NOW_MS,
      paidCreatorCommerceEnabled: true,
      billingServiceAvailable: false,
      purchaseEntitlement: buildValidEntitlement(),
    }).reason).toBe('billing_unavailable')

    // Missing, unconfirmed, mismatched, refunded, revoked, and expired entitlements are denied
    expect(evaluateCreatorTrackEnrollment({
      revision: paidRev,
      nowMs: NOW_MS,
      paidCreatorCommerceEnabled: true,
      purchaseEntitlement: null,
    }).reason).toBe('purchase_entitlement_required')

    expect(evaluateCreatorTrackEnrollment({
      revision: paidRev,
      nowMs: NOW_MS,
      paidCreatorCommerceEnabled: true,
      purchaseEntitlement: buildValidEntitlement({ serverConfirmed: false }),
    }).reason).toBe('purchase_not_server_confirmed')

    expect(evaluateCreatorTrackEnrollment({
      revision: paidRev,
      nowMs: NOW_MS,
      paidCreatorCommerceEnabled: true,
      purchaseEntitlement: buildValidEntitlement({ trackId: 'track-other-02' }),
    }).reason).toBe('purchase_track_mismatch')

    for (const status of ['pending', 'refunded', 'revoked', 'disputed', 'cancelled'] as const) {
      expect(evaluateCreatorTrackEnrollment({
        revision: paidRev,
        nowMs: NOW_MS,
        paidCreatorCommerceEnabled: true,
        purchaseEntitlement: buildValidEntitlement({ status }),
      }).reason).toBe('purchase_refunded_or_revoked')
    }

    expect(evaluateCreatorTrackEnrollment({
      revision: paidRev,
      nowMs: NOW_MS,
      paidCreatorCommerceEnabled: true,
      purchaseEntitlement: buildValidEntitlement({ refundedAtMs: NOW_MS - 1 }),
    }).reason).toBe('purchase_refunded_or_revoked')

    // Exact expiration boundary equality (`expiresAtMs === nowMs` is expired; `+ 1` is active)
    expect(evaluateCreatorTrackEnrollment({
      revision: paidRev,
      nowMs: NOW_MS,
      paidCreatorCommerceEnabled: true,
      purchaseEntitlement: buildValidEntitlement({ expiresAtMs: NOW_MS }),
    }).reason).toBe('purchase_expired')

    expect(evaluateCreatorTrackEnrollment({
      revision: paidRev,
      nowMs: NOW_MS,
      paidCreatorCommerceEnabled: true,
      purchaseEntitlement: buildValidEntitlement({ expiresAtMs: NOW_MS + 1 }),
    })).toEqual({
      eligible: true,
      reason: 'eligible_paid_entitlement_confirmed',
      pricingModel: 'paid',
      availability: 'available',
      billingRequired: true,
      entitlementId: 'ent-fixture-01',
    })

    // Perpetual entitlement (`expiresAtMs: null`) succeeds
    expect(evaluateCreatorTrackEnrollment({
      revision: paidRev,
      nowMs: NOW_MS,
      paidCreatorCommerceEnabled: true,
      purchaseEntitlement: buildValidEntitlement({ expiresAtMs: null }),
    }).eligible).toBe(true)

    // Canonical withdrawal overrides even a valid paid entitlement fail-closed
    expect(evaluateCreatorTrackEnrollment({
      revision: paidRev,
      nowMs: NOW_MS,
      paidCreatorCommerceEnabled: true,
      purchaseEntitlement: buildValidEntitlement(),
      withdrawnCanonicalUrls: ['https://oer.example.org/math/Linear-Algebra/Ch1'],
    })).toMatchObject({
      eligible: false,
      reason: 'source_withdrawn_suppressed',
      availability: 'source_withdrawn_suppressed',
    })
  })
})
