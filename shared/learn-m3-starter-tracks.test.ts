import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, test } from 'vitest'
import { LEARN_V2_BLUEPRINT_LIMITS } from './learn-v2-blueprint'
import { LearnInputValidationError } from './learn-v2-errors'
import {
  BUDDS_TRACK_SCHEMA_VERSION,
  FLAGSHIP_STARTER_TRACKS,
  STARTER_TRACK_ALLOWED_LICENSE_IDS,
  STARTER_TRACK_CADENCE_LIMITS,
  STARTER_TRACK_FLAGSHIP_SLUGS,
  STARTER_TRACK_PENDING_LICENSE_EVIDENCE_DIGEST,
  STARTER_TRACK_RIGHTS_POLICY_VERSION,
  STARTER_TRACK_T1_PROVENANCE_LABEL,
  STARTER_TRACK_T2_PROVENANCE_LABEL,
  assertStarterTrackStandard20Clean,
  getFlagshipStarterTrackBySlug,
  isValidStarterTrackHttpsUrl,
  listPublicStarterTrackPreviews,
  projectPublicStarterTrackPreview,
  scanStarterTrackStandard20,
  validateStarterTrackCatalog,
  validateStarterTrackManifest,
  type StarterTrackManifest,
} from './learn-m3-starter-tracks'

const REPO_ROOT = resolve(import.meta.dirname, '..')
const DETERMINISTIC_LICENSE_DIGEST = 'a'.repeat(64)
const DETERMINISTIC_SNAPSHOT_DIGEST = 'b'.repeat(64)

function cloneTrack(slug = 'python-programming'): Record<string, unknown> {
  const track = getFlagshipStarterTrackBySlug(slug)
  if (!track) throw new Error(`Missing flagship track fixture: ${slug}`)
  return structuredClone(track) as unknown as Record<string, unknown>
}

