import { describe, expect, test, vi } from 'vitest'
import {
  ALLOWED_T2_TEACHING_USES,
  assertMasteryProvenance,
  assertPromotableToT0,
  buildT2OrientationBlock,
  canCountAsEvidence,
  canPromoteToT0,
  canSatisfyMasteryOrAssessment,
  canonicalizeSharedPublicSourceUrl,
  createLabelledT2FallbackNotice,
  CURATED_OER_CATALOG,
  DISCOVERY_WATERFALL_STAGES,
  isProvenanceTier,
  matchCuratedOerCatalog,
  PHASE_G_DISCOVERY_RUN_DEADLINE_MS,
  PHASE_G_MAX_PUBLISHER_FETCHES_PER_RUN,
  PHASE_G_MAX_PUBLISHER_FETCHES_PER_STAGE,
  ProvenanceTierViolationError,
  runDiscoveryWaterfall,
  T0_ONLY_CONTENT_KINDS,
  T2_REQUIRED_LABEL,
  validateT2TeachingBlock,
  type DiscoveryCandidate,
  type PublisherCoverageVerifier,
} from './learn-phase-g-discovery'

const verifyAnyPermittedPublisher: PublisherCoverageVerifier = candidate => ({
  verified: true,
  finalUrl: candidate.url,
  rightsStatus: candidate.rightsStatus === 'prohibited' ? 'prohibited' : 'permitted',
  contentHash: `hash-${candidate.id}`,
  contentType: 'text/html',
  excerpt: candidate.snippet,
  rightsProvenance: 'html_license',
})

function makeCandidate(
  id: string,
  url: string,
  lane: DiscoveryCandidate['lane'],
  overrides: Partial<DiscoveryCandidate> = {},
): DiscoveryCandidate {
  return {
    id,
    title: `Title ${id}`,
    url,
    snippet: `Summary for ${id}`,
    lane,
    provenanceTier: lane === 'existing_accepted' ? 'T0' : 'T1',
    rightsStatus: 'permitted',
    attribution: 'Open Publisher',
    costMicroUsd: lane === 'web_exa_lite' ? 4_000 : 0,
    ...overrides,
  }
}

describe('ADR-0009 tiered provenance guards', () => {
  test('only T0 can satisfy mastery, assessment, rubrics, and evidence', () => {
    expect(isProvenanceTier('T0')).toBe(true)
    expect(isProvenanceTier('T1')).toBe(true)
    expect(isProvenanceTier('T2')).toBe(true)
    expect(isProvenanceTier('T3')).toBe(false)

    expect(canSatisfyMasteryOrAssessment('T0')).toBe(true)
    expect(canSatisfyMasteryOrAssessment('T1')).toBe(false)
    expect(canSatisfyMasteryOrAssessment('T2')).toBe(false)

    expect(canCountAsEvidence('T0')).toBe(true)
    expect(canCountAsEvidence('T1')).toBe(false)
    expect(canCountAsEvidence('T2')).toBe(false)

    expect(() => assertMasteryProvenance('T0', 'mastery_decision')).not.toThrow()
    for (const kind of T0_ONLY_CONTENT_KINDS) {
      expect(() => assertMasteryProvenance('T1', kind)).toThrow(ProvenanceTierViolationError)
      expect(() => assertMasteryProvenance('T2', kind)).toThrow(ProvenanceTierViolationError)
    }
  })

  test('T1 is promotable to T0 once accepted, while T2 can never become T0 evidence', () => {
    expect(canPromoteToT0('T1')).toBe(true)
    expect(canPromoteToT0('T2')).toBe(false)
    expect(canPromoteToT0('T0')).toBe(false)

    expect(() => assertPromotableToT0('T1')).not.toThrow()
    expect(() => assertPromotableToT0('T2')).toThrow(/can never be promoted/u)
  })

  test('enforces T2 teaching label, allowed uses, no mastery, and no unlabelled tier blending', () => {
    for (const useKind of ALLOWED_T2_TEACHING_USES) {
      expect(validateT2TeachingBlock({
        tier: 'T2',
        useKind,
        label: T2_REQUIRED_LABEL,
      })).toMatchObject({ ok: true })
    }

    // Missing or wrong label
    expect(validateT2TeachingBlock({
      tier: 'T2',
      useKind: 'analogy',
      label: 'verified fact',
    })).toMatchObject({ ok: false, code: 't2_missing_required_label' })

    // Disallowed T2 use (mastery / rubric / answer key)
    expect(validateT2TeachingBlock({
      tier: 'T2',
      useKind: 'answer_key',
      label: T2_REQUIRED_LABEL,
    })).toMatchObject({ ok: false, code: 't0_required_for_mastery' })

    expect(validateT2TeachingBlock({
      tier: 'T2',
      useKind: 'example',
      label: T2_REQUIRED_LABEL,
      awardsMastery: true,
    })).toMatchObject({ ok: false, code: 't0_required_for_mastery' })

    // Non-T0 (including T1) cannot satisfy answer keys, mastery, or evidence
    expect(validateT2TeachingBlock({
      tier: 'T1',
      useKind: 'answer_key',
      awardsMastery: true,
      countsAsEvidence: true,
    })).toMatchObject({ ok: false, code: 't0_required_for_mastery' })

    // Invalid blended tiers must fail closed
    expect(validateT2TeachingBlock({
      tier: 'T0',
      useKind: 'example',
      blendedTiers: ['T9' as never],
      separateTierLabels: true,
    })).toMatchObject({ ok: false, code: 'invalid_tier' })

    // Blending tiers without separate labels is forbidden
    expect(validateT2TeachingBlock({
      tier: 'T0',
      useKind: 'example',
      blendedTiers: ['T2'],
      separateTierLabels: false,
    })).toMatchObject({ ok: false, code: 'unlabelled_tier_blend' })

    // Explicit separate labels + T2 required label permit blended T0+T2 scaffolding blocks,
    // while blended T2 without T2 label or with disallowed useKind is rejected (ADR-0009).
    expect(validateT2TeachingBlock({
      tier: 'T0',
      useKind: 'example',
      label: T2_REQUIRED_LABEL,
      blendedTiers: ['T2'],
      separateTierLabels: true,
    })).toMatchObject({ ok: true })
    expect(validateT2TeachingBlock({
      tier: 'T0',
      useKind: 'example',
      blendedTiers: ['T2'],
      separateTierLabels: true,
    })).toMatchObject({ ok: false, code: 't2_missing_required_label' })
    expect(validateT2TeachingBlock({
      tier: 'T0',
      useKind: 'definition',
      label: T2_REQUIRED_LABEL,
      blendedTiers: ['T2'],
      separateTierLabels: true,
    })).toMatchObject({ ok: false, code: 't2_disallowed_use' })

    // ADR-0009 (#822 Stage B): T0-only authoritative uses MUST be rejected whenever
    // blendedTiers contains ANY non-T0 tier (T1 or T2), even if tier === 'T0' and separateTierLabels === true!
    for (const nonT0 of ['T1', 'T2'] as const) {
      for (const kind of T0_ONLY_CONTENT_KINDS) {
        expect(validateT2TeachingBlock({
          tier: 'T0',
          useKind: kind,
          blendedTiers: [nonT0],
          separateTierLabels: true,
        }), `${nonT0} blended in ${kind}`).toMatchObject({ ok: false, code: 't0_required_for_mastery' })
      }
      expect(validateT2TeachingBlock({
        tier: 'T0',
        useKind: 'example',
        countsAsEvidence: true,
        blendedTiers: [nonT0],
        separateTierLabels: true,
      }), `${nonT0} blended with countsAsEvidence`).toMatchObject({ ok: false, code: 't0_required_for_mastery' })
      expect(validateT2TeachingBlock({
        tier: 'T0',
        useKind: 'example',
        awardsMastery: true,
        blendedTiers: [nonT0],
        separateTierLabels: true,
      }), `${nonT0} blended with awardsMastery`).toMatchObject({ ok: false, code: 't0_required_for_mastery' })
    }

    // Pure T0 blended with T0 remains allowed for T0-only authoritative outputs
    expect(validateT2TeachingBlock({
      tier: 'T0',
      useKind: 'answer_key',
      countsAsEvidence: true,
      awardsMastery: true,
      blendedTiers: ['T0'],
      separateTierLabels: true,
    })).toMatchObject({ ok: true })

    const fallback = createLabelledT2FallbackNotice('monthly_budget_exhausted')
    expect(fallback).toMatchObject({
      tier: 'T2',
      label: 'not source-checked',
      allowLabelledT2Teaching: true,
      canAwardMastery: false,
    })
  })
})

