import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, test } from 'vitest'
import {
  M3_BILLING_PLAN_TIERS,
  resolveEffectiveEntitlement,
  resolveFreeDefaultEntitlement,
} from './learn-m3-billing'
import {
  STARTER_TRACK_ALLOWED_LICENSE_IDS,
  normalizeStarterTrackCanonicalUrl,
} from './learn-m3-starter-tracks'
import {
  LEARN_M4_MICROLAB_CONTRACT_VERSION,
  MICROLAB_T0_PROVENANCE_LABEL,
  MICROLAB_T1_PROVENANCE_LABEL,
  MICROLAB_T2_PROVENANCE_LABEL,
  getDeclarativeMicroLabTemplateById,
  normalizeMicroLabCanonicalUrl,
  type MicroLabTemplateEnvelope,
} from './learn-m4-microlabs'
import {
  ACTIVE_VIEWING_STAGES,
  CONCEPT_MICROLAB_CACHE_ALLOWED_OPEN_LICENSES,
  CONCEPT_MICROLAB_CACHE_T2_UNGROUNDED_DIGEST,
  LEARN_M4_MULTIMODAL_CONTRACT_VERSION,
  LEARN_M4_MULTIMODAL_MODES,
  MAINTENANCE_DRILL_ELIGIBLE_RUNGS,
  MULTIMODAL_BILLING_TIERS,
  MULTIMODAL_PHASE_E_MASTERY_LADDER_RUNGS,
  MULTIMODAL_T0_PROVENANCE_LABEL,
  MULTIMODAL_T1_PROVENANCE_LABEL,
  MULTIMODAL_T2_PROVENANCE_LABEL,
  MULTIMODAL_WITHDRAWN_SUPPRESSED_TITLES,
  MULTIMODAL_WITHDRAWN_SUPPRESSION_NOTICES,
  ORAL_TEACH_BACK_PROTOCOL_CODE,
  assertMultimodalStandard20Clean,
  buildConceptMicroLabCacheKey,
  computeMaintenanceDrillNextReview,
  detectMultimodalForbiddenDisclosureKeys,
  evaluateAudioMilestoneQuota,
  getMultimodalVoidCapabilityEnvelope,
  isConceptEligibleForMaintenanceDrill,
  multimodalCapabilityEnvelopeSchema,
  normalizeCanonicalSourceUrl,
  projectCachedConceptMicroLab,
  projectPublicActiveViewingLesson,
  projectPublicMaintenanceDrillCard,
  projectPublicMilestoneLecture,
  projectPublicOralTeachBackFeedback,
  projectPublicOralTeachBackPrompt,
  selectMaintenanceDrillQueue,
  validateActiveViewingTransition,
  validateActiveViewingVideoLesson,
  validateAudioMilestoneLecture,
  validateConceptMicroLabCacheEntry,
  validateMaintenanceDrillCandidate,
  validateOralTeachBackFeedback,
  validateOralTeachBackPrompt,
} from './learn-m4-multimodal-voids'
import { LearnInputValidationError } from './learn-v2-errors'
import { LEARN_MASTERY_LADDER_RUNGS } from './learn-v2-mastery-ladder'

const REPO_ROOT = resolve(import.meta.dirname, '..')
const NOW_MS = 1_790_000_000_000
const SAMPLE_SOURCE_DIGEST = 'a'.repeat(64)

function sampleSourceDep(url = 'https://oer.example.org/guides/Linear-Algebra/Eigenvalues?a=1&b=2') {
  return {
    canonicalUrl: url,
    license: 'CC-BY-4.0',
    attribution: 'Open Math Collective (CC-BY-4.0)',
  }
}

function buildValidAudioLecture(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    contractVersion: LEARN_M4_MULTIMODAL_CONTRACT_VERSION,
    mode: 'audio_milestone_lecture',
    lectureId: 'lec-linear-algebra-m1',
    subjectId: 'subj-linear-algebra',
    milestoneId: 'ms-eigenvalues',
    title: 'Eigenvalues and Linear Transformations',
    summary: 'Two hosts walk through geometric intuition for invariant directions under matrix transformations.',
    conceptIds: ['concept-eigenvalues', 'concept-eigenvectors'],
    provenanceTier: 'T0',
    provenanceLabel: MULTIMODAL_T0_PROVENANCE_LABEL,
    rightsDependent: true,
    sourceDependencies: [sampleSourceDep()],
    targetDurationMinutes: 8,
    hostFormat: 'two_host_grounded',
    awardsMastery: false,
    audioUrl: 'https://cdn.budds.app/audio/lec-linear-algebra-m1.mp3',
    transcriptSegments: [
      {
        segmentIndex: 0,
        speaker: 'host_a',
        startSeconds: 0,
        endSeconds: 45,
        text: 'Welcome back. Today we examine directions that only stretch or flip under a matrix transformation.',
        citedSourceUrls: ['https://oer.example.org/guides/Linear-Algebra/Eigenvalues?a=1&b=2'],
      },
      {
        segmentIndex: 1,
        speaker: 'host_b',
        startSeconds: 45,
        endSeconds: 95,
        text: 'Notice how scaling along an invariant axis simplifies repeated matrix powers.',
      },
    ],
    ...overrides,
  }
}

function buildValidOralPrompt(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    contractVersion: LEARN_M4_MULTIMODAL_CONTRACT_VERSION,
    mode: 'oral_teach_back',
    protocolCode: ORAL_TEACH_BACK_PROTOCOL_CODE,
    promptId: 'speak-bayes-01',
    conceptId: 'concept-bayes-rule',
    title: 'Explain Base-Rate Neglect Aloud',
    prompt: 'Explain in your own words why a 95 percent accurate screening test can still produce mostly false positives when prevalence is rare.',
    targetDurationSeconds: 90,
    supportsTranscriptFallback: true,
    awardsMastery: false,
    provenanceTier: 'T1',
    provenanceLabel: MULTIMODAL_T1_PROVENANCE_LABEL,
    rightsDependent: true,
    sourceDependencies: [sampleSourceDep('https://stats-oer.example.org/chapters/Bayes-Rule?lang=en&rev=2')],
    ...overrides,
  }
}

function buildValidOralFeedback(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    contractVersion: LEARN_M4_MULTIMODAL_CONTRACT_VERSION,
    mode: 'oral_teach_back',
    protocolCode: ORAL_TEACH_BACK_PROTOCOL_CODE,
    feedbackId: 'fb-speak-bayes-01',
    promptId: 'speak-bayes-01',
    conceptId: 'concept-bayes-rule',
    intelligibilityBand: 'clear',
    organizationBand: 'well_structured',
    conceptCoverageNotes: [
      'Connected rare prevalence to the total pool of false positives.',
      'Could contrast sensitivity with posterior probability more explicitly.',
    ],
    followUpPrompt: 'How would your explanation change if prevalence rose from 1 percent to 25 percent?',
    transcriptExcerpt: 'Even when a test catches almost every true case, the much larger healthy population generates many false alarms.',
    awardsMastery: false,
    provenanceTier: 'T1',
    provenanceLabel: MULTIMODAL_T1_PROVENANCE_LABEL,
    rightsDependent: true,
    sourceDependencies: [sampleSourceDep('https://stats-oer.example.org/chapters/Bayes-Rule?lang=en&rev=2')],
    ...overrides,
  }
}

function buildValidDrillCard(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    contractVersion: LEARN_M4_MULTIMODAL_CONTRACT_VERSION,
    mode: 'maintenance_drill',
    cardId: 'card-01',
    conceptId: 'concept-bfs-queue',
    masteryRung: 'independent',
    evidenceAvailability: 'available',
    prompt: 'Contrast the frontier ordering invariant of BFS with DFS on an unweighted graph.',
    estimatedSeconds: 45,
    dueAtMs: NOW_MS - 60_000,
    stabilityDays: 7,
    easeFactor: 2.5,
    repetitions: 2,
    intervalDays: 6,
    isWithdrawn: false,
    isSuppressed: false,
    provenanceTier: 'T0',
    provenanceLabel: MULTIMODAL_T0_PROVENANCE_LABEL,
    rightsDependent: true,
    sourceDependencies: [sampleSourceDep('https://algorithms-oer.example.org/graphs/BFS?a=1&b=2')],
    awardsMastery: false,
    ...overrides,
  }
}

