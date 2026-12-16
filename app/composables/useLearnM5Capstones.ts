import { computed, readonly, ref, shallowRef, toValue, watch, type MaybeRefOrGetter } from 'vue'
import { isSafeMicroLabText } from '#shared/learn-m4-microlabs'
import {
  CAPSTONE_LIMITS, COMPETENCE_LINK_ISSUER, COMPETENCE_LINK_SCHEMA_VERSION, HAS_M5_CAPSTONE_CAPABILITIES,
  LEARN_M5_CAPSTONE_CAPABILITIES, LEARN_M5_CAPSTONE_CONTRACT_VERSION, LEARN_M5_CAPSTONE_MODE,
  PUBLIC_COMPETENCE_VERIFICATION_ALLOWED_KEYS, capstoneAwardEligibilityInputSchema, capstoneDeliverableAttachmentSchema,
  capstoneLocalLabSummarySchema, capstonePrerequisiteRungSchema, capstoneSealedDefenseVerdictSchema,
  capstoneWithdrawalAuthoritySchema, countWithdrawnCanonicalUrls, detectCapstoneStandard20Violation,
  detectPublicLabelPrivacyViolation, evaluateCapstoneAwardEligibility, recordLocalCapstoneOutcome,
  recordLocalCapstoneOutcomeInputSchema,
  type CapstoneAwardEligibilityResult, type CapstoneDeliverableAttachment, type CapstoneEvidenceAvailability,
  type CapstoneLifecycleState, type CapstoneLocalLabSummary, type CapstonePhaseEMasteryRung,
  type CapstoneSealedDefenseVerdict, type CapstoneWithdrawalAuthority, type CompetenceVerificationReason,
  type CompetenceVerificationStatus, type LocalCapstoneOutcomeResult, type RecordLocalCapstoneOutcomeInput,
} from '#shared/learn-m5-capstones'

export const LEARN_M5_CAPSTONE_UI_ENABLED = HAS_M5_CAPSTONE_CAPABILITIES
export const DEFAULT_CAPSTONE_CAPABILITIES = LEARN_M5_CAPSTONE_CAPABILITIES
export const CAPSTONE_STATIONS = Object.freeze(['apply', 'defense', 'verify'] as const)
export const CAPSTONE_DELIVERABLE_TABS = Object.freeze(['github', 'writeup', 'bridge'] as const)
export const CAPSTONE_VERIFY_SUBVIEWS = Object.freeze(['owner', 'verifier'] as const)
export type CapstoneStation = typeof CAPSTONE_STATIONS[number]
export type CapstoneDeliverableTab = typeof CAPSTONE_DELIVERABLE_TABS[number]
export type CapstoneVerifySubView = typeof CAPSTONE_VERIFY_SUBVIEWS[number]
export type CapstoneUnavailableReason = 'disclosure_rejected' | 'privacy_violation' | 'invalid_envelope'
export type CapstoneUiLifecycle = 'disabled' | 'unavailable' | 'empty_unstarted' | 'bridge_recorded' | 'defense_handoff' | 'defense_scored' | 'awarded_verified' | 'revoked_withdrawn'

export interface LearnM5CapstoneCapabilityFlags { readonly appliedCapstones: boolean; readonly bridgeLocalVerification: boolean; readonly verifiableCompetenceLinks: boolean }
export interface CapstonePrerequisiteItemInput { readonly objectiveId: string; readonly rung: CapstonePhaseEMasteryRung; readonly liveReadiness: boolean; readonly evidenceAvailability: CapstoneEvidenceAvailability; readonly label: string; readonly spanLabel?: string; readonly citationIndex?: number }
export interface CapstoneWriteupSummaryInput { readonly filename: string; readonly wordCountLabel: string; readonly updatedAtLabel: string; readonly excerpt: string }
export interface CapstoneBridgeMetaInput { readonly workstationLabel?: string; readonly bridgeVersion?: string; readonly commandLabel?: string; readonly recordedAtLabel?: string }
export interface CapstoneStageNode { readonly id: 'attached' | 'bridge' | 'defense' | 'scored' | 'awarded'; readonly label: string; readonly status: 'pending' | 'done' | 'observed' | 'current' | 'awarded' | 'error'; readonly detail: string }
export interface CapstoneLocalBridgeProjection {
  readonly summary: CapstoneLocalLabSummary; readonly outcome: LocalCapstoneOutcomeResult | null; readonly awardsMastery: false
  readonly workstationLabel: string; readonly bridgeVersion: string; readonly commandLabel: string; readonly observedSummary: string; readonly recordedAtLabel: string; readonly boundaryNote: string
}
export interface CapstonePublicVerifierProjection {
  readonly schemaVersion: typeof COMPETENCE_LINK_SCHEMA_VERSION; readonly issuer: typeof COMPETENCE_LINK_ISSUER; readonly credentialRef: string | null; readonly keyId: string | null
  readonly status: CompetenceVerificationStatus; readonly verified: boolean; readonly reason: CompetenceVerificationReason; readonly reissuanceRequired: boolean
  readonly capabilityLabel: string | null; readonly milestoneTitle: string | null; readonly awardedAt: number | null; readonly issuedAt: number | null; readonly expiresAt: number | null
  readonly policyVersion: typeof LEARN_M5_CAPSTONE_CONTRACT_VERSION | null; readonly evidenceCommitmentDigest: string | null; readonly verifiedAt: number; readonly opaqueUrl: string | null; readonly verificationBasis: string | null
}
export interface CapstoneProjectedState {
  readonly lifecycle: CapstoneUiLifecycle; readonly unavailableReason: CapstoneUnavailableReason | null; readonly unavailableMessage: string | null
  readonly withdrawnSourceCount: number; readonly backingSourceWithdrawn: boolean; readonly ownerRevoked: boolean; readonly linkConsentActive: boolean; readonly defensePassed: boolean; readonly defenseScoredAuthoritative: boolean
  readonly subjectTitle: string; readonly milestoneTitle: string; readonly capstoneTitle: string; readonly capabilityLabel: string
  readonly deliverable: CapstoneDeliverableAttachment | null; readonly writeup: CapstoneWriteupSummaryInput | null; readonly bridge: CapstoneLocalBridgeProjection | null
  readonly prerequisites: readonly CapstonePrerequisiteItemInput[]; readonly defense: CapstoneSealedDefenseVerdict | null
  readonly publicVerifier: CapstonePublicVerifierProjection | null; readonly awardEligibility: CapstoneAwardEligibilityResult | null
}
export interface UseLearnM5CapstonesOptions {
  readonly enabled?: MaybeRefOrGetter<boolean>; readonly capabilities?: MaybeRefOrGetter<LearnM5CapstoneCapabilityFlags | null | undefined>; readonly checkingAccess: MaybeRefOrGetter<boolean>
  readonly lifecycleState?: MaybeRefOrGetter<CapstoneLifecycleState | null | undefined>; readonly subjectTitle?: MaybeRefOrGetter<string | null | undefined>; readonly milestoneTitle?: MaybeRefOrGetter<string | null | undefined>
  readonly capstoneTitle?: MaybeRefOrGetter<string | null | undefined>; readonly capabilityLabel?: MaybeRefOrGetter<string | null | undefined>; readonly deliverable?: MaybeRefOrGetter<unknown>
  readonly writeup?: MaybeRefOrGetter<CapstoneWriteupSummaryInput | null | undefined>; readonly localLabSummary?: MaybeRefOrGetter<unknown>; readonly localOutcomeInput?: MaybeRefOrGetter<RecordLocalCapstoneOutcomeInput | null | undefined>
  readonly localBridgeMeta?: MaybeRefOrGetter<CapstoneBridgeMetaInput | null | undefined>; readonly prerequisites?: MaybeRefOrGetter<readonly CapstonePrerequisiteItemInput[] | null | undefined>
  readonly sealedDefense?: MaybeRefOrGetter<unknown>; readonly publicVerification?: MaybeRefOrGetter<unknown>; readonly withdrawalAuthority?: MaybeRefOrGetter<unknown>
  readonly backingSourceUrls?: MaybeRefOrGetter<readonly string[] | null | undefined>; readonly revocationState?: MaybeRefOrGetter<'active' | 'revoked' | null | undefined>
  readonly previouslyRevokedOrWithdrawn?: MaybeRefOrGetter<boolean | undefined>; readonly linkConsentEnabled?: MaybeRefOrGetter<boolean | undefined>; readonly heldOutTexts?: MaybeRefOrGetter<readonly string[] | null | undefined>
  readonly nowMs?: MaybeRefOrGetter<number | undefined>; readonly initialStation?: CapstoneStation; readonly initialDeliverableTab?: CapstoneDeliverableTab
  readonly onStationChange?: (station: CapstoneStation) => void; readonly onAttachDeliverable?: () => void; readonly onEnterDefenseHandoff?: () => void
  readonly onBeginSealedDefense?: () => void; readonly onToggleLinkConsent?: (nextEnabled: boolean) => void; readonly onCopyLink?: (opaqueUrl: string) => void
  readonly onRevokeLink?: () => void; readonly onReissueLink?: () => void
}

