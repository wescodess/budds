import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from './pilotSpaceFunctions'
import { hasAccountDeletionTombstone } from './accountDeletionTombstone'
import { getLiveFolder } from './folderAncestry'
import { isDownstreamPublicSourceWithdrawn } from './learnPhaseGDownstreamAuthority'
import { readAuthority, readRepresentationAuthority } from './learnPhaseGSourceAuthority'
import { privacyDigest } from './learnPrivacyDigest'
import { documentHasCurrentRevision, documentMatchesSnapshot } from './learnV2BackingSource'
import { readLearnV2ContentEvidenceSources } from './learnV2ContentEvidenceReady'
import type { LearnM5CapstoneOwnerCollection } from './learnV2PersonalExportCollections'
import {
  assertPilotGenerationAllowed,
  assertUnloadedPilotRoots,
  hasStoredPilotScope,
  type PilotTarget,
} from './learnV2PilotBoundary'
import { LearnAccessError } from '../learnM2DailyLoop'
import { decodeBase64Url, encodeBase64Url, timingSafeEqualStrings } from '../../shared/learn-m3-oauth-mcp'
import { FLAGSHIP_STARTER_TRACKS } from '../../shared/learn-m3-starter-tracks'
import { isSafeMicroLabText, isValidMicroLabHttpsUrl } from '../../shared/learn-m4-microlabs'
import { serializeCanonicalPhaseFJson } from '../../shared/learn-m4-phase-f-planner'
import {
  CAPSTONE_LIMITS,
  LEARN_M5_CAPSTONE_CONTRACT_VERSION,
  PUBLIC_COMPETENCE_VERIFICATION_ALLOWED_KEYS,
  approvedCompetenceLabelsSchema,
  assertCapstoneStandard20Clean,
  buildWithdrawnCanonicalUrlIndex,
  detectPublicLabelPrivacyViolation,
  isCanonicalSourceUrlWithdrawn,
  normalizeCanonicalSourceUrl,
  verifyCompetenceCertificate,
  type ApprovedCompetenceLabels,
  type CapstoneAwardBlockingReason,
  type CapstoneAwardEligibilityResult,
  type CapstoneDeliverableAttachment,
  type CapstoneDisclosureViolation,
  type CapstoneEvidenceAvailability,
  type CapstoneLearnerDefenseSummary,
  type CapstoneLifecycleState,
  type CapstoneLocalLabSummary,
  type CapstonePhaseEMasteryRung,
  type CapstoneSealedDefenseVerdict,
  type CapstoneSourceDependency,
  type CapstoneStateTransitionReason,
  type CapstoneWithdrawalAuthority,
  type CompetenceEd25519PublicJwk,
  type CompetenceSigningKeyRegistryEntry,
  type LEARN_M5_CAPSTONE_MODE,
  type LocalCapstoneOutcomeReason,
  type LocalCapstoneOutcomeResult,
  type PublicCompetenceVerificationProjection,
} from '../../shared/learn-m5-capstones'
import { LearnInputValidationError } from '../../shared/learn-v2-errors'
import {
  detectPrivateRubricEcho,
  parseStructuredAssessmentRubric,
  type LearnRubricEchoTextEntry,
} from '../../shared/learn-v2-rubric-echo-guard'

export { LearnAccessError }

export type ReadCtx = QueryCtx | MutationCtx
export type VoidAuditRef = Pick<Doc<'learningVoids'>, '_id' | 'phaseGDownstreamAuditPending'>
export type SnapCheck = {
  readonly ok: boolean
  readonly overflow: boolean
  readonly canonicalUrl: string | null
  readonly digest: string | null
  readonly revision: number | null
  readonly recordRevision: number | null
}
export type ExportOpts = { readonly openAssessmentActive: boolean, readonly sourceWithdrawn: boolean }
export type CapstoneOwnerDoc =
  | Doc<'learnM5CapstoneArtifacts'>
  | Doc<'learnM5CapstoneLocalReceipts'>
  | Doc<'learnM5CapstoneAwards'>
  | Doc<'learnM5CompetenceLinks'>

export interface CapstoneSourceAuthorityPin {
  readonly canonicalUrl: string
  readonly pathRightsRevision: number | null
  readonly representationRightsRevision: number | null
}

export interface LiveCanonicalUrlAuthority {
  readonly canonicalUrl: string
  readonly pathRightsRevision: number
  readonly representationRightsRevision: number
  readonly denied: boolean
}

export interface LiveLadderCheck {
  readonly objectiveId: Id<'learnObjectives'>
  readonly rung: CapstonePhaseEMasteryRung
  readonly liveReadiness: boolean
  readonly evidenceAvailability: CapstoneEvidenceAvailability
  readonly withdrawn: boolean
  readonly overflow: boolean
  readonly canonicalUrls: readonly string[]
  readonly snapshotIds: readonly Id<'learnSourceSnapshots'>[]
}

export interface StoredStandard20Guards {
  readonly overflow: boolean
  readonly rubrics: readonly unknown[]
  readonly heldOutTexts: readonly string[]
}

export type LearnerSafeCapstoneAwardBlockingReason = Exclude<
  CapstoneAwardBlockingReason,
  'defense_score_below_threshold' | 'defense_essential_criteria_unmet'
>

export interface LearnerSafeCapstoneAwardEligibilityResult {
  readonly eligible: boolean
  readonly nextState: CapstoneLifecycleState
  readonly blockingReasons: readonly LearnerSafeCapstoneAwardBlockingReason[]
  readonly withdrawnSourceCount: number
  readonly disclosureViolations: readonly CapstoneDisclosureViolation[]
}

// ============================================================================
// Explicit Endpoint Return DTO Types (keeps `convex/_generated/api.d.ts` light)
// ============================================================================

export interface CapstoneAppliedDisabledResult {
  readonly ok: false
  readonly enabled: false
  readonly policyVersion: typeof LEARN_M5_CAPSTONE_CONTRACT_VERSION
  readonly reason: 'm5_applied_capstones_disabled'
}

export interface CapstoneBridgeDisabledResult {
  readonly ok: false
  readonly enabled: false
  readonly awardsMastery: false
  readonly policyVersion: typeof LEARN_M5_CAPSTONE_CONTRACT_VERSION
  readonly reason: 'm5_bridge_local_verification_disabled'
}

export interface CapstoneLinksDisabledResult {
  readonly ok: false
  readonly enabled: false
  readonly policyVersion: typeof LEARN_M5_CAPSTONE_CONTRACT_VERSION
  readonly reason: 'm5_verifiable_competence_links_disabled'
}

export interface CapstoneWorkspacePrerequisiteDto {
  readonly objectiveId: string
  readonly rung: CapstonePhaseEMasteryRung
  readonly liveReadiness: boolean
  readonly evidenceAvailability: CapstoneEvidenceAvailability
  readonly label: string
}

export interface CapstoneWorkspaceWriteupDto {
  readonly filename: string
  readonly wordCountLabel: string
  readonly updatedAtLabel: string
  readonly excerpt: string
}

export interface CapstoneWorkspaceBridgeMetaDto {
  readonly workstationLabel?: string
  readonly bridgeVersion?: string
  readonly commandLabel?: string
}

export interface CapstoneWorkspaceState {
  readonly enabled: true
  readonly contractVersion: typeof LEARN_M5_CAPSTONE_CONTRACT_VERSION
  readonly capabilities: {
    readonly appliedCapstones: boolean
    readonly bridgeLocalVerification: boolean
    readonly verifiableCompetenceLinks: boolean
  }
  readonly learningVoidId: Id<'learningVoids'>
  readonly blueprintRevisionId: Id<'learnBlueprintRevisions'>
  readonly milestoneId: Id<'learnMilestones'> | null
  readonly objectiveId: Id<'learnObjectives'> | null
  readonly capstoneArtifactId: Id<'learnM5CapstoneArtifacts'> | null
  readonly defenseOpportunityId: Id<'learnAssessmentOpportunities'> | null
  readonly lifecycleState: CapstoneLifecycleState | null
  readonly subjectTitle: string
  readonly milestoneTitle: string
  readonly capstoneTitle: string
  readonly capabilityLabel: string
  readonly deliverable: CapstoneDeliverableAttachment | null
  readonly writeup: CapstoneWorkspaceWriteupDto | null
  readonly localLabSummary: CapstoneLocalLabSummary | null
  readonly localBridgeMeta: CapstoneWorkspaceBridgeMetaDto | null
  readonly prerequisites: CapstoneWorkspacePrerequisiteDto[]
  readonly sealedDefense: CapstoneLearnerDefenseSummary | null
  readonly publicVerification: PublicCompetenceVerificationProjection | null
  readonly withdrawalAuthority: CapstoneWithdrawalAuthority
  readonly backingSourceUrls: string[]
  readonly revocationState: 'active' | 'revoked' | null
  readonly previouslyRevokedOrWithdrawn: boolean
  readonly linkConsentEnabled: boolean
  readonly activeCredentialRef: string | null
  readonly awardsMastery: boolean
  readonly withdrawnSourceDetected: boolean
  readonly evaluatedAtMs: number
}

export type CapstoneWorkspaceStateResult = CapstoneWorkspaceState | null

export type AttachCapstoneDeliverableResult =
  | CapstoneAppliedDisabledResult
  | {
    readonly ok: false
    readonly enabled: true
    readonly awardsMastery: false
    readonly reason: 'source_withdrawn_suppressed' | 'void_capstone_cap_exceeded'
  }
  | {
    readonly ok: false
    readonly enabled: true
    readonly awardsMastery: false
    readonly reason: 'capstone_locked_for_defense_or_award'
    readonly lifecycleState: CapstoneLifecycleState
  }
  | {
    readonly ok: true
    readonly enabled: true
    readonly awardsMastery: false
    readonly capstoneArtifactId: Id<'learnM5CapstoneArtifacts'>
    readonly capstoneId: string
    readonly ownerKey: string
    readonly lifecycleState: 'artifact_attached'
    readonly revision: number
    readonly deliverable: CapstoneDeliverableAttachment
  }

export type RecordBridgeLocalReceiptResult =
  | CapstoneBridgeDisabledResult
  | {
    readonly ok: false
    readonly enabled: true
    readonly awardsMastery: false
    readonly reason: 'approved_test_manifest_not_pinned' | 'source_withdrawn_suppressed' | 'local_receipt_cap_exceeded' | 'bridge_signature_unverified'
  }
  | {
    readonly ok: false
    readonly enabled: true
    readonly awardsMastery: false
    readonly reason: LocalCapstoneOutcomeReason
    readonly outcome: LocalCapstoneOutcomeResult
  }
  | {
    readonly ok: true
    readonly enabled: true
    readonly idempotentReplay: true
    readonly awardsMastery: false
    readonly receiptId: Id<'learnM5CapstoneLocalReceipts'>
    readonly lifecycleState: CapstoneLifecycleState
    readonly allLocalTestsPassed: boolean
    readonly idempotencyKey: string
    readonly nextRequiredAction: 'start_sealed_defense'
  }
  | {
    readonly ok: true
    readonly enabled: true
    readonly idempotentReplay: false
    readonly awardsMastery: false
    readonly receiptId: Id<'learnM5CapstoneLocalReceipts'>
    readonly lifecycleState: 'local_outcome_recorded'
    readonly allLocalTestsPassed: boolean
    readonly idempotencyKey: string
    readonly nextRequiredAction: LocalCapstoneOutcomeResult['nextRequiredAction']
    readonly outcome: LocalCapstoneOutcomeResult
  }

export type OpenSealedDefenseHandoffResult =
  | CapstoneAppliedDisabledResult
  | {
    readonly ok: false
    readonly enabled: true
    readonly awardsMastery: false
    readonly reason: 'source_withdrawn_suppressed'
  }
  | {
    readonly ok: false
    readonly enabled: true
    readonly awardsMastery: false
    readonly reason:
      | 'defense_opportunity_unavailable'
      | 'defense_opportunity_already_bound'
      | 'defense_opportunity_already_submitted_or_closed'
      | CapstoneStateTransitionReason
    readonly lifecycleState: CapstoneLifecycleState
  }
  | {
    readonly ok: true
    readonly enabled: true
    readonly idempotentReplay: boolean
    readonly awardsMastery: false
    readonly capstoneArtifactId: Id<'learnM5CapstoneArtifacts'>
    readonly defenseOpportunityId: Id<'learnAssessmentOpportunities'>
    readonly defenseHandoffOpenedAtMs: number | undefined
    readonly lifecycleState: 'defense_pending'
    readonly revision: number
  }

export type AwardCapstoneFromSealedDefenseResult =
  | CapstoneAppliedDisabledResult
  | {
    readonly ok: false
    readonly enabled: true
    readonly awarded: false
    readonly reason: string
    readonly lifecycleState: CapstoneLifecycleState
    readonly blockingReasons?: readonly LearnerSafeCapstoneAwardBlockingReason[]
    readonly eligibility?: LearnerSafeCapstoneAwardEligibilityResult
  }
  | {
    readonly ok: true
    readonly enabled: true
    readonly awarded: true
    readonly idempotentReplay: boolean
    readonly capstoneAwardId: Id<'learnM5CapstoneAwards'>
    readonly lifecycleState: 'capstone_awarded'
    readonly evidenceCommitmentDigest: string
    readonly awardedAtMs: number
    readonly capabilityLabel: string
    readonly milestoneTitle: string
  }

export type RotateCompetenceSigningKeyResult =
  | CapstoneLinksDisabledResult
  | {
    readonly ok: true
    readonly enabled: true
    readonly keyId: string
    readonly status: 'active'
    readonly publicKeySpkiBase64Url: string
    readonly publicKeyJwk: CompetenceEd25519PublicJwk
    readonly activatedAtMs: number
    readonly retiredKeyIds: string[]
  }

export type RevokeCompetenceSigningKeyResult =
  | CapstoneLinksDisabledResult
  | {
    readonly ok: true
    readonly enabled: true
    readonly keyId: string
    readonly status: 'revoked'
    readonly revokedAtMs: number
  }

export type IssueCompetenceLinkResult =
  | CapstoneLinksDisabledResult
  | {
    readonly ok: false
    readonly enabled: true
    readonly reason:
      | 'learner_consent_required'
      | 'capstone_not_awarded'
      | 'approved_labels_mismatch'
      | 'standard_20_scan_overflow'
      | 'backing_source_withdrawn'
      | 'defense_evidence_unavailable'
      | 'phase_e_ladder_not_ready'
      | 'missing_backing_sources'
      | 'competence_link_cap_exceeded'
      | 'signing_key_unavailable'
  }
  | {
    readonly ok: true
    readonly enabled: true
    readonly competenceLinkId: Id<'learnM5CompetenceLinks'>
    readonly credentialRef: string
    readonly keyId: string
    readonly opaqueUrl: string
    readonly issuedAtMs: number
    readonly expiresAtMs: number
    readonly evidenceCommitmentDigest: string
  }

export interface OwnerCompetenceLinkItemDto {
  readonly competenceLinkId: Id<'learnM5CompetenceLinks'>
  readonly capstoneArtifactId: Id<'learnM5CapstoneArtifacts'>
  readonly credentialRef: string
  readonly keyId: string
  readonly opaqueUrl: string | null
  readonly revocationState: 'active' | 'revoked'
  readonly previouslyRevokedOrWithdrawn: boolean
  readonly issuedAtMs: number
  readonly expiresAtMs: number
  readonly revokedAtMs?: number
  readonly verification: PublicCompetenceVerificationProjection
}

export type ListOwnerCompetenceLinksResult = {
  readonly enabled: true
  readonly policyVersion: typeof LEARN_M5_CAPSTONE_CONTRACT_VERSION
  readonly links: OwnerCompetenceLinkItemDto[]
  readonly evaluatedAtMs: number
} | null

export type RevokeCompetenceLinkResult =
  | CapstoneLinksDisabledResult
  | {
    readonly ok: true
    readonly enabled: true
    readonly credentialRef: string
    readonly revocationState: 'revoked'
    readonly previouslyRevokedOrWithdrawn: true
    readonly reissuanceRequired: true
    readonly revokedAtMs: number
  }

