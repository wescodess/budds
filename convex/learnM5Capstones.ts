import { v } from 'convex/values'
import type { Doc, Id } from './_generated/dataModel'
import {
  internalMutation,
  mutation,
  pilotMutation,
  pilotQuery,
  query,
  type MutationCtx,
  type QueryCtx,
} from './lib/pilotSpaceFunctions'
import { hasAccountDeletionTombstone } from './lib/accountDeletionTombstone'
import { getLiveFolder } from './lib/folderAncestry'
import { isDownstreamPublicSourceWithdrawn } from './lib/learnPhaseGDownstreamAuthority'
import { readAuthority, readRepresentationAuthority } from './lib/learnPhaseGSourceAuthority'
import { privacyDigest } from './lib/learnPrivacyDigest'
import { requireLearnV2MutationAccess, requireLearnV2QueryAccess } from './lib/learnV2Access'
import { withLearnReadBudget } from './lib/learnV2AuthorityReads'
import { documentHasCurrentRevision, documentMatchesSnapshot } from './lib/learnV2BackingSource'
import { readLearnV2ContentEvidenceSources } from './lib/learnV2ContentEvidenceReady'
import {
  LEARN_M5_CAPSTONE_OWNER_COLLECTIONS,
  LEARN_M5_CAPSTONE_STORAGE_VERSION,
  type LearnM5CapstoneOwnerCollection,
} from './lib/learnV2PersonalExportCollections'
import {
  assertPilotGenerationAllowed,
  assertUnloadedPilotRoots,
  hasStoredPilotScope,
  type PilotTarget,
} from './lib/learnV2PilotBoundary'
import { LearnAccessError } from './learnM2DailyLoop'
import { decodeBase64Url, encodeBase64Url, timingSafeEqualStrings } from '../shared/learn-m3-oauth-mcp'
import { FLAGSHIP_STARTER_TRACKS } from '../shared/learn-m3-starter-tracks'
import { isSafeMicroLabText, isValidMicroLabHttpsUrl } from '../shared/learn-m4-microlabs'
import { serializeCanonicalPhaseFJson } from '../shared/learn-m4-phase-f-planner'
import {
  CAPSTONE_LIMITS,
  COMPETENCE_LINK_ISSUER,
  COMPETENCE_LINK_SCHEMA_VERSION,
  LEARN_M5_CAPSTONE_CONTRACT_VERSION,
  LEARN_M5_CAPSTONE_MODE,
  PUBLIC_COMPETENCE_VERIFICATION_ALLOWED_KEYS,
  approvedCompetenceLabelsSchema,
  assertCapstoneStandard20Clean,
  buildCompetenceVerificationUrl,
  buildWithdrawnCanonicalUrlIndex,
  capstoneDeliverableAttachmentSchema,
  capstoneLearnerDefenseSummarySchema,
  capstoneLocalLabSummarySchema,
  computeEvidenceCommitmentDigest,
  detectPublicLabelPrivacyViolation,
  evaluateCapstoneAwardEligibility,
  generateCompetenceSigningKeyPair,
  isAppliedCapstonesEnabled,
  isBridgeLocalVerificationEnabled,
  isCanonicalSourceUrlWithdrawn,
  isVerifiableCompetenceLinksEnabled,
  normalizeCanonicalSourceUrl,
  projectLearnerSafeDefenseSummary,
  recordLocalCapstoneOutcome,
  signCompetenceCertificate,
  validateCapstoneStateTransition,
  verifyCompetenceCertificate,
  type ApprovedCompetenceLabels,
  type CapstoneDeliverableAttachment,
  type CapstoneEvidenceAvailability,
  type CapstoneLearnerDefenseSummary,
  type CapstoneLocalLabSummary,
  type CapstonePhaseEMasteryRung,
  type CapstonePrerequisiteRung,
  type CapstoneSealedDefenseVerdict,
  type CapstoneSourceDependency,
  type CapstoneWithdrawalAuthority,
  type CompetenceSigningKeyRegistryEntry,
  type PublicCompetenceVerificationProjection,
} from '../shared/learn-m5-capstones'
import { LearnInputValidationError } from '../shared/learn-v2-errors'
import {
  detectPrivateRubricEcho,
  parseStructuredAssessmentRubric,
  type LearnRubricEchoTextEntry,
} from '../shared/learn-v2-rubric-echo-guard'

type ReadCtx = QueryCtx | MutationCtx
type VoidAuditRef = Pick<Doc<'learningVoids'>, '_id' | 'phaseGDownstreamAuditPending'>
type SnapCheck = {
  readonly ok: boolean
  readonly overflow: boolean
  readonly canonicalUrl: string | null
  readonly digest: string | null
  readonly revision: number | null
  readonly recordRevision: number | null
}
type ExportOpts = { readonly openAssessmentActive: boolean, readonly sourceWithdrawn: boolean }
type CapstoneOwnerDoc =
  | Doc<'learnM5CapstoneArtifacts'>
  | Doc<'learnM5CapstoneLocalReceipts'>
  | Doc<'learnM5CapstoneAwards'>
  | Doc<'learnM5CompetenceLinks'>

export interface CapstoneSourceAuthorityPin {
  readonly canonicalUrl: string
  readonly pathRightsRevision: number | null
  readonly representationRightsRevision: number | null
}

interface LiveCanonicalUrlAuthority {
  readonly canonicalUrl: string
  readonly pathRightsRevision: number
  readonly representationRightsRevision: number
  readonly denied: boolean
}

interface LiveLadderCheck {
  readonly objectiveId: Id<'learnObjectives'>
  readonly rung: CapstonePhaseEMasteryRung
  readonly liveReadiness: boolean
  readonly evidenceAvailability: CapstoneEvidenceAvailability
  readonly withdrawn: boolean
  readonly overflow: boolean
  readonly canonicalUrls: readonly string[]
  readonly snapshotIds: readonly Id<'learnSourceSnapshots'>[]
}

interface StoredStandard20Guards {
  readonly overflow: boolean
  readonly rubrics: readonly unknown[]
  readonly heldOutTexts: readonly string[]
}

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

const COMPETENCE_SIGNING_ENVELOPE_FORMAT = 'ed25519-wrap-v1' as const
const CREDENTIAL_REF_RE = /^cred_[A-Za-z0-9_-]{16,96}$/u
const KEY_ID_RE = /^[a-z0-9][a-z0-9._-]{3,63}$/u
const STABLE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{1,127}$/u
const SHA256_HEX_RE = /^[0-9a-f]{64}$/u
const ZERO_SHA256_RE = /^0{64}$/u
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

const TERMINAL_OR_USED_OPPORTUNITY_PHASES = new Set<Doc<'learnAssessmentOpportunities'>['phase']>([
  'submitted_sealed',
  'scoring_pending',
  'scored_pass',
  'scored_fail',
  'invalid',
  'cancelled',
  'abandoned',
])