export const CAPSTONE_DEFENSE_RULES = Object.freeze([
  'Questions probe architectural decisions in your attached commit and writeup — never generic trivia.',
  'External tutors, Remote MCP (mcp.budds.app), budds-bridge agents, and study hints are physically disconnected (Learn Standard #20).',
  'Zero answer keys, rubrics, or grading criteria are shown before, during, or after scoring.',
  'Leaving early voids the attempt without penalty so you can re-enter fresh when ready.',
] as const)
export const CAPSTONE_VERIFIER_EXPOSED_FIELDS = Object.freeze([
  'Server-approved capability label (immutable wording)', 'Milestone verification status (Active or fail-closed Revoked)',
  'High-level verification basis (Phase E Retained + sealed unassisted defense)', 'Cryptographic commitment digest, issue date, and expiry',
] as const)
export const CAPSTONE_VERIFIER_WITHHELD_FIELDS = Object.freeze([
  'Zero PII, name, account ID, or email address', 'Zero repository files, commits, or writeup text',
  'Zero private knowledge-base sources or notes', 'Zero defense prompts, transcripts, rubrics, or answer keys',
] as const)

const DEFAULTS = Object.freeze({ subject: 'Applied Capstones', milestone: 'Applied Milestone', capstone: 'Applied Capstone', capability: 'Applied Milestone Competence' })
const CREDENTIAL_REF_RE = /^cred_[A-Za-z0-9_-]{16,96}$/u
const SHA256_HEX_RE = /^[0-9a-f]{64}$/u
const KEY_ID_RE = /^[a-z0-9][a-z0-9._-]{3,63}$/u
const PUBLIC_ALLOWED_KEYS: ReadonlySet<string> = new Set(PUBLIC_COMPETENCE_VERIFICATION_ALLOWED_KEYS)
const VALID_VERIFIER_STATUSES = new Set<CompetenceVerificationStatus>(['verified', 'revoked', 'expired', 'unavailable', 'invalid'])
const REVOKED_VERIFIER_REASONS = new Set<string>(['revoked', 'backing_source_withdrawn', 'prior_revocation_requires_reissuance', 'key_revoked'])
const VALID_NON_VERIFIED_REASONS = new Set<Exclude<CompetenceVerificationReason, 'verified'>>(['malformed_envelope', 'revoked', 'prior_revocation_requires_reissuance', 'owner_deleted', 'withdrawal_authority_unavailable', 'backing_source_withdrawn', 'key_unknown', 'key_revoked', 'key_retired_for_issuance', 'invalid_signature', 'policy_violation', 'invalid_claim', 'credential_expired', 'credential_not_yet_valid', 'phase_e_ladder_not_ready', 'missing_backing_sources'])
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const
const EMPTY_STATE: CapstoneProjectedState = Object.freeze({
  lifecycle: 'disabled', unavailableReason: null, unavailableMessage: null, withdrawnSourceCount: 0, backingSourceWithdrawn: false, ownerRevoked: false, linkConsentActive: false, defensePassed: false, defenseScoredAuthoritative: false,
  subjectTitle: DEFAULTS.subject, milestoneTitle: DEFAULTS.milestone, capstoneTitle: DEFAULTS.capstone, capabilityLabel: DEFAULTS.capability,
  deliverable: null, writeup: null, bridge: null, prerequisites: Object.freeze([]), defense: null, publicVerifier: null, awardEligibility: null,
})
const isValidUtcMs = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 1 && v <= CAPSTONE_LIMITS.maxTimestampMs

export function formatCapstoneUtcDate(ts: number | null): string {
  if (!isValidUtcMs(ts)) return '—'
  const d = new Date(ts)
  return Number.isNaN(d.getTime()) ? '—' : `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}, ${d.getUTCFullYear()}`
}
export function formatCapstoneUtcDateTime(ts: number | null): string {
  if (!isValidUtcMs(ts)) return '—'
  const d = new Date(ts)
  return Number.isNaN(d.getTime()) ? '—' : `${formatCapstoneUtcDate(ts)} · ${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')} UTC`
}

/** Opaque 128-bit fingerprint so Vue watch caches never retain raw private or withdrawn strings. */
export function computeCapstoneOpaqueFingerprint(value: unknown): string {
  const seen = new WeakSet<object>()
  let [h1, h2, h3, h4] = [0x811C9DC5 >>> 0, 0x9E3779B9 >>> 0, 0x85EBCA6B >>> 0, 0xC2B2AE35 >>> 0]
  const mix = (s: string): void => {
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i)
      h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0; h2 = Math.imul(h2 ^ (c + i), 0x01000193) >>> 0
      h3 = Math.imul(h3 ^ (c ^ 0x5A), 0x85EBCA6B) >>> 0; h4 = Math.imul(h4 ^ ((c << 3) ^ i), 0xC2B2AE35) >>> 0
    }
  }
  const walk = (n: unknown, d: number): void => {
    if (d > CAPSTONE_LIMITS.maxObjectScanDepth) return mix('|max|')
    if (n == null) return mix(n === null ? '|null|' : '|undef|')
    if (typeof n !== 'object') return mix(`|${typeof n}:${String(n)}|`)
    if (seen.has(n)) return mix('|cyc|')
    seen.add(n)
    if (n instanceof Set) { mix('|set:'); n.forEach(e => walk(e, d + 1)); return mix('|') }
    if (Array.isArray(n)) { mix(`|a${n.length}:`); n.forEach(e => walk(e, d + 1)); return mix('|') }
    const rec = n as Record<string, unknown>
    for (const k of Object.keys(rec).sort()) { mix(`${k}=`); walk(rec[k], d + 1) }
  }
  walk(value, 0)
  return `capfp_${[h1, h2, h3, h4].map(p => p.toString(16).padStart(8, '0')).join('')}`
}