describe('M3-8A flagship 10 starter tracks catalog integrity', () => {
  test('ships exact 10 commercially-cleared flagship tracks passing schema, bounds, DAG, attribution, scope, and #20 checks', () => {
    expect(FLAGSHIP_STARTER_TRACKS).toHaveLength(10)
    expect(FLAGSHIP_STARTER_TRACKS.map(track => track.slug)).toEqual([...STARTER_TRACK_FLAGSHIP_SLUGS])
    expect(FLAGSHIP_STARTER_TRACKS.map(track => track.catalogOrder)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])
    expect(Object.isFrozen(FLAGSHIP_STARTER_TRACKS)).toBe(true)
    expect(Object.isFrozen(FLAGSHIP_STARTER_TRACKS[0]!.sources[0])).toBe(true)

    const revalidated = validateStarterTrackCatalog(FLAGSHIP_STARTER_TRACKS)
    expect(revalidated).toHaveLength(10)

    for (const track of FLAGSHIP_STARTER_TRACKS) {
      expect(track.schemaVersion).toBe(BUDDS_TRACK_SCHEMA_VERSION)
      expect(track.milestones.length).toBeGreaterThanOrEqual(LEARN_V2_BLUEPRINT_LIMITS.minimumMilestones)
      expect(track.milestones.length).toBeLessThanOrEqual(LEARN_V2_BLUEPRINT_LIMITS.maximumMilestones)
      expect(track.objectives.length).toBeGreaterThanOrEqual(LEARN_V2_BLUEPRINT_LIMITS.minimumObjectives)
      expect(track.objectives.length).toBeLessThanOrEqual(LEARN_V2_BLUEPRINT_LIMITS.maximumObjectives)
      expect(track.prerequisiteEdges.length).toBeLessThanOrEqual(LEARN_V2_BLUEPRINT_LIMITS.maximumPrerequisiteEdges)
      expect(track.weeklyMinutes).toBeGreaterThanOrEqual(track.minimumDayMinutes)
      expect(track.minimumDayMinutes).toBeGreaterThanOrEqual(STARTER_TRACK_CADENCE_LIMITS.minimumDayMinutesFloor)
      expect(track.minimumDayMinutes).toBeLessThanOrEqual(STARTER_TRACK_CADENCE_LIMITS.minimumDayMinutesCeiling)

      for (const objective of track.objectives) {
        expect(objective.estimatedMinutes).toBeGreaterThanOrEqual(LEARN_V2_BLUEPRINT_LIMITS.minimumObjectiveMinutes)
        expect(objective.estimatedMinutes).toBeLessThanOrEqual(LEARN_V2_BLUEPRINT_LIMITS.maximumObjectiveMinutes)
      }

      for (const source of track.sources) {
        expect(STARTER_TRACK_ALLOWED_LICENSE_IDS).toContain(source.licenseId)
        expect(isValidStarterTrackHttpsUrl(source.canonicalUrl)).toBe(true)
        expect(isValidStarterTrackHttpsUrl(source.licenseUrl)).toBe(true)
        expect(source.rightsPolicyVersion).toBe(STARTER_TRACK_RIGHTS_POLICY_VERSION)
        // Static seed manifests MUST default to pending_live_ingestion — never pre-claim T0 verified authority.
        expect(source.verificationStatus).toBe('pending_live_ingestion')
        expect(source.licenseEvidenceDigest).toBe(STARTER_TRACK_PENDING_LICENSE_EVIDENCE_DIGEST)
        expect(source.snapshotContentDigest).toBeUndefined()
        expect(source.verifiedSnapshotId).toBeUndefined()
        expect(source.verifiedAt).toBeUndefined()
      }

      expect(track.publicDemonstration.disjointFromScoredAssessments).toBe(true)
      expect(track.publicDemonstration.awardsMastery).toBe(false)
      expect(['T1', 'T2']).toContain(track.publicDemonstration.provenanceTier)
      if (track.publicDemonstration.provenanceTier === 'T2') {
        expect(track.publicDemonstration.provenanceLabel).toBe(STARTER_TRACK_T2_PROVENANCE_LABEL)
      }

      expect(() => assertStarterTrackStandard20Clean(track, track.slug)).not.toThrow()

      // Owner Option 1 scope truthfulness: zero Void Lab / Tier 3 sandboxed copy anywhere in serialized track.
      const serialized = JSON.stringify(track)
      expect(serialized).not.toMatch(/\bvoid\s+lab\b/iu)
      expect(serialized).not.toMatch(/sandbox\.budds\.app/iu)
      expect(serialized).not.toMatch(/\btier\s*3\s+sandbox/iu)
      // Zero NC / SA / OpenStax / AI-restricted legacy sources anywhere in serialized track.
      expect(serialized).not.toMatch(/\b(?:cc[\s-]*by[\s-]*nc|cc[\s-]*by[\s-]*sa|non[\s-]?commercial|mit\s+ocw|cs50|think\s+python|openstax|no[\s-]*ai|llm[\s-]+restriction)\b/iu)
    }
  })

  test('supports lookup by slug and accepts valid CC0-1.0, Public-Domain, and verified_snapshot manifests', () => {
    expect(getFlagshipStarterTrackBySlug('linear-algebra')?.title).toBe('Linear Algebra for Engineers & ML')
    expect(getFlagshipStarterTrackBySlug('non-existent-track')).toBeNull()

    const cc0Track = cloneTrack('python-programming')
    const cc0Source = (cc0Track.sources as Array<Record<string, unknown>>)[0]!
    cc0Source.licenseId = 'CC0-1.0'
    cc0Source.licenseUrl = 'https://creativecommons.org/publicdomain/zero/1.0/'
    cc0Source.attribution = 'Open Educational Contributors, Python Primer, CC0 1.0 Public Domain Dedication.'
    cc0Source.copyrightNotice = 'Dedicated to the public domain under CC0 1.0.'
    expect(() => validateStarterTrackManifest(cc0Track)).not.toThrow()

    const pdTrack = cloneTrack('python-programming')
    const pdSource = (pdTrack.sources as Array<Record<string, unknown>>)[0]!
    pdSource.licenseId = 'Public-Domain'
    pdSource.licenseUrl = 'https://creativecommons.org/publicdomain/mark/1.0/'
    pdSource.attribution = 'Public Domain Mathematical Tables and Notes, Public Domain Mark 1.0.'
    pdSource.copyrightNotice = 'Identified as free of known copyright restrictions (Public Domain).'
    pdSource.verificationStatus = 'verified_snapshot'
    pdSource.licenseEvidenceDigest = DETERMINISTIC_LICENSE_DIGEST
    pdSource.snapshotContentDigest = DETERMINISTIC_SNAPSHOT_DIGEST
    pdSource.verifiedSnapshotId = 'snap_public_domain_001'
    pdSource.verifiedAt = '2026-12-14T18:00:00Z'

    const validatedPd = validateStarterTrackManifest(pdTrack)
    expect(validatedPd.sources[0]!.verificationStatus).toBe('verified_snapshot')

    const pdPreview = projectPublicStarterTrackPreview(validatedPd)
    expect(pdPreview.availability).toBe('available')
    expect(pdPreview.masteryAuthorityReady).toBe(true)
    expect(pdPreview.syllabusOutline[0]!.objectives[0]!.evidenceStatus).toBe('verified_snapshot')
  })

  test('accepts T1 publicDemonstration only with its exact non-T0 attribution label', () => {
    const track = cloneTrack('python-programming')
    const demo = track.publicDemonstration as Record<string, unknown>
    demo.provenanceTier = 'T1'
    demo.provenanceLabel = STARTER_TRACK_T1_PROVENANCE_LABEL
    expect(() => validateStarterTrackManifest(track)).not.toThrow()
  })
})

