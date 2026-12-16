import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, test } from 'vitest'
import { normalizeMicroLabCanonicalUrl } from './learn-m4-microlabs'
import {
  CAPSTONE_DELIVERABLE_KINDS,
  CAPSTONE_LIFECYCLE_STATES,
  CAPSTONE_LIMITS,
  CAPSTONE_PHASE_E_MASTERY_RUNGS,
  COMPETENCE_LINK_ISSUER,
  COMPETENCE_LINK_SCHEMA_VERSION,
  HAS_M5_CAPSTONE_CAPABILITIES,
  LEARN_M5_CAPSTONE_CAPABILITIES,
  LEARN_M5_CAPSTONE_CONTRACT_VERSION,
  LEARN_M5_CAPSTONE_MODE,
  PUBLIC_COMPETENCE_VERIFICATION_ALLOWED_KEYS,
  assertCapstoneStandard20Clean,
  buildWithdrawnCanonicalUrlIndex,
  canonicalCompetenceSigningPayloadSchema,
  canonicalizeCompetencePayload,
  capstoneDeliverableAttachmentSchema,
  capstoneLocalLabSummarySchema,
  competenceKeyRegistryEntrySchema,
  computeCompetencePayloadDigest,
  computeEvidenceCommitmentDigest,
  countWithdrawnCanonicalUrls,
  detectCapstoneStandard20Violation,
  evaluateCapstoneAwardEligibility,
  evaluateCompetenceKeyStatus,
  isAppliedCapstonesEnabled,
  isBridgeLocalVerificationEnabled,
  isCanonicalSourceUrlWithdrawn,
  isVerifiableCompetenceLinksEnabled,
  normalizeCanonicalSourceUrl,
  projectPublicCompetenceVerification,
  recordLocalCapstoneOutcome,
  signedCompetenceEnvelopeSchema,
  validateCapstoneStateTransition,
  verifiableCompetenceClaimSchema,
  type CanonicalCompetenceSigningPayload,
  type CapstoneAwardEligibilityInput,
  type CapstoneDeliverableAttachment,
  type CapstoneLifecycleState,
  type CapstoneLocalLabSummary,
  type CompetenceKeyRegistryEntry,
  type CompetenceVerificationInput,
  type VerifiableCompetenceClaim,
} from './learn-m5-capstones'
import { LearnInputValidationError } from './learn-v2-errors'
import { LEARN_MASTERY_LADDER_RUNGS } from './learn-v2-mastery-ladder'

const REPO_ROOT = resolve(import.meta.dirname, '..')
const BASE_TS = 1_765_850_000_000
const SAMPLE_COMMIT_SHA = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678'
const SAMPLE_SHA256 = '2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824'
const SAMPLE_MANIFEST_SHA256 = '486ea46224d1bb4fb680f34f7c9ad96a8f24ec88be73ea8e5a6c65260e9cb8a7'
const SAMPLE_EVIDENCE_SHA256 = '9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08'
const SAMPLE_BRIDGE_SIG = 'sig_AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-abcd'
const SAMPLE_CRED_REF = 'cred_9f8a7b6c5d4e3f2a1b0c9d8e7f6a5b4c'
const SAMPLE_SPKI_B64 = 'MCowBQYDK2VwAyEA9f8a7b6c5d4e3f2a1b0c9d8e7f6a5b4c3d2e1f0a9b8c7d6e'
const SAMPLE_COMP_SIG = 'dGVzdC1hc3ltbWV0cmljLXNpZ25hdHVyZS1iYXNlNjR1cmwtcGF5bG9hZC12MQ'

function makeDeliverable(
  overrides: Partial<CapstoneDeliverableAttachment> = {},
): CapstoneDeliverableAttachment {
  return {
    mode: LEARN_M5_CAPSTONE_MODE,
    capstoneId: 'cap-distributed-cache-01',
    ownerKey: 'learner-fixture-01',
    milestoneId: 'ms-systems-03',
    objectiveId: 'obj-cache-invalidation',
    kind: 'github_repo',
    title: 'Consistent Hashing Cache Prototype',
    summary: 'Implemented bounded LRU eviction with consistent hashing ring and unit benchmarks.',
    artifactUrl: 'https://github.com/example-learner/consistent-cache',
    revisionPinKind: 'git_commit_sha',
    artifactRevision: SAMPLE_COMMIT_SHA,
    attachedAtMs: BASE_TS - 3_600_000,
    ...overrides,
  }
}

function makeLocalLabSummary(
  overrides: Partial<CapstoneLocalLabSummary> = {},
): CapstoneLocalLabSummary {
  return {
    contractVersion: LEARN_M5_CAPSTONE_CONTRACT_VERSION,
    lane: 'budds_bridge',
    ownerKey: 'learner-fixture-01',
    capstoneId: 'cap-distributed-cache-01',
    objectiveId: 'obj-cache-invalidation',
    artifactRevision: SAMPLE_COMMIT_SHA,
    approvedTestManifestDigest: SAMPLE_MANIFEST_SHA256,
    assessmentRevision: 2,
    idempotencyKey: 'idem-local-lab-run-001',
    runner: 'typescript',
    passedCount: 24,
    failedCount: 0,
    stdoutSha256: SAMPLE_SHA256,
    diffStats: {
      filesChanged: 6,
      insertions: 184,
      deletions: 29,
    },
    executedAtMs: BASE_TS - 20_000,
    signedAtMs: BASE_TS - 10_000,
    expiresAtMs: BASE_TS + 300_000,
    signature: SAMPLE_BRIDGE_SIG,
    ...overrides,
  }
}

