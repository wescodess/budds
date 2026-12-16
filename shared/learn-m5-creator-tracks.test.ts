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
  assertOerLicenseConsistency,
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
  type CanonicalWithdrawalAuthority,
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
const COMPLETE_EMPTY_AUTHORITY: CanonicalWithdrawalAuthority = { status: 'complete', withdrawnCanonicalUrls: [] }
const completeAuthority = (urls: readonly string[]): CanonicalWithdrawalAuthority => ({ status: 'complete', withdrawnCanonicalUrls: urls })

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
    rightsStatus: 'permitted' as const,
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
    rightsStatus: 'permitted' as const,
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
    withdrawalAuthority: COMPLETE_EMPTY_AUTHORITY,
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
    expect(lineCount).toBeLessThanOrEqual(1200)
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
      sourceDependencies: rev.sourceDependencies,
    })
    expect(rev.canonicalDigest).toBe(recomputed)
    expect(rev.canonicalDigest).toMatch(/^[a-f0-9]{64}$/)

    const tampered = { ...rev, canonicalDigest: DIGEST_D }
    expect(() => validatePublishedCreatorTrackRevision(tampered)).toThrow(/canonicalDigest mismatch/)

    // P1-6: Tampering sourceDependencies fails canonicalDigest and schema validation
    const tamperedDepMeta = {
      ...rev,
      sourceDependencies: rev.sourceDependencies.map(d => ({ ...d, attribution: 'Altered Attribution Metadata' })),
    }
    expect(() => validatePublishedCreatorTrackRevision(tamperedDepMeta)).toThrow(/canonicalDigest mismatch/)

    // Missing manifest source URL from sourceDependencies fails schema even with recomputed digest
    const droppedManifestDep = {
      ...rev,
      sourceDependencies: [],
      canonicalDigest: computeCreatorTrackCanonicalDigest({
        schemaVersion: rev.schemaVersion,
        trackId: rev.trackId,
        revisionNumber: rev.revisionNumber,
        manifest: rev.manifest,
        forkLineage: rev.forkLineage,
        sourceDependencies: [],
      }),
    }
    expect(publishedCreatorTrackRevisionSchema.safeParse(droppedManifestDep).success).toBe(false)
    expect(() => validatePublishedCreatorTrackRevision(droppedManifestDep)).toThrow(/dropped manifest source dependency/)

    // Duplicate sourceDependencies fails schema validation
    const dupDeps = [...rev.sourceDependencies, ...rev.sourceDependencies]
    expect(publishedCreatorTrackRevisionSchema.safeParse({ ...rev, sourceDependencies: dupDeps }).success).toBe(false)

    // P2: canonicalizeCreatorTrackJson guards cycles and maxDepth fail-closed
    const cyc: Record<string, unknown> = { a: 1 }
    cyc.self = cyc
    expect(() => canonicalizeCreatorTrackJson(cyc)).toThrow(/circular reference/)
    expect(() => canonicalizeCreatorTrackJson({ a: { b: { c: 1 } } }, 1)).toThrow(/exceeded maxDepth/)
    expect(() => canonicalizeCreatorTrackJson({ a: 1 }, 0)).toThrow(LearnInputValidationError)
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

    // Rejects mismatched license URL and mismatched licenseVersion in BOTH schema AND verifyCreatorTrackSourceRights
    const badLicenseUrl = buildValidManifest({
      sources: [buildOerSource({ licenseId: 'CC0-1.0', licenseVersion: '1.0', licenseUrl: 'https://creativecommons.org/licenses/by/4.0/' })],
    })
    expect(creatorTrackManifestSchema.safeParse(badLicenseUrl).success).toBe(false)
    expect(verifyCreatorTrackSourceRights(badLicenseUrl).t0Eligible).toBe(false)

    const ccByMismatchedUrl = buildValidManifest({
      sources: [buildOerSource({ licenseId: 'CC-BY-4.0', licenseVersion: '4.0', licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/' })],
    })
    expect(creatorTrackManifestSchema.safeParse(ccByMismatchedUrl).success).toBe(false)
    expect(verifyCreatorTrackSourceRights(ccByMismatchedUrl).t0Eligible).toBe(false)

    const ccByMismatchedVersion = buildValidManifest({
      sources: [buildOerSource({ licenseId: 'CC-BY-4.0', licenseVersion: '3.0', licenseUrl: 'https://creativecommons.org/licenses/by/4.0/' })],
    })
    expect(creatorTrackManifestSchema.safeParse(ccByMismatchedVersion).success).toBe(false)
    expect(verifyCreatorTrackSourceRights(ccByMismatchedVersion).t0Eligible).toBe(false)

    const cc0MismatchedVersion = buildValidManifest({
      sources: [buildOerSource({ licenseId: 'CC0-1.0', licenseVersion: '4.0', licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/' })],
    })
    expect(creatorTrackManifestSchema.safeParse(cc0MismatchedVersion).success).toBe(false)
    expect(verifyCreatorTrackSourceRights(cc0MismatchedVersion).t0Eligible).toBe(false)

    // Direct centralized helper assertions
    expect(() => assertOerLicenseConsistency('CC-BY-4.0', '4.0', 'https://creativecommons.org/licenses/by/4.0/')).not.toThrow()
    expect(() => assertOerLicenseConsistency('CC0-1.0', '1.0', 'https://creativecommons.org/publicdomain/zero/1.0/')).not.toThrow()
    expect(() => assertOerLicenseConsistency('Public-Domain', '1.0', 'https://creativecommons.org/publicdomain/mark/1.0/')).not.toThrow()
    expect(() => assertOerLicenseConsistency('CC-BY-4.0', '3.0', 'https://creativecommons.org/licenses/by/4.0/')).toThrow(LearnInputValidationError)
    expect(() => assertOerLicenseConsistency('CC-BY-4.0', '4.0', 'https://creativecommons.org/publicdomain/zero/1.0/')).toThrow(LearnInputValidationError)
    expect(() => assertOerLicenseConsistency('Budds-Creator-Original-1.0', '1.0', 'https://creativecommons.org/licenses/by/4.0/')).toThrow(LearnInputValidationError)

    // #843 length alignment: valid draft with 355-char source attribution publishes cleanly into sourceDependencies (max 360)
    const longAttribution = `${`Open Math Collective, Open Linear Algebra Foundations, CC-BY-4.0 — ${'adapted instructional reference notes '.repeat(8)}`.slice(0, 354).trimEnd()}.`
    expect(longAttribution.length).toBeGreaterThan(300)
    expect(longAttribution.length).toBeLessThanOrEqual(360)
    const longAttrPublished = publishFixtureTrack({
      trackId: 'track-long-attr-01',
      manifest: buildValidManifest({
        trackId: 'track-long-attr-01',
        sources: [buildOerSource({ attribution: longAttribution })],
      }),
    })
    expect(longAttrPublished.sourceDependencies[0]?.attribution).toBe(longAttribution)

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
      withdrawalAuthority: COMPLETE_EMPTY_AUTHORITY,
    })).toThrow(/cannot publish to T0/)

    // P1-4: Canonical rightsStatus ('permitted' required; locator_only, prohibited, unknown, missing rejected fail-closed)
    for (const badStatus of ['locator_only', 'prohibited', 'unknown'] as const) {
      const badSchemaManifest = buildValidManifest({
        sources: [buildOerSource({ rightsStatus: badStatus })],
      })
      expect(creatorTrackManifestSchema.safeParse(badSchemaManifest).success).toBe(false)
      // Even bypassing schema validation, verifyCreatorTrackSourceRights refuses self-declared verified_t0/T0
      const directEval = verifyCreatorTrackSourceRights(badSchemaManifest as CreatorTrackManifest)
      expect(directEval.t0Eligible).toBe(false)
      expect(directEval.heldOutSourceAliases).toEqual(['src-open-linear'])
    }

    // Missing rightsStatus fails schema AND verifyCreatorTrackSourceRights
    const { rightsStatus: _omittedStatus, ...oerWithoutRightsStatus } = buildOerSource()
    const missingRightsManifest = buildValidManifest({
      sources: [oerWithoutRightsStatus as unknown as CreatorTrackManifest['sources'][number]],
    })
    expect(creatorTrackManifestSchema.safeParse(missingRightsManifest).success).toBe(false)
    expect(verifyCreatorTrackSourceRights(missingRightsManifest).t0Eligible).toBe(false)

    // verifyCreatorTrackSourceRights independently validates openstax host, digests, and OER terms (does not trust self-declared T0)
    expect(verifyCreatorTrackSourceRights(buildValidManifest({
      sources: [buildOerSource({ canonicalUrl: 'https://openstax.org/books/calculus-volume-1/pages/1-1' })],
    })).t0Eligible).toBe(false)
    expect(verifyCreatorTrackSourceRights(buildValidManifest({
      sources: [buildOerSource({ licenseEvidenceDigest: CREATOR_TRACK_PENDING_EVIDENCE_DIGEST })],
    })).t0Eligible).toBe(false)
    expect(verifyCreatorTrackSourceRights(buildValidManifest({
      sources: [buildOerSource({ licenseVersion: '4.0-NC' })],
    })).t0Eligible).toBe(false)

    // P1-4: licenseVersion '4.0-NC' rejected on OER source, original_work, and attributionChain
    expect(creatorTrackManifestSchema.safeParse(buildValidManifest({
      sources: [buildOerSource({ licenseVersion: '4.0-NC' })],
    })).success).toBe(false)
    expect(creatorTrackManifestSchema.safeParse(buildValidManifest({
      attributionChain: [{
        ...buildValidManifest().attributionChain[0]!,
        licenseVersion: '4.0-NC',
      }],
    })).success).toBe(false)
    expect(creatorTrackManifestSchema.safeParse(buildValidManifest({
      attributionChain: [{
        ...buildValidManifest().attributionChain[0]!,
        attributionText: 'Curated material under CC-BY-NC 4.0 license terms.',
      }],
    })).success).toBe(false)

    // P1-4: original_work pointing at openstax.org or containing CC-BY-NC / All Rights Reserved / no-ai fails schema & verifier
    const origOpenStax = buildValidManifest({
      sources: [buildOriginalSource({
        sourceAlias: 'src-open-linear',
        canonicalUrl: 'https://openstax.org/books/algebra/ch1',
        rightsDependent: true,
      })],
    })
    expect(creatorTrackManifestSchema.safeParse(origOpenStax).success).toBe(false)
    expect(verifyCreatorTrackSourceRights(origOpenStax).t0Eligible).toBe(false)

    for (const forbiddenPhrase of ['Licensed CC-BY-NC 4.0', 'Copyright 2026 All Rights Reserved', 'Training no-ai restricted']) {
      const badOrigAttr = buildValidManifest({
        sources: [buildOriginalSource({
          sourceAlias: 'src-open-linear',
          attribution: `Original notes — ${forbiddenPhrase}`,
        })],
      })
      expect(creatorTrackManifestSchema.safeParse(badOrigAttr).success).toBe(false)
      expect(verifyCreatorTrackSourceRights(badOrigAttr).t0Eligible).toBe(false)

      const badOrigAttest = buildValidManifest({
        sources: [buildOriginalSource({
          sourceAlias: 'src-open-linear',
          originalWorkAuthorization: {
            declaration: 'expressly_authorized_original',
            authorAttestation: `I authored this work (${forbiddenPhrase}).`,
            authorizedAtMs: NOW_MS - 60_000,
          },
        })],
      })
      expect(creatorTrackManifestSchema.safeParse(badOrigAttest).success).toBe(false)
      expect(verifyCreatorTrackSourceRights(badOrigAttest).t0Eligible).toBe(false)
    }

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
    expect(projectPublicCreatorTrack(origRev, { withdrawalAuthority: COMPLETE_EMPTY_AUTHORITY }).availability).toBe('available')
  })

  test('physically separates private draft state from immutable published revisions and public projections', () => {
    const draft = buildValidDraft()
    const published = publishCreatorTrackDraft(draft, {
      revisionId: 'rev-fixture-01',
      revisionNumber: 1,
      publishedAtMs: NOW_MS,
      withdrawalAuthority: COMPLETE_EMPTY_AUTHORITY,
    })
    const projection = projectPublicCreatorTrack(published, { withdrawalAuthority: COMPLETE_EMPTY_AUTHORITY })

    expect(Object.isFrozen(published)).toBe(true)
    expect(Object.isFrozen(projection)).toBe(true)

    const serializedRev = JSON.stringify(published)
    const serializedProj = JSON.stringify(projection)
    for (const secret of ['ownerWorkspaceRef', 'ws-private-fixture-01', 'privateAuthorNotes', 'Private draft note', 'draft-fixture-01']) {
      expect(serializedRev).not.toContain(secret)
      expect(serializedProj).not.toContain(secret)
    }

    // Passing a private draft directly to public projection or enrollment fails closed
    expect(() => projectPublicCreatorTrack(draft, { withdrawalAuthority: COMPLETE_EMPTY_AUTHORITY })).toThrow(LearnInputValidationError)
    expect(() => evaluateCreatorTrackEnrollment({
      revision: draft,
      nowMs: NOW_MS,
      withdrawalAuthority: COMPLETE_EMPTY_AUTHORITY,
      openTrackSchemaEnabled: true,
    })).toThrow(LearnInputValidationError)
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
      withdrawalAuthority: COMPLETE_EMPTY_AUTHORITY,
    })

    // P1 #1: Fork publication without authoritative parentPublishedRevision fails closed
    expect(() => publishCreatorTrackDraft(childDraft, {
      revisionId: 'rev-no-parent-01',
      revisionNumber: 1,
      publishedAtMs: NOW_MS + 1_200,
      withdrawalAuthority: COMPLETE_EMPTY_AUTHORITY,
    })).toThrow(/requires authoritative parentPublishedRevision/)

    // P1-6: Mutating inherited attribution fields while keeping the same entryId fails closed in publish & schema!
    const mutatedInheritedDraft: CreatorTrackDraft = {
      ...childDraft,
      manifest: {
        ...childDraft.manifest,
        attributionChain: childDraft.manifest.attributionChain.map(entry =>
          entry.inherited
            ? { ...entry, attributionText: 'Rewritten inherited attribution text claiming sole authorship.' }
            : entry,
        ),
      },
    }
    expect(() => publishCreatorTrackDraft(mutatedInheritedDraft, {
      revisionId: 'rev-mutated-attr-01',
      revisionNumber: 1,
      publishedAtMs: NOW_MS + 1_500,
      withdrawalAuthority: COMPLETE_EMPTY_AUTHORITY,
      parentPublishedRevision: rootRev,
    })).toThrow(/mutated immutable inherited attribution/)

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

    // P1 #1: Fork that replaces direct sources AND drops/omits inheritedSourceDependencies in draft fails closed before digesting
    expect(() => publishCreatorTrackDraft({
      ...editedChildDraft,
      forkLineage: { ...editedChildDraft.forkLineage!, inheritedSourceDependencies: [] },
    }, {
      revisionId: 'rev-dropped-dep-01',
      revisionNumber: 1,
      publishedAtMs: NOW_MS + 1_600,
      withdrawalAuthority: COMPLETE_EMPTY_AUTHORITY,
      parentPublishedRevision: rootRev,
    })).toThrow(/cannot omit inheritedSourceDependencies/)

    // P1 #1: Fork that replaces inheritedSourceDependencies with unrelated dependency fails closed
    expect(() => publishCreatorTrackDraft({
      ...editedChildDraft,
      forkLineage: {
        ...editedChildDraft.forkLineage!,
        inheritedSourceDependencies: [{
          canonicalUrl: 'https://clean-oer.example.net/vectors/unit-1',
          origin: 'oer_t0',
          licenseId: 'CC-BY-4.0',
          licenseVersion: '4.0',
          attribution: 'Forged inherited dependency replacing parent dependency',
          inheritedFromTrackId: rootRev.trackId,
        }],
      },
    }, {
      revisionId: 'rev-swapped-dep-01',
      revisionNumber: 1,
      publishedAtMs: NOW_MS + 1_700,
      withdrawalAuthority: COMPLETE_EMPTY_AUTHORITY,
      parentPublishedRevision: rootRev,
    })).toThrow(/dropped inherited source dependency/)

    // P1 #1: Forged parent IDs, forged rootRevisionId, or altered draft.forkLineage.inheritedAttributionChain fail closed
    expect(() => publishCreatorTrackDraft({
      ...editedChildDraft,
      forkLineage: { ...editedChildDraft.forkLineage!, parentRevisionId: 'rev-forged-parent-99', rootRevisionId: 'rev-forged-parent-99' },
    }, {
      revisionId: 'rev-forged-parent-01',
      revisionNumber: 1,
      publishedAtMs: NOW_MS + 1_800,
      withdrawalAuthority: COMPLETE_EMPTY_AUTHORITY,
      parentPublishedRevision: rootRev,
    })).toThrow(/mismatch against authoritative parentPublishedRevision/)

    expect(() => publishCreatorTrackDraft({
      ...editedChildDraft,
      forkLineage: {
        ...editedChildDraft.forkLineage!,
        inheritedAttributionChain: editedChildDraft.forkLineage!.inheritedAttributionChain.map(entry => ({
          ...entry,
          attributionText: 'Altered inherited attribution inside draft forkLineage.',
        })),
      },
    }, {
      revisionId: 'rev-forged-lin-attr-01',
      revisionNumber: 1,
      publishedAtMs: NOW_MS + 1_900,
      withdrawalAuthority: COMPLETE_EMPTY_AUTHORITY,
      parentPublishedRevision: rootRev,
    })).toThrow(/altered or omitted immutable inherited attribution/)

    // P2: Replacing forkLineage.licenseId / licenseVersion with a different valid license pair fails closed against parent primary source
    expect(() => publishCreatorTrackDraft({
      ...editedChildDraft,
      forkLineage: {
        ...editedChildDraft.forkLineage!,
        licenseId: 'CC0-1.0',
        licenseVersion: '1.0',
      },
    }, {
      revisionId: 'rev-forged-lin-license-01',
      revisionNumber: 1,
      publishedAtMs: NOW_MS + 1_950,
      withdrawalAuthority: COMPLETE_EMPTY_AUTHORITY,
      parentPublishedRevision: rootRev,
    })).toThrow(/licenseId\/licenseVersion mismatch against authoritative parentPublishedRevision/)

    const childRev = publishCreatorTrackDraft(editedChildDraft, {
      revisionId: 'rev-child-01',
      revisionNumber: 1,
      publishedAtMs: NOW_MS + 2_000,
      withdrawalAuthority: COMPLETE_EMPTY_AUTHORITY,
      parentPublishedRevision: rootRev,
    })

    // P1-6: Published revision schema also rejects mutated inherited attribution (even with same entryId & recomputed digest)
    const tamperedChildManifest: CreatorTrackManifest = {
      ...childRev.manifest,
      attributionChain: childRev.manifest.attributionChain.map(entry =>
        entry.inherited ? { ...entry, creatorDisplayName: 'Impostor Creator Name' } : entry,
      ),
    }
    const tamperedChildRev = {
      ...childRev,
      manifest: tamperedChildManifest,
      canonicalDigest: computeCreatorTrackCanonicalDigest({
        schemaVersion: childRev.schemaVersion,
        trackId: childRev.trackId,
        revisionNumber: childRev.revisionNumber,
        manifest: tamperedChildManifest,
        forkLineage: childRev.forkLineage,
        sourceDependencies: childRev.sourceDependencies,
      }),
    }
    expect(publishedCreatorTrackRevisionSchema.safeParse(tamperedChildRev).success).toBe(false)
    expect(() => validatePublishedCreatorTrackRevision(tamperedChildRev)).toThrow(/mutated immutable inherited attribution/)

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
      withdrawalAuthority: COMPLETE_EMPTY_AUTHORITY,
    })
    const grandChildRev = publishCreatorTrackDraft(grandChildDraft, {
      revisionId: 'rev-grandchild-01',
      revisionNumber: 1,
      publishedAtMs: NOW_MS + 4_000,
      withdrawalAuthority: COMPLETE_EMPTY_AUTHORITY,
      parentPublishedRevision: childRev,
    })
    expect(grandChildRev.forkLineage?.depth).toBe(2)
    expect(grandChildRev.forkLineage?.rootRevisionId).toBe(rootRev.revisionId)
    expect(grandChildRev.forkLineage?.ancestorTrackIds).toEqual(['track-root-01', 'track-child-01'])

    // #843 length alignment: deriveForkedTrackDraft clamps default fork title cleanly to <= 120 chars
    const maxLenTitle = `Comprehensive Linear Algebra and Applied Matrix Systems ${'Foundations '.repeat(6).trim()}`.slice(0, 120)
    expect(maxLenTitle.length).toBe(120)
    const longTitleParent = publishFixtureTrack({
      trackId: 'track-max-title-01',
      manifest: buildValidManifest({ trackId: 'track-max-title-01', title: maxLenTitle }),
    })
    const clampedForkDraft = deriveForkedTrackDraft(longTitleParent, {
      newDraftId: 'draft-max-title-fork',
      newTrackId: 'track-max-title-fork',
      newSlug: 'max-title-fork',
      newCreatorDisplayName: 'Creator Fixture Six',
      newCreatorHandle: 'creator-fixture-06',
      ownerWorkspaceRef: 'ws-private-fixture-06',
      updatedAtMs: NOW_MS + 3_200,
      withdrawalAuthority: COMPLETE_EMPTY_AUTHORITY,
    })
    expect(clampedForkDraft.manifest.title.length).toBeLessThanOrEqual(120)
    expect(clampedForkDraft.manifest.title.endsWith(' (Fork)')).toBe(true)
    expect(publishCreatorTrackDraft(clampedForkDraft, {
      revisionId: 'rev-max-title-fork-v1',
      revisionNumber: 1,
      publishedAtMs: NOW_MS + 3_300,
      withdrawalAuthority: COMPLETE_EMPTY_AUTHORITY,
      parentPublishedRevision: longTitleParent,
    }).manifest.title).toBe(clampedForkDraft.manifest.title)

    // P2: deriveForkedTrackDraft enforces scanOptions (e.g. heldOutTexts on parent/fork title)
    expect(() => deriveForkedTrackDraft(childRev, {
      newDraftId: 'draft-scan-blocked',
      newTrackId: 'track-scan-blocked',
      newSlug: 'linear-algebra-blocked',
      newTitle: 'Linear Algebra with ⊕ Symbol',
      newCreatorDisplayName: 'Creator Fixture Three',
      newCreatorHandle: 'creator-fixture-03',
      ownerWorkspaceRef: 'ws-private-fixture-03',
      updatedAtMs: NOW_MS + 3_500,
      withdrawalAuthority: COMPLETE_EMPTY_AUTHORITY,
      scanOptions: { heldOutTexts: ['⊕'] },
    })).toThrow(LearnInputValidationError)

    // Canonical withdrawal of root's OER source (reordered query + uppercase host + :443) suppresses root, child, AND grandchild!
    const withdrawnAuthority = completeAuthority(['HTTPS://OER.EXAMPLE.ORG:443/math/Linear-Algebra/Ch1/?b=2&a=1#frag'])
    const rootRights = evaluateTrackAndForkRights(rootRev, withdrawnAuthority)
    const childRights = evaluateTrackAndForkRights(childRev, withdrawnAuthority)
    const grandChildRights = evaluateTrackAndForkRights(grandChildRev, withdrawnAuthority)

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
    const suppressedProj = projectPublicCreatorTrack(grandChildRev, { withdrawalAuthority: withdrawnAuthority })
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
      withdrawalAuthority: withdrawnAuthority,
    })).toThrow(/Cannot fork track/)

    expect(() => publishCreatorTrackDraft(editedChildDraft, {
      revisionId: 'rev-blocked-01',
      revisionNumber: 2,
      publishedAtMs: NOW_MS + 5_000,
      withdrawalAuthority: withdrawnAuthority,
      parentPublishedRevision: rootRev,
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
    const treeEval = evaluateForkTreeWithdrawalCascade([rootRev, childRev, grandChildRev, unrelatedRev], withdrawnAuthority)
    expect(treeEval.get('track-root-01')?.availability).toBe('source_withdrawn_suppressed')
    expect(treeEval.get('track-child-01')?.availability).toBe('source_withdrawn_suppressed')
    expect(treeEval.get('track-grandchild-01')?.availability).toBe('source_withdrawn_suppressed')
    expect(treeEval.get('track-clean-01')?.availability).toBe('available')

    // P2: evaluateForkTreeWithdrawalCascade enforces explicit max node bound fail-closed
    expect(() => evaluateForkTreeWithdrawalCascade([rootRev, childRev, grandChildRev], COMPLETE_EMPTY_AUTHORITY, { maxNodes: 2 })).toThrow(/exceeds maximum/)
    expect(() => evaluateForkTreeWithdrawalCascade([rootRev], COMPLETE_EMPTY_AUTHORITY, { maxNodes: 0 })).toThrow(LearnInputValidationError)
    // P1 #2: Withdrawn reading link appearing SOLELY in instructional summary or mediaDescription suppresses track & blocks publish
    const withdrawnReadingUrl = 'https://reading.example.org/linear/withdrawn-chapter'
    const readingWithdrawnAuth = completeAuthority([withdrawnReadingUrl])
    const baseMaterial = buildValidManifest().instructionalMaterials[0]!

    const summaryLinkDraft = buildValidDraft({
      trackId: 'track-text-url-summary',
      manifest: buildValidManifest({
        trackId: 'track-text-url-summary',
        instructionalMaterials: [{
          ...baseMaterial,
          summary: `Read the supplementary guide at ${withdrawnReadingUrl}. before plotting spans.`,
        }],
      }),
    })
    const summaryLinkRev = publishCreatorTrackDraft(summaryLinkDraft, {
      revisionId: 'rev-text-url-summary-v1',
      revisionNumber: 1,
      publishedAtMs: NOW_MS,
      withdrawalAuthority: COMPLETE_EMPTY_AUTHORITY,
    })
    const summaryLinkRights = evaluateTrackAndForkRights(summaryLinkRev, readingWithdrawnAuth)
    expect(summaryLinkRights.availability).toBe('source_withdrawn_suppressed')
    expect(summaryLinkRights.allowed).toBe(false)
    expect(summaryLinkRights.directWithdrawnCount).toBe(1)
    const summaryLinkProj = projectPublicCreatorTrack(summaryLinkRev, { withdrawalAuthority: readingWithdrawnAuth })
    expect(summaryLinkProj.availability).toBe('source_withdrawn_suppressed')
    expect(summaryLinkProj.instructionalMaterials).toEqual([])
    expect(JSON.stringify(summaryLinkProj)).not.toContain('reading.example.org')
    expect(() => publishCreatorTrackDraft(summaryLinkDraft, {
      revisionId: 'rev-text-url-summary-v2',
      revisionNumber: 2,
      publishedAtMs: NOW_MS + 1_000,
      withdrawalAuthority: readingWithdrawnAuth,
    })).toThrow(/canonically withdrawn/)

    const mediaLinkDraft = buildValidDraft({
      trackId: 'track-text-url-media',
      manifest: buildValidManifest({
        trackId: 'track-text-url-media',
        instructionalMaterials: [{
          ...baseMaterial,
          mediaDescription: 'Diagram adapted from (HTTPS://READING.EXAMPLE.ORG:443/linear/withdrawn-chapter/?ref=fig2#top).',
        }],
      }),
    })
    const mediaLinkRev = publishCreatorTrackDraft(mediaLinkDraft, {
      revisionId: 'rev-text-url-media-v1',
      revisionNumber: 1,
      publishedAtMs: NOW_MS,
      withdrawalAuthority: COMPLETE_EMPTY_AUTHORITY,
    })
    expect(evaluateTrackAndForkRights(mediaLinkRev, readingWithdrawnAuth).availability).toBe('source_withdrawn_suppressed')
    const mediaLinkProj = projectPublicCreatorTrack(mediaLinkRev, { withdrawalAuthority: readingWithdrawnAuth })
    expect(mediaLinkProj.availability).toBe('source_withdrawn_suppressed')
    expect(JSON.stringify(mediaLinkProj)).not.toContain('reading.example.org')
    const mediaLinkChildDraft = deriveForkedTrackDraft(mediaLinkRev, {
      newDraftId: 'draft-text-url-child',
      newTrackId: 'track-text-url-child',
      newSlug: 'text-url-child',
      newCreatorDisplayName: 'Creator Fixture Seven',
      newCreatorHandle: 'creator-fixture-07',
      ownerWorkspaceRef: 'ws-private-fixture-07',
      updatedAtMs: NOW_MS + 500,
      withdrawalAuthority: COMPLETE_EMPTY_AUTHORITY,
    })
    const mediaLinkChildRev = publishCreatorTrackDraft({
      ...mediaLinkChildDraft,
      manifest: {
        ...mediaLinkChildDraft.manifest,
        instructionalMaterials: [{ ...baseMaterial, mediaDescription: 'Clean adapted diagram with no external URL.' }],
      },
    }, {
      revisionId: 'rev-text-url-child-v1',
      revisionNumber: 1,
      publishedAtMs: NOW_MS + 600,
      withdrawalAuthority: COMPLETE_EMPTY_AUTHORITY,
      parentPublishedRevision: mediaLinkRev,
    })
    expect(mediaLinkChildRev.forkLineage?.inheritedTextReferenceUrls).toContain('https://reading.example.org/linear/withdrawn-chapter?ref=fig2')

    // Dropping or tampering with inheritedTextReferenceUrls fails closed at publish and digest verification
    expect(() => publishCreatorTrackDraft({
      ...mediaLinkChildDraft,
      forkLineage: { ...mediaLinkChildDraft.forkLineage!, inheritedTextReferenceUrls: [] },
      manifest: {
        ...mediaLinkChildDraft.manifest,
        instructionalMaterials: [{ ...baseMaterial, mediaDescription: 'Clean adapted diagram with no external URL.' }],
      },
    }, {
      revisionId: 'rev-text-url-child-drop-v1',
      revisionNumber: 1,
      publishedAtMs: NOW_MS + 610,
      withdrawalAuthority: COMPLETE_EMPTY_AUTHORITY,
      parentPublishedRevision: mediaLinkRev,
    })).toThrow(/dropped inherited instructional text URL/)
    expect(() => validatePublishedCreatorTrackRevision({
      ...mediaLinkChildRev,
      forkLineage: { ...mediaLinkChildRev.forkLineage!, inheritedTextReferenceUrls: [] },
    })).toThrow(/canonicalDigest mismatch/)

    // Standalone child evaluation, public projection, and enrollment fail closed even without full fork tree
    const standaloneChildRights = evaluateTrackAndForkRights(mediaLinkChildRev, readingWithdrawnAuth)
    expect(standaloneChildRights.availability).toBe('source_withdrawn_suppressed')
    expect(standaloneChildRights.inheritedWithdrawalTriggered).toBe(true)
    expect(standaloneChildRights.allowed).toBe(false)
    const standaloneChildProj = projectPublicCreatorTrack(mediaLinkChildRev, { withdrawalAuthority: readingWithdrawnAuth })
    expect(standaloneChildProj.availability).toBe('source_withdrawn_suppressed')
    expect(standaloneChildProj.inheritedWithdrawalTriggered).toBe(true)
    expect(standaloneChildProj.enrollable).toBe(false)
    expect(standaloneChildProj.title).toBe(CREATOR_TRACK_WITHDRAWN_SUPPRESSED_TITLE)
    expect(JSON.stringify(standaloneChildProj)).not.toContain('reading.example.org')
    const standaloneChildEnroll = evaluateCreatorTrackEnrollment({
      revision: mediaLinkChildRev,
      nowMs: NOW_MS + 700,
      openTrackSchemaEnabled: true,
      withdrawalAuthority: readingWithdrawnAuth,
    })
    expect(standaloneChildEnroll).toMatchObject({
      eligible: false,
      reason: 'source_withdrawn_suppressed',
      availability: 'source_withdrawn_suppressed',
    })

    // Multi-generation grandchild inherits parent's inheritedTextReferenceUrls across generations
    const mediaLinkGrandchildDraft = deriveForkedTrackDraft(mediaLinkChildRev, {
      newDraftId: 'draft-text-url-grandchild',
      newTrackId: 'track-text-url-grandchild',
      newSlug: 'text-url-grandchild',
      newCreatorDisplayName: 'Creator Fixture Eight',
      newCreatorHandle: 'creator-fixture-08',
      ownerWorkspaceRef: 'ws-private-fixture-08',
      updatedAtMs: NOW_MS + 750,
      withdrawalAuthority: COMPLETE_EMPTY_AUTHORITY,
    })
    const mediaLinkGrandchildRev = publishCreatorTrackDraft(mediaLinkGrandchildDraft, {
      revisionId: 'rev-text-url-grandchild-v1',
      revisionNumber: 1,
      publishedAtMs: NOW_MS + 800,
      withdrawalAuthority: COMPLETE_EMPTY_AUTHORITY,
      parentPublishedRevision: mediaLinkChildRev,
    })
    expect(mediaLinkGrandchildRev.forkLineage?.inheritedTextReferenceUrls).toContain('https://reading.example.org/linear/withdrawn-chapter?ref=fig2')
    expect(projectPublicCreatorTrack(mediaLinkGrandchildRev, { withdrawalAuthority: readingWithdrawnAuth }).availability).toBe('source_withdrawn_suppressed')
    expect(evaluateCreatorTrackEnrollment({
      revision: mediaLinkGrandchildRev,
      nowMs: NOW_MS + 850,
      openTrackSchemaEnabled: true,
      withdrawalAuthority: readingWithdrawnAuth,
    })).toMatchObject({ eligible: false, reason: 'source_withdrawn_suppressed', availability: 'source_withdrawn_suppressed' })

    const textUrlCascade = evaluateForkTreeWithdrawalCascade([mediaLinkRev, mediaLinkChildRev, mediaLinkGrandchildRev], readingWithdrawnAuth)
    expect(textUrlCascade.get('track-text-url-media')?.availability).toBe('source_withdrawn_suppressed')
    expect(textUrlCascade.get('track-text-url-child')?.availability).toBe('source_withdrawn_suppressed')
    expect(textUrlCascade.get('track-text-url-grandchild')?.availability).toBe('source_withdrawn_suppressed')
    expect(() => publishCreatorTrackDraft(mediaLinkDraft, {
      revisionId: 'rev-text-url-media-v2',
      revisionNumber: 2,
      publishedAtMs: NOW_MS + 1_000,
      withdrawalAuthority: readingWithdrawnAuth,
    })).toThrow(/canonically withdrawn/)

    // Overlength (> 512-char) URL in a 600-char summary still triggers withdrawal on parent and fails closed on fork derivation & fork publication (cannot be silently omitted from lineage)
    const overlengthReadingUrl = `https://reading.example.org/linear/withdrawn-chapter?note=${'a'.repeat(500)}`
    expect(overlengthReadingUrl.length).toBeGreaterThan(512)
    const overlengthSummary = `Read ${overlengthReadingUrl}`
    expect(overlengthSummary.length).toBeLessThanOrEqual(600)
    const overlengthParentDraft = buildValidDraft({
      trackId: 'track-text-url-overlength',
      manifest: buildValidManifest({
        trackId: 'track-text-url-overlength',
        summary: overlengthSummary,
      }),
    })
    const overlengthParentRev = publishCreatorTrackDraft(overlengthParentDraft, {
      revisionId: 'rev-text-url-overlength-v1',
      revisionNumber: 1,
      publishedAtMs: NOW_MS + 1_100,
      withdrawalAuthority: COMPLETE_EMPTY_AUTHORITY,
    })
    expect(evaluateTrackAndForkRights(overlengthParentRev, readingWithdrawnAuth).availability).toBe('source_withdrawn_suppressed')
    expect(() => deriveForkedTrackDraft(overlengthParentRev, {
      newDraftId: 'draft-text-url-overlength-child',
      newTrackId: 'track-text-url-overlength-child',
      newSlug: 'text-url-overlength-child',
      newCreatorDisplayName: 'Creator Fixture Nine',
      newCreatorHandle: 'creator-fixture-09',
      ownerWorkspaceRef: 'ws-private-fixture-09',
      updatedAtMs: NOW_MS + 1_200,
      withdrawalAuthority: COMPLETE_EMPTY_AUTHORITY,
    })).toThrow(/cannot be represented in fork lineage/)
    const forgedOverlengthChildDraft = {
      ...mediaLinkChildDraft,
      draftId: 'draft-text-url-overlength-forged',
      trackId: 'track-text-url-overlength-child',
      manifest: {
        ...mediaLinkChildDraft.manifest,
        trackId: 'track-text-url-overlength-child',
        summary: 'Clean replacement summary without external links.',
        instructionalMaterials: [{ ...baseMaterial, mediaDescription: 'Clean adapted diagram with no external URL.' }],
        attributionChain: [
          ...overlengthParentRev.manifest.attributionChain.map(e => ({ ...e, inherited: true })),
          {
            entryId: 'attr-track-text-url-overlength-child-r1',
            trackId: 'track-text-url-overlength-child',
            revisionNumber: 1,
            creatorDisplayName: 'Creator Fixture Nine',
            licenseId: 'CC-BY-4.0' as const,
            licenseVersion: '4.0',
            attributionText: 'Forked by Creator Fixture Nine from overlength parent fixture.',
            sourceCanonicalUrls: overlengthParentRev.manifest.sources.flatMap(s => (s.canonicalUrl ? [s.canonicalUrl] : [])),
            inherited: false,
          },
        ],
      },
      forkLineage: {
        ...mediaLinkChildDraft.forkLineage!,
        rootTrackId: overlengthParentRev.trackId,
        rootRevisionId: overlengthParentRev.revisionId,
        rootRevisionNumber: overlengthParentRev.revisionNumber,
        parentTrackId: overlengthParentRev.trackId,
        parentRevisionId: overlengthParentRev.revisionId,
        parentRevisionNumber: overlengthParentRev.revisionNumber,
        ancestorTrackIds: [overlengthParentRev.trackId],
        inheritedAttributionChain: overlengthParentRev.manifest.attributionChain.map(e => ({ ...e, inherited: true })),
        inheritedSourceDependencies: overlengthParentRev.sourceDependencies.map(dep => ({ ...dep, inheritedFromTrackId: overlengthParentRev.trackId })),
        inheritedTextReferenceUrls: [],
      },
    }
    expect(() => publishCreatorTrackDraft(forgedOverlengthChildDraft, {
      revisionId: 'rev-text-url-overlength-child-v1',
      revisionNumber: 1,
      publishedAtMs: NOW_MS + 1_300,
      withdrawalAuthority: COMPLETE_EMPTY_AUTHORITY,
      parentPublishedRevision: overlengthParentRev,
    })).toThrow(/cannot be represented in fork lineage/)
  })

  test('P1-1: unavailable, incomplete_overflow, and missing withdrawalAuthority fail closed across EVERY entrypoint', () => {
    const rev = publishFixtureTrack({ trackId: 'track-auth-01', manifest: buildValidManifest({ trackId: 'track-auth-01' }) })
    const draft = buildValidDraft({ trackId: 'track-auth-02', manifest: buildValidManifest({ trackId: 'track-auth-02' }) })
    const badAuthorities: readonly CanonicalWithdrawalAuthority[] = [
      { status: 'unavailable', reason: 'canonical_store_timeout' },
      { status: 'incomplete_overflow', reason: 'exceeded_take_n_plus_1_bound' },
      undefined as unknown as CanonicalWithdrawalAuthority,
      { status: 'complete', withdrawnCanonicalUrls: undefined as unknown as readonly string[] },
    ]

    for (const auth of badAuthorities) {
      // 1. evaluateTrackAndForkRights
      const rights = evaluateTrackAndForkRights(rev, auth)
      expect(rights.availability).toBe('withdrawal_authority_unavailable')
      expect(rights.allowed).toBe(false)
      expect(rights.enrollable).toBe(false)
      expect(rights.forkable).toBe(false)

      // 2. evaluateForkTreeWithdrawalCascade
      const tree = evaluateForkTreeWithdrawalCascade([rev], auth)
      expect(tree.get(rev.trackId)?.availability).toBe('withdrawal_authority_unavailable')
      expect(tree.get(rev.trackId)?.allowed).toBe(false)

      // 3. projectPublicCreatorTrack (strips sensitive fields fail-closed)
      const proj = projectPublicCreatorTrack(rev, { withdrawalAuthority: auth })
      expect(proj.availability).toBe('withdrawal_authority_unavailable')
      expect(proj.enrollable).toBe(false)
      expect(proj.forkable).toBe(false)
      expect(proj.title).toBe(CREATOR_TRACK_WITHDRAWN_SUPPRESSED_TITLE)
      expect(proj.sources).toEqual([])
      expect(proj.sourceDependencies).toEqual([])
      expect(proj.attributionChain).toEqual([])
      expect(proj.forkSummary).toBeNull()
      expect(JSON.stringify(proj)).not.toContain('oer.example.org')

      // 4. evaluateCreatorTrackEnrollment
      const enroll = evaluateCreatorTrackEnrollment({
        revision: rev,
        nowMs: NOW_MS,
        openTrackSchemaEnabled: true,
        withdrawalAuthority: auth,
      })
      expect(enroll).toMatchObject({
        eligible: false,
        reason: 'withdrawal_authority_unavailable',
        availability: 'withdrawal_authority_unavailable',
      })

      // 5. deriveForkedTrackDraft throws LearnInputValidationError
      expect(() => deriveForkedTrackDraft(rev, {
        newDraftId: 'draft-unavail-01',
        newTrackId: 'track-unavail-01',
        newSlug: 'unavail-fork',
        newCreatorDisplayName: 'Creator Fixture Five',
        newCreatorHandle: 'creator-fixture-05',
        ownerWorkspaceRef: 'ws-private-fixture-05',
        updatedAtMs: NOW_MS + 1_000,
        withdrawalAuthority: auth,
      })).toThrow(/withdrawal_authority_unavailable/)

      // 6. publishCreatorTrackDraft throws LearnInputValidationError
      expect(() => publishCreatorTrackDraft(draft, {
        revisionId: 'rev-unavail-01',
        revisionNumber: 1,
        publishedAtMs: NOW_MS + 1_000,
        withdrawalAuthority: auth,
      })).toThrow(/withdrawal_authority_unavailable/)
    }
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
        withdrawalAuthority: COMPLETE_EMPTY_AUTHORITY,
      })
      current = publishCreatorTrackDraft(nextDraft, {
        revisionId: `rev-d${depth}`,
        revisionNumber: 1,
        publishedAtMs: NOW_MS + depth * 1_000 + 500,
        withdrawalAuthority: COMPLETE_EMPTY_AUTHORITY,
        parentPublishedRevision: current,
      })
    }

    expect(current.forkLineage?.depth).toBe(16)
    const depth16Rights = evaluateTrackAndForkRights(current, COMPLETE_EMPTY_AUTHORITY)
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
      withdrawalAuthority: COMPLETE_EMPTY_AUTHORITY,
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
      withdrawalAuthority: COMPLETE_EMPTY_AUTHORITY,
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
      withdrawalAuthority: COMPLETE_EMPTY_AUTHORITY,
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

    // P1-2: 1-symbol, 2-symbol, and 1-2 char CJK held-out prompts are NOT dropped by length >= 3
    for (const shortHeldOut of ['⊕', '∀', '⇒', 'λ', '⊕⊗', '答', '解', '答案', '正解'] as const) {
      expect(
        detectCreatorTrackStandard20Violation(
          { mediaDescription: `Carefully examine ${shortHeldOut} in the worked example.` },
          { heldOutTexts: [shortHeldOut] },
        ).some(v => v.kind === 'forbidden_held_out_echo'),
      ).toBe(true)
    }
    expect(
      detectCreatorTrackStandard20Violation({ a: '⊕', b: '⊗' }, { heldOutTexts: ['⊕⊗'] }).some(v => v.kind === 'forbidden_held_out_echo'),
    ).toBe(true)
    expect(
      detectCreatorTrackStandard20Violation({ a: '答', b: '案' }, { heldOutTexts: ['答案'] }).some(v => v.kind === 'forbidden_held_out_echo'),
    ).toBe(true)

    // P2: Single-string 3-token & tight obfuscation targets + clamped/validated maxDepth
    for (const singlePayload of [
      'h3ld 0ut rubr1c',
      'p4ss1ng sc0r3 p3rc3nt',
      'ex pected answer',
      'm0d3l s0lut10n',
      'c0rr3ct 4nsw3r',
      'pr1v4t3 4uth0r n0t3s',
      't0k3n 1d3nt1f13r',
    ]) {
      expect(detectCreatorTrackStandard20Violation(singlePayload).length).toBeGreaterThan(0)
    }
    expect(() => detectCreatorTrackStandard20Violation({ a: 1 }, { maxDepth: Number.POSITIVE_INFINITY })).toThrow(LearnInputValidationError)
    expect(() => detectCreatorTrackStandard20Violation({ a: 1 }, { maxDepth: -1 })).toThrow(LearnInputValidationError)
    // Excessive maxDepth clamps to CREATOR_TRACK_LIMITS.maxObjectScanDepth (24)
    let deepObj: Record<string, unknown> = { leaf: 'ok' }
    for (let i = 0; i < CREATOR_TRACK_LIMITS.maxObjectScanDepth + 2; i++) deepObj = { next: deepObj }
    expect(detectCreatorTrackStandard20Violation(deepObj, { maxDepth: 999 }).some(v => v.kind === 'max_depth_exceeded')).toBe(true)

    // Circular reference & max depth fail-closed
    const circular: Record<string, unknown> = { title: 'loop' }
    circular.self = circular
    expect(detectCreatorTrackStandard20Violation(circular).some(v => v.kind === 'circular_reference')).toBe(true)
    expect(detectCreatorTrackStandard20Violation({ a: { b: { c: 'deep' } } }, { maxDepth: 1 }).some(v => v.kind === 'max_depth_exceeded')).toBe(true)
  })

  test('P1-3: enforces strict email, mailto:, IPv4/IPv6, private/credentialed URL, and secret token hygiene in schema AND scanner', () => {
    const bearerFixture = `${'Authorization: Bearer '}${'tok_'}${'000000000000'}`
    const apiKeyFixture = `${'api_key='}${'fixture_00000000'}`
    const skFixture = `${'sk-'}${'test-'}${'0000000000000000'}`
    const cases: ReadonlyArray<{ readonly label: string; readonly text: string; readonly kind: string }> = [
      { label: 'email', text: 'Contact creator at alice.teacher@example.org for notes.', kind: 'forbidden_pii_email' },
      { label: 'mailto', text: 'Reach support via mailto:help@example.org anytime.', kind: 'forbidden_pii_email' },
      { label: 'ipv4-loopback', text: 'Run local lab at 127.0.0.1 for demo data.', kind: 'forbidden_ip_address' },
      { label: 'ipv4-sentence-period', text: 'For diagnostic output, inspect 192.168.1.5.', kind: 'forbidden_ip_address' },
      { label: 'ipv4-parens', text: 'Inspect internal node (10.0.0.1) for sample metrics.', kind: 'forbidden_ip_address' },
      { label: 'ipv4-comma', text: 'Connect to host 127.0.0.1, then check output logs.', kind: 'forbidden_ip_address' },
      { label: 'ipv4-semicolon', text: 'Mirror host 172.16.0.9; verify routing table.', kind: 'forbidden_ip_address' },
      { label: 'ipv4-exclaim', text: 'Do not expose internal server 192.168.1.5!', kind: 'forbidden_ip_address' },
      { label: 'ipv4-rfc1918', text: 'Connect to cluster node 10.0.0.1 or 192.168.1.5.', kind: 'forbidden_ip_address' },
      { label: 'ipv6-bracketed', text: 'Bind socket to [::1] for loopback testing.', kind: 'forbidden_ip_address' },
      { label: 'ipv6-prefixed', text: 'Link-local host fe80::1 or 2001:db8::1 example.', kind: 'forbidden_ip_address' },
      { label: 'localhost-url', text: 'Inspect http://localhost:3000/internal-admin dashboard.', kind: 'forbidden_private_url' },
      { label: 'internal-url', text: 'Fetch https://intranet.internal/curriculum/private notes.', kind: 'forbidden_private_url' },
      { label: 'credentialed-url', text: 'Use https://user:pass@host.org/archive for downloads.', kind: 'forbidden_private_url' },
      { label: 'bearer-token', text: `Header sample ${bearerFixture} included.`, kind: 'forbidden_secret_token' },
      { label: 'api-key', text: `Config line ${apiKeyFixture} for testing.`, kind: 'forbidden_secret_token' },
      { label: 'sk-token', text: `Key prefix ${skFixture} leaked here.`, kind: 'forbidden_secret_token' },
    ]

    for (const c of cases) {
      const violations = detectCreatorTrackStandard20Violation({ summary: c.text })
      expect(violations.some(v => v.kind === c.kind), `Scanner missed ${c.label}`).toBe(true)
      const manifestWithLeak = buildValidManifest({ summary: c.text })
      expect(creatorTrackManifestSchema.safeParse(manifestWithLeak).success, `Schema missed ${c.label}`).toBe(false)
    }

    // Also verify schema rejects PII/private URL across secondary public text fields
    expect(creatorTrackManifestSchema.safeParse(buildValidManifest({ creatorDisplayName: 'alice@example.org' })).success).toBe(false)
    expect(creatorTrackManifestSchema.safeParse(buildValidManifest({ title: 'Course at 192.168.1.5' })).success).toBe(false)
    expect(creatorTrackManifestSchema.safeParse(buildValidManifest({ subtitle: 'Visit http://localhost:8080/lab now.' })).success).toBe(false)
    expect(creatorTrackManifestSchema.safeParse(buildValidManifest({ learningOutcomes: ['Master linear spans cleanly.', 'Call https://intranet.internal/api endpoint.'] })).success).toBe(false)
    expect(creatorTrackManifestSchema.safeParse(buildValidManifest({
      milestones: [
        { key: 'ms-vectors', order: 0, title: 'Vectors', description: 'Email instructor@example.org for extra worked notes.' },
        { key: 'ms-matrices', order: 1, title: 'Matrices as Maps', description: 'Interpret matrix multiplication as composition of linear transformations.' },
      ],
    })).success).toBe(false)
    expect(creatorTrackManifestSchema.safeParse(buildValidManifest({
      instructionalMaterials: [{
        ...buildValidManifest().instructionalMaterials[0]!,
        mediaDescription: 'Diagram showing https://user:pass@host.org/diagram',
      }],
    })).success).toBe(false)
    expect(creatorTrackManifestSchema.safeParse(buildValidManifest({
      sources: [buildOriginalSource({
        sourceAlias: 'src-open-linear',
        originalWorkAuthorization: {
          declaration: 'expressly_authorized_original',
          authorAttestation: 'I authored this work — contact creator@example.org for verification.',
          authorizedAtMs: NOW_MS - 60_000,
        },
      })],
    })).success).toBe(false)
    expect(creatorTrackManifestSchema.safeParse(buildValidManifest({
      attributionChain: [{
        ...buildValidManifest().attributionChain[0]!,
        attributionText: 'Curated by Creator Fixture One (mailto:creator@example.org).',
      }],
    })).success).toBe(false)

    // Clean educational C++/version prose (including sentence-ending semver and 5-part dotted numbers) must NOT false-positive
    const cleanEdu = buildValidManifest({
      summary: 'Release v2.1.0. Basic concepts of C++ std::vector, Section 1.2.3.4.5 notation, and matrix multiplication at 12:30 pace.',
    })
    expect(creatorTrackManifestSchema.safeParse(cleanEdu).success).toBe(true)
    expect(detectCreatorTrackStandard20Violation(cleanEdu)).toEqual([])
  })
})