describe('Commercial license clearance fail-closed guards', () => {
  test.each([
    'CC-BY-NC',
    'CC-BY-NC-4.0',
    'CC-BY-NC-SA',
    'CC-BY-NC-SA-4.0',
    'CC-BY-ND',
    'CC-BY-ND-4.0',
    'CC-BY-SA',
    'CC-BY-SA-4.0',
    'GFDL',
    'All-Rights-Reserved',
    'MIT',
    'BSD-3-Clause',
    'Unspecified',
    '',
  ])('rejects disallowed or non-commercial licenseId "%s"', (badLicense) => {
    const track = cloneTrack('python-programming')
    const source = (track.sources as Array<Record<string, unknown>>)[0]!
    source.licenseId = badLicense

    expect(() => validateStarterTrackManifest(track)).toThrow(LearnInputValidationError)
  })

  test('rejects mismatched licenseUrl and NC/ND/legacy-OER contradictions in attribution metadata', () => {
    const mismatchedUrl = cloneTrack('python-programming')
    const mismatchedSource = (mismatchedUrl.sources as Array<Record<string, unknown>>)[0]!
    mismatchedSource.licenseUrl = 'https://creativecommons.org/licenses/by-nc-sa/4.0/'
    expect(() => validateStarterTrackManifest(mismatchedUrl)).toThrow(LearnInputValidationError)

    const wrongLicenseUrlForCcBy = cloneTrack('python-programming')
    const wrongUrlSource = (wrongLicenseUrlForCcBy.sources as Array<Record<string, unknown>>)[0]!
    wrongUrlSource.licenseUrl = 'https://creativecommons.org/publicdomain/zero/1.0/'
    expect(() => validateStarterTrackManifest(wrongLicenseUrlForCcBy)).toThrow(LearnInputValidationError)

    for (const forbiddenText of [
      'Licensed under CC BY-NC-SA 4.0 by MIT OCW.',
      'Adapted from CS50x course notes.',
      'Based on Think Python 3rd Edition.',
      'Distributed under GNU Free Documentation License (GFDL).',
      'Copyright Example Publisher. All rights reserved.',
      'Published by OpenStax under noncommercial terms.',
      'Licensed under CC BY-SA 4.0 with share-alike obligations.',
      'Released under no-ai terms with an explicit LLM restriction.',
    ]) {
      const contaminated = cloneTrack('python-programming')
      const source = (contaminated.sources as Array<Record<string, unknown>>)[0]!
      source.attribution = forbiddenText
      expect(() => validateStarterTrackManifest(contaminated)).toThrow(LearnInputValidationError)
    }
  })

  test('rejects openstax.org canonical hosts and license contradictions in publicLocator, subtitle, and summary', () => {
    for (const openStaxUrl of [
      'https://openstax.org/details/books/introduction-python-programming',
      'https://cnx.openstax.org/contents/sample-book',
    ]) {
      const track = cloneTrack('python-programming')
      const source = (track.sources as Array<Record<string, unknown>>)[0]!
      source.canonicalUrl = openStaxUrl
      expect(() => validateStarterTrackManifest(track)).toThrow(/disallowed OER host|OpenStax/iu)
    }

    const locatorContaminated = cloneTrack('python-programming')
    ;((locatorContaminated.sources as Array<Record<string, unknown>>)[0]!).publicLocator = 'Chapters 1-5 (by-nc noncommercial extract, no-ai)'
    expect(() => validateStarterTrackManifest(locatorContaminated)).toThrow(LearnInputValidationError)

    const subtitleContaminated = cloneTrack('python-programming')
    subtitleContaminated.subtitle = 'Python fundamentals adapted from OpenStax with LLM restriction terms.'
    expect(() => validateStarterTrackManifest(subtitleContaminated)).toThrow(LearnInputValidationError)

    const summaryContaminated = cloneTrack('python-programming')
    summaryContaminated.summary = 'Learn Python idioms from a by-sa textbook with noncommercial reuse rules for classroom learners.'
    expect(() => validateStarterTrackManifest(summaryContaminated)).toThrow(LearnInputValidationError)

    for (const badEdition of ['CC BY-NC 4.0', 'AI training prohibited', '2nd ed. — no AI training permitted']) {
      const editionContaminated = cloneTrack('python-programming')
      ;((editionContaminated.sources as Array<Record<string, unknown>>)[0]!).edition = badEdition
      expect(() => validateStarterTrackManifest(editionContaminated)).toThrow(LearnInputValidationError)
    }
  })
})