const failClosedVerifier = (
  status: Exclude<CompetenceVerificationStatus, 'verified'>, reason: Exclude<CompetenceVerificationReason, 'verified'>,
  reissuanceRequired: boolean, credentialRef: string | null, verifiedAt: number,
): CapstonePublicVerifierProjection => Object.freeze({
  schemaVersion: COMPETENCE_LINK_SCHEMA_VERSION, issuer: COMPETENCE_LINK_ISSUER, credentialRef, keyId: null,
  status, verified: false, reason, reissuanceRequired, capabilityLabel: null, milestoneTitle: null,
  awardedAt: null, issuedAt: null, expiresAt: null, policyVersion: null, evidenceCommitmentDigest: null, verifiedAt, opaqueUrl: null, verificationBasis: null,
})

const safeText = (raw: unknown, fallback: string, maxLen: number): { readonly ok: boolean, readonly text: string } => {
  if (raw == null || raw === '') return { ok: true, text: fallback }
  if (typeof raw !== 'string') return { ok: false, text: fallback }
  const t = raw.trim()
  return t.length === 0 ? { ok: true, text: fallback } : (t.length <= maxLen && isSafeMicroLabText(t) ? { ok: true, text: t } : { ok: false, text: fallback })
}

const isAuthoritativeScoredDefense = (d: CapstoneSealedDefenseVerdict | null, deliv: CapstoneDeliverableAttachment | null, nowMs: number): boolean => Boolean(
  d && deliv && d.ownerKey === deliv.ownerKey && d.capstoneId === deliv.capstoneId && d.objectiveId === deliv.objectiveId
  && d.artifactRevisionId === deliv.artifactRevision && d.deliverableSha256 === deliv.deliverableSha256
  && d.sealedAt <= nowMs && d.authoritative && d.scoringStatus === 'scored',
)
const isAuthoritativePassedDefense = (d: CapstoneSealedDefenseVerdict | null, deliv: CapstoneDeliverableAttachment | null, nowMs: number): boolean => Boolean(
  isAuthoritativeScoredDefense(d, deliv, nowMs) && d && d.passed && d.independentUnassisted && d.assistanceState === 'unassisted'
  && d.scorePercent >= CAPSTONE_LIMITS.defensePassingScorePercent && d.allEssentialCriteriaMet && d.provenanceTier === 'T0' && d.t0EvidenceChainValid,
)

function resolveCapabilities(enabledIn?: MaybeRefOrGetter<boolean>, capsIn?: MaybeRefOrGetter<LearnM5CapstoneCapabilityFlags | null | undefined>): LearnM5CapstoneCapabilityFlags {
  const explicit = capsIn ? toValue(capsIn) : undefined
  const enabledFlag = enabledIn === undefined ? LEARN_M5_CAPSTONE_CAPABILITIES.appliedCapstones : Boolean(toValue(enabledIn))
  if (explicit) {
    const applied = enabledFlag && Boolean(explicit.appliedCapstones)
    return Object.freeze({ appliedCapstones: applied, bridgeLocalVerification: applied && Boolean(explicit.bridgeLocalVerification), verifiableCompetenceLinks: applied && Boolean(explicit.verifiableCompetenceLinks) })
  }
  return Object.freeze({ appliedCapstones: enabledFlag, bridgeLocalVerification: enabledFlag, verifiableCompetenceLinks: enabledFlag })
}

function parsePublicVerifier(raw: unknown, nowMs: number, heldOut: readonly string[] | undefined, retained: number, total: number): { readonly ok: boolean, readonly reason?: CapstoneUnavailableReason, readonly projection: CapstonePublicVerifierProjection | null } {
  if (raw == null) return { ok: true, projection: null }
  if (typeof raw !== 'object' || Array.isArray(raw) || (Object.getPrototypeOf(raw) !== Object.prototype && Object.getPrototypeOf(raw) !== null)) return { ok: false, reason: 'invalid_envelope', projection: null }
  const rec = raw as Record<string, unknown>
  if (Object.keys(rec).some(k => !PUBLIC_ALLOWED_KEYS.has(k)) || detectCapstoneStandard20Violation(rec, heldOut ? { heldOutTexts: heldOut } : undefined).length > 0) return { ok: false, reason: 'disclosure_rejected', projection: null }
  const { status, verified, schemaVersion, issuer } = rec
  if (typeof status !== 'string' || !VALID_VERIFIER_STATUSES.has(status as CompetenceVerificationStatus) || typeof verified !== 'boolean' || schemaVersion !== COMPETENCE_LINK_SCHEMA_VERSION || issuer !== COMPETENCE_LINK_ISSUER) return { ok: false, reason: 'invalid_envelope', projection: null }
  const credRef = rec.credentialRef === null ? null : (typeof rec.credentialRef === 'string' && CREDENTIAL_REF_RE.test(rec.credentialRef) ? rec.credentialRef : undefined)
  if (credRef === undefined) return { ok: false, reason: 'invalid_envelope', projection: null }
  const verifiedAt = isValidUtcMs(rec.verifiedAt) ? rec.verifiedAt : nowMs
  if (status !== 'verified' || !verified) {
    const r = typeof rec.reason === 'string' ? rec.reason : ''
    const validPair = status !== 'verified' && VALID_NON_VERIFIED_REASONS.has(r as Exclude<CompetenceVerificationReason, 'verified'>) && (status === 'revoked' ? REVOKED_VERIFIER_REASONS.has(r) : (r !== 'revoked' && (status !== 'expired' || r === 'credential_expired')))
    if (!validPair) return { ok: false, reason: 'invalid_envelope', projection: null }
    return { ok: true, projection: failClosedVerifier(status as Exclude<CompetenceVerificationStatus, 'verified'>, r as Exclude<CompetenceVerificationReason, 'verified'>, Boolean(rec.reissuanceRequired), credRef, verifiedAt) }
  }
  const [capLabel, msTitle, digest, keyId] = [rec.capabilityLabel, rec.milestoneTitle, rec.evidenceCommitmentDigest, rec.keyId].map(v => (typeof v === 'string' ? v : '')) as [string, string, string, string]
  const [awardedAt, issuedAt, expiresAt] = [rec.awardedAt, rec.issuedAt, rec.expiresAt].map(v => (isValidUtcMs(v) ? v : 0)) as [number, number, number]
  const validLabels = capLabel === capLabel.trim() && capLabel.length >= 3 && capLabel.length <= CAPSTONE_LIMITS.maxCapabilityLabelLength && msTitle === msTitle.trim() && msTitle.length >= 3 && msTitle.length <= CAPSTONE_LIMITS.maxTitleLength && isSafeMicroLabText(capLabel) && isSafeMicroLabText(msTitle)
  if (!credRef || rec.reason !== 'verified' || rec.reissuanceRequired !== false || !SHA256_HEX_RE.test(digest) || /^0{64}$/u.test(digest) || !KEY_ID_RE.test(keyId) || awardedAt <= 0 || issuedAt < awardedAt || expiresAt <= issuedAt || rec.policyVersion !== LEARN_M5_CAPSTONE_CONTRACT_VERSION || !validLabels) return { ok: false, reason: 'invalid_envelope', projection: null }
  if (detectPublicLabelPrivacyViolation(capLabel) !== null || detectPublicLabelPrivacyViolation(msTitle) !== null) return { ok: false, reason: 'privacy_violation', projection: null }
  if (nowMs >= expiresAt) return { ok: true, projection: failClosedVerifier('expired', 'credential_expired', true, credRef, nowMs) }
  if (nowMs < issuedAt) return { ok: true, projection: failClosedVerifier('invalid', 'credential_not_yet_valid', false, credRef, nowMs) }
  return {
    ok: true,
    projection: Object.freeze({
      schemaVersion: COMPETENCE_LINK_SCHEMA_VERSION, issuer: COMPETENCE_LINK_ISSUER, credentialRef: credRef, keyId,
      status: 'verified', verified: true, reason: 'verified', reissuanceRequired: false, capabilityLabel: capLabel,
      milestoneTitle: msTitle, awardedAt, issuedAt, expiresAt, policyVersion: LEARN_M5_CAPSTONE_CONTRACT_VERSION,
      evidenceCommitmentDigest: digest, verifiedAt, opaqueUrl: `${COMPETENCE_LINK_ISSUER}/v/${credRef}`,
      verificationBasis: total > 0 ? `${retained}/${total} Phase E Retained + sealed unassisted defense` : 'Phase E Retained prerequisites + sealed unassisted defense',
    }),
  }
}