describe('M5-02A commerce separation & enrollment eligibility', () => {
  test('free public tracks remain enrollable completely independently of paid billing availability, and omitted openTrackSchemaEnabled fails closed', () => {
    const freeRev = publishFixtureTrack({ trackId: 'track-free-01', manifest: buildValidManifest({ trackId: 'track-free-01' }) })

    // P1-5: Omitting openTrackSchemaEnabled fails closed via default-off capability gate
    expect(evaluateCreatorTrackEnrollment({
      revision: freeRev,
      nowMs: NOW_MS,
      withdrawalAuthority: COMPLETE_EMPTY_AUTHORITY,
    })).toEqual({
      eligible: false,
      reason: 'open_track_schema_disabled',
      pricingModel: 'free',
      availability: 'available',
      billingRequired: false,
      entitlementId: null,
    })

    const res = evaluateCreatorTrackEnrollment({
      revision: freeRev,
      nowMs: NOW_MS,
      withdrawalAuthority: COMPLETE_EMPTY_AUTHORITY,
      openTrackSchemaEnabled: true,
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
      withdrawalAuthority: COMPLETE_EMPTY_AUTHORITY,
      openTrackSchemaEnabled: false,
    }).reason).toBe('open_track_schema_disabled')

    // Canonical withdrawal denies even free public tracks
    expect(evaluateCreatorTrackEnrollment({
      revision: freeRev,
      nowMs: NOW_MS,
      openTrackSchemaEnabled: true,
      withdrawalAuthority: completeAuthority(['https://oer.example.org/math/Linear-Algebra/Ch1']),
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

    // P1-5: Omitted openTrackSchemaEnabled fails closed even with paid entitlement
    expect(evaluateCreatorTrackEnrollment({
      revision: paidRev,
      nowMs: NOW_MS,
      withdrawalAuthority: COMPLETE_EMPTY_AUTHORITY,
      paidCreatorCommerceEnabled: true,
      purchaseEntitlement: buildValidEntitlement(),
    }).reason).toBe('open_track_schema_disabled')

    // Default capability-off paidCreatorCommerce denies even with a valid entitlement
    expect(evaluateCreatorTrackEnrollment({
      revision: paidRev,
      nowMs: NOW_MS,
      withdrawalAuthority: COMPLETE_EMPTY_AUTHORITY,
      openTrackSchemaEnabled: true,
      purchaseEntitlement: buildValidEntitlement(),
    })).toMatchObject({ eligible: false, reason: 'paid_commerce_disabled', billingRequired: true })

    // Billing service outage denies paid tracks
    expect(evaluateCreatorTrackEnrollment({
      revision: paidRev,
      nowMs: NOW_MS,
      withdrawalAuthority: COMPLETE_EMPTY_AUTHORITY,
      openTrackSchemaEnabled: true,
      paidCreatorCommerceEnabled: true,
      billingServiceAvailable: false,
      purchaseEntitlement: buildValidEntitlement(),
    }).reason).toBe('billing_unavailable')

    // Missing, unconfirmed, mismatched, refunded, revoked, and expired entitlements are denied
    expect(evaluateCreatorTrackEnrollment({
      revision: paidRev,
      nowMs: NOW_MS,
      withdrawalAuthority: COMPLETE_EMPTY_AUTHORITY,
      openTrackSchemaEnabled: true,
      paidCreatorCommerceEnabled: true,
      purchaseEntitlement: null,
    }).reason).toBe('purchase_entitlement_required')

    expect(evaluateCreatorTrackEnrollment({
      revision: paidRev,
      nowMs: NOW_MS,
      withdrawalAuthority: COMPLETE_EMPTY_AUTHORITY,
      openTrackSchemaEnabled: true,
      paidCreatorCommerceEnabled: true,
      purchaseEntitlement: buildValidEntitlement({ serverConfirmed: false }),
    }).reason).toBe('purchase_not_server_confirmed')

    expect(evaluateCreatorTrackEnrollment({
      revision: paidRev,
      nowMs: NOW_MS,
      withdrawalAuthority: COMPLETE_EMPTY_AUTHORITY,
      openTrackSchemaEnabled: true,
      paidCreatorCommerceEnabled: true,
      purchaseEntitlement: buildValidEntitlement({ trackId: 'track-other-02' }),
    }).reason).toBe('purchase_track_mismatch')

    for (const status of ['pending', 'refunded', 'revoked', 'disputed', 'cancelled'] as const) {
      expect(evaluateCreatorTrackEnrollment({
        revision: paidRev,
        nowMs: NOW_MS,
        withdrawalAuthority: COMPLETE_EMPTY_AUTHORITY,
        openTrackSchemaEnabled: true,
        paidCreatorCommerceEnabled: true,
        purchaseEntitlement: buildValidEntitlement({ status }),
      }).reason).toBe('purchase_refunded_or_revoked')
    }

    expect(evaluateCreatorTrackEnrollment({
      revision: paidRev,
      nowMs: NOW_MS,
      withdrawalAuthority: COMPLETE_EMPTY_AUTHORITY,
      openTrackSchemaEnabled: true,
      paidCreatorCommerceEnabled: true,
      purchaseEntitlement: buildValidEntitlement({ refundedAtMs: NOW_MS - 1 }),
    }).reason).toBe('purchase_refunded_or_revoked')

    // Exact expiration boundary equality (`expiresAtMs === nowMs` is expired; `+ 1` is active)
    expect(evaluateCreatorTrackEnrollment({
      revision: paidRev,
      nowMs: NOW_MS,
      withdrawalAuthority: COMPLETE_EMPTY_AUTHORITY,
      openTrackSchemaEnabled: true,
      paidCreatorCommerceEnabled: true,
      purchaseEntitlement: buildValidEntitlement({ expiresAtMs: NOW_MS }),
    }).reason).toBe('purchase_expired')

    expect(evaluateCreatorTrackEnrollment({
      revision: paidRev,
      nowMs: NOW_MS,
      withdrawalAuthority: COMPLETE_EMPTY_AUTHORITY,
      openTrackSchemaEnabled: true,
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
      withdrawalAuthority: COMPLETE_EMPTY_AUTHORITY,
      openTrackSchemaEnabled: true,
      paidCreatorCommerceEnabled: true,
      purchaseEntitlement: buildValidEntitlement({ expiresAtMs: null }),
    }).eligible).toBe(true)

    // Canonical withdrawal overrides even a valid paid entitlement fail-closed
    expect(evaluateCreatorTrackEnrollment({
      revision: paidRev,
      nowMs: NOW_MS,
      openTrackSchemaEnabled: true,
      paidCreatorCommerceEnabled: true,
      purchaseEntitlement: buildValidEntitlement(),
      withdrawalAuthority: completeAuthority(['https://oer.example.org/math/Linear-Algebra/Ch1']),
    })).toMatchObject({
      eligible: false,
      reason: 'source_withdrawn_suppressed',
      availability: 'source_withdrawn_suppressed',
    })
  })

  test('[Fix Cycle 1 / P2-low #7] preserves exact pathname and query case in URL deduplication while normalizing scheme and hostname per RFC 3986', () => {
    const UPPER_PATH_URL = 'https://oer.example.org/math/Guide?Ref=Alpha'
    const LOWER_PATH_URL = 'https://oer.example.org/math/guide?Ref=Alpha'
    const LOWER_QUERY_URL = 'https://oer.example.org/math/Guide?Ref=alpha'
    const HOST_CASE_DUP_URL = 'HTTPS://OER.EXAMPLE.ORG/math/Guide?Ref=Alpha'

    // 1. Distinct path/query case URLs in the SAME manifest are accepted as distinct sources & preserved in sourceDependencies!
    const caseDistinctManifest = buildValidManifest({
      trackId: 'track-case-distinct-01',
      sources: [
        buildOerSource({ sourceAlias: 'src-guide-upper', canonicalUrl: UPPER_PATH_URL }),
        buildOerSource({ sourceAlias: 'src-guide-lower', canonicalUrl: LOWER_PATH_URL, licenseEvidenceDigest: DIGEST_C, snapshotContentDigest: DIGEST_D }),
        buildOerSource({ sourceAlias: 'src-query-lower', canonicalUrl: LOWER_QUERY_URL, licenseEvidenceDigest: DIGEST_B, snapshotContentDigest: DIGEST_C }),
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
          sourceAliases: ['src-guide-upper', 'src-guide-lower', 'src-query-lower'],
        },
      ],
      prerequisiteEdges: [],
      instructionalMaterials: [
        {
          materialId: 'mat-case-01',
          objectiveKey: 'obj-vectors',
          kind: 'reading_pointer',
          title: 'Case-Sensitive Reference Guide',
          summary: 'Guided reading referencing case-distinct OER chapters.',
          mediaDescription: null,
          sourceAlias: 'src-guide-upper',
          awardsMastery: false,
          disjointFromScoredAssessments: true,
        },
      ],
      attributionChain: [
        {
          entryId: 'attr-track-case-distinct-01-r1',
          trackId: 'track-case-distinct-01',
          revisionNumber: 1,
          creatorDisplayName: 'Creator Fixture One',
          licenseId: 'CC-BY-4.0',
          licenseVersion: '4.0',
          attributionText: 'Curated by Creator Fixture One from Open Math Collective (CC-BY-4.0).',
          sourceCanonicalUrls: [UPPER_PATH_URL, LOWER_PATH_URL, LOWER_QUERY_URL],
          inherited: false,
        },
      ],
    })

    expect(creatorTrackManifestSchema.safeParse(caseDistinctManifest).success).toBe(true)
    const published = publishFixtureTrack({ trackId: 'track-case-distinct-01', manifest: caseDistinctManifest })
    expect(published.sourceDependencies.map(d => d.canonicalUrl).sort()).toEqual([
      UPPER_PATH_URL,
      LOWER_QUERY_URL,
      LOWER_PATH_URL,
    ].sort())

    // 2. Host/scheme case-only duplicate is still rejected as duplicate per RFC 3986.
    const hostDupManifest = buildValidManifest({
      trackId: 'track-host-dup-01',
      sources: [
        buildOerSource({ sourceAlias: 'src-guide-1', canonicalUrl: UPPER_PATH_URL }),
        buildOerSource({ sourceAlias: 'src-guide-2', canonicalUrl: HOST_CASE_DUP_URL }),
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
          sourceAliases: ['src-guide-1'],
        },
      ],
      prerequisiteEdges: [],
      instructionalMaterials: [
        {
          materialId: 'mat-host-01',
          objectiveKey: 'obj-vectors',
          kind: 'reading_pointer',
          title: 'Host Case Dup Test',
          summary: 'Verifies RFC 3986 host normalization catches duplicates.',
          mediaDescription: null,
          sourceAlias: 'src-guide-1',
          awardsMastery: false,
          disjointFromScoredAssessments: true,
        },
      ],
    })
    expect(creatorTrackManifestSchema.safeParse(hostDupManifest).success).toBe(false)

    // 3. Fork merging parent `/math/Guide?Ref=Alpha` + child `/math/guide?Ref=Alpha` preserves BOTH case-distinct dependencies!
    const rootRev = publishFixtureTrack({
      trackId: 'track-case-root-01',
      manifest: buildValidManifest({
        trackId: 'track-case-root-01',
        sources: [buildOerSource({ canonicalUrl: UPPER_PATH_URL })],
        attributionChain: [{
          entryId: 'attr-track-case-root-01-r1',
          trackId: 'track-case-root-01',
          revisionNumber: 1,
          creatorDisplayName: 'Creator Fixture One',
          licenseId: 'CC-BY-4.0',
          licenseVersion: '4.0',
          attributionText: 'Curated by Creator Fixture One from Open Math Collective (CC-BY-4.0).',
          sourceCanonicalUrls: [UPPER_PATH_URL],
          inherited: false,
        }],
      }),
    })
    const forkedDraft = deriveForkedTrackDraft(rootRev, {
      newDraftId: 'draft-case-fork-01',
      newTrackId: 'track-case-fork-01',
      newSlug: 'case-fork-track',
      newCreatorDisplayName: 'Creator Fixture Two',
      newCreatorHandle: 'creator-fixture-02',
      ownerWorkspaceRef: 'ws-private-fixture-02',
      updatedAtMs: NOW_MS + 1_000,
      withdrawalAuthority: COMPLETE_EMPTY_AUTHORITY,
    })
    const childRev = publishCreatorTrackDraft({
      ...forkedDraft,
      manifest: {
        ...forkedDraft.manifest,
        sources: [buildOerSource({ canonicalUrl: LOWER_PATH_URL })],
      },
    }, {
      revisionId: 'rev-track-case-fork-01-v1',
      revisionNumber: 1,
      publishedAtMs: NOW_MS + 2_000,
      withdrawalAuthority: COMPLETE_EMPTY_AUTHORITY,
      parentPublishedRevision: rootRev,
    })
    expect(childRev.sourceDependencies.map(d => d.canonicalUrl).sort()).toEqual([UPPER_PATH_URL, LOWER_PATH_URL].sort())
  })
})