function buildValidVideoLesson(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    contractVersion: LEARN_M4_MULTIMODAL_CONTRACT_VERSION,
    mode: 'active_viewing_video',
    lessonId: 'vid-sql-joins-01',
    title: 'Visualizing Left Outer Joins and Null Preservation',
    conceptIds: ['concept-sql-left-join', 'concept-relational-nulls'],
    videoUrl: 'https://media-oer.example.org/videos/sql-left-join?res=1080p&lang=en',
    durationSeconds: 320,
    captionTrack: {
      language: 'en-US',
      cues: [
        { startSeconds: 0, endSeconds: 20, text: 'A left outer join preserves every row from the left relation.' },
        { startSeconds: 20, endSeconds: 45, text: 'Unmatched right columns fill with NULL rather than dropping the left row.' },
      ],
    },
    accessibleTranscript: 'A left outer join preserves every row from the left relation. Unmatched right columns fill with NULL rather than dropping the left row.',
    preWatchPredictionPrompt: 'Before watching, predict how many rows remain when joining 5 customers to 2 matching orders with a LEFT JOIN.',
    takeawaysPrompt: 'Summarize the key difference between filtering in the ON clause versus the WHERE clause.',
    uncertaintyPrompt: 'Which edge case with NULL keys or duplicate matches still feels uncertain?',
    freshTransferPrompt: 'Write a short query plan showing how to find products with zero recorded shipments.',
    textOnlyFallbackSummary: 'Text-only walkthrough: LEFT JOIN keeps all left rows, attaches matching right rows, and emits NULLs for unmatched right attributes.',
    provenanceTier: 'T0',
    provenanceLabel: MULTIMODAL_T0_PROVENANCE_LABEL,
    rightsDependent: true,
    sourceDependencies: [sampleSourceDep('https://sql-oer.example.org/joins/Left-Outer?a=1&b=2')],
    awardsMastery: false,
    ...overrides,
  }
}

function buildVerifiedMicroLabTemplate(
  tier: 'T0' | 'T1' | 'T2' = 'T0',
  license = 'CC-BY-4.0',
  sourceUrl = 'https://algorithms-oer.example.org/graphs/BFS?a=1&b=2',
): MicroLabTemplateEnvelope {
  const base = structuredClone(getDeclarativeMicroLabTemplateById('bfs-queue-traversal')!)
  if (tier === 'T2') {
    return {
      ...base,
      provenanceTier: 'T2',
      provenanceLabel: MICROLAB_T2_PROVENANCE_LABEL,
      rightsDependent: false,
      sourceDependencies: [],
    }
  }
  return {
    ...base,
    provenanceTier: tier,
    provenanceLabel: tier === 'T0' ? MICROLAB_T0_PROVENANCE_LABEL : MICROLAB_T1_PROVENANCE_LABEL,
    rightsDependent: true,
    sourceDependencies: [
      {
        canonicalUrl: sourceUrl,
        license,
        attribution: 'Open Algorithms Collective',
      },
    ],
  }
}

function buildValidCacheEntry(options: {
  tier?: 'T0' | 'T1' | 'T2'
  license?: string
  sourceUrl?: string
  conceptSlug?: string
  sourceDigest?: string
  templateOverrides?: Record<string, unknown>
} = {}): Record<string, unknown> {
  const tier = options.tier ?? 'T0'
  const conceptSlug = options.conceptSlug ?? 'cs-graph-bfs-traversal'
  const sourceDigest = options.sourceDigest ?? (tier === 'T2' ? CONCEPT_MICROLAB_CACHE_T2_UNGROUNDED_DIGEST : SAMPLE_SOURCE_DIGEST)
  const template = {
    ...buildVerifiedMicroLabTemplate(tier, options.license ?? 'CC-BY-4.0', options.sourceUrl),
    ...(options.templateOverrides ?? {}),
  }
  const cacheKey = buildConceptMicroLabCacheKey({
    conceptSlug,
    engineKind: 'algorithm_stepper',
    schemaVersion: LEARN_M4_MICROLAB_CONTRACT_VERSION,
    sourceDigest,
  })
  return {
    contractVersion: LEARN_M4_MULTIMODAL_CONTRACT_VERSION,
    mode: 'concept_lab_cache',
    cacheKey,
    conceptSlug,
    engineKind: 'algorithm_stepper',
    schemaVersion: LEARN_M4_MICROLAB_CONTRACT_VERSION,
    sourceDigest,
    verifiedTrackSlug: 'cs-foundations',
    cachedAtMs: NOW_MS,
    awardsMastery: false,
    template,
  }
}