type LearnM5CapstoneExportBase = {
  readonly _id: Id<'learnM5CapstoneArtifacts'> | Id<'learnM5CapstoneLocalReceipts'> | Id<'learnM5CapstoneAwards'> | Id<'learnM5CompetenceLinks'>
  readonly _creationTime: number
  readonly learningVoidId: Id<'learningVoids'>
  readonly blueprintRevisionId: Id<'learnBlueprintRevisions'>
  readonly availability: 'available' | 'source_withdrawn_suppressed'
  readonly contentRedactedForAssessment?: true
  readonly createdAt: number
}

export type LearnM5CapstoneOwnerExportRow =
  | (LearnM5CapstoneExportBase & {
    readonly milestoneId: Id<'learnMilestones'>
    readonly objectiveId: Id<'learnObjectives'>
    readonly capstoneId: string
    readonly mode: typeof LEARN_M5_CAPSTONE_MODE
    readonly lifecycleState: CapstoneLifecycleState
    readonly kind: Doc<'learnM5CapstoneArtifacts'>['kind']
    readonly title: string | null
    readonly revisionPinKind: Doc<'learnM5CapstoneArtifacts'>['revisionPinKind']
    readonly artifactRevision: string | null
    readonly deliverableSha256: string
    readonly attachedAtMs: number
    readonly revision: number
    readonly updatedAt: number
  })
  | (LearnM5CapstoneExportBase & {
    readonly capstoneArtifactId: Id<'learnM5CapstoneArtifacts'>
    readonly objectiveId: Id<'learnObjectives'>
    readonly capstoneId: string
    readonly lane: 'budds_bridge'
    readonly runner: Doc<'learnM5CapstoneLocalReceipts'>['runner']
    readonly passedCount: number
    readonly failedCount: number
    readonly allLocalTestsPassed: boolean
    readonly awardsMastery: false
    readonly executedAtMs: number
    readonly signedAtMs: number
    readonly expiresAtMs: number
  })
  | (LearnM5CapstoneExportBase & {
    readonly milestoneId: Id<'learnMilestones'>
    readonly objectiveId: Id<'learnObjectives'>
    readonly capstoneArtifactId: Id<'learnM5CapstoneArtifacts'>
    readonly capstoneId: string
    readonly capabilityLabel: string | null
    readonly milestoneTitle: string | null
    readonly evidenceCommitmentDigest: string
    readonly awardedAtMs: number
    readonly revision: number
    readonly updatedAt: number
  })
  | (LearnM5CapstoneExportBase & {
    readonly milestoneId: Id<'learnMilestones'>
    readonly objectiveId: Id<'learnObjectives'>
    readonly capstoneArtifactId: Id<'learnM5CapstoneArtifacts'>
    readonly capstoneAwardId: Id<'learnM5CapstoneAwards'>
    readonly credentialRef: string
    readonly keyId: string
    readonly capabilityLabel: string | null
    readonly milestoneTitle: string | null
    readonly evidenceCommitmentDigest: string
    readonly revocationState: 'active' | 'revoked'
    readonly previouslyRevokedOrWithdrawn: boolean
    readonly issuedAtMs: number
    readonly expiresAtMs: number
    readonly revokedAtMs?: number
    readonly revision: number
    readonly updatedAt: number
  })

// ============================================================================
// Constants & Closed Sets
// ============================================================================

export const M5_CAPSTONE_BOUNDED_LIMITS = Object.freeze({
  maxCapstonesPerVoid: 24,
  maxLocalReceiptsPerCapstone: 32,
  maxCompetenceLinksPerCapstone: 16,
  maxCompetenceLinksPerOwner: 64,
  maxSigningKeys: 64,
  maxPrerequisitesPerMilestone: 64,
  maxSourceIdentitiesPerVoid: 128,
  maxSnapshotsPerIdentity: 8,
  maxExcerptsPerSnapshot: 32,
  maxLadderDepsPerRecord: 32,
  maxLadderBasisAttempts: 16,
  maxEvidenceLinksPerSubmission: 64,
  maxPinnedAttemptSnapshots: 64,
  maxScoringExecutionsPerSubmission: 8,
  maxMeasurementItemsPerVoid: 64,
  maxScoringSpecsPerVoid: 64,
  maxSessionContentsPerOpportunity: 8,
  maxCleanupBatchSize: 32,
  defaultCredentialTtlDays: 365,
} as const)

export const COMPETENCE_SIGNING_ENVELOPE_FORMAT = 'ed25519-wrap-v1' as const
export const CREDENTIAL_REF_RE = /^cred_[A-Za-z0-9_-]{16,96}$/u
export const KEY_ID_RE = /^[a-z0-9][a-z0-9._-]{3,63}$/u
export const STABLE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{1,127}$/u
export const SHA256_HEX_RE = /^[0-9a-f]{64}$/u
export const ZERO_SHA256_RE = /^0{64}$/u
const PUBLIC_ALLOWED_KEY_SET: ReadonlySet<string> = new Set(PUBLIC_COMPETENCE_VERIFICATION_ALLOWED_KEYS)
const UTF8_ENCODER = new TextEncoder()

// Deployed env variable names from BYOK, OAuth/MCP, Billing, Stripe, Auth, Calendar, Audio, Quiz, Phase G & Storage.
const ISOLATED_OTHER_SECRET_ENVS = [
  'BYOK_KEY_ENCRYPTION_KEY',
  'BUDDS_M3_BYOK_BRIDGE_SECRET',
  'BUDDS_M3_BYOK_SESSION_BINDING_KEY',
  'BUDDS_M3_INTERNAL_BRIDGE_SECRET',
  'M3_OAUTH_TOKEN_HMAC_KEY',
  'M3_MCP_INTERNAL_BRIDGE_SECRET',
  'BUDDS_M3_BILLING_BRIDGE_SECRET',
  'STRIPE_SECRET_KEY',
  'STRIPE_WEBHOOK_SECRET',
  'BETTER_AUTH_SECRET',
  'NUXT_BETTER_AUTH_SECRET',
  'CALENDAR_TOKEN_ENCRYPTION_KEY',
  'AUDIO_OVERVIEW_JOB_SECRET',
  'AUDIO_OVERVIEW_WORKER_TOKEN',
  'PHASE_G_FINGERPRINT_KEY',
  'QUIZ_ASSESSMENT_WRITE_SECRET',
  'GOOGLE_CLIENT_SECRET',
  'OPENROUTER_API_KEY',
  'R2_SECRET_ACCESS_KEY',
  'BUDDS_E2E_AUTH_TOKEN',
] as const

export const TERMINAL_OR_USED_OPPORTUNITY_PHASES = new Set<Doc<'learnAssessmentOpportunities'>['phase']>([
  'submitted_sealed',
  'scoring_pending',
  'scored_pass',
  'scored_fail',
  'invalid',
  'cancelled',
  'abandoned',
])

export const CLOSED_OPPORTUNITY_PHASES = new Set<Doc<'learnAssessmentOpportunities'>['phase']>([
  'invalid',
  'cancelled',
  'abandoned',
])

const STATIC_STARTER_TRACK_APPROVED_LABELS: ReadonlyMap<string, ApprovedCompetenceLabels> = (() => {
  const map = new Map<string, ApprovedCompetenceLabels>()
  for (const track of FLAGSHIP_STARTER_TRACKS) {
    const milestonesByKey = new Map(track.milestones.map(m => [m.key, m]))
    for (const objective of track.objectives) {
      const milestone = milestonesByKey.get(objective.milestoneKey)
      if (!milestone) continue
      const candidateCapability = objective.capability.trim().length <= CAPSTONE_LIMITS.maxCapabilityLabelLength
        ? objective.capability.trim()
        : objective.title.trim()
      const parsed = approvedCompetenceLabelsSchema.safeParse({
        capabilityLabel: candidateCapability,
        milestoneTitle: milestone.title.trim(),
      })
      if (
        parsed.success
        && detectPublicLabelPrivacyViolation(parsed.data.capabilityLabel) === null
        && detectPublicLabelPrivacyViolation(parsed.data.milestoneTitle) === null
      ) {
        try {
          assertCapstoneStandard20Clean(parsed.data, 'Starter track approved competence labels')
          map.set(`${milestone.key}::${objective.key}`, Object.freeze(parsed.data))
        }
        catch {
          // Skip any catalog label failing Standard #20
        }
      }
    }
  }
  return map
})()

export const appliedDisabled = (): CapstoneAppliedDisabledResult => ({
  ok: false,
  enabled: false,
  policyVersion: LEARN_M5_CAPSTONE_CONTRACT_VERSION,
  reason: 'm5_applied_capstones_disabled',
})

export const bridgeDisabled = (): CapstoneBridgeDisabledResult => ({
  ok: false,
  enabled: false,
  awardsMastery: false,
  policyVersion: LEARN_M5_CAPSTONE_CONTRACT_VERSION,
  reason: 'm5_bridge_local_verification_disabled',
})

export const linksDisabled = (): CapstoneLinksDisabledResult => ({
  ok: false,
  enabled: false,
  policyVersion: LEARN_M5_CAPSTONE_CONTRACT_VERSION,
  reason: 'm5_verifiable_competence_links_disabled',
})

export const cmpUpdated = (a: { updatedAt: number }, b: { updatedAt: number }, ka: string, kb: string): number =>
  (b.updatedAt - a.updatedAt) || (ka < kb ? -1 : ka > kb ? 1 : 0)

export const singleOrThrow = <T>(rows: readonly T[], label: string): T | null => {
  if (rows.length > 1) throw new LearnAccessError(`Duplicate ${label} records detected`)
  return rows[0] ?? null
}

export const toStableId = (raw: string): string => String(raw).replace(/;/gu, ':')
export const deriveOpaqueOwnerKey = async (userId: string): Promise<string> =>
  `usr_${(await privacyDigest(['m5-capstone-owner-key:v1', userId])).slice(7, 39)}`

export const isLadderRetainedReady = (l: Pick<LiveLadderCheck, 'rung' | 'liveReadiness' | 'evidenceAvailability'>): boolean =>
  l.rung === 'retained' && l.liveReadiness && l.evidenceAvailability === 'available'

export async function assertM5TargetsOrdinaryInTx(ctx: ReadCtx, userId: string, targets: readonly PilotTarget[]): Promise<void> {
  if (targets.length === 0) return
  await assertUnloadedPilotRoots(ctx, userId, targets)
  await assertPilotGenerationAllowed(ctx, targets, userId)
}

export function readIsolatedEnvSecret(
  envName: 'LEARN_M5_COMPETENCE_SIGNING_MASTER_KEY' | 'LEARN_M5_BRIDGE_RECEIPT_SIGNING_SECRET',
  otherM5Env: string,
): string | null {
  const raw = process.env[envName]?.trim()
  if (!raw || raw.length < 32) return null
  for (const forbidden of [...ISOLATED_OTHER_SECRET_ENVS, otherM5Env]) {
    const other = process.env[forbidden]?.trim()
    if (other && timingSafeEqualStrings(raw, other)) return null
  }
  const byokKeyringJson = process.env.BYOK_KEY_ENCRYPTION_KEYS_JSON?.trim()
  if (byokKeyringJson) {
    if (timingSafeEqualStrings(raw, byokKeyringJson)) return null
    let parsed: unknown
    try {
      parsed = JSON.parse(byokKeyringJson)
    }
    catch {
      return null
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    for (const val of Object.values(parsed as Record<string, unknown>)) {
      if (typeof val === 'string' && val.trim() && timingSafeEqualStrings(raw, val.trim())) return null
    }
  }
  return raw
}

async function deriveAesWrapKey(masterSecret: string): Promise<CryptoKey> {
  const subtle = globalThis.crypto?.subtle
  if (!subtle) throw new LearnAccessError('Web Crypto SubtleCrypto is unavailable')
  const keyMaterial = await subtle.digest('SHA-256', UTF8_ENCODER.encode(`budds.m5.competence.ed25519-key-wrap.v1:${masterSecret}`))
  return await subtle.importKey('raw', keyMaterial, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt'])
}

export async function wrapEd25519PrivateKey(
  privateKey: CryptoKey,
  keyId: string,
  masterSecret: string,
): Promise<{ readonly wrappedBase64Url: string, readonly nonceBase64Url: string }> {
  const subtle = globalThis.crypto.subtle
  const pkcs8 = new Uint8Array(await subtle.exportKey('pkcs8', privateKey))
  const iv = new Uint8Array(12)
  globalThis.crypto.getRandomValues(iv)
  const aesKey = await deriveAesWrapKey(masterSecret)
  const ciphertext = await subtle.encrypt({ name: 'AES-GCM', iv, additionalData: UTF8_ENCODER.encode(keyId) }, aesKey, pkcs8)
  return { wrappedBase64Url: encodeBase64Url(new Uint8Array(ciphertext)), nonceBase64Url: encodeBase64Url(iv) }
}

export async function unwrapEd25519PrivateKey(
  wrappedBase64Url: string,
  nonceBase64Url: string,
  keyId: string,
  masterSecret: string,
): Promise<CryptoKey> {
  const subtle = globalThis.crypto.subtle
  const rawCt = decodeBase64Url(wrappedBase64Url)
  const rawIv = decodeBase64Url(nonceBase64Url)
  if (!rawCt || !rawIv || rawIv.length !== 12) throw new LearnAccessError('Stored competence signing key material is malformed')
  const aesKey = await deriveAesWrapKey(masterSecret)
  const pkcs8 = await subtle.decrypt({ name: 'AES-GCM', iv: new Uint8Array(rawIv), additionalData: UTF8_ENCODER.encode(keyId) }, aesKey, new Uint8Array(rawCt))
  return await subtle.importKey('pkcs8', pkcs8, { name: 'Ed25519' }, false, ['sign'])
}

export async function computeBridgeLocalReceiptSignature(
  summaryWithoutSignature: Omit<CapstoneLocalLabSummary, 'signature'>,
  secret: string,
): Promise<string> {
  const subtle = globalThis.crypto?.subtle
  if (!subtle || !secret || secret.length < 32) throw new LearnInputValidationError('Bridge signing secret is invalid')
  const hmacKey = await subtle.importKey('raw', UTF8_ENCODER.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const canonical = `budds.m5.bridge-receipt.v1:${serializeCanonicalPhaseFJson(summaryWithoutSignature)}`
  const sigBytes = new Uint8Array(await subtle.sign('HMAC', hmacKey, UTF8_ENCODER.encode(canonical)))
  return `sig_${encodeBase64Url(sigBytes)}`
}

export async function verifyBridgeLocalReceiptSignature(summary: CapstoneLocalLabSummary): Promise<boolean> {
  const secret = readIsolatedEnvSecret('LEARN_M5_BRIDGE_RECEIPT_SIGNING_SECRET', 'LEARN_M5_COMPETENCE_SIGNING_MASTER_KEY')
  if (!secret) return false
  const { signature, ...withoutSig } = summary
  try {
    return timingSafeEqualStrings(signature, await computeBridgeLocalReceiptSignature(withoutSig, secret))
  }
  catch {
    return false
  }
}

export function normalizeUniqueUrls(urls: readonly (string | null | undefined)[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const raw of urls) {
    if (typeof raw !== 'string' || !raw.trim() || !isValidMicroLabHttpsUrl(raw.trim())) continue
    const normalized = normalizeCanonicalSourceUrl(raw.trim())
    if (!seen.has(normalized)) {
      seen.add(normalized)
      out.push(normalized)
    }
  }
  return out
}

export function validateInputSourceUrls(urls: readonly string[] | undefined): string[] {
  if (!urls || urls.length === 0) return []
  if (urls.length > CAPSTONE_LIMITS.maxSourceDependencies) throw new LearnInputValidationError('sourceCanonicalUrls exceeds bounded limit')
  for (const url of urls) {
    if (!isValidMicroLabHttpsUrl(url)) throw new LearnInputValidationError('sourceCanonicalUrls contains an invalid public HTTPS URL')
  }
  return normalizeUniqueUrls(urls)
}

export function validateOptionalSafeText(value: string | undefined, label: string, min: number, max: number): string | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'string' || value !== value.trim() || value.length < min || value.length > max || !isSafeMicroLabText(value)) {
    throw new LearnInputValidationError(`${label} must be safe trimmed text (${min}..${max} chars)`)
  }
  assertCapstoneStandard20Clean(value, label)
  return value
}

/** Private-only owner workspace label sanitization — NEVER auto-approves public competence links. */
export function toPrivateWorkspaceLabels(
  milestone: Pick<Doc<'learnMilestones'>, 'title'>,
  objective: Pick<Doc<'learnObjectives'>, 'title' | 'capability'>,
): ApprovedCompetenceLabels | null {
  const parsed = approvedCompetenceLabelsSchema.safeParse({
    capabilityLabel: objective.capability?.trim() || objective.title.trim(),
    milestoneTitle: milestone.title.trim(),
  })
  if (
    !parsed.success
    || detectPublicLabelPrivacyViolation(parsed.data.capabilityLabel) !== null
    || detectPublicLabelPrivacyViolation(parsed.data.milestoneTitle) !== null
  ) {
    return null
  }
  try {
    assertCapstoneStandard20Clean(parsed.data, 'Private capstone labels')
    return parsed.data
  }
  catch {
    return null
  }
}

/**
 * Resolves public competence labels strictly from the server-controlled immutable
 * `learnM5CompetenceApprovedLabels` catalog or static `FLAGSHIP_STARTER_TRACKS` catalog.
 * Fails closed if no server-approved catalog entry exists, if it was revoked, OR if the
 * learner-editable blueprint milestone/objective text diverges from the server-approved wording.
 */
export async function resolveServerApprovedPublicLabelsInTx(
  ctx: ReadCtx,
  milestone: Pick<Doc<'learnMilestones'>, 'stableKey' | 'title'>,
  objective: Pick<Doc<'learnObjectives'>, 'stableKey' | 'title' | 'capability'>,
): Promise<ApprovedCompetenceLabels | null> {
  const msKey = milestone.stableKey?.trim()
  const objKey = objective.stableKey?.trim()
  if (!msKey || !objKey) return null

  const dbRows = await ctx.db
    .query('learnM5CompetenceApprovedLabels')
    .withIndex('by_milestoneStableKey_and_objectiveStableKey', q =>
      q.eq('milestoneStableKey', msKey).eq('objectiveStableKey', objKey))
    .take(2)
  if (dbRows.length > 1) return null

  let approved: ApprovedCompetenceLabels | null
  if (dbRows.length === 1) {
    const row = dbRows[0]!
    if (row.status !== 'approved' || row.revokedAtMs !== undefined) return null
    const parsed = approvedCompetenceLabelsSchema.safeParse({
      capabilityLabel: row.capabilityLabel,
      milestoneTitle: row.milestoneTitle,
    })
    if (
      !parsed.success
      || detectPublicLabelPrivacyViolation(parsed.data.capabilityLabel) !== null
      || detectPublicLabelPrivacyViolation(parsed.data.milestoneTitle) !== null
    ) {
      return null
    }
    try {
      assertCapstoneStandard20Clean(parsed.data, 'Server-approved public competence labels')
    }
    catch {
      return null
    }
    approved = parsed.data
  }
  else {
    approved = STATIC_STARTER_TRACK_APPROVED_LABELS.get(`${msKey}::${objKey}`) ?? null
  }
  if (!approved) return null

  // Reject any learner draft edit diverging from the immutable server-approved catalog label.
  const currentMilestoneTitle = milestone.title.trim()
  const currentCapabilityLabel = objective.capability?.trim() || objective.title.trim()
  if (currentMilestoneTitle !== approved.milestoneTitle || currentCapabilityLabel !== approved.capabilityLabel) {
    return null
  }
  return approved
}

export function assertPublicProjectionAllowlist(projection: PublicCompetenceVerificationProjection): PublicCompetenceVerificationProjection {
  for (const key of Object.keys(projection)) {
    if (!PUBLIC_ALLOWED_KEY_SET.has(key)) throw new LearnInputValidationError(`Disallowed public verification key: ${key}`)
  }
  assertCapstoneStandard20Clean(projection, 'Public competence verification projection')
  return projection
}

function collectLeafTextEntries(payload: unknown): LearnRubricEchoTextEntry[] {
  const entries: LearnRubricEchoTextEntry[] = []
  const seen = new WeakSet<object>()
  const walk = (value: unknown, path: string, depth: number): void => {
    if (value == null || depth > CAPSTONE_LIMITS.maxObjectScanDepth) return
    if (typeof value === 'string') {
      if (value.trim().length > 0) entries.push({ label: path, text: value })
      return
    }
    if (typeof value !== 'object') return
    if (seen.has(value)) return
    seen.add(value)
    if (Array.isArray(value)) {
      for (let i = 0; i < value.length; i++) walk(value[i], `${path}[${i}]`, depth + 1)
      return
    }
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      walk(v, `${path}.${k}`, depth + 1)
    }
  }
  walk(payload, '$', 0)
  if (entries.length >= 2) {
    entries.push({ label: '$<combined:space>', text: entries.map(e => e.text).join(' ') })
    entries.push({ label: '$<combined:tight>', text: entries.map(e => e.text).join('') })
  }
  return entries
}