function makeAwardEligibilityInput(
  overrides: Partial<CapstoneAwardEligibilityInput> = {},
): CapstoneAwardEligibilityInput {
  return {
    currentState: 'defense_scored',
    deliverable: makeDeliverable(),
    milestonePrerequisites: [
      {
        objectiveId: 'obj-hash-rings',
        rung: 'retained',
        liveReadiness: true,
        evidenceAvailability: 'available',
      },
      {
        objectiveId: 'obj-cache-invalidation',
        rung: 'retained',
        liveReadiness: true,
        evidenceAvailability: 'available',
      },
    ],
    sealedDefense: {
      submissionId: 'sub-defense-901',
      attemptId: 'att-defense-901',
      caseId: 'srv_case_defense_901',
      assessmentRevision: 2,
      authoritative: true,
      scoringStatus: 'scored',
      assistanceState: 'unassisted',
      scorePercent: 88,
      allEssentialCriteriaMet: true,
      provenanceTier: 'T0',
      t0EvidenceChainValid: true,
      sourceDependencies: [
        {
          canonicalUrl: 'https://open-docs.example.org/systems/consistent-hashing/',
          sourceSnapshotId: 'src-snap-01',
        },
        {
          canonicalUrl: 'https://open-docs.example.org/systems/caching?lang=en&v=2',
          sourceSnapshotId: 'src-snap-02',
        },
      ],
      scoredAtMs: BASE_TS - 60_000,
    },
    capabilityLabel: 'Consistent Hashing & Cache Invalidation',
    milestoneTitle: 'Distributed Storage Milestone',
    ...overrides,
  }
}

function makeCompetenceClaim(
  overrides: Partial<VerifiableCompetenceClaim> = {},
): VerifiableCompetenceClaim {
  return {
    schemaVersion: COMPETENCE_LINK_SCHEMA_VERSION,
    issuer: COMPETENCE_LINK_ISSUER,
    credentialRef: SAMPLE_CRED_REF,
    keyId: 'budds-comp-k1-2026',
    capabilityLabel: 'Consistent Hashing & Cache Invalidation',
    milestoneTitle: 'Distributed Storage Milestone',
    awardedAt: BASE_TS - 120_000,
    issuedAt: BASE_TS - 60_000,
    expiresAt: BASE_TS + 86_400_000 * 180,
    policyVersion: LEARN_M5_CAPSTONE_CONTRACT_VERSION,
    evidenceCommitmentDigest: SAMPLE_EVIDENCE_SHA256,
    ...overrides,
  }
}

function makeKeyEntry(
  overrides: Partial<CompetenceKeyRegistryEntry> = {},
): CompetenceKeyRegistryEntry {
  return {
    keyId: 'budds-comp-k1-2026',
    algorithm: 'Ed25519',
    status: 'active',
    publicKeySpkiBase64Url: SAMPLE_SPKI_B64,
    activatedAtMs: BASE_TS - 86_400_000 * 30,
    ...overrides,
  }
}

function makeVerificationInput(
  overrides: Partial<CompetenceVerificationInput> = {},
): CompetenceVerificationInput {
  return {
    claim: makeCompetenceClaim(),
    signatureVerified: true,
    keyRegistry: [makeKeyEntry()],
    liveAuthority: {
      ownerDeleted: false,
      credentialRevoked: false,
      previouslyRevokedOrWithdrawn: false,
      phaseELadderReady: true,
      allPrerequisitesRetained: true,
      backingSourceUrls: [
        'https://open-docs.example.org/systems/consistent-hashing',
        'https://open-docs.example.org/systems/caching?lang=en&v=2',
      ],
    },
    nowMs: BASE_TS,
    ...overrides,
  }
}

