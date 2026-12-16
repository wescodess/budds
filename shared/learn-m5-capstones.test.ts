import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, test } from 'vitest'
import { normalizeMicroLabCanonicalUrl } from './learn-m4-microlabs'
import { serializeCanonicalPhaseFJson } from './learn-m4-phase-f-planner'
import {
  CAPSTONE_DELIVERABLE_KINDS,
  CAPSTONE_LIFECYCLE_STATES,
  CAPSTONE_LIMITS,
  CAPSTONE_PHASE_E_MASTERY_RUNGS,
  COMPETENCE_CERTIFICATE_SCHEMA_VERSION,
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
  canonicalizeCompetenceClaim,
  canonicalizeCompetencePayload,
  capstoneDeliverableAttachmentSchema,
  capstoneLocalLabSummarySchema,
  capstoneSealedDefenseVerdictSchema,
  competenceSigningKeyRegistryEntrySchema,
  computeCompetencePayloadDigest,
  computeEvidenceCommitmentDigest,
  countWithdrawnCanonicalUrls,
  detectCapstoneStandard20Violation,
  detectPublicLabelPrivacyViolation,
  evaluateCapstoneAwardEligibility,
  evaluateCompetenceKeyStatus,
  generateCompetenceSigningKeyPair,
  isAppliedCapstonesEnabled,
  isBridgeLocalVerificationEnabled,
  isCanonicalSourceUrlWithdrawn,
  isVerifiableCompetenceLinksEnabled,
  normalizeCanonicalSourceUrl,
  projectPublicCompetenceVerification,
  recordLocalCapstoneOutcome,
  signCompetenceCertificate,
  signedCompetenceEnvelopeSchema,
  validateCapstoneStateTransition,
  verifiableCompetenceClaimSchema,
  verifyCompetenceCertificate,
  type ApprovedCompetenceLabels,
  type CanonicalCompetenceSigningPayload,
  type CapstoneAwardEligibilityInput,
  type CapstoneDeliverableAttachment,
  type CapstoneLifecycleState,
  type CapstoneLocalLabSummary,
  type CapstoneSealedDefenseVerdict,
  type CompetenceLiveAuthority,
  type CompetenceSigningKeyRegistryEntry,
  type GeneratedCompetenceSigningKeyPair,
  type SignedCompetenceEnvelope,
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
const SAMPLE_DELIVERABLE_SHA256 = '6b86b273ff34fce19d6b804eff5a3f5747ada4eaa22f1d49c01e52ddb7875b4b'
const SAMPLE_RUBRIC_COMMIT_SHA256 = 'd4735e3a265e16eee03f59718b9b5d03019c07d8b6c51f90da3a666eec13ab35'
const SAMPLE_BRIDGE_SIG = 'sig_AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-abcd'
const SAMPLE_CRED_REF = 'cred_9f8a7b6c5d4e3f2a1b0c9d8e7f6a5b4c'
const SAMPLE_KEY_ID = 'budds-comp-k1-2026'

const APPROVED_LABELS: ApprovedCompetenceLabels = {
  capabilityLabel: 'Consistent Hashing & Cache Invalidation',
  milestoneTitle: 'Distributed Storage Milestone',
}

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
    deliverableSha256: SAMPLE_DELIVERABLE_SHA256,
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

function makeSealedDefense(
  overrides: Partial<CapstoneSealedDefenseVerdict> = {},
): CapstoneSealedDefenseVerdict {
  return {
    submissionId: 'sub-defense-901',
    defenseAttemptId: 'att-defense-901',
    caseId: 'srv_case_defense_901',
    ownerKey: 'learner-fixture-01',
    capstoneId: 'cap-distributed-cache-01',
    objectiveId: 'obj-cache-invalidation',
    artifactRevisionId: SAMPLE_COMMIT_SHA,
    deliverableSha256: SAMPLE_DELIVERABLE_SHA256,
    assessmentRevision: 2,
    rubricCommitHash: SAMPLE_RUBRIC_COMMIT_SHA256,
    sealedAt: BASE_TS - 90_000,
    independentUnassisted: true,
    passed: true,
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
    ...overrides,
  }
}

function makeAwardEligibilityInput(
  overrides: Partial<CapstoneAwardEligibilityInput> = {},
): CapstoneAwardEligibilityInput {
  return {
    currentState: 'defense_scored',
    evaluatedAt: BASE_TS,
    phaseEMasteryState: 'retained',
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
    sealedDefense: makeSealedDefense(),
    capabilityLabel: APPROVED_LABELS.capabilityLabel,
    milestoneTitle: APPROVED_LABELS.milestoneTitle,
    withdrawalAuthority: {
      status: 'complete',
      withdrawnCanonicalUrls: [],
    },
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
    keyId: SAMPLE_KEY_ID,
    capabilityLabel: APPROVED_LABELS.capabilityLabel,
    milestoneTitle: APPROVED_LABELS.milestoneTitle,
    awardedAt: BASE_TS - 120_000,
    issuedAt: BASE_TS - 60_000,
    expiresAt: BASE_TS + 86_400_000 * 180,
    policyVersion: LEARN_M5_CAPSTONE_CONTRACT_VERSION,
    evidenceCommitmentDigest: SAMPLE_EVIDENCE_SHA256,
    ...overrides,
  }
}

function makeKeyEntry(
  kp: GeneratedCompetenceSigningKeyPair,
  overrides: Partial<CompetenceSigningKeyRegistryEntry> = {},
): CompetenceSigningKeyRegistryEntry {
  return {
    keyId: SAMPLE_KEY_ID,
    algorithm: 'Ed25519',
    status: 'active',
    publicKeySpkiBase64Url: kp.publicKeySpkiBase64Url,
    activatedAtMs: BASE_TS - 86_400_000 * 30,
    ...overrides,
  }
}

function makeLiveAuthority(
  kp: GeneratedCompetenceSigningKeyPair,
  overrides: Partial<CompetenceLiveAuthority> = {},
): CompetenceLiveAuthority {
  return {
    keyRegistry: [makeKeyEntry(kp)],
    withdrawalAuthority: {
      status: 'complete',
      withdrawnCanonicalUrls: [],
    },
    nowMs: BASE_TS,
    ownerDeleted: false,
    revocationState: 'active',
    previouslyRevokedOrWithdrawn: false,
    phaseELadderReady: true,
    allPrerequisitesRetained: true,
    backingSourceUrls: [
      'https://open-docs.example.org/systems/consistent-hashing',
      'https://open-docs.example.org/systems/caching?lang=en&v=2',
    ],
    approvedLabels: APPROVED_LABELS,
    ...overrides,
  }
}

/** Signs a raw claim directly via Web Crypto without schema label/PII filtering (for defense-in-depth verifier tests). */
async function rawSignClaimForAdversarialTest(
  claim: Record<string, unknown>,
  keyId: string,
  privateKey: CryptoKey,
): Promise<SignedCompetenceEnvelope> {
  const canonical = serializeCanonicalPhaseFJson(claim)
  const payloadSha256 = createHash('sha256').update(canonical, 'utf8').digest('hex')
  const sigBuffer = await globalThis.crypto.subtle.sign('Ed25519', privateKey, new TextEncoder().encode(canonical))
  const signatureBase64Url = Buffer.from(sigBuffer).toString('base64url')
  return {
    schemaVersion: COMPETENCE_LINK_SCHEMA_VERSION,
    keyId,
    algorithm: 'Ed25519',
    claim: claim as VerifiableCompetenceClaim,
    payloadSha256,
    signatureBase64Url,
  }
}

function flipBase64UrlChar(encoded: string): string {
  const replacement = encoded.startsWith('A') ? 'B' : 'A'
  return `${replacement}${encoded.slice(1)}`
}

describe('M5-01A module purity, parity & default-off capability gate', () => {
  test('source module is 100% module-load-pure with zero Convex/Nitro/Vue/DOM/Node/Math.random usage and no signatureVerified bypass', () => {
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
      /\bsignatureVerified\b/u,
    ]
    for (const pattern of forbiddenPatterns) {
      expect(source).not.toMatch(pattern)
    }
    const lineCount = source.split('\n').length
    expect(lineCount).toBeLessThanOrEqual(1_500)
    expect(COMPETENCE_LINK_SCHEMA_VERSION).toBe('budds.competence.v1')
    expect(COMPETENCE_CERTIFICATE_SCHEMA_VERSION).toBe('budds.competence.v1')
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

describe('Pillar 1 — Applied Capstones deliverables, budds-bridge & Phase C sealed defense bindings', () => {
  test('accepts all 5 deliverable kinds with valid HTTPS URLs, immutable revision pins & deliverableSha256', () => {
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

  test('rejects unsafe URLs, credentials, missing github commit pin, zero deliverable digest, extra keys, and #20 leakage', () => {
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
    expect(() => capstoneDeliverableAttachmentSchema.parse(makeDeliverable({ deliverableSha256: '0'.repeat(64) }))).toThrow()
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

    expect(() => capstoneLocalLabSummarySchema.parse(makeLocalLabSummary({ passedCount: 0, failedCount: 0 }))).toThrow()
    expect(() => capstoneLocalLabSummarySchema.parse(makeLocalLabSummary({ approvedTestManifestDigest: '0'.repeat(64) }))).toThrow()
    expect(() => capstoneLocalLabSummarySchema.parse(makeLocalLabSummary({ signedAtMs: BASE_TS - 30_000, executedAtMs: BASE_TS - 20_000 }))).toThrow()
    expect(() => capstoneLocalLabSummarySchema.parse(makeLocalLabSummary({ expiresAtMs: BASE_TS - 10_000 }))).toThrow()
    expect(() => capstoneLocalLabSummarySchema.parse(makeLocalLabSummary({ expiresAtMs: BASE_TS - 10_000 + CAPSTONE_LIMITS.maxLocalReceiptAgeMs + 1 }))).toThrow()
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

    const exactExpiry = recordLocalCapstoneOutcome({ ...baseInput, nowMs: baseInput.localLabSummary.expiresAtMs })
    expect(exactExpiry.accepted).toBe(false)
    expect(exactExpiry.awardsMastery).toBe(false)
    expect(exactExpiry.reason).toBe('receipt_expired')

    const beforeExpiry = recordLocalCapstoneOutcome({ ...baseInput, nowMs: baseInput.localLabSummary.expiresAtMs - 1 })
    expect(beforeExpiry.accepted).toBe(true)
    expect(beforeExpiry.awardsMastery).toBe(false)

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

  test('capstoneSealedDefenseVerdictSchema rejects unsealed, assisted, missing-binding, or invalid-rubric-hash verdicts', () => {
    expect(() => capstoneSealedDefenseVerdictSchema.parse(makeSealedDefense())).not.toThrow()

    const invalidCases: Array<Record<string, unknown>> = [
      { sealedAt: undefined },
      { sealedAt: 0 },
      { sealedAt: -100 },
      { rubricCommitHash: undefined },
      { rubricCommitHash: 'not-a-sha256' },
      { rubricCommitHash: '0'.repeat(64) },
      { independentUnassisted: false },
      { independentUnassisted: undefined },
      { passed: undefined },
      { defenseAttemptId: undefined },
      { ownerKey: undefined },
      { capstoneId: undefined },
      { objectiveId: undefined },
      { artifactRevisionId: undefined },
      { deliverableSha256: undefined },
      { deliverableSha256: '0'.repeat(64) },
    ]
    for (const override of invalidCases) {
      expect(() => capstoneSealedDefenseVerdictSchema.parse({ ...makeSealedDefense(), ...override })).toThrow()
    }
  })

  test('evaluateCapstoneAwardEligibility enforces Phase C bindings, sealedAt <= evaluatedAt, passed, Phase E retained, mandatory withdrawalAuthority & #20', () => {
    // Exact passing threshold (80%) and sealedAt === evaluatedAt passes
    const passing = evaluateCapstoneAwardEligibility(makeAwardEligibilityInput({
      sealedDefense: makeSealedDefense({ scorePercent: 80, sealedAt: BASE_TS }),
    }))
    expect(passing.eligible).toBe(true)
    expect(passing.nextState).toBe('capstone_awarded')
    expect(passing.blockingReasons).toEqual([])

    // Exact failing threshold (79%)
    const belowThreshold = evaluateCapstoneAwardEligibility(makeAwardEligibilityInput({
      sealedDefense: makeSealedDefense({ scorePercent: 79 }),
    }))
    expect(belowThreshold.eligible).toBe(false)
    expect(belowThreshold.nextState).toBe('defense_scored')
    expect(belowThreshold.blockingReasons).toContain('defense_score_below_threshold')

    // Phase C binding mismatches & sealedAt > evaluatedAt & passed === false all fail closed
    const bindingMismatches: Array<[Partial<CapstoneSealedDefenseVerdict>, string]> = [
      [{ ownerKey: 'learner-fixture-02' }, 'defense_owner_mismatch'],
      [{ capstoneId: 'cap-other-capstone-99' }, 'defense_capstone_mismatch'],
      [{ objectiveId: 'obj-other-objective-99' }, 'defense_objective_mismatch'],
      [{ artifactRevisionId: 'b'.repeat(40) }, 'defense_artifact_revision_mismatch'],
      [{ deliverableSha256: SAMPLE_SHA256 }, 'defense_deliverable_digest_mismatch'],
      [{ sealedAt: BASE_TS + 1 }, 'defense_not_sealed_before_evaluation'],
      [{ passed: false }, 'defense_not_passed'],
    ]
    for (const [override, expectedReason] of bindingMismatches) {
      const res = evaluateCapstoneAwardEligibility(makeAwardEligibilityInput({
        sealedDefense: makeSealedDefense(override),
      }))
      expect(res.eligible).toBe(false)
      expect(res.nextState).toBe('defense_scored')
      expect(res.blockingReasons).toContain(expectedReason)
    }

    // Every non-retained Phase E mastery state (top-level and prerequisite rungs) is rejected
    for (const rung of ['unseen', 'practising', 'independent', 'needs_review'] as const) {
      const topLevelRes = evaluateCapstoneAwardEligibility(makeAwardEligibilityInput({
        phaseEMasteryState: rung,
      }))
      expect(topLevelRes.eligible).toBe(false)
      expect(topLevelRes.blockingReasons).toContain('phase_e_mastery_not_retained')

      const prereqRes = evaluateCapstoneAwardEligibility(makeAwardEligibilityInput({
        milestonePrerequisites: [
          { objectiveId: 'obj-hash-rings', rung, liveReadiness: true, evidenceAvailability: 'available' },
        ],
      }))
      expect(prereqRes.eligible).toBe(false)
      expect(prereqRes.blockingReasons).toContain('prerequisite_not_retained')
    }

    // Mandatory live withdrawal authority: missing throws; unavailable & incomplete fail closed
    expect(() => evaluateCapstoneAwardEligibility({
      ...makeAwardEligibilityInput(),
      withdrawalAuthority: undefined as unknown as CapstoneAwardEligibilityInput['withdrawalAuthority'],
    })).toThrow()

    for (const status of ['unavailable', 'incomplete'] as const) {
      const res = evaluateCapstoneAwardEligibility(makeAwardEligibilityInput({
        withdrawalAuthority: { status, reason: `Withdrawal ledger ${status}` },
      }))
      expect(res.eligible).toBe(false)
      expect(res.blockingReasons).toContain('withdrawal_authority_unavailable')
    }

    // Canonical withdrawal of a backing source (mixed case + :443 + hash fragment)
    const withdrawn = evaluateCapstoneAwardEligibility(makeAwardEligibilityInput({
      withdrawalAuthority: {
        status: 'complete',
        withdrawnCanonicalUrls: ['HTTPS://OPEN-DOCS.EXAMPLE.ORG:443/systems/consistent-hashing#intro'],
      },
    }))
    expect(withdrawn.eligible).toBe(false)
    expect(withdrawn.withdrawnSourceCount).toBe(1)
    expect(withdrawn.blockingReasons).toContain('backing_source_withdrawn')

    // Assisted defense, non-authoritative, non-T0, invalid evidence chain fail closed
    const assisted = evaluateCapstoneAwardEligibility(makeAwardEligibilityInput({
      sealedDefense: makeSealedDefense({
        assistanceState: 'assisted',
        authoritative: false,
        provenanceTier: 'T2',
        t0EvidenceChainValid: false,
        allEssentialCriteriaMet: false,
      }),
    }))
    expect(assisted.eligible).toBe(false)
    expect(assisted.blockingReasons).toEqual(expect.arrayContaining([
      'defense_not_authoritative',
      'defense_not_unassisted',
      'defense_essential_criteria_unmet',
      'defense_t0_evidence_chain_invalid',
    ]))

    // PII/URL in labels and Standard #20 single-symbol held-out prompt fail closed
    const piiLabel = evaluateCapstoneAwardEligibility(makeAwardEligibilityInput({
      capabilityLabel: 'Contact learner@example.com for cache review',
    }))
    expect(piiLabel.eligible).toBe(false)
    expect(piiLabel.blockingReasons).toContain('label_privacy_violation')

    const leakedSingleSymbol = evaluateCapstoneAwardEligibility(makeAwardEligibilityInput({
      learnerFacingTexts: { notes: 'Proof uses ∀ quantifier directly.' },
      heldOutTexts: ['∀'],
    }))
    expect(leakedSingleSymbol.eligible).toBe(false)
    expect(leakedSingleSymbol.blockingReasons).toContain('standard_20_violation')
  })
})

describe('Learn Standard #20 structural isolation & public label privacy scanner', () => {
  test('accepts clean learner/public capstone payloads and legitimate engineering labels', () => {
    const cleanPayload = {
      title: 'Distributed Raft Consensus Implementation',
      summary: 'Demonstrates leader election, log replication, and snapshot compaction under network partitions.',
      notes: 'Architecture diagram compares heartbeat intervals against election timeouts.',
    }
    expect(detectCapstoneStandard20Violation(cleanPayload)).toEqual([])
    expect(() => assertCapstoneStandard20Clean(cleanPayload)).not.toThrow()

    const cleanLabels = [
      'Consistent Hashing & Cache Invalidation',
      'Node.js / TypeScript Concurrency & Event Loop',
      'HTTP/2 Multiplexing & TLS 1.3 Handshakes',
      'C++ std::vector & Allocator Invariants',
      'Distributed Systems Milestone v2.1.0',
      '分布式缓存与一致性哈希 🚀',
    ]
    for (const label of cleanLabels) {
      expect(detectPublicLabelPrivacyViolation(label)).toBeNull()
    }
  })

  test('detects forbidden keys, embedded JSON, obfuscations, CJK, multi- & single-symbol held-out prompts & split concatenations', () => {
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
    expect(detectCapstoneStandard20Violation({ a: '项目评分', b: '标准实现' }).length).toBeGreaterThan(0)

    // Multi-symbol & single-symbol held-out prompts (e.g. '∀', '∑', '★') are NOT discarded
    expect(detectCapstoneStandard20Violation({ diagram: 'Steps: ▲◆●→★' }, { heldOutTexts: ['▲◆●→★'] })[0]?.kind).toBe('forbidden_held_out_match')
    expect(detectCapstoneStandard20Violation({ first: '▲◆●', second: '→★' }, { heldOutTexts: ['▲◆●→★'] })[0]?.kind).toBe('forbidden_held_out_match')
    for (const singleSymbol of ['∀', '∑', '★']) {
      const violations = detectCapstoneStandard20Violation(
        { note: `Quantifier ${singleSymbol} appears here` },
        { heldOutTexts: [singleSymbol] },
      )
      expect(violations.length).toBeGreaterThan(0)
      expect(violations[0]?.kind).toBe('forbidden_held_out_match')
    }
    // Whitespace-only / empty heldOutTexts are safely ignored
    expect(detectCapstoneStandard20Violation({ note: 'Clean engineering note' }, { heldOutTexts: ['', '   ', '\u200B'] })).toEqual([])

    // Circular reference & max depth fail closed
    const circular: Record<string, unknown> = { label: 'ok' }
    circular.self = circular
    expect(detectCapstoneStandard20Violation(circular).some(v => v.kind === 'circular_reference')).toBe(true)

    let deep: Record<string, unknown> = { leaf: 'ok' }
    for (let i = 0; i < 30; i++) deep = { child: deep }
    expect(detectCapstoneStandard20Violation(deep).some(v => v.kind === 'max_depth_exceeded')).toBe(true)

    expect(() => assertCapstoneStandard20Clean({ text: 'Model solution: return 42' })).toThrow(LearnInputValidationError)
  })

  test('detectPublicLabelPrivacyViolation rejects emails, IPv4, IPv6, URLs, mailto, and domain paths', () => {
    expect(detectPublicLabelPrivacyViolation('Contact alice@example.com')).toBe('email_address')
    expect(detectPublicLabelPrivacyViolation('Reach bob.smith+1@sub.domain.org')).toBe('email_address')
    expect(detectPublicLabelPrivacyViolation('See https://github.com/alice/repo')).toBe('url_or_domain')
    expect(detectPublicLabelPrivacyViolation('See http://example.org/test')).toBe('url_or_domain')
    expect(detectPublicLabelPrivacyViolation('Mail mailto:support')).toBe('url_or_domain')
    expect(detectPublicLabelPrivacyViolation('Repo github.com/alice/cache')).toBe('url_or_domain')
    expect(detectPublicLabelPrivacyViolation('Portal www.budds.app')).toBe('url_or_domain')
    expect(detectPublicLabelPrivacyViolation('Host 192.168.1.42 cluster')).toBe('ipv4_address')
    expect(detectPublicLabelPrivacyViolation('Host 203.0.113.10:8080 node')).toBe('ipv4_address')
    expect(detectPublicLabelPrivacyViolation('Node 2001:db8::1 routing')).toBe('ipv6_address')
    expect(detectPublicLabelPrivacyViolation('Node [2001:db8:85a3::8a2e:370:7334]:443')).toBe('ipv6_address')
    expect(detectPublicLabelPrivacyViolation('Loopback ::1 interface')).toBe('ipv6_address')
    expect(detectPublicLabelPrivacyViolation('Link-local fe80::1%eth0')).toBe('ipv6_address')
  })
})

describe('Pillar 2 — Real Web Crypto Ed25519 Signing, budds.competence.v1 Envelopes & Fail-Closed Precedence', () => {
  test('canonicalizeCompetenceClaim is deterministic across key orderings and matches node:crypto SHA-256', () => {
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

    const canonicalA = canonicalizeCompetenceClaim(claimA)
    const canonicalB = canonicalizeCompetencePayload(claimB)
    expect(canonicalA).toBe(canonicalB)

    const expectedSha = createHash('sha256').update(canonicalA, 'utf8').digest('hex')
    expect(computeCompetencePayloadDigest(claimA)).toBe(expectedSha)

    const unicodeClaim = makeCompetenceClaim({
      capabilityLabel: '分布式缓存与一致性哈希 🚀',
      milestoneTitle: 'システム設計マイルストーン — Distributed Systems Architecture & Verification',
    })
    const unicodeCanonical = canonicalizeCompetenceClaim(unicodeClaim)
    expect(computeCompetencePayloadDigest(unicodeClaim)).toBe(
      createHash('sha256').update(unicodeCanonical, 'utf8').digest('hex'),
    )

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
  })

  test('verifiableCompetenceClaimSchema and signCompetenceCertificate reject PII, emails, IPs, URLs, #20 & mismatched labels', async () => {
    const kp = await generateCompetenceSigningKeyPair()
    for (const schema of [verifiableCompetenceClaimSchema, canonicalCompetenceSigningPayloadSchema]) {
      expect(() => schema.parse({ ...makeCompetenceClaim(), email: 'learner@example.com' })).toThrow()
      expect(() => schema.parse({ ...makeCompetenceClaim(), accountId: 'user_123' })).toThrow()
      expect(() => schema.parse({ ...makeCompetenceClaim(), artifactUrl: 'https://github.com/a/b' })).toThrow()
      expect(() => schema.parse(makeCompetenceClaim({ credentialRef: 'cred_user@example.com_123456' }))).toThrow()
      expect(() => schema.parse(makeCompetenceClaim({ issuedAt: BASE_TS - 200_000, awardedAt: BASE_TS - 100_000 }))).toThrow()
      expect(() => schema.parse(makeCompetenceClaim({ expiresAt: BASE_TS - 60_000 }))).toThrow()
      expect(() => schema.parse(makeCompetenceClaim({ evidenceCommitmentDigest: '0'.repeat(64) }))).toThrow()
      expect(() => schema.parse(makeCompetenceClaim({ capabilityLabel: 'Includes grading rubric' }))).toThrow()
      expect(() => schema.parse(makeCompetenceClaim({ capabilityLabel: 'Contact alice@example.com' }))).toThrow()
      expect(() => schema.parse(makeCompetenceClaim({ capabilityLabel: 'See https://evil.example/a' }))).toThrow()
      expect(() => schema.parse(makeCompetenceClaim({ capabilityLabel: 'Server 192.168.1.5' }))).toThrow()
      expect(() => schema.parse(makeCompetenceClaim({ milestoneTitle: 'Host 2001:db8::1 Lab' }))).toThrow()
      expect(() => schema.parse(makeCompetenceClaim({ milestoneTitle: 'See mailto:user@example.com' }))).toThrow()
      expect(() => schema.parse(makeCompetenceClaim({ milestoneTitle: 'Repo github.com/alice/cache' }))).toThrow()
    }

    // signCompetenceCertificate enforces keyId match, approvedLabels match, and heldOutTexts
    await expect(signCompetenceCertificate(makeCompetenceClaim(), {
      keyId: 'budds-comp-k2-2026',
      privateKey: kp.privateKey,
    })).rejects.toThrow(LearnInputValidationError)

    await expect(signCompetenceCertificate(makeCompetenceClaim(), {
      keyId: SAMPLE_KEY_ID,
      privateKey: kp.privateKey,
      approvedLabels: { capabilityLabel: 'Different Approved Capability', milestoneTitle: APPROVED_LABELS.milestoneTitle },
    })).rejects.toThrow(LearnInputValidationError)

    await expect(signCompetenceCertificate(
      makeCompetenceClaim({ capabilityLabel: 'Symbolic Proof ★' }),
      { keyId: SAMPLE_KEY_ID, privateKey: kp.privateKey, heldOutTexts: ['★'] },
    )).rejects.toThrow(LearnInputValidationError)
  })

  test('Ed25519 sign & verify round-trips cleanly via SPKI base64url, JWK, CryptoKey, and retired historical keys', async () => {
    const kp = await generateCompetenceSigningKeyPair()
    const claim = makeCompetenceClaim()
    const envelope = await signCompetenceCertificate(claim, {
      keyId: SAMPLE_KEY_ID,
      privateKey: kp.privateKey,
      approvedLabels: APPROVED_LABELS,
    })

    expect(envelope.schemaVersion).toBe('budds.competence.v1')
    expect(envelope.algorithm).toBe('Ed25519')
    expect(envelope.keyId).toBe(SAMPLE_KEY_ID)
    expect(envelope.payloadSha256).toBe(computeCompetencePayloadDigest(claim))
    expect(() => signedCompetenceEnvelopeSchema.parse(envelope)).not.toThrow()

    // 1. Verify using SPKI base64url registry entry + allowlist check
    const verifiedSpki = await verifyCompetenceCertificate(envelope, makeLiveAuthority(kp))
    expect(verifiedSpki.verified).toBe(true)
    expect(verifiedSpki.status).toBe('verified')
    expect(verifiedSpki.reason).toBe('verified')
    expect(verifiedSpki.reissuanceRequired).toBe(false)
    expect(verifiedSpki.schemaVersion).toBe('budds.competence.v1')

    const allowedSet = new Set<string>(PUBLIC_COMPETENCE_VERIFICATION_ALLOWED_KEYS)
    for (const key of Object.keys(verifiedSpki)) {
      expect(allowedSet.has(key)).toBe(true)
    }
    const serialized = JSON.stringify(verifiedSpki)
    expect(serialized).not.toContain('open-docs.example.org')
    expect(serialized).not.toContain('learner-fixture')
    expect(serialized).not.toContain('github.com')
    expect(serialized).not.toContain('rubric')

    // 2. Verify using JWK-only public key entry via projectPublicCompetenceVerification
    const verifiedJwk = await projectPublicCompetenceVerification({
      envelope,
      liveAuthority: makeLiveAuthority(kp, {
        keyRegistry: [{
          keyId: SAMPLE_KEY_ID,
          algorithm: 'Ed25519',
          status: 'active',
          publicKeyJwk: kp.publicKeyJwk,
        }],
      }),
    })
    expect(verifiedJwk.verified).toBe(true)
    expect(verifiedJwk.status).toBe('verified')

    // 3. Verify using CryptoKey directly
    const verifiedCryptoKey = await verifyCompetenceCertificate(envelope, makeLiveAuthority(kp, {
      keyRegistry: [{
        keyId: SAMPLE_KEY_ID,
        algorithm: 'Ed25519',
        status: 'active',
        publicKey: kp.publicKey,
      }],
    }))
    expect(verifiedCryptoKey.verified).toBe(true)

    // 4. Retired-but-unrevoked historical key: valid ONLY when issued on or before retiredAtMs!
    expect(evaluateCompetenceKeyStatus(makeKeyEntry(kp, {
      status: 'retired',
      retiredAtMs: BASE_TS - 1_000,
    }))).toMatchObject({
      canSign: false,
      canVerify: true,
      reason: 'retired_verify_only_key',
    })
    const verifiedRetiredAtBoundary = await verifyCompetenceCertificate(envelope, makeLiveAuthority(kp, {
      keyRegistry: [makeKeyEntry(kp, { status: 'retired', retiredAtMs: envelope.claim.issuedAt })],
    }))
    expect(verifiedRetiredAtBoundary.verified).toBe(true)
    expect(verifiedRetiredAtBoundary.status).toBe('verified')
    expect(verifiedRetiredAtBoundary.reason).toBe('verified')

    const rejectedPostRetirement = await verifyCompetenceCertificate(envelope, makeLiveAuthority(kp, {
      keyRegistry: [makeKeyEntry(kp, { status: 'retired', retiredAtMs: envelope.claim.issuedAt - 1 })],
    }))
    expect(rejectedPostRetirement).toMatchObject({
      verified: false,
      status: 'invalid',
      reason: 'key_retired_for_issuance',
      reissuanceRequired: true,
    })

    const rejectedPreActivation = await verifyCompetenceCertificate(envelope, makeLiveAuthority(kp, {
      keyRegistry: [makeKeyEntry(kp, { status: 'active', activatedAtMs: envelope.claim.issuedAt + 1 })],
    }))
    expect(rejectedPreActivation).toMatchObject({
      verified: false,
      status: 'invalid',
      reason: 'invalid_claim',
      reissuanceRequired: true,
    })

    // Key registry schema rejects retired without retiredAtMs, revoked without revokedAtMs, active with revokedAtMs, missing public key material, and private JWK `d`
    expect(() => competenceSigningKeyRegistryEntrySchema.parse(makeKeyEntry(kp, { status: 'retired' }))).toThrow()
    expect(() => competenceSigningKeyRegistryEntrySchema.parse(makeKeyEntry(kp, { status: 'revoked' }))).toThrow()
    expect(() => competenceSigningKeyRegistryEntrySchema.parse(makeKeyEntry(kp, { status: 'active', revokedAtMs: BASE_TS }))).toThrow()
    expect(() => competenceSigningKeyRegistryEntrySchema.parse({ keyId: SAMPLE_KEY_ID, algorithm: 'Ed25519', status: 'active' })).toThrow()
    expect(() => competenceSigningKeyRegistryEntrySchema.parse({
      keyId: SAMPLE_KEY_ID,
      algorithm: 'Ed25519',
      status: 'active',
      publicKeyJwk: { ...kp.publicKeyJwk, d: kp.publicKeyJwk.x },
    })).toThrow()
  })

  test('strict fail-closed precedence across combined states (malformed > revoked > withdrawal > key > signature > policy)', async () => {
    const kp = await generateCompetenceSigningKeyPair()
    const kpOther = await generateCompetenceSigningKeyPair()
    const envelope = await signCompetenceCertificate(makeCompetenceClaim(), {
      keyId: SAMPLE_KEY_ID,
      privateKey: kp.privateKey,
    })
    const tamperedSigEnvelope: SignedCompetenceEnvelope = {
      ...envelope,
      signatureBase64Url: flipBase64UrlChar(envelope.signatureBase64Url),
    }

    // 1. Malformed envelope (bad version, bad algorithm, missing fields, keyId mismatch, non-object) -> malformed_envelope
    const malformedCases: unknown[] = [
      null,
      'not-an-object',
      { ...envelope, schemaVersion: 'budds.competence-link.v1' },
      { ...envelope, algorithm: 'ES256' },
      { ...envelope, keyId: 'budds-comp-k9-2026' },
      { ...envelope, payloadSha256: 'not-hex' },
      { ...envelope, extra: true },
    ]
    for (const bad of malformedCases) {
      const res = await verifyCompetenceCertificate(bad, makeLiveAuthority(kp, { revocationState: 'revoked' }))
      expect(res).toMatchObject({
        verified: false,
        status: 'invalid',
        reason: 'malformed_envelope',
        credentialRef: null,
      })
    }

    // 2. Combined: revoked + invalid signature + unknown key + unavailable withdrawal -> MUST return 'revoked'
    const revokedOverBadSig = await verifyCompetenceCertificate(tamperedSigEnvelope, makeLiveAuthority(kp, {
      revocationState: 'revoked',
      keyRegistry: [],
      withdrawalAuthority: { status: 'unavailable', reason: 'outage' },
    }))
    expect(revokedOverBadSig).toMatchObject({ verified: false, status: 'revoked', reason: 'revoked', reissuanceRequired: true })

    // Also via revokedCertificateIds list even when revocationState === 'active'
    const revokedByIdList = await verifyCompetenceCertificate(tamperedSigEnvelope, makeLiveAuthority(kp, {
      revocationState: 'active',
      revokedCertificateIds: [SAMPLE_CRED_REF],
      keyRegistry: [],
    }))
    expect(revokedByIdList).toMatchObject({ verified: false, status: 'revoked', reason: 'revoked', reissuanceRequired: true })

    // 3a. Combined: unavailable/incomplete withdrawal authority + unknown key + tampered signature -> 'withdrawal_authority_unavailable'
    for (const status of ['unavailable', 'incomplete'] as const) {
      const res = await verifyCompetenceCertificate(tamperedSigEnvelope, makeLiveAuthority(kp, {
        withdrawalAuthority: { status, reason: 'mirror lagging' },
        keyRegistry: [],
      }))
      expect(res).toMatchObject({
        verified: false,
        status: 'unavailable',
        reason: 'withdrawal_authority_unavailable',
        reissuanceRequired: false,
      })
    }

    // 3b. Combined: withdrawn source + unknown key + tampered signature -> 'backing_source_withdrawn'
    const withdrawnOverUnknownKey = await verifyCompetenceCertificate(tamperedSigEnvelope, makeLiveAuthority(kp, {
      withdrawalAuthority: {
        status: 'complete',
        withdrawnCanonicalUrls: ['HTTPS://OPEN-DOCS.EXAMPLE.ORG:443/systems/consistent-hashing#anchor'],
      },
      keyRegistry: [],
    }))
    expect(withdrawnOverUnknownKey).toMatchObject({
      verified: false,
      status: 'revoked',
      reason: 'backing_source_withdrawn',
      reissuanceRequired: true,
    })

    // 4a. Combined: revoked key + tampered signature -> 'key_revoked'
    const revokedKeyOverBadSig = await verifyCompetenceCertificate(tamperedSigEnvelope, makeLiveAuthority(kp, {
      keyRegistry: [makeKeyEntry(kp, { status: 'revoked', revokedAtMs: BASE_TS - 1_000 })],
    }))
    expect(revokedKeyOverBadSig).toMatchObject({ verified: false, status: 'revoked', reason: 'key_revoked', reissuanceRequired: true })

    // 4b. Unknown key + tampered signature -> 'key_unknown'
    const unknownKey = await verifyCompetenceCertificate(tamperedSigEnvelope, makeLiveAuthority(kp, {
      keyRegistry: [],
    }))
    expect(unknownKey).toMatchObject({ verified: false, status: 'invalid', reason: 'key_unknown', reissuanceRequired: true })

    // 5a. Tampered payload (claim mutated, payloadSha256 NOT updated) with original signature -> 'invalid_signature'
    const tamperedClaimOnly = await verifyCompetenceCertificate(
      {
        ...envelope,
        claim: { ...envelope.claim, capabilityLabel: 'Tampered Capability Claim' },
      },
      makeLiveAuthority(kp),
    )
    expect(tamperedClaimOnly).toMatchObject({ verified: false, status: 'invalid', reason: 'invalid_signature', reissuanceRequired: true })

    // 5b. Tampered payload (claim mutated AND payloadSha256 recomputed, original signature kept) -> 'invalid_signature'
    const mutatedClaim = { ...envelope.claim, capabilityLabel: 'Tampered Capability Claim' }
    const mutatedDigest = createHash('sha256').update(serializeCanonicalPhaseFJson(mutatedClaim), 'utf8').digest('hex')
    const tamperedClaimAndDigest = await verifyCompetenceCertificate(
      {
        ...envelope,
        claim: mutatedClaim,
        payloadSha256: mutatedDigest,
      },
      makeLiveAuthority(kp),
    )
    expect(tamperedClaimAndDigest).toMatchObject({ verified: false, status: 'invalid', reason: 'invalid_signature', reissuanceRequired: true })

    // 5c. Valid signature from a DIFFERENT Ed25519 key -> 'invalid_signature'
    const wrongKeyEnvelope = await signCompetenceCertificate(makeCompetenceClaim(), {
      keyId: SAMPLE_KEY_ID,
      privateKey: kpOther.privateKey,
    })
    const wrongKeyVerify = await verifyCompetenceCertificate(wrongKeyEnvelope, makeLiveAuthority(kp))
    expect(wrongKeyVerify).toMatchObject({ verified: false, status: 'invalid', reason: 'invalid_signature', reissuanceRequired: true })

    // 5d. Corrupted signature bitflip -> 'invalid_signature'
    const bitflipVerify = await verifyCompetenceCertificate(tamperedSigEnvelope, makeLiveAuthority(kp))
    expect(bitflipVerify).toMatchObject({ verified: false, status: 'invalid', reason: 'invalid_signature', reissuanceRequired: true })
  })

  test('public label provenance, defense-in-depth PII/URL/IP/#20, non-resurrection, expiry, ownerDeleted & canonical withdrawals fail closed', async () => {
    const kp = await generateCompetenceSigningKeyPair()
    const claim = makeCompetenceClaim()
    const envelope = await signCompetenceCertificate(claim, {
      keyId: SAMPLE_KEY_ID,
      privateKey: kp.privateKey,
    })

    // Missing approvedLabels fails closed
    const missingApproved = await verifyCompetenceCertificate(envelope, makeLiveAuthority(kp, {
      approvedLabels: undefined,
    }))
    expect(missingApproved).toMatchObject({ verified: false, status: 'invalid', reason: 'policy_violation', reissuanceRequired: true })

    // Mismatched approvedLabels fails closed
    const mismatchedCapability = await verifyCompetenceCertificate(envelope, makeLiveAuthority(kp, {
      approvedLabels: { capabilityLabel: 'Catalog Approved Label Only', milestoneTitle: APPROVED_LABELS.milestoneTitle },
    }))
    expect(mismatchedCapability).toMatchObject({ verified: false, status: 'invalid', reason: 'policy_violation', reissuanceRequired: true })

    const mismatchedMilestone = await verifyCompetenceCertificate(envelope, makeLiveAuthority(kp, {
      approvedLabels: { capabilityLabel: APPROVED_LABELS.capabilityLabel, milestoneTitle: 'Different Blueprint Milestone' },
    }))
    expect(mismatchedMilestone).toMatchObject({ verified: false, status: 'invalid', reason: 'policy_violation', reissuanceRequired: true })

    // Defense-in-depth: even validly Ed25519-signed envelopes with emails/IPs/URLs/domain-paths/#20 in labels fail closed
    const adversarialLabels = [
      { capabilityLabel: 'Reach alice@example.com for proof', milestoneTitle: APPROVED_LABELS.milestoneTitle },
      { capabilityLabel: APPROVED_LABELS.capabilityLabel, milestoneTitle: 'Visit https://attacker.example/profile' },
      { capabilityLabel: 'Mail mailto:learner@example.com', milestoneTitle: APPROVED_LABELS.milestoneTitle },
      { capabilityLabel: 'Server 192.168.1.10 benchmark', milestoneTitle: APPROVED_LABELS.milestoneTitle },
      { capabilityLabel: 'Reach host 192.168.1.5.', milestoneTitle: APPROVED_LABELS.milestoneTitle },
      { capabilityLabel: APPROVED_LABELS.capabilityLabel, milestoneTitle: 'Portfolio at example.design/portfolio' },
      { capabilityLabel: APPROVED_LABELS.capabilityLabel, milestoneTitle: 'Node 2001:db8::1 benchmark' },
      { capabilityLabel: 'Hidden grading rubric details', milestoneTitle: APPROVED_LABELS.milestoneTitle },
    ]
    for (const labels of adversarialLabels) {
      const crafted = await rawSignClaimForAdversarialTest(
        { ...claim, ...labels },
        SAMPLE_KEY_ID,
        kp.privateKey,
      )
      const res = await verifyCompetenceCertificate(crafted, makeLiveAuthority(kp, { approvedLabels: labels }))
      expect(res).toMatchObject({ verified: false, status: 'invalid', reason: 'policy_violation', reissuanceRequired: true })
    }

    // Legitimate engineering labels with slashes/versions remain accepted
    const legitimateEngineeringLabels: ApprovedCompetenceLabels = {
      capabilityLabel: 'HTTP/2 & TLS 1.3 TCP/IP Stack',
      milestoneTitle: 'Release v2.1.0 Systems Milestone',
    }
    const legitEnvelope = await signCompetenceCertificate(
      makeCompetenceClaim(legitimateEngineeringLabels),
      { keyId: SAMPLE_KEY_ID, privateKey: kp.privateKey },
    )
    expect((await verifyCompetenceCertificate(legitEnvelope, makeLiveAuthority(kp, {
      approvedLabels: legitimateEngineeringLabels,
    }))).verified).toBe(true)

    // Single-symbol held-out prompt caught during verification
    const singleSymbolLabels: ApprovedCompetenceLabels = {
      capabilityLabel: 'Quantifier Logic ∀ Proof',
      milestoneTitle: APPROVED_LABELS.milestoneTitle,
    }
    const symbolEnvelope = await signCompetenceCertificate(
      makeCompetenceClaim(singleSymbolLabels),
      { keyId: SAMPLE_KEY_ID, privateKey: kp.privateKey },
    )
    const symbolBlocked = await verifyCompetenceCertificate(symbolEnvelope, makeLiveAuthority(kp, {
      approvedLabels: singleSymbolLabels,
      heldOutTexts: ['∀'],
    }))
    expect(symbolBlocked).toMatchObject({ verified: false, status: 'invalid', reason: 'policy_violation', reissuanceRequired: true })

    // Owner deletion fails closed with zero claim disclosure
    const deleted = await verifyCompetenceCertificate(envelope, makeLiveAuthority(kp, { ownerDeleted: true }))
    expect(deleted).toMatchObject({ verified: false, status: 'unavailable', reason: 'owner_deleted', reissuanceRequired: true })
    expect('capabilityLabel' in deleted).toBe(false)
    expect('milestoneTitle' in deleted).toBe(false)
    expect(Object.isFrozen(deleted)).toBe(true)

    // Permanent non-resurrection: previouslyRevokedOrWithdrawn never resurrects
    const nonResurrect = await verifyCompetenceCertificate(envelope, makeLiveAuthority(kp, {
      previouslyRevokedOrWithdrawn: true,
      backingSourceUrls: ['https://clean-replacement.example.org/new-source'],
    }))
    expect(nonResurrect).toMatchObject({
      verified: false,
      status: 'revoked',
      reason: 'prior_revocation_requires_reissuance',
      reissuanceRequired: true,
    })

    // Exact expiry boundary & not-yet-valid boundary
    expect((await verifyCompetenceCertificate(envelope, makeLiveAuthority(kp, { nowMs: claim.expiresAt - 1 }))).verified).toBe(true)
    expect(await verifyCompetenceCertificate(envelope, makeLiveAuthority(kp, { nowMs: claim.expiresAt }))).toMatchObject({
      verified: false,
      status: 'expired',
      reason: 'credential_expired',
      reissuanceRequired: true,
    })
    expect(await verifyCompetenceCertificate(envelope, makeLiveAuthority(kp, { nowMs: claim.issuedAt - 1 }))).toMatchObject({
      verified: false,
      status: 'invalid',
      reason: 'credential_not_yet_valid',
      reissuanceRequired: false,
    })

    // Phase E readiness & missing backing sources
    expect(await verifyCompetenceCertificate(envelope, makeLiveAuthority(kp, { phaseELadderReady: false }))).toMatchObject({
      verified: false,
      status: 'unavailable',
      reason: 'phase_e_ladder_not_ready',
    })
    expect(await verifyCompetenceCertificate(envelope, makeLiveAuthority(kp, { allPrerequisitesRetained: false }))).toMatchObject({
      verified: false,
      status: 'unavailable',
      reason: 'phase_e_ladder_not_ready',
    })
    expect(await verifyCompetenceCertificate(envelope, makeLiveAuthority(kp, { backingSourceUrls: [] }))).toMatchObject({
      verified: false,
      status: 'unavailable',
      reason: 'missing_backing_sources',
    })

    // Missing withdrawalAuthority throws schema validation error (never defaults to empty)
    await expect(verifyCompetenceCertificate(envelope, {
      ...makeLiveAuthority(kp),
      withdrawalAuthority: undefined as unknown as CompetenceLiveAuthority['withdrawalAuthority'],
    })).rejects.toThrow()

    // Duplicate keyIds in keyRegistry rejected
    await expect(verifyCompetenceCertificate(envelope, makeLiveAuthority(kp, {
      keyRegistry: [makeKeyEntry(kp), makeKeyEntry(kp, { status: 'revoked', revokedAtMs: BASE_TS - 100 })],
    }))).rejects.toThrow()

    // Canonical withdrawal matching across URL normalization variants
    const withdrawalVariants = [
      'HTTPS://OPEN-DOCS.EXAMPLE.ORG/systems/consistent-hashing',
      'https://open-docs.example.org:443/systems/consistent-hashing',
      'https://open-docs.example.org/systems/consistent-hashing///',
      'https://open-docs.example.org/systems/caching?v=2&lang=en',
      'https://open-docs.example.org/systems/caching',
      'https://open-docs.example.org/systems/consistent-hashing#anchor-section',
    ]
    for (const withdrawnUrl of withdrawalVariants) {
      const res = await verifyCompetenceCertificate(envelope, makeLiveAuthority(kp, {
        withdrawalAuthority: { status: 'complete', withdrawnCanonicalUrls: [withdrawnUrl] },
      }))
      expect(res).toMatchObject({
        verified: false,
        status: 'revoked',
        reason: 'backing_source_withdrawn',
        reissuanceRequired: true,
      })
    }

    const index = buildWithdrawnCanonicalUrlIndex(['https://open-docs.example.org/systems/caching?lang=en&v=1'])
    expect(isCanonicalSourceUrlWithdrawn('https://open-docs.example.org/systems/caching?lang=en&v=2', index)).toBe(false)
    expect(countWithdrawnCanonicalUrls(
      ['https://open-docs.example.org/systems/caching?v=1&lang=en'],
      ['https://open-docs.example.org:443/systems/caching/?lang=en&v=1#top'],
    )).toBe(1)
  })
})