export async function collectObjectiveStandard20GuardsInTx(
  ctx: ReadCtx,
  userId: string,
  learningVoidId: Id<'learningVoids'>,
  blueprintRevisionId: Id<'learnBlueprintRevisions'>,
  objectives: readonly Doc<'learnObjectives'>[],
  defenseOpportunityId?: Id<'learnAssessmentOpportunities'>,
): Promise<StoredStandard20Guards> {
  const rubrics: unknown[] = []
  const heldOutTexts: string[] = []
  const seenHeldOut = new Set<string>()
  const addHeldOut = (raw: string | undefined | null): void => {
    if (typeof raw !== 'string') return
    const trimmed = raw.trim()
    if (Array.from(trimmed).length < 4 || seenHeldOut.has(trimmed)) return
    seenHeldOut.add(trimmed)
    heldOutTexts.push(trimmed)
  }

  const objectiveIds = new Set<string>()
  for (const obj of objectives) {
    objectiveIds.add(String(obj._id))
    if (obj.assessmentContract !== undefined) {
      rubrics.push(obj.assessmentContract)
      const parsedContract = parseStructuredAssessmentRubric(obj.assessmentContract)
      if (parsedContract) {
        addHeldOut(parsedContract.instructions)
        for (const criterion of parsedContract.criteria) addHeldOut(criterion.description)
      }
      else if (typeof obj.assessmentContract === 'string') {
        addHeldOut(obj.assessmentContract)
      }
    }
  }

  const [items, specs, oppContents] = await Promise.all([
    ctx.db
      .query('learnMeasurementItems')
      .withIndex('by_userId_and_learningVoidId', q => q.eq('userId', userId).eq('learningVoidId', learningVoidId))
      .take(M5_CAPSTONE_BOUNDED_LIMITS.maxMeasurementItemsPerVoid + 1),
    ctx.db
      .query('learnMeasurementScoringSpecs')
      .withIndex('by_userId_and_learningVoidId', q => q.eq('userId', userId).eq('learningVoidId', learningVoidId))
      .take(M5_CAPSTONE_BOUNDED_LIMITS.maxScoringSpecsPerVoid + 1),
    defenseOpportunityId !== undefined
      ? ctx.db
          .query('sessionContent')
          .withIndex('by_userId_and_assessmentOpportunityId', q => q.eq('userId', userId).eq('assessmentOpportunityId', defenseOpportunityId))
          .take(M5_CAPSTONE_BOUNDED_LIMITS.maxSessionContentsPerOpportunity + 1)
      : Promise.resolve([] as Doc<'sessionContent'>[]),
  ])

  if (
    items.length > M5_CAPSTONE_BOUNDED_LIMITS.maxMeasurementItemsPerVoid
    || specs.length > M5_CAPSTONE_BOUNDED_LIMITS.maxScoringSpecsPerVoid
    || oppContents.length > M5_CAPSTONE_BOUNDED_LIMITS.maxSessionContentsPerOpportunity
  ) {
    return { overflow: true, rubrics: [], heldOutTexts: [] }
  }

  for (const item of items) {
    if (item.blueprintRevisionId !== blueprintRevisionId) continue
    if (objectiveIds.size > 0 && !objectiveIds.has(String(item.objectiveId))) continue
    addHeldOut(item.prompt)
    addHeldOut(item.declaredStimulus)
    for (const option of item.deliveredOptions ?? []) addHeldOut(option.text)
  }

  for (const spec of specs) {
    if (spec.blueprintRevisionId !== blueprintRevisionId) continue
    if (objectiveIds.size > 0 && !objectiveIds.has(String(spec.objectiveId))) continue
    addHeldOut(spec.referenceSolution)
    addHeldOut(spec.derivation)
    if (spec.payload?.kind === 'bounded_rubric') {
      rubrics.push({
        version: 'learn-v2.assessment.v1',
        kind: 'bounded_rubric',
        responseFormat: 'short_text',
        instructions: spec.payload.keyInsufficientReason || 'Score response against private criteria',
        passingScorePercent: 80,
        criteria: spec.payload.criteria,
      })
      for (const criterion of spec.payload.criteria) addHeldOut(criterion.description)
    }
    else if (spec.payload?.kind === 'keyed') {
      for (const set of spec.payload.acceptedSets) {
        for (const key of set) addHeldOut(key)
      }
    }
  }

  for (const content of oppContents) {
    if (content.assessmentRubricSnapshot !== undefined) {
      rubrics.push(content.assessmentRubricSnapshot)
      const parsed = parseStructuredAssessmentRubric(content.assessmentRubricSnapshot)
      if (parsed) {
        addHeldOut(parsed.instructions)
        for (const criterion of parsed.criteria) addHeldOut(criterion.description)
      }
    }
  }

  return { overflow: false, rubrics, heldOutTexts }
}

export function assertPayloadCleanAgainstStoredAssessments(
  payload: unknown,
  label: string,
  guards: StoredStandard20Guards,
): void {
  if (guards.overflow) {
    throw new LearnAccessError(`${label} cannot be verified because stored assessment scan overflowed`)
  }
  assertCapstoneStandard20Clean(
    payload,
    label,
    guards.heldOutTexts.length > 0 ? { heldOutTexts: guards.heldOutTexts } : undefined,
  )
  const echo = detectPrivateRubricEcho({
    rubrics: guards.rubrics,
    texts: collectLeafTextEntries(payload),
  })
  if (echo.leaked) {
    throw new LearnInputValidationError(
      `${label} failed Learn Standard #20 stored-rubric isolation (${echo.match.kind}) at ${echo.match.label}`,
    )
  }
}

/**
 * Strips Learn Standard `#20` scoring failure splits (`defense_score_below_threshold` and
 * `defense_essential_criteria_unmet`) from learner-facing award eligibility results so
 * `'defense_not_passed'` is the sole learner-facing defense failure reason (zero
 * `allEssentialCriteriaMet` / `scorePercent` threshold disclosure).
 */
export function sanitizeEligibilityForLearner(
  eligibility: CapstoneAwardEligibilityResult,
): LearnerSafeCapstoneAwardEligibilityResult {
  const sanitizedReasons: LearnerSafeCapstoneAwardBlockingReason[] = []
  const seen = new Set<LearnerSafeCapstoneAwardBlockingReason>()
  for (const reason of eligibility.blockingReasons) {
    const mapped: LearnerSafeCapstoneAwardBlockingReason =
      reason === 'defense_score_below_threshold' || reason === 'defense_essential_criteria_unmet'
        ? 'defense_not_passed'
        : reason
    if (!seen.has(mapped)) {
      seen.add(mapped)
      sanitizedReasons.push(mapped)
    }
  }
  return {
    eligible: eligibility.eligible,
    nextState: eligibility.nextState,
    blockingReasons: sanitizedReasons,
    withdrawnSourceCount: eligibility.withdrawnSourceCount,
    disclosureViolations: eligibility.disclosureViolations.map(v =>
      v.kind === 'forbidden_held_out_match'
        ? { ...v, key: null }
        : v,
    ),
  }
}

export async function toSha256Hex(raw: string | undefined, fallbackParts: readonly string[]): Promise<string> {
  if (raw && SHA256_HEX_RE.test(raw) && !ZERO_SHA256_RE.test(raw)) return raw
  return (await privacyDigest(raw ? ['m5-sha256:v1', raw] : ['m5-sha256:v1', ...fallbackParts])).replace(/^sha256:/u, '')
}

export async function findOwnerUserRowInTx(ctx: ReadCtx, userId: string): Promise<Doc<'users'> | null> {
  return singleOrThrow(
    await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', userId)).take(2),
    'user authority',
  )
}

export async function resolveOwnerUserRowInTx(ctx: ReadCtx, userId: string): Promise<Doc<'users'>> {
  const ownerRow = await findOwnerUserRowInTx(ctx, userId)
  if (!ownerRow) throw new LearnAccessError('Owner user record is required for Applied Capstones access')
  if (await hasAccountDeletionTombstone(ctx, ownerRow.tokenIdentifier)) {
    throw new LearnAccessError('Account deletion is active or completed')
  }
  return ownerRow
}

export async function markOwnerHasM5CapstoneRecords(ctx: MutationCtx, userId: string): Promise<Doc<'users'>> {
  const ownerRow = await resolveOwnerUserRowInTx(ctx, userId)
  if (ownerRow.hasM5CapstoneRecords !== true) await ctx.db.patch(ownerRow._id, { hasM5CapstoneRecords: true })
  return ownerRow
}

export async function resolveOwnedScopeInTx(
  ctx: ReadCtx,
  userId: string,
  learningVoidId: Id<'learningVoids'>,
  blueprintRevisionId?: Id<'learnBlueprintRevisions'>,
  milestoneId?: Id<'learnMilestones'>,
  objectiveId?: Id<'learnObjectives'>,
): Promise<{
  readonly learningVoid: Doc<'learningVoids'>
  readonly blueprintRevision: Doc<'learnBlueprintRevisions'>
  readonly blueprint: Doc<'learnBlueprints'>
  readonly milestone: Doc<'learnMilestones'> | null
  readonly objective: Doc<'learnObjectives'> | null
} | null> {
  const learningVoid = await ctx.db.get(learningVoidId)
  if (!learningVoid || learningVoid.userId !== userId || hasStoredPilotScope(learningVoid) || learningVoid.status === 'archived') return null
  if (!(await getLiveFolder(ctx, userId, learningVoid.folderId))) return null
  const targetRevId = blueprintRevisionId ?? learningVoid.activeBlueprintRevisionId
  if (!targetRevId) return null
  const blueprintRevision = await ctx.db.get(targetRevId)
  if (
    !blueprintRevision
    || blueprintRevision.userId !== userId
    || blueprintRevision.learningVoidId !== learningVoidId
    || hasStoredPilotScope(blueprintRevision)
  ) {
    return null
  }
  const blueprint = await ctx.db.get(blueprintRevision.blueprintId)
  if (!blueprint || blueprint.userId !== userId || blueprint.learningVoidId !== learningVoidId || hasStoredPilotScope(blueprint)) return null
  let milestone: Doc<'learnMilestones'> | null = null
  if (milestoneId !== undefined) {
    const m = await ctx.db.get(milestoneId)
    if (!m || m.userId !== userId || m.blueprintRevisionId !== blueprintRevision._id) return null
    milestone = m
  }
  let objective: Doc<'learnObjectives'> | null = null
  if (objectiveId !== undefined) {
    const o = await ctx.db.get(objectiveId)
    if (!o || o.userId !== userId || o.blueprintRevisionId !== blueprintRevision._id || hasStoredPilotScope(o)) return null
    if (milestone && o.milestoneId !== undefined && o.milestoneId !== milestone._id) return null
    objective = o
  }
  return { learningVoid, blueprintRevision, blueprint, milestone, objective }
}

const isSnapWithdrawn = (snap: Doc<'learnSourceSnapshots'>): boolean => {
  const eff = snap.effectiveStatus ?? snap.status
  return (
    snap.evidencePurgedAt !== undefined
    || snap.rightsStatus === 'prohibited'
    || snap.status === 'unavailable'
    || snap.status === 'rejected'
    || eff === 'unavailable'
    || eff === 'rejected'
  )
}

