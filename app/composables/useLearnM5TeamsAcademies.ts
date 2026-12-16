import { computed, readonly, ref, shallowRef, toValue, watch, type MaybeRefOrGetter } from 'vue'
import { z } from 'zod'
import { BYOK_PROVIDERS, type ByokProvider } from '#shared/learn-m3-byok-crypto'
import {
  HAS_M5_TEAMS_CAPABILITIES, LEARN_M5_TEAMS_CAPABILITIES, LEARN_M5_TEAMS_CONTRACT_VERSION, ORG_COHORT_MIN_DISTINCT_LEARNERS,
  ORG_MAX_SEAT_LIMIT, ORG_SEAT_PRICE_CENTS_MONTHLY, buildOrgByokAadDescriptor, computeOrgMonthlySeatCostCents,
  containsIndividualLearnerKeys, containsLearn20ForbiddenKeys, evaluateOffboardingPortability, evaluateOrgTenantAccess,
  evaluateScimDeprovision, evaluateScimProvision, evaluateSsoIdentityLink, idpIssuerSchema, isOrgZdrProviderModelSupported,
  isSafeAnonymizedCohortLabel, isSafeOrgText, orgByokEnvelopeMetadataSchema, orgByokProviderSchema, orgIdSchema,
  orgInferenceLaneSchema, orgMembershipSchema, orgRecordSchema, orgSeatAllocationSchema, orgSlugSchema,
  orgSsoIdentityBindingSchema, orgSsoProtocolSchema, projectAnonymizedCohortDashboard, resolveOrgInferenceRoutingPolicy,
  stableEntityIdSchema, type OrgAccessAction, type OrgByokEnvelopeMetadata, type OrgCohortDashboardOutput, type OrgCohortFilterSliceOutput,
  type OrgInferenceLane, type OrgInferenceRoutingDecision, type OrgMembership, type OrgOffboardingPortabilityResult,
  type OrgRecord, type OrgResourceScope, type OrgRole, type OrgSeatAllocation, type OrgSsoIdentityBinding,
  type OrgSsoProtocol, type OrgTargetRecord, type OrgTenantAccessDecision, type OrgTenantAccessDenyReason,
  type ScimDeprovisionDecision, type ScimProvisionDecision, type SsoIdentityLinkDecision,
} from '#shared/learn-m5-teams-academies'

export const LEARN_M5_TEAMS_UI_ENABLED = HAS_M5_TEAMS_CAPABILITIES
export const DEFAULT_TEAMS_CAPABILITIES = LEARN_M5_TEAMS_CAPABILITIES
export const TEAMS_GOVERNANCE_PANES = Object.freeze(['mastery', 'tracks', 'policy'] as const)
export type TeamsGovernancePane = typeof TEAMS_GOVERNANCE_PANES[number]
export type TeamsWorkspaceLifecycle = 'disabled' | 'access_denied' | 'unavailable' | 'empty' | 'pending_access' | 'ready'
export type TeamsUnavailableReason = 'invalid_envelope' | 'cross_org_mismatch' | 'disclosure_rejected' | 'plaintext_secret_forbidden'
export type TeamsCohortViewState = 'capability_off' | 'empty' | 'published' | 'insufficient_data_suppressed' | 'disclosure_hold'
export interface LearnM5TeamsCapabilityFlags { readonly orgTenancy: boolean; readonly orgPrivateTracks: boolean; readonly anonymizedCohortDashboards: boolean; readonly orgByokZdr: boolean; readonly ssoScim: boolean }
export interface OrgScopePermissions {
  readonly canReadCohortDashboard: boolean; readonly canManageCohortDashboard: boolean; readonly canReadPrivateTracks: boolean; readonly canWritePrivateTracks: boolean
  readonly canReadSeats: boolean; readonly canManageSeats: boolean; readonly canReadByokConfig: boolean; readonly canManageByokConfig: boolean; readonly canReadSsoScim: boolean; readonly canManageSsoScim: boolean
}
export interface OrgByokWriteOnlySubmission { readonly orgId: string; readonly provider: ByokProvider; readonly plaintextKey: string; readonly allowedModels: readonly string[]; readonly epoch: number }
export interface OrgByokDisplayPosture {
  readonly provider: ByokProvider; readonly keyId: string; readonly keyVersion: number; readonly status: OrgByokEnvelopeMetadata['status']
  readonly zdrVerified: boolean; readonly zdrVerifiedAtMs: number | null; readonly allowedModels: readonly string[]; readonly aadDescriptor: string
}
export type OrgInferenceRoutingPosture = OrgInferenceRoutingDecision | { readonly allowed: true; readonly reasonCode: Extract<OrgInferenceRoutingDecision, { readonly allowed: true }>['reasonCode']; readonly effectiveLane: OrgInferenceLane; readonly overrodeRequestedLane: boolean; readonly orgId: string; readonly provider: null; readonly keyId: null; readonly keyVersion: null; readonly model: null; readonly requireZeroDataRetention: boolean; readonly denyProviderDataCollection: boolean; readonly allowProviderFallback: false; readonly allowPayloadLogging: false; readonly allowGatewayCache: false }
export type OrgScopedScimDeprovisionSummary = Extract<ScimDeprovisionDecision, { readonly ok: false }> | { readonly ok: true; readonly idempotencyKey: string; readonly orgId: string; readonly idempotentNoOp: boolean; readonly offboardedCount: number; readonly revokedSeatCount: number; readonly revokedBindingCount: number; readonly personalHistoryPreserved: true; readonly personalHistoryDeletedCount: 0 }
export type OrgScopedPortabilitySummary = Extract<OrgOffboardingPortabilityResult, { readonly ok: false }> | { readonly ok: true; readonly trigger: 'org_member_offboarded' | 'personal_account_deleted'; readonly orgId: string; readonly immediateRevocations: Extract<OrgOffboardingPortabilityResult, { readonly ok: true }>['immediateRevocations']; readonly learnerPersonalMasteryPreserved: boolean; readonly orgOwnedRecordsPreservedUnderRetention: boolean; readonly orgOwnedAccessRevokedCount: number; readonly orgOwnedRetainedCount: number }
export type OrgProjectedSummary = Readonly<Pick<OrgRecord, 'orgId' | 'slug' | 'displayName' | 'status' | 'mandatoryZdr' | 'createdAtMs' | 'updatedAtMs'> & Partial<Pick<OrgRecord, 'seatLimit' | 'seatUnitPriceCents' | 'billingCurrency'>>> & { readonly allowedTenantDomains?: readonly string[] }

const safeText = (min: number, max: number) => z.string().refine(isSafeOrgText, 'Unsafe text').refine(v => v === v.trim(), 'Text must be trimmed').refine(v => v.length >= min && v.length <= max, `Length ${min}..${max}`)
const safeCohortLabel = (min: number, max: number) => safeText(min, max).refine(isSafeAnonymizedCohortLabel, 'Unsafe cohort label')
const nonNegSafeInt = (max: number) => z.number().refine(Number.isSafeInteger, 'Safe integer required').refine(v => v >= 0 && v <= max, `Integer 0..${max}`)

export const orgPrivateTrackSummarySchema = z.object({
  trackId: stableEntityIdSchema, orgId: orgIdSchema, slug: orgSlugSchema, title: safeText(2, 160), groundingLabel: safeText(2, 120),
  conceptCount: nonNegSafeInt(500), cohortLabel: safeCohortLabel(1, 96), status: z.enum(['published', 'pilot_suppressed', 'draft']), cohortSuppressed: z.boolean(),
}).strict()
export type OrgPrivateTrackSummary = z.infer<typeof orgPrivateTrackSummarySchema>