export function useLearnM5Capstones(options: UseLearnM5CapstonesOptions) {
  const controllerEpoch = ref(0)
  const stateFingerprint = ref('')
  const activeStation = ref<CapstoneStation>(options.initialStation && (CAPSTONE_STATIONS as readonly string[]).includes(options.initialStation) ? options.initialStation : 'apply')
  const selectedDeliverableTab = ref<CapstoneDeliverableTab>(options.initialDeliverableTab && (CAPSTONE_DELIVERABLE_TABS as readonly string[]).includes(options.initialDeliverableTab) ? options.initialDeliverableTab : 'bridge')
  const verifySubView = ref<CapstoneVerifySubView>('owner')
  const confirmRevokeOpen = ref(false)
  const copiedLink = ref(false)
  const liveAnnouncement = ref('')
  const effectiveCapabilities = shallowRef<LearnM5CapstoneCapabilityFlags>(LEARN_M5_CAPSTONE_CAPABILITIES)
  const state = shallowRef<CapstoneProjectedState>(EMPTY_STATE)
  let [lastEnabled, hasInitializedStation, hasUserPickedTab] = [false, options.initialStation !== undefined, options.initialDeliverableTab !== undefined]

  const readOpt = <T>(g?: MaybeRefOrGetter<T>): T | undefined => (g === undefined ? undefined : toValue(g))
  const isCheckingAccess = computed(() => Boolean(toValue(options.checkingAccess)))
  const isEnabled = computed(() => effectiveCapabilities.value.appliedCapstones)

  function failClosed(reason: CapstoneUnavailableReason, message: string): void {
    if (state.value.lifecycle !== 'unavailable' || stateFingerprint.value !== '') controllerEpoch.value += 1
    confirmRevokeOpen.value = false; copiedLink.value = false; liveAnnouncement.value = ''; stateFingerprint.value = ''
    state.value = Object.freeze({ ...EMPTY_STATE, lifecycle: 'unavailable', unavailableReason: reason, unavailableMessage: message })
  }
  function applyRedacted(patch: Partial<CapstoneProjectedState>): void {
    liveAnnouncement.value = ''; confirmRevokeOpen.value = false; copiedLink.value = false; activeStation.value = 'verify'; hasInitializedStation = true
    state.value = Object.freeze({ ...EMPTY_STATE, lifecycle: 'revoked_withdrawn', ...patch })
  }

  function syncState(): void {
    const caps = resolveCapabilities(options.enabled, options.capabilities)
    effectiveCapabilities.value = caps
    const checking = Boolean(toValue(options.checkingAccess))
    if (!caps.appliedCapstones) {
      if (lastEnabled || controllerEpoch.value === 0 || stateFingerprint.value !== '') controllerEpoch.value += 1
      confirmRevokeOpen.value = false; copiedLink.value = false; liveAnnouncement.value = ''; stateFingerprint.value = ''; state.value = EMPTY_STATE; lastEnabled = false
      return
    }
    lastEnabled = true
    if (checking) { confirmRevokeOpen.value = false; copiedLink.value = false }
    const rawNow = readOpt(options.nowMs)
    if (!isValidUtcMs(rawNow)) return failClosed('invalid_envelope', 'Authoritative server clock (nowMs) is required before verifying capstone credentials and expiries.')
    const nowMs = rawNow

    const [rawDeliverable, rawWriteup, rawLocalSummary, rawLocalOutcome, rawBridgeMeta, rawPrereqs, rawDefense, rawVerifier, rawWithdrawal] = [
      readOpt(options.deliverable), readOpt(options.writeup), readOpt(options.localLabSummary), readOpt(options.localOutcomeInput),
      readOpt(options.localBridgeMeta), readOpt(options.prerequisites), readOpt(options.sealedDefense), readOpt(options.publicVerification), readOpt(options.withdrawalAuthority),
    ]
    const [rawBackingUrls, rawRevocation, rawPrevRevoked, rawConsent, rawLifecycleState, rawHeldOut] = [
      readOpt(options.backingSourceUrls), readOpt(options.revocationState), Boolean(readOpt(options.previouslyRevokedOrWithdrawn)),
      Boolean(readOpt(options.linkConsentEnabled)), readOpt(options.lifecycleState), readOpt(options.heldOutTexts),
    ]
    if (rawBackingUrls != null && (!Array.isArray(rawBackingUrls) || rawBackingUrls.length > CAPSTONE_LIMITS.maxSourceDependencies || rawBackingUrls.some(u => typeof u !== 'string'))) return failClosed('invalid_envelope', 'Backing source URLs failed validation and have been withheld.')
    if (rawHeldOut != null && (!Array.isArray(rawHeldOut) || rawHeldOut.some(t => typeof t !== 'string'))) return failClosed('invalid_envelope', 'Held-out isolation records failed validation and have been withheld.')
    const heldOut = rawHeldOut ?? undefined

    const [subjectCheck, milestoneCheck, titleCheck, capLabelCheck] = [
      safeText(readOpt(options.subjectTitle), DEFAULTS.subject, CAPSTONE_LIMITS.maxTitleLength),
      safeText(readOpt(options.milestoneTitle), DEFAULTS.milestone, CAPSTONE_LIMITS.maxTitleLength),
      safeText(readOpt(options.capstoneTitle), DEFAULTS.capstone, CAPSTONE_LIMITS.maxTitleLength),
      safeText(readOpt(options.capabilityLabel), DEFAULTS.capability, CAPSTONE_LIMITS.maxCapabilityLabelLength),
    ]
    if (!subjectCheck.ok || !milestoneCheck.ok || !titleCheck.ok || !capLabelCheck.ok || milestoneCheck.text.length < 3 || capLabelCheck.text.length < 3) return failClosed('invalid_envelope', 'Capstone header text could not be validated and has been withheld.')
    if (detectPublicLabelPrivacyViolation(capLabelCheck.text) !== null || detectPublicLabelPrivacyViolation(milestoneCheck.text) !== null) return failClosed('privacy_violation', 'Public capstone labels failed zero-PII privacy verification and have been withheld.')
    if (detectCapstoneStandard20Violation({ subjectTitle: subjectCheck.text, milestoneTitle: milestoneCheck.text, capstoneTitle: titleCheck.text, capabilityLabel: capLabelCheck.text, deliverable: rawDeliverable ?? null, writeup: rawWriteup ?? null, localBridgeMeta: rawBridgeMeta ?? null, prerequisites: rawPrereqs ?? null, publicVerification: rawVerifier ?? null }, heldOut ? { heldOutTexts: heldOut } : undefined).length > 0) {
      return failClosed('disclosure_rejected', 'This Applied Capstone surface failed Learn Standard #20 structural isolation and has been withheld.')
    }

    const wRes = rawWithdrawal != null ? capstoneWithdrawalAuthoritySchema.safeParse(rawWithdrawal) : null
    if (wRes && !wRes.success) return failClosed('invalid_envelope', 'Live rights-withdrawal authority could not be validated.')
    const withdrawal: CapstoneWithdrawalAuthority = wRes ? wRes.data : { status: 'unavailable', reason: 'missing_withdrawal_authority' }

    const dRes = rawDeliverable != null ? capstoneDeliverableAttachmentSchema.safeParse(rawDeliverable) : null
    if (dRes && !dRes.success) return failClosed('invalid_envelope', 'Attached capstone deliverable failed schema validation and has been withheld.')
    const deliverable: CapstoneDeliverableAttachment | null = dRes ? dRes.data : null

    let writeup: CapstoneWriteupSummaryInput | null = null
    if (rawWriteup != null) {
      if (typeof rawWriteup !== 'object' || Array.isArray(rawWriteup)) return failClosed('invalid_envelope', 'Technical writeup metadata failed validation and has been withheld.')
      const [fn, wc, up, ex] = [safeText(rawWriteup.filename, '', 160), safeText(rawWriteup.wordCountLabel, '', 64), safeText(rawWriteup.updatedAtLabel, '', 64), safeText(rawWriteup.excerpt, '', CAPSTONE_LIMITS.maxSummaryLength)]
      if (!fn.ok || !wc.ok || !up.ok || !ex.ok || !fn.text || !ex.text) return failClosed('invalid_envelope', 'Technical writeup metadata failed validation and has been withheld.')
      writeup = Object.freeze({ filename: fn.text, wordCountLabel: wc.text, updatedAtLabel: up.text, excerpt: ex.text })
    }
    if (rawPrereqs != null && (!Array.isArray(rawPrereqs) || rawPrereqs.length > CAPSTONE_LIMITS.maxPrerequisites)) return failClosed('invalid_envelope', 'Phase E prerequisite records failed cardinality or shape validation and have been withheld.')
    const [prereqs, seenObjIds] = [[] as CapstonePrerequisiteItemInput[], new Set<string>()]
    for (const item of rawPrereqs ?? []) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) return failClosed('invalid_envelope', 'Phase E prerequisite records failed validation and have been withheld.')
      const r = capstonePrerequisiteRungSchema.safeParse({ objectiveId: item.objectiveId, rung: item.rung, liveReadiness: item.liveReadiness, evidenceAvailability: item.evidenceAvailability })
      const [l, s] = [safeText(item.label, '', 180), safeText(item.spanLabel, '', 80)]
      if (!r.success || seenObjIds.has(r.data.objectiveId) || !l.ok || !l.text || !s.ok) return failClosed('invalid_envelope', 'Phase E prerequisite records failed validation and have been withheld.')
      seenObjIds.add(r.data.objectiveId); prereqs.push(Object.freeze({ ...r.data, label: l.text, spanLabel: s.text || undefined, citationIndex: item.citationIndex }))
    }
    let bridge: CapstoneLocalBridgeProjection | null = null
    if (caps.bridgeLocalVerification && (rawLocalOutcome || rawLocalSummary)) {
      if (rawBridgeMeta != null && (typeof rawBridgeMeta !== 'object' || Array.isArray(rawBridgeMeta))) return failClosed('invalid_envelope', 'Local budds-bridge display metadata failed validation.')
      let summary: CapstoneLocalLabSummary; let outcome: LocalCapstoneOutcomeResult | null = null
      if (rawLocalOutcome) {
        const p = recordLocalCapstoneOutcomeInputSchema.safeParse(rawLocalOutcome)
        if (!p.success) return failClosed('invalid_envelope', 'Local budds-bridge outcome input failed validation and has been withheld.')
        outcome = recordLocalCapstoneOutcome(p.data)
        if (!outcome.accepted) return failClosed('invalid_envelope', 'Local budds-bridge outcome was rejected and has been withheld.')
        summary = p.data.localLabSummary
      }
      else {
        const p = capstoneLocalLabSummarySchema.safeParse(rawLocalSummary)
        if (!p.success) return failClosed('invalid_envelope', 'Local budds-bridge receipt failed schema validation and has been withheld.')
        summary = p.data
      }
      const [ws, ver, cmd, rec] = [safeText(rawBridgeMeta?.workstationLabel, 'Local workstation', 120), safeText(rawBridgeMeta?.bridgeVersion, 'budds-bridge (MIT)', 80), safeText(rawBridgeMeta?.commandLabel, `budds-bridge run ${summary.runner}`, 200), safeText(rawBridgeMeta?.recordedAtLabel, formatCapstoneUtcDateTime(summary.executedAtMs), 80)]
      if (!ws.ok || !ver.ok || !cmd.ok || !rec.ok) return failClosed('invalid_envelope', 'Local budds-bridge display metadata failed validation.')
      bridge = Object.freeze({ summary, outcome, awardsMastery: false as const, workstationLabel: ws.text, bridgeVersion: ver.text, commandLabel: cmd.text, observedSummary: `${summary.passedCount} of ${summary.passedCount + summary.failedCount} local ${summary.runner} tests observed`, recordedAtLabel: rec.text, boundaryNote: 'Learner-supplied local observation (awardsMastery: false). Never self-awards mastery or replaces unassisted defense.' })
    }
    const defRes = rawDefense != null ? capstoneSealedDefenseVerdictSchema.safeParse(rawDefense) : null
    if (defRes && !defRes.success) return failClosed('invalid_envelope', 'Sealed defense verdict failed schema validation and has been withheld.')
    const defense: CapstoneSealedDefenseVerdict | null = defRes ? defRes.data : null

    const retainedCount = prereqs.filter(p => p.rung === 'retained' && p.liveReadiness && p.evidenceAvailability === 'available').length
    const verifierRes = parsePublicVerifier(rawVerifier, nowMs, heldOut, retainedCount, prereqs.length)
    if (!verifierRes.ok) return failClosed(verifierRes.reason ?? 'invalid_envelope', verifierRes.reason === 'privacy_violation' ? 'Public verification sheet failed zero-PII privacy verification and has been withheld.' : 'Public verification sheet failed allowlist or Learn Standard #20 verification and has been withheld.')

    const candidateUrls = [...(defense ? defense.sourceDependencies.map(d => d.canonicalUrl) : []), ...(rawBackingUrls ?? [])]
    const withdrawnUrls = withdrawal.status === 'complete' ? countWithdrawnCanonicalUrls(candidateUrls, withdrawal.withdrawnCanonicalUrls) : 0
    const suppressedPrereqs = prereqs.filter(p => p.evidenceAvailability !== 'available').length
    const authUnavailable = withdrawal.status !== 'complete' || verifierRes.projection?.reason === 'withdrawal_authority_unavailable'
    const isWithdrawn = authUnavailable || withdrawnUrls > 0 || suppressedPrereqs > 0 || verifierRes.projection?.reason === 'backing_source_withdrawn'
    const isRevoked = rawRevocation === 'revoked' || rawPrevRevoked || verifierRes.projection?.status === 'revoked' || verifierRes.projection?.status === 'unavailable'

    let eligibility: CapstoneAwardEligibilityResult | null = null
    if (!isWithdrawn && deliverable && defense && prereqs.length > 0) {
      const eligRes = capstoneAwardEligibilityInputSchema.safeParse({
        currentState: 'defense_scored', evaluatedAt: nowMs, phaseEMasteryState: retainedCount === prereqs.length ? 'retained' : 'independent', deliverable, sealedDefense: defense,
        capabilityLabel: capLabelCheck.text, milestoneTitle: milestoneCheck.text, milestonePrerequisites: prereqs.map(({ objectiveId, rung, liveReadiness, evidenceAvailability }) => ({ objectiveId, rung, liveReadiness, evidenceAvailability })),
        withdrawalAuthority: withdrawal, ...(heldOut ? { heldOutTexts: [...heldOut] } : {}),
      })
      if (!eligRes.success) return failClosed('invalid_envelope', 'Capstone award eligibility envelope failed validation and has been withheld.')
      eligibility = evaluateCapstoneAwardEligibility(eligRes.data)
    }

    const defenseScoredAuthoritative = isAuthoritativeScoredDefense(defense, deliverable, nowMs)
    const defensePassed = isAuthoritativePassedDefense(defense, deliverable, nowMs)
    const nextFp = computeCapstoneOpaqueFingerprint({ s: subjectCheck.text, m: milestoneCheck.text, t: titleCheck.text, c: capLabelCheck.text, deliverable, writeup, bridge: bridge?.summary ?? null, prereqs, defense, defensePassed, defenseScoredAuthoritative, verifier: verifierRes.projection, isRevoked, isWithdrawn, authUnavailable, lifecycleState: rawLifecycleState ?? null, checking, rawConsent, caps })
    if (nextFp !== stateFingerprint.value) { controllerEpoch.value += 1; copiedLink.value = false; confirmRevokeOpen.value = false }
    stateFingerprint.value = nextFp

    if (isWithdrawn) return applyRedacted({ withdrawnSourceCount: authUnavailable && withdrawnUrls + suppressedPrereqs === 0 ? 0 : Math.max(1, withdrawnUrls + suppressedPrereqs), backingSourceWithdrawn: true, ownerRevoked: isRevoked, publicVerifier: failClosedVerifier(authUnavailable ? 'unavailable' : 'revoked', authUnavailable ? 'withdrawal_authority_unavailable' : 'backing_source_withdrawn', !authUnavailable, null, nowMs) })

    let nextLifecycle: CapstoneUiLifecycle = 'bridge_recorded'; let linkConsentActive = false; let publicVerifier: CapstonePublicVerifierProjection | null = null
    if (isRevoked) {
      const vProj = verifierRes.projection && !verifierRes.projection.verified ? verifierRes.projection : null
      const vReason = vProj && vProj.reason !== 'verified' ? vProj.reason : null
      const explicitOwnerRevoked = (rawRevocation === 'revoked' && (!vReason || vReason === 'revoked')) || (vProj?.status === 'revoked' && vReason === 'revoked')
      const revokedReason: Exclude<CompetenceVerificationReason, 'verified'> = vReason === 'owner_deleted' ? 'owner_deleted' : (rawPrevRevoked ? 'prior_revocation_requires_reissuance' : (vReason ?? (rawRevocation === 'revoked' ? 'revoked' : 'policy_violation')))
      const revokedStatus = REVOKED_VERIFIER_REASONS.has(revokedReason) ? 'revoked' : 'unavailable'
      if (!(explicitOwnerRevoked && rawLifecycleState === 'capstone_awarded' && revokedReason === 'revoked' && Boolean(eligibility?.eligible) && caps.verifiableCompetenceLinks && !checking)) return applyRedacted({ ownerRevoked: true, publicVerifier: failClosedVerifier(revokedStatus, revokedReason, true, null, nowMs) })
      nextLifecycle = 'revoked_withdrawn'; publicVerifier = failClosedVerifier('revoked', 'revoked', true, verifierRes.projection?.credentialRef ?? null, nowMs)
    }
    else if (!deliverable) nextLifecycle = 'empty_unstarted'
    else if (rawLifecycleState === 'capstone_awarded' && eligibility?.eligible) { nextLifecycle = 'awarded_verified'; publicVerifier = verifierRes.projection; linkConsentActive = Boolean(rawConsent && caps.verifiableCompetenceLinks && publicVerifier?.verified) }
    else if (rawLifecycleState === 'defense_scored' || (defense?.scoringStatus === 'scored' && (rawLifecycleState === 'defense_pending' || rawLifecycleState === 'capstone_awarded'))) nextLifecycle = 'defense_scored'
    else if (rawLifecycleState === 'defense_pending') nextLifecycle = 'defense_handoff'

    state.value = Object.freeze({
      lifecycle: nextLifecycle, unavailableReason: null, unavailableMessage: null, withdrawnSourceCount: 0, backingSourceWithdrawn: false,
      ownerRevoked: isRevoked, linkConsentActive, defensePassed, defenseScoredAuthoritative, subjectTitle: subjectCheck.text, milestoneTitle: milestoneCheck.text, capstoneTitle: titleCheck.text,
      capabilityLabel: capLabelCheck.text, deliverable, writeup, bridge, prerequisites: Object.freeze(prereqs), defense, publicVerifier, awardEligibility: eligibility,
    })
    if (!hasInitializedStation) { activeStation.value = nextLifecycle === 'defense_handoff' || nextLifecycle === 'defense_scored' ? 'defense' : (nextLifecycle === 'awarded_verified' || nextLifecycle === 'revoked_withdrawn' ? 'verify' : 'apply'); hasInitializedStation = true }
    if (!hasUserPickedTab && !bridge && deliverable) selectedDeliverableTab.value = 'github'
  }

  const fp = (g?: MaybeRefOrGetter<unknown>) => computeCapstoneOpaqueFingerprint(readOpt(g) ?? null)
  watch(() => [
    options.enabled === undefined ? LEARN_M5_CAPSTONE_CAPABILITIES.appliedCapstones : Boolean(toValue(options.enabled)),
    fp(options.capabilities), Boolean(toValue(options.checkingAccess)), readOpt(options.lifecycleState) ?? null,
    fp(options.subjectTitle), fp(options.milestoneTitle), fp(options.capstoneTitle), fp(options.capabilityLabel),
    fp(options.deliverable), fp(options.writeup), fp(options.localLabSummary), fp(options.localOutcomeInput),
    fp(options.localBridgeMeta), fp(options.prerequisites), fp(options.sealedDefense), fp(options.publicVerification),
    fp(options.withdrawalAuthority), fp(options.backingSourceUrls), readOpt(options.revocationState) ?? null,
    Boolean(readOpt(options.previouslyRevokedOrWithdrawn)), Boolean(readOpt(options.linkConsentEnabled)),
    fp(options.heldOutTexts), readOpt(options.nowMs) ?? null,
  ], () => syncState(), { immediate: true, flush: 'sync' })

  const lifecycle = computed(() => state.value.lifecycle)
  const controlsDisabled = computed(() => !isEnabled.value || isCheckingAccess.value || lifecycle.value === 'unavailable')
  const isAwarded = computed(() => lifecycle.value === 'awarded_verified')
  const isRevokedOrWithdrawn = computed(() => lifecycle.value === 'revoked_withdrawn')
  const isDefensePassed = computed(() => state.value.defensePassed)
  const isDefenseScoredAuthoritative = computed(() => state.value.defenseScoredAuthoritative)
  const canReissueLink = computed(() => !controlsDisabled.value && !state.value.backingSourceWithdrawn && state.value.ownerRevoked && effectiveCapabilities.value.verifiableCompetenceLinks && Boolean(state.value.awardEligibility?.eligible) && state.value.publicVerifier?.reason === 'revoked')
  const isRedacted = computed(() => state.value.backingSourceWithdrawn || (lifecycle.value === 'revoked_withdrawn' && !canReissueLink.value))
  const canBeginSealedDefense = computed(() => !controlsDisabled.value && !isRedacted.value && lifecycle.value === 'defense_handoff' && Boolean(state.value.deliverable))
  const publicLinkActive = computed(() => isAwarded.value && effectiveCapabilities.value.verifiableCompetenceLinks && state.value.linkConsentActive && !isCheckingAccess.value && Boolean(state.value.publicVerifier?.verified && state.value.publicVerifier.opaqueUrl))
  const retainedPrerequisitesCount = computed(() => state.value.prerequisites.filter(p => p.rung === 'retained' && p.liveReadiness && p.evidenceAvailability === 'available').length)
  const headlineMeta = computed(() => {
    if (isCheckingAccess.value) return { label: 'Checking entitlement…', dotClass: 'bg-[var(--learn-attention)]' }
    if (lifecycle.value === 'unavailable') return { label: 'Withheld · Verification required', dotClass: 'bg-destructive' }
    if (lifecycle.value === 'revoked_withdrawn') return { label: state.value.backingSourceWithdrawn ? 'Source withdrawn · Fail-closed' : (isRedacted.value ? 'Verification closed · Fail-closed' : 'Public link revoked / withdrawn'), dotClass: 'bg-destructive' }
    if (lifecycle.value === 'awarded_verified') return { label: 'Capstone awarded', dotClass: 'bg-green-700 dark:bg-green-400' }
    if (lifecycle.value === 'defense_scored') return isDefensePassed.value ? { label: 'Defense passed · Awaiting award', dotClass: 'bg-green-700 dark:bg-green-400' } : (isDefenseScoredAuthoritative.value ? { label: 'Defense not passed · Scored', dotClass: 'bg-destructive' } : { label: 'Defense verdict unavailable', dotClass: 'bg-[var(--learn-attention)]' })
    if (lifecycle.value === 'defense_handoff') return { label: 'Ready to seal defense room', dotClass: 'bg-primary' }
    return lifecycle.value === 'empty_unstarted' ? { label: 'Not started', dotClass: 'bg-muted-foreground' } : { label: 'Defense check pending', dotClass: 'bg-[var(--learn-attention)]' }
  })
  const stages = computed<readonly CapstoneStageNode[]>(() => {
    const [d, b, wd, red, lc, passed] = [state.value.deliverable, state.value.bridge, state.value.backingSourceWithdrawn, isRedacted.value, lifecycle.value, isDefensePassed.value]
    const pin = d ? (d.revisionPinKind === 'git_commit_sha' ? `Commit ${d.artifactRevision.slice(0, 8)}` : `Pin ${d.artifactRevision.slice(0, 12)}`) : 'Attach repo, writeup, or local lab'
    const bDetail = b ? `${b.summary.passedCount}/${b.summary.passedCount + b.summary.failedCount} local · awardsMastery: false` : 'Optional · awardsMastery: false'
    const n = (id: CapstoneStageNode['id'], label: string, status: CapstoneStageNode['status'], detail: string): CapstoneStageNode => ({ id, label, status, detail })
    if (lc === 'empty_unstarted') return Object.freeze([n('attached', 'Artifact Attached', 'pending', pin), n('bridge', 'Local Bridge Check', 'pending', 'Optional · awardsMastery: false'), n('defense', 'Unassisted Defense', 'pending', 'Sealed check required'), n('scored', 'Defense Scored', 'pending', 'Independent server verdict'), n('awarded', 'Capstone Awarded', 'pending', 'Paired with Phase E Retained')])
    if (lc === 'awarded_verified') return Object.freeze([n('attached', 'Artifact Attached', 'done', pin), n('bridge', 'Local Bridge Check', b ? 'observed' : 'done', b ? 'Recorded · awardsMastery: false' : 'Optional · awardsMastery: false'), n('defense', 'Unassisted Defense', 'done', 'Sealed check completed'), n('scored', 'Defense Scored', 'done', 'Passed · server verified'), n('awarded', 'Capstone Awarded', 'awarded', 'Mastered + Phase E Retained')])
    if (lc === 'defense_scored') return Object.freeze([n('attached', 'Artifact Attached', 'done', pin), n('bridge', 'Local Bridge Check', b ? 'observed' : 'done', b ? 'Recorded · awardsMastery: false' : 'Optional · awardsMastery: false'), n('defense', 'Unassisted Defense', 'done', 'Sealed check completed'), n('scored', 'Defense Scored', passed ? 'done' : (isDefenseScoredAuthoritative.value ? 'error' : 'pending'), passed ? 'Passed · server verified' : (isDefenseScoredAuthoritative.value ? 'Not passed · retake ineligible' : 'Verdict verification unavailable')), n('awarded', 'Capstone Awarded', 'pending', passed ? 'Awaiting Phase E Retained' : (isDefenseScoredAuthoritative.value ? 'Not awarded · verdict final' : 'Awaiting verified verdict'))])
    if (lc === 'revoked_withdrawn') return red ? Object.freeze([n('attached', 'Artifact Attached', 'pending', 'Redacted'), n('bridge', 'Local Bridge Check', 'pending', 'Withheld'), n('defense', 'Unassisted Defense', 'pending', 'Withheld'), n('scored', 'Defense Scored', 'pending', wd ? 'Under rights review' : 'Record closed'), n('awarded', 'Public Link Closed', 'error', wd ? 'Fail-closed source withdrawn' : 'Fail-closed closed')]) : Object.freeze([n('attached', 'Artifact Attached', 'done', pin), n('bridge', 'Local Bridge Check', b ? 'observed' : 'done', b ? 'Recorded · awardsMastery: false' : 'Optional · awardsMastery: false'), n('defense', 'Unassisted Defense', 'done', 'Sealed check completed'), n('scored', 'Defense Scored', 'done', 'Private record retained'), n('awarded', 'Public Link Closed', 'error', 'Fail-closed revoked')])
    return Object.freeze([n('attached', 'Artifact Attached', 'done', pin), n('bridge', 'Local Bridge Check', b ? 'observed' : 'pending', bDetail), n('defense', 'Unassisted Defense', 'current', lc === 'defense_handoff' ? 'Sealed room ready (#20)' : 'Pending sealed in-app check'), n('scored', 'Defense Scored', 'pending', 'Awaiting unassisted defense'), n('awarded', 'Capstone Awarded', 'pending', 'Requires defense + Retained')])
  })

  const canNavigate = () => isEnabled.value && lifecycle.value !== 'unavailable' && !isRedacted.value
  const setStation = (station: CapstoneStation): boolean => {
    if (!canNavigate() || !(CAPSTONE_STATIONS as readonly string[]).includes(station)) return false
    if (activeStation.value === station) return true
    activeStation.value = station; confirmRevokeOpen.value = false
    liveAnnouncement.value = `Switched to ${station === 'apply' ? 'Station 1: Apply and attach' : station === 'defense' ? 'Station 2: Sealed unassisted defense' : 'Station 3: Verifiable competence link'}.`
    options.onStationChange?.(station); return true
  }
  const setDeliverableTab = (tab: CapstoneDeliverableTab): boolean => canNavigate() && (CAPSTONE_DELIVERABLE_TABS as readonly string[]).includes(tab) ? ((hasUserPickedTab = true), (selectedDeliverableTab.value = tab), true) : false
  const setVerifySubView = (view: CapstoneVerifySubView): boolean => canNavigate() && (CAPSTONE_VERIFY_SUBVIEWS as readonly string[]).includes(view) ? ((verifySubView.value = view), true) : false
  const requestAttachDeliverable = (): boolean => controlsDisabled.value || isRedacted.value ? false : ((liveAnnouncement.value = 'Opening deliverable attachment flow.'), options.onAttachDeliverable?.(), true)
  const requestEnterDefenseHandoff = (): boolean => controlsDisabled.value || isRedacted.value || !state.value.deliverable || (lifecycle.value !== 'bridge_recorded' && lifecycle.value !== 'defense_handoff') ? false : ((activeStation.value = 'defense'), (liveAnnouncement.value = 'Preparing sealed unassisted defense room.'), options.onEnterDefenseHandoff?.(), true)
  const requestBeginSealedDefense = (): boolean => !canBeginSealedDefense.value ? false : ((liveAnnouncement.value = 'Starting sealed unassisted defense check.'), options.onBeginSealedDefense?.(), true)
  const requestToggleLinkConsent = (): boolean => {
    if (controlsDisabled.value || !isAwarded.value || !effectiveCapabilities.value.verifiableCompetenceLinks || isRevokedOrWithdrawn.value) return false
    const next = !state.value.linkConsentActive; confirmRevokeOpen.value = false; copiedLink.value = false
    liveAnnouncement.value = next ? 'Requesting public verification link activation.' : 'Requesting public verification link pause.'
    options.onToggleLinkConsent?.(next); return true
  }
  async function copyOpaqueLink(): Promise<boolean> {
    const url = state.value.publicVerifier?.opaqueUrl
    if (controlsDisabled.value || !publicLinkActive.value || !url) return false
    const capturedEpoch = controllerEpoch.value
    const writeText = typeof navigator !== 'undefined' ? navigator.clipboard?.writeText : undefined
    if (typeof writeText !== 'function') { copiedLink.value = false; liveAnnouncement.value = 'Clipboard copy unavailable. Copy the opaque verification URL directly.'; return false }
    try { await writeText.call(navigator.clipboard, url) }
    catch {
      if (controllerEpoch.value !== capturedEpoch || controlsDisabled.value || !publicLinkActive.value) return false
      copiedLink.value = false; liveAnnouncement.value = 'Could not copy link automatically. Copy the opaque verification URL directly.'; return false
    }
    if (controllerEpoch.value !== capturedEpoch || controlsDisabled.value || !publicLinkActive.value) return false
    copiedLink.value = true; liveAnnouncement.value = 'Opaque public verification link copied. Zero PII is included.'; options.onCopyLink?.(url); return true
  }
  const openRevokeConfirm = (): boolean => controlsDisabled.value || !publicLinkActive.value ? false : ((confirmRevokeOpen.value = true), (liveAnnouncement.value = 'Confirm immediate revocation of this public verification link.'), true)
  const cancelRevokeConfirm = (): void => { confirmRevokeOpen.value = false }
  const confirmRevokeLink = (): boolean => controlsDisabled.value || !publicLinkActive.value || !confirmRevokeOpen.value ? false : ((confirmRevokeOpen.value = false), (copiedLink.value = false), (liveAnnouncement.value = 'Requesting fail-closed revocation of public verification link.'), options.onRevokeLink?.(), true)
  const requestReissueLink = (): boolean => !canReissueLink.value ? false : ((liveAnnouncement.value = 'Requesting fresh opaque verification link.'), options.onReissueLink?.(), true)

  return {
    modeLabel: `mode: '${LEARN_M5_CAPSTONE_MODE}'`, state: readonly(state), controllerEpoch: readonly(controllerEpoch), stateFingerprint: readonly(stateFingerprint),
    lifecycle, isEnabled, isCheckingAccess, controlsDisabled, bridgeCapabilityEnabled: computed(() => effectiveCapabilities.value.bridgeLocalVerification),
    linksCapabilityEnabled: computed(() => effectiveCapabilities.value.verifiableCompetenceLinks), effectiveCapabilities: readonly(effectiveCapabilities),
    activeStation: readonly(activeStation), selectedDeliverableTab: readonly(selectedDeliverableTab), verifySubView: readonly(verifySubView),
    confirmRevokeOpen: readonly(confirmRevokeOpen), copiedLink: readonly(copiedLink), liveAnnouncement: readonly(liveAnnouncement),
    isAwarded, isRevokedOrWithdrawn, isRedacted, isDefensePassed, isDefenseScoredAuthoritative, canBeginSealedDefense, publicLinkActive, canReissueLink, retainedPrerequisitesCount, headlineMeta, stages,
    setStation, setDeliverableTab, setVerifySubView, requestAttachDeliverable, requestEnterDefenseHandoff, requestBeginSealedDefense,
    requestToggleLinkConsent, copyOpaqueLink, openRevokeConfirm, cancelRevokeConfirm, confirmRevokeLink, requestReissueLink,
  }
}