function parsePinnedSourceSnapshotIds(ctx: ReadCtx, rawJson: string | undefined): Id<'learnSourceSnapshots'>[] | null {
  if (rawJson === undefined) return []
  let parsed: unknown
  try {
    parsed = JSON.parse(rawJson)
  }
  catch {
    return null
  }
  if (!Array.isArray(parsed) || parsed.length > M5_CAPSTONE_BOUNDED_LIMITS.maxPinnedAttemptSnapshots) return null
  const seen = new Set<string>()
  const out: Id<'learnSourceSnapshots'>[] = []
  for (const item of parsed) {
    const id = typeof item === 'string' ? ctx.db.normalizeId('learnSourceSnapshots', item) : null
    if (!id) return null
    if (!seen.has(String(id))) {
      seen.add(String(id))
      out.push(id)
    }
  }
  return out
}

/**
 * Authoritative live T0 source snapshot qualification check aligned with
 * `convex/lib/learnV2ApplicationAuthority.ts:verifyLiveT0SourceSnapshot` and
 * `convex/lib/learnV2ResponsePrivacy.ts:sourceBodyAuthority`.
 */
export async function verifyLiveT0SourceSnapshotInTx(
  ctx: ReadCtx,
  userId: string,
  learningVoid: VoidAuditRef,
  snapshotId: Id<'learnSourceSnapshots'>,
  cache: Map<string, SnapCheck>,
): Promise<SnapCheck> {
  const cached = cache.get(String(snapshotId))
  if (cached) return cached
  const fail = (overflow = false, canonicalUrl: string | null = null): SnapCheck => {
    const r: SnapCheck = { ok: false, overflow, canonicalUrl, digest: null, revision: null, recordRevision: null }
    cache.set(String(snapshotId), r)
    return r
  }

  const snap = await ctx.db.get(snapshotId)
  if (
    !snap
    || snap.userId !== userId
    || snap.learningVoidId !== learningVoid._id
    || hasStoredPilotScope(snap)
    || snap.status !== 'user_accepted'
    || snap.effectiveStatus !== 'user_accepted'
    || snap.conflictStatus !== 'clear'
    || snap.evidencePurgedAt !== undefined
    || snap.rightsStatus === 'prohibited'
  ) {
    return fail()
  }

  const identity = await ctx.db.get(snap.sourceIdentityId)
  if (
    !identity
    || identity.userId !== userId
    || identity.learningVoidId !== learningVoid._id
    || hasStoredPilotScope(identity)
    || identity.tombstonedAt !== undefined
  ) {
    return fail()
  }

  let canonicalUrl: string | null = null
  if (identity.origin === 'folder_document') {
    if (!identity.folderDocumentId) return fail()
    const doc = await ctx.db.get(identity.folderDocumentId)
    if (
      !doc
      || doc.userId !== userId
      || hasStoredPilotScope(doc)
      || doc.status !== 'success'
      || !documentMatchesSnapshot(doc, snap)
      || !(await getLiveFolder(ctx, userId, doc.folderId))
    ) {
      return fail()
    }
  }
  else {
    // Public/web sources must be explicitly rights-permitted and live in both canonical & representation authority.
    if (snap.rightsStatus !== 'permitted') return fail()
    if (await isDownstreamPublicSourceWithdrawn(ctx, snap, identity, { forceCanonicalCheck: true, learningVoid })) {
      return fail()
    }
    const rawUrl = identity.canonicalUrl ?? snap.privateLocator ?? snap.publicLocator ?? identity.privateLocator ?? identity.publicLocator
    if (!rawUrl || !isValidMicroLabHttpsUrl(rawUrl)) return fail()
    canonicalUrl = normalizeCanonicalSourceUrl(rawUrl)
    const pathAuth = await readAuthority(ctx, canonicalUrl)
    const reprAuth = await readRepresentationAuthority(ctx, canonicalUrl, pathAuth?.cache ?? null)
    if (!pathAuth || !reprAuth || pathAuth.denied || reprAuth.denied) return fail(false, canonicalUrl)
  }

  // Bounded N+1 excerpt authority check for this snapshot.
  const excerpts = await ctx.db
    .query('learnSourceExcerpts')
    .withIndex('by_userId_and_sourceSnapshotId', q => q.eq('userId', userId).eq('sourceSnapshotId', snap._id))
    .take(M5_CAPSTONE_BOUNDED_LIMITS.maxExcerptsPerSnapshot + 1)
  if (excerpts.length > M5_CAPSTONE_BOUNDED_LIMITS.maxExcerptsPerSnapshot) return fail(true, canonicalUrl)
  for (const ex of excerpts) {
    if (
      ex.userId !== userId
      || hasStoredPilotScope(ex)
      || ex.evidencePurgedAt !== undefined
      || ex.rightsStatus === 'prohibited'
      || (identity.origin !== 'folder_document' && ex.rightsStatus !== 'permitted')
    ) {
      return fail(false, canonicalUrl)
    }
  }

  const ok: SnapCheck = {
    ok: true,
    overflow: false,
    canonicalUrl,
    digest: await toSha256Hex(snap.contentHash, ['snap', String(snap._id), String(snap.revision)]),
    revision: snap.revision,
    recordRevision: snap.recordRevision ?? 1,
  }
  cache.set(String(snapshotId), ok)
  return ok
}

export async function collectVoidWithdrawalContextInTx(
  ctx: ReadCtx,
  userId: string,
  learningVoid: VoidAuditRef,
  candidateUrls: readonly string[],
): Promise<{
  readonly liveAuthorityByUrl: Map<string, LiveCanonicalUrlAuthority>
  readonly voidWithdrawnUrls: ReadonlySet<string>
  readonly overflow: boolean
}> {
  const uniqueUrls = normalizeUniqueUrls(candidateUrls)
  const liveAuthorityByUrl = new Map<string, LiveCanonicalUrlAuthority>()
  const withdrawn = new Set<string>()
  for (const url of uniqueUrls) {
    const pathAuth = await readAuthority(ctx, url)
    const reprAuth = await readRepresentationAuthority(ctx, url, pathAuth?.cache ?? null)
    const entry: LiveCanonicalUrlAuthority = !pathAuth || !reprAuth
      ? { canonicalUrl: url, pathRightsRevision: 0, representationRightsRevision: 0, denied: true }
      : {
          canonicalUrl: url,
          pathRightsRevision: pathAuth.revision,
          representationRightsRevision: reprAuth.revision,
          denied: pathAuth.denied || reprAuth.denied,
        }
    liveAuthorityByUrl.set(url, entry)
    if (entry.denied) withdrawn.add(url)
  }
  if (uniqueUrls.length === 0) return { liveAuthorityByUrl, voidWithdrawnUrls: withdrawn as ReadonlySet<string>, overflow: false }

  const identities = await ctx.db
    .query('learnSourceIdentities')
    .withIndex('by_userId_and_learningVoidId', q => q.eq('userId', userId).eq('learningVoidId', learningVoid._id))
    .take(M5_CAPSTONE_BOUNDED_LIMITS.maxSourceIdentitiesPerVoid + 1)
  if (identities.length > M5_CAPSTONE_BOUNDED_LIMITS.maxSourceIdentitiesPerVoid) {
    for (const u of uniqueUrls) withdrawn.add(u)
    return { liveAuthorityByUrl, voidWithdrawnUrls: withdrawn as ReadonlySet<string>, overflow: true }
  }
  for (const identity of identities) {
    const idUrl = identity.canonicalUrl ?? identity.privateLocator ?? identity.publicLocator
    if (!idUrl) continue
    const matched = uniqueUrls.filter(c => isCanonicalSourceUrlWithdrawn(c, buildWithdrawnCanonicalUrlIndex([idUrl])))
    if (matched.length === 0) continue
    const markAll = () => {
      if (isValidMicroLabHttpsUrl(idUrl)) withdrawn.add(normalizeCanonicalSourceUrl(idUrl))
      for (const u of matched) withdrawn.add(u)
    }
    if (identity.tombstonedAt !== undefined) {
      markAll()
      continue
    }
    const snapshots = await ctx.db
      .query('learnSourceSnapshots')
      .withIndex('by_userId_and_sourceIdentityId_and_revision', q => q.eq('userId', userId).eq('sourceIdentityId', identity._id))
      .order('desc')
      .take(M5_CAPSTONE_BOUNDED_LIMITS.maxSnapshotsPerIdentity + 1)
    if (snapshots.length > M5_CAPSTONE_BOUNDED_LIMITS.maxSnapshotsPerIdentity) {
      for (const u of uniqueUrls) withdrawn.add(u)
      return { liveAuthorityByUrl, voidWithdrawnUrls: withdrawn as ReadonlySet<string>, overflow: true }
    }
    for (const snap of snapshots) {
      if (isSnapWithdrawn(snap) || await isDownstreamPublicSourceWithdrawn(ctx, snap, identity, { forceCanonicalCheck: true, learningVoid })) {
        markAll()
        break
      }
    }
  }
  return { liveAuthorityByUrl, voidWithdrawnUrls: withdrawn as ReadonlySet<string>, overflow: false }
}

export function evaluateRowWithdrawnUrls(
  rowUrls: readonly string[],
  sourceAuthorityPins: readonly CapstoneSourceAuthorityPin[] | undefined,
  liveAuthorityByUrl: ReadonlyMap<string, LiveCanonicalUrlAuthority>,
  voidWithdrawnUrls: ReadonlySet<string>,
): ReadonlySet<string> {
  const allUrls = normalizeUniqueUrls([...rowUrls, ...(sourceAuthorityPins?.map(p => p.canonicalUrl) ?? [])])
  const rowWithdrawn = new Set<string>()
  if (allUrls.length === 0) return rowWithdrawn
  const voidIndex = buildWithdrawnCanonicalUrlIndex(voidWithdrawnUrls)
  const pinsByKey = new Map<string, CapstoneSourceAuthorityPin>()
  for (const pin of sourceAuthorityPins ?? []) {
    const normalized = normalizeCanonicalSourceUrl(pin.canonicalUrl)
    if (pinsByKey.has(normalized)) rowWithdrawn.add(normalized)
    else pinsByKey.set(normalized, pin)
  }
  for (const url of allUrls) {
    if (isCanonicalSourceUrlWithdrawn(url, voidIndex)) {
      rowWithdrawn.add(url)
      continue
    }
    const live = liveAuthorityByUrl.get(url)
    const pin = pinsByKey.get(url)
    if (
      !live
      || live.denied
      || sourceAuthorityPins === undefined
      || !pin
      || pin.pathRightsRevision === null
      || pin.representationRightsRevision === null
      || live.pathRightsRevision !== pin.pathRightsRevision
      || live.representationRightsRevision !== pin.representationRightsRevision
    ) {
      rowWithdrawn.add(url)
    }
  }
  return rowWithdrawn
}

export function buildSourceAuthorityPinsFromLive(
  urls: readonly string[],
  liveAuthorityByUrl: ReadonlyMap<string, LiveCanonicalUrlAuthority>,
): CapstoneSourceAuthorityPin[] {
  return normalizeUniqueUrls(urls).map((url) => {
    const live = liveAuthorityByUrl.get(url)
    if (!live || live.denied) throw new LearnAccessError('Cannot pin denied or unresolved canonical source authority')
    return {
      canonicalUrl: url,
      pathRightsRevision: live.pathRightsRevision,
      representationRightsRevision: live.representationRightsRevision,
    }
  })
}

export async function verifySubmissionAndAttemptEvidenceInTx(
  ctx: ReadCtx,
  userId: string,
  learningVoid: VoidAuditRef,
  submissionId: Id<'learnResponses'>,
  attemptId: Id<'masteryAttempts'> | null,
  snapCache: Map<string, SnapCheck>,
): Promise<
  | {
    readonly ok: false
    readonly withdrawn: true
    readonly overflow: boolean
    readonly verifiedT0Count: number
    readonly snapshotIds: Id<'learnSourceSnapshots'>[]
    readonly snapshotDigests: string[]
    readonly sourceDeps: CapstoneSourceDependency[]
  }
  | {
    readonly ok: true
    readonly withdrawn: false
    readonly overflow: false
    readonly verifiedT0Count: number
    readonly snapshotIds: Id<'learnSourceSnapshots'>[]
    readonly snapshotDigests: string[]
    readonly sourceDeps: CapstoneSourceDependency[]
  }
> {
  const fail = (overflow: boolean) => ({
    ok: false as const,
    withdrawn: true as const,
    overflow,
    verifiedT0Count: 0,
    snapshotIds: [] as Id<'learnSourceSnapshots'>[],
    snapshotDigests: [] as string[],
    sourceDeps: [] as CapstoneSourceDependency[],
  })

  const submission = await ctx.db.get(submissionId)
  if (
    !submission
    || submission.userId !== userId
    || hasStoredPilotScope(submission)
    || submission.evidenceStatus !== 'available'
    || submission.invalidatedAt !== undefined
    || submission.currentEligibility !== 'eligible'
  ) {
    return fail(false)
  }

  const snapshotIds: Id<'learnSourceSnapshots'>[] = []
  const snapshotDigests: string[] = []
  const sourceDeps: CapstoneSourceDependency[] = []
  const seenSnaps = new Set<string>()
  let verifiedT0Count = 0

  const addLiveT0Snap = async (
    snapId: Id<'learnSourceSnapshots'>,
    expectedPins?: { readonly revision: number, readonly recordRevision: number },
  ): Promise<'ok' | 'fail' | 'overflow'> => {
    const res = await verifyLiveT0SourceSnapshotInTx(ctx, userId, learningVoid, snapId, snapCache)
    if (res.overflow) return 'overflow'
    if (!res.ok) return 'fail'
    if (expectedPins && (res.revision !== expectedPins.revision || res.recordRevision !== expectedPins.recordRevision)) {
      return 'fail'
    }
    if (!seenSnaps.has(String(snapId))) {
      seenSnaps.add(String(snapId))
      snapshotIds.push(snapId)
      if (res.digest) snapshotDigests.push(res.digest)
      if (res.canonicalUrl) sourceDeps.push({ canonicalUrl: res.canonicalUrl, sourceSnapshotId: toStableId(String(snapId)) })
    }
    verifiedT0Count += 1
    return 'ok'
  }

  // 1. Bounded owner-scoped `learnResponseEvidenceLinks` scan with N+1 overflow sentinel & pinned revision checks.
  const links = await ctx.db
    .query('learnResponseEvidenceLinks')
    .withIndex('by_userId_and_submissionId', q => q.eq('userId', userId).eq('submissionId', submissionId))
    .take(M5_CAPSTONE_BOUNDED_LIMITS.maxEvidenceLinksPerSubmission + 1)
  if (links.length > M5_CAPSTONE_BOUNDED_LIMITS.maxEvidenceLinksPerSubmission) return fail(true)
  if (submission.scopeKind === 'v2' && links.length === 0) return fail(false)

  for (const link of links) {
    if (link.userId !== userId || link.invalidatedAt !== undefined || link.evidenceStatus !== 'available') return fail(false)
    if (link.dependency.kind === 'snapshot') {
      const snapStatus = await addLiveT0Snap(link.dependency.sourceSnapshotId, {
        revision: link.dependency.sourceSnapshotRevision,
        recordRevision: link.dependency.sourceRecordRevision,
      })
      if (snapStatus !== 'ok') return fail(snapStatus === 'overflow')
    }
    else if (link.dependency.kind === 'document') {
      const doc = await ctx.db.get(link.dependency.documentId)
      if (
        !doc
        || doc.userId !== userId
        || hasStoredPilotScope(doc)
        || doc.status !== 'success'
        || !documentHasCurrentRevision(doc, link.dependency.sourceRevision)
        || !(await getLiveFolder(ctx, userId, doc.folderId))
      ) {
        return fail(false)
      }
      verifiedT0Count += 1
    }
    else {
      if (!(await getLiveFolder(ctx, userId, link.dependency.folderId))) return fail(false)
      verifiedT0Count += 1
    }
  }

  // 2. Linked `masteryAttempts` session-content & pinned `sourceSnapshotIdsJson` bounded T0 checks.
  if (attemptId) {
    const attempt = await ctx.db.get(attemptId)
    if (!attempt || attempt.userId !== userId || hasStoredPilotScope(attempt)) return fail(false)
    if (attempt.sessionContentId !== undefined) {
      const proofContent = await ctx.db.get(attempt.sessionContentId)
      if (!proofContent || proofContent.userId !== userId || hasStoredPilotScope(proofContent)) return fail(false)
      const contentSources = await readLearnV2ContentEvidenceSources(ctx, userId, proofContent, learningVoid._id)
      if (!contentSources) return fail(false)
      if (contentSources.size > M5_CAPSTONE_BOUNDED_LIMITS.maxPinnedAttemptSnapshots) return fail(true)
      for (const sourceId of contentSources) {
        const snapStatus = await addLiveT0Snap(sourceId)
        if (snapStatus !== 'ok') return fail(snapStatus === 'overflow')
      }
    }
    if (attempt.sourceSnapshotIdsJson !== undefined) {
      const pinnedIds = parsePinnedSourceSnapshotIds(ctx, attempt.sourceSnapshotIdsJson)
      if (!pinnedIds) return fail(true)
      for (const snapId of pinnedIds) {
        const snapStatus = await addLiveT0Snap(snapId)
        if (snapStatus !== 'ok') return fail(snapStatus === 'overflow')
      }
    }
  }

  if (verifiedT0Count === 0) return fail(false)
  return { ok: true as const, withdrawn: false as const, overflow: false as const, verifiedT0Count, snapshotIds, snapshotDigests, sourceDeps }
}