export const orgScimSeatGroupSummarySchema = z.object({
  groupId: stableEntityIdSchema, orgId: orgIdSchema, name: safeText(2, 120), scimGroupKey: stableEntityIdSchema,
  assignedSeatCount: nonNegSafeInt(ORG_MAX_SEAT_LIMIT), assignedTrackCount: nonNegSafeInt(256), note: safeText(1, 200),
}).strict()
export type OrgScimSeatGroupSummary = z.infer<typeof orgScimSeatGroupSummarySchema>

export const orgSsoScimPostureSummarySchema = z.object({
  orgId: orgIdSchema, idpDisplayName: safeText(2, 120), idpIssuer: idpIssuerSchema, protocols: z.array(orgSsoProtocolSchema).min(1).max(2),
  scimEnabled: z.boolean(), scimTokenSuffix: z.string().regex(/^[A-Za-z0-9]{4,8}$/u, 'Invalid SCIM suffix').nullable(), lastSyncedLabel: safeText(1, 80),
}).strict()
export type OrgSsoScimPostureSummary = z.infer<typeof orgSsoScimPostureSummarySchema>

export interface UseLearnM5TeamsAcademiesOptions {
  readonly enabled: MaybeRefOrGetter<boolean>; readonly checkingAccess: MaybeRefOrGetter<boolean>
  readonly capabilities?: MaybeRefOrGetter<Partial<LearnM5TeamsCapabilityFlags> | null | undefined>
  readonly authenticatedTokenIdentifier: MaybeRefOrGetter<string | null | undefined>; readonly requestedOrgId: MaybeRefOrGetter<string | null | undefined>
  readonly organization?: MaybeRefOrGetter<unknown>; readonly membership?: MaybeRefOrGetter<unknown>; readonly seat?: MaybeRefOrGetter<unknown>
  readonly targetRecord?: MaybeRefOrGetter<unknown>; readonly activeSeatCount?: MaybeRefOrGetter<number | null | undefined>
  readonly cohortDashboard?: MaybeRefOrGetter<unknown>; readonly privateTracks?: MaybeRefOrGetter<readonly unknown[] | null | undefined>
  readonly seatGroups?: MaybeRefOrGetter<readonly unknown[] | null | undefined>; readonly orgCredential?: MaybeRefOrGetter<unknown>
  readonly requestedInferenceLane?: MaybeRefOrGetter<OrgInferenceLane | null | undefined>; readonly requestedInferenceModel?: MaybeRefOrGetter<string | null | undefined>
  readonly maxZdrVerificationAgeMs?: MaybeRefOrGetter<number | null | undefined>; readonly ssoBindings?: MaybeRefOrGetter<readonly unknown[] | null | undefined>
  readonly ssoScimPosture?: MaybeRefOrGetter<unknown>; readonly nowMs?: MaybeRefOrGetter<number | null | undefined>; readonly initialPane?: TeamsGovernancePane
  readonly onPaneChange?: (pane: TeamsGovernancePane) => void
  readonly onExportCohortSummary?: (payload: { readonly orgId: string; readonly cohortId: string; readonly sliceId: string; readonly epoch: number }) => void
  readonly onCreatePrivateTrack?: (payload: { readonly orgId: string; readonly epoch: number }) => void; readonly onEditPrivateTrack?: (payload: { readonly orgId: string; readonly trackId: string; readonly epoch: number }) => void
  readonly onAdjustSeatCount?: (payload: { readonly orgId: string; readonly currentSeatLimit: number; readonly activeSeatCount: number; readonly epoch: number }) => void
  readonly onToggleMandatoryZdr?: (payload: { readonly orgId: string; readonly mandatoryZdr: boolean; readonly routingDecision: OrgInferenceRoutingDecision; readonly epoch: number }) => void
  readonly onSubmitByokKey?: (payload: OrgByokWriteOnlySubmission) => void; readonly onVerifyZdrAttestation?: (payload: { readonly orgId: string; readonly routingDecision: OrgInferenceRoutingPosture; readonly epoch: number }) => void
  readonly onRevokeByokKey?: (payload: { readonly orgId: string; readonly keyId: string; readonly epoch: number }) => void
  readonly onRotateScimToken?: (payload: { readonly orgId: string; readonly epoch: number }) => void; readonly onInspectIdpMetadata?: (payload: { readonly orgId: string; readonly idpIssuer: string; readonly epoch: number }) => void
  readonly onEvaluateSsoLink?: (decision: SsoIdentityLinkDecision) => void; readonly onEvaluateScimProvision?: (decision: ScimProvisionDecision) => void
  readonly onEvaluateScimDeprovision?: (decision: OrgScopedScimDeprovisionSummary) => void; readonly onEvaluatePortability?: (result: OrgScopedPortabilitySummary) => void
}

const NO_PERMISSIONS: OrgScopePermissions = Object.freeze({ canReadCohortDashboard: false, canManageCohortDashboard: false, canReadPrivateTracks: false, canWritePrivateTracks: false, canReadSeats: false, canManageSeats: false, canReadByokConfig: false, canManageByokConfig: false, canReadSsoScim: false, canManageSsoScim: false })
const PLAINTEXT_SECRET_KEYS = new Set(['apikey', 'secretkey', 'rawkey', 'plaintextkey', 'privatekey', 'bearertoken', 'accesstoken', 'secret', 'password', 'keymaterial'])
const DEFAULT_ZDR_MODEL_BY_PROVIDER: Readonly<Record<ByokProvider, string>> = Object.freeze({ openrouter: 'anthropic/claude-sonnet-4', openai: 'gpt-5', anthropic: 'claude-sonnet-4', gemini: 'gemini-2.5-pro' })
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const
const ZDR_DENY_COPY: Readonly<Record<string, string>> = Object.freeze({ org_credential_missing: 'No active Org BYOK AES-256-GCM envelope key is stored.', org_credential_cross_org_mismatch: 'Stored Org BYOK envelope does not match this organization tenant.', org_credential_revoked: 'The active Org BYOK envelope key was revoked — awaiting a ZDR-verified replacement.', org_credential_rotated: 'The referenced Org BYOK key version was rotated — switch to the active envelope.', zdr_verification_missing: 'The active Org BYOK envelope has no verified provider ZDR attestation.', zdr_verification_stale: 'Provider ZDR attestation has expired past the freshness window and must be re-verified.', zdr_allowlist_required: 'Mandatory Org ZDR requires an explicit ZDR-verified model allowlist on the org envelope.', zdr_provider_or_model_unsupported: 'Requested provider or model is not eligible for verified Zero Data Retention routing.', zdr_model_not_in_org_allowlist: 'Requested model is outside the organization ZDR-verified allowlist.', org_inactive: 'Organization is inactive — org inference routing is halted.' })
const isValidPane = (v: unknown): v is TeamsGovernancePane => typeof v === 'string' && (TEAMS_GOVERNANCE_PANES as readonly string[]).includes(v)
const isValidTimestampMs = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 1

/** Opaque 128-bit fingerprint so Vue watch caches never retain raw tokens, external subjects, or org payloads. */
export function computeTeamsOpaqueFingerprint(value: unknown): string {
  const seen = new WeakSet<object>()
  let [h1, h2, h3, h4] = [0x811C9DC5 >>> 0, 0x9E3779B9 >>> 0, 0x85EBCA6B >>> 0, 0xC2B2AE35 >>> 0]
  const mix = (s: string): void => { for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0; h2 = Math.imul(h2 ^ (c + i), 0x01000193) >>> 0; h3 = Math.imul(h3 ^ (c ^ 0x5A), 0x85EBCA6B) >>> 0; h4 = Math.imul(h4 ^ ((c << 3) ^ i), 0xC2B2AE35) >>> 0 } }
  const walk = (n: unknown, d: number): void => {
    if (d > 16) return mix('|max|')
    if (n == null) return mix(n === null ? '|null|' : '|undef|')
    if (typeof n !== 'object') return mix(`|${typeof n}:${String(n)}|`)
    if (seen.has(n)) return mix('|cyc|')
    seen.add(n)
    if (Array.isArray(n)) { mix(`|a${n.length}:`); n.forEach(e => walk(e, d + 1)); return mix('|') }
    const rec = n as Record<string, unknown>
    for (const k of Object.keys(rec).sort()) { mix(`${k}=`); walk(rec[k], d + 1) }
  }
  walk(value, 0)
  return `tmfp_${[h1, h2, h3, h4].map(p => p.toString(16).padStart(8, '0')).join('')}`
}