describe('M5-01A module purity, parity & default-off capability gate', () => {
  test('source module is 100% module-load-pure with zero Convex/Nitro/Vue/DOM/Node/Math.random usage', () => {
    const source = readFileSync(resolve(REPO_ROOT, 'shared/learn-m5-capstones.ts'), 'utf8')
    const forbiddenPatterns = [
      /from\s+['"]convex\//u,
      /from\s+['"]node:/u,
      /from\s+['"]vue['"]/u,
      /from\s+['"]nuxt/u,
      /from\s+['"]nitropack/u,
      /\bMath\.random\s*\(/u,
      /\bwindow\./u,
      /\bdocument\./u,
      /\bfetch\s*\(/u,
      /\bprocess\.env\b/u,
    ]
    for (const pattern of forbiddenPatterns) {
      expect(source).not.toMatch(pattern)
    }
    const lineCount = source.split('\n').length
    expect(lineCount).toBeLessThanOrEqual(1_000)
  })

  test('default-off capability gate ships strictly frozen false', () => {
    expect(Object.isFrozen(LEARN_M5_CAPSTONE_CAPABILITIES)).toBe(true)
    expect(LEARN_M5_CAPSTONE_CAPABILITIES).toEqual({
      appliedCapstones: false,
      bridgeLocalVerification: false,
      verifiableCompetenceLinks: false,
    })
    expect(HAS_M5_CAPSTONE_CAPABILITIES).toBe(false)
    expect(isAppliedCapstonesEnabled()).toBe(false)
    expect(isBridgeLocalVerificationEnabled()).toBe(false)
    expect(isVerifiableCompetenceLinksEnabled()).toBe(false)
  })

  test('Phase E mastery ladder rungs mirror LEARN_MASTERY_LADDER_RUNGS exactly', () => {
    expect(CAPSTONE_PHASE_E_MASTERY_RUNGS).toEqual(LEARN_MASTERY_LADDER_RUNGS)
  })

  test('normalizeCanonicalSourceUrl matches shared/learn-m4-microlabs.ts identically', () => {
    const samples = [
      'HTTPS://Docs.Example.ORG:443/Path/Guide///#top',
      'https://example.org/',
      'https://example.org/article?b=2&a=1#frag',
      'not a valid url',
    ]
    for (const sample of samples) {
      expect(normalizeCanonicalSourceUrl(sample)).toBe(normalizeMicroLabCanonicalUrl(sample))
    }
  })
})

describe('Pillar 1 — Applied Capstones deliverables & budds-bridge local verification', () => {
  test('accepts all 5 deliverable kinds with valid HTTPS URLs and immutable revision pins', () => {
    const cases: Array<Partial<CapstoneDeliverableAttachment>> = [
      { kind: 'github_repo', artifactUrl: 'https://github.com/org/repo', revisionPinKind: 'git_commit_sha', artifactRevision: SAMPLE_COMMIT_SHA },
      { kind: 'essay_writeup', artifactUrl: 'https://docs.example.org/essays/scaling', revisionPinKind: 'content_sha256', artifactRevision: SAMPLE_SHA256 },
      { kind: 'case_study', artifactUrl: undefined, revisionPinKind: 'snapshot_revision', artifactRevision: 'snap-rev-2026-12-15-v1' },
      { kind: 'incident_writeup', artifactUrl: 'https://notes.example.org/incidents/outage-42', revisionPinKind: 'content_sha256', artifactRevision: SAMPLE_SHA256 },
      { kind: 'local_lab_run', artifactUrl: undefined, revisionPinKind: 'git_commit_sha', artifactRevision: SAMPLE_COMMIT_SHA },
    ]
    expect(CAPSTONE_DELIVERABLE_KINDS).toHaveLength(5)
    for (const item of cases) {
      expect(() => capstoneDeliverableAttachmentSchema.parse(makeDeliverable(item))).not.toThrow()
    }
  })

  test('rejects unsafe URLs, credentials, missing github commit pin, extra keys, and #20 leakage', () => {
    const badUrls = [
      'javascript:alert(1)',
      'http://github.com/org/repo',
      'https://user:secret@github.com/org/repo',
      'https://github.com/org/repo#fragment',
      'https://localhost/org/repo',
      'https://127.0.0.1/org/repo',
      `https://github.com/org/${'a'.repeat(520)}`,
    ]
    for (const url of badUrls) {
      expect(() => capstoneDeliverableAttachmentSchema.parse(makeDeliverable({ artifactUrl: url }))).toThrow()
    }
    expect(() => capstoneDeliverableAttachmentSchema.parse(makeDeliverable({ artifactUrl: undefined }))).toThrow()
    expect(() => capstoneDeliverableAttachmentSchema.parse(makeDeliverable({ revisionPinKind: 'snapshot_revision' }))).toThrow()
    expect(() => capstoneDeliverableAttachmentSchema.parse(makeDeliverable({ artifactRevision: 'main' }))).toThrow()
    expect(() => capstoneDeliverableAttachmentSchema.parse({
      ...makeDeliverable(),
      unexpectedField: 'nope',
    })).toThrow()
    expect(() => capstoneDeliverableAttachmentSchema.parse(makeDeliverable({
      summary: 'Contains hidden answer key for the final check.',
    }))).toThrow()
  })

  test('capstoneLocalLabSummarySchema rejects raw files, env vars, secrets, raw stdout, and bad freshness bounds', () => {
    expect(() => capstoneLocalLabSummarySchema.parse(makeLocalLabSummary())).not.toThrow()

    const forbiddenExtraPayloads = [
      { rawStdout: 'PASS test 1' },
      { stdout: 'PASS test 1' },
      { env: { OPENAI_API_KEY: 'sk-123' } },
      { envVars: ['PATH=/usr/bin'] },
      { rawFiles: { 'index.ts': 'export {}' } },
      { secrets: 'hidden' },
    ]
    for (const extra of forbiddenExtraPayloads) {
      expect(() => capstoneLocalLabSummarySchema.parse({
        ...makeLocalLabSummary(),
        ...extra,
      })).toThrow()
    }

    expect(() => capstoneLocalLabSummarySchema.parse(makeLocalLabSummary({
      passedCount: 0,
      failedCount: 0,
    }))).toThrow()
    expect(() => capstoneLocalLabSummarySchema.parse(makeLocalLabSummary({
      approvedTestManifestDigest: '0'.repeat(64),
    }))).toThrow()
    expect(() => capstoneLocalLabSummarySchema.parse(makeLocalLabSummary({
      signedAtMs: BASE_TS - 30_000,
      executedAtMs: BASE_TS - 20_000,
    }))).toThrow()
    expect(() => capstoneLocalLabSummarySchema.parse(makeLocalLabSummary({
      expiresAtMs: BASE_TS - 10_000,
    }))).toThrow()
    expect(() => capstoneLocalLabSummarySchema.parse(makeLocalLabSummary({
      expiresAtMs: BASE_TS - 10_000 + CAPSTONE_LIMITS.maxLocalReceiptAgeMs + 1,
    }))).toThrow()
  })

  test('validateCapstoneStateTransition enforces strict 5-state monotonic lifecycle', () => {
    const allowedPairs = new Set([
      'artifact_attached->local_outcome_recorded',
      'artifact_attached->defense_pending',
      'local_outcome_recorded->defense_pending',
      'defense_pending->defense_scored',
      'defense_scored->capstone_awarded',
    ])

    for (const from of CAPSTONE_LIFECYCLE_STATES) {
      for (const to of CAPSTONE_LIFECYCLE_STATES) {
        const res = validateCapstoneStateTransition(from, to)
        const key = `${from}->${to}`
        if (allowedPairs.has(key)) {
          expect(res.allowed).toBe(true)
          expect(res.reason).toBe('valid_transition')
        }
        else {
          expect(res.allowed).toBe(false)
        }
      }
    }

    expect(validateCapstoneStateTransition('local_outcome_recorded', 'capstone_awarded').reason).toBe('defense_gate_skip_not_allowed')
    expect(validateCapstoneStateTransition('capstone_awarded', 'defense_scored').reason).toBe('terminal_state_locked')
    expect(validateCapstoneStateTransition('defense_pending', 'artifact_attached').reason).toBe('backward_transition_not_allowed')
    expect(validateCapstoneStateTransition('unknown_state', 'defense_pending').reason).toBe('invalid_from_state')
    expect(validateCapstoneStateTransition('artifact_attached', 'unknown_state').reason).toBe('invalid_to_state')
  })

  test('recordLocalCapstoneOutcome ALWAYS returns awardsMastery: false and enforces binding + freshness boundaries', () => {
    const baseInput = {
      currentState: 'artifact_attached' as CapstoneLifecycleState,
      expectedOwnerKey: 'learner-fixture-01',
      expectedCapstoneId: 'cap-distributed-cache-01',
      expectedObjectiveId: 'obj-cache-invalidation',
      expectedArtifactRevision: SAMPLE_COMMIT_SHA,
      expectedApprovedTestManifestDigest: SAMPLE_MANIFEST_SHA256,
      expectedAssessmentRevision: 2,
      nowMs: BASE_TS,
      bridgeSignatureVerified: true,
      localLabSummary: makeLocalLabSummary(),
    }

    const ok = recordLocalCapstoneOutcome(baseInput)
    expect(ok.accepted).toBe(true)
    expect(ok.awardsMastery).toBe(false)
    expect(ok.nextState).toBe('local_outcome_recorded')
    expect(ok.allLocalTestsPassed).toBe(true)
    expect(ok.nextRequiredAction).toBe('start_sealed_defense')

    // Boundary: exact expiry timestamp fails closed
    const exactExpiry = recordLocalCapstoneOutcome({
      ...baseInput,
      nowMs: baseInput.localLabSummary.expiresAtMs,
    })
    expect(exactExpiry.accepted).toBe(false)
    expect(exactExpiry.awardsMastery).toBe(false)
    expect(exactExpiry.reason).toBe('receipt_expired')

    // Boundary: 1ms before expiry succeeds
    const beforeExpiry = recordLocalCapstoneOutcome({
      ...baseInput,
      nowMs: baseInput.localLabSummary.expiresAtMs - 1,
    })
    expect(beforeExpiry.accepted).toBe(true)
    expect(beforeExpiry.awardsMastery).toBe(false)

    // Boundary: exact max future skew succeeds, +1ms fails closed
    const exactSkew = recordLocalCapstoneOutcome({
      ...baseInput,
      localLabSummary: makeLocalLabSummary({
        executedAtMs: BASE_TS,
        signedAtMs: BASE_TS + CAPSTONE_LIMITS.maxLocalReceiptFutureSkewMs,
        expiresAtMs: BASE_TS + CAPSTONE_LIMITS.maxLocalReceiptFutureSkewMs + 60_000,
      }),
    })
    expect(exactSkew.accepted).toBe(true)
    expect(exactSkew.awardsMastery).toBe(false)

    // Future-dated receipt beyond skew fails closed
    const futureDated = recordLocalCapstoneOutcome({
      ...baseInput,
      localLabSummary: makeLocalLabSummary({
        executedAtMs: BASE_TS + CAPSTONE_LIMITS.maxLocalReceiptFutureSkewMs,
        signedAtMs: BASE_TS + CAPSTONE_LIMITS.maxLocalReceiptFutureSkewMs + 1,
        expiresAtMs: BASE_TS + CAPSTONE_LIMITS.maxLocalReceiptFutureSkewMs + 60_001,
      }),
    })
    expect(futureDated.accepted).toBe(false)
    expect(futureDated.awardsMastery).toBe(false)
    expect(futureDated.reason).toBe('receipt_future_dated')

    // Stale receipt check (when signedAtMs is older than maxLocalReceiptAgeMs)
    const staleReceipt = recordLocalCapstoneOutcome({
      ...baseInput,
      nowMs: BASE_TS + CAPSTONE_LIMITS.maxLocalReceiptAgeMs + 50_000,
      localLabSummary: makeLocalLabSummary({
        executedAtMs: BASE_TS - 20_000,
        signedAtMs: BASE_TS - 10_000,
        expiresAtMs: BASE_TS - 10_000 + CAPSTONE_LIMITS.maxLocalReceiptAgeMs,
      }),
    })
    expect(staleReceipt.accepted).toBe(false)
    expect(staleReceipt.awardsMastery).toBe(false)
    expect(staleReceipt.reason).toBe('receipt_expired')

    // Unverified signature & binding mismatches all fail closed with awardsMastery: false
    const failureCases: Array<[Partial<typeof baseInput>, string]> = [
      [{ bridgeSignatureVerified: false }, 'bridge_signature_unverified'],
      [{ currentState: 'defense_pending' }, 'invalid_state_transition'],
      [{ expectedOwnerKey: 'owner_different_1234' }, 'owner_key_mismatch'],
      [{ expectedCapstoneId: 'cap-other-99' }, 'capstone_id_mismatch'],
      [{ expectedObjectiveId: 'obj-other-99' }, 'objective_id_mismatch'],
      [{ expectedArtifactRevision: 'b'.repeat(40) }, 'artifact_revision_mismatch'],
      [{ expectedApprovedTestManifestDigest: SAMPLE_SHA256 }, 'test_manifest_digest_mismatch'],
      [{ expectedAssessmentRevision: 3 }, 'assessment_revision_mismatch'],
    ]
    for (const [override, expectedReason] of failureCases) {
      const res = recordLocalCapstoneOutcome({ ...baseInput, ...override })
      expect(res.accepted).toBe(false)
      expect(res.awardsMastery).toBe(false)
      expect(res.reason).toBe(expectedReason)
    }
  })

  test('evaluateCapstoneAwardEligibility enforces Phase E retained rungs, >=80% unassisted T0 defense, withdrawal & #20', () => {
    // Exact passing threshold (80%)
    const passing = evaluateCapstoneAwardEligibility(makeAwardEligibilityInput({
      sealedDefense: {
        ...makeAwardEligibilityInput().sealedDefense,
        scorePercent: 80,
      },
    }))
    expect(passing.eligible).toBe(true)
    expect(passing.nextState).toBe('capstone_awarded')
    expect(passing.blockingReasons).toEqual([])

    // Exact failing threshold (79%)
    const belowThreshold = evaluateCapstoneAwardEligibility(makeAwardEligibilityInput({
      sealedDefense: {
        ...makeAwardEligibilityInput().sealedDefense,
        scorePercent: 79,
      },
    }))
    expect(belowThreshold.eligible).toBe(false)
    expect(belowThreshold.nextState).toBe('defense_scored')
    expect(belowThreshold.blockingReasons).toContain('defense_score_below_threshold')

    // Every non-retained Phase E rung is rejected
    for (const rung of ['unseen', 'practising', 'independent', 'needs_review'] as const) {
      const res = evaluateCapstoneAwardEligibility(makeAwardEligibilityInput({
        milestonePrerequisites: [
          { objectiveId: 'obj-hash-rings', rung, liveReadiness: true, evidenceAvailability: 'available' },
        ],
      }))
      expect(res.eligible).toBe(false)
      expect(res.blockingReasons).toContain('prerequisite_not_retained')
    }

    // Prerequisite not live-ready, unavailable evidence, wrong lifecycle state, pending defense, T1 provenance, duplicate prereqs
    const prereqFlags = evaluateCapstoneAwardEligibility(makeAwardEligibilityInput({
      currentState: 'defense_pending',
      milestonePrerequisites: [
        { objectiveId: 'obj-hash-rings', rung: 'retained', liveReadiness: false, evidenceAvailability: 'stale' },
      ],
      sealedDefense: {
        ...makeAwardEligibilityInput().sealedDefense,
        scoringStatus: 'pending',
        provenanceTier: 'T1',
      },
    }))
    expect(prereqFlags.eligible).toBe(false)
    expect(prereqFlags.blockingReasons).toEqual(expect.arrayContaining([
      'invalid_lifecycle_state',
      'prerequisite_not_live_ready',
      'prerequisite_evidence_unavailable',
      'defense_not_scored',
      'defense_t0_evidence_chain_invalid',
    ]))
    expect(() => evaluateCapstoneAwardEligibility(makeAwardEligibilityInput({
      milestonePrerequisites: [
        { objectiveId: 'obj-dup', rung: 'retained', liveReadiness: true, evidenceAvailability: 'available' },
        { objectiveId: 'obj-dup', rung: 'retained', liveReadiness: true, evidenceAvailability: 'available' },
      ],
    }))).toThrow()

    // Assisted defense, non-authoritative, non-T0, invalid evidence chain fail closed
    const assisted = evaluateCapstoneAwardEligibility(makeAwardEligibilityInput({
      sealedDefense: {
        ...makeAwardEligibilityInput().sealedDefense,
        assistanceState: 'assisted',
        authoritative: false,
        provenanceTier: 'T2',
        t0EvidenceChainValid: false,
        allEssentialCriteriaMet: false,
      },
    }))
    expect(assisted.eligible).toBe(false)
    expect(assisted.blockingReasons).toEqual(expect.arrayContaining([
      'defense_not_authoritative',
      'defense_not_unassisted',
      'defense_essential_criteria_unmet',
      'defense_t0_evidence_chain_invalid',
    ]))

    // Canonical withdrawal of a backing source (mixed case + :443 + hash fragment)
    const withdrawn = evaluateCapstoneAwardEligibility(makeAwardEligibilityInput({
      withdrawnCanonicalUrls: ['HTTPS://OPEN-DOCS.EXAMPLE.ORG:443/systems/consistent-hashing#intro'],
    }))
    expect(withdrawn.eligible).toBe(false)
    expect(withdrawn.withdrawnSourceCount).toBe(1)
    expect(withdrawn.blockingReasons).toContain('backing_source_withdrawn')

    // Standard #20 violation via split cross-field concatenation & symbol-only held-out prompt
    const leakedSplit = evaluateCapstoneAwardEligibility(makeAwardEligibilityInput({
      learnerFacingTexts: {
        partA: 'Notes about answ',
        partB: 'er_key details',
      },
    }))
    expect(leakedSplit.eligible).toBe(false)
    expect(leakedSplit.blockingReasons).toContain('standard_20_violation')

    const leakedSymbolHeldOut = evaluateCapstoneAwardEligibility(makeAwardEligibilityInput({
      learnerFacingTexts: {
        notes: 'Verification proof uses ∀x ∈ ℝ, x² ≥ 0 directly.',
      },
      heldOutTexts: ['∀x ∈ ℝ, x² ≥ 0'],
    }))
    expect(leakedSymbolHeldOut.eligible).toBe(false)
    expect(leakedSymbolHeldOut.blockingReasons).toContain('standard_20_violation')
  })
})

describe('Learn Standard #20 structural isolation scanner (Latin, CJK, symbol-only & combined)', () => {
  test('accepts clean learner/public capstone payloads', () => {
    const cleanPayload = {
      title: 'Distributed Raft Consensus Implementation',
      summary: 'Demonstrates leader election, log replication, and snapshot compaction under network partitions.',
      notes: 'Architecture diagram compares heartbeat intervals against election timeouts.',
    }
    expect(detectCapstoneStandard20Violation(cleanPayload)).toEqual([])
    expect(() => assertCapstoneStandard20Clean(cleanPayload)).not.toThrow()
  })

  test('detects forbidden keys, embedded JSON, obfuscations, CJK, symbol-only held-out & split concatenations', () => {
    expect(detectCapstoneStandard20Violation({ nested: { answerKey: 'B' } }).length).toBeGreaterThan(0)
    expect(detectCapstoneStandard20Violation({ key: 'answerKey', value: 'hidden' }).length).toBeGreaterThan(0)
    expect(detectCapstoneStandard20Violation({ text: '{"rubricCriteria":["c1"]}' }).length).toBeGreaterThan(0)
    expect(detectCapstoneStandard20Violation({ text: 'gradingCriteria = [1, 2]' }).length).toBeGreaterThan(0)
    expect(detectCapstoneStandard20Violation({ text: 'See r.u.b.r.i.c for points' }).length).toBeGreaterThan(0)
    expect(detectCapstoneStandard20Violation({ text: 'See a-n-s-w-e-r_k-e-y and m.o.d.e.l.s.o.l.u.t.i.o.n' }).length).toBeGreaterThan(0)
    expect(detectCapstoneStandard20Violation({ text: 'Fullwidth ｒｕｂｒｉｃ leak' }).length).toBeGreaterThan(0)
    expect(detectCapstoneStandard20Violation({ text: '这是隐藏的评分标准说明' })[0]?.kind).toBe('forbidden_cjk_disclosure')
    expect(detectCapstoneStandard20Violation({ text: '评\u200B分\u200B标\u200B准' })[0]?.kind).toBe('forbidden_cjk_disclosure')
    expect(detectCapstoneStandard20Violation({ text: '模範解答を参照してください' })[0]?.kind).toBe('forbidden_cjk_disclosure')
    expect(detectCapstoneStandard20Violation({ text: '비공개 채점기준 포함' })[0]?.kind).toBe('forbidden_cjk_disclosure')

    // Split CJK across sibling fields
    expect(detectCapstoneStandard20Violation({ a: '项目评分', b: '标准实现' }).length).toBeGreaterThan(0)

    // Symbol-only held-out prompt (direct and split across fields)
    expect(detectCapstoneStandard20Violation(
      { diagram: 'Steps: ▲◆●→★' },
      { heldOutTexts: ['▲◆●→★'] },
    )[0]?.kind).toBe('forbidden_held_out_match')
    expect(detectCapstoneStandard20Violation(
      { first: '▲◆●', second: '→★' },
      { heldOutTexts: ['▲◆●→★'] },
    )[0]?.kind).toBe('forbidden_held_out_match')

    // Circular reference & max depth fail closed
    const circular: Record<string, unknown> = { label: 'ok' }
    circular.self = circular
    expect(detectCapstoneStandard20Violation(circular).some(v => v.kind === 'circular_reference')).toBe(true)

    let deep: Record<string, unknown> = { leaf: 'ok' }
    for (let i = 0; i < 30; i++) deep = { child: deep }
    expect(detectCapstoneStandard20Violation(deep).some(v => v.kind === 'max_depth_exceeded')).toBe(true)

    expect(() => assertCapstoneStandard20Clean({ text: 'Model solution: return 42' })).toThrow(LearnInputValidationError)
  })
})

describe('Pillar 2 — Verifiable Competence Links, Canonical Signing & Live Fail-Closed Verification', () => {
  test('canonicalizeCompetencePayload is deterministic across key orderings and matches node:crypto SHA-256', () => {
    const claimA = makeCompetenceClaim()
    const claimB: CanonicalCompetenceSigningPayload = {
      evidenceCommitmentDigest: claimA.evidenceCommitmentDigest,
      policyVersion: claimA.policyVersion,
      expiresAt: claimA.expiresAt,
      issuedAt: claimA.issuedAt,
      awardedAt: claimA.awardedAt,
      milestoneTitle: claimA.milestoneTitle,
      capabilityLabel: claimA.capabilityLabel,
      keyId: claimA.keyId,
      credentialRef: claimA.credentialRef,
      issuer: claimA.issuer,
      schemaVersion: claimA.schemaVersion,
    }

    const canonicalA = canonicalizeCompetencePayload(claimA)
    const canonicalB = canonicalizeCompetencePayload(claimB)
    expect(canonicalA).toBe(canonicalB)

    const expectedSha = createHash('sha256').update(canonicalA, 'utf8').digest('hex')
    expect(computeCompetencePayloadDigest(claimA)).toBe(expectedSha)

    // Multi-byte UTF-8 (CJK + 4-byte emoji surrogate pairs) matches node:crypto SHA-256 identically
    const unicodeClaim = makeCompetenceClaim({
      capabilityLabel: '分布式缓存与一致性哈希 🚀',
      milestoneTitle: 'システム設計マイルストーン — Distributed Systems Architecture & Verification',
    })
    const unicodeCanonical = canonicalizeCompetencePayload(unicodeClaim)
    expect(computeCompetencePayloadDigest(unicodeClaim)).toBe(
      createHash('sha256').update(unicodeCanonical, 'utf8').digest('hex'),
    )

    // Evidence commitment digest is order-independent and deduplicated
    const digest1 = computeEvidenceCommitmentDigest({
      policyVersion: LEARN_M5_CAPSTONE_CONTRACT_VERSION,
      capstoneId: 'cap-01',
      milestoneId: 'ms-01',
      artifactRevision: SAMPLE_COMMIT_SHA,
      defenseSubmissionId: 'sub-01',
      defenseAttemptId: 'att-01',
      defenseCaseId: 'case-01',
      prerequisiteObjectiveIds: ['obj-b', 'obj-a', 'obj-b'],
      sourceSnapshotDigests: [SAMPLE_SHA256, SAMPLE_MANIFEST_SHA256],
    })
    const digest2 = computeEvidenceCommitmentDigest({
      policyVersion: LEARN_M5_CAPSTONE_CONTRACT_VERSION,
      capstoneId: 'cap-01',
      milestoneId: 'ms-01',
      artifactRevision: SAMPLE_COMMIT_SHA,
      defenseSubmissionId: 'sub-01',
      defenseAttemptId: 'att-01',
      defenseCaseId: 'case-01',
      prerequisiteObjectiveIds: ['obj-a', 'obj-b'],
      sourceSnapshotDigests: [SAMPLE_MANIFEST_SHA256, SAMPLE_SHA256],
    })
    expect(digest1).toBe(digest2)
    expect(digest1).toMatch(/^[0-9a-f]{64}$/u)

    expect(() => signedCompetenceEnvelopeSchema.parse({
      payload: claimA,
      signatureAlgorithm: 'Ed25519',
      signature: SAMPLE_COMP_SIG,
    })).not.toThrow()
  })

  test('verifiableCompetenceClaimSchema and canonicalCompetenceSigningPayloadSchema reject PII and invalid timing', () => {
    for (const schema of [verifiableCompetenceClaimSchema, canonicalCompetenceSigningPayloadSchema]) {
      expect(() => schema.parse({ ...makeCompetenceClaim(), email: 'learner@example.com' })).toThrow()
      expect(() => schema.parse({ ...makeCompetenceClaim(), accountId: 'user_123' })).toThrow()
      expect(() => schema.parse({ ...makeCompetenceClaim(), artifactUrl: 'https://github.com/a/b' })).toThrow()
      expect(() => schema.parse(makeCompetenceClaim({ credentialRef: 'cred_user@example.com_123456' }))).toThrow()
      expect(() => schema.parse(makeCompetenceClaim({ issuedAt: BASE_TS - 200_000, awardedAt: BASE_TS - 100_000 }))).toThrow()
      expect(() => schema.parse(makeCompetenceClaim({ expiresAt: BASE_TS - 60_000 }))).toThrow()
      expect(() => schema.parse(makeCompetenceClaim({ evidenceCommitmentDigest: '0'.repeat(64) }))).toThrow()
      expect(() => schema.parse(makeCompetenceClaim({ capabilityLabel: 'Includes grading rubric' }))).toThrow()
    }
  })

  test('key registry rotation, retirement, and revocation statuses behave fail-closed', () => {
    expect(evaluateCompetenceKeyStatus(makeKeyEntry({ status: 'active' }))).toMatchObject({
      canSign: true,
      canVerify: true,
    })
    expect(evaluateCompetenceKeyStatus(makeKeyEntry({
      status: 'verify_only',
      rotatedAtMs: BASE_TS - 86_400_000,
    }))).toMatchObject({
      canSign: false,
      canVerify: true,
    })
    expect(evaluateCompetenceKeyStatus(makeKeyEntry({
      status: 'retired',
      retiredAtMs: BASE_TS - 1_000,
    }))).toMatchObject({
      canSign: false,
      canVerify: false,
      reason: 'signing_key_retired',
    })
    expect(evaluateCompetenceKeyStatus(makeKeyEntry({
      status: 'revoked',
      revokedAtMs: BASE_TS - 1_000,
    }))).toMatchObject({
      canSign: false,
      canVerify: false,
      reason: 'signing_key_revoked',
    })

    // Missing required timestamps fail schema validation
    expect(() => competenceKeyRegistryEntrySchema.parse(makeKeyEntry({ status: 'retired' }))).toThrow()
    expect(() => competenceKeyRegistryEntrySchema.parse(makeKeyEntry({ status: 'revoked' }))).toThrow()
    expect(() => competenceKeyRegistryEntrySchema.parse(makeKeyEntry({
      status: 'active',
      revokedAtMs: BASE_TS,
    }))).toThrow()
  })

  test('projectPublicCompetenceVerification outputs strict allowlist-only zero-PII projection', () => {
    const verified = projectPublicCompetenceVerification(makeVerificationInput())
    expect(verified.verified).toBe(true)
    expect(verified.status).toBe('verified')
    expect(verified.reissuanceRequired).toBe(false)

    const allowedSet = new Set<string>(PUBLIC_COMPETENCE_VERIFICATION_ALLOWED_KEYS)
    for (const key of Object.keys(verified)) {
      expect(allowedSet.has(key)).toBe(true)
    }

    const serialized = JSON.stringify(verified)
    expect(serialized).not.toContain('open-docs.example.org')
    expect(serialized).not.toContain('owner_opaque')
    expect(serialized).not.toContain('github.com')
    expect(serialized).not.toContain('rubric')

    // Rotated verify_only key still verifies previously issued credentials
    const rotatedVerified = projectPublicCompetenceVerification(makeVerificationInput({
      keyRegistry: [makeKeyEntry({ status: 'verify_only', rotatedAtMs: BASE_TS - 10_000 })],
    }))
    expect(rotatedVerified.verified).toBe(true)
    expect(rotatedVerified.status).toBe('verified')
  })

  test('live authority fail-closed: ownerDeleted, revoked/retired key, bad sig, expiry, Phase E, non-resurrection & canonical withdrawal', () => {
    // 1. Owner deletion tombstone fails closed with zero claim disclosure
    const deleted = projectPublicCompetenceVerification(makeVerificationInput({
      liveAuthority: { ...makeVerificationInput().liveAuthority, ownerDeleted: true },
    }))
    expect(deleted.verified).toBe(false)
    expect(deleted.status).toBe('unavailable')
    expect(deleted.reason).toBe('owner_deleted')
    expect(deleted.reissuanceRequired).toBe(true)
    expect('capabilityLabel' in deleted).toBe(false)
    expect('milestoneTitle' in deleted).toBe(false)

    // 2. Revoked & retired keys fail closed; duplicate keyIds fail validation
    const revokedKey = projectPublicCompetenceVerification(makeVerificationInput({
      keyRegistry: [makeKeyEntry({ status: 'revoked', revokedAtMs: BASE_TS - 100 })],
    }))
    expect(revokedKey).toMatchObject({ verified: false, status: 'revoked', reason: 'signing_key_revoked', reissuanceRequired: true })

    const retiredKey = projectPublicCompetenceVerification(makeVerificationInput({
      keyRegistry: [makeKeyEntry({ status: 'retired', retiredAtMs: BASE_TS - 100 })],
    }))
    expect(retiredKey).toMatchObject({ verified: false, status: 'unavailable', reason: 'signing_key_retired', reissuanceRequired: true })

    expect(() => projectPublicCompetenceVerification(makeVerificationInput({
      keyRegistry: [
        makeKeyEntry({ status: 'active' }),
        makeKeyEntry({ status: 'revoked', revokedAtMs: BASE_TS - 100 }),
      ],
    }))).toThrow()

    // 3. Invalid signature fails closed
    const badSig = projectPublicCompetenceVerification(makeVerificationInput({ signatureVerified: false }))
    expect(badSig).toMatchObject({ verified: false, status: 'invalid', reason: 'invalid_signature' })

    // 4. Exact expiry boundary (nowMs >= expiresAt fails; expiresAt - 1 passes)
    const claim = makeCompetenceClaim()
    expect(projectPublicCompetenceVerification(makeVerificationInput({
      nowMs: claim.expiresAt - 1,
    })).verified).toBe(true)
    expect(projectPublicCompetenceVerification(makeVerificationInput({
      nowMs: claim.expiresAt,
    }))).toMatchObject({ verified: false, status: 'expired', reason: 'credential_expired', reissuanceRequired: true })

    // 5. Permanent non-resurrection: previously revoked/withdrawn NEVER auto-resurrects even after evidence replacement
    const nonResurrect = projectPublicCompetenceVerification(makeVerificationInput({
      liveAuthority: {
        ownerDeleted: false,
        credentialRevoked: false,
        previouslyRevokedOrWithdrawn: true,
        phaseELadderReady: true,
        allPrerequisitesRetained: true,
        backingSourceUrls: ['https://clean-replacement.example.org/new-source'],
      },
      withdrawnCanonicalUrls: [],
    }))
    expect(nonResurrect).toMatchObject({
      verified: false,
      status: 'revoked',
      reason: 'prior_revocation_requires_reissuance',
      reissuanceRequired: true,
    })

    // 6. Phase E ladder readiness drop, missing key, credential revocation, not-yet-valid, missing backing sources & held-out #20 fail closed
    const ladderNotReady = projectPublicCompetenceVerification(makeVerificationInput({
      liveAuthority: { ...makeVerificationInput().liveAuthority, phaseELadderReady: false },
    }))
    expect(ladderNotReady).toMatchObject({ verified: false, status: 'unavailable', reason: 'phase_e_ladder_not_ready' })

    expect(projectPublicCompetenceVerification(makeVerificationInput({
      liveAuthority: { ...makeVerificationInput().liveAuthority, allPrerequisitesRetained: false },
    }))).toMatchObject({ verified: false, status: 'unavailable', reason: 'phase_e_ladder_not_ready' })

    expect(projectPublicCompetenceVerification(makeVerificationInput({
      keyRegistry: [],
    }))).toMatchObject({ verified: false, status: 'invalid', reason: 'unknown_signing_key' })

    expect(projectPublicCompetenceVerification(makeVerificationInput({
      liveAuthority: { ...makeVerificationInput().liveAuthority, credentialRevoked: true },
    }))).toMatchObject({ verified: false, status: 'revoked', reason: 'credential_revoked', reissuanceRequired: true })

    expect(projectPublicCompetenceVerification(makeVerificationInput({
      nowMs: claim.issuedAt - 1,
    }))).toMatchObject({ verified: false, status: 'invalid', reason: 'credential_not_yet_valid', reissuanceRequired: false })

    expect(projectPublicCompetenceVerification(makeVerificationInput({
      liveAuthority: { ...makeVerificationInput().liveAuthority, backingSourceUrls: [] },
    }))).toMatchObject({ verified: false, status: 'unavailable', reason: 'missing_backing_sources' })

    expect(projectPublicCompetenceVerification(makeVerificationInput({
      claim: makeCompetenceClaim({ capabilityLabel: 'Symbolic Proof ∀x ∈ ℝ, x² ≥ 0' }),
      heldOutTexts: ['∀x ∈ ℝ, x² ≥ 0'],
    }))).toMatchObject({ verified: false, status: 'unavailable', reason: 'standard_20_violation' })

    expect(Object.isFrozen(deleted)).toBe(true)

    // 7. Live canonical withdrawal matching across all URL normalization variants
    const withdrawalVariants = [
      'HTTPS://OPEN-DOCS.EXAMPLE.ORG/systems/consistent-hashing',
      'https://open-docs.example.org:443/systems/consistent-hashing',
      'https://open-docs.example.org/systems/consistent-hashing///',
      'https://open-docs.example.org/systems/caching?v=2&lang=en',
      'https://open-docs.example.org/systems/caching', // queryless tombstone suppresses ?lang=en&v=2
      'https://open-docs.example.org/systems/consistent-hashing#anchor-section',
    ]
    for (const withdrawnUrl of withdrawalVariants) {
      const res = projectPublicCompetenceVerification(makeVerificationInput({
        withdrawnCanonicalUrls: [withdrawnUrl],
      }))
      expect(res).toMatchObject({
        verified: false,
        status: 'revoked',
        reason: 'backing_source_withdrawn',
        reissuanceRequired: true,
      })
    }

    // Query-specific tombstone does NOT falsely suppress a different query page
    const index = buildWithdrawnCanonicalUrlIndex(['https://open-docs.example.org/systems/caching?lang=en&v=1'])
    expect(isCanonicalSourceUrlWithdrawn('https://open-docs.example.org/systems/caching?lang=en&v=2', index)).toBe(false)
    expect(countWithdrawnCanonicalUrls(
      ['https://open-docs.example.org/systems/caching?v=1&lang=en'],
      ['https://open-docs.example.org:443/systems/caching/?lang=en&v=1#top'],
    )).toBe(1)
  })
})