export async function resolveObjectiveLadderLiveInTx(
  ctx: ReadCtx,
  userId: string,
  learningVoid: VoidAuditRef,
  blueprintRevisionId: Id<'learnBlueprintRevisions'>,
  objectiveId: Id<'learnObjectives'>,
  snapCache: Map<string, SnapCheck>,
): Promise<LiveLadderCheck> {
  const rows = await ctx.db
    .query('learnMasteryLadderRecords')
    .withIndex('by_userId_and_blueprintRevisionId_and_objectiveId', q =>
      q.eq('userId', userId).eq('blueprintRevisionId', blueprintRevisionId).eq('objectiveId', objectiveId))
    .take(2)
  if (rows.length > 1) {
    return {
      objectiveId,
      rung: 'needs_review',
      liveReadiness: false,
      evidenceAvailability: 'evidence_unavailable',
      withdrawn: false,
      overflow: true,
      canonicalUrls: [],
      snapshotIds: [],
    }
  }
  const rec = rows[0]
  if (!rec || rec.learningVoidId !== learningVoid._id) {
    return {
      objectiveId,
      rung: 'unseen',
      liveReadiness: false,
      evidenceAvailability: 'evidence_unavailable',
      withdrawn: false,
      overflow: false,
      canonicalUrls: [],
      snapshotIds: [],
    }
  }
  const suppressed = (overflow: boolean): LiveLadderCheck => ({
    objectiveId,
    rung: rec.rung,
    liveReadiness: false,
    evidenceAvailability: 'source_withdrawn_suppressed',
    withdrawn: true,
    overflow,
    canonicalUrls: [],
    snapshotIds: [],
  })

  const canonicalUrls: string[] = []
  const snapshotIds: Id<'learnSourceSnapshots'>[] = []

  const basisRefs = [...rec.independentBasis, ...rec.retainedBasis]
  const submissionIds = [
    ...new Set([
      ...(rec.practisingEvidenceSubmissionId ? [rec.practisingEvidenceSubmissionId] : []),
      ...basisRefs.map(r => r.submissionId),
    ]),
  ]
  if (submissionIds.length > M5_CAPSTONE_BOUNDED_LIMITS.maxLadderBasisAttempts) return suppressed(true)
  const attemptBySub = new Map(basisRefs.map(r => [String(r.submissionId), r.attemptId] as const))
  for (const subId of submissionIds) {
    const ev = await verifySubmissionAndAttemptEvidenceInTx(ctx, userId, learningVoid, subId, attemptBySub.get(String(subId)) ?? null, snapCache)
    if (!ev.ok) return suppressed(ev.overflow)
    snapshotIds.push(...ev.snapshotIds)
    canonicalUrls.push(...ev.sourceDeps.map(d => d.canonicalUrl))
  }

  const deps = await ctx.db
    .query('learnMasteryLadderDependencies')
    .withIndex('by_userId_and_ladderRecordId', q => q.eq('userId', userId).eq('ladderRecordId', rec._id))
    .take(M5_CAPSTONE_BOUNDED_LIMITS.maxLadderDepsPerRecord + 1)
  if (deps.length > M5_CAPSTONE_BOUNDED_LIMITS.maxLadderDepsPerRecord) return suppressed(true)
  for (const dep of deps) {
    if (dep.invalidatedAt !== undefined) return suppressed(false)
    if (dep.submissionId !== undefined) {
      const ev = await verifySubmissionAndAttemptEvidenceInTx(ctx, userId, learningVoid, dep.submissionId, dep.attemptId ?? null, snapCache)
      if (!ev.ok) return suppressed(ev.overflow)
      snapshotIds.push(...ev.snapshotIds)
      canonicalUrls.push(...ev.sourceDeps.map(d => d.canonicalUrl))
    }
    if (dep.sourceExcerptId !== undefined) {
      const ex = await ctx.db.get(dep.sourceExcerptId)
      if (!ex || ex.userId !== userId || hasStoredPilotScope(ex) || ex.evidencePurgedAt !== undefined || ex.rightsStatus === 'prohibited') {
        return suppressed(false)
      }
      if (dep.sourceSnapshotId !== undefined && dep.sourceSnapshotId !== ex.sourceSnapshotId) return suppressed(false)
      const s = await verifyLiveT0SourceSnapshotInTx(ctx, userId, learningVoid, ex.sourceSnapshotId, snapCache)
      if (!s.ok) return suppressed(s.overflow)
      snapshotIds.push(ex.sourceSnapshotId)
      if (s.canonicalUrl) canonicalUrls.push(s.canonicalUrl)
    }
    else if (dep.sourceSnapshotId !== undefined) {
      const s = await verifyLiveT0SourceSnapshotInTx(ctx, userId, learningVoid, dep.sourceSnapshotId, snapCache)
      if (!s.ok) return suppressed(s.overflow)
      if (dep.dependencyKind === 'source_snapshot' && s.revision !== dep.pinnedRevision) return suppressed(false)
      snapshotIds.push(dep.sourceSnapshotId)
      if (s.canonicalUrl) canonicalUrls.push(s.canonicalUrl)
    }
  }

  const mappedAvailability: CapstoneEvidenceAvailability =
    rec.evidenceAvailability === 'available'
      ? 'available'
      : (rec.evidenceAvailability === 'stale' ? 'stale' : 'evidence_unavailable')
  return {
    objectiveId,
    rung: rec.rung,
    liveReadiness: rec.liveReadiness === true && rec.revokedAtUtcMs === undefined && mappedAvailability === 'available',
    evidenceAvailability: mappedAvailability,
    withdrawn: false,
    overflow: false,
    canonicalUrls: normalizeUniqueUrls(canonicalUrls),
    snapshotIds,
  }
}

export async function resolvePrerequisiteObjectivesInTx(
  ctx: ReadCtx,
  userId: string,
  blueprintRevisionId: Id<'learnBlueprintRevisions'>,
  milestoneId: Id<'learnMilestones'>,
  objectiveId: Id<'learnObjectives'>,
): Promise<{ readonly overflow: boolean, readonly objectives: Doc<'learnObjectives'>[] }> {
  const [explicitLinks, milestoneObjs] = await Promise.all([
    ctx.db
      .query('learnObjectivePrerequisites')
      .withIndex('by_userId_and_blueprintRevisionId_and_objectiveId', q =>
        q.eq('userId', userId).eq('blueprintRevisionId', blueprintRevisionId).eq('objectiveId', objectiveId))
      .take(M5_CAPSTONE_BOUNDED_LIMITS.maxPrerequisitesPerMilestone + 1),
    ctx.db
      .query('learnObjectives')
      .withIndex('by_userId_and_milestoneId_and_order', q => q.eq('userId', userId).eq('milestoneId', milestoneId))
      .take(M5_CAPSTONE_BOUNDED_LIMITS.maxPrerequisitesPerMilestone + 1),
  ])
  if (
    explicitLinks.length > M5_CAPSTONE_BOUNDED_LIMITS.maxPrerequisitesPerMilestone
    || milestoneObjs.length > M5_CAPSTONE_BOUNDED_LIMITS.maxPrerequisitesPerMilestone
  ) {
    return { overflow: true, objectives: [] }
  }
  const byId = new Map<string, Doc<'learnObjectives'>>()
  for (const link of explicitLinks) {
    const obj = await ctx.db.get(link.prerequisiteObjectiveId)
    if (obj && obj.userId === userId && obj.blueprintRevisionId === blueprintRevisionId && !hasStoredPilotScope(obj)) {
      byId.set(String(obj._id), obj)
    }
  }
  for (const obj of milestoneObjs) {
    if (obj.userId === userId && obj.blueprintRevisionId === blueprintRevisionId && !hasStoredPilotScope(obj)) {
      byId.set(String(obj._id), obj)
    }
  }
  if (byId.size === 0) {
    const target = await ctx.db.get(objectiveId)
    if (target && target.userId === userId && target.blueprintRevisionId === blueprintRevisionId && !hasStoredPilotScope(target)) {
      byId.set(String(target._id), target)
    }
  }
  const objectives = [...byId.values()].sort((a, b) => a.order - b.order)
  return objectives.length > M5_CAPSTONE_BOUNDED_LIMITS.maxPrerequisitesPerMilestone
    ? { overflow: true, objectives: [] }
    : { overflow: false, objectives }
}

export function deduplicateObjectives(
  objectives: readonly (Doc<'learnObjectives'> | null | undefined)[],
): Doc<'learnObjectives'>[] {
  const byId = new Map<string, Doc<'learnObjectives'>>()
  for (const obj of objectives) {
    if (obj) byId.set(String(obj._id), obj)
  }
  return [...byId.values()]
}

export async function verifyOpportunityAssessmentPinsInTx(
  ctx: ReadCtx,
  userId: string,
  learningVoidId: Id<'learningVoids'>,
  blueprintRevisionId: Id<'learnBlueprintRevisions'>,
  objectiveId: Id<'learnObjectives'>,
  opportunity: Doc<'learnAssessmentOpportunities'>,
): Promise<{ readonly ok: true, readonly caseId: Id<'learnAssessmentCases'> } | { readonly ok: false, readonly reason: string }> {
  const pins = opportunity.assessmentPins
  const caseId = pins.kind === 'measurement' ? pins.itemPins.caseId : pins.caseId
  const assessmentCase = await ctx.db.get(caseId)
  if (!assessmentCase || assessmentCase.userId !== userId || hasStoredPilotScope(assessmentCase)) {
    return { ok: false, reason: 'defense_case_unavailable' }
  }
  if (pins.kind === 'measurement') {
    const [item, scoringSpec, family] = await Promise.all([
      ctx.db.get(pins.itemPins.itemId),
      ctx.db.get(pins.itemPins.scoringSpecId),
      ctx.db.get(pins.itemPins.familyId),
    ])
    if (
      !item
      || item.userId !== userId
      || hasStoredPilotScope(item)
      || item.learningVoidId !== learningVoidId
      || item.blueprintRevisionId !== blueprintRevisionId
      || item.objectiveId !== objectiveId
      || item.evidenceStatus !== 'available'
      || item.invalidatedAt !== undefined
      || !scoringSpec
      || scoringSpec.userId !== userId
      || hasStoredPilotScope(scoringSpec)
      || scoringSpec.learningVoidId !== learningVoidId
      || scoringSpec.blueprintRevisionId !== blueprintRevisionId
      || scoringSpec.objectiveId !== objectiveId
      || scoringSpec.evidenceStatus !== 'available'
      || scoringSpec.invalidatedAt !== undefined
      || !family
      || family.userId !== userId
      || hasStoredPilotScope(family)
      || family.learningVoidId !== learningVoidId
      || family.blueprintRevisionId !== blueprintRevisionId
      || family.objectiveId !== objectiveId
      || family.evidenceStatus !== 'available'
      || family.invalidatedAt !== undefined
    ) {
      return { ok: false, reason: 'defense_opportunity_unavailable' }
    }
  }
  return { ok: true, caseId }
}

function validateDefenseSubmissionBinding(
  submission: Doc<'learnResponses'> | null,
  userId: string,
  learningVoid: VoidAuditRef,
  artifact: Doc<'learnM5CapstoneArtifacts'>,
  boundOpportunity: Doc<'learnAssessmentOpportunities'>,
  binding: NonNullable<Doc<'learnM5CapstoneArtifacts'>['defenseHandoffBinding']>,
) {
  if (
    !submission || submission.userId !== userId || hasStoredPilotScope(submission) || submission.scopeKind !== 'v2'
    || submission.learningVoidId !== learningVoid._id || submission.blueprintRevisionId !== artifact.blueprintRevisionId
    || submission.objectiveId !== artifact.objectiveId || !('assessmentOpportunityId' in submission)
  ) {
    return { ok: false as const, reason: 'defense_submission_not_found' }
  }
  if (submission.assessmentOpportunityId !== artifact.defenseOpportunityId) return { ok: false as const, reason: 'defense_opportunity_mismatch' }
  if (boundOpportunity.submissionId !== undefined && boundOpportunity.submissionId !== submission._id) return { ok: false as const, reason: 'defense_submission_mismatch' }
  if (submission.acceptedAt < artifact.attachedAtMs) return { ok: false as const, reason: 'defense_predates_deliverable' }
  if (artifact.defenseHandoffOpenedAtMs === undefined || submission.acceptedAt < artifact.defenseHandoffOpenedAtMs || submission.acceptedAt < binding.openedAtMs) {
    return { ok: false as const, reason: 'defense_predates_handoff' }
  }
  if (submission.evidenceStatus !== 'available' || submission.invalidatedAt !== undefined || submission.currentEligibility !== 'eligible') {
    return { ok: false as const, reason: 'defense_submission_ineligible' }
  }
  return { ok: true as const, submission }
}

/**
 * Authoritative persisted defense handoff validator.
 * Validates persisted handoff completeness (`defenseOpportunityId`, `defenseHandoffOpenedAtMs`,
 * `defenseHandoffBinding`), immutable binding integrity against the capstone artifact, live
 * `learnAssessmentOpportunities` state, single-use opportunity binding, pinned assessment items,
 * and (when requested for pending handoffs) any linked opportunity submission/attempt/scoring evidence.
 */
export async function validatePersistedDefenseHandoffInTx(
  ctx: ReadCtx,
  userId: string,
  learningVoid: VoidAuditRef,
  artifact: Doc<'learnM5CapstoneArtifacts'>,
  snapCache: Map<string, SnapCheck>,
  options?: { readonly verifyLinkedOpportunityEvidence?: boolean },
): Promise<
  | { readonly ok: false, readonly reason: string, readonly overflow: boolean }
  | {
    readonly ok: true
    readonly boundOpportunity: Doc<'learnAssessmentOpportunities'>
    readonly binding: NonNullable<Doc<'learnM5CapstoneArtifacts'>['defenseHandoffBinding']>
    readonly caseId: Id<'learnAssessmentCases'>
    readonly canonicalUrls: string[]
    readonly snapshotIds: Id<'learnSourceSnapshots'>[]
    readonly withdrawn: boolean
  }