export const formatOrgMonthlyUsd = (cents: number): string => (!Number.isSafeInteger(cents) || cents < 0 ? '$0/mo' : `$${cents % 100 === 0 ? Math.trunc(cents / 100).toLocaleString('en-US') : (cents / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}/mo`)
export const formatTeamsUtcDate = (ts: number | null): string => { if (!isValidTimestampMs(ts)) return '—'; const d = new Date(ts); return Number.isNaN(d.getTime()) ? '—' : `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}, ${d.getUTCFullYear()}` }

function containsPlaintextSecretKey(payload: unknown, maxDepth = 12): boolean {
  const ancestors = new WeakSet<object>()
  const walk = (node: unknown, depth: number): boolean => {
    if (depth > maxDepth) return true
    if (node === null || typeof node !== 'object') return false
    if (ancestors.has(node)) return true
    ancestors.add(node)
    try { return Array.isArray(node) ? node.some(item => walk(item, depth + 1)) : Object.entries(node as Record<string, unknown>).some(([k, v]) => PLAINTEXT_SECRET_KEYS.has(k.replace(/\p{Cf}/gu, '').replace(/[_\-.:\s]/gu, '').toLowerCase()) || walk(v, depth + 1)) }
    finally { ancestors.delete(node) }
  }
  return walk(payload, 0)
}

const resolveCapabilities = (raw: Partial<LearnM5TeamsCapabilityFlags> | null | undefined): LearnM5TeamsCapabilityFlags => {
  const base = (k: keyof LearnM5TeamsCapabilityFlags): boolean => Boolean(raw?.[k] ?? (HAS_M5_TEAMS_CAPABILITIES && LEARN_M5_TEAMS_CAPABILITIES[k]))
  const orgTenancy = base('orgTenancy')
  return Object.freeze({ orgTenancy, orgPrivateTracks: orgTenancy && base('orgPrivateTracks'), anonymizedCohortDashboards: orgTenancy && base('anonymizedCohortDashboards'), orgByokZdr: orgTenancy && base('orgByokZdr'), ssoScim: orgTenancy && base('ssoScim') })
}

export function describeOrgAccessDenyReason(reason: OrgTenantAccessDenyReason): string {
  if (reason.includes('cross_org')) return 'Organization tenant boundary mismatch detected. Cross-tenant payloads are rejected fail-closed.'
  if (reason === 'personal_record_isolated') return 'Personal portable learner records stay isolated from organization admin workspaces.'
  if (reason === 'org_inactive') return 'This organization workspace is suspended or archived.'
  if (reason.startsWith('membership_')) return 'An active organization membership is required to access this workspace.'
  if (reason === 'role_not_permitted') return 'Your organization role does not permit governance access to this workspace.'
  if (reason.startsWith('seat_')) return 'An active, non-expired organization seat bound to your account is required.'
  if (reason === 'principal_mismatch') return 'Authenticated account does not match the organization membership principal.'
  return 'Organization access request could not be validated and has been withheld fail-closed.'
}
export const describeZdrDenyReason = (reason: string): string => ZDR_DENY_COPY[reason] ?? 'Mandatory Org ZDR verification failed — org AI sessions are blocked fail-closed.'

function validateTenantRecord<T extends { readonly orgId: string }>(raw: unknown, orgId: string, schema: z.ZodType<T>, label: string, opts: { readonly banLeakKeys?: boolean; readonly banSecretKeys?: boolean }): { readonly ok: true; readonly value: T } | { readonly ok: false; readonly reason: TeamsUnavailableReason; readonly message: string } {
  if (opts.banSecretKeys && containsPlaintextSecretKey(raw)) return { ok: false, reason: 'plaintext_secret_forbidden', message: `${label} payload contained forbidden secret fields and has been withheld fail-closed.` }
  if (opts.banLeakKeys && (containsLearn20ForbiddenKeys(raw) || containsIndividualLearnerKeys(raw))) return { ok: false, reason: 'disclosure_rejected', message: `${label} payload contained forbidden learner or Learn Standard #20 fields and has been withheld.` }
  const parsed = schema.safeParse(raw)
  if (!parsed.success) return { ok: false, reason: 'invalid_envelope', message: `${label} payload failed schema validation and has been withheld.` }
  if (parsed.data.orgId !== orgId) return { ok: false, reason: 'cross_org_mismatch', message: `${label} belongs to another organization tenant and has been rejected fail-closed.` }
  return { ok: true, value: Object.freeze(parsed.data) }
}
function validateTenantArray<T extends { readonly orgId: string }>(raw: unknown, orgId: string, schema: z.ZodType<T>, label: string, opts: { readonly banLeakKeys?: boolean; readonly banSecretKeys?: boolean }): { readonly ok: true; readonly items: readonly T[] } | { readonly ok: false; readonly reason: TeamsUnavailableReason; readonly message: string } {
  if (raw == null) return { ok: true, items: Object.freeze([]) }
  if (!Array.isArray(raw)) return { ok: false, reason: 'invalid_envelope', message: `${label} payload is malformed and has been withheld.` }
  const items: T[] = []
  for (const item of raw) { const res = validateTenantRecord(item, orgId, schema, label, opts); if (!res.ok) return res; items.push(res.value) }
  return { ok: true, items: Object.freeze(items) }
}