describe('M4-05A: module purity & cross-module contract alignment', () => {
  test('module source is 100% pure TypeScript + Zod v4 (zero Convex/Nitro/Vue/DOM/Node/Math.random)', () => {
    const rawSource = readFileSync(resolve(REPO_ROOT, 'shared/learn-m4-multimodal-voids.ts'), 'utf8')
    const codeOnly = rawSource
      .replace(/\/\*[\s\S]*?\*\//gu, '')
      .replace(/\/\/[^\n]*/gu, '')
    expect(codeOnly).not.toMatch(/from\s+['"]convex\//)
    expect(codeOnly).not.toMatch(/from\s+['"](?:vue|nuxt|h3|nitropack|nitro)/)
    expect(codeOnly).not.toMatch(/from\s+['"]node:/)
    expect(codeOnly).not.toContain('Math.random(')
    expect(codeOnly).not.toContain('eval(')
    expect(codeOnly).not.toContain('new Function')
    expect(codeOnly).not.toContain('process.env')
    expect(codeOnly).not.toContain('window.')
    expect(codeOnly).not.toContain('document.')
  })

  test('aligns exactly with LEARN_MASTERY_LADDER_RUNGS, M3_BILLING_PLAN_TIERS, STARTER_TRACK_ALLOWED_LICENSE_IDS, and URL normalizer', () => {
    expect([...MULTIMODAL_PHASE_E_MASTERY_LADDER_RUNGS]).toEqual([...LEARN_MASTERY_LADDER_RUNGS])
    expect([...MAINTENANCE_DRILL_ELIGIBLE_RUNGS]).toEqual(['independent', 'retained'])
    expect([...MULTIMODAL_BILLING_TIERS]).toEqual([...M3_BILLING_PLAN_TIERS])
    expect([...CONCEPT_MICROLAB_CACHE_ALLOWED_OPEN_LICENSES]).toEqual([...STARTER_TRACK_ALLOWED_LICENSE_IDS])

    const urls = [
      'HTTPS://OER.EXAMPLE.ORG:443/Guides/Intro///?b=2&a=1#frag',
      'https://example.org/',
      'https://example.org:8443/path/to/doc/?x=1',
      'not-a-valid-url',
    ]
    for (const url of urls) {
      expect(normalizeCanonicalSourceUrl(url)).toBe(normalizeStarterTrackCanonicalUrl(url))
      expect(normalizeCanonicalSourceUrl(url)).toBe(normalizeMicroLabCanonicalUrl(url))
    }

    const envelope = getMultimodalVoidCapabilityEnvelope()
    expect(multimodalCapabilityEnvelopeSchema.parse(envelope)).toEqual(envelope)
    expect(envelope.contractVersion).toBe('learn-v2.m4-multimodal.v1')
    expect(envelope.modes).toEqual([...LEARN_M4_MULTIMODAL_MODES])
    expect(envelope.awardsMastery).toBe(false)

    // Exact-membership uniqueness: rejects duplicate modes, tiers, or eligible rungs.
    expect(multimodalCapabilityEnvelopeSchema.safeParse({
      ...envelope,
      modes: ['audio_milestone_lecture', 'audio_milestone_lecture', 'oral_teach_back', 'maintenance_drill', 'active_viewing_video'],
    }).success).toBe(false)
    expect(multimodalCapabilityEnvelopeSchema.safeParse({
      ...envelope,
      provenanceTiers: ['T0', 'T0', 'T2'],
    }).success).toBe(false)
    expect(multimodalCapabilityEnvelopeSchema.safeParse({
      ...envelope,
      maintenanceEligibleRungs: ['independent', 'independent'],
    }).success).toBe(false)
  })
})

describe('Modality 1 — Audio Milestone Lectures (audio_milestone_lecture)', () => {
  test('validates T0/T1/T2 briefs, enforces accessible transcript parity and T2 provenance label', () => {
    const projectedT0 = projectPublicMilestoneLecture(buildValidAudioLecture())
    expect(projectedT0.availability).toBe('available')
    expect(projectedT0.awardsMastery).toBe(false)
    expect(projectedT0.provenanceLabel).toBe(MULTIMODAL_T0_PROVENANCE_LABEL)
    expect(projectedT0.accessibleTranscriptText).toContain('[0s-45s] host_a:')
    expect(projectedT0.accessibleTranscriptText).toContain('[45s-95s] host_b:')

    const projectedT2 = projectPublicMilestoneLecture(buildValidAudioLecture({
      provenanceTier: 'T2',
      provenanceLabel: undefined,
      rightsDependent: false,
      sourceDependencies: [],
      transcriptSegments: [
        {
          segmentIndex: 0,
          speaker: 'host_a',
          startSeconds: 0,
          endSeconds: 30,
          text: 'General intuitive overview without external citations.',
        },
      ],
    }))
    expect(projectedT2.provenanceTier).toBe('T2')
    expect(projectedT2.provenanceLabel).toBe(MULTIMODAL_T2_PROVENANCE_LABEL)
    expect(projectedT2.provenanceLabel).toBe('not source-checked')
    expect(projectedT2.availability).toBe('available')
  })

  test('rejects unknown .strict() keys, invalid bounds, missing transcript, and nested #20 leaks', () => {
    expect(() => validateAudioMilestoneLecture(buildValidAudioLecture({ unknownField: true }))).toThrow(LearnInputValidationError)
    expect(() => validateAudioMilestoneLecture(buildValidAudioLecture({ awardsMastery: true }))).toThrow(LearnInputValidationError)
    expect(() => validateAudioMilestoneLecture(buildValidAudioLecture({ targetDurationMinutes: 1 }))).toThrow(LearnInputValidationError)
    expect(() => validateAudioMilestoneLecture(buildValidAudioLecture({ targetDurationMinutes: 21 }))).toThrow(LearnInputValidationError)
    expect(() => validateAudioMilestoneLecture(buildValidAudioLecture({ conceptIds: [] }))).toThrow(LearnInputValidationError)
    expect(() => validateAudioMilestoneLecture(buildValidAudioLecture({
      conceptIds: ['c1', 'c1'],
    }))).toThrow(LearnInputValidationError)
    expect(() => validateAudioMilestoneLecture(buildValidAudioLecture({
      conceptIds: Array.from({ length: 13 }, (_, i) => `concept-${i}`),
    }))).toThrow(LearnInputValidationError)
    expect(() => validateAudioMilestoneLecture(buildValidAudioLecture({ transcriptSegments: [] }))).toThrow(LearnInputValidationError)
    expect(() => validateAudioMilestoneLecture(buildValidAudioLecture({ audioUrl: 'http://insecure.example.org/a.mp3' }))).toThrow(LearnInputValidationError)

    // Nested #20 forbidden disclosure checks (object key, transcript prose, embedded JSON, split-field concatenation).
    expect(() => projectPublicMilestoneLecture(buildValidAudioLecture({ answerKey: 'lambda=3' }))).toThrow(/Standard #20/)
    expect(() => projectPublicMilestoneLecture(buildValidAudioLecture({
      transcriptSegments: [
        {
          segmentIndex: 0,
          speaker: 'host_a',
          startSeconds: 0,
          endSeconds: 30,
          text: 'Here is the hidden grading rubric for the exam.',
        },
      ],
    }))).toThrow(/Standard #20/)
    expect(() => projectPublicMilestoneLecture(buildValidAudioLecture({
      summary: 'Notes {"modelSolution":"diagonalize A"} inside summary.',
    }))).toThrow(/Standard #20/)
    expect(() => projectPublicMilestoneLecture(buildValidAudioLecture({
      title: 'Linear Algebra Expected',
      summary: 'Answer is always zero for singular matrices.',
    }))).toThrow(/Standard #20/)
    // Cross-segment split phrase across adjacent transcript segments (independent of speaker/timing/citation metadata).
    expect(() => projectPublicMilestoneLecture(buildValidAudioLecture({
      transcriptSegments: [
        {
          segmentIndex: 0,
          speaker: 'host_a',
          startSeconds: 0,
          endSeconds: 45,
          text: 'The correct',
          citedSourceUrls: ['https://oer.example.org/guides/Linear-Algebra/Eigenvalues?a=1&b=2'],
        },
        {
          segmentIndex: 1,
          speaker: 'host_b',
          startSeconds: 45,
          endSeconds: 95,
          text: 'answer is 42.',
        },
      ],
    }))).toThrow(/Standard #20/)
  })

  test('enforces canonical rights-withdrawal fail-closed suppression across URL variants while preserving path and query case', () => {
    const urlVariants = [
      'HTTPS://OER.EXAMPLE.ORG/guides/Linear-Algebra/Eigenvalues?a=1&b=2',
      'https://oer.example.org:443/guides/Linear-Algebra/Eigenvalues/?b=2&a=1#section-3',
      'https://oer.example.org/guides/Linear-Algebra/Eigenvalues/',
      'https://oer.example.org/guides/Linear-Algebra/Eigenvalues#top',
    ]

    const titleWithSourceUrlAndExcerpt = 'Excerpt-9f2a from https://oer.example.org/guides/Linear-Algebra/Eigenvalues?a=1&b=2'
    for (const withdrawnUrl of urlVariants) {
      const suppressed = projectPublicMilestoneLecture(
        buildValidAudioLecture({ title: titleWithSourceUrlAndExcerpt }),
        [withdrawnUrl],
      )
      expect(suppressed.availability).toBe('source_withdrawn_suppressed')
      expect(suppressed.withdrawnSourceCount).toBe(1)
      expect(suppressed.title).toBe(MULTIMODAL_WITHDRAWN_SUPPRESSED_TITLES.audio_milestone_lecture)
      expect(suppressed.suppressionNotice).toBe(MULTIMODAL_WITHDRAWN_SUPPRESSION_NOTICES.audio_milestone_lecture)
      expect(suppressed.summary).toBeNull()
      expect(suppressed.audioUrl).toBeNull()
      expect(suppressed.transcriptSegments).toEqual([])
      expect(suppressed.accessibleTranscriptText).toBeNull()
      expect(suppressed.sourceDependencies).toEqual([])
      const serialized = JSON.stringify(suppressed)
      expect(serialized).not.toContain('oer.example.org')
      expect(serialized).not.toContain('Excerpt-9f2a')
      expect(serialized).not.toContain('cdn.budds.app')
      expect(serialized).not.toContain('Welcome back')
      expect(detectMultimodalForbiddenDisclosureKeys(suppressed)).toEqual([])
    }

    // Distinct path or query case MUST NOT collide under RFC 3986 matching.
    const distinctPathCase = projectPublicMilestoneLecture(
      buildValidAudioLecture(),
      ['https://oer.example.org/guides/linear-algebra/eigenvalues?a=1&b=2'],
    )
    expect(distinctPathCase.availability).toBe('available')
    const distinctQueryCase = projectPublicMilestoneLecture(
      buildValidAudioLecture(),
      ['https://oer.example.org/guides/Linear-Algebra/Eigenvalues?A=1&b=2'],
    )
    expect(distinctQueryCase.availability).toBe('available')
  })

  test('evaluateAudioMilestoneQuota gates Studio vs Free/Harness Pro + media packs fail-closed', () => {
    const freeEntitlement = resolveFreeDefaultEntitlement(NOW_MS)
    const proEntitlement = resolveEffectiveEntitlement({
      nowMs: NOW_MS,
      record: {
        provider: 'stripe',
        planTier: 'harness_pro',
        billingInterval: 'monthly',
        status: 'active',
        currentPeriodEndAt: NOW_MS + 86_400_000,
      },
    })
    const studioEntitlement = resolveEffectiveEntitlement({
      nowMs: NOW_MS,
      record: {
        provider: 'stripe',
        planTier: 'studio',
        billingInterval: 'monthly',
        status: 'active',
        currentPeriodEndAt: NOW_MS + 86_400_000,
      },
    })

    // Studio included allowance succeeds
    const studioOk = evaluateAudioMilestoneQuota({
      entitlement: studioEntitlement,
      requestedDurationMinutes: 10,
      studioMinutesUsedThisPeriod: 100,
    })
    expect(studioOk.allowed).toBe(true)
    expect(studioOk.reason).toBe('allowed_studio_included')
    expect(studioOk.fundingSource).toBe('studio_included')
    expect(studioOk.remainingStudioMinutesAfter).toBe(10)

    // Studio overflows cleanly to media pack credits when included allowance is exhausted
    const studioPack = evaluateAudioMilestoneQuota({
      entitlement: studioEntitlement,
      requestedDurationMinutes: 15,
      studioMinutesUsedThisPeriod: 115,
      mediaPackRemainingMinutes: 20,
    })
    expect(studioPack.allowed).toBe(true)
    expect(studioPack.reason).toBe('allowed_media_pack_credits')
    expect(studioPack.remainingMediaPackMinutesAfter).toBe(5)

    // Studio with insufficient included AND insufficient media pack fails closed
    const studioExhausted = evaluateAudioMilestoneQuota({
      entitlement: studioEntitlement,
      requestedDurationMinutes: 15,
      studioMinutesUsedThisPeriod: 115,
      mediaPackRemainingMinutes: 10,
    })
    expect(studioExhausted.allowed).toBe(false)
    expect(studioExhausted.reason).toBe('insufficient_media_minutes')
    expect(studioExhausted.upgradeRequired).toBe(false)

    // Free and Harness Pro without media packs fail closed cleanly
    for (const ent of [freeEntitlement, proEntitlement]) {
      const denied = evaluateAudioMilestoneQuota({
        entitlement: ent,
        requestedDurationMinutes: 5,
      })
      expect(denied.allowed).toBe(false)
      expect(denied.reason).toBe('studio_or_media_pack_required')
      expect(denied.upgradeRequired).toBe(true)

      // Explicit metered media pack unlocks generation
      const allowedPack = evaluateAudioMilestoneQuota({
        entitlement: ent,
        requestedDurationMinutes: 5,
        mediaPackRemainingMinutes: 12,
      })
      expect(allowedPack.allowed).toBe(true)
      expect(allowedPack.reason).toBe('allowed_media_pack_credits')
      expect(allowedPack.remainingMediaPackMinutesAfter).toBe(7)

      // Partial media pack with insufficient minutes fails closed with distinct code
      const shortPack = evaluateAudioMilestoneQuota({
        entitlement: ent,
        requestedDurationMinutes: 8,
        mediaPackRemainingMinutes: 5,
      })
      expect(shortPack.allowed).toBe(false)
      expect(shortPack.reason).toBe('insufficient_media_minutes')
      expect(shortPack.upgradeRequired).toBe(true)
    }

    // Active canceled_at_period_end Studio grace snapshot succeeds while nowMs < currentPeriodEndAt.
    const graceStudioEntitlement = resolveEffectiveEntitlement({
      nowMs: NOW_MS,
      record: {
        provider: 'stripe',
        planTier: 'studio',
        billingInterval: 'monthly',
        status: 'canceled_at_period_end',
        cancelAtPeriodEnd: true,
        currentPeriodEndAt: NOW_MS + 86_400_000,
      },
    })
    const graceOk = evaluateAudioMilestoneQuota({
      entitlement: graceStudioEntitlement,
      requestedDurationMinutes: 6,
      studioMinutesUsedThisPeriod: 10,
    })
    expect(graceOk.allowed).toBe(true)
    expect(graceOk.reason).toBe('allowed_studio_included')

    // Duration bounds & invalid/negative/NaN/null/tampered inputs fail closed
    expect(evaluateAudioMilestoneQuota({
      entitlement: studioEntitlement,
      requestedDurationMinutes: 1,
    }).reason).toBe('duration_out_of_bounds')
    expect(evaluateAudioMilestoneQuota({
      entitlement: studioEntitlement,
      requestedDurationMinutes: 25,
    }).reason).toBe('duration_out_of_bounds')

    for (const badInput of [
      null,
      { entitlement: null, requestedDurationMinutes: 5 },
      { entitlement: studioEntitlement, requestedDurationMinutes: Number.NaN },
      { entitlement: studioEntitlement, requestedDurationMinutes: Number.POSITIVE_INFINITY },
      { entitlement: studioEntitlement, requestedDurationMinutes: -5 },
      { entitlement: studioEntitlement, requestedDurationMinutes: 5.5 },
      { entitlement: studioEntitlement, requestedDurationMinutes: 5, mediaPackRemainingMinutes: -1 },
      { entitlement: studioEntitlement, requestedDurationMinutes: 5, studioMinutesUsedThisPeriod: Number.NaN },
      // Explicit null for minute counters MUST fail closed (never silently coerced to 0 via ??).
      { entitlement: studioEntitlement, requestedDurationMinutes: 5, studioMinutesUsedThisPeriod: null },
      { entitlement: studioEntitlement, requestedDurationMinutes: 5, studioIncludedMinutesLimit: null },
      { entitlement: studioEntitlement, requestedDurationMinutes: 5, mediaPackRemainingMinutes: null },
      {
        entitlement: { ...freeEntitlement, audioOverviewsAllowed: true },
        requestedDurationMinutes: 5,
      },
      {
        entitlement: { ...proEntitlement, isPaidActive: false },
        requestedDurationMinutes: 5,
      },
      {
        entitlement: { ...studioEntitlement, isPaidActive: false },
        requestedDurationMinutes: 5,
      },
      {
        entitlement: { ...studioEntitlement, audioOverviewsAllowed: false },
        requestedDurationMinutes: 5,
      },
      // Contradictory non-active/revoked/unknown subscriptionStatus on Studio or Harness Pro snapshots fail closed.
      {
        entitlement: { ...studioEntitlement, subscriptionStatus: 'refunded' },
        requestedDurationMinutes: 5,
      },
      {
        entitlement: { ...studioEntitlement, subscriptionStatus: 'chargeback_revoked' },
        requestedDurationMinutes: 5,
      },
      {
        entitlement: { ...studioEntitlement, subscriptionStatus: 'past_due' },
        requestedDurationMinutes: 5,
      },
      {
        entitlement: { ...studioEntitlement, subscriptionStatus: 'canceled_immediately' },
        requestedDurationMinutes: 5,
      },
      {
        entitlement: { ...studioEntitlement, subscriptionStatus: 'unpaid' },
        requestedDurationMinutes: 5,
      },
      {
        entitlement: { ...studioEntitlement, subscriptionStatus: 'incomplete_expired' },
        requestedDurationMinutes: 5,
      },
      {
        entitlement: { ...studioEntitlement, subscriptionStatus: 'free_default' },
        requestedDurationMinutes: 5,
      },
      {
        entitlement: { ...studioEntitlement, subscriptionStatus: 'none' },
        requestedDurationMinutes: 5,
      },
      {
        entitlement: { ...proEntitlement, subscriptionStatus: 'refunded' },
        requestedDurationMinutes: 5,
      },
      {
        entitlement: { ...graceStudioEntitlement, evaluatedAt: NOW_MS + 86_400_000 },
        requestedDurationMinutes: 5,
      },
    ]) {
      const res = evaluateAudioMilestoneQuota(badInput as never)
      expect(res.allowed).toBe(false)
      expect(res.reason).toBe('invalid_quota_input')
    }
  })
})

describe('Modality 2 — Oral Teach-Back & Speaking Protocol (oral_teach_back / SPEAK)', () => {
  test('validates and projects prompt and learner-safe feedback cleanly', () => {
    const prompt = projectPublicOralTeachBackPrompt(buildValidOralPrompt())
    expect(prompt.availability).toBe('available')
    expect(prompt.protocolCode).toBe('SPEAK')
    expect(prompt.supportsTranscriptFallback).toBe(true)
    expect(prompt.awardsMastery).toBe(false)
    expect(prompt.provenanceLabel).toBe(MULTIMODAL_T1_PROVENANCE_LABEL)

    const feedback = projectPublicOralTeachBackFeedback(buildValidOralFeedback())
    expect(feedback.availability).toBe('available')
    expect(feedback.intelligibilityBand).toBe('clear')
    expect(feedback.organizationBand).toBe('well_structured')
    expect(feedback.conceptCoverageNotes).toHaveLength(2)
    expect(feedback.awardsMastery).toBe(false)
  })

  test('rejects unknown keys, duration bounds, and #20 leakage in prompts & feedback', () => {
    expect(() => validateOralTeachBackPrompt(buildValidOralPrompt({ targetDurationSeconds: 14 }))).toThrow(LearnInputValidationError)
    expect(() => validateOralTeachBackPrompt(buildValidOralPrompt({ targetDurationSeconds: 181 }))).toThrow(LearnInputValidationError)
    expect(() => validateOralTeachBackPrompt(buildValidOralPrompt({ supportsTranscriptFallback: false }))).toThrow(LearnInputValidationError)
    expect(() => validateOralTeachBackPrompt(buildValidOralPrompt({ extra: 'nope' }))).toThrow(LearnInputValidationError)

    expect(() => validateOralTeachBackFeedback(buildValidOralFeedback({ rubric: 'internal' }))).toThrow(/Standard #20/)
    expect(() => validateOralTeachBackFeedback(buildValidOralFeedback({ gradingCriteria: ['a'] }))).toThrow(/Standard #20/)
    expect(() => validateOralTeachBackFeedback(buildValidOralFeedback({
      conceptCoverageNotes: ['Matches the expected answer key for Bayes updates.'],
    }))).toThrow(/Standard #20/)
    expect(() => validateOralTeachBackFeedback(buildValidOralFeedback({
      followUpPrompt: 'Compare against scoringCriteria: 80 percent threshold.',
    }))).toThrow(/Standard #20/)
    // Singular grading/rubric/scoring criterion terminology fails closed in oral feedback projection.
    expect(() => projectPublicOralTeachBackFeedback(buildValidOralFeedback({
      conceptCoverageNotes: ['Grading criterion: Identifies the base rate (100%).'],
    }))).toThrow(/Standard #20/)
    expect(() => projectPublicOralTeachBackFeedback(buildValidOralFeedback({
      conceptCoverageNotes: ['Rubric criterion met for base rate framing.'],
    }))).toThrow(/Standard #20/)
    expect(() => projectPublicOralTeachBackFeedback(buildValidOralFeedback({
      conceptCoverageNotes: ['Scoring criterion requires naming false positives.'],
    }))).toThrow(/Standard #20/)
    expect(() => projectPublicOralTeachBackFeedback(buildValidOralFeedback({
      conceptCoverageNotes: ['The correct', 'answer is 42.'],
    }))).toThrow(/Standard #20/)
  })

  test('fails closed on rights-withdrawal across URL variants for both prompt and feedback', () => {
    const withdrawnVariants = [
      'HTTPS://STATS-OER.EXAMPLE.ORG:443/chapters/Bayes-Rule/?rev=2&lang=en#top',
      'https://stats-oer.example.org/chapters/Bayes-Rule/',
    ]
    const promptTitleWithSourceUrlAndExcerpt = 'Excerpt-7c4d from https://stats-oer.example.org/chapters/Bayes-Rule?lang=en&rev=2'
    for (const withdrawn of withdrawnVariants) {
      const suppressedPrompt = projectPublicOralTeachBackPrompt(
        buildValidOralPrompt({ title: promptTitleWithSourceUrlAndExcerpt }),
        [withdrawn],
      )
      expect(suppressedPrompt.availability).toBe('source_withdrawn_suppressed')
      expect(suppressedPrompt.title).toBe(MULTIMODAL_WITHDRAWN_SUPPRESSED_TITLES.oral_teach_back)
      expect(suppressedPrompt.prompt).toBeNull()
      expect(suppressedPrompt.sourceDependencies).toEqual([])
      const serializedPrompt = JSON.stringify(suppressedPrompt)
      expect(serializedPrompt).not.toContain('stats-oer.example.org')
      expect(serializedPrompt).not.toContain('Excerpt-7c4d')
      expect(serializedPrompt).not.toContain('screening test')

      const suppressedFeedback = projectPublicOralTeachBackFeedback(buildValidOralFeedback(), [withdrawn])
      expect(suppressedFeedback.availability).toBe('source_withdrawn_suppressed')
      expect(suppressedFeedback.intelligibilityBand).toBeNull()
      expect(suppressedFeedback.organizationBand).toBeNull()
      expect(suppressedFeedback.conceptCoverageNotes).toEqual([])
      expect(suppressedFeedback.followUpPrompt).toBeNull()
      expect(suppressedFeedback.transcriptExcerpt).toBeNull()
      expect(suppressedFeedback.sourceDependencies).toEqual([])
      expect(JSON.stringify(suppressedFeedback)).not.toContain('stats-oer.example.org')
      expect(JSON.stringify(suppressedFeedback)).not.toContain('false alarms')
    }
    // Distinct path case must NOT collide with /chapters/Bayes-Rule.
    expect(projectPublicOralTeachBackPrompt(buildValidOralPrompt(), ['https://stats-oer.example.org/chapters/bayes-rule/']).availability).toBe('available')
    expect(projectPublicOralTeachBackFeedback(buildValidOralFeedback(), ['https://stats-oer.example.org/chapters/bayes-rule/']).availability).toBe('available')
  })
})

describe('Modality 3 — Maintenance Drills (maintenance_drill)', () => {
  test('strictly gates eligibility to Phase E independent or retained rungs only', () => {
    expect(isConceptEligibleForMaintenanceDrill('independent')).toBe(true)
    expect(isConceptEligibleForMaintenanceDrill('retained')).toBe(true)
    expect(isConceptEligibleForMaintenanceDrill({
      masteryRung: 'independent',
      evidenceAvailability: 'available',
    })).toBe(true)
    expect(isConceptEligibleForMaintenanceDrill({
      masteryRung: 'retained',
      evidenceAvailability: 'available',
    })).toBe(true)

    for (const ineligible of [
      'unseen',
      'practising',
      'needs_review',
      'introduced',
      'assisted',
      'attempted',
      'provisional',
      'mastered',
      '',
      null,
      undefined,
    ]) {
      expect(isConceptEligibleForMaintenanceDrill(ineligible as never)).toBe(false)
      expect(isConceptEligibleForMaintenanceDrill({
        masteryRung: ineligible as never,
        evidenceAvailability: 'available',
      })).toBe(false)
    }

    // Missing/undefined/null evidenceAvailability fails closed on object eligibility inputs.
    expect(isConceptEligibleForMaintenanceDrill({ masteryRung: 'independent' })).toBe(false)
    expect(isConceptEligibleForMaintenanceDrill({ masteryRung: 'retained', evidenceAvailability: undefined })).toBe(false)
    expect(isConceptEligibleForMaintenanceDrill({ masteryRung: 'retained', evidenceAvailability: null })).toBe(false)

    // Withdrawn, suppressed, or unavailable evidence fail closed even on retained rung.
    expect(isConceptEligibleForMaintenanceDrill({
      masteryRung: 'retained',
      evidenceAvailability: 'available',
      isWithdrawn: true,
    })).toBe(false)
    expect(isConceptEligibleForMaintenanceDrill({
      masteryRung: 'independent',
      evidenceAvailability: 'available',
      isSuppressed: true,
    })).toBe(false)
    expect(isConceptEligibleForMaintenanceDrill({ masteryRung: 'independent', evidenceAvailability: 'stale' })).toBe(false)
    expect(isConceptEligibleForMaintenanceDrill({
      masteryRung: 'retained',
      evidenceAvailability: 'available',
      sourceDependencies: [sampleSourceDep('https://algorithms-oer.example.org/graphs/BFS?a=1&b=2')],
    }, ['HTTPS://ALGORITHMS-OER.EXAMPLE.ORG:443/graphs/BFS/'])).toBe(false)
    // Distinct path case (/graphs/bfs vs /graphs/BFS) must not suppress.
    expect(isConceptEligibleForMaintenanceDrill({
      masteryRung: 'retained',
      evidenceAvailability: 'available',
      sourceDependencies: [sampleSourceDep('https://algorithms-oer.example.org/graphs/BFS?a=1&b=2')],
    }, ['https://algorithms-oer.example.org:443/graphs/bfs/'])).toBe(true)
    // Malformed source dependency URLs fail closed even on unvalidated direct calls.
    expect(isConceptEligibleForMaintenanceDrill({
      masteryRung: 'retained',
      evidenceAvailability: 'available',
      sourceDependencies: [{ canonicalUrl: 'not-a-valid-url', license: 'CC-BY-4.0', attribution: 'Bad' }],
    })).toBe(false)
  })

  test('selects deterministic 5-minute queue ordered overdue -> lower stability/ease -> conceptId with zero unmastered leakage', () => {
    const candidates = [
      buildValidDrillCard({
        cardId: 'c-unseen',
        conceptId: 'concept-a',
        masteryRung: 'unseen',
        dueAtMs: NOW_MS - 999_999,
        sourceDependencies: [sampleSourceDep('https://clean-oer.example.org/a')],
      }),
      buildValidDrillCard({
        cardId: 'c-practising',
        conceptId: 'concept-b',
        masteryRung: 'practising',
        dueAtMs: NOW_MS - 999_999,
        sourceDependencies: [sampleSourceDep('https://clean-oer.example.org/b')],
      }),
      buildValidDrillCard({
        cardId: 'c-introduced',
        conceptId: 'concept-c',
        masteryRung: 'introduced',
        dueAtMs: NOW_MS - 999_999,
        sourceDependencies: [sampleSourceDep('https://clean-oer.example.org/c')],
      }),
      buildValidDrillCard({ cardId: 'c-withdrawn', conceptId: 'concept-d', masteryRung: 'retained', dueAtMs: NOW_MS - 999_999 }),
      buildValidDrillCard({
        cardId: 'c-later',
        conceptId: 'concept-z',
        masteryRung: 'retained',
        dueAtMs: NOW_MS - 10_000,
        stabilityDays: 10,
        easeFactor: 2.5,
        estimatedSeconds: 120,
        sourceDependencies: [sampleSourceDep('https://clean-oer.example.org/z')],
      }),
      buildValidDrillCard({
        cardId: 'c-tie-b',
        conceptId: 'concept-m',
        masteryRung: 'independent',
        dueAtMs: NOW_MS - 50_000,
        stabilityDays: 5,
        easeFactor: 2.2,
        estimatedSeconds: 100,
        sourceDependencies: [sampleSourceDep('https://clean-oer.example.org/m')],
      }),
      buildValidDrillCard({
        cardId: 'c-tie-a',
        conceptId: 'concept-k',
        masteryRung: 'independent',
        dueAtMs: NOW_MS - 50_000,
        stabilityDays: 5,
        easeFactor: 2.2,
        estimatedSeconds: 100,
        sourceDependencies: [sampleSourceDep('https://clean-oer.example.org/k')],
      }),
      buildValidDrillCard({
        cardId: 'c-lower-ease',
        conceptId: 'concept-q',
        masteryRung: 'retained',
        dueAtMs: NOW_MS - 50_000,
        stabilityDays: 5,
        easeFactor: 1.8,
        estimatedSeconds: 100,
        sourceDependencies: [sampleSourceDep('https://clean-oer.example.org/q')],
      }),
      buildValidDrillCard({
        cardId: 'c-most-overdue',
        conceptId: 'concept-x',
        masteryRung: 'independent',
        dueAtMs: NOW_MS - 200_000,
        stabilityDays: 20,
        easeFactor: 2.8,
        estimatedSeconds: 90,
        sourceDependencies: [sampleSourceDep('https://clean-oer.example.org/x')],
      }),
    ]

    const queue = selectMaintenanceDrillQueue(candidates, {
      nowMs: NOW_MS,
      maxDurationSeconds: 300,
      withdrawnCanonicalUrls: ['HTTPS://ALGORITHMS-OER.EXAMPLE.ORG:443/graphs/BFS/#sec'],
    })

    expect(queue.awardsMastery).toBe(false)
    expect(queue.totalEstimatedSeconds).toBeLessThanOrEqual(300)
    // Priority order: c-most-overdue (90s) -> c-lower-ease (100s) -> c-tie-a (100s) = 290s total!
    // c-tie-b (100s) and c-later (120s) exceed remaining 10s budget.
    expect(queue.selectedCards.map(c => c.cardId)).toEqual([
      'c-most-overdue',
      'c-lower-ease',
      'c-tie-a',
    ])
    expect(queue.totalEstimatedSeconds).toBe(290)
    expect(queue.selectedCards.every(c => c.masteryRung === 'independent' || c.masteryRung === 'retained')).toBe(true)
    expect(queue.excludedReasons).toEqual(expect.arrayContaining([
      { cardId: 'c-unseen', conceptId: 'concept-a', reason: 'ineligible_mastery_rung' },
      { cardId: 'c-practising', conceptId: 'concept-b', reason: 'ineligible_mastery_rung' },
      { cardId: 'c-introduced', conceptId: 'concept-c', reason: 'ineligible_mastery_rung' },
      { cardId: 'c-withdrawn', conceptId: 'concept-d', reason: 'source_withdrawn_suppressed' },
      { cardId: 'c-tie-b', conceptId: 'concept-m', reason: 'duration_cap_exceeded' },
      { cardId: 'c-later', conceptId: 'concept-z', reason: 'duration_cap_exceeded' },
    ]))

    // Single-card projection also rejects ineligible rungs and suppresses withdrawn URLs.
    expect(() => projectPublicMaintenanceDrillCard(buildValidDrillCard({ masteryRung: 'provisional' }))).toThrow(LearnInputValidationError)
    const suppressedCard = projectPublicMaintenanceDrillCard(buildValidDrillCard(), {
      nowMs: NOW_MS,
      withdrawnCanonicalUrls: ['HTTPS://ALGORITHMS-OER.EXAMPLE.ORG/graphs/BFS'],
    })
    expect(suppressedCard.availability).toBe('source_withdrawn_suppressed')
    expect(suppressedCard.prompt).toBeNull()
    expect(suppressedCard.sourceDependencies).toEqual([])

    const caseDistinctCard = projectPublicMaintenanceDrillCard(buildValidDrillCard(), {
      nowMs: NOW_MS,
      withdrawnCanonicalUrls: ['https://algorithms-oer.example.org/graphs/bfs'],
    })
    expect(caseDistinctCard.availability).toBe('available')

    // evidenceAvailability: 'source_withdrawn_suppressed' fails closed in single-card projection and classifies accurately in queue selection.
    const suppressedByEvidence = projectPublicMaintenanceDrillCard(
      buildValidDrillCard({ evidenceAvailability: 'source_withdrawn_suppressed' }),
      { nowMs: NOW_MS },
    )
    expect(suppressedByEvidence.availability).toBe('source_withdrawn_suppressed')
    expect(suppressedByEvidence.prompt).toBeNull()
    expect(suppressedByEvidence.sourceDependencies).toEqual([])
    expect(suppressedByEvidence.withdrawnSourceCount).toBe(1)

    for (const unavailableState of ['stale', 'evidence_unavailable', 'inventory_unavailable', 'reconciliation_pending'] as const) {
      expect(() => projectPublicMaintenanceDrillCard(
        buildValidDrillCard({ evidenceAvailability: unavailableState }),
        { nowMs: NOW_MS },
      )).toThrow(LearnInputValidationError)
    }

    const evidenceQueue = selectMaintenanceDrillQueue([
      buildValidDrillCard({ cardId: 'c-ev-withdrawn', conceptId: 'concept-w', evidenceAvailability: 'source_withdrawn_suppressed' }),
      buildValidDrillCard({ cardId: 'c-ev-stale', conceptId: 'concept-s', evidenceAvailability: 'stale' }),
    ], { nowMs: NOW_MS })
    expect(evidenceQueue.selectedCards).toEqual([])
    expect(evidenceQueue.excludedReasons).toEqual([
      { cardId: 'c-ev-withdrawn', conceptId: 'concept-w', reason: 'source_withdrawn_suppressed' },
      { cardId: 'c-ev-stale', conceptId: 'concept-s', reason: 'evidence_unavailable' },
    ])

    // Omitting evidenceAvailability fails closed across schema validation, single-card projection, and queue selection.
    const cardMissingEvidence = buildValidDrillCard()
    delete cardMissingEvidence.evidenceAvailability
    expect(() => validateMaintenanceDrillCandidate(cardMissingEvidence)).toThrow(LearnInputValidationError)
    expect(() => projectPublicMaintenanceDrillCard(cardMissingEvidence, { nowMs: NOW_MS })).toThrow(LearnInputValidationError)
    expect(() => selectMaintenanceDrillQueue([cardMissingEvidence], { nowMs: NOW_MS })).toThrow(LearnInputValidationError)

    // Rejects maxDurationSeconds > 300s (hard 5-minute ceiling).
    expect(() => selectMaintenanceDrillQueue([], { nowMs: NOW_MS, maxDurationSeconds: 301 })).toThrow(LearnInputValidationError)
  })

  test('computeMaintenanceDrillNextReview computes deterministic SM-2 schedules and rejects non-finite/negative inputs', () => {
    const first = computeMaintenanceDrillNextReview({
      quality: 4,
      repetitions: 0,
      intervalDays: 0,
      easeFactor: 2.5,
      reviewedAtMs: NOW_MS,
      masteryRung: 'independent',
    })
    expect(first.repetitions).toBe(1)
    expect(first.intervalDays).toBe(1)
    expect(first.easeFactor).toBe(2.5)
    expect(first.lapsed).toBe(false)
    expect(first.awardsMastery).toBe(false)
    expect(first.nextDueAtMs).toBe(NOW_MS + 86_400_000)

    const second = computeMaintenanceDrillNextReview({
      quality: 5,
      repetitions: 1,
      intervalDays: 1,
      easeFactor: 2.5,
      reviewedAtMs: NOW_MS,
    })
    expect(second.repetitions).toBe(2)
    expect(second.intervalDays).toBe(6)
    expect(second.easeFactor).toBe(2.6)

    const third = computeMaintenanceDrillNextReview({
      quality: 4,
      repetitions: 2,
      intervalDays: 6,
      easeFactor: 2.6,
      reviewedAtMs: NOW_MS,
    })
    expect(third.repetitions).toBe(3)
    expect(third.intervalDays).toBe(16)

    const lapse = computeMaintenanceDrillNextReview({
      quality: 2,
      repetitions: 4,
      intervalDays: 30,
      easeFactor: 1.4,
      reviewedAtMs: NOW_MS,
    })
    expect(lapse.lapsed).toBe(true)
    expect(lapse.repetitions).toBe(0)
    expect(lapse.intervalDays).toBe(1)
    expect(lapse.easeFactor).toBe(1.3)

    // Bounded finite numeric guards & ineligible rung rejection
    for (const invalid of [
      { quality: Number.NaN, repetitions: 0, intervalDays: 0, easeFactor: 2.5, reviewedAtMs: NOW_MS },
      { quality: 6, repetitions: 0, intervalDays: 0, easeFactor: 2.5, reviewedAtMs: NOW_MS },
      { quality: -1, repetitions: 0, intervalDays: 0, easeFactor: 2.5, reviewedAtMs: NOW_MS },
      { quality: 4, repetitions: -1, intervalDays: 0, easeFactor: 2.5, reviewedAtMs: NOW_MS },
      { quality: 4, repetitions: 1, intervalDays: -5, easeFactor: 2.5, reviewedAtMs: NOW_MS },
      { quality: 4, repetitions: 1, intervalDays: Number.POSITIVE_INFINITY, easeFactor: 2.5, reviewedAtMs: NOW_MS },
      { quality: 4, repetitions: 1, intervalDays: 6, easeFactor: Number.NaN, reviewedAtMs: NOW_MS },
      { quality: 4, repetitions: 1, intervalDays: 6, easeFactor: 1.2, reviewedAtMs: NOW_MS },
      { quality: 4, repetitions: 1, intervalDays: 6, easeFactor: 2.5, reviewedAtMs: -1 },
      { quality: 4, repetitions: 1, intervalDays: 6, easeFactor: 2.5, reviewedAtMs: NOW_MS, masteryRung: 'unseen' },
    ]) {
      expect(() => computeMaintenanceDrillNextReview(invalid)).toThrow(LearnInputValidationError)
    }
  })
})

describe('Modality 4 — Active-Viewing Video Protocol (active_viewing_video)', () => {
  test('validates video lessons, enforces strict HTTPS videoUrl & mandatory captions/transcript, and rejects #20 leaks', () => {
    const projected = projectPublicActiveViewingLesson(buildValidVideoLesson())
    expect(projected.availability).toBe('available')
    expect(projected.awardsMastery).toBe(false)
    expect(projected.videoUrl).toBe('https://media-oer.example.org/videos/sql-left-join?res=1080p&lang=en')
    expect(projected.captionTrack?.cues).toHaveLength(2)

    // Rejects unsafe video URLs
    for (const badUrl of [
      'javascript:alert(1)',
      'data:text/html,<script>alert(1)</script>',
      'http://media-oer.example.org/video.mp4',
      'https://user:pass@media-oer.example.org/video.mp4',
      'https://localhost/video.mp4',
      'https://127.0.0.1/video.mp4',
      'https://192.168.1.10/video.mp4',
      'https://[::1]/video.mp4',
      'https://internal.local/video.mp4',
      'https://media-oer.example.org/video.mp4#frag',
    ]) {
      expect(() => validateActiveViewingVideoLesson(buildValidVideoLesson({ videoUrl: badUrl }))).toThrow(LearnInputValidationError)
    }

    // Rejects missing/empty captions or accessibleTranscript
    expect(() => validateActiveViewingVideoLesson(buildValidVideoLesson({
      captionTrack: { language: 'en', cues: [] },
    }))).toThrow(LearnInputValidationError)
    expect(() => validateActiveViewingVideoLesson(buildValidVideoLesson({
      accessibleTranscript: '',
    }))).toThrow(LearnInputValidationError)
    expect(() => validateActiveViewingVideoLesson(buildValidVideoLesson({
      accessibleTranscript: '   ',
    }))).toThrow(LearnInputValidationError)

    // Rejects unknown keys & #20 disclosure (including cross-cue split narrative phrases)
    expect(() => validateActiveViewingVideoLesson(buildValidVideoLesson({ extraField: 1 }))).toThrow(LearnInputValidationError)
    expect(() => validateActiveViewingVideoLesson(buildValidVideoLesson({
      freshTransferPrompt: 'Show your work and compare with the answer key for full credit.',
    }))).toThrow(/Standard #20/)
    expect(() => projectPublicActiveViewingLesson(buildValidVideoLesson({
      captionTrack: {
        language: 'en-US',
        cues: [
          { startSeconds: 0, endSeconds: 20, text: 'The correct' },
          { startSeconds: 20, endSeconds: 45, text: 'answer is 42.' },
        ],
      },
    }))).toThrow(/Standard #20/)
  })

  test('enforces structured stage transitions and progress-preserving text_fallback toggles', () => {
    // Full structured progression
    for (let i = 0; i < ACTIVE_VIEWING_STAGES.length - 1; i++) {
      const from = ACTIVE_VIEWING_STAGES[i]!
      const to = ACTIVE_VIEWING_STAGES[i + 1]!
      const result = validateActiveViewingTransition(from, to, { textFallbackEnabled: true })
      expect(result.valid).toBe(true)
      expect(result.reason).toBe('stage_advanced')
      expect(result.nextStage).toBe(to)
      expect(result.textFallbackEnabled).toBe(true)
      expect(result.progressPreserved).toBe(true)
    }

    // Deterministic text_fallback toggle at every active stage preserves progress
    for (const activeStage of ['pre_watch_prediction', 'watching_or_reading', 'takeaways_and_uncertainty', 'fresh_transfer'] as const) {
      const turnedOn = validateActiveViewingTransition(activeStage, 'text_fallback', { textFallbackEnabled: false })
      expect(turnedOn.valid).toBe(true)
      expect(turnedOn.reason).toBe('text_fallback_toggled')
      expect(turnedOn.nextStage).toBe(activeStage)
      expect(turnedOn.textFallbackEnabled).toBe(true)
      expect(turnedOn.progressPreserved).toBe(true)

      const turnedOff = validateActiveViewingTransition(activeStage, 'text_fallback', { textFallbackEnabled: true })
      expect(turnedOff.valid).toBe(true)
      expect(turnedOff.nextStage).toBe(activeStage)
      expect(turnedOff.textFallbackEnabled).toBe(false)
    }

    // Rejects skips, backward jumps, self-loops, post-completion moves, and unknown stages
    expect(validateActiveViewingTransition('pre_watch_prediction', 'fresh_transfer').reason).toBe('stage_skip_not_allowed')
    expect(validateActiveViewingTransition('pre_watch_prediction', 'completed').valid).toBe(false)
    expect(validateActiveViewingTransition('fresh_transfer', 'watching_or_reading').reason).toBe('backward_transition_not_allowed')
    expect(validateActiveViewingTransition('watching_or_reading', 'watching_or_reading').reason).toBe('self_transition_not_allowed')
    expect(validateActiveViewingTransition('completed', 'text_fallback').reason).toBe('already_completed')
    expect(validateActiveViewingTransition('completed', 'pre_watch_prediction').reason).toBe('already_completed')
    expect(validateActiveViewingTransition('unknown_stage', 'watching_or_reading').reason).toBe('invalid_from_stage')
    expect(validateActiveViewingTransition('pre_watch_prediction', 'unknown_stage').reason).toBe('invalid_to_stage')
  })

  test('fails closed on rights-withdrawal across URL variants (sourceDependencies and videoUrl)', () => {
    const withdrawnVariants = [
      'HTTPS://SQL-OER.EXAMPLE.ORG:443/joins/Left-Outer/?b=2&a=1#anchor',
      'https://sql-oer.example.org/joins/Left-Outer/',
      'https://media-oer.example.org:443/videos/sql-left-join?lang=en&res=1080p',
    ]

    const videoTitleWithSourceUrlAndExcerpt = 'Excerpt-3e8b from https://sql-oer.example.org/joins/Left-Outer?a=1&b=2'
    for (const withdrawn of withdrawnVariants) {
      const suppressed = projectPublicActiveViewingLesson(
        buildValidVideoLesson({ title: videoTitleWithSourceUrlAndExcerpt }),
        [withdrawn],
      )
      expect(suppressed.availability).toBe('source_withdrawn_suppressed')
      expect(suppressed.withdrawnSourceCount).toBe(1)
      expect(suppressed.title).toBe(MULTIMODAL_WITHDRAWN_SUPPRESSED_TITLES.active_viewing_video)
      expect(suppressed.suppressionNotice).toBe(MULTIMODAL_WITHDRAWN_SUPPRESSION_NOTICES.active_viewing_video)
      expect(suppressed.videoUrl).toBeNull()
      expect(suppressed.captionTrack).toBeNull()
      expect(suppressed.accessibleTranscript).toBeNull()
      expect(suppressed.preWatchPredictionPrompt).toBeNull()
      expect(suppressed.takeawaysPrompt).toBeNull()
      expect(suppressed.uncertaintyPrompt).toBeNull()
      expect(suppressed.freshTransferPrompt).toBeNull()
      expect(suppressed.textOnlyFallbackSummary).toBeNull()
      expect(suppressed.sourceDependencies).toEqual([])
      const serialized = JSON.stringify(suppressed)
      expect(serialized).not.toContain('sql-oer.example.org')
      expect(serialized).not.toContain('Excerpt-3e8b')
      expect(serialized).not.toContain('media-oer.example.org')
      expect(serialized).not.toContain('left outer join preserves')
      expect(serialized).not.toContain('Text-only walkthrough')
    }
    expect(projectPublicActiveViewingLesson(buildValidVideoLesson(), ['https://sql-oer.example.org/joins/left-outer/']).availability).toBe('available')
  })
})

describe('Surface 5 — Concept-Level Tier 2 Micro-Lab Cache Contract (concept_lab_cache)', () => {
  test('builds deterministic normalized cache keys and rejects malformed inputs', () => {
    const k1 = buildConceptMicroLabCacheKey({
      conceptSlug: '  CS-Graph-BFS-Traversal  ',
      engineKind: 'algorithm_stepper',
      schemaVersion: LEARN_M4_MICROLAB_CONTRACT_VERSION,
      sourceDigest: SAMPLE_SOURCE_DIGEST.toUpperCase(),
    })
    const k2 = buildConceptMicroLabCacheKey({
      conceptSlug: 'cs-graph-bfs-traversal',
      engineKind: 'algorithm_stepper',
      sourceDigest: SAMPLE_SOURCE_DIGEST,
    })
    expect(k1).toBe(k2)
    expect(k1).toBe(`m4-lab-cache:v1:cs-graph-bfs-traversal:algorithm_stepper:${LEARN_M4_MICROLAB_CONTRACT_VERSION}:${SAMPLE_SOURCE_DIGEST}`)

    expect(() => buildConceptMicroLabCacheKey({
      conceptSlug: '../escape',
      engineKind: 'algorithm_stepper',
      sourceDigest: SAMPLE_SOURCE_DIGEST,
    })).toThrow(LearnInputValidationError)
    expect(() => buildConceptMicroLabCacheKey({
      conceptSlug: 'cs-graph-bfs',
      engineKind: 'python_pyodide',
      sourceDigest: SAMPLE_SOURCE_DIGEST,
    })).toThrow(LearnInputValidationError)
    expect(() => buildConceptMicroLabCacheKey({
      conceptSlug: 'cs-graph-bfs',
      engineKind: 'algorithm_stepper',
      schemaVersion: 'learn-v2.m4-microlab.v99',
      sourceDigest: SAMPLE_SOURCE_DIGEST,
    })).toThrow(LearnInputValidationError)
    expect(() => buildConceptMicroLabCacheKey({
      conceptSlug: 'cs-graph-bfs',
      engineKind: 'algorithm_stepper',
      sourceDigest: 'not-a-sha256',
    })).toThrow(LearnInputValidationError)
  })

  test('validates open-licensed T0/T1 and explicitly labeled T2 cache entries while rejecting restricted licenses, key drift, and #20 leaks', () => {
    const t0Projected = projectCachedConceptMicroLab(buildValidCacheEntry({ tier: 'T0', license: 'CC-BY-4.0' }))
    expect(t0Projected.availability).toBe('available')
    expect(t0Projected.cacheHitValid).toBe(true)
    expect(t0Projected.invalidatedByRightsWithdrawal).toBe(false)
    expect(t0Projected.repeatGenerationCostUsd).toBe(0)
    expect(t0Projected.awardsMastery).toBe(false)
    expect(t0Projected.template?.availability).toBe('available')

    const t1Projected = projectCachedConceptMicroLab(buildValidCacheEntry({ tier: 'T1', license: 'CC0-1.0' }))
    expect(t1Projected.cacheHitValid).toBe(true)
    expect(t1Projected.provenanceLabel).toBe(MULTIMODAL_T1_PROVENANCE_LABEL)

    const t2Projected = projectCachedConceptMicroLab(buildValidCacheEntry({ tier: 'T2' }))
    expect(t2Projected.cacheHitValid).toBe(true)
    expect(t2Projected.provenanceTier).toBe('T2')
    expect(t2Projected.provenanceLabel).toBe('not source-checked')

    // Rejects NC / non-permitted licenses on T0/T1 public cached entries
    expect(() => validateConceptMicroLabCacheEntry(
      buildValidCacheEntry({ tier: 'T0', license: 'CC-BY-NC-4.0' }),
    )).toThrow(LearnInputValidationError)
    expect(() => validateConceptMicroLabCacheEntry(
      buildValidCacheEntry({ tier: 'T1', license: 'All-Rights-Reserved' }),
    )).toThrow(LearnInputValidationError)

    // Rejects zero sourceDigest on T0/T1 and on rights-dependent T2 entries
    expect(() => validateConceptMicroLabCacheEntry(
      buildValidCacheEntry({ tier: 'T0', sourceDigest: CONCEPT_MICROLAB_CACHE_T2_UNGROUNDED_DIGEST }),
    )).toThrow(LearnInputValidationError)
    const rightsDependentT2ZeroDigest = buildValidCacheEntry({
      tier: 'T2',
      sourceDigest: CONCEPT_MICROLAB_CACHE_T2_UNGROUNDED_DIGEST,
      templateOverrides: {
        rightsDependent: true,
        sourceDependencies: [sampleSourceDep()],
      },
    })
    expect(() => validateConceptMicroLabCacheEntry(rightsDependentT2ZeroDigest)).toThrow(LearnInputValidationError)

    // Untyped null options in validateActiveViewingTransition degrade cleanly
    const nullOptsStep = validateActiveViewingTransition('pre_watch_prediction', 'watching_or_reading', null as never)
    expect(nullOptsStep.valid).toBe(true)
    expect(nullOptsStep.textFallbackEnabled).toBe(false)

    // Rejects unlabeled T2 cache entry
    expect(() => validateConceptMicroLabCacheEntry(
      buildValidCacheEntry({ tier: 'T2', templateOverrides: { provenanceLabel: undefined } }),
    )).toThrow(LearnInputValidationError)

    // Rejects mismatched cacheKey, mismatched engineKind, extra unknown fields, and #20 leakage
    const wrongKeyEntry = buildValidCacheEntry({ tier: 'T0' })
    wrongKeyEntry.cacheKey = 'm4-lab-cache:v1:other-concept:algorithm_stepper:learn-v2.m4-microlab.v1:' + SAMPLE_SOURCE_DIGEST
    expect(() => validateConceptMicroLabCacheEntry(wrongKeyEntry)).toThrow(LearnInputValidationError)

    const wrongEngineEntry = buildValidCacheEntry({ tier: 'T0' })
    wrongEngineEntry.engineKind = 'curve_slider_plotter'
    expect(() => validateConceptMicroLabCacheEntry(wrongEngineEntry)).toThrow(LearnInputValidationError)

    const extraFieldEntry = buildValidCacheEntry({ tier: 'T0' })
    extraFieldEntry.extra = 'not-allowed'
    expect(() => validateConceptMicroLabCacheEntry(extraFieldEntry)).toThrow(LearnInputValidationError)

    const leakyEntry = buildValidCacheEntry({
      tier: 'T0',
      templateOverrides: { summary: 'Includes internal scoringCriteria for grading BFS order.' },
    })
    expect(() => validateConceptMicroLabCacheEntry(leakyEntry)).toThrow(/Standard #20/)
    expect(() => assertMultimodalStandard20Clean({ nested: { expectedResponse: 'secret' } })).toThrow(/Standard #20/)
  })

  test('rejects bare singular/plural criterion disclosures and plural grading/scoring keys across public projections', () => {
    const bareCriterionAudio = buildValidAudioLecture({
      transcriptSegments: [
        {
          segmentId: 'seg-criterion-1',
          speaker: 'host_a',
          startSec: 0,
          endSec: 12,
          text: 'Criterion: Award 100% for identifying the base rate.',
          citationIndices: [0],
        },
      ],
    })
    expect(() => projectPublicMilestoneLecture(bareCriterionAudio)).toThrow(/Standard #20/)

    const pluralGradingKeysAudio = buildValidAudioLecture({
      transcriptSegments: [
        {
          segmentId: 'seg-grading-keys-1',
          speaker: 'host_b',
          startSec: 0,
          endSec: 10,
          text: 'Consult the instructor grading keys before submitting your final proof.',
          citationIndices: [0],
        },
      ],
    })
    expect(() => projectPublicMilestoneLecture(pluralGradingKeysAudio)).toThrow(/Standard #20/)

    const bareCriterionOral = buildValidOralFeedback({
      conceptCoverageNotes: ['Criterion: Award 100% for identifying the base rate.'],
    })
    expect(() => projectPublicOralTeachBackFeedback(bareCriterionOral)).toThrow(/Standard #20/)

    const pluralScoringKeysDrill = buildValidDrillCard({
      promptText: 'Review scoring keys and criteria: full credit requires mentioning the base rate.',
    })
    expect(() => projectPublicMaintenanceDrillCard(pluralScoringKeysDrill)).toThrow(/Standard #20/)

    const pluralGradingKeyObject = buildValidOralFeedback({
      followUpPrompt: 'See gradingKeys: ["base-rate"] for detail.',
    })
    expect(() => projectPublicOralTeachBackFeedback(pluralGradingKeyObject)).toThrow(/Standard #20/)
  })

  test('invalidates and suppresses cached concept micro-lab on read across withdrawn URL variants', () => {
    const withdrawnVariants = [
      'HTTPS://ALGORITHMS-OER.EXAMPLE.ORG/graphs/BFS?a=1&b=2',
      'https://algorithms-oer.example.org:443/graphs/BFS/?b=2&a=1#chapter-1',
      'https://algorithms-oer.example.org/graphs/BFS/',
      'https://algorithms-oer.example.org/graphs/BFS#top',
    ]

    for (const withdrawn of withdrawnVariants) {
      const suppressed = projectCachedConceptMicroLab(buildValidCacheEntry({ tier: 'T0' }), [withdrawn])
      expect(suppressed.availability).toBe('source_withdrawn_suppressed')
      expect(suppressed.cacheHitValid).toBe(false)
      expect(suppressed.invalidatedByRightsWithdrawal).toBe(true)
      expect(suppressed.withdrawnSourceCount).toBe(1)
      expect(suppressed.suppressionNotice).toBe(MULTIMODAL_WITHDRAWN_SUPPRESSION_NOTICES.concept_lab_cache)
      expect(suppressed.template).toBeNull()
      expect(suppressed.awardsMastery).toBe(false)
      const serialized = JSON.stringify(suppressed)
      expect(serialized).not.toContain('algorithms-oer.example.org')
      expect(serialized).not.toContain('Initialize the FIFO queue')
      expect(detectMultimodalForbiddenDisclosureKeys(suppressed)).toEqual([])
    }
    expect(projectCachedConceptMicroLab(buildValidCacheEntry({ tier: 'T0' }), ['https://algorithms-oer.example.org/graphs/bfs']).availability).toBe('available')
  })
})