describe('Curated open-licensed OER starter catalog (ADR-0011)', () => {
  test('every catalog entry has explicit open license, rightsStatus permitted, and https URL', () => {
    expect(CURATED_OER_CATALOG.length).toBeGreaterThanOrEqual(15)
    const subjectAreas = new Set(CURATED_OER_CATALOG.map(entry => entry.subjectArea))
    expect(subjectAreas).toEqual(new Set([
      'cs_js_sql_git',
      'math_linear_algebra_stats',
      'economics',
      'technical_writing',
      'biology_systems',
    ]))
    for (const entry of CURATED_OER_CATALOG) {
      expect(entry.rightsStatus).toBe('permitted')
      expect(entry.license).toMatch(/^CC-/u)
      // #483 Section 1: NC/ND licenses must never be marked rightsStatus: 'permitted'
      expect(entry.license).not.toMatch(/-(?:NC|ND)(?:-|$)/u)
      expect(entry.licenseUrl).not.toContain('by-nc')
      expect(entry.licenseUrl).not.toContain('by-nd')
      expect(entry.licenseUrl).toMatch(/^https:\/\//u)
      expect(entry.url).toMatch(/^https:\/\//u)
      expect(entry.attribution.length).toBeGreaterThan(5)
    }
  })

  test('deterministically matches foundational topics at zero dollar cost without substring false positives', () => {
    const jsMatches = matchCuratedOerCatalog('javascript closures and promises')
    expect(jsMatches[0]?.id).toBe('oer-mdn-javascript-guide')
    expect(jsMatches[0]?.costMicroUsd).toBe(0)
    expect(jsMatches[0]?.rightsStatus).toBe('permitted')

    const gitMatches = matchCuratedOerCatalog('git rebasing and branching')
    expect(gitMatches[0]?.id).toBe('oer-wikibooks-git')

    const sqlMatches = matchCuratedOerCatalog('sql relational databases and transactions')
    expect(sqlMatches.some(item => item.id === 'oer-wikibooks-sql')).toBe(true)

    const linalgMatches = matchCuratedOerCatalog('linear algebra eigenvalues and svd')
    expect(linalgMatches[0]?.id).toBe('oer-wikibooks-linear-algebra')

    const econMatches = matchCuratedOerCatalog('supply and demand elasticity macroeconomics')
    expect(econMatches.some(item => item.id === 'oer-openstax-principles-economics-3e')).toBe(true)

    const writingMatches = matchCuratedOerCatalog('technical writing active voice api documentation')
    expect(writingMatches.some(item => item.id === 'oer-google-technical-writing')).toBe(true)

    const bioMatches = matchCuratedOerCatalog('cellular respiration photosynthesis homeostasis feedback loops')
    expect(bioMatches.some(item => item.id === 'oer-openstax-biology-2e')).toBe(true)

    // Whole-token matching prevents substring false positives ('digital' !~ 'git', 'international' !~ 'rna')
    const digitalMatches = matchCuratedOerCatalog('digital circuits and cognitive psychology')
    expect(digitalMatches.some(item => item.id === 'oer-wikibooks-git')).toBe(false)
    const tradeMatches = matchCuratedOerCatalog('international trade policy')
    expect(tradeMatches.some(item => item.id === 'oer-openstax-biology-2e')).toBe(false)

    // Exact determinism across repeated invocations
    expect(matchCuratedOerCatalog('statistics hypothesis testing confidence intervals')).toEqual(
      matchCuratedOerCatalog('statistics hypothesis testing confidence intervals'),
    )
  })
})

describe('ADR-0011 ordered discovery waterfall', () => {
  test('declares the exact ordered waterfall stages', () => {
    expect(DISCOVERY_WATERFALL_STAGES).toEqual([
      'existing_accepted',
      'shared_public_source',
      'curated_oer_catalog',
      'nominated_url',
      'citation_hop',
      'open_database_wikimedia',
      'open_database_crossref',
      'free_web_search',
      'web_exa_lite',
      'exhausted_t2_fallback',
    ])
  })

  test('stops immediately when coverage threshold is met and never invokes paid Exa Lite', async () => {
    const callOrder: string[] = []
    const exaSpy = vi.fn(async () => ({
      status: 'ok' as const,
      candidates: [makeCandidate('exa-1', 'https://example.org/exa', 'web_exa_lite')],
      costMicroUsd: 4_000,
    }))

    const result = await runDiscoveryWaterfall(
      {
        query: 'linear algebra eigenvalues and probability',
        coverageThreshold: 2,
        verifyPublisherCandidate: verifyAnyPermittedPublisher,
      },
      {
        existing_accepted: () => {
          callOrder.push('existing_accepted')
          return { status: 'ok', candidates: [], costMicroUsd: 0 }
        },
        open_database_wikimedia: () => {
          callOrder.push('open_database_wikimedia')
          return {
            status: 'ok',
            candidates: [makeCandidate('wiki-1', 'https://en.wikipedia.org/wiki/Eigenvalues', 'open_database_wikimedia')],
            costMicroUsd: 0,
          }
        },
        web_exa_lite: exaSpy,
      },
    )

    expect(result.coverageMet).toBe(true)
    expect(result.stoppedAtStage).toBe('curated_oer_catalog')
    expect(result.candidates.length).toBeGreaterThanOrEqual(2)
    expect(result.totalCostMicroUsd).toBe(0)
    expect(result.allowLabelledT2Teaching).toBe(false)
    expect(callOrder).toEqual(['existing_accepted'])
    expect(exaSpy).not.toHaveBeenCalled()
  })

  test('escalates through open databases before paid overflow and deduplicates URLs', async () => {
    const order: string[] = []
    const result = await runDiscoveryWaterfall(
      {
        query: 'obscure topic quantum topology braiding',
        coverageThreshold: 3,
        verifyPublisherCandidate: verifyAnyPermittedPublisher,
      },
      {
        existing_accepted: () => {
          order.push('existing_accepted')
          return {
            status: 'ok',
            candidates: [makeCandidate('a1', 'https://example.org/shared/', 'existing_accepted')],
            costMicroUsd: 0,
          }
        },
        curated_oer_catalog: () => {
          order.push('curated_oer_catalog')
          return { status: 'ok', candidates: [], costMicroUsd: 0 }
        },
        open_database_wikimedia: () => {
          order.push('open_database_wikimedia')
          return {
            status: 'ok',
            candidates: [
              // Duplicate URL (without trailing slash) must be deduped!
              makeCandidate('dup', 'https://example.org/shared', 'open_database_wikimedia'),
              makeCandidate('w1', 'https://en.wikipedia.org/wiki/Braid_group', 'open_database_wikimedia'),
            ],
            costMicroUsd: 0,
          }
        },
        open_database_crossref: () => {
          order.push('open_database_crossref')
          return {
            status: 'ok',
            candidates: [makeCandidate('c1', 'https://doi.org/10.1000/braid-topology', 'open_database_crossref')],
            costMicroUsd: 0,
          }
        },
        web_exa_lite: () => {
          order.push('web_exa_lite')
          return { status: 'ok', candidates: [], costMicroUsd: 4_000 }
        },
      },
    )

    expect(result.coverageMet).toBe(true)
    expect(result.stoppedAtStage).toBe('open_database_crossref')
    expect(result.candidates).toHaveLength(3)
    expect(result.totalCostMicroUsd).toBe(0)
    expect(order).toEqual([
      'existing_accepted',
      'curated_oer_catalog',
      'open_database_wikimedia',
      'open_database_crossref',
    ])
  })

  test('blocks paid Exa Lite after transient free-route errors, halts immediately on denial, rejects private URLs, and falls back to labelled T2', async () => {
    const exaSpy = vi.fn(async () => ({
      status: 'ok' as const,
      candidates: [makeCandidate('exa-1', 'https://example.org/exa', 'web_exa_lite')],
      costMicroUsd: 4_000,
    }))
    const crossrefSpy = vi.fn(async () => ({
      status: 'ok' as const,
      candidates: [
        // Private / loopback / metadata / oversized URLs must be rejected
        makeCandidate('bad-loopback', 'https://127.0.0.1/admin', 'open_database_crossref'),
        makeCandidate('bad-meta', 'https://169.254.169.254/latest/meta-data/', 'open_database_crossref'),
        makeCandidate('bad-v6', 'https://[::1]/secret', 'open_database_crossref'),
        makeCandidate('bad-local', 'https://localhost/internal', 'open_database_crossref'),
        makeCandidate('bad-long', `https://example.org/${'a'.repeat(2_050)}`, 'open_database_crossref'),
      ],
      costMicroUsd: 0,
    }))

    const result = await runDiscoveryWaterfall(
      {
        query: 'niche unindexed topic xyz987',
        coverageThreshold: 2,
        verifyPublisherCandidate: verifyAnyPermittedPublisher,
      },
      {
        existing_accepted: () => ({ status: 'ok', candidates: [], costMicroUsd: 0 }),
        curated_oer_catalog: () => ({ status: 'ok', candidates: [], costMicroUsd: 0 }),
        open_database_wikimedia: () => ({ status: 'unavailable', candidates: [], costMicroUsd: 0, reasonCode: 'provider_timeout' }),
        open_database_crossref: crossrefSpy,
        web_exa_lite: exaSpy,
      },
    )

    // Transient free-route error tries next free route (Crossref) but NEVER escalates to paid Exa Lite
    expect(crossrefSpy).toHaveBeenCalledTimes(1)
    expect(exaSpy).not.toHaveBeenCalled()
    expect(result.candidates).toHaveLength(0)
    expect(result.coverageMet).toBe(false)
    expect(result.stoppedAtStage).toBe('exhausted_t2_fallback')
    expect(result.allowLabelledT2Teaching).toBe(true)
    expect(result.traces.find(t => t.stage === 'web_exa_lite')).toMatchObject({
      attempted: false,
      status: 'skipped',
      reasonCode: 'free_route_transient_error',
    })
    expect(result.t2FallbackNotice).toMatchObject({
      tier: 'T2',
      label: 'not source-checked',
      allowLabelledT2Teaching: true,
      canAwardMastery: false,
    })
    // Payload-free traces must never leak the raw query string
    expect(JSON.stringify(result.traces)).not.toContain('niche unindexed topic xyz987')

    // Hard denial at any stage halts immediately without invoking subsequent stages
    const laterStageSpy = vi.fn(async () => ({ status: 'ok' as const, candidates: [], costMicroUsd: 0 }))
    const deniedResult = await runDiscoveryWaterfall(
      {
        query: 'niche unindexed topic xyz987',
        coverageThreshold: 2,
        verifyPublisherCandidate: verifyAnyPermittedPublisher,
      },
      {
        existing_accepted: () => ({ status: 'ok', candidates: [], costMicroUsd: 0 }),
        curated_oer_catalog: () => ({ status: 'ok', candidates: [], costMicroUsd: 0 }),
        open_database_wikimedia: () => ({ status: 'denied', candidates: [], costMicroUsd: 0, reasonCode: 'ledger_paused' }),
        open_database_crossref: laterStageSpy,
        web_exa_lite: laterStageSpy,
      },
    )
    expect(laterStageSpy).not.toHaveBeenCalled()
    expect(deniedResult.stoppedAtStage).toBe('exhausted_t2_fallback')
    expect(deniedResult.allowLabelledT2Teaching).toBe(true)
    expect(deniedResult.t2FallbackNotice?.reason).toBe('ledger_paused')
  })

  test('requires verified publisher safe-fetch coverage (not raw candidate count alone) to satisfy coverageMet (#822)', async () => {
    // 1. Without a publisher verifier, raw unverified T1 candidates NEVER satisfy coverageMet!
    const unverifiedResult = await runDiscoveryWaterfall(
      { query: 'linear algebra eigenvalues and probability', coverageThreshold: 2 },
      {
        existing_accepted: () => ({ status: 'ok', candidates: [], costMicroUsd: 0 }),
      },
    )
    expect(unverifiedResult.coverageMet).toBe(false)
    expect(unverifiedResult.verifiedCoverageCount).toBe(0)
    expect(unverifiedResult.candidates).toHaveLength(0)
    expect(unverifiedResult.stoppedAtStage).toBe('exhausted_t2_fallback')
    expect(unverifiedResult.allowLabelledT2Teaching).toBe(true)
    expect(unverifiedResult.traces.find(t => t.stage === 'curated_oer_catalog')?.rejectedUnverifiedCandidates).toBeGreaterThanOrEqual(2)

    // 2. When safe-fetch rejects robots_denied and noarchive/prohibited candidates,
    // waterfall escalates until verified publisher coverage reaches coverageThreshold.
    const verifiedUrls: string[] = []
    const mixedResult = await runDiscoveryWaterfall(
      {
        query: 'obscure topic photonic lattices',
        coverageThreshold: 2,
        verifyPublisherCandidate: (candidate) => {
          verifiedUrls.push(candidate.url)
          if (candidate.url.includes('robots-blocked')) {
            return { verified: false, reasonCode: 'robots_denied' }
          }
          if (candidate.url.includes('noarchive-page')) {
            return {
              verified: true,
              finalUrl: candidate.url,
              rightsStatus: 'prohibited',
              contentHash: 'prohibited-hash',
              contentType: 'text/html',
              rightsProvenance: 'noarchive',
            }
          }
          return {
            verified: true,
            finalUrl: candidate.url,
            rightsStatus: 'permitted',
            contentHash: `sha256-${candidate.id}`,
            contentType: 'text/html',
            rightsProvenance: 'html_license',
          }
        },
      },
      {
        existing_accepted: () => ({ status: 'ok', candidates: [], costMicroUsd: 0 }),
        curated_oer_catalog: () => ({ status: 'ok', candidates: [], costMicroUsd: 0 }),
        open_database_wikimedia: () => ({
          status: 'ok',
          candidates: [
            makeCandidate('w-robots-1', 'https://en.wikipedia.org/wiki/robots-blocked-1', 'open_database_wikimedia'),
            makeCandidate('w-ok', 'https://en.wikipedia.org/wiki/Photonic_crystal', 'open_database_wikimedia'),
            makeCandidate('w-over-cap', 'https://en.wikipedia.org/wiki/Should_Not_Fetch', 'open_database_wikimedia'),
          ],
          costMicroUsd: 0,
        }),
        open_database_crossref: () => ({
          status: 'ok',
          candidates: [
            makeCandidate('c-noarchive', 'https://doi.org/10.1000/noarchive-page', 'open_database_crossref'),
            makeCandidate('c-ok', 'https://doi.org/10.1000/photonic-lattice', 'open_database_crossref'),
          ],
          costMicroUsd: 0,
        }),
      },
    )

    expect(mixedResult.coverageMet).toBe(true)
    expect(mixedResult.verifiedCoverageCount).toBe(2)
    expect(mixedResult.stoppedAtStage).toBe('open_database_crossref')
    expect(mixedResult.candidates.map(c => c.id)).toEqual(['w-ok', 'c-ok'])
    expect(mixedResult.candidates.every(c => c.publisherFetchVerified === true && Boolean(c.verifiedContentHash))).toBe(true)
    expect(mixedResult.traces.find(t => t.stage === 'open_database_wikimedia')).toMatchObject({
      verifiedCandidates: 1,
      rejectedUnverifiedCandidates: 1,
    })
    expect(mixedResult.traces.find(t => t.stage === 'open_database_crossref')).toMatchObject({
      verifiedCandidates: 1,
      rejectedUnverifiedCandidates: 1,
    })
    // Strict #482 bound: at most 2 publisher fetches per provider result set (w-over-cap is never fetched!).
    expect(verifiedUrls).toHaveLength(4)
    expect(verifiedUrls.some(url => url.includes('Should_Not_Fetch'))).toBe(false)

    // 2b. Content-hash & DOI deduplication prevents mirror URLs from double-counting coverage,
    // and transient free-route verification failure blocks paid Exa escalation (#482).
    const exaCalledAfterVerifyTimeout = vi.fn(() => ({ status: 'ok' as const, candidates: [], costMicroUsd: 4000 }))
    const dedupResult = await runDiscoveryWaterfall(
      {
        query: 'mirror dedup and transient fetch test',
        coverageThreshold: 2,
        verifyPublisherCandidate: (candidate) => {
          if (candidate.id === 'c-timeout') {
            return { verified: false, reasonCode: 'deadline_exceeded', retryable: true }
          }
          return {
            verified: true,
            finalUrl: candidate.url,
            publicLocator: `${new URL(candidate.url).origin}/`,
            rightsStatus: 'permitted',
            contentHash: 'sha256-identical-mirror',
            contentType: 'text/html',
            rightsProvenance: 'html_license',
          }
        },
      },
      {
        existing_accepted: () => ({ status: 'ok', candidates: [], costMicroUsd: 0 }),
        curated_oer_catalog: () => ({ status: 'ok', candidates: [], costMicroUsd: 0 }),
        open_database_wikimedia: () => ({
          status: 'ok',
          candidates: [
            makeCandidate('w-mirror-1', 'https://en.wikipedia.org/wiki/Mirror_A', 'open_database_wikimedia'),
            makeCandidate('w-mirror-2', 'https://en.wikipedia.org/wiki/Mirror_B', 'open_database_wikimedia'),
          ],
          costMicroUsd: 0,
        }),
        open_database_crossref: () => ({
          status: 'ok',
          candidates: [
            makeCandidate('c-timeout', 'https://doi.org/10.1000/timeout-paper', 'open_database_crossref'),
          ],
          costMicroUsd: 0,
        }),
        web_exa_lite: exaCalledAfterVerifyTimeout,
      },
    )
    expect(dedupResult.coverageMet).toBe(false)
    expect(dedupResult.verifiedCoverageCount).toBe(1)
    expect(dedupResult.candidates[0]?.publicLocator).toBe('https://en.wikipedia.org/')
    expect(exaCalledAfterVerifyTimeout).not.toHaveBeenCalled()

    // 3. Existing accepted T0 sources sharing an origin-only publicLocator are NOT collapsed into 1,
    // and server-only initialExcludeUrls deduplicates external stages without echoing canonical URLs!
    const verifierSpy = vi.fn(verifyAnyPermittedPublisher)
    const t0Result = await runDiscoveryWaterfall(
      {
        query: 'already accepted topic',
        coverageThreshold: 2,
        verifyPublisherCandidate: verifierSpy,
      },
      {
        existing_accepted: () => ({
          status: 'ok',
          candidates: [
            makeCandidate('accepted:id-1', 'https://openstax.org/', 'existing_accepted'),
            makeCandidate('accepted:id-2', 'https://openstax.org/', 'existing_accepted'),
          ],
          costMicroUsd: 0,
        }),
      },
    )
    expect(t0Result.coverageMet).toBe(true)
    expect(t0Result.verifiedCoverageCount).toBe(2)
    expect(t0Result.stoppedAtStage).toBe('existing_accepted')
    expect(verifierSpy).not.toHaveBeenCalled()

    // 4. Default coverageThreshold (3) respects #482 bound of 2 publisher fetches/provider result set,
    // advancing from Wikimedia (2 verified) to Crossref (1 verified) at $0 without invoking Exa Lite.
    expect(PHASE_G_DISCOVERY_RUN_DEADLINE_MS).toBe(45_000)
    expect(PHASE_G_MAX_PUBLISHER_FETCHES_PER_STAGE).toBe(2)
    expect(PHASE_G_MAX_PUBLISHER_FETCHES_PER_RUN).toBe(12)
    const exaNotNeededSpy = vi.fn(async () => ({ status: 'ok' as const, candidates: [], costMicroUsd: 4_000 }))
    const freeStagesDefaultCoverage = await runDiscoveryWaterfall(
      {
        query: 'non-oer engineering systems topic',
        verifyPublisherCandidate: verifyAnyPermittedPublisher,
        initialExcludeUrls: ['https://en.wikipedia.org/wiki/Already_Accepted_Full_Path'],
      },
      {
        existing_accepted: () => ({ status: 'ok', candidates: [], costMicroUsd: 0 }),
        curated_oer_catalog: () => ({ status: 'ok', candidates: [], costMicroUsd: 0 }),
        open_database_wikimedia: () => ({
          status: 'ok',
          candidates: [
            makeCandidate('w-dup-excluded', 'https://en.wikipedia.org/wiki/Already_Accepted_Full_Path', 'open_database_wikimedia'),
            makeCandidate('w-1', 'https://en.wikipedia.org/wiki/Topic_One', 'open_database_wikimedia'),
            makeCandidate('w-2', 'https://en.wikipedia.org/wiki/Topic_Two', 'open_database_wikimedia'),
            makeCandidate('w-3', 'https://en.wikipedia.org/wiki/Topic_Three', 'open_database_wikimedia'),
          ],
          costMicroUsd: 0,
        }),
        open_database_crossref: () => ({
          status: 'ok',
          candidates: [
            makeCandidate('c-1', 'https://doi.org/10.1000/topic-three', 'open_database_crossref'),
          ],
          costMicroUsd: 0,
        }),
        web_exa_lite: exaNotNeededSpy,
      },
    )
    expect(freeStagesDefaultCoverage.coverageMet).toBe(true)
    expect(freeStagesDefaultCoverage.verifiedCoverageCount).toBe(3)
    expect(freeStagesDefaultCoverage.stoppedAtStage).toBe('open_database_crossref')
    expect(freeStagesDefaultCoverage.candidates.map(c => c.id)).toEqual(['w-1', 'w-2', 'c-1'])
    expect(exaNotNeededSpy).not.toHaveBeenCalled()
    let clock = 1_000
    const deadlineVerifier = vi.fn((candidate: DiscoveryCandidate) => {
      clock += 50_000
      return verifyAnyPermittedPublisher(candidate)
    })
    const deadlineResult = await runDiscoveryWaterfall(
      {
        query: 'deadline bounded topic',
        coverageThreshold: 3,
        verifyPublisherCandidate: deadlineVerifier,
        runDeadlineAt: 1_000 + PHASE_G_DISCOVERY_RUN_DEADLINE_MS,
        nowMs: () => clock,
      },
      {
        existing_accepted: () => ({ status: 'ok', candidates: [], costMicroUsd: 0 }),
        curated_oer_catalog: () => ({ status: 'ok', candidates: [], costMicroUsd: 0 }),
        open_database_wikimedia: () => ({
          status: 'ok',
          candidates: [
            makeCandidate('w-1', 'https://en.wikipedia.org/wiki/One', 'open_database_wikimedia'),
            makeCandidate('w-2', 'https://en.wikipedia.org/wiki/Two', 'open_database_wikimedia'),
          ],
          costMicroUsd: 0,
        }),
        open_database_crossref: () => ({
          status: 'ok',
          candidates: [makeCandidate('c-1', 'https://doi.org/10.1000/never-run', 'open_database_crossref')],
          costMicroUsd: 0,
        }),
      },
    )
    expect(deadlineVerifier).toHaveBeenCalledTimes(1)
    expect(deadlineResult.coverageMet).toBe(false)
    expect(deadlineResult.stoppedAtStage).toBe('exhausted_t2_fallback')
    expect(deadlineResult.t2FallbackNotice?.reason).toBe('run_deadline_exceeded')

    // 5. Exhausting the per-run publisher verification ceiling (12 total across OER/Wikimedia/Crossref)
    // halts BEFORE invoking or charging paid web_exa_lite!
    const exaBlockedByFetchBudget = vi.fn(async () => ({
      status: 'ok' as const,
      candidates: [makeCandidate('exa-wasted', 'https://example.org/wasted-paid', 'web_exa_lite')],
      costMicroUsd: 4_000,
    }))
    const failAllPublisherFetches = vi.fn<PublisherCoverageVerifier>(() => ({
      verified: false,
      reasonCode: 'robots_denied',
    }))
    const makeBatch = (prefix: string, lane: DiscoveryCandidate['lane']) =>
      Array.from({ length: 4 }, (_, index) =>
        makeCandidate(`${prefix}-${index}`, `https://example.org/${prefix}/${index}`, lane))
    const fetchBudgetExhaustedResult = await runDiscoveryWaterfall(
      {
        query: 'all publisher fetches blocked topic',
        coverageThreshold: 3,
        maxPublisherFetchesPerStage: 4,
        verifyPublisherCandidate: failAllPublisherFetches,
      },
      {
        existing_accepted: () => ({ status: 'ok', candidates: [], costMicroUsd: 0 }),
        curated_oer_catalog: () => ({ status: 'ok', candidates: makeBatch('oer', 'curated_oer_catalog'), costMicroUsd: 0 }),
        open_database_wikimedia: () => ({ status: 'ok', candidates: makeBatch('wiki', 'open_database_wikimedia'), costMicroUsd: 0 }),
        open_database_crossref: () => ({ status: 'ok', candidates: makeBatch('xref', 'open_database_crossref'), costMicroUsd: 0 }),
        web_exa_lite: exaBlockedByFetchBudget,
      },
    )
    expect(failAllPublisherFetches).toHaveBeenCalledTimes(12)
    expect(exaBlockedByFetchBudget).not.toHaveBeenCalled()
    expect(fetchBudgetExhaustedResult.totalCostMicroUsd).toBe(0)
    expect(fetchBudgetExhaustedResult.coverageMet).toBe(false)
    expect(fetchBudgetExhaustedResult.stoppedAtStage).toBe('exhausted_t2_fallback')
    expect(fetchBudgetExhaustedResult.allowLabelledT2Teaching).toBe(true)
    expect(fetchBudgetExhaustedResult.t2FallbackNotice?.reason).toBe('publisher_fetch_budget_exhausted')
  })

  test('enforces objective-gap relevance, rejects excerpt-less rights-unknown pages, counts relevant folder docs, and halts on fatal publisher denial (#830)', async () => {
    // 1. Excerpt-less rightsStatus === 'unknown' page NEVER satisfies verified coverage.
    const unknownNoExcerpt = await runDiscoveryWaterfall(
      {
        query: 'eigenvalues linear algebra',
        gapTerms: ['eigenvalues', 'linear', 'algebra'],
        requireObjectiveGapRelevance: true,
        coverageThreshold: 1,
        verifyPublisherCandidate: candidate => ({
          verified: true,
          finalUrl: candidate.url,
          rightsStatus: 'unknown',
          contentHash: `hash-${candidate.id}`,
          contentType: 'text/html',
          rightsProvenance: 'none',
        }),
      },
      {
        existing_accepted: () => ({ status: 'ok', candidates: [], costMicroUsd: 0 }),
        curated_oer_catalog: () => ({ status: 'ok', candidates: [], costMicroUsd: 0 }),
        open_database_wikimedia: () => ({
          status: 'ok',
          candidates: [makeCandidate('w-no-excerpt', 'https://en.wikipedia.org/wiki/Eigenvalues', 'open_database_wikimedia', { title: 'Eigenvalues in linear algebra' })],
          costMicroUsd: 0,
        }),
      },
    )
    expect(unknownNoExcerpt.coverageMet).toBe(false)
    expect(unknownNoExcerpt.verifiedCoverageCount).toBe(0)

    // 2. Irrelevant accepted Void source & irrelevant publisher candidate are rejected,
    // while relevant folder_document accepted T0 source satisfies coverage without URL canonicalization failure.
    const relevanceResult = await runDiscoveryWaterfall(
      {
        query: 'eigenvalues eigenvectors',
        gapTerms: ['eigenvalues', 'eigenvectors'],
        requireObjectiveGapRelevance: true,
        coverageThreshold: 2,
        verifyPublisherCandidate: candidate => ({
          verified: true,
          finalUrl: candidate.url,
          rightsStatus: 'permitted',
          contentHash: `hash-${candidate.id}`,
          contentType: 'text/html',
          excerpt: candidate.id === 'w-relevant' ? 'Eigenvalues and eigenvectors characterize linear maps.' : 'Sourdough bread fermentation steps.',
          rightsProvenance: 'html_license',
        }),
      },
      {
        existing_accepted: () => ({
          status: 'ok',
          candidates: [
            makeCandidate('accepted:unrelated', 'https://example.org/cooking', 'existing_accepted', {
              title: 'Baking Sourdough',
              snippet: 'Flour and water starter guide',
            }),
            makeCandidate('accepted:folder:1', 'folder-doc:doc_123', 'existing_accepted', {
              sourceKind: 'folder_document',
              title: 'Lecture 4 Eigenvalues Notes.pdf',
              snippet: 'Eigenvalues and characteristic polynomials',
            }),
          ],
          costMicroUsd: 0,
        }),
        curated_oer_catalog: () => ({ status: 'ok', candidates: [], costMicroUsd: 0 }),
        open_database_wikimedia: () => ({
          status: 'ok',
          candidates: [
            makeCandidate('w-irrelevant', 'https://en.wikipedia.org/wiki/Sourdough', 'open_database_wikimedia', {
              title: 'Sourdough Bread',
              snippet: 'Fermented dough',
            }),
            makeCandidate('w-relevant', 'https://en.wikipedia.org/wiki/Eigenvalues', 'open_database_wikimedia', {
              title: 'Eigenvalues',
              snippet: 'Eigenvalues overview',
            }),
          ],
          costMicroUsd: 0,
        }),
      },
    )
    expect(relevanceResult.coverageMet).toBe(true)
    expect(relevanceResult.verifiedCoverageCount).toBe(2)
    expect(relevanceResult.candidates.map(c => c.id)).toEqual(['accepted:folder:1', 'w-relevant'])

    // 3. Fatal publisher authorization denial halts waterfall immediately before subsequent stages.
    const crossrefAfterFatal = vi.fn(() => ({ status: 'ok' as const, candidates: [], costMicroUsd: 0 }))
    const fatalResult = await runDiscoveryWaterfall(
      {
        query: 'eigenvalues',
        coverageThreshold: 2,
        verifyPublisherCandidate: () => ({
          verified: false,
          reasonCode: 'assessment_help_denied',
          fatalDenial: true,
        }),
      },
      {
        existing_accepted: () => ({ status: 'ok', candidates: [], costMicroUsd: 0 }),
        curated_oer_catalog: () => ({ status: 'ok', candidates: [], costMicroUsd: 0 }),
        open_database_wikimedia: () => ({
          status: 'ok',
          candidates: [makeCandidate('w-1', 'https://en.wikipedia.org/wiki/Eigenvalues', 'open_database_wikimedia')],
          costMicroUsd: 0,
        }),
        open_database_crossref: crossrefAfterFatal,
      },
    )
    expect(crossrefAfterFatal).not.toHaveBeenCalled()
    expect(fatalResult.stoppedAtStage).toBe('exhausted_t2_fallback')
    expect(fatalResult.t2FallbackNotice?.reason).toBe('assessment_help_denied')
  })

  test('enforces M4 canonical URL hygiene, A2 throttled-vs-skipped overflow rules, A6 gap-specific coverage & publisher-only relevance, and A7 unknown-rights ordering', async () => {
    // M4: canonicalizeSharedPublicSourceUrl strips fragment and rejects capability-bearing query/auth URLs
    expect(canonicalizeSharedPublicSourceUrl('https://openstax.org/books/calculus#sec-1')).toBe('https://openstax.org/books/calculus')
    expect(canonicalizeSharedPublicSourceUrl('https://openstax.org/books/calculus?token=secret-cap')).toBeNull()
    expect(canonicalizeSharedPublicSourceUrl('https://user:pass@openstax.org/books/calculus')).toBeNull()

    // A2: free-provider 'throttled' suppresses paid Exa overflow, while 'skipped' (unconfigured) does NOT suppress Exa overflow
    const exaBlockedOnThrottle = vi.fn(async () => ({
      status: 'ok' as const,
      candidates: [makeCandidate('exa-1', 'https://example.org/exa-1', 'web_exa_lite')],
      costMicroUsd: 4_000,
    }))
    const throttledResult = await runDiscoveryWaterfall(
      {
        query: 'obscure topic throttled test',
        coverageThreshold: 1,
        verifyPublisherCandidate: verifyAnyPermittedPublisher,
      },
      {
        existing_accepted: () => ({ status: 'ok', candidates: [], costMicroUsd: 0 }),
        curated_oer_catalog: () => ({ status: 'ok', candidates: [], costMicroUsd: 0 }),
        open_database_wikimedia: () => ({ status: 'throttled', candidates: [], costMicroUsd: 0, reasonCode: 'provider_cooldown_active' }),
        open_database_crossref: () => ({ status: 'ok', candidates: [], costMicroUsd: 0 }),
        free_web_search: () => ({ status: 'skipped', candidates: [], costMicroUsd: 0, reasonCode: 'adapter_unconfigured' }),
        web_exa_lite: exaBlockedOnThrottle,
      },
    )
    expect(exaBlockedOnThrottle).not.toHaveBeenCalled()
    expect(throttledResult.traces.find(t => t.stage === 'web_exa_lite')).toMatchObject({
      attempted: false,
      status: 'skipped',
      reasonCode: 'free_route_transient_error',
    })

    const exaAllowedOnSkipped = vi.fn(async () => ({
      status: 'ok' as const,
      candidates: [makeCandidate('exa-ok', 'https://example.org/exa-ok', 'web_exa_lite')],
      costMicroUsd: 4_000,
    }))
    const skippedFreeResult = await runDiscoveryWaterfall(
      {
        query: 'obscure topic unconfigured free search',
        coverageThreshold: 1,
        verifyPublisherCandidate: verifyAnyPermittedPublisher,
      },
      {
        existing_accepted: () => ({ status: 'ok', candidates: [], costMicroUsd: 0 }),
        curated_oer_catalog: () => ({ status: 'ok', candidates: [], costMicroUsd: 0 }),
        open_database_wikimedia: () => ({ status: 'ok', candidates: [], costMicroUsd: 0 }),
        open_database_crossref: () => ({ status: 'ok', candidates: [], costMicroUsd: 0 }),
        free_web_search: () => ({ status: 'skipped', candidates: [], costMicroUsd: 0, reasonCode: 'adapter_unconfigured' }),
        web_exa_lite: exaAllowedOnSkipped,
      },
    )
    expect(exaAllowedOnSkipped).toHaveBeenCalledTimes(1)
    expect(skippedFreeResult.coverageMet).toBe(true)

    // A6: coverageThreshold === 0 stops immediately with 0 stages attempted
    const neverCalledStage = vi.fn(() => ({ status: 'ok' as const, candidates: [], costMicroUsd: 0 }))
    const zeroThreshold = await runDiscoveryWaterfall(
      { query: 'already mastered topic', coverageThreshold: 0 },
      { existing_accepted: neverCalledStage, open_database_wikimedia: neverCalledStage },
    )
    expect(zeroThreshold.coverageMet).toBe(true)
    expect(zeroThreshold.traces).toHaveLength(0)
    expect(neverCalledStage).not.toHaveBeenCalled()

    // A6: gap-specific coverage requires distinct gaps to be covered (2 sources for gap-1 do NOT satisfy gap-2!),
    // AND publisher relevance uses ONLY publisher-derived verified title/excerpt (never query-derived candidate title!).
    const gapResult = await runDiscoveryWaterfall(
      {
        query: 'eigenvalues and fourier transform',
        coverageThreshold: 2,
        requireObjectiveGapRelevance: true,
        gapSpecs: [
          { gapId: 'gap-eigen', terms: ['eigenvalues', 'eigenvectors'] },
          { gapId: 'gap-fourier', terms: ['fourier', 'transform'] },
        ],
        verifyPublisherCandidate: (candidate) => {
          if (candidate.id === 'spoofed-title') {
            return {
              verified: true,
              finalUrl: candidate.url,
              rightsStatus: 'permitted',
              contentHash: 'hash-spoof',
              contentType: 'text/html',
              title: 'Baking Sourdough Bread',
              excerpt: 'Flour water yeast fermentation steps.',
              rightsProvenance: 'html_license',
            }
          }
          if (candidate.id === 'w-eigen-1' || candidate.id === 'w-eigen-2') {
            return {
              verified: true,
              finalUrl: candidate.url,
              rightsStatus: 'permitted',
              contentHash: `hash-${candidate.id}`,
              contentType: 'text/html',
              title: 'Linear Eigenvalues Guide',
              excerpt: 'Eigenvalues and eigenvectors of linear operators.',
              rightsProvenance: 'html_license',
            }
          }
          return {
            verified: true,
            finalUrl: candidate.url,
            rightsStatus: 'permitted',
            contentHash: `hash-${candidate.id}`,
            contentType: 'text/html',
            title: 'Fourier Transform Lecture',
            excerpt: 'Continuous Fourier transform decomposes signals into frequencies.',
            rightsProvenance: 'html_license',
          }
        },
      },
      {
        existing_accepted: () => ({ status: 'ok', candidates: [], costMicroUsd: 0 }),
        curated_oer_catalog: () => ({ status: 'ok', candidates: [], costMicroUsd: 0 }),
        open_database_wikimedia: () => ({
          status: 'ok',
          candidates: [
            // Query-derived title mentions Fourier, but publisher HTML is sourdough bread -> MUST be rejected!
            makeCandidate('spoofed-title', 'https://en.wikipedia.org/wiki/Spoofed', 'open_database_wikimedia', {
              title: 'Fourier transform eigenvalues',
              snippet: 'Fourier transform',
            }),
            makeCandidate('w-eigen-1', 'https://en.wikipedia.org/wiki/Eigen_1', 'open_database_wikimedia'),
            makeCandidate('w-eigen-2', 'https://en.wikipedia.org/wiki/Eigen_2', 'open_database_wikimedia'),
          ],
          costMicroUsd: 0,
        }),
        open_database_crossref: () => ({
          status: 'ok',
          candidates: [
            makeCandidate('c-fourier', 'https://doi.org/10.1000/fourier-guide', 'open_database_crossref'),
          ],
          costMicroUsd: 0,
        }),
      },
    )
    expect(gapResult.coverageMet).toBe(true)
    expect(gapResult.stoppedAtStage).toBe('open_database_crossref')
    expect(gapResult.candidates.some(c => c.id === 'spoofed-title')).toBe(false)
    expect(gapResult.candidates.flatMap(c => c.coveredGapIds ?? [])).toEqual(expect.arrayContaining(['gap-eigen', 'gap-fourier']))

    // A7: excerpt-less rightsStatus === 'unknown' is rejected BEFORE existing_accepted T0 shortcut!
    const existingUnknownNoExcerpt = await runDiscoveryWaterfall(
      {
        query: 'eigenvalues',
        coverageThreshold: 1,
        verifyPublisherCandidate: verifyAnyPermittedPublisher,
      },
      {
        existing_accepted: () => ({
          status: 'ok',
          candidates: [
            makeCandidate('accepted:unknown-empty', 'https://example.org/unknown', 'existing_accepted', {
              rightsStatus: 'unknown',
              verifiedExcerpt: '',
              snippet: '',
            }),
          ],
          costMicroUsd: 0,
        }),
        curated_oer_catalog: () => ({ status: 'ok', candidates: [], costMicroUsd: 0 }),
      },
    )
    expect(existingUnknownNoExcerpt.coverageMet).toBe(false)
    expect(existingUnknownNoExcerpt.verifiedCoverageCount).toBe(0)
  })

  test('buildT2OrientationBlock produces ADR-0009 validated, topic-specific orientation across domains and familiarity levels (#845 Item #7)', () => {
    const analogyBlock = buildT2OrientationBlock({
      topicTitle: 'PostgreSQL MVCC and transaction isolation',
      focus: 'How snapshots prevent dirty reads',
      familiarity: 'First time seeing this',
    })
    expect(analogyBlock).toMatchObject({
      tier: 'T2',
      label: T2_REQUIRED_LABEL,
      useKind: 'analogy',
      awardsMastery: false,
      countsAsEvidence: false,
      topicLabel: 'PostgreSQL MVCC and transaction isolation',
    })
    expect(validateT2TeachingBlock(analogyBlock).ok).toBe(true)
    expect(analogyBlock.explanation).toContain('PostgreSQL MVCC and transaction isolation')
    expect(analogyBlock.explanation).toContain('How snapshots prevent dirty reads')
    expect(analogyBlock.exampleOrAnalogy).toContain('PostgreSQL MVCC and transaction isolation')

    const exampleBlock = buildT2OrientationBlock({
      topicTitle: 'Eigenvalues and diagonalization',
      focus: 'Geometric interpretation of eigenvectors',
      familiarity: 'Applying in class',
      subjectArea: 'math_linear_algebra_stats',
    })
    expect(exampleBlock.useKind).toBe('example')
    expect(validateT2TeachingBlock(exampleBlock).ok).toBe(true)
    expect(exampleBlock.explanation).toContain('Eigenvalues and diagonalization')
    expect(exampleBlock.exampleOrAnalogy).toContain('2x2')

    const bridgeBlock = buildT2OrientationBlock({
      topicTitle: 'Quasigeostrophic baroclinic instability',
      focus: 'Eady model growth rate',
      familiarity: 'Heard the terms',
    })
    expect(bridgeBlock.useKind).toBe('prerequisite_bridge')
    expect(validateT2TeachingBlock(bridgeBlock).ok).toBe(true)
    expect(bridgeBlock.explanation).toContain('Quasigeostrophic baroclinic instability')
    expect(bridgeBlock.explanation).toContain('conserved quantities')
    expect(bridgeBlock.explanation).not.toMatch(/\b(incentives|buyers|firms|policy actors)\b/i)
    expect(bridgeBlock.exampleOrAnalogy).toContain('Eady model growth rate')
    expect(bridgeBlock.exampleOrAnalogy).not.toMatch(/\b(price|budget constraint|policy change)\b/i)
    expect(ALLOWED_T2_TEACHING_USES).toContain(bridgeBlock.useKind)

    const econBlock = buildT2OrientationBlock({
      topicTitle: 'Monetary policy and inflation targeting',
      focus: 'How interest rates shift aggregate demand',
      familiarity: 'First time seeing this',
    })
    expect(econBlock.explanation).toContain('incentives')
    expect(econBlock.exampleOrAnalogy).toContain('budget constraint')

    const generalBlock = buildT2OrientationBlock({
      topicTitle: 'Roman concrete groin vaults',
      focus: 'Load transfer across intersecting arches',
      familiarity: 'Heard the terms',
    })
    expect(generalBlock.explanation).toContain('core definitions')
    expect(generalBlock.explanation).not.toMatch(/\b(incentives|buyers|firms|biological)\b/i)

    const sanitized = buildT2OrientationBlock({
      topicTitle: 'Cellular\u0007 respiration\n\tand ATP',
      focus: 'Oxidative\u0000 phosphorylation',
    })
    expect(sanitized.topicLabel).toBe('Cellular respiration and ATP')
    expect([...sanitized.explanation].some((ch) => {
      const code = ch.codePointAt(0) ?? 0
      return code <= 31 || code === 127
    })).toBe(false)
    expect(validateT2TeachingBlock(sanitized).ok).toBe(true)
  })
})