describe('DAG, URL, blueprint bounds, verification pin, and scope fail-closed guards', () => {
  test('rejects cyclic prerequisiteEdges, self-loops, duplicate edges, and dangling objective refs', () => {
    const directCycle = cloneTrack('python-programming')
    ;(directCycle.prerequisiteEdges as Array<Record<string, string>>).push({
      fromObjectiveKey: 'branching-and-loops',
      toObjectiveKey: 'variables-types-and-expressions',
    })
    expect(() => validateStarterTrackManifest(directCycle)).toThrow(/DAG|cycle/iu)

    const threeNodeCycle = cloneTrack('python-programming')
    ;(threeNodeCycle.prerequisiteEdges as Array<Record<string, string>>).push({
      fromObjectiveKey: 'functions-and-scope',
      toObjectiveKey: 'variables-types-and-expressions',
    })
    expect(() => validateStarterTrackManifest(threeNodeCycle)).toThrow(/DAG|cycle/iu)

    const selfLoop = cloneTrack('python-programming')
    ;(selfLoop.prerequisiteEdges as Array<Record<string, string>>).push({
      fromObjectiveKey: 'functions-and-scope',
      toObjectiveKey: 'functions-and-scope',
    })
    expect(() => validateStarterTrackManifest(selfLoop)).toThrow(/self-loop/iu)

    const duplicateEdge = cloneTrack('python-programming')
    ;(duplicateEdge.prerequisiteEdges as Array<Record<string, string>>).push({
      fromObjectiveKey: 'variables-types-and-expressions',
      toObjectiveKey: 'branching-and-loops',
    })
    expect(() => validateStarterTrackManifest(duplicateEdge)).toThrow(/Duplicate prerequisite edge/iu)

    const danglingFrom = cloneTrack('python-programming')
    ;(danglingFrom.prerequisiteEdges as Array<Record<string, string>>).push({
      fromObjectiveKey: 'ghost-objective',
      toObjectiveKey: 'functions-and-scope',
    })
    expect(() => validateStarterTrackManifest(danglingFrom)).toThrow(/unknown objective/iu)

    const danglingTo = cloneTrack('python-programming')
    ;(danglingTo.prerequisiteEdges as Array<Record<string, string>>).push({
      fromObjectiveKey: 'functions-and-scope',
      toObjectiveKey: 'ghost-target',
    })
    expect(() => validateStarterTrackManifest(danglingTo)).toThrow(/unknown objective/iu)
  })

  test('rejects HTTP URLs, credentials, fragments, bare query markers, trailing-dot hosts, and local/IP hosts in canonicalUrl', () => {
    const badUrls = [
      'http://example.com/books/introduction-python-programming',
      'https://user:secret@example.com/books/introduction-python-programming',
      'https://user@example.com/books/introduction-python-programming',
      'https://example.com/books/introduction-python-programming#chapter-1',
      'https://example.com/books/introduction-python-programming#',
      'https://example.com/book?',
      'https://localhost/python-book',
      'https://localhost./book',
      'https://sub.localhost./book',
      'https://host.local./book',
      'https://metadata.google.internal./book',
      'https://example.com./book',
      'https://127.0.0.1/python-book',
      'javascript:alert(1)',
    ]

    for (const badUrl of badUrls) {
      expect(isValidStarterTrackHttpsUrl(badUrl)).toBe(false)
      const track = cloneTrack('python-programming')
      const source = (track.sources as Array<Record<string, unknown>>)[0]!
      source.canonicalUrl = badUrl
      expect(() => validateStarterTrackManifest(track)).toThrow(LearnInputValidationError)
    }

    // Valid query strings remain allowed.
    expect(isValidStarterTrackHttpsUrl('https://example.com/book?edition=2')).toBe(true)
  })

  test('rejects verified_snapshot without required non-zero digest and snapshot pin fields', () => {
    const missingPinFields = cloneTrack('python-programming')
    const missingPinSource = (missingPinFields.sources as Array<Record<string, unknown>>)[0]!
    missingPinSource.verificationStatus = 'verified_snapshot'
    expect(() => validateStarterTrackManifest(missingPinFields)).toThrow(LearnInputValidationError)

    const zeroDigestSnapshot = cloneTrack('python-programming')
    const zeroDigestSource = (zeroDigestSnapshot.sources as Array<Record<string, unknown>>)[0]!
    zeroDigestSource.verificationStatus = 'verified_snapshot'
    zeroDigestSource.licenseEvidenceDigest = STARTER_TRACK_PENDING_LICENSE_EVIDENCE_DIGEST
    zeroDigestSource.snapshotContentDigest = DETERMINISTIC_SNAPSHOT_DIGEST
    zeroDigestSource.verifiedSnapshotId = 'snap_zero_digest_01'
    zeroDigestSource.verifiedAt = '2026-12-14T18:00:00Z'
    expect(() => validateStarterTrackManifest(zeroDigestSnapshot)).toThrow(/non-zero SHA-256/iu)

    const zeroContentDigest = cloneTrack('python-programming')
    const zeroContentSource = (zeroContentDigest.sources as Array<Record<string, unknown>>)[0]!
    zeroContentSource.verificationStatus = 'verified_snapshot'
    zeroContentSource.licenseEvidenceDigest = DETERMINISTIC_LICENSE_DIGEST
    zeroContentSource.snapshotContentDigest = STARTER_TRACK_PENDING_LICENSE_EVIDENCE_DIGEST
    zeroContentSource.verifiedSnapshotId = 'snap_zero_content_01'
    zeroContentSource.verifiedAt = '2026-12-14T18:00:00Z'
    expect(() => validateStarterTrackManifest(zeroContentDigest)).toThrow(/snapshotContentDigest/iu)

    const invalidDateSnapshot = cloneTrack('python-programming')
    const invalidDateSource = (invalidDateSnapshot.sources as Array<Record<string, unknown>>)[0]!
    invalidDateSource.verificationStatus = 'verified_snapshot'
    invalidDateSource.licenseEvidenceDigest = DETERMINISTIC_LICENSE_DIGEST
    invalidDateSource.snapshotContentDigest = DETERMINISTIC_SNAPSHOT_DIGEST
    invalidDateSource.verifiedSnapshotId = 'snap_bad_date_01'
    invalidDateSource.verifiedAt = '2026-02-30T00:00:00Z'
    expect(() => validateStarterTrackManifest(invalidDateSnapshot)).toThrow(/ISO-8601 UTC/iu)

    const pendingWithPinnedFields = cloneTrack('python-programming')
    const pendingSource = (pendingWithPinnedFields.sources as Array<Record<string, unknown>>)[0]!
    pendingSource.verificationStatus = 'pending_live_ingestion'
    pendingSource.verifiedSnapshotId = 'snap_premature_01'
    expect(() => validateStarterTrackManifest(pendingWithPinnedFields)).toThrow(/pending_live_ingestion/iu)

    const pendingWithNonZeroDigest = cloneTrack('python-programming')
    const pendingDigestSource = (pendingWithNonZeroDigest.sources as Array<Record<string, unknown>>)[0]!
    pendingDigestSource.verificationStatus = 'pending_live_ingestion'
    pendingDigestSource.licenseEvidenceDigest = DETERMINISTIC_LICENSE_DIGEST
    expect(() => validateStarterTrackManifest(pendingWithNonZeroDigest)).toThrow(/zero placeholder licenseEvidenceDigest/iu)
  })

  test('enforces learn-v2-blueprint bounds, cadence invariants, strict keys, ADR-0009 demo tags, and Option 1 scope', () => {
    const tooFewMilestones = cloneTrack('python-programming')
    tooFewMilestones.milestones = (tooFewMilestones.milestones as unknown[]).slice(0, 2)
    expect(() => validateStarterTrackManifest(tooFewMilestones)).toThrow(LearnInputValidationError)

    const tooFewObjectives = cloneTrack('python-programming')
    tooFewObjectives.objectives = (tooFewObjectives.objectives as unknown[]).slice(0, 5)
    expect(() => validateStarterTrackManifest(tooFewObjectives)).toThrow(LearnInputValidationError)

    const outOfBoundsMinutes = cloneTrack('python-programming')
    ;((outOfBoundsMinutes.objectives as Array<Record<string, unknown>>)[0]!).estimatedMinutes = 10
    expect(() => validateStarterTrackManifest(outOfBoundsMinutes)).toThrow(LearnInputValidationError)

    const excessiveMinutes = cloneTrack('python-programming')
    ;((excessiveMinutes.objectives as Array<Record<string, unknown>>)[0]!).estimatedMinutes = 481
    expect(() => validateStarterTrackManifest(excessiveMinutes)).toThrow(LearnInputValidationError)

    const weeklyLessThanMinimumDay = cloneTrack('python-programming')
    weeklyLessThanMinimumDay.weeklyMinutes = 20
    weeklyLessThanMinimumDay.minimumDayMinutes = 30
    expect(() => validateStarterTrackManifest(weeklyLessThanMinimumDay)).toThrow(/weeklyMinutes/iu)

    const extraKeyTrack = cloneTrack('python-programming')
    extraKeyTrack.unexpectedExtraField = true
    expect(() => validateStarterTrackManifest(extraKeyTrack)).toThrow(LearnInputValidationError)

    const t0Demo = cloneTrack('python-programming')
    ;(t0Demo.publicDemonstration as Record<string, unknown>).provenanceTier = 'T0'
    expect(() => validateStarterTrackManifest(t0Demo)).toThrow(LearnInputValidationError)

    const masteryDemo = cloneTrack('python-programming')
    ;(masteryDemo.publicDemonstration as Record<string, unknown>).awardsMastery = true
    expect(() => validateStarterTrackManifest(masteryDemo)).toThrow(LearnInputValidationError)

    const unlabelledT2Demo = cloneTrack('python-programming')
    ;(unlabelledT2Demo.publicDemonstration as Record<string, unknown>).provenanceLabel = 'verified model output'
    expect(() => validateStarterTrackManifest(unlabelledT2Demo)).toThrow(/not source-checked/iu)

    for (const deferredPhrase of [
      'Launch interactive Void Lab experiments inside each lesson.',
      'Embed live widgets from https://sandbox.budds.app/run.',
      'Includes Tier 3 sandboxed simulations out of the box.',
    ]) {
      const deferredScopeTrack = cloneTrack('python-programming')
      deferredScopeTrack.summary = deferredPhrase
      expect(() => validateStarterTrackManifest(deferredScopeTrack)).toThrow(/deferred\/unshipped M3 scope/iu)
    }
  })
})