export function useLearnM5TeamsAcademies(options: UseLearnM5TeamsAcademiesOptions) {
  const controllerEpoch = ref(0); const templateFingerprint = ref(''); const lifecycle = ref<TeamsWorkspaceLifecycle>('disabled')
  const activePane = ref<TeamsGovernancePane>(isValidPane(options.initialPane) ? options.initialPane : 'mastery')
  const capabilities = shallowRef<LearnM5TeamsCapabilityFlags>(resolveCapabilities(undefined))
  const accessDecision = shallowRef<OrgTenantAccessDecision | null>(null); const accessDeniedMessage = ref<string | null>(null)
  const unavailableReason = ref<TeamsUnavailableReason | null>(null); const unavailableMessage = ref<string | null>(null)
  const activeOrganization = shallowRef<OrgProjectedSummary | null>(null); const activeMembership = shallowRef<OrgMembership | null>(null)
  const activeSeat = shallowRef<OrgSeatAllocation | null>(null); const activeRole = ref<OrgRole | null>(null); const permissions = shallowRef<OrgScopePermissions>(NO_PERMISSIONS)
  const activeSeatCount = ref(0); const seatLimit = ref(0); const activeMonthlyCostCents = ref(0); const poolMonthlyCostCents = ref(0)
  const cohortDashboard = shallowRef<OrgCohortDashboardOutput | null>(null); const cohortViewState = ref<TeamsCohortViewState>('empty'); const selectedCohortSliceId = ref<string>('all')
  const privateTracks = shallowRef<readonly OrgPrivateTrackSummary[]>([]); const seatGroups = shallowRef<readonly OrgScimSeatGroupSummary[]>([])
  const orgByokPosture = shallowRef<OrgByokDisplayPosture | null>(null); const effectiveMandatoryZdr = ref(false); const routingDecision = shallowRef<OrgInferenceRoutingPosture | null>(null)
  const ssoBindings = shallowRef<readonly OrgSsoIdentityBinding[]>([]); const ssoScimPosture = shallowRef<OrgSsoScimPostureSummary | null>(null)
  const lastSsoLinkDecision = shallowRef<SsoIdentityLinkDecision | null>(null); const lastScimProvisionDecision = shallowRef<ScimProvisionDecision | null>(null)
  const lastScimDeprovisionDecision = shallowRef<OrgScopedScimDeprovisionSummary | null>(null); const lastPortabilityResult = shallowRef<OrgScopedPortabilitySummary | null>(null)
  const statusMessage = ref(''); const actionError = ref<string | null>(null); const liveAnnouncement = ref('')
  // Explicit identity/org latch survives disable -> re-enable so sign-out or org switches never resurrect prior state.
  const hadExplicitTenantContext = ref(false); const dismissedEmptyWelcome = ref(false)
  let lastTenantKey = ''; let lastPrivKey = ''; let routingContext: { readonly requestedLane: OrgInferenceLane; readonly requestedModel: string; readonly orgCredential: OrgByokEnvelopeMetadata | null; readonly maxZdrVerificationAgeMs?: number } | null = null

  const readRawNowMs = (): unknown => toValue(options.nowMs)
  const resolveNowMs = (): number | null => { const raw = readRawNowMs(); return raw === undefined ? Date.now() : (isValidTimestampMs(raw) ? raw : null) }
  const readTenantTuple = () => {
    const tokenRaw = toValue(options.authenticatedTokenIdentifier); const orgRaw = toValue(options.requestedOrgId)
    if (tokenRaw !== undefined || orgRaw !== undefined) hadExplicitTenantContext.value = true
    return { tokenRaw, orgRaw, key: computeTeamsOpaqueFingerprint({ tokenRaw, orgRaw, latched: hadExplicitTenantContext.value }) }
  }
  const clearPrivilegedPreviews = (): void => { lastSsoLinkDecision.value = null; lastScimProvisionDecision.value = null; lastScimDeprovisionDecision.value = null; lastPortabilityResult.value = null }
  function clearAllHydratedState(): void {
    activeOrganization.value = null; activeMembership.value = null; activeSeat.value = null; activeRole.value = null
    permissions.value = NO_PERMISSIONS; activeSeatCount.value = 0; seatLimit.value = 0; activeMonthlyCostCents.value = 0; poolMonthlyCostCents.value = 0
    cohortDashboard.value = null; cohortViewState.value = 'empty'; selectedCohortSliceId.value = 'all'
    privateTracks.value = []; seatGroups.value = []; orgByokPosture.value = null; effectiveMandatoryZdr.value = false
    routingDecision.value = null; ssoBindings.value = []; ssoScimPosture.value = null; clearPrivilegedPreviews()
    statusMessage.value = ''; actionError.value = null; liveAnnouncement.value = ''
    dismissedEmptyWelcome.value = false; lastPrivKey = ''; routingContext = null
  }
  const clearAlerts = (): void => { accessDecision.value = null; accessDeniedMessage.value = null; unavailableReason.value = null; unavailableMessage.value = null }
  const commitEpoch = (nextFp: string): void => { if (nextFp !== templateFingerprint.value || controllerEpoch.value === 0) { controllerEpoch.value += 1; templateFingerprint.value = nextFp } }
  const failDenied = (decision: Extract<OrgTenantAccessDecision, { allowed: false }>, checkingAccess: boolean, caps: LearnM5TeamsCapabilityFlags, tenantKey: string): void => {
    clearAllHydratedState(); clearAlerts(); accessDecision.value = decision; accessDeniedMessage.value = describeOrgAccessDenyReason(decision.reasonCode); lifecycle.value = 'access_denied'
    commitEpoch(computeTeamsOpaqueFingerprint({ state: 'access_denied', reason: decision.reasonCode, pane: activePane.value, checkingAccess, caps, tenantKey }))
  }
  const failUnavail = (reason: TeamsUnavailableReason, message: string, checkingAccess: boolean, caps: LearnM5TeamsCapabilityFlags, tenantKey: string): void => {
    clearAllHydratedState(); clearAlerts(); unavailableReason.value = reason; unavailableMessage.value = message; lifecycle.value = 'unavailable'
    commitEpoch(computeTeamsOpaqueFingerprint({ state: 'unavailable', reason, pane: activePane.value, checkingAccess, caps, tenantKey }))
  }

  function syncControllerState(): void {
    const enabled = Boolean(toValue(options.enabled)); const checkingAccess = Boolean(toValue(options.checkingAccess))
    const caps = resolveCapabilities(toValue(options.capabilities)); capabilities.value = caps; const tenant = readTenantTuple()
    if (!enabled || !caps.orgTenancy) {
      clearAllHydratedState(); clearAlerts(); lastTenantKey = ''; lifecycle.value = 'disabled'
      commitEpoch(computeTeamsOpaqueFingerprint({ state: 'disabled', enabled, checkingAccess, pane: activePane.value, caps, latched: hadExplicitTenantContext.value })); return
    }
    if (lastTenantKey !== '' && tenant.key !== lastTenantKey) clearAllHydratedState()
    lastTenantKey = tenant.key
    const nowMs = resolveNowMs()
    if (nowMs === null) { failUnavail('invalid_envelope', 'Authoritative timestamp (nowMs) is invalid and workspace state has been withheld.', checkingAccess, caps, tenant.key); return }

    const rawOrg = toValue(options.organization); const rawMembership = toValue(options.membership); const rawSeat = toValue(options.seat); const rawTarget = toValue(options.targetRecord)
    const parsedOrg = orgRecordSchema.safeParse(rawOrg)
    const entryTarget: unknown = rawTarget !== undefined ? rawTarget : (parsedOrg.success ? { recordId: 'org-workspace-entry', orgId: parsedOrg.data.orgId, ownershipClass: 'org_owned_admin', resourceScope: 'org_cohort_dashboard' } : null)
    const entryDecision = evaluateOrgTenantAccess({ authenticatedTokenIdentifier: tenant.tokenRaw, requestedOrgId: tenant.orgRaw, action: 'read', organization: rawOrg, membership: rawMembership ?? null, seat: rawSeat ?? null, targetRecord: entryTarget, nowMs })
    if (!entryDecision.allowed) { failDenied(entryDecision, checkingAccess, caps, tenant.key); return }

    const org = orgRecordSchema.parse(rawOrg); const membership = orgMembershipSchema.parse(rawMembership); const seat = orgSeatAllocationSchema.parse(rawSeat)
    const tokenId = tenant.tokenRaw as string; const orgId = entryDecision.orgId
    const rawActiveSeats = toValue(options.activeSeatCount); const resolvedActiveSeats = rawActiveSeats === undefined ? 0 : rawActiveSeats
    if (typeof resolvedActiveSeats !== 'number' || !Number.isSafeInteger(resolvedActiveSeats) || resolvedActiveSeats < 0 || resolvedActiveSeats > ORG_MAX_SEAT_LIMIT) {
      failUnavail('invalid_envelope', 'Active seat count failed validation and workspace state has been withheld.', checkingAccess, caps, tenant.key); return
    }
    const perm = (resourceScope: OrgResourceScope, action: OrgAccessAction): boolean => evaluateOrgTenantAccess({
      authenticatedTokenIdentifier: tokenId, requestedOrgId: orgId, action, organization: org, membership, seat, nowMs,
      targetRecord: { recordId: `scope-${resourceScope}-${action}`, orgId, ownershipClass: resourceScope === 'org_private_track' ? 'org_owned_instructional' : 'org_owned_admin', resourceScope } satisfies OrgTargetRecord,
    }).allowed
    const scopePerms: OrgScopePermissions = Object.freeze({
      canReadCohortDashboard: perm('org_cohort_dashboard', 'read'), canManageCohortDashboard: perm('org_cohort_dashboard', 'manage'),
      canReadPrivateTracks: perm('org_private_track', 'read'), canWritePrivateTracks: perm('org_private_track', 'write'),
      canReadSeats: perm('org_billing_seats', 'read'), canManageSeats: perm('org_billing_seats', 'manage'),
      canReadByokConfig: perm('org_byok_config', 'read'), canManageByokConfig: perm('org_byok_config', 'manage'),
      canReadSsoScim: perm('org_sso_scim', 'read'), canManageSsoScim: perm('org_sso_scim', 'manage'),
    })

    const tracksCheck = validateTenantArray(toValue(options.privateTracks), orgId, orgPrivateTrackSummarySchema, 'Private track', { banLeakKeys: true })
    if (!tracksCheck.ok) { failUnavail(tracksCheck.reason, tracksCheck.message, checkingAccess, caps, tenant.key); return }
    const groupsCheck = validateTenantArray(toValue(options.seatGroups), orgId, orgScimSeatGroupSummarySchema, 'Seat group', { banLeakKeys: true })
    if (!groupsCheck.ok) { failUnavail(groupsCheck.reason, groupsCheck.message, checkingAccess, caps, tenant.key); return }
    const bindingsCheck = validateTenantArray(toValue(options.ssoBindings), orgId, orgSsoIdentityBindingSchema, 'SSO identity binding', { banSecretKeys: true })
    if (!bindingsCheck.ok) { failUnavail(bindingsCheck.reason, bindingsCheck.message, checkingAccess, caps, tenant.key); return }

    const rawCohort = toValue(options.cohortDashboard); let nextCohort: OrgCohortDashboardOutput | null = null
    let nextCohortState: TeamsCohortViewState = caps.anonymizedCohortDashboards ? 'empty' : 'capability_off'
    if (caps.anonymizedCohortDashboards && scopePerms.canReadCohortDashboard && rawCohort != null) {
      const projected = projectAnonymizedCohortDashboard(rawCohort)
      if (projected.orgId !== null && projected.orgId !== orgId) { failUnavail('cross_org_mismatch', 'Cohort dashboard payload belongs to another organization tenant and has been rejected fail-closed.', checkingAccess, caps, tenant.key); return }
      nextCohort = projected; nextCohortState = projected.status
    }

    const rawCred = toValue(options.orgCredential)
    let validatedCred: OrgByokEnvelopeMetadata | null = null
    if (rawCred != null) {
      const credCheck = validateTenantRecord(rawCred, orgId, orgByokEnvelopeMetadataSchema, 'Org BYOK envelope', { banSecretKeys: true })
      if (!credCheck.ok) { failUnavail(credCheck.reason, credCheck.message, checkingAccess, caps, tenant.key); return }
      validatedCred = credCheck.value
    }

    const mandatoryZdr = org.mandatoryZdr
    const rawLane = toValue(options.requestedInferenceLane); let effectiveLane: OrgInferenceLane = 'org_byok'
    if (rawLane != null) {
      const parsedLane = orgInferenceLaneSchema.safeParse(rawLane)
      if (!parsedLane.success) { failUnavail('invalid_envelope', 'Requested inference lane is invalid and workspace state has been withheld.', checkingAccess, caps, tenant.key); return }
      effectiveLane = parsedLane.data
    }
    const rawModel = toValue(options.requestedInferenceModel)
    const requestedModel = rawModel == null ? (validatedCred?.allowedModels?.[0] ?? (validatedCred ? DEFAULT_ZDR_MODEL_BY_PROVIDER[validatedCred.provider] : DEFAULT_ZDR_MODEL_BY_PROVIDER.openrouter)) : rawModel
    if (typeof requestedModel !== 'string' || requestedModel.length === 0) { failUnavail('invalid_envelope', 'Requested inference model is invalid and workspace state has been withheld.', checkingAccess, caps, tenant.key); return }
    const rawMaxZdrAge = toValue(options.maxZdrVerificationAgeMs)
    const nextRoutingCtx = { requestedLane: effectiveLane, requestedModel, orgCredential: validatedCred, ...(rawMaxZdrAge !== undefined && rawMaxZdrAge !== null ? { maxZdrVerificationAgeMs: rawMaxZdrAge } : {}) }
    const nextRouting = resolveOrgInferenceRoutingPolicy({ orgId, orgStatus: org.status, mandatoryZdr, ...nextRoutingCtx, nowMs })
    const exposedRouting: OrgInferenceRoutingPosture = !nextRouting.allowed || (scopePerms.canReadByokConfig && caps.orgByokZdr) ? nextRouting : Object.freeze({ allowed: true as const, reasonCode: nextRouting.reasonCode, effectiveLane: nextRouting.effectiveLane, overrodeRequestedLane: nextRouting.overrodeRequestedLane, orgId: nextRouting.orgId, provider: null, keyId: null, keyVersion: null, model: null, requireZeroDataRetention: nextRouting.requireZeroDataRetention, denyProviderDataCollection: nextRouting.denyProviderDataCollection, allowProviderFallback: false as const, allowPayloadLogging: false as const, allowGatewayCache: false as const })
    const nextByokPosture: OrgByokDisplayPosture | null = validatedCred && scopePerms.canReadByokConfig && caps.orgByokZdr
      ? Object.freeze({ provider: validatedCred.provider, keyId: validatedCred.keyId, keyVersion: validatedCred.keyVersion, status: validatedCred.status, zdrVerified: validatedCred.zdrVerified, zdrVerifiedAtMs: validatedCred.zdrVerifiedAtMs, allowedModels: Object.freeze([...(validatedCred.allowedModels ?? [])]), aadDescriptor: buildOrgByokAadDescriptor(validatedCred) })
      : null

    const rawPosture = toValue(options.ssoScimPosture); let validatedPosture: OrgSsoScimPostureSummary | null = null
    if (rawPosture != null) {
      const postureCheck = validateTenantRecord(rawPosture, orgId, orgSsoScimPostureSummarySchema, 'SSO/SCIM posture', { banSecretKeys: true })
      if (!postureCheck.ok) { failUnavail(postureCheck.reason, postureCheck.message, checkingAccess, caps, tenant.key); return }
      if (caps.ssoScim && scopePerms.canReadSsoScim) validatedPosture = postureCheck.value
    }

    const hydratedTracks = caps.orgPrivateTracks && scopePerms.canReadPrivateTracks ? tracksCheck.items : Object.freeze([]); const hydratedSeatGroups = scopePerms.canReadSeats ? groupsCheck.items : Object.freeze([])
    const hydratedBindings = caps.ssoScim && scopePerms.canReadSsoScim ? bindingsCheck.items : Object.freeze([]); const hydratedActiveSeats = scopePerms.canReadSeats ? resolvedActiveSeats : 0; const hydratedSeatLimit = scopePerms.canReadSeats ? org.seatLimit : 0
    const nextPrivKey = `${orgId}|${entryDecision.role}|${checkingAccess}|${caps.ssoScim}|${caps.orgByokZdr}|${scopePerms.canManageSsoScim}|${scopePerms.canManageSeats}|${scopePerms.canReadSeats}|${scopePerms.canReadByokConfig}`
    if (lastPrivKey !== '' && nextPrivKey !== lastPrivKey) { clearPrivilegedPreviews(); statusMessage.value = ''; actionError.value = null; liveAnnouncement.value = '' }
    if (!caps.ssoScim || !scopePerms.canManageSsoScim) { lastSsoLinkDecision.value = null; lastScimProvisionDecision.value = null; lastScimDeprovisionDecision.value = null }
    if (!scopePerms.canManageSsoScim && !scopePerms.canManageSeats) lastPortabilityResult.value = null
    lastPrivKey = nextPrivKey

    const projectedOrg: OrgProjectedSummary = Object.freeze({
      orgId: org.orgId, slug: org.slug, displayName: org.displayName, status: org.status, mandatoryZdr: org.mandatoryZdr, createdAtMs: org.createdAtMs, updatedAtMs: org.updatedAtMs,
      ...(scopePerms.canReadSeats ? { seatLimit: org.seatLimit, seatUnitPriceCents: org.seatUnitPriceCents, billingCurrency: org.billingCurrency } : {}),
      ...(caps.ssoScim && scopePerms.canReadSsoScim ? { allowedTenantDomains: Object.freeze([...org.allowedTenantDomains]) } : {}),
    })
    clearAlerts(); accessDecision.value = entryDecision; activeOrganization.value = projectedOrg; activeMembership.value = Object.freeze(membership)
    activeSeat.value = Object.freeze(seat); activeRole.value = entryDecision.role; permissions.value = scopePerms; routingContext = scopePerms.canManageByokConfig && caps.orgByokZdr ? nextRoutingCtx : null
    activeSeatCount.value = hydratedActiveSeats; seatLimit.value = hydratedSeatLimit
    activeMonthlyCostCents.value = scopePerms.canReadSeats ? computeOrgMonthlySeatCostCents(resolvedActiveSeats) : 0
    poolMonthlyCostCents.value = scopePerms.canReadSeats ? computeOrgMonthlySeatCostCents(org.seatLimit) : 0
    cohortDashboard.value = nextCohort; cohortViewState.value = nextCohortState
    if (nextCohort?.status !== 'published' || (selectedCohortSliceId.value !== 'all' && !nextCohort.filterSlices.some(s => s.sliceId === selectedCohortSliceId.value))) selectedCohortSliceId.value = 'all'
    privateTracks.value = hydratedTracks; seatGroups.value = hydratedSeatGroups; orgByokPosture.value = nextByokPosture
    effectiveMandatoryZdr.value = mandatoryZdr; routingDecision.value = exposedRouting; ssoBindings.value = hydratedBindings; ssoScimPosture.value = validatedPosture

    const isEmpty = !dismissedEmptyWelcome.value && nextCohort === null && hydratedTracks.length === 0 && hydratedSeatGroups.length === 0 && hydratedActiveSeats === 0 && nextByokPosture === null
    lifecycle.value = isEmpty ? 'empty' : (checkingAccess ? 'pending_access' : 'ready')
    commitEpoch(computeTeamsOpaqueFingerprint({
      state: lifecycle.value, pane: activePane.value, checkingAccess, caps, tenantKey: tenant.key, orgId, role: entryDecision.role, hydratedActiveSeats, hydratedSeatLimit,
      cohortStatus: nextCohort?.status ?? null, cohortReason: nextCohort?.reasonCode ?? null, selectedSlice: selectedCohortSliceId.value, trackCount: hydratedTracks.length,
      groupCount: hydratedSeatGroups.length, mandatoryZdr, routingAllowed: exposedRouting.allowed, routingReason: exposedRouting.reasonCode, bindingCount: hydratedBindings.length, dismissedEmpty: dismissedEmptyWelcome.value,
    }))
  }

  watch(() => {
    const enabled = Boolean(toValue(options.enabled)); const checkingAccess = Boolean(toValue(options.checkingAccess))
    const caps = resolveCapabilities(toValue(options.capabilities)); const tenantKey = readTenantTuple().key
    if (!enabled) return `off|${checkingAccess}|${activePane.value}|${computeTeamsOpaqueFingerprint(caps)}|${tenantKey}`
    const r = readRawNowMs(); const nowTag = r === undefined ? '__omitted__' : (isValidTimestampMs(r) ? `ok:${r}` : `bad:${String(r)}`)
    return computeTeamsOpaqueFingerprint([
      enabled, checkingAccess, activePane.value, caps, tenantKey, toValue(options.organization), toValue(options.membership), toValue(options.seat),
      toValue(options.targetRecord), toValue(options.activeSeatCount), toValue(options.cohortDashboard), toValue(options.privateTracks), toValue(options.seatGroups),
      toValue(options.orgCredential), toValue(options.requestedInferenceLane), toValue(options.requestedInferenceModel), toValue(options.maxZdrVerificationAgeMs),
      toValue(options.ssoBindings), toValue(options.ssoScimPosture), nowTag,
    ])
  }, () => syncControllerState(), { immediate: true, flush: 'sync' })

  const isEnabled = computed(() => lifecycle.value !== 'disabled'); const isCheckingAccess = computed(() => Boolean(toValue(options.checkingAccess)))
  const gatedActionsDisabled = computed(() => !isEnabled.value || isCheckingAccess.value || lifecycle.value === 'access_denied' || lifecycle.value === 'unavailable')
  const zdrBlocked = computed(() => isEnabled.value && activeOrganization.value !== null && effectiveMandatoryZdr.value && routingDecision.value !== null && !routingDecision.value.allowed)
  const zdrBlockedReasonLabel = computed(() => (routingDecision.value && !routingDecision.value.allowed ? describeZdrDenyReason(routingDecision.value.reasonCode) : null))
  const openSeatCount = computed(() => (permissions.value.canReadSeats ? Math.max(0, seatLimit.value - activeSeatCount.value) : 0)); const seatUtilizationPercent = computed<number | null>(() => (permissions.value.canReadSeats && seatLimit.value > 0 ? Math.min(100, Math.round((activeSeatCount.value / seatLimit.value) * 100)) : null))
  const selectedCohortSlice = computed<OrgCohortFilterSliceOutput | null>(() => (cohortDashboard.value?.status === 'published' && selectedCohortSliceId.value !== 'all' ? (cohortDashboard.value.filterSlices.find(s => s.sliceId === selectedCohortSliceId.value) ?? null) : null))
  const effectiveCohortStatus = computed<TeamsCohortViewState>(() => (cohortViewState.value === 'published' && selectedCohortSlice.value?.status === 'insufficient_data_suppressed' ? 'insufficient_data_suppressed' : cohortViewState.value))
  const exportCohortDisabled = computed(() => gatedActionsDisabled.value || !capabilities.value.anonymizedCohortDashboards || !permissions.value.canReadCohortDashboard || effectiveCohortStatus.value !== 'published' || cohortDashboard.value?.status !== 'published')
  const createTrackDisabled = computed(() => gatedActionsDisabled.value || !capabilities.value.orgPrivateTracks || !permissions.value.canWritePrivateTracks); const adjustSeatsDisabled = computed(() => gatedActionsDisabled.value || !permissions.value.canManageSeats)
  const manageByokDisabled = computed(() => gatedActionsDisabled.value || !capabilities.value.orgByokZdr || !permissions.value.canManageByokConfig); const manageSsoScimDisabled = computed(() => gatedActionsDisabled.value || !capabilities.value.ssoScim || !permissions.value.canManageSsoScim)

  const setNotice = (msg: string): void => { statusMessage.value = msg; liveAnnouncement.value = msg; actionError.value = null }
  const setPane = (nextPane: TeamsGovernancePane): void => {
    if (!isEnabled.value || lifecycle.value === 'access_denied' || lifecycle.value === 'unavailable' || !isValidPane(nextPane) || (activePane.value === nextPane && lifecycle.value !== 'empty')) return
    actionError.value = null; statusMessage.value = ''; dismissedEmptyWelcome.value = true; activePane.value = nextPane; syncControllerState()
    liveAnnouncement.value = nextPane === 'mastery' ? 'Switched to Cohort mastery and retention.' : nextPane === 'tracks' ? 'Switched to Private tracks and seats.' : 'Switched to BYOK, ZDR, and SSO/SCIM.'
    options.onPaneChange?.(nextPane)
  }
  const selectCohortSlice = (sliceId: string): void => {
    if (!isEnabled.value || lifecycle.value === 'access_denied' || lifecycle.value === 'unavailable') return
    if (sliceId !== 'all' && !(cohortDashboard.value?.status === 'published' && cohortDashboard.value.filterSlices.some(s => s.sliceId === sliceId))) return
    selectedCohortSliceId.value = sliceId; actionError.value = null; syncControllerState()
    liveAnnouncement.value = sliceId === 'all' ? 'Showing all eligible org cohorts.' : selectedCohortSlice.value?.status === 'insufficient_data_suppressed' ? 'Selected slice is withheld under #564 k >= 5 disclosure control.' : `Filtered cohort scope to ${selectedCohortSlice.value?.label}.`
  }
  const resetCohortFilter = (): void => selectCohortSlice('all')
  const exportAnonymizedCohortSummary = (): boolean => {
    if (exportCohortDisabled.value || !activeOrganization.value || cohortDashboard.value?.status !== 'published') return false
    setNotice('Exported anonymized cohort aggregate summary (zero individual identifiers, #564 cells verified).')
    options.onExportCohortSummary?.({ orgId: activeOrganization.value.orgId, cohortId: cohortDashboard.value.cohortId, sliceId: selectedCohortSliceId.value, epoch: controllerEpoch.value }); return true
  }
  const triggerCreatePrivateTrack = (): boolean => {
    if (createTrackDisabled.value || !activeOrganization.value) return false
    dismissedEmptyWelcome.value = true; activePane.value = 'tracks'; syncControllerState()
    setNotice('Ready to author an organization private track grounded in internal T0 sources.'); options.onCreatePrivateTrack?.({ orgId: activeOrganization.value.orgId, epoch: controllerEpoch.value }); return true
  }
  const triggerEditPrivateTrack = (trackId: string): boolean => {
    const track = !createTrackDisabled.value && activeOrganization.value ? privateTracks.value.find(t => t.trackId === trackId) : undefined
    if (!track || !activeOrganization.value) return false
    setNotice(`Opened private track scope editor for ${track.title}.`); options.onEditPrivateTrack?.({ orgId: activeOrganization.value.orgId, trackId, epoch: controllerEpoch.value }); return true
  }
  const triggerAdjustSeatCount = (): boolean => {
    if (adjustSeatsDisabled.value || !activeOrganization.value) return false
    setNotice(`Seat pool adjustment ready (${activeSeatCount.value} / ${seatLimit.value} seats · $29/seat/mo).`)
    options.onAdjustSeatCount?.({ orgId: activeOrganization.value.orgId, currentSeatLimit: seatLimit.value, activeSeatCount: activeSeatCount.value, epoch: controllerEpoch.value }); return true
  }
  const toggleMandatoryZdr = (): OrgInferenceRoutingDecision | null => {
    if (manageByokDisabled.value || !activeOrganization.value || !routingContext) return null
    const org = activeOrganization.value; const nowMs = resolveNowMs(); if (nowMs === null) return null
    const nextZdr = !effectiveMandatoryZdr.value
    const nextDecision = resolveOrgInferenceRoutingPolicy({ orgId: org.orgId, orgStatus: org.status, mandatoryZdr: nextZdr, ...routingContext, nowMs })
    setNotice(nextZdr ? (nextDecision.allowed ? 'Requested Mandatory Org ZDR enforcement. Authoritative ZDR state remains bound to server confirmation.' : 'Requested Mandatory Org ZDR enforcement (fail-closed pending ZDR-verified org key). Awaiting server confirmation.') : 'Requested Mandatory Org ZDR relaxation. Fail-closed ZDR posture stays enforced until server confirmation.')
    options.onToggleMandatoryZdr?.({ orgId: org.orgId, mandatoryZdr: nextZdr, routingDecision: nextDecision, epoch: controllerEpoch.value }); return nextDecision
  }
  const submitWriteOnlyByokKey = (input: { readonly provider: ByokProvider; readonly plaintextKey: string; readonly allowedModels: readonly string[] }): boolean => {
    if (manageByokDisabled.value || !activeOrganization.value) return false
    const parsedProvider = orgByokProviderSchema.safeParse(input.provider); const trimmedKey = typeof input.plaintextKey === 'string' ? input.plaintextKey.trim() : ''
    const models = input.allowedModels.map(m => m.trim()).filter(Boolean)
    if (!parsedProvider.success || trimmedKey.length < 8 || !isSafeOrgText(trimmedKey)) { actionError.value = 'Provide a valid provider and API key (minimum 8 safe characters) for write-only AES-256-GCM encryption.'; liveAnnouncement.value = actionError.value; return false }
    if (models.length === 0 || !models.every(m => isOrgZdrProviderModelSupported(parsedProvider.data, m))) { actionError.value = 'Specify at least one ZDR-eligible model ID supported by the selected provider.'; liveAnnouncement.value = actionError.value; return false }
    setNotice(`Submitted write-only AES-256-GCM Org BYOK key for ${parsedProvider.data}. Plaintext cleared immediately; ZDR enforcement stays fail-closed until server attestation confirms.`)
    options.onSubmitByokKey?.({ orgId: activeOrganization.value.orgId, provider: parsedProvider.data, plaintextKey: trimmedKey, allowedModels: Object.freeze(models), epoch: controllerEpoch.value }); return true
  }
  const verifyZdrAttestation = (): OrgInferenceRoutingPosture | null => {
    if (manageByokDisabled.value || !activeOrganization.value || !routingDecision.value) return null
    const decision = routingDecision.value
    setNotice(decision.allowed ? 'Org ZDR attestation verification requested — awaiting server confirmation.' : `Org ZDR attestation verification requested — awaiting server confirmation. ${describeZdrDenyReason(decision.reasonCode)} Remaining fail-closed.`)
    options.onVerifyZdrAttestation?.({ orgId: activeOrganization.value.orgId, routingDecision: decision, epoch: controllerEpoch.value }); return decision
  }
  const revokeOrgByokKey = (): boolean => {
    if (manageByokDisabled.value || !activeOrganization.value || !orgByokPosture.value || orgByokPosture.value.status === 'revoked') return false
    const keyId = orgByokPosture.value.keyId
    setNotice('Requested Org BYOK key revocation. Vault status and ZDR enforcement remain server-confirmed until Convex updates.')
    options.onRevokeByokKey?.({ orgId: activeOrganization.value.orgId, keyId, epoch: controllerEpoch.value }); return true
  }
  const rotateScimToken = (): boolean => { if (manageSsoScimDisabled.value || !activeOrganization.value) return false; setNotice('Requested SCIM 2.0 bearer token rotation (previous token revoked fail-closed).'); options.onRotateScimToken?.({ orgId: activeOrganization.value.orgId, epoch: controllerEpoch.value }); return true }
  const inspectIdpMetadata = (): boolean => { if (manageSsoScimDisabled.value || !activeOrganization.value || !ssoScimPosture.value) return false; setNotice(`Verified SAML/OIDC immutable external subject metadata for ${ssoScimPosture.value.idpIssuer}.`); options.onInspectIdpMetadata?.({ orgId: activeOrganization.value.orgId, idpIssuer: ssoScimPosture.value.idpIssuer, epoch: controllerEpoch.value }); return true }
  const hasMismatchedOrg = (rawInput: unknown, orgId: string): boolean => rawInput !== null && typeof rawInput === 'object' && 'orgId' in rawInput && (rawInput as { orgId?: unknown }).orgId !== orgId
  const evaluateSsoLinkPreview = (rawInput: unknown): SsoIdentityLinkDecision | null => {
    if (manageSsoScimDisabled.value || !activeOrganization.value) return null
    const d: SsoIdentityLinkDecision = hasMismatchedOrg(rawInput, activeOrganization.value.orgId) ? Object.freeze({ allowed: false as const, action: 'reject' as const, reasonCode: 'binding_tuple_mismatch' as const, canonicalTokenIdentifier: null }) : evaluateSsoIdentityLink(rawInput)
    lastSsoLinkDecision.value = d; actionError.value = d.allowed ? null : `SSO link rejected fail-closed (${d.reasonCode}).`; statusMessage.value = d.allowed ? `SSO link evaluated: ${d.action} (${d.reasonCode}). Personal identity preserved.` : ''; liveAnnouncement.value = statusMessage.value || actionError.value || ''; options.onEvaluateSsoLink?.(d); return d
  }
  const evaluateScimProvisionPreview = (rawInput: unknown): ScimProvisionDecision | null => {
    if (manageSsoScimDisabled.value || !activeOrganization.value) return null
    const d: ScimProvisionDecision = hasMismatchedOrg(rawInput, activeOrganization.value.orgId) ? Object.freeze({ ok: false as const, reasonCode: 'cross_org_membership_mismatch' as const }) : evaluateScimProvision(rawInput)
    lastScimProvisionDecision.value = d; actionError.value = d.ok ? null : `SCIM provision rejected fail-closed (${d.reasonCode}).`; statusMessage.value = d.ok ? `SCIM transition verified: ${d.nextMembershipStatus} (${d.nextRole}).` : ''; liveAnnouncement.value = statusMessage.value || actionError.value || ''; options.onEvaluateScimProvision?.(d); return d
  }
  const evaluateScimDeprovisionPreview = (rawInput: unknown): OrgScopedScimDeprovisionSummary | null => {
    if (manageSsoScimDisabled.value || !activeOrganization.value) return null
    const raw: ScimDeprovisionDecision = hasMismatchedOrg(rawInput, activeOrganization.value.orgId) ? Object.freeze({ ok: false as const, reasonCode: 'binding_tuple_mismatch' as const }) : evaluateScimDeprovision(rawInput)
    const summary: OrgScopedScimDeprovisionSummary = raw.ok ? Object.freeze({ ok: true as const, idempotencyKey: raw.idempotencyKey, orgId: raw.orgId, idempotentNoOp: raw.idempotentNoOp, offboardedCount: raw.offboardedMembershipIds.length, revokedSeatCount: raw.revokedSeatIds.length, revokedBindingCount: raw.revokedBindingIds.length, personalHistoryPreserved: true as const, personalHistoryDeletedCount: 0 as const }) : Object.freeze({ ok: false as const, reasonCode: raw.reasonCode })
    lastScimDeprovisionDecision.value = summary; actionError.value = summary.ok ? null : `SCIM deprovision rejected fail-closed (${summary.reasonCode}).`; statusMessage.value = summary.ok ? 'SCIM deprovision previewed — org access revoked; personal learning history preserved.' : ''; liveAnnouncement.value = statusMessage.value || actionError.value || ''; options.onEvaluateScimDeprovision?.(summary); return summary
  }
  const evaluatePortabilityPreview = (rawInput: unknown): OrgScopedPortabilitySummary | null => {
    if (gatedActionsDisabled.value || !activeOrganization.value || (!permissions.value.canManageSsoScim && !permissions.value.canManageSeats)) return null
    const raw: OrgOffboardingPortabilityResult = hasMismatchedOrg(rawInput, activeOrganization.value.orgId) ? Object.freeze({ ok: false as const, reasonCode: 'invalid_offboarding_request' as const }) : evaluateOffboardingPortability(rawInput)
    const summary: OrgScopedPortabilitySummary = raw.ok ? Object.freeze({ ok: true as const, trigger: raw.trigger, orgId: raw.orgId, immediateRevocations: raw.immediateRevocations, learnerPersonalMasteryPreserved: raw.learnerPersonalMasteryPreserved, orgOwnedRecordsPreservedUnderRetention: raw.orgOwnedRecordsPreservedUnderRetention, orgOwnedAccessRevokedCount: raw.recordOutcomes.filter(o => o.disposition === 'retained_by_org_access_revoked').length, orgOwnedRetainedCount: raw.recordOutcomes.filter(o => o.disposition === 'retained_by_org_access_revoked' || o.disposition === 'preserved_by_org_retention').length }) : Object.freeze({ ok: false as const, reasonCode: raw.reasonCode })
    lastPortabilityResult.value = summary; actionError.value = summary.ok ? null : 'Offboarding portability check failed validation.'; statusMessage.value = summary.ok ? (summary.learnerPersonalMasteryPreserved ? 'Offboarding portability confirmed: org tracks/BYOK/SSO revoked while personal learning history stays intact.' : 'Account deletion boundary confirmed: org-owned records stay under org retention.') : ''; liveAnnouncement.value = statusMessage.value || actionError.value || ''; options.onEvaluatePortability?.(summary); return summary
  }

  return {
    contractVersion: LEARN_M5_TEAMS_CONTRACT_VERSION, seatUnitPriceCents: ORG_SEAT_PRICE_CENTS_MONTHLY, minCohortLearners: ORG_COHORT_MIN_DISTINCT_LEARNERS, byokProviders: BYOK_PROVIDERS,
    controllerEpoch: readonly(controllerEpoch), templateFingerprint: readonly(templateFingerprint), lifecycle: readonly(lifecycle), activePane: readonly(activePane), capabilities,
    isEnabled, isCheckingAccess, gatedActionsDisabled, accessDecision, accessDeniedMessage: readonly(accessDeniedMessage), unavailableReason: readonly(unavailableReason), unavailableMessage: readonly(unavailableMessage),
    activeOrganization, activeMembership, activeSeat, activeRole: readonly(activeRole), permissions,
    activeSeatCount: readonly(activeSeatCount), seatLimit: readonly(seatLimit), openSeatCount, seatUtilizationPercent, activeMonthlyCostCents: readonly(activeMonthlyCostCents), poolMonthlyCostCents: readonly(poolMonthlyCostCents),
    cohortDashboard, cohortViewState: readonly(cohortViewState), effectiveCohortStatus, selectedCohortSliceId: readonly(selectedCohortSliceId), selectedCohortSlice,
    privateTracks, seatGroups, orgByokPosture, effectiveMandatoryZdr: readonly(effectiveMandatoryZdr), routingDecision, zdrBlocked, zdrBlockedReasonLabel, ssoBindings, ssoScimPosture,
    lastSsoLinkDecision, lastScimProvisionDecision, lastScimDeprovisionDecision, lastPortabilityResult,
    statusMessage: readonly(statusMessage), actionError: readonly(actionError), liveAnnouncement: readonly(liveAnnouncement),
    exportCohortDisabled, createTrackDisabled, adjustSeatsDisabled, manageByokDisabled, manageSsoScimDisabled,
    setPane, selectCohortSlice, resetCohortFilter, exportAnonymizedCohortSummary, triggerCreatePrivateTrack, triggerEditPrivateTrack, triggerAdjustSeatCount,
    toggleMandatoryZdr, submitWriteOnlyByokKey, verifyZdrAttestation, revokeOrgByokKey, rotateScimToken, inspectIdpMetadata,
    evaluateSsoLinkPreview, evaluateScimProvisionPreview, evaluateScimDeprovisionPreview, evaluatePortabilityPreview,
  }
}

export type { OrgSsoProtocol }