const CLOSED_OPPORTUNITY_PHASES = new Set<Doc<'learnAssessmentOpportunities'>['phase']>([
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

const appliedDisabled = () => ({
  ok: false as const,
  enabled: false as const,
  policyVersion: LEARN_M5_CAPSTONE_CONTRACT_VERSION,
  reason: 'm5_applied_capstones_disabled' as const,
})
const bridgeDisabled = () => ({
  ok: false as const,
  enabled: false as const,
  awardsMastery: false as const,
  policyVersion: LEARN_M5_CAPSTONE_CONTRACT_VERSION,
  reason: 'm5_bridge_local_verification_disabled' as const,
})
const linksDisabled = () => ({
  ok: false as const,
  enabled: false as const,
  policyVersion: LEARN_M5_CAPSTONE_CONTRACT_VERSION,
  reason: 'm5_verifiable_competence_links_disabled' as const,
})

const cmpUpdated = (a: { updatedAt: number }, b: { updatedAt: number }, ka: string, kb: string) =>
  (b.updatedAt - a.updatedAt) || (ka < kb ? -1 : ka > kb ? 1 : 0)

const singleOrThrow = <T>(rows: readonly T[], label: string): T | null => {
  if (rows.length > 1) throw new LearnAccessError(`Duplicate ${label} records detected`)
  return rows[0] ?? null
}

const toStableId = (raw: string): string => String(raw).replace(/;/gu, ':')
const deriveOpaqueOwnerKey = async (userId: string): Promise<string> =>
  `usr_${(await privacyDigest(['m5-capstone-owner-key:v1', userId])).slice(7, 39)}`

const isLadderRetainedReady = (l: Pick<LiveLadderCheck, 'rung' | 'liveReadiness' | 'evidenceAvailability'>): boolean =>
  l.rung === 'retained' && l.liveReadiness && l.evidenceAvailability === 'available'

async function assertM5TargetsOrdinaryInTx(ctx: ReadCtx, userId: string, targets: readonly PilotTarget[]): Promise<void> {
  if (targets.length === 0) return
  await assertUnloadedPilotRoots(ctx, userId, targets)
  await assertPilotGenerationAllowed(ctx, targets, userId)
}

function readIsolatedEnvSecret(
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

async function wrapEd25519PrivateKey(privateKey: CryptoKey, keyId: string, masterSecret: string) {
  const subtle = globalThis.crypto.subtle
  const pkcs8 = new Uint8Array(await subtle.exportKey('pkcs8', privateKey))
  const iv = new Uint8Array(12)
  globalThis.crypto.getRandomValues(iv)
  const aesKey = await deriveAesWrapKey(masterSecret)
  const ciphertext = await subtle.encrypt({ name: 'AES-GCM', iv, additionalData: UTF8_ENCODER.encode(keyId) }, aesKey, pkcs8)
  return { wrappedBase64Url: encodeBase64Url(new Uint8Array(ciphertext)), nonceBase64Url: encodeBase64Url(iv) }
}

async function unwrapEd25519PrivateKey(wrappedBase64Url: string, nonceBase64Url: string, keyId: string, masterSecret: string): Promise<CryptoKey> {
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

async function verifyBridgeLocalReceiptSignature(summary: CapstoneLocalLabSummary): Promise<boolean> {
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

function normalizeUniqueUrls(urls: readonly (string | null | undefined)[]): string[] {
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

function validateInputSourceUrls(urls: readonly string[] | undefined): string[] {
  if (!urls || urls.length === 0) return []
  if (urls.length > CAPSTONE_LIMITS.maxSourceDependencies) throw new LearnInputValidationError('sourceCanonicalUrls exceeds bounded limit')
  for (const url of urls) {
    if (!isValidMicroLabHttpsUrl(url)) throw new LearnInputValidationError('sourceCanonicalUrls contains an invalid public HTTPS URL')
  }
  return normalizeUniqueUrls(urls)
}

function validateOptionalSafeText(value: string | undefined, label: string, min: number, max: number): string | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'string' || value !== value.trim() || value.length < min || value.length > max || !isSafeMicroLabText(value)) {
    throw new LearnInputValidationError(`${label} must be safe trimmed text (${min}..${max} chars)`)
  }
  assertCapstoneStandard20Clean(value, label)
  return value
}

/** Private-only owner workspace label sanitization — NEVER auto-approves public competence links. */
function toPrivateWorkspaceLabels(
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
async function resolveServerApprovedPublicLabelsInTx(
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

function assertPublicProjectionAllowlist(projection: PublicCompetenceVerificationProjection): PublicCompetenceVerificationProjection {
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

async function collectObjectiveStandard20GuardsInTx(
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

function assertPayloadCleanAgainstStoredAssessments(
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

async function toSha256Hex(raw: string | undefined, fallbackParts: readonly string[]): Promise<string> {
  if (raw && SHA256_HEX_RE.test(raw) && !ZERO_SHA256_RE.test(raw)) return raw
  return (await privacyDigest(raw ? ['m5-sha256:v1', raw] : ['m5-sha256:v1', ...fallbackParts])).replace(/^sha256:/u, '')
}

async function findOwnerUserRowInTx(ctx: ReadCtx, userId: string): Promise<Doc<'users'> | null> {
  return singleOrThrow(
    await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', userId)).take(2),
    'user authority',
  )
}

async function resolveOwnerUserRowInTx(ctx: ReadCtx, userId: string): Promise<Doc<'users'>> {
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

async function resolveOwnedScopeInTx(
  ctx: ReadCtx,
  userId: string,
  learningVoidId: Id<'learningVoids'>,
  blueprintRevisionId?: Id<'learnBlueprintRevisions'>,
  milestoneId?: Id<'learnMilestones'>,
  objectiveId?: Id<'learnObjectives'>,
) {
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
async function verifyLiveT0SourceSnapshotInTx(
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

async function collectVoidWithdrawalContextInTx(ctx: ReadCtx, userId: string, learningVoid: VoidAuditRef, candidateUrls: readonly string[]) {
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

function evaluateRowWithdrawnUrls(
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

function buildSourceAuthorityPinsFromLive(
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

async function verifySubmissionAndAttemptEvidenceInTx(
  ctx: ReadCtx,
  userId: string,
  learningVoid: VoidAuditRef,
  submissionId: Id<'learnResponses'>,
  attemptId: Id<'masteryAttempts'> | null,
  snapCache: Map<string, SnapCheck>,
) {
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

async function resolveObjectiveLadderLiveInTx(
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

async function resolvePrerequisiteObjectivesInTx(
  ctx: ReadCtx,
  userId: string,
  blueprintRevisionId: Id<'learnBlueprintRevisions'>,
  milestoneId: Id<'learnMilestones'>,
  objectiveId: Id<'learnObjectives'>,
) {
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
    return { overflow: true, objectives: [] as Doc<'learnObjectives'>[] }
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
    ? { overflow: true, objectives: [] as Doc<'learnObjectives'>[] }
    : { overflow: false, objectives }
}

/**
 * Authoritative Phase C sealed defense resolver.
 * Strictly enforces persisted handoff binding (`defenseOpportunityId`, `defenseHandoffOpenedAtMs`,
 * `defenseHandoffBinding`), single-use submission/opportunity binding, live T0 evidence checks,
 * and constructs verdict bindings ONLY from the persisted handoff binding (never synthesized from
 * the mutable candidate artifact).
 */
async function resolveAuthoritativeSealedDefenseInTx(
  ctx: ReadCtx,
  userId: string,
  learningVoid: VoidAuditRef,
  artifact: Doc<'learnM5CapstoneArtifacts'>,
  submissionId: Id<'learnResponses'>,
  attemptId: Id<'masteryAttempts'>,
  snapCache: Map<string, SnapCheck>,
) {
  if (
    artifact.defenseOpportunityId === undefined
    || artifact.defenseHandoffOpenedAtMs === undefined
    || artifact.defenseHandoffBinding === undefined
  ) {
    return { ok: false as const, reason: 'defense_handoff_binding_missing' as const, overflow: false }
  }
  const binding = artifact.defenseHandoffBinding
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
    || CLOSED_OPPORTUNITY_PHASES.has(boundOpportunity.phase)
  ) {
    return { ok: false as const, reason: 'defense_opportunity_unavailable' as const, overflow: false }
  }

  // Enforce single-use opportunity & submission binding across capstone artifacts and awards.
  const [oppArtifacts, subAwards, oppAwards] = await Promise.all([
    ctx.db
      .query('learnM5CapstoneArtifacts')
      .withIndex('by_userId_and_defenseOpportunityId', q => q.eq('userId', userId).eq('defenseOpportunityId', artifact.defenseOpportunityId))
      .take(2),
    ctx.db
      .query('learnM5CapstoneAwards')
      .withIndex('by_userId_and_defenseSubmissionId', q => q.eq('userId', userId).eq('defenseSubmissionId', submissionId))
      .take(2),
    ctx.db
      .query('learnM5CapstoneAwards')
      .withIndex('by_userId_and_defenseOpportunityId', q => q.eq('userId', userId).eq('defenseOpportunityId', artifact.defenseOpportunityId))
      .take(2),
  ])
  if (oppArtifacts.some(row => row._id !== artifact._id)) {
    return { ok: false as const, reason: 'defense_opportunity_already_bound' as const, overflow: false }
  }
  if (subAwards.some(row => row.capstoneArtifactId !== artifact._id)) {
    return { ok: false as const, reason: 'defense_submission_already_used' as const, overflow: false }
  }
  if (oppAwards.some(row => row.capstoneArtifactId !== artifact._id)) {
    return { ok: false as const, reason: 'defense_opportunity_already_used' as const, overflow: false }
  }

  const submission = await ctx.db.get(submissionId)
  if (
    !submission
    || submission.userId !== userId
    || hasStoredPilotScope(submission)
    || submission.scopeKind !== 'v2'
    || submission.learningVoidId !== learningVoid._id
    || submission.blueprintRevisionId !== artifact.blueprintRevisionId
    || submission.objectiveId !== artifact.objectiveId
    || !('assessmentOpportunityId' in submission)
  ) {
    return { ok: false as const, reason: 'defense_submission_not_found' as const, overflow: false }
  }
  if (submission.assessmentOpportunityId !== artifact.defenseOpportunityId) {
    return { ok: false as const, reason: 'defense_opportunity_mismatch' as const, overflow: false }
  }
  if (submission.acceptedAt < artifact.attachedAtMs) {
    return { ok: false as const, reason: 'defense_predates_deliverable' as const, overflow: false }
  }
  if (submission.acceptedAt < artifact.defenseHandoffOpenedAtMs || submission.acceptedAt < binding.openedAtMs) {
    return { ok: false as const, reason: 'defense_predates_handoff' as const, overflow: false }
  }
  if (submission.evidenceStatus !== 'available' || submission.invalidatedAt !== undefined || submission.currentEligibility !== 'eligible') {
    return { ok: false as const, reason: 'defense_submission_ineligible' as const, overflow: false }
  }
  if (binding.assessmentRevision !== artifact.assessmentRevision) {
    return { ok: false as const, reason: 'defense_assessment_revision_mismatch' as const, overflow: false }
  }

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
  ) {
    return { ok: false as const, reason: 'defense_attempt_mismatch' as const, overflow: false }
  }

  const executions = await ctx.db
    .query('learnScoringExecutions')
    .withIndex('by_userId_and_submissionId', q => q.eq('userId', userId).eq('submissionId', submission._id))
    .take(M5_CAPSTONE_BOUNDED_LIMITS.maxScoringExecutionsPerSubmission + 1)
  if (executions.length > M5_CAPSTONE_BOUNDED_LIMITS.maxScoringExecutionsPerSubmission) {
    return { ok: false as const, reason: 'scoring_executions_overflow' as const, overflow: true }
  }
  const validated = executions.filter(
    e =>
      e.assessmentOpportunityId === artifact.defenseOpportunityId
      && e.authoritativeAttemptId === attempt._id
      && e.outcome === 'validated'
      && e.evidenceStatus === 'available'
      && e.invalidatedAt === undefined,
  )
  if (validated.length !== 1) return { ok: false as const, reason: 'defense_not_authoritatively_scored' as const, overflow: false }
  const exec = validated[0]!

  const pins = submission.assessmentPins
  const caseId = pins.kind === 'measurement' ? pins.itemPins.caseId : pins.caseId
  const assessmentCase = await ctx.db.get(caseId)
  if (!assessmentCase || assessmentCase.userId !== userId || hasStoredPilotScope(assessmentCase)) {
    return { ok: false as const, reason: 'defense_case_unavailable' as const, overflow: false }
  }

  const ev = await verifySubmissionAndAttemptEvidenceInTx(ctx, userId, learningVoid, submission._id, attempt._id, snapCache)
  if (ev.overflow || ev.snapshotIds.length > CAPSTONE_LIMITS.maxSourceDependencies || ev.sourceDeps.length > CAPSTONE_LIMITS.maxSourceDependencies) {
    return { ok: false as const, reason: 'defense_evidence_overflow' as const, overflow: true }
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
    ok: true as const,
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
 * Unified live T0 evidence, Phase E prerequisite ladder/excerpt, and canonical withdrawal evaluator
 * shared across award eligibility, competence issuance, live verification, AND rollback personal export.
 */
async function evaluateAwardLineageLiveInTx(
  ctx: ReadCtx,
  userId: string,
  learningVoid: VoidAuditRef,
  input: {
    readonly blueprintRevisionId: Id<'learnBlueprintRevisions'>
    readonly milestoneId: Id<'learnMilestones'>
    readonly objectiveId: Id<'learnObjectives'>
    readonly defenseSubmissionId?: Id<'learnResponses'>
    readonly defenseAttemptId?: Id<'masteryAttempts'> | null
    readonly prerequisiteObjectiveIds?: readonly Id<'learnObjectives'>[]
    readonly sourceSnapshotIds?: readonly Id<'learnSourceSnapshots'>[]
    readonly sourceCanonicalUrls: readonly string[]
    readonly sourceAuthorityPins?: readonly CapstoneSourceAuthorityPin[]
    readonly extraSnapshotIds?: readonly Id<'learnSourceSnapshots'>[]
    readonly extraUrls?: readonly string[]
    readonly extraPins?: readonly CapstoneSourceAuthorityPin[]
    readonly snapCache?: Map<string, SnapCheck>
  },
) {
  const snapCache = input.snapCache ?? new Map<string, SnapCheck>()
  const storedSnaps = input.sourceSnapshotIds ?? []
  const extraSnaps = input.extraSnapshotIds ?? []
  const storedPrereqs = input.prerequisiteObjectiveIds ?? []
  let overflow =
    storedSnaps.length > CAPSTONE_LIMITS.maxSourceDependencies
    || extraSnaps.length > CAPSTONE_LIMITS.maxSourceDependencies
    || storedPrereqs.length > M5_CAPSTONE_BOUNDED_LIMITS.maxPrerequisitesPerMilestone
  let anyEvidenceWithdrawn = false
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

  if (input.defenseSubmissionId !== undefined) {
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

  const targetLadder = await resolveObjectiveLadderLiveInTx(ctx, userId, learningVoid, input.blueprintRevisionId, input.objectiveId, snapCache)
  if (targetLadder.overflow) overflow = true
  if (targetLadder.withdrawn) anyEvidenceWithdrawn = true
  for (const id of targetLadder.snapshotIds) pushSnapId(id)
  collectedUrls.push(...targetLadder.canonicalUrls)
  const phaseELadderReady = isLadderRetainedReady(targetLadder)

  // Always union live current prerequisite objectives with stored prerequisiteObjectiveIds so rollback export & verification never miss current ladder/excerpt withdrawals.
  const livePrereqRes = await resolvePrerequisiteObjectivesInTx(ctx, userId, input.blueprintRevisionId, input.milestoneId, input.objectiveId)
  if (livePrereqRes.overflow) overflow = true
  const prereqIdOrder: Id<'learnObjectives'>[] = []
  const seenPrereqIds = new Set<string>()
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

  const prereqLadders: LiveLadderCheck[] = []
  let allPrerequisitesRetained = prereqIdOrder.length > 0 && !overflow
  for (const prereqObjId of prereqIdOrder.slice(0, M5_CAPSTONE_BOUNDED_LIMITS.maxPrerequisitesPerMilestone)) {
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
  const voidIndex = buildWithdrawnCanonicalUrlIndex(voidWithdrawnUrls)
  const liveDiscoveredWithdrawn = new Set<string>()
  for (const url of backingSourceUrls) {
    const live = liveAuthorityByUrl.get(url)
    if (!live || live.denied || isCanonicalSourceUrlWithdrawn(url, voidIndex)) liveDiscoveredWithdrawn.add(url)
  }
  const mergedWithdrawn = new Set<string>([...voidWithdrawnUrls, ...primaryWithdrawn, ...extraWithdrawn, ...liveDiscoveredWithdrawn])
  if (anyEvidenceWithdrawn) for (const u of backingSourceUrls) mergedWithdrawn.add(u)
  const withdrawalAuthority: CapstoneWithdrawalAuthority = overflow
    ? { status: 'incomplete', reason: 'bounded_scan_overflow' }
    : { status: 'complete', withdrawnCanonicalUrls: [...mergedWithdrawn] }

  return {
    overflow,
    anyEvidenceWithdrawn,
    phaseELadderReady,
    allPrerequisitesRetained,
    targetLadder,
    prereqLadders,
    livePrereqObjectives: livePrereqRes.objectives,
    combinedSnapshotIds: collectedSnapIds,
    backingSourceUrls,
    liveAuthorityByUrl,
    withdrawnCount: mergedWithdrawn.size,
    withdrawalAuthority,
  }
}

const buildDeliverableFromRow = (row: Doc<'learnM5CapstoneArtifacts'>): CapstoneDeliverableAttachment => ({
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

const buildLocalSummaryFromRow = (row: Doc<'learnM5CapstoneLocalReceipts'>): CapstoneLocalLabSummary => ({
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

async function loadPublicKeyRegistryInTx(ctx: ReadCtx): Promise<{ readonly overflow: boolean, readonly entries: CompetenceSigningKeyRegistryEntry[] }> {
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

async function evaluateCompetenceLinkLiveInTx(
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
    && artifact
    && artifact.userId === link.userId
    && artifact.lifecycleState === 'capstone_awarded',
  )

  if (!validLineage || !scope || !scope.milestone || !scope.objective || !award) {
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

  const [approvedLabels, std20Guards, lineage] = await Promise.all([
    resolveServerApprovedPublicLabelsInTx(ctx, scope.milestone, scope.objective),
    collectObjectiveStandard20GuardsInTx(ctx, link.userId, link.learningVoidId, link.blueprintRevisionId, [scope.objective]),
    evaluateAwardLineageLiveInTx(ctx, link.userId, scope.learningVoid, {
      blueprintRevisionId: link.blueprintRevisionId,
      milestoneId: link.milestoneId,
      objectiveId: link.objectiveId,
      defenseSubmissionId: link.defenseSubmissionId,
      defenseAttemptId: link.defenseAttemptId,
      prerequisiteObjectiveIds: link.prerequisiteObjectiveIds,
      sourceSnapshotIds: link.sourceSnapshotIds,
      sourceCanonicalUrls: link.sourceCanonicalUrls,
      sourceAuthorityPins: link.sourceAuthorityPins,
      extraSnapshotIds: award.sourceSnapshotIds,
      extraUrls: award.sourceCanonicalUrls,
      extraPins: award.sourceAuthorityPins,
    }),
  ])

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
      : lineage.withdrawalAuthority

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
// Pillar 1 — Applied Capstones, budds-bridge Local Receipts & Sealed Defense
// ============================================================================

export const getCapstoneWorkspaceState = pilotQuery({
  args: {
    learningVoidId: v.id('learningVoids'),
    blueprintRevisionId: v.optional(v.id('learnBlueprintRevisions')),
    capstoneId: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    if (!isAppliedCapstonesEnabled()) return null
    const userId = await requireLearnV2QueryAccess(ctx)
    await assertM5TargetsOrdinaryInTx(ctx, userId, [
      { table: 'learningVoids', id: args.learningVoidId },
      ...(args.blueprintRevisionId !== undefined ? [{ table: 'learnBlueprintRevisions', id: args.blueprintRevisionId }] : []),
    ])
    return await withLearnReadBudget(ctx, async (budgetCtx) => {
      await resolveOwnerUserRowInTx(budgetCtx, userId)
      const scope = await resolveOwnedScopeInTx(budgetCtx, userId, args.learningVoidId, args.blueprintRevisionId)
      if (!scope) return null

      const nowMs = Date.now()
      const [vid, revId] = [scope.learningVoid._id, scope.blueprintRevision._id]
      const [artifactsRaw, awardsRaw, linksRaw, milestonesRaw] = await Promise.all([
        budgetCtx.db
          .query('learnM5CapstoneArtifacts')
          .withIndex('by_userId_and_learningVoidId_and_blueprintRevisionId', q =>
            q.eq('userId', userId).eq('learningVoidId', vid).eq('blueprintRevisionId', revId))
          .take(M5_CAPSTONE_BOUNDED_LIMITS.maxCapstonesPerVoid + 1),
        budgetCtx.db
          .query('learnM5CapstoneAwards')
          .withIndex('by_userId_and_learningVoidId_and_blueprintRevisionId', q =>
            q.eq('userId', userId).eq('learningVoidId', vid).eq('blueprintRevisionId', revId))
          .take(M5_CAPSTONE_BOUNDED_LIMITS.maxCapstonesPerVoid + 1),
        budgetCtx.db
          .query('learnM5CompetenceLinks')
          .withIndex('by_userId_and_learningVoidId_and_blueprintRevisionId', q =>
            q.eq('userId', userId).eq('learningVoidId', vid).eq('blueprintRevisionId', revId))
          .take(M5_CAPSTONE_BOUNDED_LIMITS.maxCompetenceLinksPerOwner + 1),
        budgetCtx.db
          .query('learnMilestones')
          .withIndex('by_userId_and_blueprintRevisionId_and_order', q =>
            q.eq('userId', userId).eq('blueprintRevisionId', revId))
          .take(M5_CAPSTONE_BOUNDED_LIMITS.maxPrerequisitesPerMilestone + 1),
      ])
      if (
        artifactsRaw.length > M5_CAPSTONE_BOUNDED_LIMITS.maxCapstonesPerVoid
        || awardsRaw.length > M5_CAPSTONE_BOUNDED_LIMITS.maxCapstonesPerVoid
        || linksRaw.length > M5_CAPSTONE_BOUNDED_LIMITS.maxCompetenceLinksPerOwner
        || milestonesRaw.length > M5_CAPSTONE_BOUNDED_LIMITS.maxPrerequisitesPerMilestone
      ) {
        return null
      }

      const sortedArtifacts = [...artifactsRaw].sort((a, b) => cmpUpdated(a, b, a.capstoneId, b.capstoneId))
      const primary = args.capstoneId
        ? (sortedArtifacts.find(a => a.capstoneId === args.capstoneId) ?? null)
        : (sortedArtifacts[0] ?? null)

      let latestReceipt: Doc<'learnM5CapstoneLocalReceipts'> | null = null
      if (primary) {
        const primaryReceipts = await budgetCtx.db
          .query('learnM5CapstoneLocalReceipts')
          .withIndex('by_userId_and_capstoneArtifactId', q => q.eq('userId', userId).eq('capstoneArtifactId', primary._id))
          .take(M5_CAPSTONE_BOUNDED_LIMITS.maxLocalReceiptsPerCapstone + 1)
        if (primaryReceipts.length > M5_CAPSTONE_BOUNDED_LIMITS.maxLocalReceiptsPerCapstone) return null
        // Restrict workspace receipt selection strictly to receipts matching the current artifact & assessment revision.
        latestReceipt = [...primaryReceipts]
          .filter(r => r.artifactRevision === primary.artifactRevision && r.assessmentRevision === primary.assessmentRevision)
          .sort((a, b) => b.createdAt - a.createdAt)[0] ?? null
      }

      const snapCache = new Map<string, SnapCheck>()
      const milestone = primary ? await budgetCtx.db.get(primary.milestoneId) : (milestonesRaw[0] ?? null)
      const objective = primary ? await budgetCtx.db.get(primary.objectiveId) : null

      let prerequisites: Array<{
        objectiveId: string
        rung: CapstonePhaseEMasteryRung
        liveReadiness: boolean
        evidenceAvailability: CapstoneEvidenceAvailability
        label: string
      }> = []
      let prereqObjectives: Doc<'learnObjectives'>[] = []
      let prereqOverflow = false
      let anyPrereqWithdrawn = false
      const candidateUrls: string[] = primary
        ? [...primary.sourceCanonicalUrls, ...(primary.sourceAuthorityPins?.map(p => p.canonicalUrl) ?? [])]
        : []

      if (primary && milestone) {
        const prereqRes = await resolvePrerequisiteObjectivesInTx(budgetCtx, userId, revId, milestone._id, primary.objectiveId)
        prereqOverflow = prereqRes.overflow
        prereqObjectives = prereqRes.objectives
        if (!prereqOverflow) {
          prerequisites = await Promise.all(prereqRes.objectives.map(async (obj) => {
            const ladder = await resolveObjectiveLadderLiveInTx(budgetCtx, userId, scope.learningVoid, revId, obj._id, snapCache)
            if (ladder.overflow) prereqOverflow = true
            if (ladder.withdrawn) anyPrereqWithdrawn = true
            candidateUrls.push(...ladder.canonicalUrls)
            return {
              objectiveId: toStableId(String(obj._id)),
              rung: ladder.rung,
              liveReadiness: ladder.liveReadiness,
              evidenceAvailability: ladder.evidenceAvailability,
              label: obj.capability?.trim() || obj.title,
            }
          }))
        }
      }

      const matchingAward = primary?.capstoneAwardId ? (awardsRaw.find(a => a._id === primary.capstoneAwardId) ?? null) : null
      if (matchingAward) {
        candidateUrls.push(...matchingAward.sourceCanonicalUrls, ...(matchingAward.sourceAuthorityPins?.map(p => p.canonicalUrl) ?? []))
      }

      let sealedDefenseSummary: CapstoneLearnerDefenseSummary | null = null
      let defenseOverflow = false
      let defenseWithdrawn = false
      if (primary?.defenseSubmissionId && primary.defenseAttemptId) {
        const def = await resolveAuthoritativeSealedDefenseInTx(
          budgetCtx,
          userId,
          scope.learningVoid,
          primary,
          primary.defenseSubmissionId,
          primary.defenseAttemptId,
          snapCache,
        )
        if (def.ok) {
          sealedDefenseSummary = projectLearnerSafeDefenseSummary(def.verdict)
          candidateUrls.push(...def.canonicalUrls)
          if (def.withdrawn) defenseWithdrawn = true
        }
        else if (def.overflow) {
          defenseOverflow = true
        }
      }

      // Prefer an active competence link over previously revoked links so fresh reissuance immediately replaces revoked state.
      const latestLink = primary
        ? ([...linksRaw.filter(l => l.capstoneArtifactId === primary._id)].sort((a, b) => {
            const aActive = a.revocationState === 'active' ? 1 : 0
            const bActive = b.revocationState === 'active' ? 1 : 0
            if (aActive !== bActive) return bActive - aActive
            return cmpUpdated(a, b, a.credentialRef, b.credentialRef)
          })[0] ?? null)
        : null
      const publicVerification =
        latestLink && isVerifiableCompetenceLinksEnabled()
          ? await evaluateCompetenceLinkLiveInTx(budgetCtx, latestLink, nowMs)
          : null

      const backingSourceUrls = normalizeUniqueUrls(candidateUrls)
      const { liveAuthorityByUrl, voidWithdrawnUrls, overflow: voidOverflow } = await collectVoidWithdrawalContextInTx(
        budgetCtx,
        userId,
        scope.learningVoid,
        backingSourceUrls,
      )
      const primaryWithdrawn = primary
        ? evaluateRowWithdrawnUrls(primary.sourceCanonicalUrls, primary.sourceAuthorityPins, liveAuthorityByUrl, voidWithdrawnUrls)
        : new Set<string>()
      const awardWithdrawn = matchingAward
        ? evaluateRowWithdrawnUrls(matchingAward.sourceCanonicalUrls, matchingAward.sourceAuthorityPins, liveAuthorityByUrl, voidWithdrawnUrls)
        : new Set<string>()
      const mergedWithdrawn = new Set<string>([...voidWithdrawnUrls, ...primaryWithdrawn, ...awardWithdrawn])
      const authorityIncomplete = prereqOverflow || defenseOverflow || voidOverflow
      const withdrawalAuthority: CapstoneWithdrawalAuthority = authorityIncomplete
        ? { status: 'incomplete', reason: 'bounded_scan_overflow' }
        : { status: 'complete', withdrawnCanonicalUrls: [...mergedWithdrawn] }

      const withdrawnSourceDetected =
        authorityIncomplete
        || mergedWithdrawn.size > 0
        || anyPrereqWithdrawn
        || defenseWithdrawn
        || publicVerification?.reason === 'backing_source_withdrawn'
        || publicVerification?.reason === 'withdrawal_authority_unavailable'

      const capabilities = {
        appliedCapstones: isAppliedCapstonesEnabled(),
        bridgeLocalVerification: isBridgeLocalVerificationEnabled(),
        verifiableCompetenceLinks: isVerifiableCompetenceLinksEnabled(),
      }

      // Server-side workspace suppression: NEVER transmit source-dependent deliverable text, writeup excerpts,
      // labels, bridge metadata, defense details, or backing URLs when canonical withdrawal or incomplete authority fires.
      if (withdrawnSourceDetected || withdrawalAuthority.status !== 'complete') {
        const suppressedPublicVerification: PublicCompetenceVerificationProjection = Object.freeze({
          schemaVersion: COMPETENCE_LINK_SCHEMA_VERSION,
          issuer: COMPETENCE_LINK_ISSUER,
          credentialRef: null,
          status: authorityIncomplete ? ('unavailable' as const) : ('revoked' as const),
          verified: false as const,
          reason: authorityIncomplete ? ('withdrawal_authority_unavailable' as const) : ('backing_source_withdrawn' as const),
          reissuanceRequired: !authorityIncomplete,
          verifiedAt: nowMs,
        })
        return {
          enabled: true as const,
          contractVersion: LEARN_M5_CAPSTONE_CONTRACT_VERSION,
          capabilities,
          learningVoidId: vid,
          blueprintRevisionId: revId,
          milestoneId: primary?.milestoneId ?? milestone?._id ?? null,
          objectiveId: primary?.objectiveId ?? null,
          capstoneArtifactId: primary?._id ?? null,
          defenseOpportunityId: null as Id<'learnAssessmentOpportunities'> | null,
          lifecycleState: primary?.lifecycleState ?? null,
          subjectTitle: 'Applied Capstones',
          milestoneTitle: 'Applied Milestone',
          capstoneTitle: 'Applied Capstone',
          capabilityLabel: 'Applied Milestone Competence',
          deliverable: null,
          writeup: null,
          localLabSummary: null,
          localBridgeMeta: null,
          prerequisites: [] as typeof prerequisites,
          sealedDefense: null,
          publicVerification: suppressedPublicVerification,
          withdrawalAuthority: authorityIncomplete
            ? withdrawalAuthority
            : ({ status: 'complete' as const, withdrawnCanonicalUrls: [] as string[] } as CapstoneWithdrawalAuthority),
          backingSourceUrls: [] as string[],
          revocationState: latestLink ? ('revoked' as const) : null,
          previouslyRevokedOrWithdrawn: true,
          linkConsentEnabled: false,
          activeCredentialRef: null,
          awardsMastery: false,
          withdrawnSourceDetected: true,
          evaluatedAtMs: nowMs,
        }
      }

      const approvedCatalogLabels = milestone && objective ? await resolveServerApprovedPublicLabelsInTx(budgetCtx, milestone, objective) : null
      const privateLabels = milestone && objective ? toPrivateWorkspaceLabels(milestone, objective) : null
      const response = {
        enabled: true as const,
        contractVersion: LEARN_M5_CAPSTONE_CONTRACT_VERSION,
        capabilities,
        learningVoidId: vid,
        blueprintRevisionId: revId,
        milestoneId: primary?.milestoneId ?? milestone?._id ?? null,
        objectiveId: primary?.objectiveId ?? null,
        capstoneArtifactId: primary?._id ?? null,
        defenseOpportunityId: primary?.defenseOpportunityId ?? null,
        lifecycleState: primary?.lifecycleState ?? null,
        subjectTitle: scope.learningVoid.title,
        milestoneTitle: approvedCatalogLabels?.milestoneTitle ?? matchingAward?.milestoneTitle ?? privateLabels?.milestoneTitle ?? milestone?.title ?? scope.learningVoid.title,
        capstoneTitle: primary?.title ?? milestone?.title ?? scope.learningVoid.title,
        capabilityLabel: approvedCatalogLabels?.capabilityLabel ?? matchingAward?.capabilityLabel ?? privateLabels?.capabilityLabel ?? objective?.title ?? 'Applied Milestone Competence',
        deliverable: primary ? buildDeliverableFromRow(primary) : null,
        writeup: primary?.writeupMeta ?? null,
        localLabSummary: latestReceipt && isBridgeLocalVerificationEnabled() ? buildLocalSummaryFromRow(latestReceipt) : null,
        localBridgeMeta:
          latestReceipt && isBridgeLocalVerificationEnabled()
            ? {
                ...(latestReceipt.workstationLabel ? { workstationLabel: latestReceipt.workstationLabel } : {}),
                ...(latestReceipt.bridgeVersion ? { bridgeVersion: latestReceipt.bridgeVersion } : {}),
                ...(latestReceipt.commandLabel ? { commandLabel: latestReceipt.commandLabel } : {}),
              }
            : null,
        prerequisites,
        sealedDefense: sealedDefenseSummary,
        publicVerification,
        withdrawalAuthority,
        backingSourceUrls,
        revocationState: latestLink?.revocationState ?? null,
        previouslyRevokedOrWithdrawn: latestLink?.previouslyRevokedOrWithdrawn ?? false,
        linkConsentEnabled: Boolean(latestLink && latestLink.revocationState === 'active' && publicVerification?.verified),
        activeCredentialRef: latestLink && latestLink.revocationState === 'active' ? latestLink.credentialRef : null,
        awardsMastery: primary?.lifecycleState === 'capstone_awarded',
        withdrawnSourceDetected: false,
        evaluatedAtMs: nowMs,
      }

      if (response.sealedDefense) capstoneLearnerDefenseSummarySchema.parse(response.sealedDefense)

      // Stored-content Learn Standard #20 check across the COMPLETE learner workspace projection.
      const objectivesToGuard = [...new Map([...(objective ? [objective] : []), ...prereqObjectives].map(o => [String(o._id), o])).values()]
      const std20Guards = await collectObjectiveStandard20GuardsInTx(
        budgetCtx,
        userId,
        vid,
        revId,
        objectivesToGuard,
        primary?.defenseOpportunityId,
      )
      assertPayloadCleanAgainstStoredAssessments(
        {
          subjectTitle: response.subjectTitle,
          milestoneTitle: response.milestoneTitle,
          capstoneTitle: response.capstoneTitle,
          capabilityLabel: response.capabilityLabel,
          deliverable: response.deliverable,
          writeup: response.writeup,
          localLabSummary: response.localLabSummary,
          localBridgeMeta: response.localBridgeMeta,
          prerequisites: response.prerequisites,
          sealedDefense: response.sealedDefense,
          publicVerification: response.publicVerification,
        },
        'Applied Capstone workspace response',
        std20Guards,
      )

      return response
    }, null)
  },
})

export const attachCapstoneDeliverable = pilotMutation({
  args: {
    learningVoidId: v.id('learningVoids'),
    blueprintRevisionId: v.optional(v.id('learnBlueprintRevisions')),
    milestoneId: v.id('learnMilestones'),
    objectiveId: v.id('learnObjectives'),
    capstoneId: v.string(),
    kind: v.union(v.literal('github_repo'), v.literal('essay_writeup'), v.literal('case_study'), v.literal('incident_writeup'), v.literal('local_lab_run')),
    title: v.string(),
    summary: v.string(),
    artifactUrl: v.optional(v.string()),
    revisionPinKind: v.union(v.literal('git_commit_sha'), v.literal('content_sha256'), v.literal('snapshot_revision')),
    artifactRevision: v.string(),
    deliverableSha256: v.string(),
    approvedTestManifestDigest: v.optional(v.string()),
    sourceCanonicalUrls: v.optional(v.array(v.string())),
    writeupMeta: v.optional(v.object({ filename: v.string(), wordCountLabel: v.string(), updatedAtLabel: v.string(), excerpt: v.string() })),
  },
  handler: async (ctx, args) => {
    if (!isAppliedCapstonesEnabled()) return appliedDisabled()
    const userId = await requireLearnV2MutationAccess(ctx)
    await assertM5TargetsOrdinaryInTx(ctx, userId, [
      { table: 'learningVoids', id: args.learningVoidId },
      ...(args.blueprintRevisionId !== undefined ? [{ table: 'learnBlueprintRevisions', id: args.blueprintRevisionId }] : []),
      { table: 'learnMilestones', id: args.milestoneId },
      { table: 'learnObjectives', id: args.objectiveId },
    ])

    if (!STABLE_ID_RE.test(args.capstoneId) || !isSafeMicroLabText(args.capstoneId)) {
      throw new LearnInputValidationError('capstoneId must match bounded stable identifier format')
    }
    if (args.approvedTestManifestDigest !== undefined && (!SHA256_HEX_RE.test(args.approvedTestManifestDigest) || ZERO_SHA256_RE.test(args.approvedTestManifestDigest))) {
      throw new LearnInputValidationError('approvedTestManifestDigest must be a non-zero 64-char SHA-256 hex digest')
    }
    const sourceUrls = validateInputSourceUrls(args.sourceCanonicalUrls)
    const nowMs = Date.now()
    const ownerKey = await deriveOpaqueOwnerKey(userId)
    const deliverable = capstoneDeliverableAttachmentSchema.parse({
      mode: LEARN_M5_CAPSTONE_MODE,
      capstoneId: args.capstoneId,
      ownerKey,
      milestoneId: toStableId(String(args.milestoneId)),
      objectiveId: toStableId(String(args.objectiveId)),
      kind: args.kind,
      title: args.title,
      summary: args.summary,
      ...(args.artifactUrl !== undefined ? { artifactUrl: args.artifactUrl } : {}),
      revisionPinKind: args.revisionPinKind,
      artifactRevision: args.artifactRevision,
      deliverableSha256: args.deliverableSha256,
      attachedAtMs: nowMs,
    })
    const writeupMeta = args.writeupMeta !== undefined
      ? {
          filename: validateOptionalSafeText(args.writeupMeta.filename, 'writeupMeta.filename', 1, 160)!,
          wordCountLabel: validateOptionalSafeText(args.writeupMeta.wordCountLabel, 'writeupMeta.wordCountLabel', 1, 64)!,
          updatedAtLabel: validateOptionalSafeText(args.writeupMeta.updatedAtLabel, 'writeupMeta.updatedAtLabel', 1, 64)!,
          excerpt: validateOptionalSafeText(args.writeupMeta.excerpt, 'writeupMeta.excerpt', 1, CAPSTONE_LIMITS.maxSummaryLength)!,
        }
      : undefined
    assertCapstoneStandard20Clean(writeupMeta ? { deliverable, writeupMeta } : deliverable, 'Capstone deliverable and writeup')

    const scope = await resolveOwnedScopeInTx(ctx, userId, args.learningVoidId, args.blueprintRevisionId, args.milestoneId, args.objectiveId)
    if (!scope || !scope.milestone || !scope.objective) throw new LearnAccessError('Applied Capstone resource access denied')

    const std20Guards = await collectObjectiveStandard20GuardsInTx(
      ctx,
      userId,
      scope.learningVoid._id,
      scope.blueprintRevision._id,
      [scope.objective],
    )
    assertPayloadCleanAgainstStoredAssessments(writeupMeta ? { deliverable, writeupMeta } : deliverable, 'Capstone deliverable and writeup', std20Guards)

    const { liveAuthorityByUrl, voidWithdrawnUrls, overflow } = await collectVoidWithdrawalContextInTx(ctx, userId, scope.learningVoid, sourceUrls)
    if (overflow || voidWithdrawnUrls.size > 0) {
      return { ok: false as const, enabled: true as const, awardsMastery: false as const, reason: 'source_withdrawn_suppressed' as const }
    }
    const sourceAuthorityPins = buildSourceAuthorityPinsFromLive(sourceUrls, liveAuthorityByUrl)

    const existing = singleOrThrow(
      await ctx.db
        .query('learnM5CapstoneArtifacts')
        .withIndex('by_userId_and_learningVoidId_and_capstoneId', q =>
          q.eq('userId', userId).eq('learningVoidId', scope.learningVoid._id).eq('capstoneId', deliverable.capstoneId))
        .take(2),
      'capstone artifact',
    )
    if (existing) {
      if (
        existing.blueprintRevisionId !== scope.blueprintRevision._id
        || existing.milestoneId !== scope.milestone._id
        || existing.objectiveId !== scope.objective._id
      ) {
        throw new LearnAccessError('capstoneId is already bound to a different blueprint scope')
      }
      if (existing.lifecycleState === 'defense_pending' || existing.lifecycleState === 'defense_scored' || existing.lifecycleState === 'capstone_awarded') {
        return {
          ok: false as const,
          enabled: true as const,
          awardsMastery: false as const,
          reason: 'capstone_locked_for_defense_or_award' as const,
          lifecycleState: existing.lifecycleState,
        }
      }
    }
    else {
      const capCheck = await ctx.db
        .query('learnM5CapstoneArtifacts')
        .withIndex('by_userId_and_learningVoidId_and_blueprintRevisionId', q =>
          q.eq('userId', userId).eq('learningVoidId', scope.learningVoid._id))
        .take(M5_CAPSTONE_BOUNDED_LIMITS.maxCapstonesPerVoid + 1)
      if (capCheck.length >= M5_CAPSTONE_BOUNDED_LIMITS.maxCapstonesPerVoid) {
        return { ok: false as const, enabled: true as const, awardsMastery: false as const, reason: 'void_capstone_cap_exceeded' as const }
      }
    }

    await markOwnerHasM5CapstoneRecords(ctx, userId)
    const nextRevision = (existing?.revision ?? 0) + 1
    const baseFields = {
      kind: deliverable.kind,
      title: deliverable.title,
      summary: deliverable.summary,
      revisionPinKind: deliverable.revisionPinKind,
      artifactRevision: deliverable.artifactRevision,
      deliverableSha256: deliverable.deliverableSha256,
      attachedAtMs: nowMs,
      lifecycleState: 'artifact_attached' as const,
      rightsDependent: sourceUrls.length > 0,
      sourceCanonicalUrls: sourceUrls,
      sourceAuthorityPins,
      revision: nextRevision,
      updatedAt: nowMs,
    }
    let capstoneArtifactId: Id<'learnM5CapstoneArtifacts'>
    if (existing) {
      // Explicitly pass `undefined` for omitted optional metadata so stale fields are cleared on replacement.
      await ctx.db.patch(existing._id, {
        ...baseFields,
        artifactUrl: deliverable.artifactUrl,
        writeupMeta,
        approvedTestManifestDigest: args.approvedTestManifestDigest,
      })
      capstoneArtifactId = existing._id
    }
    else {
      capstoneArtifactId = await ctx.db.insert('learnM5CapstoneArtifacts', {
        ...baseFields,
        ...(deliverable.artifactUrl !== undefined ? { artifactUrl: deliverable.artifactUrl } : {}),
        ...(writeupMeta !== undefined ? { writeupMeta } : {}),
        ...(args.approvedTestManifestDigest !== undefined ? { approvedTestManifestDigest: args.approvedTestManifestDigest } : {}),
        userId,
        learningVoidId: scope.learningVoid._id,
        blueprintRevisionId: scope.blueprintRevision._id,
        milestoneId: scope.milestone._id,
        objectiveId: scope.objective._id,
        storageVersion: LEARN_M5_CAPSTONE_STORAGE_VERSION,
        contractVersion: LEARN_M5_CAPSTONE_CONTRACT_VERSION,
        capstoneId: deliverable.capstoneId,
        ownerKey,
        mode: LEARN_M5_CAPSTONE_MODE,
        assessmentRevision: 1,
        createdAt: nowMs,
      })
    }

    return {
      ok: true as const,
      enabled: true as const,
      awardsMastery: false as const,
      capstoneArtifactId,
      capstoneId: deliverable.capstoneId,
      ownerKey,
      lifecycleState: 'artifact_attached' as const,
      revision: nextRevision,
      deliverable,
    }
  },
})

export const recordBridgeLocalReceipt = pilotMutation({
  args: {
    capstoneArtifactId: v.id('learnM5CapstoneArtifacts'),
    localLabSummaryJson: v.string(),
    workstationLabel: v.optional(v.string()),
    bridgeVersion: v.optional(v.string()),
    commandLabel: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    if (!isAppliedCapstonesEnabled() || !isBridgeLocalVerificationEnabled()) return bridgeDisabled()
    const userId = await requireLearnV2MutationAccess(ctx)
    await assertM5TargetsOrdinaryInTx(ctx, userId, [{ table: 'learnM5CapstoneArtifacts', id: args.capstoneArtifactId }])

    if (typeof args.localLabSummaryJson !== 'string' || args.localLabSummaryJson.length === 0 || args.localLabSummaryJson.length > 8_192) {
      throw new LearnInputValidationError('localLabSummaryJson must be a bounded JSON payload')
    }
    let rawSummary: unknown
    try {
      rawSummary = JSON.parse(args.localLabSummaryJson)
    }
    catch {
      throw new LearnInputValidationError('localLabSummaryJson is malformed JSON')
    }
    assertCapstoneStandard20Clean(rawSummary, 'budds-bridge localLabSummary')
    const summary = capstoneLocalLabSummarySchema.parse(rawSummary)
    const workstationLabel = validateOptionalSafeText(args.workstationLabel, 'workstationLabel', 1, 120)
    const bridgeVersion = validateOptionalSafeText(args.bridgeVersion, 'bridgeVersion', 1, 80)
    const commandLabel = validateOptionalSafeText(args.commandLabel, 'commandLabel', 1, 200)
    assertCapstoneStandard20Clean({ summary, workstationLabel, bridgeVersion, commandLabel }, 'budds-bridge local receipt')

    const artifact = await ctx.db.get(args.capstoneArtifactId)
    if (!artifact || artifact.userId !== userId) throw new LearnAccessError('Applied Capstone artifact access denied')
    const scope = await resolveOwnedScopeInTx(ctx, userId, artifact.learningVoidId, artifact.blueprintRevisionId, artifact.milestoneId, artifact.objectiveId)
    if (!scope || !scope.objective) throw new LearnAccessError('Applied Capstone scope access denied')

    const std20Guards = await collectObjectiveStandard20GuardsInTx(
      ctx,
      userId,
      scope.learningVoid._id,
      scope.blueprintRevision._id,
      [scope.objective],
    )
    assertPayloadCleanAgainstStoredAssessments({ summary, workstationLabel, bridgeVersion, commandLabel }, 'budds-bridge local receipt', std20Guards)

    const existingReceipt = singleOrThrow(
      await ctx.db
        .query('learnM5CapstoneLocalReceipts')
        .withIndex('by_userId_and_capstoneArtifactId_and_idempotencyKey', q =>
          q.eq('userId', userId).eq('capstoneArtifactId', artifact._id).eq('idempotencyKey', summary.idempotencyKey))
        .take(2),
      'bridge local receipt',
    )
    if (existingReceipt) {
      const samePayload =
        existingReceipt.ownerKey === summary.ownerKey
        && existingReceipt.capstoneId === summary.capstoneId
        && toStableId(String(existingReceipt.objectiveId)) === summary.objectiveId
        && existingReceipt.artifactRevision === summary.artifactRevision
        && existingReceipt.approvedTestManifestDigest === summary.approvedTestManifestDigest
        && existingReceipt.assessmentRevision === summary.assessmentRevision
        && existingReceipt.runner === summary.runner
        && existingReceipt.passedCount === summary.passedCount
        && existingReceipt.failedCount === summary.failedCount
        && existingReceipt.stdoutSha256 === summary.stdoutSha256
        && existingReceipt.diffStats.filesChanged === summary.diffStats.filesChanged
        && existingReceipt.diffStats.insertions === summary.diffStats.insertions
        && existingReceipt.diffStats.deletions === summary.diffStats.deletions
        && existingReceipt.executedAtMs === summary.executedAtMs
        && existingReceipt.signedAtMs === summary.signedAtMs
        && existingReceipt.expiresAtMs === summary.expiresAtMs
        && timingSafeEqualStrings(existingReceipt.bridgeSignature, summary.signature)
      if (!samePayload) throw new LearnInputValidationError('Conflicting budds-bridge receipt payload for existing idempotencyKey')
      return {
        ok: true as const,
        enabled: true as const,
        idempotentReplay: true as const,
        awardsMastery: false as const,
        receiptId: existingReceipt._id,
        lifecycleState: artifact.lifecycleState,
        allLocalTestsPassed: existingReceipt.allLocalTestsPassed,
        idempotencyKey: existingReceipt.idempotencyKey,
        nextRequiredAction: 'start_sealed_defense' as const,
      }
    }

    if (!artifact.approvedTestManifestDigest) {
      return { ok: false as const, enabled: true as const, awardsMastery: false as const, reason: 'approved_test_manifest_not_pinned' as const }
    }
    const nowMs = Date.now()
    const outcome = recordLocalCapstoneOutcome({
      currentState: artifact.lifecycleState,
      expectedOwnerKey: artifact.ownerKey,
      expectedCapstoneId: artifact.capstoneId,
      expectedObjectiveId: toStableId(String(artifact.objectiveId)),
      expectedArtifactRevision: artifact.artifactRevision,
      expectedApprovedTestManifestDigest: artifact.approvedTestManifestDigest,
      expectedAssessmentRevision: artifact.assessmentRevision,
      nowMs,
      bridgeSignatureVerified: await verifyBridgeLocalReceiptSignature(summary),
      localLabSummary: summary,
    })
    if (!outcome.accepted) return { ok: false as const, enabled: true as const, awardsMastery: false as const, reason: outcome.reason, outcome }

    const { liveAuthorityByUrl, voidWithdrawnUrls, overflow } = await collectVoidWithdrawalContextInTx(
      ctx,
      userId,
      scope.learningVoid,
      artifact.sourceCanonicalUrls,
    )
    if (overflow || evaluateRowWithdrawnUrls(artifact.sourceCanonicalUrls, artifact.sourceAuthorityPins, liveAuthorityByUrl, voidWithdrawnUrls).size > 0) {
      return { ok: false as const, enabled: true as const, awardsMastery: false as const, reason: 'source_withdrawn_suppressed' as const }
    }
    const existingCount = await ctx.db
      .query('learnM5CapstoneLocalReceipts')
      .withIndex('by_userId_and_capstoneArtifactId', q => q.eq('userId', userId).eq('capstoneArtifactId', artifact._id))
      .take(M5_CAPSTONE_BOUNDED_LIMITS.maxLocalReceiptsPerCapstone + 1)
    if (existingCount.length >= M5_CAPSTONE_BOUNDED_LIMITS.maxLocalReceiptsPerCapstone) {
      return { ok: false as const, enabled: true as const, awardsMastery: false as const, reason: 'local_receipt_cap_exceeded' as const }
    }

    // Award separation: stamps `awardsMastery: false` and advances ONLY to `local_outcome_recorded`.
    await markOwnerHasM5CapstoneRecords(ctx, userId)
    const receiptId = await ctx.db.insert('learnM5CapstoneLocalReceipts', {
      userId,
      learningVoidId: artifact.learningVoidId,
      blueprintRevisionId: artifact.blueprintRevisionId,
      capstoneArtifactId: artifact._id,
      objectiveId: artifact.objectiveId,
      storageVersion: LEARN_M5_CAPSTONE_STORAGE_VERSION,
      contractVersion: LEARN_M5_CAPSTONE_CONTRACT_VERSION,
      lane: 'budds_bridge',
      capstoneId: artifact.capstoneId,
      ownerKey: artifact.ownerKey,
      artifactRevision: summary.artifactRevision,
      approvedTestManifestDigest: summary.approvedTestManifestDigest,
      assessmentRevision: summary.assessmentRevision,
      idempotencyKey: summary.idempotencyKey,
      runner: summary.runner,
      passedCount: summary.passedCount,
      failedCount: summary.failedCount,
      allLocalTestsPassed: outcome.allLocalTestsPassed,
      stdoutSha256: summary.stdoutSha256,
      diffStats: summary.diffStats,
      executedAtMs: summary.executedAtMs,
      signedAtMs: summary.signedAtMs,
      expiresAtMs: summary.expiresAtMs,
      bridgeSignature: summary.signature,
      ...(workstationLabel !== undefined ? { workstationLabel } : {}),
      ...(bridgeVersion !== undefined ? { bridgeVersion } : {}),
      ...(commandLabel !== undefined ? { commandLabel } : {}),
      awardsMastery: false,
      createdAt: nowMs,
    })
    await ctx.db.patch(artifact._id, { lifecycleState: 'local_outcome_recorded', revision: artifact.revision + 1, updatedAt: nowMs })
    return {
      ok: true as const,
      enabled: true as const,
      idempotentReplay: false as const,
      awardsMastery: false as const,
      receiptId,
      lifecycleState: 'local_outcome_recorded' as const,
      allLocalTestsPassed: outcome.allLocalTestsPassed,
      idempotencyKey: summary.idempotencyKey,
      nextRequiredAction: outcome.nextRequiredAction,
      outcome,
    }
  },
})

export const openSealedDefenseHandoff = pilotMutation({
  args: {
    capstoneArtifactId: v.id('learnM5CapstoneArtifacts'),
    defenseOpportunityId: v.id('learnAssessmentOpportunities'),
  },
  handler: async (ctx, args) => {
    if (!isAppliedCapstonesEnabled()) return appliedDisabled()
    const userId = await requireLearnV2MutationAccess(ctx)
    await assertM5TargetsOrdinaryInTx(ctx, userId, [
      { table: 'learnM5CapstoneArtifacts', id: args.capstoneArtifactId },
      { table: 'learnAssessmentOpportunities', id: args.defenseOpportunityId },
    ])

    const artifact = await ctx.db.get(args.capstoneArtifactId)
    if (!artifact || artifact.userId !== userId) throw new LearnAccessError('Applied Capstone artifact access denied')
    const scope = await resolveOwnedScopeInTx(ctx, userId, artifact.learningVoidId, artifact.blueprintRevisionId, artifact.milestoneId, artifact.objectiveId)
    if (!scope) throw new LearnAccessError('Applied Capstone scope access denied')

    // Validate the authoritative Phase C defense opportunity belongs to this owner/void/blueprint/objective.
    const opportunity = await ctx.db.get(args.defenseOpportunityId)
    if (
      !opportunity
      || opportunity.userId !== userId
      || hasStoredPilotScope(opportunity)
      || opportunity.scopeKind !== 'v2'
      || opportunity.learningVoidId !== artifact.learningVoidId
      || opportunity.blueprintRevisionId !== artifact.blueprintRevisionId
      || opportunity.objectiveId !== artifact.objectiveId
      || opportunity.evidenceStatus !== 'available'
      || opportunity.invalidatedAt !== undefined
    ) {
      return {
        ok: false as const,
        enabled: true as const,
        awardsMastery: false as const,
        reason: 'defense_opportunity_unavailable' as const,
        lifecycleState: artifact.lifecycleState,
      }
    }

    if (artifact.lifecycleState === 'defense_pending') {
      if (
        artifact.defenseOpportunityId === opportunity._id
        && artifact.defenseHandoffBinding !== undefined
        && artifact.defenseHandoffBinding.capstoneId === artifact.capstoneId
        && artifact.defenseHandoffBinding.artifactRevision === artifact.artifactRevision
        && artifact.defenseHandoffBinding.deliverableSha256 === artifact.deliverableSha256
        && artifact.defenseHandoffBinding.assessmentRevision === artifact.assessmentRevision
      ) {
        return {
          ok: true as const,
          enabled: true as const,
          idempotentReplay: true as const,
          awardsMastery: false as const,
          capstoneArtifactId: artifact._id,
          defenseOpportunityId: opportunity._id,
          defenseHandoffOpenedAtMs: artifact.defenseHandoffOpenedAtMs,
          lifecycleState: 'defense_pending' as const,
          revision: artifact.revision,
        }
      }
      return {
        ok: false as const,
        enabled: true as const,
        awardsMastery: false as const,
        reason: 'defense_opportunity_already_bound' as const,
        lifecycleState: artifact.lifecycleState,
      }
    }

    if (opportunity.submissionId !== undefined || TERMINAL_OR_USED_OPPORTUNITY_PHASES.has(opportunity.phase)) {
      return {
        ok: false as const,
        enabled: true as const,
        awardsMastery: false as const,
        reason: 'defense_opportunity_already_submitted_or_closed' as const,
        lifecycleState: artifact.lifecycleState,
      }
    }

    const transition = validateCapstoneStateTransition(artifact.lifecycleState, 'defense_pending')
    if (!transition.allowed) {
      return {
        ok: false as const,
        enabled: true as const,
        awardsMastery: false as const,
        reason: transition.reason,
        lifecycleState: artifact.lifecycleState,
      }
    }

    // Single-use opportunity binding check: no other artifact or award may bind the same defense opportunity.
    const [existingArtifacts, existingAwards] = await Promise.all([
      ctx.db
        .query('learnM5CapstoneArtifacts')
        .withIndex('by_userId_and_defenseOpportunityId', q => q.eq('userId', userId).eq('defenseOpportunityId', opportunity._id))
        .take(2),
      ctx.db
        .query('learnM5CapstoneAwards')
        .withIndex('by_userId_and_defenseOpportunityId', q => q.eq('userId', userId).eq('defenseOpportunityId', opportunity._id))
        .take(1),
    ])
    if (existingArtifacts.some(row => row._id !== artifact._id) || existingAwards.length > 0) {
      return {
        ok: false as const,
        enabled: true as const,
        awardsMastery: false as const,
        reason: 'defense_opportunity_already_bound' as const,
        lifecycleState: artifact.lifecycleState,
      }
    }

    const { liveAuthorityByUrl, voidWithdrawnUrls, overflow } = await collectVoidWithdrawalContextInTx(
      ctx,
      userId,
      scope.learningVoid,
      artifact.sourceCanonicalUrls,
    )
    if (overflow || evaluateRowWithdrawnUrls(artifact.sourceCanonicalUrls, artifact.sourceAuthorityPins, liveAuthorityByUrl, voidWithdrawnUrls).size > 0) {
      return { ok: false as const, enabled: true as const, awardsMastery: false as const, reason: 'source_withdrawn_suppressed' as const }
    }

    await markOwnerHasM5CapstoneRecords(ctx, userId)
    const nowMs = Date.now()
    const nextRevision = artifact.revision + 1
    await ctx.db.patch(artifact._id, {
      lifecycleState: 'defense_pending',
      defenseOpportunityId: opportunity._id,
      defenseHandoffOpenedAtMs: nowMs,
      defenseHandoffBinding: {
        capstoneId: artifact.capstoneId,
        artifactRevision: artifact.artifactRevision,
        deliverableSha256: artifact.deliverableSha256,
        assessmentRevision: artifact.assessmentRevision,
        openedAtMs: nowMs,
      },
      revision: nextRevision,
      updatedAt: nowMs,
    })
    return {
      ok: true as const,
      enabled: true as const,
      idempotentReplay: false as const,
      awardsMastery: false as const,
      capstoneArtifactId: artifact._id,
      defenseOpportunityId: opportunity._id,
      defenseHandoffOpenedAtMs: nowMs,
      lifecycleState: 'defense_pending' as const,
      revision: nextRevision,
    }
  },
})

export const awardCapstoneFromSealedDefense = pilotMutation({
  args: {
    capstoneArtifactId: v.id('learnM5CapstoneArtifacts'),
    defenseSubmissionId: v.id('learnResponses'),
    defenseAttemptId: v.id('masteryAttempts'),
  },
  handler: async (ctx, args) => {
    if (!isAppliedCapstonesEnabled()) return appliedDisabled()
    const userId = await requireLearnV2MutationAccess(ctx)
    await assertM5TargetsOrdinaryInTx(ctx, userId, [
      { table: 'learnM5CapstoneArtifacts', id: args.capstoneArtifactId },
      { table: 'learnResponses', id: args.defenseSubmissionId },
      { table: 'masteryAttempts', id: args.defenseAttemptId },
    ])

    const artifact = await ctx.db.get(args.capstoneArtifactId)
    if (!artifact || artifact.userId !== userId) throw new LearnAccessError('Applied Capstone artifact access denied')
    const scope = await resolveOwnedScopeInTx(ctx, userId, artifact.learningVoidId, artifact.blueprintRevisionId, artifact.milestoneId, artifact.objectiveId)
    if (!scope || !scope.milestone || !scope.objective) throw new LearnAccessError('Applied Capstone scope access denied')

    if (artifact.lifecycleState === 'capstone_awarded' && artifact.capstoneAwardId) {
      const existingAward = await ctx.db.get(artifact.capstoneAwardId)
      if (
        existingAward
        && existingAward.userId === userId
        && existingAward.defenseSubmissionId === args.defenseSubmissionId
        && existingAward.defenseAttemptId === args.defenseAttemptId
      ) {
        return {
          ok: true as const,
          enabled: true as const,
          awarded: true as const,
          idempotentReplay: true as const,
          capstoneAwardId: existingAward._id,
          lifecycleState: 'capstone_awarded' as const,
          evidenceCommitmentDigest: existingAward.evidenceCommitmentDigest,
          awardedAtMs: existingAward.awardedAtMs,
          capabilityLabel: existingAward.capabilityLabel,
          milestoneTitle: existingAward.milestoneTitle,
        }
      }
      return { ok: false as const, enabled: true as const, awarded: false as const, reason: 'terminal_state_locked' as const, lifecycleState: artifact.lifecycleState }
    }
    if (artifact.lifecycleState !== 'defense_pending' && artifact.lifecycleState !== 'defense_scored') {
      return {
        ok: false as const,
        enabled: true as const,
        awarded: false as const,
        reason: 'defense_gate_skip_not_allowed' as const,
        lifecycleState: artifact.lifecycleState,
      }
    }
    if (
      artifact.lifecycleState === 'defense_scored'
      && ((artifact.defenseSubmissionId && artifact.defenseSubmissionId !== args.defenseSubmissionId)
        || (artifact.defenseAttemptId && artifact.defenseAttemptId !== args.defenseAttemptId))
    ) {
      return {
        ok: false as const,
        enabled: true as const,
        awarded: false as const,
        reason: 'defense_attempt_already_bound' as const,
        lifecycleState: artifact.lifecycleState,
      }
    }

    const privateLabels = toPrivateWorkspaceLabels(scope.milestone, scope.objective)
    if (!privateLabels) {
      return {
        ok: false as const,
        enabled: true as const,
        awarded: false as const,
        reason: 'label_privacy_or_policy_violation' as const,
        lifecycleState: artifact.lifecycleState,
      }
    }

    const snapCache = new Map<string, SnapCheck>()
    const defenseRes = await resolveAuthoritativeSealedDefenseInTx(
      ctx,
      userId,
      scope.learningVoid,
      artifact,
      args.defenseSubmissionId,
      args.defenseAttemptId,
      snapCache,
    )
    if (!defenseRes.ok) {
      return { ok: false as const, enabled: true as const, awarded: false as const, reason: defenseRes.reason, lifecycleState: artifact.lifecycleState }
    }

    // Unified bounded T0, prerequisite ladder/excerpt, and canonical withdrawal evaluator.
    const lineage = await evaluateAwardLineageLiveInTx(ctx, userId, scope.learningVoid, {
      blueprintRevisionId: scope.blueprintRevision._id,
      milestoneId: scope.milestone._id,
      objectiveId: scope.objective._id,
      defenseSubmissionId: args.defenseSubmissionId,
      defenseAttemptId: args.defenseAttemptId,
      sourceSnapshotIds: defenseRes.snapshotIds,
      sourceCanonicalUrls: artifact.sourceCanonicalUrls,
      sourceAuthorityPins: artifact.sourceAuthorityPins,
      snapCache,
    })
    if (lineage.livePrereqObjectives.length === 0) {
      return { ok: false as const, enabled: true as const, awarded: false as const, reason: 'prerequisites_unavailable' as const, lifecycleState: artifact.lifecycleState }
    }

    const allUrls = normalizeUniqueUrls([...artifact.sourceCanonicalUrls, ...defenseRes.canonicalUrls, ...lineage.backingSourceUrls])
    if (lineage.combinedSnapshotIds.length > CAPSTONE_LIMITS.maxSourceDependencies || allUrls.length > CAPSTONE_LIMITS.maxSourceDependencies) {
      return { ok: false as const, enabled: true as const, awarded: false as const, reason: 'source_dependency_cap_exceeded' as const, lifecycleState: artifact.lifecycleState }
    }
    if (lineage.overflow || lineage.anyEvidenceWithdrawn || lineage.withdrawnCount > 0 || defenseRes.withdrawn) {
      return {
        ok: false as const,
        enabled: true as const,
        awarded: false as const,
        reason: lineage.overflow ? ('withdrawal_authority_unavailable' as const) : ('source_withdrawn_suppressed' as const),
        lifecycleState: artifact.lifecycleState,
      }
    }

    const milestonePrerequisites: CapstonePrerequisiteRung[] = lineage.prereqLadders.map(l => ({
      objectiveId: toStableId(String(l.objectiveId)),
      rung: l.rung,
      liveReadiness: l.liveReadiness,
      evidenceAvailability: l.evidenceAvailability,
    }))
    const nowMs = Date.now()
    const eligibility = evaluateCapstoneAwardEligibility({
      currentState: 'defense_scored',
      evaluatedAt: nowMs,
      phaseEMasteryState: lineage.targetLadder.liveReadiness
        ? lineage.targetLadder.rung
        : (lineage.targetLadder.rung === 'retained' ? 'needs_review' : lineage.targetLadder.rung),
      deliverable: buildDeliverableFromRow(artifact),
      milestonePrerequisites,
      sealedDefense: defenseRes.verdict,
      capabilityLabel: privateLabels.capabilityLabel,
      milestoneTitle: privateLabels.milestoneTitle,
      withdrawalAuthority: lineage.withdrawalAuthority,
    })

    await markOwnerHasM5CapstoneRecords(ctx, userId)
    if (!eligibility.eligible) {
      if (artifact.lifecycleState === 'defense_pending') {
        await ctx.db.patch(artifact._id, {
          lifecycleState: 'defense_scored',
          defenseSubmissionId: args.defenseSubmissionId,
          defenseAttemptId: args.defenseAttemptId,
          defenseCaseId: defenseRes.caseId,
          revision: artifact.revision + 1,
          updatedAt: nowMs,
        })
      }
      return {
        ok: false as const,
        enabled: true as const,
        awarded: false as const,
        reason: eligibility.blockingReasons[0] ?? 'award_eligibility_failed',
        blockingReasons: eligibility.blockingReasons,
        lifecycleState: 'defense_scored' as const,
        eligibility,
      }
    }

    const snapDigests =
      defenseRes.snapshotDigests.length > 0
        ? [...defenseRes.snapshotDigests]
        : [await toSha256Hex(undefined, ['defense-ev', String(args.defenseSubmissionId)])]
    if (snapDigests.length > CAPSTONE_LIMITS.maxSourceDependencies) {
      return { ok: false as const, enabled: true as const, awarded: false as const, reason: 'source_dependency_cap_exceeded' as const, lifecycleState: artifact.lifecycleState }
    }
    const evidenceCommitmentDigest = computeEvidenceCommitmentDigest({
      policyVersion: LEARN_M5_CAPSTONE_CONTRACT_VERSION,
      capstoneId: artifact.capstoneId,
      milestoneId: toStableId(String(artifact.milestoneId)),
      artifactRevision: artifact.artifactRevision,
      defenseSubmissionId: toStableId(String(args.defenseSubmissionId)),
      defenseAttemptId: toStableId(String(args.defenseAttemptId)),
      defenseCaseId: toStableId(String(defenseRes.caseId)),
      prerequisiteObjectiveIds: lineage.livePrereqObjectives.map(o => toStableId(String(o._id))),
      sourceSnapshotDigests: snapDigests,
    })
    const sourceAuthorityPins = buildSourceAuthorityPinsFromLive(allUrls, lineage.liveAuthorityByUrl)

    const capstoneAwardId = await ctx.db.insert('learnM5CapstoneAwards', {
      userId,
      learningVoidId: artifact.learningVoidId,
      blueprintRevisionId: artifact.blueprintRevisionId,
      milestoneId: artifact.milestoneId,
      objectiveId: artifact.objectiveId,
      capstoneArtifactId: artifact._id,
      storageVersion: LEARN_M5_CAPSTONE_STORAGE_VERSION,
      contractVersion: LEARN_M5_CAPSTONE_CONTRACT_VERSION,
      capstoneId: artifact.capstoneId,
      ownerKey: artifact.ownerKey,
      capabilityLabel: privateLabels.capabilityLabel,
      milestoneTitle: privateLabels.milestoneTitle,
      artifactRevision: artifact.artifactRevision,
      deliverableSha256: artifact.deliverableSha256,
      defenseOpportunityId: defenseRes.opportunityId,
      defenseSubmissionId: args.defenseSubmissionId,
      defenseAttemptId: args.defenseAttemptId,
      defenseCaseId: defenseRes.caseId,
      defenseSealedAtMs: defenseRes.verdict.sealedAt,
      defenseScoredAtMs: defenseRes.verdict.scoredAtMs,
      defenseScorePercent: defenseRes.verdict.scorePercent,
      rubricCommitHash: defenseRes.verdict.rubricCommitHash,
      prerequisiteObjectiveIds: lineage.livePrereqObjectives.map(o => o._id),
      sourceSnapshotIds: lineage.combinedSnapshotIds,
      sourceCanonicalUrls: allUrls,
      sourceAuthorityPins,
      evidenceCommitmentDigest,
      awardedAtMs: nowMs,
      rightsDependent: allUrls.length > 0,
      revision: 1,
      createdAt: nowMs,
      updatedAt: nowMs,
    })
    await ctx.db.patch(artifact._id, {
      lifecycleState: 'capstone_awarded',
      defenseSubmissionId: args.defenseSubmissionId,
      defenseAttemptId: args.defenseAttemptId,
      defenseCaseId: defenseRes.caseId,
      capstoneAwardId,
      rightsDependent: allUrls.length > 0,
      sourceCanonicalUrls: allUrls,
      sourceAuthorityPins,
      revision: artifact.revision + 1,
      updatedAt: nowMs,
    })
    return {
      ok: true as const,
      enabled: true as const,
      awarded: true as const,
      idempotentReplay: false as const,
      capstoneAwardId,
      lifecycleState: 'capstone_awarded' as const,
      evidenceCommitmentDigest,
      awardedAtMs: nowMs,
      capabilityLabel: privateLabels.capabilityLabel,
      milestoneTitle: privateLabels.milestoneTitle,
    }
  },
})

// ============================================================================
// Pillar 2 — Ed25519 Key Registry & Verifiable Competence Links
// ============================================================================

export const rotateCompetenceSigningKey = internalMutation({
  args: { keyId: v.string(), nowMs: v.optional(v.number()) },
  handler: async (ctx, args) => {
    if (!isAppliedCapstonesEnabled() || !isVerifiableCompetenceLinksEnabled()) return linksDisabled()
    if (!KEY_ID_RE.test(args.keyId)) throw new LearnInputValidationError('keyId must match versioned lowercase key identifier format')
    const masterSecret = readIsolatedEnvSecret('LEARN_M5_COMPETENCE_SIGNING_MASTER_KEY', 'LEARN_M5_BRIDGE_RECEIPT_SIGNING_SECRET')
    if (!masterSecret) throw new LearnAccessError('Competence signing master key is unconfigured or collides with another domain secret')

    if ((await ctx.db.query('learnM5CompetenceSigningKeys').withIndex('by_keyId', q => q.eq('keyId', args.keyId)).take(1)).length > 0) {
      throw new LearnInputValidationError('Signing keyId already exists')
    }
    if ((await ctx.db.query('learnM5CompetenceSigningKeys').take(M5_CAPSTONE_BOUNDED_LIMITS.maxSigningKeys + 1)).length >= M5_CAPSTONE_BOUNDED_LIMITS.maxSigningKeys) {
      throw new LearnAccessError('Competence signing key registry cap exceeded')
    }

    const nowMs = args.nowMs ?? Date.now()
    const generated = await generateCompetenceSigningKeyPair()
    const { wrappedBase64Url, nonceBase64Url } = await wrapEd25519PrivateKey(generated.privateKey, args.keyId, masterSecret)
    const activeKeys = await ctx.db
      .query('learnM5CompetenceSigningKeys')
      .withIndex('by_status', q => q.eq('status', 'active'))
      .take(M5_CAPSTONE_BOUNDED_LIMITS.maxSigningKeys + 1)
    const retiredKeyIds: string[] = []
    for (const active of activeKeys) {
      await ctx.db.patch(active._id, {
        status: 'retired',
        retiredAtMs: nowMs,
        wrappedPrivateKeyPkcs8Base64Url: undefined,
        wrappedPrivateKeyNonceBase64Url: undefined,
        keyWrapVersion: undefined,
        updatedAt: nowMs,
      })
      retiredKeyIds.push(active.keyId)
    }
    await ctx.db.insert('learnM5CompetenceSigningKeys', {
      keyId: args.keyId,
      algorithm: 'Ed25519',
      status: 'active',
      publicKeySpkiBase64Url: generated.publicKeySpkiBase64Url,
      publicKeyJwk: generated.publicKeyJwk,
      wrappedPrivateKeyPkcs8Base64Url: wrappedBase64Url,
      wrappedPrivateKeyNonceBase64Url: nonceBase64Url,
      keyWrapVersion: COMPETENCE_SIGNING_ENVELOPE_FORMAT,
      activatedAtMs: nowMs,
      createdAt: nowMs,
      updatedAt: nowMs,
    })
    return {
      ok: true as const,
      enabled: true as const,
      keyId: args.keyId,
      status: 'active' as const,
      publicKeySpkiBase64Url: generated.publicKeySpkiBase64Url,
      publicKeyJwk: generated.publicKeyJwk,
      activatedAtMs: nowMs,
      retiredKeyIds,
    }
  },
})

export const revokeCompetenceSigningKey = internalMutation({
  args: { keyId: v.string(), nowMs: v.optional(v.number()) },
  handler: async (ctx, args) => {
    if (!isAppliedCapstonesEnabled() || !isVerifiableCompetenceLinksEnabled()) return linksDisabled()
    if (!KEY_ID_RE.test(args.keyId)) throw new LearnInputValidationError('keyId must match versioned lowercase key identifier format')
    const keyRow = singleOrThrow(
      await ctx.db.query('learnM5CompetenceSigningKeys').withIndex('by_keyId', q => q.eq('keyId', args.keyId)).take(2),
      'signing key',
    )
    if (!keyRow) throw new LearnAccessError('Competence signing key not found')
    const nowMs = args.nowMs ?? Date.now()
    const revokedAtMs = keyRow.revokedAtMs ?? nowMs
    await ctx.db.patch(keyRow._id, {
      status: 'revoked',
      revokedAtMs,
      wrappedPrivateKeyPkcs8Base64Url: undefined,
      wrappedPrivateKeyNonceBase64Url: undefined,
      keyWrapVersion: undefined,
      updatedAt: nowMs,
    })
    return { ok: true as const, enabled: true as const, keyId: keyRow.keyId, status: 'revoked' as const, revokedAtMs }
  },
})

export const issueCompetenceLink = pilotMutation({
  args: {
    capstoneArtifactId: v.id('learnM5CapstoneArtifacts'),
    learnerConsentGranted: v.boolean(),
    ttlDays: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    if (!isAppliedCapstonesEnabled() || !isVerifiableCompetenceLinksEnabled()) return linksDisabled()
    const userId = await requireLearnV2MutationAccess(ctx)
    await assertM5TargetsOrdinaryInTx(ctx, userId, [{ table: 'learnM5CapstoneArtifacts', id: args.capstoneArtifactId }])

    if (args.learnerConsentGranted !== true) return { ok: false as const, enabled: true as const, reason: 'learner_consent_required' as const }
    const ttlDays = args.ttlDays ?? M5_CAPSTONE_BOUNDED_LIMITS.defaultCredentialTtlDays
    if (!Number.isSafeInteger(ttlDays) || ttlDays < 1 || ttlDays > 365 * 5) {
      throw new LearnInputValidationError('ttlDays must be an integer between 1 and 1825')
    }
    const ttlMs = ttlDays * 86_400_000
    if (ttlMs < CAPSTONE_LIMITS.minCredentialTtlMs || ttlMs > CAPSTONE_LIMITS.maxCredentialTtlMs) {
      throw new LearnInputValidationError('Credential TTL out of bounds')
    }

    const artifact = await ctx.db.get(args.capstoneArtifactId)
    if (!artifact || artifact.userId !== userId) throw new LearnAccessError('Applied Capstone artifact access denied')
    if (artifact.lifecycleState !== 'capstone_awarded' || !artifact.capstoneAwardId) {
      return { ok: false as const, enabled: true as const, reason: 'capstone_not_awarded' as const }
    }
    const award = await ctx.db.get(artifact.capstoneAwardId)
    if (!award || award.userId !== userId || award.capstoneArtifactId !== artifact._id) {
      throw new LearnAccessError('Applied Capstone award access denied')
    }
    const scope = await resolveOwnedScopeInTx(ctx, userId, artifact.learningVoidId, artifact.blueprintRevisionId, artifact.milestoneId, artifact.objectiveId)
    if (!scope || !scope.milestone || !scope.objective) throw new LearnAccessError('Applied Capstone scope access denied')

    // Strictly resolve immutable server-approved public catalog labels (never learner-editable blueprint drafts).
    const approvedLabels = await resolveServerApprovedPublicLabelsInTx(ctx, scope.milestone, scope.objective)
    if (!approvedLabels || approvedLabels.capabilityLabel !== award.capabilityLabel || approvedLabels.milestoneTitle !== award.milestoneTitle) {
      return { ok: false as const, enabled: true as const, reason: 'approved_labels_mismatch' as const }
    }

    const std20Guards = await collectObjectiveStandard20GuardsInTx(
      ctx,
      userId,
      scope.learningVoid._id,
      scope.blueprintRevision._id,
      [scope.objective],
    )
    if (std20Guards.overflow) return { ok: false as const, enabled: true as const, reason: 'standard_20_scan_overflow' as const }
    try {
      assertPayloadCleanAgainstStoredAssessments(approvedLabels, 'Public competence labels', std20Guards)
    }
    catch {
      return { ok: false as const, enabled: true as const, reason: 'approved_labels_mismatch' as const }
    }

    const lineage = await evaluateAwardLineageLiveInTx(ctx, userId, scope.learningVoid, {
      blueprintRevisionId: award.blueprintRevisionId,
      milestoneId: award.milestoneId,
      objectiveId: award.objectiveId,
      defenseSubmissionId: award.defenseSubmissionId,
      defenseAttemptId: award.defenseAttemptId,
      prerequisiteObjectiveIds: award.prerequisiteObjectiveIds,
      sourceSnapshotIds: award.sourceSnapshotIds,
      sourceCanonicalUrls: award.sourceCanonicalUrls,
      sourceAuthorityPins: award.sourceAuthorityPins,
    })
    if (lineage.overflow || lineage.anyEvidenceWithdrawn || lineage.withdrawnCount > 0) {
      return { ok: false as const, enabled: true as const, reason: 'backing_source_withdrawn' as const }
    }
    if (!lineage.phaseELadderReady || !lineage.allPrerequisitesRetained) {
      return { ok: false as const, enabled: true as const, reason: 'phase_e_ladder_not_ready' as const }
    }
    if (lineage.backingSourceUrls.length === 0) {
      return { ok: false as const, enabled: true as const, reason: 'missing_backing_sources' as const }
    }

    const [capstoneLinks, ownerLinks] = await Promise.all([
      ctx.db
        .query('learnM5CompetenceLinks')
        .withIndex('by_userId_and_capstoneArtifactId', q => q.eq('userId', userId).eq('capstoneArtifactId', artifact._id))
        .take(M5_CAPSTONE_BOUNDED_LIMITS.maxCompetenceLinksPerCapstone + 1),
      ctx.db
        .query('learnM5CompetenceLinks')
        .withIndex('by_userId', q => q.eq('userId', userId))
        .take(M5_CAPSTONE_BOUNDED_LIMITS.maxCompetenceLinksPerOwner + 1),
    ])
    if (
      capstoneLinks.length >= M5_CAPSTONE_BOUNDED_LIMITS.maxCompetenceLinksPerCapstone
      || ownerLinks.length >= M5_CAPSTONE_BOUNDED_LIMITS.maxCompetenceLinksPerOwner
    ) {
      return { ok: false as const, enabled: true as const, reason: 'competence_link_cap_exceeded' as const }
    }

    const masterSecret = readIsolatedEnvSecret('LEARN_M5_COMPETENCE_SIGNING_MASTER_KEY', 'LEARN_M5_BRIDGE_RECEIPT_SIGNING_SECRET')
    if (!masterSecret) throw new LearnAccessError('Competence signing master key is unavailable')
    const activeKey = singleOrThrow(
      await ctx.db.query('learnM5CompetenceSigningKeys').withIndex('by_status', q => q.eq('status', 'active')).take(2),
      'active signing key',
    )
    if (!activeKey || !activeKey.wrappedPrivateKeyPkcs8Base64Url || !activeKey.wrappedPrivateKeyNonceBase64Url) {
      return { ok: false as const, enabled: true as const, reason: 'signing_key_unavailable' as const }
    }
    const privateKey = await unwrapEd25519PrivateKey(
      activeKey.wrappedPrivateKeyPkcs8Base64Url,
      activeKey.wrappedPrivateKeyNonceBase64Url,
      activeKey.keyId,
      masterSecret,
    )

    const randomBytes = new Uint8Array(24)
    globalThis.crypto.getRandomValues(randomBytes)
    const credentialRef = `cred_${encodeBase64Url(randomBytes)}`
    if ((await ctx.db.query('learnM5CompetenceLinks').withIndex('by_credentialRef', q => q.eq('credentialRef', credentialRef)).take(1)).length > 0) {
      throw new LearnAccessError('Credential reference collision; retry issuance')
    }

    const nowMs = Date.now()
    const issuedAt = Math.max(nowMs, award.awardedAtMs, activeKey.activatedAtMs)
    const expiresAt = issuedAt + ttlMs
    const envelope = await signCompetenceCertificate(
      {
        schemaVersion: COMPETENCE_LINK_SCHEMA_VERSION,
        issuer: COMPETENCE_LINK_ISSUER,
        credentialRef,
        keyId: activeKey.keyId,
        capabilityLabel: approvedLabels.capabilityLabel,
        milestoneTitle: approvedLabels.milestoneTitle,
        awardedAt: award.awardedAtMs,
        issuedAt,
        expiresAt,
        policyVersion: LEARN_M5_CAPSTONE_CONTRACT_VERSION,
        evidenceCommitmentDigest: award.evidenceCommitmentDigest,
      },
      {
        keyId: activeKey.keyId,
        privateKey,
        approvedLabels,
        ...(std20Guards.heldOutTexts.length > 0 ? { heldOutTexts: std20Guards.heldOutTexts } : {}),
      },
    )

    const sourceAuthorityPins = buildSourceAuthorityPinsFromLive(lineage.backingSourceUrls, lineage.liveAuthorityByUrl)
    await markOwnerHasM5CapstoneRecords(ctx, userId)
    const competenceLinkId = await ctx.db.insert('learnM5CompetenceLinks', {
      userId,
      learningVoidId: artifact.learningVoidId,
      blueprintRevisionId: artifact.blueprintRevisionId,
      milestoneId: artifact.milestoneId,
      objectiveId: artifact.objectiveId,
      capstoneArtifactId: artifact._id,
      capstoneAwardId: award._id,
      storageVersion: LEARN_M5_CAPSTONE_STORAGE_VERSION,
      schemaVersion: COMPETENCE_LINK_SCHEMA_VERSION,
      policyVersion: LEARN_M5_CAPSTONE_CONTRACT_VERSION,
      credentialRef,
      keyId: activeKey.keyId,
      capabilityLabel: approvedLabels.capabilityLabel,
      milestoneTitle: approvedLabels.milestoneTitle,
      evidenceCommitmentDigest: award.evidenceCommitmentDigest,
      signedEnvelopeJson: JSON.stringify(envelope),
      learnerConsentRecordedAtMs: nowMs,
      awardedAtMs: award.awardedAtMs,
      issuedAtMs: issuedAt,
      expiresAtMs: expiresAt,
      revocationState: 'active',
      previouslyRevokedOrWithdrawn: false,
      defenseSubmissionId: award.defenseSubmissionId,
      defenseAttemptId: award.defenseAttemptId,
      prerequisiteObjectiveIds: award.prerequisiteObjectiveIds,
      sourceSnapshotIds: award.sourceSnapshotIds,
      sourceCanonicalUrls: lineage.backingSourceUrls,
      sourceAuthorityPins,
      rightsDependent: true,
      revision: 1,
      createdAt: nowMs,
      updatedAt: nowMs,
    })
    return {
      ok: true as const,
      enabled: true as const,
      competenceLinkId,
      credentialRef,
      keyId: activeKey.keyId,
      opaqueUrl: buildCompetenceVerificationUrl(credentialRef),
      issuedAtMs: issuedAt,
      expiresAtMs: expiresAt,
      evidenceCommitmentDigest: award.evidenceCommitmentDigest,
    }
  },
})

export const listOwnerCompetenceLinks = pilotQuery({
  args: {
    learningVoidId: v.optional(v.id('learningVoids')),
    capstoneArtifactId: v.optional(v.id('learnM5CapstoneArtifacts')),
  },
  handler: async (ctx, args) => {
    if (!isAppliedCapstonesEnabled() || !isVerifiableCompetenceLinksEnabled()) return null
    const userId = await requireLearnV2QueryAccess(ctx)
    await assertM5TargetsOrdinaryInTx(ctx, userId, [
      ...(args.learningVoidId !== undefined ? [{ table: 'learningVoids', id: args.learningVoidId }] : []),
      ...(args.capstoneArtifactId !== undefined ? [{ table: 'learnM5CapstoneArtifacts', id: args.capstoneArtifactId }] : []),
    ])
    return await withLearnReadBudget(ctx, async (budgetCtx) => {
      await resolveOwnerUserRowInTx(budgetCtx, userId)
      const nowMs = Date.now()
      const cap =
        args.capstoneArtifactId !== undefined
          ? M5_CAPSTONE_BOUNDED_LIMITS.maxCompetenceLinksPerCapstone
          : M5_CAPSTONE_BOUNDED_LIMITS.maxCompetenceLinksPerOwner
      const rows =
        args.capstoneArtifactId !== undefined
          ? await budgetCtx.db
              .query('learnM5CompetenceLinks')
              .withIndex('by_userId_and_capstoneArtifactId', q => q.eq('userId', userId).eq('capstoneArtifactId', args.capstoneArtifactId!))
              .take(cap + 1)
          : await budgetCtx.db
              .query('learnM5CompetenceLinks')
              .withIndex('by_userId', q => q.eq('userId', userId))
              .take(cap + 1)
      if (rows.length > cap) return null
      const filtered = args.learningVoidId !== undefined ? rows.filter(r => r.learningVoidId === args.learningVoidId) : rows
      const keys = await loadPublicKeyRegistryInTx(budgetCtx)
      const links = await Promise.all(
        [...filtered]
          .sort((a, b) => cmpUpdated(a, b, a.credentialRef, b.credentialRef))
          .map(async row => ({
            competenceLinkId: row._id,
            capstoneArtifactId: row.capstoneArtifactId,
            credentialRef: row.credentialRef,
            keyId: row.keyId,
            opaqueUrl: buildCompetenceVerificationUrl(row.credentialRef),
            revocationState: row.revocationState,
            previouslyRevokedOrWithdrawn: row.previouslyRevokedOrWithdrawn,
            issuedAtMs: row.issuedAtMs,
            expiresAtMs: row.expiresAtMs,
            ...(row.revokedAtMs !== undefined ? { revokedAtMs: row.revokedAtMs } : {}),
            verification: await evaluateCompetenceLinkLiveInTx(budgetCtx, row, nowMs, keys),
          })),
      )
      return { enabled: true as const, policyVersion: LEARN_M5_CAPSTONE_CONTRACT_VERSION, links, evaluatedAtMs: nowMs }
    }, null)
  },
})

export const revokeCompetenceLink = mutation({
  args: { credentialRef: v.string(), reason: v.optional(v.string()) },
  handler: async (ctx, args) => {
    if (!isAppliedCapstonesEnabled() || !isVerifiableCompetenceLinksEnabled()) return linksDisabled()
    const userId = await requireLearnV2MutationAccess(ctx)
    if (!CREDENTIAL_REF_RE.test(args.credentialRef)) throw new LearnInputValidationError('credentialRef must be an opaque cred_* identifier')
    const reason = validateOptionalSafeText(args.reason, 'reason', 1, 160) ?? 'owner_revoked'
    const link = singleOrThrow(
      await ctx.db
        .query('learnM5CompetenceLinks')
        .withIndex('by_userId_and_credentialRef', q => q.eq('userId', userId).eq('credentialRef', args.credentialRef))
        .take(2),
      'competence link',
    )
    if (!link) throw new LearnAccessError('Competence link not found or access denied')
    await markOwnerHasM5CapstoneRecords(ctx, userId)
    const nowMs = Date.now()
    const revokedAtMs = link.revokedAtMs ?? nowMs
    // Permanent revocation latch (`previouslyRevokedOrWithdrawn: true`): this old cred_* never auto-resurrects.
    await ctx.db.patch(link._id, {
      revocationState: 'revoked',
      previouslyRevokedOrWithdrawn: true,
      revokedAtMs,
      revocationReason: reason,
      revision: link.revision + 1,
      updatedAt: nowMs,
    })
    return {
      ok: true as const,
      enabled: true as const,
      credentialRef: link.credentialRef,
      revocationState: 'revoked' as const,
      previouslyRevokedOrWithdrawn: true as const,
      reissuanceRequired: true as const,
      revokedAtMs,
    }
  },
})

export const verifyCompetenceLink = query({
  args: { credentialRef: v.string() },
  handler: async (ctx, args): Promise<PublicCompetenceVerificationProjection | null> => {
    if (!isAppliedCapstonesEnabled() || !isVerifiableCompetenceLinksEnabled()) return null
    const nowMs = Date.now()
    if (typeof args.credentialRef !== 'string' || !CREDENTIAL_REF_RE.test(args.credentialRef)) {
      return assertPublicProjectionAllowlist({
        schemaVersion: COMPETENCE_LINK_SCHEMA_VERSION,
        issuer: COMPETENCE_LINK_ISSUER,
        credentialRef: null,
        status: 'invalid',
        verified: false,
        reason: 'malformed_envelope',
        reissuanceRequired: true,
        verifiedAt: nowMs,
      })
    }
    const budgetFailClosed: PublicCompetenceVerificationProjection = Object.freeze({
      schemaVersion: COMPETENCE_LINK_SCHEMA_VERSION,
      issuer: COMPETENCE_LINK_ISSUER,
      credentialRef: null,
      status: 'unavailable',
      verified: false,
      reason: 'withdrawal_authority_unavailable',
      reissuanceRequired: false,
      verifiedAt: nowMs,
    })
    return await withLearnReadBudget(ctx, async (budgetCtx) => {
      const rows = await budgetCtx.db
        .query('learnM5CompetenceLinks')
        .withIndex('by_credentialRef', q => q.eq('credentialRef', args.credentialRef))
        .take(2)
      if (rows.length !== 1) {
        return assertPublicProjectionAllowlist({
          schemaVersion: COMPETENCE_LINK_SCHEMA_VERSION,
          issuer: COMPETENCE_LINK_ISSUER,
          credentialRef: null,
          status: 'unavailable',
          verified: false,
          reason: 'owner_deleted',
          reissuanceRequired: false,
          verifiedAt: nowMs,
        })
      }
      return await evaluateCompetenceLinkLiveInTx(budgetCtx, rows[0]!, nowMs)
    }, budgetFailClosed)
  },
})

// ============================================================================
// Account Deletion & Owner Data Export Helpers (Always Active — Incl. Rollback)
// ============================================================================

export async function drainLearnM5CapstonesForAccountDeletion(ctx: MutationCtx, userId: string, batchSize = 8): Promise<number> {
  const limit = Math.max(1, Math.min(M5_CAPSTONE_BOUNDED_LIMITS.maxCleanupBatchSize, Math.floor(batchSize)))
  let deleted = 0
  for (const table of LEARN_M5_CAPSTONE_OWNER_COLLECTIONS) {
    const remaining = limit - deleted
    if (remaining <= 0) break
    const rows = await ctx.db.query(table).withIndex('by_userId', q => q.eq('userId', userId)).take(remaining)
    for (const row of rows) {
      await ctx.db.delete(row._id)
      deleted += 1
      if (deleted >= limit) return deleted
    }
  }
  return deleted
}

/**
 * Unified rollback-safe personal export withdrawal check.
 * Reuses the EXACT SAME `evaluateAwardLineageLiveInTx` T0 / prerequisite ladder / excerpt / canonical withdrawal
 * evaluator used for live award eligibility, issuance, and verification.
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
    if (artifact.capstoneAwardId && (!award || award.userId !== userId)) return true
    const lineage = await evaluateAwardLineageLiveInTx(ctx, userId, learningVoid, {
      blueprintRevisionId: artifact.blueprintRevisionId,
      milestoneId: artifact.milestoneId,
      objectiveId: artifact.objectiveId,
      ...(artifact.defenseSubmissionId !== undefined ? { defenseSubmissionId: artifact.defenseSubmissionId } : {}),
      ...(artifact.defenseAttemptId !== undefined ? { defenseAttemptId: artifact.defenseAttemptId } : {}),
      ...(award ? { prerequisiteObjectiveIds: award.prerequisiteObjectiveIds, extraSnapshotIds: award.sourceSnapshotIds, extraUrls: award.sourceCanonicalUrls, extraPins: award.sourceAuthorityPins } : {}),
      sourceCanonicalUrls: artifact.sourceCanonicalUrls,
      sourceAuthorityPins: artifact.sourceAuthorityPins,
    })
    return lineage.overflow || lineage.anyEvidenceWithdrawn || lineage.withdrawnCount > 0 || (artifact.rightsDependent && lineage.backingSourceUrls.length === 0)
  }

  if (collection === 'learnM5CapstoneAwards') {
    const award = row as Doc<'learnM5CapstoneAwards'>
    const lineage = await evaluateAwardLineageLiveInTx(ctx, userId, learningVoid, {
      blueprintRevisionId: award.blueprintRevisionId,
      milestoneId: award.milestoneId,
      objectiveId: award.objectiveId,
      defenseSubmissionId: award.defenseSubmissionId,
      defenseAttemptId: award.defenseAttemptId,
      prerequisiteObjectiveIds: award.prerequisiteObjectiveIds,
      sourceSnapshotIds: award.sourceSnapshotIds,
      sourceCanonicalUrls: award.sourceCanonicalUrls,
      sourceAuthorityPins: award.sourceAuthorityPins,
    })
    return lineage.overflow || lineage.anyEvidenceWithdrawn || lineage.withdrawnCount > 0 || (award.rightsDependent && lineage.backingSourceUrls.length === 0)
  }

  const link = row as Doc<'learnM5CompetenceLinks'>
  const award = await ctx.db.get(link.capstoneAwardId)
  if (!award || award.userId !== userId) return true
  const lineage = await evaluateAwardLineageLiveInTx(ctx, userId, learningVoid, {
    blueprintRevisionId: link.blueprintRevisionId,
    milestoneId: link.milestoneId,
    objectiveId: link.objectiveId,
    defenseSubmissionId: link.defenseSubmissionId,
    defenseAttemptId: link.defenseAttemptId,
    prerequisiteObjectiveIds: link.prerequisiteObjectiveIds,
    sourceSnapshotIds: link.sourceSnapshotIds,
    sourceCanonicalUrls: link.sourceCanonicalUrls,
    sourceAuthorityPins: link.sourceAuthorityPins,
    extraSnapshotIds: award.sourceSnapshotIds,
    extraUrls: award.sourceCanonicalUrls,
    extraPins: award.sourceAuthorityPins,
  })
  return lineage.overflow || lineage.anyEvidenceWithdrawn || lineage.withdrawnCount > 0 || (link.rightsDependent && lineage.backingSourceUrls.length === 0)
}

export function projectLearnM5CapstoneRowForOwnerExport(collection: LearnM5CapstoneOwnerCollection, row: CapstoneOwnerDoc, opts: ExportOpts) {
  const base = {
    _id: row._id,
    _creationTime: row._creationTime,
    learningVoidId: row.learningVoidId,
    blueprintRevisionId: row.blueprintRevisionId,
    availability: opts.sourceWithdrawn ? ('source_withdrawn_suppressed' as const) : ('available' as const),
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
      awardsMastery: false as const,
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