describe('Learn Standard #20 structural isolation guards', () => {
  test.each([
    'rubric',
    'answerKey',
    'answer_key',
    'criterionResults',
    'scorerNotes',
    'heldOutItem',
    'passingScorePercent',
    'essentialCriterionKeys',
    'assessmentContract',
  ])('rejects forbidden Learn #20 key "%s" at root, nested, and JSON-encoded string positions', (forbiddenKey) => {
    const rootLeaked = { ...cloneTrack('python-programming'), [forbiddenKey]: 'secret' }
    expect(() => assertStarterTrackStandard20Clean(rootLeaked)).toThrow(LearnInputValidationError)
    expect(() => validateStarterTrackManifest(rootLeaked)).toThrow(LearnInputValidationError)

    const nestedLeaked = cloneTrack('python-programming')
    ;((nestedLeaked.objectives as Array<Record<string, unknown>>)[0]!)[forbiddenKey] = { secret: true }
    expect(() => assertStarterTrackStandard20Clean(nestedLeaked)).toThrow(LearnInputValidationError)
    expect(() => validateStarterTrackManifest(nestedLeaked)).toThrow(LearnInputValidationError)

    const jsonEncodedLeaked = cloneTrack('python-programming')
    jsonEncodedLeaked.summary = `Overview payload: {"${forbiddenKey}": "hidden-check"} for study orientation.`
    expect(() => assertStarterTrackStandard20Clean(jsonEncodedLeaked)).toThrow(LearnInputValidationError)
    expect(() => validateStarterTrackManifest(jsonEncodedLeaked)).toThrow(LearnInputValidationError)
  })

  test('rejects multiword Learn #20 answer-key, grading-criteria, and correct-answer prose in public preview while preserving benign instructional prose', () => {
    for (const leakingProse of [
      'Answer key: B for the first question.',
      'Grading criteria: award 5 points for recursion.',
      'The correct answer is B.',
      'Model answer: return memo[n] once base cases are computed.',
    ]) {
      const contaminated = cloneTrack('python-programming')
      ;(contaminated.publicDemonstration as Record<string, unknown>).guidedPreviewNote = leakingProse
      expect(() => validateStarterTrackManifest(contaminated)).toThrow(LearnInputValidationError)
      expect(() => projectPublicStarterTrackPreview(contaminated as never)).toThrow(LearnInputValidationError)
    }

    const benign = cloneTrack('python-programming')
    ;(benign.publicDemonstration as Record<string, unknown>).guidedPreviewNote = 'Compare two candidate approaches using clear evaluation criteria: clarity, edge-case coverage, and runtime.'
    const validated = validateStarterTrackManifest(benign)
    const preview = projectPublicStarterTrackPreview(validated)
    expect(preview.publicDemonstration?.guidedPreviewNote).toContain('evaluation criteria:')
  })

  test('rejects Learn #20 leakage in publicPreview objects, circular references, and excessive nesting', () => {
    const preview = projectPublicStarterTrackPreview(FLAGSHIP_STARTER_TRACKS[0]!)
    expect(() => assertStarterTrackStandard20Clean(preview)).not.toThrow()

    const contaminatedPreview = {
      ...preview,
      publicDemonstration: {
        ...preview.publicDemonstration!,
        guidedPreviewNote: 'Internal scorerNotes: award full credit if the learner mentions hashing.',
      },
    }
    expect(() => assertStarterTrackStandard20Clean(contaminatedPreview)).toThrow(LearnInputValidationError)

    const circular: Record<string, unknown> = { slug: 'circular-check' }
    circular.self = circular
    const circularResult = scanStarterTrackStandard20(circular)
    expect(circularResult.ok).toBe(false)
    if (!circularResult.ok) {
      expect(circularResult.violations[0]!.kind).toBe('circular_reference')
    }
    expect(() => assertStarterTrackStandard20Clean(circular)).toThrow(LearnInputValidationError)

    let deeplyNested: Record<string, unknown> = { leaf: 'ok' }
    for (let i = 0; i < 30; i++) {
      deeplyNested = { child: deeplyNested }
    }
    expect(() => assertStarterTrackStandard20Clean(deeplyNested)).toThrow(LearnInputValidationError)
  })

  test('rejects Unicode Cc/Cf control and zero-width characters in text fields and blocks zero-width #20 bypasses', () => {
    for (const forbiddenChar of ['\u200B', '\u200C', '\u200D', '\uFEFF', '\t', '\n']) {
      const contaminated = cloneTrack('python-programming')
      contaminated.summary = `Learn clear Python programming${forbiddenChar} with structured exercises and functions.`
      expect(() => validateStarterTrackManifest(contaminated)).toThrow(/prohibited control, format/iu)
    }

    // Direct scanner calls must still catch zero-width obfuscation in object keys, serialized JSON keys, and prose.
    expect(() => assertStarterTrackStandard20Clean({ ['rub\u200Bric']: 'hidden' })).toThrow(LearnInputValidationError)
    expect(() => assertStarterTrackStandard20Clean({ note: '{"answer\u200CKey": "42"}' })).toThrow(LearnInputValidationError)
    expect(() => assertStarterTrackStandard20Clean({ note: 'Internal scorer\uFEFFNotes attached here.' })).toThrow(LearnInputValidationError)
    expect(() => assertStarterTrackStandard20Clean({ note: 'Inspect held\u200DOutItem carefully.' })).toThrow(LearnInputValidationError)
  })

  test('fails closed with max_depth_exceeded on embedded JSON strings sitting at exact depth === maxDepth', () => {
    // At maxDepth = 3: root (0) -> a (1) -> b (2) -> c string (3 === maxDepth).
    // Embedded JSON object inside c recurses to depth 4 (> maxDepth) and must fail closed.
    const exactBoundaryPayload = {
      a: {
        b: {
          c: '{"\\u0061nswerKey":"secret"}',
        },
      },
    }
    const boundaryResult = scanStarterTrackStandard20(exactBoundaryPayload, { maxDepth: 3 })
    expect(boundaryResult.ok).toBe(false)
    if (!boundaryResult.ok) {
      expect(boundaryResult.violations.some(v => v.kind === 'max_depth_exceeded')).toBe(true)
    }

    const benignBoundaryJson = {
      a: {
        b: {
          c: '{"safe":true}',
        },
      },
    }
    const benignBoundaryResult = scanStarterTrackStandard20(benignBoundaryJson, { maxDepth: 3 })
    expect(benignBoundaryResult.ok).toBe(false)
    if (!benignBoundaryResult.ok) {
      expect(benignBoundaryResult.violations[0]!.kind).toBe('max_depth_exceeded')
    }

    // One level shallower (string at depth 2 -> embedded JSON at depth 3 === maxDepth) still passes when benign.
    const withinLimitJson = {
      a: {
        b: '{"safe":true}',
      },
    }
    expect(scanStarterTrackStandard20(withinLimitJson, { maxDepth: 3 }).ok).toBe(true)

    // Also verify at default maxObjectScanDepth (24).
    let atDefaultMaxDepth: unknown = '{"safe":true}'
    for (let i = 0; i < STARTER_TRACK_CADENCE_LIMITS.maxObjectScanDepth; i++) {
      atDefaultMaxDepth = { layer: atDefaultMaxDepth }
    }
    expect(() => assertStarterTrackStandard20Clean(atDefaultMaxDepth)).toThrow(/max scan depth/iu)
  })
})