> {
  if (
    artifact.lifecycleState === 'artifact_attached'
    || artifact.lifecycleState === 'local_outcome_recorded'
    || artifact.defenseOpportunityId === undefined
    || artifact.defenseHandoffOpenedAtMs === undefined
    || artifact.defenseHandoffBinding === undefined
  ) {
    return { ok: false, reason: 'defense_handoff_binding_missing', overflow: false }
  }
  const binding = artifact.defenseHandoffBinding
  if (binding.capstoneId !== artifact.capstoneId) {
    return { ok: false, reason: 'defense_capstone_mismatch', overflow: false }
  }
  if (binding.artifactRevision !== artifact.artifactRevision) {
    return { ok: false, reason: 'defense_artifact_revision_mismatch', overflow: false }
  }
  if (binding.deliverableSha256 !== artifact.deliverableSha256) {
    return { ok: false, reason: 'defense_deliverable_digest_mismatch', overflow: false }
  }
  if (binding.assessmentRevision !== artifact.assessmentRevision) {
    return { ok: false, reason: 'defense_assessment_revision_mismatch', overflow: false }
  }
  if (binding.openedAtMs !== artifact.defenseHandoffOpenedAtMs) {
    return { ok: false, reason: 'defense_handoff_binding_mismatch', overflow: false }
  }

  const boundOpportunity = await ctx.db.get(artifact.defenseOpportunityId)
  if (
    !boundOpportunity
    || boundOpportunity.userId !== userId
    || hasStoredPilotScope(boundOpportunity)
    || boundOpportunity.scopeKind !== 'v2'
    || boundOpportunity.learningVoidId !== learningVoid._id
    || boundOpportunity.blueprintRevisionId !== artifact.blueprintRevisionId
    || boundOpportunity.objectiveId !== artifact.objectiveId
    || boundOpportunity.evidenceStatus !== 'available'
    || boundOpportunity.invalidatedAt !== undefined
    || boundOpportunity.operationalEligibility === 'blocked'
    || boundOpportunity.pilotDeliveryDeniedAt !== undefined
    || boundOpportunity.pilotLearnerCancelledAt !== undefined
    || CLOSED_OPPORTUNITY_PHASES.has(boundOpportunity.phase)
  ) {
    return { ok: false, reason: 'defense_opportunity_unavailable', overflow: false }
  }

  // Enforce single-use opportunity binding across capstone artifacts and awards.
  const [oppArtifacts, oppAwards] = await Promise.all([
    ctx.db
      .query('learnM5CapstoneArtifacts')
      .withIndex('by_userId_and_defenseOpportunityId', q => q.eq('userId', userId).eq('defenseOpportunityId', artifact.defenseOpportunityId))
      .take(2),
    ctx.db
      .query('learnM5CapstoneAwards')
      .withIndex('by_userId_and_defenseOpportunityId', q => q.eq('userId', userId).eq('defenseOpportunityId', artifact.defenseOpportunityId))
      .take(2),
  ])
  if (oppArtifacts.some(row => row._id !== artifact._id)) {
    return { ok: false, reason: 'defense_opportunity_already_bound', overflow: false }
  }
  if (oppAwards.length > 1 || oppAwards.some(row => row.capstoneArtifactId !== artifact._id)) {
    return { ok: false, reason: 'defense_opportunity_already_used', overflow: false }
  }

  const pinCheck = await verifyOpportunityAssessmentPinsInTx(
    ctx,
    userId,
    learningVoid._id,
    artifact.blueprintRevisionId,
    artifact.objectiveId,
    boundOpportunity,
  )
  if (!pinCheck.ok) return { ok: false, reason: pinCheck.reason, overflow: false }

  const canonicalUrls: string[] = []
  const snapshotIds: Id<'learnSourceSnapshots'>[] = []

  if (options?.verifyLinkedOpportunityEvidence) {
    if (boundOpportunity.submissionId !== undefined) {
      const subCheck = validateDefenseSubmissionBinding(await ctx.db.get(boundOpportunity.submissionId), userId, learningVoid, artifact, boundOpportunity, binding)
      if (!subCheck.ok) return { ok: false, reason: subCheck.reason, overflow: false }
      if (boundOpportunity.authoritativeAttemptId !== undefined) {
        const attempt = await ctx.db.get(boundOpportunity.authoritativeAttemptId)
        if (
          !attempt || attempt.userId !== userId || hasStoredPilotScope(attempt)
          || attempt.objectiveId !== artifact.objectiveId || attempt.blueprintRevisionId !== artifact.blueprintRevisionId
          || !('submissionId' in attempt) || attempt.submissionId !== boundOpportunity.submissionId || attempt.assessmentOpportunityId !== boundOpportunity._id
        ) {
          return { ok: false, reason: 'defense_attempt_mismatch', overflow: false }
        }
      }
      const ev = await verifySubmissionAndAttemptEvidenceInTx(
        ctx,
        userId,
        learningVoid,
        boundOpportunity.submissionId,
        boundOpportunity.authoritativeAttemptId ?? null,
        snapCache,
      )
      if (ev.overflow) return { ok: false, reason: 'defense_evidence_overflow', overflow: true }
      if (!ev.ok || ev.withdrawn) return { ok: false, reason: 'defense_opportunity_evidence_unavailable', overflow: false }
      snapshotIds.push(...ev.snapshotIds)
      canonicalUrls.push(...ev.sourceDeps.map(d => d.canonicalUrl))

      const executions = await ctx.db
        .query('learnScoringExecutions')
        .withIndex('by_userId_and_submissionId', q => q.eq('userId', userId).eq('submissionId', boundOpportunity.submissionId!))
        .take(M5_CAPSTONE_BOUNDED_LIMITS.maxScoringExecutionsPerSubmission + 1)
      if (executions.length > M5_CAPSTONE_BOUNDED_LIMITS.maxScoringExecutionsPerSubmission) {
        return { ok: false, reason: 'scoring_executions_overflow', overflow: true }
      }
      const oppExecs = executions.filter(e => e.assessmentOpportunityId === boundOpportunity._id)
      if (oppExecs.some(e => e.invalidatedAt !== undefined || e.evidenceStatus !== 'available')) {
        return { ok: false, reason: 'defense_not_authoritatively_scored', overflow: false }
      }
      if (boundOpportunity.authoritativeAttemptId !== undefined) {
        const validated = oppExecs.filter(
          e => e.authoritativeAttemptId === boundOpportunity.authoritativeAttemptId && e.outcome === 'validated',
        )
        if (validated.length !== 1) return { ok: false, reason: 'defense_not_authoritatively_scored', overflow: false }
      }
    }
    else if (boundOpportunity.authoritativeAttemptId !== undefined) {
      const attempt = await ctx.db.get(boundOpportunity.authoritativeAttemptId)
      if (
        !attempt
        || attempt.userId !== userId
        || hasStoredPilotScope(attempt)
        || attempt.objectiveId !== artifact.objectiveId
        || attempt.blueprintRevisionId !== artifact.blueprintRevisionId
        || attempt.assessmentOpportunityId !== boundOpportunity._id
      ) {
        return { ok: false, reason: 'defense_attempt_mismatch', overflow: false }
      }
      if (attempt.sessionContentId !== undefined) {
        const proofContent = await ctx.db.get(attempt.sessionContentId)
        if (!proofContent || proofContent.userId !== userId || hasStoredPilotScope(proofContent)) {
          return { ok: false, reason: 'defense_opportunity_evidence_unavailable', overflow: false }
        }
        const contentSources = await readLearnV2ContentEvidenceSources(ctx, userId, proofContent, learningVoid._id)
        if (!contentSources) return { ok: false, reason: 'defense_opportunity_evidence_unavailable', overflow: false }
        if (contentSources.size > M5_CAPSTONE_BOUNDED_LIMITS.maxPinnedAttemptSnapshots) {
          return { ok: false, reason: 'defense_evidence_overflow', overflow: true }
        }
        for (const sourceId of contentSources) {
          const snapStatus = await verifyLiveT0SourceSnapshotInTx(ctx, userId, learningVoid, sourceId, snapCache)
          if (snapStatus.overflow) return { ok: false, reason: 'defense_evidence_overflow', overflow: true }
          if (!snapStatus.ok) return { ok: false, reason: 'defense_opportunity_evidence_unavailable', overflow: false }
          snapshotIds.push(sourceId)
          if (snapStatus.canonicalUrl) canonicalUrls.push(snapStatus.canonicalUrl)
        }
      }
      if (attempt.sourceSnapshotIdsJson !== undefined) {
        const pinnedIds = parsePinnedSourceSnapshotIds(ctx, attempt.sourceSnapshotIdsJson)
        if (!pinnedIds) return { ok: false, reason: 'defense_evidence_overflow', overflow: true }
        for (const snapId of pinnedIds) {
          const snapStatus = await verifyLiveT0SourceSnapshotInTx(ctx, userId, learningVoid, snapId, snapCache)
          if (snapStatus.overflow) return { ok: false, reason: 'defense_evidence_overflow', overflow: true }
          if (!snapStatus.ok) return { ok: false, reason: 'defense_opportunity_evidence_unavailable', overflow: false }
          snapshotIds.push(snapId)
          if (snapStatus.canonicalUrl) canonicalUrls.push(snapStatus.canonicalUrl)
        }
      }
    }
  }

  return {
    ok: true,
    boundOpportunity,
    binding,
    caseId: pinCheck.caseId,
    canonicalUrls: normalizeUniqueUrls(canonicalUrls),
    snapshotIds,
    withdrawn: false,
  }
}

/**
 * Authoritative Phase C sealed defense resolver.
 * Strictly enforces persisted handoff binding (`defenseOpportunityId`, `defenseHandoffOpenedAtMs`,
 * `defenseHandoffBinding`), single-use submission/opportunity binding, live T0 evidence checks,
 * and constructs verdict bindings ONLY from the persisted handoff binding (never synthesized from
 * the mutable candidate artifact).
 */
export async function resolveAuthoritativeSealedDefenseInTx(
  ctx: ReadCtx,
  userId: string,
  learningVoid: VoidAuditRef,
  artifact: Doc<'learnM5CapstoneArtifacts'>,
  submissionId: Id<'learnResponses'>,
  attemptId: Id<'masteryAttempts'>,
  snapCache: Map<string, SnapCheck>,
): Promise<
  | { readonly ok: false, readonly reason: string, readonly overflow: boolean }
  | {
    readonly ok: true
    readonly caseId: Id<'learnAssessmentCases'>
    readonly opportunityId: Id<'learnAssessmentOpportunities'>
    readonly verdict: CapstoneSealedDefenseVerdict
    readonly snapshotIds: Id<'learnSourceSnapshots'>[]
    readonly snapshotDigests: string[]
    readonly canonicalUrls: string[]
    readonly withdrawn: boolean
  }
> {
  const handoff = await validatePersistedDefenseHandoffInTx(
    ctx,
    userId,
    learningVoid,
    artifact,
    snapCache,
    { verifyLinkedOpportunityEvidence: false },
  )
  if (!handoff.ok) return handoff
  const { boundOpportunity, binding } = handoff

  // Enforce single-use submission binding across capstone awards.
  const subAwards = await ctx.db
    .query('learnM5CapstoneAwards')
    .withIndex('by_userId_and_defenseSubmissionId', q => q.eq('userId', userId).eq('defenseSubmissionId', submissionId))
    .take(2)
  if (subAwards.length > 1 || subAwards.some(row => row.capstoneArtifactId !== artifact._id)) {
    return { ok: false, reason: 'defense_submission_already_used', overflow: false }
  }

  const subCheck = validateDefenseSubmissionBinding(await ctx.db.get(submissionId), userId, learningVoid, artifact, boundOpportunity, binding)
  if (!subCheck.ok) return { ok: false, reason: subCheck.reason, overflow: false }
  const submission = subCheck.submission

  const attempt = await ctx.db.get(attemptId)
  if (
    !attempt
    || attempt.userId !== userId
    || hasStoredPilotScope(attempt)
    || attempt.objectiveId !== artifact.objectiveId
    || attempt.blueprintRevisionId !== artifact.blueprintRevisionId
    || !('submissionId' in attempt)
    || attempt.submissionId !== submission._id
    || attempt.assessmentOpportunityId !== artifact.defenseOpportunityId
    || (boundOpportunity.authoritativeAttemptId !== undefined && boundOpportunity.authoritativeAttemptId !== attempt._id)
  ) {
    return { ok: false, reason: 'defense_attempt_mismatch', overflow: false }
  }

  const executions = await ctx.db
    .query('learnScoringExecutions')
    .withIndex('by_userId_and_submissionId', q => q.eq('userId', userId).eq('submissionId', submission._id))
    .take(M5_CAPSTONE_BOUNDED_LIMITS.maxScoringExecutionsPerSubmission + 1)
  if (executions.length > M5_CAPSTONE_BOUNDED_LIMITS.maxScoringExecutionsPerSubmission) {
    return { ok: false, reason: 'scoring_executions_overflow', overflow: true }
  }
  const validated = executions.filter(
    e =>
      e.assessmentOpportunityId === artifact.defenseOpportunityId
      && e.authoritativeAttemptId === attempt._id
      && e.outcome === 'validated'
      && e.evidenceStatus === 'available'
      && e.invalidatedAt === undefined,
  )
  if (validated.length !== 1) return { ok: false, reason: 'defense_not_authoritatively_scored', overflow: false }
  const exec = validated[0]!

  const pins = submission.assessmentPins
  const caseId = pins.kind === 'measurement' ? pins.itemPins.caseId : pins.caseId
  const assessmentCase = await ctx.db.get(caseId)
  if (!assessmentCase || assessmentCase.userId !== userId || hasStoredPilotScope(assessmentCase)) {
    return { ok: false, reason: 'defense_case_unavailable', overflow: false }
  }

  const ev = await verifySubmissionAndAttemptEvidenceInTx(ctx, userId, learningVoid, submission._id, attempt._id, snapCache)
  if (ev.overflow || ev.snapshotIds.length > CAPSTONE_LIMITS.maxSourceDependencies || ev.sourceDeps.length > CAPSTONE_LIMITS.maxSourceDependencies) {
    return { ok: false, reason: 'defense_evidence_overflow', overflow: true }
  }

  const rawRubricHash =
    pins.kind === 'measurement'
      ? pins.itemPins.scoringSpecDigest
      : (pins.kind === 'session_application' ? pins.rubricDigest : pins.assessmentContractDigest)
  const rubricCommitHash = await toSha256Hex(rawRubricHash, ['rubric', String(submission._id), String(caseId)])
  const scorePercent = Math.max(0, Math.min(100, Math.round(attempt.serverScorePercent ?? exec.verdict?.scorePercent ?? 0)))
  const allEssentialCriteriaMet = attempt.allEssentialCriteriaMet === true && exec.allEssentialCriteriaMet !== false
  const assistanceState = submission.assistanceSnapshot.state
  const authoritative = submission.validitySnapshot.status === 'valid' && submission.validitySnapshot.masteryEligible === true
  const t0EvidenceChainValid = ev.ok && !ev.withdrawn && ev.verifiedT0Count > 0 && ev.sourceDeps.length > 0
  const passed =
    authoritative
    && assistanceState === 'unassisted'
    && scorePercent >= CAPSTONE_LIMITS.defensePassingScorePercent
    && allEssentialCriteriaMet
    && t0EvidenceChainValid

  // Strictly populated from the persisted immutable handoff binding — NEVER synthesized from candidate artifact.
  const verdict: CapstoneSealedDefenseVerdict = {
    submissionId: toStableId(String(submission._id)),
    defenseAttemptId: toStableId(String(attempt._id)),
    caseId: toStableId(String(caseId)),
    ownerKey: artifact.ownerKey,
    capstoneId: binding.capstoneId,
    objectiveId: toStableId(String(boundOpportunity.objectiveId)),
    artifactRevisionId: binding.artifactRevision,
    deliverableSha256: binding.deliverableSha256,
    assessmentRevision: binding.assessmentRevision,
    rubricCommitHash,
    sealedAt: submission.acceptedAt,
    independentUnassisted: true,
    passed,
    authoritative,
    scoringStatus: 'scored',
    assistanceState,
    scorePercent,
    allEssentialCriteriaMet,
    provenanceTier: t0EvidenceChainValid ? 'T0' : 'T2',
    t0EvidenceChainValid,
    sourceDependencies:
      ev.sourceDeps.length > 0
        ? [...ev.sourceDeps]
        : [{ canonicalUrl: 'https://invalid.budds.example/missing-evidence', sourceSnapshotId: 'missing-evidence' }],
    scoredAtMs: exec.committedAt ?? attempt.attemptedAt,
  }
  return {
    ok: true,
    caseId,
    opportunityId: boundOpportunity._id,
    verdict,
    snapshotIds: ev.snapshotIds,
    snapshotDigests: ev.snapshotDigests,
    canonicalUrls: normalizeUniqueUrls(ev.sourceDeps.map(d => d.canonicalUrl)),
    withdrawn: ev.withdrawn || !ev.ok,
  }
}

/**
 * Unified live persisted-defense, T0 evidence, Phase E prerequisite ladder/excerpt, and canonical
 * withdrawal evaluator shared across award eligibility/replay, competence issuance, live verification,
 * AND rollback personal export.
 */