describe('Public preview allowlist DTO & immediate canonical withdrawal suppression (G-01)', () => {
  test('projects strictly allowlisted public previews with zero internal fields and pending mastery authority false', () => {
    const previews = listPublicStarterTrackPreviews()
    expect(previews).toHaveLength(10)

    for (const preview of previews) {
      expect(preview.availability).toBe('available')
      expect(preview.enrollmentAllowed).toBe(true)
      expect(preview.masteryAuthorityReady).toBe(false)
      expect(preview.withdrawnSourceCount).toBe(0)
      expect(preview.suppressionNotice).toBeNull()
      expect(preview.publicDemonstration).not.toBeNull()
      expect(preview.publicDemonstration?.disjointFromScoredAssessments).toBe(true)
      expect(preview.publicDemonstration?.awardsMastery).toBe(false)

      // Ensure zero internal verification/digest/policy keys leak into public badge DTOs.
      for (const badge of preview.sourceAttributionBadges) {
        const badgeKeys = Object.keys(badge)
        expect(badgeKeys).not.toContain('licenseEvidenceDigest')
        expect(badgeKeys).not.toContain('snapshotContentDigest')
        expect(badgeKeys).not.toContain('verifiedSnapshotId')
        expect(badgeKeys).not.toContain('rightsPolicyVersion')
      }

      const expectedMinutes = preview.syllabusOutline
        .flatMap(milestone => milestone.objectives)
        .reduce((sum, objective) => sum + objective.estimatedMinutes, 0)
      expect(preview.cadence.totalEstimatedMinutes).toBe(expectedMinutes)
      expect(() => assertStarterTrackStandard20Clean(preview)).not.toThrow()
    }
  })

  test('immediately suppresses and redacts withdrawn canonical URLs (including casing/trailing-slash variants) fail-closed', () => {
    const pythonTrack = getFlagshipStarterTrackBySlug('python-programming')!
    const withdrawnUrl = pythonTrack.sources[0]!.canonicalUrl

    // Test both Set and Array forms, plus uppercase host & trailing slash normalization.
    const variants: Array<ReadonlySet<string> | ReadonlyArray<string>> = [
      new Set([withdrawnUrl]),
      [withdrawnUrl.replace('https://link.springer.com', 'https://LINK.SPRINGER.COM') + '/'],
    ]

    for (const withdrawnInput of variants) {
      const suppressed = projectPublicStarterTrackPreview(pythonTrack, withdrawnInput)
      expect(suppressed.availability).toBe('source_withdrawn_suppressed')
      expect(suppressed.enrollmentAllowed).toBe(false)
      expect(suppressed.masteryAuthorityReady).toBe(false)
      expect(suppressed.withdrawnSourceCount).toBe(1)
      expect(suppressed.sourceAttributionBadges).toEqual([])
      expect(suppressed.publicDemonstration).toBeNull()
      expect(suppressed.suppressionNotice).toContain('withdrawn')

      // Withdrawn source URL and alias must not appear anywhere in the suppressed preview.
      const serialized = JSON.stringify(suppressed)
      expect(serialized).not.toContain(withdrawnUrl)
      expect(serialized).not.toContain(pythonTrack.sources[0]!.sourceAlias)

      for (const milestone of suppressed.syllabusOutline) {
        for (const objective of milestone.objectives) {
          expect(objective.sourceAliases).toEqual([])
          expect(objective.evidenceStatus).toBe('source_withdrawn_suppressed')
        }
      }
    }
  })

  test('suppresses every track sharing a withdrawn canonical URL while preserving unaffected tracks', () => {
    const sharedSystemsUrl = 'https://book.systemsapproach.org/'
    const previews = listPublicStarterTrackPreviews(new Set([sharedSystemsUrl]))

    const webPreview = previews.find(item => item.slug === 'web-engineering')!
    const distributedPreview = previews.find(item => item.slug === 'distributed-systems-design')!
    const economicsPreview = previews.find(item => item.slug === 'principles-of-economics')!

    expect(webPreview.availability).toBe('source_withdrawn_suppressed')
    expect(webPreview.enrollmentAllowed).toBe(false)
    expect(webPreview.withdrawnSourceCount).toBe(1)
    expect(webPreview.sourceAttributionBadges.map(b => b.canonicalUrl)).not.toContain(sharedSystemsUrl)
    expect(webPreview.publicDemonstration).toBeNull()

    expect(distributedPreview.availability).toBe('source_withdrawn_suppressed')
    expect(distributedPreview.enrollmentAllowed).toBe(false)
    expect(distributedPreview.withdrawnSourceCount).toBe(1)
    expect(distributedPreview.sourceAttributionBadges.map(b => b.canonicalUrl)).not.toContain(sharedSystemsUrl)
    expect(distributedPreview.publicDemonstration).toBeNull()

    expect(economicsPreview.availability).toBe('available')
    expect(economicsPreview.enrollmentAllowed).toBe(true)
    expect(economicsPreview.sourceAttributionBadges).toHaveLength(2)
    expect(economicsPreview.publicDemonstration).not.toBeNull()

    // Total 8 unaffected tracks remain available, 2 sharing the withdrawn URL are suppressed.
    expect(previews.filter(item => item.availability === 'available')).toHaveLength(8)
    expect(previews.filter(item => item.availability === 'source_withdrawn_suppressed')).toHaveLength(2)
  })
})

describe('Pure deterministic zero-spend catalog guarantees', () => {
  test('has zero Exa, Convex, Nitro, or network imports/calls in shared/learn-m3-starter-tracks.ts', () => {
    const source = readFileSync(resolve(REPO_ROOT, 'shared/learn-m3-starter-tracks.ts'), 'utf8')
    const importMatches = [...source.matchAll(/^\s*import\s+.+?\s+from\s+['"]([^'"]+)['"]/gmu)].map(match => match[1])

    expect(importMatches).toEqual([
      'zod',
      './learn-v2-blueprint',
      './learn-v2-errors',
    ])

    // Strip block and line comments so executable code and data literals are inspected strictly.
    const codeOnly = source
      .replace(/\/\*[\s\S]*?\*\//gu, '')
      .replace(/(^|[^:])\/\/.*$/gmu, '$1')

    expect(codeOnly).not.toMatch(/\bfetch\s*\(/u)
    expect(codeOnly).not.toMatch(/\bexa\b/iu)
    expect(codeOnly).not.toMatch(/\bXMLHttpRequest\b/u)
    expect(codeOnly).not.toMatch(/\bnode:(?:http|https|net|tls|dns|fs)\b/u)
    expect(codeOnly).not.toMatch(/convex\//u)
    expect(codeOnly).not.toMatch(/server\//u)
  })

  test('rejects duplicate slugs or duplicate catalogOrder across a catalog', () => {
    const first = FLAGSHIP_STARTER_TRACKS[0]!
    const duplicateSlug: StarterTrackManifest = {
      ...structuredClone(FLAGSHIP_STARTER_TRACKS[1]!),
      slug: first.slug,
    }
    expect(() => validateStarterTrackCatalog([first, duplicateSlug])).toThrow(/Duplicate starter track slug/iu)

    const duplicateOrder: StarterTrackManifest = {
      ...structuredClone(FLAGSHIP_STARTER_TRACKS[1]!),
      catalogOrder: first.catalogOrder,
    }
    expect(() => validateStarterTrackCatalog([first, duplicateOrder])).toThrow(/Duplicate starter track catalogOrder/iu)
  })
})