export async function evaluateAwardLineageLiveInTx(
  ctx: ReadCtx,
  userId: string,
  learningVoid: VoidAuditRef,
  input: {
    readonly blueprintRevisionId: Id<'learnBlueprintRevisions'>
    readonly milestoneId: Id<'learnMilestones'>
    readonly objectiveId: Id<'learnObjectives'>
    readonly artifact?: Doc<'learnM5CapstoneArtifacts'>
    readonly defenseOpportunityId?: Id<'learnAssessmentOpportunities'>
    readonly defenseSubmissionId?: Id<'learnResponses'>
    readonly defenseAttemptId?: Id<'masteryAttempts'> | null
    readonly requirePassedDefense?: boolean
    readonly validatePendingDefenseHandoff?: boolean
    readonly prevalidatedDefense?: Awaited<ReturnType<typeof resolveAuthoritativeSealedDefenseInTx>>
    readonly prerequisiteObjectiveIds?: readonly Id<'learnObjectives'>[]
    readonly sourceSnapshotIds?: readonly Id<'learnSourceSnapshots'>[]
    readonly sourceCanonicalUrls: readonly string[]
    readonly sourceAuthorityPins?: readonly CapstoneSourceAuthorityPin[]
    readonly extraSnapshotIds?: readonly Id<'learnSourceSnapshots'>[]
    readonly extraUrls?: readonly string[]
    readonly extraPins?: readonly CapstoneSourceAuthorityPin[]
    readonly snapCache?: Map<string, SnapCheck>
  },
): Promise<{
  readonly overflow: boolean
  readonly anyEvidenceWithdrawn: boolean
  readonly defenseAuthoritative: boolean
  readonly phaseELadderReady: boolean
  readonly allPrerequisitesRetained: boolean
  readonly targetLadder: LiveLadderCheck
  readonly prereqLadders: LiveLadderCheck[]
  readonly livePrereqObjectives: Doc<'learnObjectives'>[]
  readonly allPrereqObjectives: Doc<'learnObjectives'>[]
  readonly combinedSnapshotIds: Id<'learnSourceSnapshots'>[]
  readonly backingSourceUrls: string[]
  readonly liveAuthorityByUrl: Map<string, LiveCanonicalUrlAuthority>
  readonly withdrawnCount: number
  readonly withdrawalAuthority: CapstoneWithdrawalAuthority
}> {
  const snapCache = input.snapCache ?? new Map<string, SnapCheck>()
  const storedSnaps = input.sourceSnapshotIds ?? []
  const extraSnaps = input.extraSnapshotIds ?? []
  const storedPrereqs = input.prerequisiteObjectiveIds ?? []
  let overflow =
    storedSnaps.length > CAPSTONE_LIMITS.maxSourceDependencies
    || extraSnaps.length > CAPSTONE_LIMITS.maxSourceDependencies
    || storedPrereqs.length > M5_CAPSTONE_BOUNDED_LIMITS.maxPrerequisitesPerMilestone
  let anyEvidenceWithdrawn = false
  let defenseAuthoritative = true
  const collectedSnapIds: Id<'learnSourceSnapshots'>[] = []
  const seenSnapIds = new Set<string>()
  const pushSnapId = (id: Id<'learnSourceSnapshots'>) => {
    if (!seenSnapIds.has(String(id))) {
      seenSnapIds.add(String(id))
      collectedSnapIds.push(id)
    }
  }
  const collectedUrls: string[] = [
    ...input.sourceCanonicalUrls,
    ...(input.sourceAuthorityPins?.map(p => p.canonicalUrl) ?? []),
    ...(input.extraUrls ?? []),
    ...(input.extraPins?.map(p => p.canonicalUrl) ?? []),
    ...(input.artifact ? [...input.artifact.sourceCanonicalUrls, ...(input.artifact.sourceAuthorityPins?.map(p => p.canonicalUrl) ?? [])] : []),
  ]

  for (const snapId of [
    ...storedSnaps.slice(0, CAPSTONE_LIMITS.maxSourceDependencies),
    ...extraSnaps.slice(0, CAPSTONE_LIMITS.maxSourceDependencies),
  ]) {
    const s = await verifyLiveT0SourceSnapshotInTx(ctx, userId, learningVoid, snapId, snapCache)
    if (s.overflow) overflow = true
    if (!s.ok) anyEvidenceWithdrawn = true
    else {
      pushSnapId(snapId)
      if (s.canonicalUrl) collectedUrls.push(s.canonicalUrl)
    }
  }

  const applyAuthoritativeDefenseResult = (def: Awaited<ReturnType<typeof resolveAuthoritativeSealedDefenseInTx>>): void => {
    if (!def.ok) {
      defenseAuthoritative = false
      if (def.overflow) overflow = true
      return
    }
    if (input.defenseOpportunityId !== undefined && def.opportunityId !== input.defenseOpportunityId) {
      defenseAuthoritative = false
    }
    if (def.withdrawn) {
      anyEvidenceWithdrawn = true
    }
    else if (input.requirePassedDefense && !def.verdict.passed) {
      defenseAuthoritative = false
    }
    for (const id of def.snapshotIds) pushSnapId(id)
    collectedUrls.push(...def.canonicalUrls)
  }

  if (input.prevalidatedDefense !== undefined) {
    applyAuthoritativeDefenseResult(input.prevalidatedDefense)
  }
  else if (input.defenseSubmissionId !== undefined || input.defenseAttemptId != null) {
    if (input.artifact !== undefined) {
      if (!input.defenseSubmissionId || !input.defenseAttemptId) {
        defenseAuthoritative = false
      }
      else {
        const def = await resolveAuthoritativeSealedDefenseInTx(
          ctx,
          userId,
          learningVoid,
          input.artifact,
          input.defenseSubmissionId,
          input.defenseAttemptId,
          snapCache,
        )
        applyAuthoritativeDefenseResult(def)
      }
    }
    else if (input.defenseSubmissionId !== undefined) {
      const defenseEv = await verifySubmissionAndAttemptEvidenceInTx(
        ctx,
        userId,
        learningVoid,
        input.defenseSubmissionId,
        input.defenseAttemptId ?? null,
        snapCache,
      )
      if (defenseEv.overflow) overflow = true
      if (!defenseEv.ok || defenseEv.withdrawn) anyEvidenceWithdrawn = true
      for (const id of defenseEv.snapshotIds) pushSnapId(id)
      collectedUrls.push(...defenseEv.sourceDeps.map(d => d.canonicalUrl))
    }
  }
  else if (
    input.validatePendingDefenseHandoff
    && input.artifact !== undefined
    && (
      input.artifact.lifecycleState === 'defense_pending'
      || input.artifact.lifecycleState === 'defense_scored'
      || input.artifact.lifecycleState === 'capstone_awarded'
      || input.artifact.defenseOpportunityId !== undefined
      || input.artifact.defenseHandoffBinding !== undefined
      || input.artifact.defenseHandoffOpenedAtMs !== undefined
    )
  ) {
    const handoff = await validatePersistedDefenseHandoffInTx(
      ctx,
      userId,
      learningVoid,
      input.artifact,
      snapCache,
      { verifyLinkedOpportunityEvidence: true },
    )
    if (!handoff.ok) {
      defenseAuthoritative = false
      if (handoff.overflow) overflow = true
    }
    else {
      if (input.defenseOpportunityId !== undefined && handoff.boundOpportunity._id !== input.defenseOpportunityId) {
        defenseAuthoritative = false
      }
      if (handoff.withdrawn) anyEvidenceWithdrawn = true
      for (const id of handoff.snapshotIds) pushSnapId(id)
      collectedUrls.push(...handoff.canonicalUrls)
    }
  }

  const targetLadder = await resolveObjectiveLadderLiveInTx(ctx, userId, learningVoid, input.blueprintRevisionId, input.objectiveId, snapCache)
  if (targetLadder.overflow) overflow = true
  if (targetLadder.withdrawn) anyEvidenceWithdrawn = true
  for (const id of targetLadder.snapshotIds) pushSnapId(id)
  collectedUrls.push(...targetLadder.canonicalUrls)
  const phaseELadderReady = isLadderRetainedReady(targetLadder)

  // Always union live current prerequisite objectives with stored prerequisiteObjectiveIds so rollback export, #20 guards & verification never miss current or stored prerequisites.
  const livePrereqRes = await resolvePrerequisiteObjectivesInTx(ctx, userId, input.blueprintRevisionId, input.milestoneId, input.objectiveId)
  if (livePrereqRes.overflow) overflow = true
  const prereqIdOrder: Id<'learnObjectives'>[] = []
  const seenPrereqIds = new Set<string>()
  const livePrereqById = new Map<string, Doc<'learnObjectives'>>(livePrereqRes.objectives.map(o => [String(o._id), o]))
  for (const id of storedPrereqs) {
    if (!seenPrereqIds.has(String(id))) {
      seenPrereqIds.add(String(id))
      prereqIdOrder.push(id)
    }
  }
  for (const obj of livePrereqRes.objectives) {
    if (!seenPrereqIds.has(String(obj._id))) {
      seenPrereqIds.add(String(obj._id))
      prereqIdOrder.push(obj._id)
    }
  }
  if (prereqIdOrder.length > M5_CAPSTONE_BOUNDED_LIMITS.maxPrerequisitesPerMilestone) overflow = true

  const allPrereqObjectives: Doc<'learnObjectives'>[] = [...livePrereqRes.objectives]
  const prereqLadders: LiveLadderCheck[] = []
  let allPrerequisitesRetained = prereqIdOrder.length > 0 && !overflow
  for (const prereqObjId of prereqIdOrder.slice(0, M5_CAPSTONE_BOUNDED_LIMITS.maxPrerequisitesPerMilestone)) {
    if (!livePrereqById.has(String(prereqObjId))) {
      const storedObj = await ctx.db.get(prereqObjId)
      if (storedObj && storedObj.userId === userId && storedObj.blueprintRevisionId === input.blueprintRevisionId && !hasStoredPilotScope(storedObj)) {
        allPrereqObjectives.push(storedObj)
      }
    }
    const pLadder = await resolveObjectiveLadderLiveInTx(ctx, userId, learningVoid, input.blueprintRevisionId, prereqObjId, snapCache)
    prereqLadders.push(pLadder)
    if (pLadder.overflow) overflow = true
    if (pLadder.withdrawn) anyEvidenceWithdrawn = true
    for (const id of pLadder.snapshotIds) pushSnapId(id)
    collectedUrls.push(...pLadder.canonicalUrls)
    if (!isLadderRetainedReady(pLadder)) allPrerequisitesRetained = false
  }

  const allBackingSourceUrls = normalizeUniqueUrls(collectedUrls)
  if (allBackingSourceUrls.length > CAPSTONE_LIMITS.maxSourceDependencies || collectedSnapIds.length > CAPSTONE_LIMITS.maxSourceDependencies) {
    overflow = true
  }
  const backingSourceUrls = allBackingSourceUrls.slice(0, CAPSTONE_LIMITS.maxSourceDependencies)
  const { liveAuthorityByUrl, voidWithdrawnUrls, overflow: voidOverflow } = await collectVoidWithdrawalContextInTx(
    ctx,
    userId,
    learningVoid,
    backingSourceUrls,
  )
  if (voidOverflow) overflow = true
  const primaryWithdrawn = evaluateRowWithdrawnUrls(input.sourceCanonicalUrls, input.sourceAuthorityPins, liveAuthorityByUrl, voidWithdrawnUrls)
  const extraWithdrawn = input.extraUrls
    ? evaluateRowWithdrawnUrls(input.extraUrls, input.extraPins, liveAuthorityByUrl, voidWithdrawnUrls)
    : new Set<string>()
  const artifactWithdrawn = input.artifact
    ? evaluateRowWithdrawnUrls(input.artifact.sourceCanonicalUrls, input.artifact.sourceAuthorityPins, liveAuthorityByUrl, voidWithdrawnUrls)
    : new Set<string>()
  const voidIndex = buildWithdrawnCanonicalUrlIndex(voidWithdrawnUrls)
  const liveDiscoveredWithdrawn = new Set<string>()
  for (const url of backingSourceUrls) {
    const live = liveAuthorityByUrl.get(url)
    if (!live || live.denied || isCanonicalSourceUrlWithdrawn(url, voidIndex)) liveDiscoveredWithdrawn.add(url)
  }
  const mergedWithdrawn = new Set<string>([
    ...voidWithdrawnUrls,
    ...primaryWithdrawn,
    ...extraWithdrawn,
    ...artifactWithdrawn,
    ...liveDiscoveredWithdrawn,
  ])
  if (anyEvidenceWithdrawn) for (const u of backingSourceUrls) mergedWithdrawn.add(u)
  const withdrawalAuthority: CapstoneWithdrawalAuthority = overflow
    ? { status: 'incomplete', reason: 'bounded_scan_overflow' }
    : { status: 'complete', withdrawnCanonicalUrls: [...mergedWithdrawn] }

  return {
    overflow,
    anyEvidenceWithdrawn,
    defenseAuthoritative,
    phaseELadderReady,
    allPrerequisitesRetained,
    targetLadder,
    prereqLadders,
    livePrereqObjectives: livePrereqRes.objectives,
    allPrereqObjectives: deduplicateObjectives(allPrereqObjectives),
    combinedSnapshotIds: collectedSnapIds,
    backingSourceUrls,
    liveAuthorityByUrl,
    withdrawnCount: mergedWithdrawn.size,
    withdrawalAuthority,
  }
}

export const buildDeliverableFromRow = (row: Doc<'learnM5CapstoneArtifacts'>): CapstoneDeliverableAttachment => ({
  mode: row.mode,
  capstoneId: row.capstoneId,
  ownerKey: row.ownerKey,
  milestoneId: toStableId(String(row.milestoneId)),
  objectiveId: toStableId(String(row.objectiveId)),
  kind: row.kind,
  title: row.title,
  summary: row.summary,
  ...(row.artifactUrl !== undefined ? { artifactUrl: row.artifactUrl } : {}),
  revisionPinKind: row.revisionPinKind,
  artifactRevision: row.artifactRevision,
  deliverableSha256: row.deliverableSha256,
  attachedAtMs: row.attachedAtMs,
})

export const buildLocalSummaryFromRow = (row: Doc<'learnM5CapstoneLocalReceipts'>): CapstoneLocalLabSummary => ({
  contractVersion: row.contractVersion,
  lane: row.lane,
  ownerKey: row.ownerKey,
  capstoneId: row.capstoneId,
  objectiveId: toStableId(String(row.objectiveId)),
  artifactRevision: row.artifactRevision,
  approvedTestManifestDigest: row.approvedTestManifestDigest,
  assessmentRevision: row.assessmentRevision,
  idempotencyKey: row.idempotencyKey,
  runner: row.runner,
  passedCount: row.passedCount,
  failedCount: row.failedCount,
  stdoutSha256: row.stdoutSha256,
  diffStats: row.diffStats,
  executedAtMs: row.executedAtMs,
  signedAtMs: row.signedAtMs,
  expiresAtMs: row.expiresAtMs,
  signature: row.bridgeSignature,
})

export async function loadPublicKeyRegistryInTx(ctx: ReadCtx): Promise<{ readonly overflow: boolean, readonly entries: CompetenceSigningKeyRegistryEntry[] }> {
  const rows = await ctx.db.query('learnM5CompetenceSigningKeys').take(M5_CAPSTONE_BOUNDED_LIMITS.maxSigningKeys + 1)
  if (rows.length > M5_CAPSTONE_BOUNDED_LIMITS.maxSigningKeys) return { overflow: true, entries: [] }
  return {
    overflow: false,
    entries: rows.map(r => ({
      keyId: r.keyId,
      algorithm: r.algorithm,
      status: r.status,
      publicKeySpkiBase64Url: r.publicKeySpkiBase64Url,
      publicKeyJwk: r.publicKeyJwk,
      activatedAtMs: r.activatedAtMs,
      ...(r.retiredAtMs !== undefined ? { retiredAtMs: r.retiredAtMs } : {}),
      ...(r.revokedAtMs !== undefined ? { revokedAtMs: r.revokedAtMs } : {}),
    })),
  }
}

export async function evaluateCompetenceLinkLiveInTx(
  ctx: ReadCtx,
  link: Doc<'learnM5CompetenceLinks'>,
  nowMs: number,
  preloadedKeys?: { readonly overflow: boolean, readonly entries: CompetenceSigningKeyRegistryEntry[] },
): Promise<PublicCompetenceVerificationProjection> {
  const keys = preloadedKeys ?? await loadPublicKeyRegistryInTx(ctx)
  const ownerRow = await findOwnerUserRowInTx(ctx, link.userId)
  const ownerDeleted = !ownerRow || await hasAccountDeletionTombstone(ctx, link.userId)
  let parsedEnvelope: unknown
  try {
    parsedEnvelope = JSON.parse(link.signedEnvelopeJson)
  }
  catch {
    parsedEnvelope = null
  }

  if (ownerDeleted) {
    return assertPublicProjectionAllowlist(await verifyCompetenceCertificate(parsedEnvelope, {
      keyRegistry: keys.entries,
      withdrawalAuthority: { status: 'complete', withdrawnCanonicalUrls: [] },
      nowMs,
      ownerDeleted: true,
      revocationState: link.revocationState,
      previouslyRevokedOrWithdrawn: link.previouslyRevokedOrWithdrawn,
      phaseELadderReady: false,
      allPrerequisitesRetained: false,
      backingSourceUrls: [],
    }))
  }

  const scope = await resolveOwnedScopeInTx(ctx, link.userId, link.learningVoidId, link.blueprintRevisionId, link.milestoneId, link.objectiveId)
  const award = await ctx.db.get(link.capstoneAwardId)
  const artifact = await ctx.db.get(link.capstoneArtifactId)
  const validLineage = Boolean(
    scope
    && scope.milestone
    && scope.objective
    && award
    && award.userId === link.userId
    && award.capstoneArtifactId === link.capstoneArtifactId
    && award.defenseSubmissionId === link.defenseSubmissionId
    && award.defenseAttemptId === link.defenseAttemptId
    && artifact
    && artifact.userId === link.userId
    && artifact.lifecycleState === 'capstone_awarded'
    && artifact.capstoneAwardId === award._id
    && (award.defenseOpportunityId === undefined || award.defenseOpportunityId === artifact.defenseOpportunityId),
  )

  if (!validLineage || !scope || !scope.milestone || !scope.objective || !award || !artifact) {
    return assertPublicProjectionAllowlist(await verifyCompetenceCertificate(parsedEnvelope, {
      keyRegistry: keys.entries,
      withdrawalAuthority: { status: 'incomplete', reason: 'owner_scope_unavailable' },
      nowMs,
      ownerDeleted: false,
      revocationState: link.revocationState,
      previouslyRevokedOrWithdrawn: link.previouslyRevokedOrWithdrawn,
      phaseELadderReady: false,
      allPrerequisitesRetained: false,
      backingSourceUrls: [],
    }))
  }

  const [approvedLabels, lineage] = await Promise.all([
    resolveServerApprovedPublicLabelsInTx(ctx, scope.milestone, scope.objective),
    evaluateAwardLineageLiveInTx(ctx, link.userId, scope.learningVoid, {
      blueprintRevisionId: link.blueprintRevisionId,
      milestoneId: link.milestoneId,
      objectiveId: link.objectiveId,
      artifact,
      defenseOpportunityId: award.defenseOpportunityId ?? artifact.defenseOpportunityId,
      defenseSubmissionId: link.defenseSubmissionId,
      defenseAttemptId: link.defenseAttemptId,
      requirePassedDefense: true,
      prerequisiteObjectiveIds: link.prerequisiteObjectiveIds,
      sourceSnapshotIds: link.sourceSnapshotIds,
      sourceCanonicalUrls: link.sourceCanonicalUrls,
      sourceAuthorityPins: link.sourceAuthorityPins,
      extraSnapshotIds: award.sourceSnapshotIds,
      extraUrls: award.sourceCanonicalUrls,
      extraPins: award.sourceAuthorityPins,
    }),
  ])

  const objectivesToGuard = deduplicateObjectives([scope.objective, ...lineage.allPrereqObjectives])
  const std20Guards = await collectObjectiveStandard20GuardsInTx(
    ctx,
    link.userId,
    link.learningVoidId,
    link.blueprintRevisionId,
    objectivesToGuard,
    award.defenseOpportunityId ?? artifact.defenseOpportunityId,
  )

  let sanitizedApprovedLabels: ApprovedCompetenceLabels | undefined
  if (approvedLabels && !std20Guards.overflow) {
    try {
      assertPayloadCleanAgainstStoredAssessments(approvedLabels, 'Public competence approved labels', std20Guards)
      sanitizedApprovedLabels = approvedLabels
    }
    catch {
      sanitizedApprovedLabels = undefined
    }
  }

  const withdrawalAuthority: CapstoneWithdrawalAuthority =
    keys.overflow || std20Guards.overflow
      ? { status: 'incomplete', reason: keys.overflow ? 'signing_key_registry_overflow' : 'standard_20_scan_overflow' }
      : (lineage.overflow
          ? lineage.withdrawalAuthority
          : (lineage.anyEvidenceWithdrawn || lineage.withdrawnCount > 0
              ? lineage.withdrawalAuthority
              : (!lineage.defenseAuthoritative
                  ? { status: 'incomplete', reason: 'defense_evidence_unavailable' }
                  : lineage.withdrawalAuthority)))

  return assertPublicProjectionAllowlist(await verifyCompetenceCertificate(parsedEnvelope, {
    keyRegistry: keys.entries,
    withdrawalAuthority,
    nowMs,
    ownerDeleted: false,
    revocationState: link.revocationState,
    previouslyRevokedOrWithdrawn: link.previouslyRevokedOrWithdrawn,
    phaseELadderReady: lineage.phaseELadderReady,
    allPrerequisitesRetained: lineage.allPrerequisitesRetained,
    backingSourceUrls: lineage.backingSourceUrls.slice(0, CAPSTONE_LIMITS.maxSourceDependencies),
    ...(sanitizedApprovedLabels ? { approvedLabels: sanitizedApprovedLabels } : {}),
    ...(std20Guards.heldOutTexts.length > 0 ? { heldOutTexts: [...std20Guards.heldOutTexts] } : {}),
  }))
}

// ============================================================================
// Account Deletion & Owner Data Export Helpers (Always Active — Incl. Rollback)
// ============================================================================

export { drainLearnM5CapstonesForAccountDeletion } from './learnM5CapstonesDeletion'

/**
 * Unified rollback-safe personal export withdrawal check.
 * Reuses the EXACT SAME `evaluateAwardLineageLiveInTx` persisted-defense / T0 / prerequisite ladder /
 * excerpt / canonical withdrawal evaluator used for live award eligibility, issuance, and verification.
 */
export async function isCapstoneRowSourceWithdrawnForExportInTx(
  ctx: QueryCtx,
  userId: string,
  collection: LearnM5CapstoneOwnerCollection,
  row: CapstoneOwnerDoc,
): Promise<boolean> {
  if (collection === 'learnM5CapstoneLocalReceipts') {
    const parent = await ctx.db.get((row as Doc<'learnM5CapstoneLocalReceipts'>).capstoneArtifactId)
    if (!parent || parent.userId !== userId) return true
    return await isCapstoneRowSourceWithdrawnForExportInTx(ctx, userId, 'learnM5CapstoneArtifacts', parent)
  }
  const learningVoid = await ctx.db.get(row.learningVoidId)
  if (!learningVoid || learningVoid.userId !== userId) return true

  if (collection === 'learnM5CapstoneArtifacts') {
    const artifact = row as Doc<'learnM5CapstoneArtifacts'>
    const award = artifact.capstoneAwardId ? await ctx.db.get(artifact.capstoneAwardId) : null
    if (artifact.capstoneAwardId && (!award || award.userId !== userId || award.capstoneArtifactId !== artifact._id)) return true
    if (artifact.lifecycleState === 'capstone_awarded' && !award) return true
    const defenseSubmissionId = artifact.defenseSubmissionId ?? award?.defenseSubmissionId
    const defenseAttemptId = artifact.defenseAttemptId ?? award?.defenseAttemptId
    if ((artifact.defenseSubmissionId !== undefined) !== (artifact.defenseAttemptId !== undefined)) return true
    const lineage = await evaluateAwardLineageLiveInTx(ctx, userId, learningVoid, {
      blueprintRevisionId: artifact.blueprintRevisionId,
      milestoneId: artifact.milestoneId,
      objectiveId: artifact.objectiveId,
      artifact,
      defenseOpportunityId: award?.defenseOpportunityId ?? artifact.defenseOpportunityId,
      ...(defenseSubmissionId !== undefined ? { defenseSubmissionId } : {}),
      ...(defenseAttemptId !== undefined ? { defenseAttemptId } : {}),
      requirePassedDefense: artifact.lifecycleState === 'capstone_awarded' || Boolean(award),
      validatePendingDefenseHandoff: true,
      ...(award ? { prerequisiteObjectiveIds: award.prerequisiteObjectiveIds, extraSnapshotIds: award.sourceSnapshotIds, extraUrls: award.sourceCanonicalUrls, extraPins: award.sourceAuthorityPins } : {}),
      sourceCanonicalUrls: artifact.sourceCanonicalUrls,
      sourceAuthorityPins: artifact.sourceAuthorityPins,
    })
    return (
      lineage.overflow
      || lineage.anyEvidenceWithdrawn
      || !lineage.defenseAuthoritative
      || lineage.withdrawnCount > 0
      || (artifact.rightsDependent && lineage.backingSourceUrls.length === 0)
    )
  }

  if (collection === 'learnM5CapstoneAwards') {
    const award = row as Doc<'learnM5CapstoneAwards'>
    const artifact = await ctx.db.get(award.capstoneArtifactId)
    if (!artifact || artifact.userId !== userId || artifact.capstoneAwardId !== award._id) return true
    const lineage = await evaluateAwardLineageLiveInTx(ctx, userId, learningVoid, {
      blueprintRevisionId: award.blueprintRevisionId,
      milestoneId: award.milestoneId,
      objectiveId: award.objectiveId,
      artifact,
      defenseOpportunityId: award.defenseOpportunityId ?? artifact.defenseOpportunityId,
      defenseSubmissionId: award.defenseSubmissionId,
      defenseAttemptId: award.defenseAttemptId,
      requirePassedDefense: true,
      prerequisiteObjectiveIds: award.prerequisiteObjectiveIds,
      sourceSnapshotIds: award.sourceSnapshotIds,
      sourceCanonicalUrls: award.sourceCanonicalUrls,
      sourceAuthorityPins: award.sourceAuthorityPins,
    })
    return (
      lineage.overflow
      || lineage.anyEvidenceWithdrawn
      || !lineage.defenseAuthoritative
      || lineage.withdrawnCount > 0
      || (award.rightsDependent && lineage.backingSourceUrls.length === 0)
    )
  }

  const link = row as Doc<'learnM5CompetenceLinks'>
  const [award, artifact] = await Promise.all([
    ctx.db.get(link.capstoneAwardId),
    ctx.db.get(link.capstoneArtifactId),
  ])
  if (
    !award
    || award.userId !== userId
    || !artifact
    || artifact.userId !== userId
    || award.capstoneArtifactId !== artifact._id
    || artifact.capstoneAwardId !== award._id
    || award.defenseSubmissionId !== link.defenseSubmissionId
    || award.defenseAttemptId !== link.defenseAttemptId
  ) {
    return true
  }
  const lineage = await evaluateAwardLineageLiveInTx(ctx, userId, learningVoid, {
    blueprintRevisionId: link.blueprintRevisionId,
    milestoneId: link.milestoneId,
    objectiveId: link.objectiveId,
    artifact,
    defenseOpportunityId: award.defenseOpportunityId ?? artifact.defenseOpportunityId,
    defenseSubmissionId: link.defenseSubmissionId,
    defenseAttemptId: link.defenseAttemptId,
    requirePassedDefense: true,
    prerequisiteObjectiveIds: link.prerequisiteObjectiveIds,
    sourceSnapshotIds: link.sourceSnapshotIds,
    sourceCanonicalUrls: link.sourceCanonicalUrls,
    sourceAuthorityPins: link.sourceAuthorityPins,
    extraSnapshotIds: award.sourceSnapshotIds,
    extraUrls: award.sourceCanonicalUrls,
    extraPins: award.sourceAuthorityPins,
  })
  return (
    lineage.overflow
    || lineage.anyEvidenceWithdrawn
    || !lineage.defenseAuthoritative
    || lineage.withdrawnCount > 0
    || (link.rightsDependent && lineage.backingSourceUrls.length === 0)
  )
}

export function projectLearnM5CapstoneRowForOwnerExport(
  collection: LearnM5CapstoneOwnerCollection,
  row: CapstoneOwnerDoc,
  opts: ExportOpts,
): LearnM5CapstoneOwnerExportRow {
  const base: LearnM5CapstoneExportBase = {
    _id: row._id,
    _creationTime: row._creationTime,
    learningVoidId: row.learningVoidId,
    blueprintRevisionId: row.blueprintRevisionId,
    availability: opts.sourceWithdrawn ? 'source_withdrawn_suppressed' : 'available',
    ...(opts.openAssessmentActive ? { contentRedactedForAssessment: true as const } : {}),
    createdAt: row.createdAt,
  }
  const redact = opts.sourceWithdrawn || opts.openAssessmentActive
  if (collection === 'learnM5CapstoneArtifacts') {
    const r = row as Doc<'learnM5CapstoneArtifacts'>
    return {
      ...base,
      milestoneId: r.milestoneId,
      objectiveId: r.objectiveId,
      capstoneId: r.capstoneId,
      mode: r.mode,
      lifecycleState: r.lifecycleState,
      kind: r.kind,
      title: redact ? null : r.title,
      revisionPinKind: r.revisionPinKind,
      artifactRevision: redact ? null : r.artifactRevision,
      deliverableSha256: r.deliverableSha256,
      attachedAtMs: r.attachedAtMs,
      revision: r.revision,
      updatedAt: r.updatedAt,
    }
  }
  if (collection === 'learnM5CapstoneLocalReceipts') {
    const r = row as Doc<'learnM5CapstoneLocalReceipts'>
    return {
      ...base,
      capstoneArtifactId: r.capstoneArtifactId,
      objectiveId: r.objectiveId,
      capstoneId: r.capstoneId,
      lane: r.lane,
      runner: r.runner,
      passedCount: r.passedCount,
      failedCount: r.failedCount,
      allLocalTestsPassed: r.allLocalTestsPassed,
      awardsMastery: false,
      executedAtMs: r.executedAtMs,
      signedAtMs: r.signedAtMs,
      expiresAtMs: r.expiresAtMs,
    }
  }
  if (collection === 'learnM5CapstoneAwards') {
    const r = row as Doc<'learnM5CapstoneAwards'>
    return {
      ...base,
      milestoneId: r.milestoneId,
      objectiveId: r.objectiveId,
      capstoneArtifactId: r.capstoneArtifactId,
      capstoneId: r.capstoneId,
      capabilityLabel: redact ? null : r.capabilityLabel,
      milestoneTitle: redact ? null : r.milestoneTitle,
      evidenceCommitmentDigest: r.evidenceCommitmentDigest,
      awardedAtMs: r.awardedAtMs,
      revision: r.revision,
      updatedAt: r.updatedAt,
    }
  }
  const r = row as Doc<'learnM5CompetenceLinks'>
  return {
    ...base,
    milestoneId: r.milestoneId,
    objectiveId: r.objectiveId,
    capstoneArtifactId: r.capstoneArtifactId,
    capstoneAwardId: r.capstoneAwardId,
    credentialRef: r.credentialRef,
    keyId: r.keyId,
    capabilityLabel: redact ? null : r.capabilityLabel,
    milestoneTitle: redact ? null : r.milestoneTitle,
    evidenceCommitmentDigest: r.evidenceCommitmentDigest,
    revocationState: r.revocationState,
    previouslyRevokedOrWithdrawn: r.previouslyRevokedOrWithdrawn,
    issuedAtMs: r.issuedAtMs,
    expiresAtMs: r.expiresAtMs,
    ...(r.revokedAtMs !== undefined ? { revokedAtMs: r.revokedAtMs } : {}),
    revision: r.revision,
    updatedAt: r.updatedAt,
  }
}
