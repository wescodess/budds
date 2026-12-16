import { z } from 'zod'
import { BYOK_PROVIDERS, type ByokProvider } from './learn-m3-byok-crypto'
import { M3_LEARN_STANDARD_20_FORBIDDEN_KEYS } from './learn-m3-harness-mcp'
import { LEARN_REPORT_MINIMUM_CONTRIBUTING_LEARNERS } from './learn-v2-measurement-report-policy'

/**
 * Milestone M5-03A — Pure Shared Teams & Academies B2B Governance, Disclosure
 * Control, Org ZDR, and SSO/SCIM Contracts (`learn-v2.m5-teams-academies.v1`).
 *
 * 100% module-load-pure TypeScript + Zod v4 with ZERO Convex (`convex/values`),
 * Nitro, Vue, DOM, Node-only, network, or `Math.random()` usage.
 */

// 1. Contract Version & Default-Off Capability Gate
export const LEARN_M5_TEAMS_CONTRACT_VERSION = 'learn-v2.m5-teams-academies.v1' as const

export const LEARN_M5_TEAMS_CAPABILITIES = Object.freeze({
  orgTenancy: false, orgPrivateTracks: false, anonymizedCohortDashboards: false, orgByokZdr: false, ssoScim: false,
} as const)

export type LearnM5TeamsCapabilityKey = keyof typeof LEARN_M5_TEAMS_CAPABILITIES
export const HAS_M5_TEAMS_CAPABILITIES = false as const

export function isLearnM5TeamsCapabilityEnabled(capability: LearnM5TeamsCapabilityKey): boolean {
  return Boolean(HAS_M5_TEAMS_CAPABILITIES && Object.prototype.hasOwnProperty.call(LEARN_M5_TEAMS_CAPABILITIES, capability) && LEARN_M5_TEAMS_CAPABILITIES[capability])
}

export function hasAnyLearnM5TeamsCapabilityEnabled(): boolean {
  return HAS_M5_TEAMS_CAPABILITIES && Object.values(LEARN_M5_TEAMS_CAPABILITIES).some(Boolean)
}

export const isLearnM5OrgTenancyEnabled = (): boolean => isLearnM5TeamsCapabilityEnabled('orgTenancy')
export const isLearnM5OrgPrivateTracksEnabled = (): boolean => isLearnM5TeamsCapabilityEnabled('orgPrivateTracks')
export const isLearnM5AnonymizedCohortDashboardsEnabled = (): boolean => isLearnM5TeamsCapabilityEnabled('anonymizedCohortDashboards')
export const isLearnM5OrgByokZdrEnabled = (): boolean => isLearnM5TeamsCapabilityEnabled('orgByokZdr')
export const isLearnM5SsoScimEnabled = (): boolean => isLearnM5TeamsCapabilityEnabled('ssoScim')

// 2. Domain Constants, Closed Enums & Pure Validation Primitives
export const ORG_SEAT_PRICE_CENTS_MONTHLY = 2900 as const
export const ORG_SEAT_BILLING_CURRENCY = 'USD' as const
export const ORG_SEAT_BILLING_INTERVAL = 'month' as const
export const ORG_MAX_SEAT_LIMIT = 100_000 as const

export const ORG_COHORT_MIN_DISTINCT_LEARNERS = 5 as const
export const ORG_COHORT_MEASUREMENT_POLICY_FLOOR = LEARN_REPORT_MINIMUM_CONTRIBUTING_LEARNERS

export const ORG_BYOK_ENVELOPE_PURPOSE = 'org_byok_v1' as const
export const ORG_ZDR_DEFAULT_MAX_VERIFICATION_AGE_MS = 30 * 24 * 60 * 60 * 1_000

export const ORG_ROLES = Object.freeze(['org_owner', 'org_admin', 'org_instructor', 'org_learner'] as const)
export type OrgRole = typeof ORG_ROLES[number]
export const ORG_STATUSES = Object.freeze(['active', 'suspended', 'archived'] as const)
export type OrgStatus = typeof ORG_STATUSES[number]
export const ORG_MEMBERSHIP_STATUSES = Object.freeze(['active', 'invited', 'suspended', 'offboarded', 'revoked'] as const)
export type OrgMembershipStatus = typeof ORG_MEMBERSHIP_STATUSES[number]
export const ORG_SEAT_STATUSES = Object.freeze(['active', 'revoked', 'expired', 'unassigned'] as const)
export type OrgSeatStatus = typeof ORG_SEAT_STATUSES[number]
export const ORG_RECORD_OWNERSHIP_CLASSES = Object.freeze(['personal_portable', 'org_owned_instructional', 'org_owned_admin'] as const)
export type OrgRecordOwnershipClass = typeof ORG_RECORD_OWNERSHIP_CLASSES[number]
export const ORG_RESOURCE_SCOPES = Object.freeze([
  'org_private_track', 'org_cohort_dashboard', 'org_byok_config', 'org_billing_seats', 'org_sso_scim', 'org_membership_directory',
] as const)
export type OrgResourceScope = typeof ORG_RESOURCE_SCOPES[number]
export const ORG_ACCESS_ACTIONS = Object.freeze(['read', 'write', 'manage', 'use_inference'] as const)
export type OrgAccessAction = typeof ORG_ACCESS_ACTIONS[number]
export const ORG_BYOK_CREDENTIAL_STATUSES = Object.freeze(['active', 'rotated', 'revoked'] as const)
export type OrgByokCredentialStatus = typeof ORG_BYOK_CREDENTIAL_STATUSES[number]
export const ORG_INFERENCE_LANES = Object.freeze([
  'org_byok', 'personal_byok', 'open_weight_default', 'hosted_budds', 'budds_bridge', 'remote_mcp',
] as const)
export type OrgInferenceLane = typeof ORG_INFERENCE_LANES[number]
export const ORG_SSO_PROTOCOLS = Object.freeze(['oidc', 'saml2'] as const)
export type OrgSsoProtocol = typeof ORG_SSO_PROTOCOLS[number]
export const ORG_SSO_BINDING_STATUSES = Object.freeze(['active', 'revoked'] as const)
export type OrgSsoBindingStatus = typeof ORG_SSO_BINDING_STATUSES[number]
export const ORG_SCIM_TRANSITION_TYPES = Object.freeze(['provision', 'update_role', 'suspend', 'deprovision'] as const)
export type OrgScimTransitionType = typeof ORG_SCIM_TRANSITION_TYPES[number]
export const ORG_COHORT_PARTITION_RELATIONS = Object.freeze(['disjoint_of_published_population', 'disjoint_of_declared_parent', 'independent_overlap'] as const)
export type OrgCohortPartitionRelation = typeof ORG_COHORT_PARTITION_RELATIONS[number]

const ORG_ID_RE = /^[a-z0-9][a-z0-9._:-]{1,63}$/u
const ORG_SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u
const STABLE_ENTITY_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{1,127}$/u
const TOKEN_IDENTIFIER_RE = /^[!-~]{3,256}$/u
const EXTERNAL_SUBJECT_RE = /^[!-~]{1,256}$/u
const MODEL_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._/:@-]{1,127}$/u
const OPENROUTER_ZDR_MODEL_RE = /^(?!openrouter\/)[a-z0-9][a-z0-9._-]{0,63}\/(?!auto$)[a-z0-9][a-z0-9._-]{0,127}$/iu
const OPENAI_ZDR_MODEL_RE = /^(?:gpt-|o[134](?:-|$)|chatgpt-)[A-Za-z0-9._-]+$/u
const ANTHROPIC_ZDR_MODEL_RE = /^claude-[A-Za-z0-9._-]+$/u
const GEMINI_ZDR_MODEL_RE = /^gemini-[A-Za-z0-9._-]+$/u
const SIMPLE_EMAIL_RE = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/u
const DOMAIN_RE = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/u
const IDP_ISSUER_RE = /^(?:https:\/\/[A-Za-z0-9.-]+(?::\d{1,5})?(?:\/[!-~]*)?|urn:[A-Za-z0-9][A-Za-z0-9-]{0,31}:[!-~]+)$/u
const UNSAFE_URI_SCHEME_RE = /\b(?:javascript|vbscript|data):/iu
const COHORT_LABEL_URI_SCHEME_RE = /(?:[a-z][a-z0-9+.-]{1,15}:\/\/|\b(?:https?|mailto|ftp|ftps|tel|sms|data|file|javascript|vbscript|ws|wss|urn|ssh|sftp|ldap|ldaps)\s*:|\bwww\.[a-z0-9-]+(?:\.[a-z]{2,}))/iu
const COHORT_LABEL_IPV4_RE = /\b(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)\b/u
const COHORT_LABEL_IPV6_COMPRESSED_RE = /(?:^|[^\w])(?:[0-9a-f]{1,4}(?::[0-9a-f]{1,4})*)?::(?:[0-9a-f]{1,4}(?::[0-9a-f]{1,4})*)?(?=$|[^\w])/iu
const COHORT_LABEL_IPV6_FULL_RE = /\b(?:[0-9a-f]{1,4}:){3,7}[0-9a-f]{1,4}\b/iu
const COHORT_LABEL_UUID_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/iu
const COHORT_LABEL_LEARNER_TOKEN_RE = /\b(?:learner|user|member|student|subj|subject|principal|tok|token|uid|usr|acct)[_:-][A-Za-z0-9._-]{1,}\b/iu
const OPAQUE_DASHBOARD_KEY_RE = /^(?:cohort|slice|track|part)-[0-9]{2,12}$/u

function hasControlOrFormatChar(value: string): boolean {
  if (/\p{Cf}/u.test(value)) return true
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i)
    if (code <= 0x1f || code === 0x7f) return true
  }
  return false
}

export function isSafeOrgText(value: string): boolean {
  return typeof value === 'string' && !hasControlOrFormatChar(value) && !value.includes('<') && !value.includes('>') && !UNSAFE_URI_SCHEME_RE.test(value)
}

export function isSafeAnonymizedCohortLabel(value: string): boolean {
  if (!isSafeOrgText(value) || value.includes('@') || value.includes('|')) return false
  return !COHORT_LABEL_URI_SCHEME_RE.test(value) && !COHORT_LABEL_IPV4_RE.test(value) && !COHORT_LABEL_IPV6_COMPRESSED_RE.test(value)
    && !COHORT_LABEL_IPV6_FULL_RE.test(value) && !COHORT_LABEL_UUID_RE.test(value) && !COHORT_LABEL_LEARNER_TOKEN_RE.test(value)
}

export const isSafeOpaqueDashboardKey = (value: string): boolean => typeof value === 'string' && OPAQUE_DASHBOARD_KEY_RE.test(value)

const safeDisplayTextSchema = (min: number, max: number) => z.string().refine(isSafeOrgText, 'Unsafe text').refine(v => v === v.trim(), 'Text must be trimmed').refine(v => v.length >= min && v.length <= max, `Text length must be ${min}..${max}`)
const safeAnonymizedCohortLabelSchema = (min: number, max: number) => safeDisplayTextSchema(min, max).refine(isSafeAnonymizedCohortLabel, 'Cohort label must not contain PII, URIs, IPs, or learner tokens')
const addIssue = (ctx: z.RefinementCtx, path: (string | number)[], message: string): void => { ctx.addIssue({ code: 'custom', path, message }) }

const timestampMsSchema = z.number().refine(Number.isSafeInteger, 'Safe integer required').refine(v => v >= 1, 'Timestamp >= 1')
const nonNegSafeIntSchema = z.number().refine(Number.isSafeInteger, 'Safe integer required').refine(v => v >= 0, 'Count >= 0')
const percentSchema = z.number().refine(Number.isFinite, 'Finite number required').refine(v => v >= 0 && v <= 100, 'Percentage 0..100')

export const orgIdSchema = z.string().regex(ORG_ID_RE, 'Invalid orgId').refine(isSafeOrgText, 'Unsafe orgId')
export const orgSlugSchema = z.string().min(2).max(64).regex(ORG_SLUG_RE, 'Invalid orgSlug')
export const stableEntityIdSchema = z.string().regex(STABLE_ENTITY_ID_RE, 'Invalid entity ID').refine(isSafeOrgText, 'Unsafe ID')
export const opaqueDashboardKeySchema = z.string().refine(isSafeOpaqueDashboardKey, 'Invalid opaque dashboard key')
export const dashboardCohortKeySchema = z.string().regex(/^cohort-[0-9]{2,12}$/u, 'cohortId must use generated opaque cohort-<digits> key')
export const dashboardSliceKeySchema = z.string().regex(/^slice-[0-9]{2,12}$/u, 'sliceId must use generated opaque slice-<digits> key')
export const dashboardTrackKeySchema = z.string().regex(/^track-[0-9]{2,12}$/u, 'trackId must use generated opaque track-<digits> key')
export const dashboardPartitionKeySchema = z.string().regex(/^part-[0-9]{2,12}$/u, 'partitionId must use generated opaque part-<digits> key')
export const tokenIdentifierSchema = z.string().regex(TOKEN_IDENTIFIER_RE, 'Invalid tokenIdentifier').refine(isSafeOrgText, 'Unsafe tokenIdentifier')
export const externalSubjectSchema = z.string().regex(EXTERNAL_SUBJECT_RE, 'Invalid externalSubject').refine(isSafeOrgText, 'Unsafe externalSubject')
export const idpIssuerSchema = z.string().min(4).max(256).regex(IDP_ISSUER_RE, 'Invalid idpIssuer').refine(isSafeOrgText, 'Unsafe idpIssuer')
export const tenantDomainSchema = z.string().max(253).regex(DOMAIN_RE, 'Invalid normalized tenant domain')
export const modelIdSchema = z.string().regex(MODEL_ID_RE, 'Invalid modelId').refine(isSafeOrgText, 'Unsafe modelId')

export const orgRoleSchema = z.enum(ORG_ROLES)
export const orgStatusSchema = z.enum(ORG_STATUSES)
export const orgMembershipStatusSchema = z.enum(ORG_MEMBERSHIP_STATUSES)
export const orgSeatStatusSchema = z.enum(ORG_SEAT_STATUSES)
export const orgRecordOwnershipClassSchema = z.enum(ORG_RECORD_OWNERSHIP_CLASSES)
export const orgResourceScopeSchema = z.enum(ORG_RESOURCE_SCOPES)
export const orgAccessActionSchema = z.enum(ORG_ACCESS_ACTIONS)
export const orgByokProviderSchema = z.enum(BYOK_PROVIDERS)
export const orgByokCredentialStatusSchema = z.enum(ORG_BYOK_CREDENTIAL_STATUSES)
export const orgInferenceLaneSchema = z.enum(ORG_INFERENCE_LANES)
export const orgSsoProtocolSchema = z.enum(ORG_SSO_PROTOCOLS)
export const orgSsoBindingStatusSchema = z.enum(ORG_SSO_BINDING_STATUSES)
export const orgScimTransitionTypeSchema = z.enum(ORG_SCIM_TRANSITION_TYPES)
export const orgCohortPartitionRelationSchema = z.enum(ORG_COHORT_PARTITION_RELATIONS)

// 3. Tenant Isolation, Seats ($29/seat/mo) & Offboarding Portability
const ADMIN_ROLES = Object.freeze(['org_owner', 'org_admin'] as const)
const STAFF_ROLES = Object.freeze(['org_owner', 'org_admin', 'org_instructor'] as const)

export const ORG_ROLE_PERMISSIONS: Readonly<
  Record<OrgResourceScope, Readonly<Partial<Record<OrgAccessAction, readonly OrgRole[]>>>>
> = Object.freeze({
  org_private_track: Object.freeze({ read: ORG_ROLES, write: STAFF_ROLES, manage: ADMIN_ROLES }),
  org_cohort_dashboard: Object.freeze({ read: STAFF_ROLES, manage: ADMIN_ROLES }),
  org_byok_config: Object.freeze({ use_inference: ORG_ROLES, read: ADMIN_ROLES, write: ADMIN_ROLES, manage: ADMIN_ROLES }),
  org_billing_seats: Object.freeze({ read: ADMIN_ROLES, write: ADMIN_ROLES, manage: ADMIN_ROLES }),
  org_sso_scim: Object.freeze({ read: ADMIN_ROLES, write: ADMIN_ROLES, manage: ADMIN_ROLES }),
  org_membership_directory: Object.freeze({ read: STAFF_ROLES, write: ADMIN_ROLES, manage: ADMIN_ROLES }),
})

export const orgRecordSchema = z.object({
  orgId: orgIdSchema, slug: orgSlugSchema, displayName: safeDisplayTextSchema(2, 120), status: orgStatusSchema,
  allowedTenantDomains: z.array(tenantDomainSchema).min(1).max(32), seatLimit: z.number().int().min(1).max(ORG_MAX_SEAT_LIMIT),
  seatUnitPriceCents: z.literal(ORG_SEAT_PRICE_CENTS_MONTHLY), billingCurrency: z.literal(ORG_SEAT_BILLING_CURRENCY),
  mandatoryZdr: z.boolean(), createdAtMs: timestampMsSchema, updatedAtMs: timestampMsSchema,
}).strict().superRefine((d, ctx) => { if (d.updatedAtMs < d.createdAtMs) addIssue(ctx, ['updatedAtMs'], 'updatedAtMs must be >= createdAtMs') })
export type OrgRecord = z.infer<typeof orgRecordSchema>

export const orgMembershipSchema = z.object({
  membershipId: stableEntityIdSchema, orgId: orgIdSchema, tokenIdentifier: tokenIdentifierSchema,
  role: orgRoleSchema, status: orgMembershipStatusSchema, seatId: stableEntityIdSchema.nullable(),
  assignedAtMs: timestampMsSchema, offboardedAtMs: timestampMsSchema.nullable().optional(), revokedAtMs: timestampMsSchema.nullable().optional(),
}).strict().superRefine((d, ctx) => {
  if (d.status === 'offboarded' && d.offboardedAtMs == null) addIssue(ctx, ['offboardedAtMs'], 'offboarded requires offboardedAtMs')
  if (d.status === 'revoked' && d.revokedAtMs == null) addIssue(ctx, ['revokedAtMs'], 'revoked requires revokedAtMs')
  if ((d.status === 'offboarded' || d.status === 'revoked') && d.seatId !== null) addIssue(ctx, ['seatId'], 'offboarded/revoked membership must have seatId === null')
  if (d.status === 'active' && (d.offboardedAtMs != null || d.revokedAtMs != null)) addIssue(ctx, ['status'], 'active membership cannot have offboardedAtMs/revokedAtMs')
})
export type OrgMembership = z.infer<typeof orgMembershipSchema>

export const orgSeatAllocationSchema = z.object({
  seatId: stableEntityIdSchema, orgId: orgIdSchema, assignedTokenIdentifier: tokenIdentifierSchema.nullable(),
  status: orgSeatStatusSchema, unitPriceCents: z.literal(ORG_SEAT_PRICE_CENTS_MONTHLY),
  billingInterval: z.literal(ORG_SEAT_BILLING_INTERVAL), billingCurrency: z.literal(ORG_SEAT_BILLING_CURRENCY),
  allocatedAtMs: timestampMsSchema, expiresAtMs: timestampMsSchema.nullable(), revokedAtMs: timestampMsSchema.nullable().optional(),
}).strict().superRefine((d, ctx) => {
  if (d.status === 'active' && d.assignedTokenIdentifier === null) addIssue(ctx, ['assignedTokenIdentifier'], 'active seat requires principal')
  if (d.status === 'active' && d.revokedAtMs != null) addIssue(ctx, ['revokedAtMs'], 'active seat cannot have revokedAtMs')
  if (d.status === 'unassigned' && d.assignedTokenIdentifier !== null) addIssue(ctx, ['assignedTokenIdentifier'], 'unassigned seat must be null')
  if (d.status === 'revoked' && d.revokedAtMs == null) addIssue(ctx, ['revokedAtMs'], 'revoked seat requires revokedAtMs')
})
export type OrgSeatAllocation = z.infer<typeof orgSeatAllocationSchema>

export const orgTargetRecordSchema = z.object({
  recordId: stableEntityIdSchema, orgId: orgIdSchema,
  ownershipClass: orgRecordOwnershipClassSchema, resourceScope: orgResourceScopeSchema,
}).strict()
export type OrgTargetRecord = z.infer<typeof orgTargetRecordSchema>

export const orgTenantAccessInputSchema = z.object({
  authenticatedTokenIdentifier: tokenIdentifierSchema, requestedOrgId: orgIdSchema, action: orgAccessActionSchema,
  organization: orgRecordSchema, membership: orgMembershipSchema.nullable(), seat: orgSeatAllocationSchema.nullable(),
  targetRecord: orgTargetRecordSchema, nowMs: timestampMsSchema, requiredRoles: z.array(orgRoleSchema).min(1).max(4).optional(),
}).strict()
export type OrgTenantAccessInput = z.infer<typeof orgTenantAccessInputSchema>

export type OrgTenantAccessDenyReason =
  | 'invalid_access_request' | 'cross_org_mismatch' | 'org_inactive' | 'cross_org_target_mismatch'
  | 'personal_record_isolated' | 'membership_missing' | 'cross_org_membership_mismatch' | 'principal_mismatch'
  | 'membership_offboarded' | 'membership_revoked' | 'membership_inactive' | 'role_not_permitted'
  | 'seat_missing' | 'seat_cross_org_mismatch' | 'seat_principal_mismatch' | 'seat_revoked' | 'seat_expired' | 'seat_inactive'

export type OrgTenantAccessDecision =
  | {
    readonly allowed: true, readonly reasonCode: 'allowed', readonly orgId: string, readonly role: OrgRole
    readonly seatId: string, readonly ownershipClass: Exclude<OrgRecordOwnershipClass, 'personal_portable'>
  }
  | { readonly allowed: false, readonly reasonCode: OrgTenantAccessDenyReason, readonly orgId: string | null, readonly role: null, readonly seatId: null }

export function computeOrgMonthlySeatCostCents(activeSeatCount: number): number {
  if (!Number.isSafeInteger(activeSeatCount) || activeSeatCount < 0 || activeSeatCount > ORG_MAX_SEAT_LIMIT) {
    throw new RangeError(`activeSeatCount must be a safe integer between 0 and ${ORG_MAX_SEAT_LIMIT}`)
  }
  return activeSeatCount * ORG_SEAT_PRICE_CENTS_MONTHLY
}

function denyTenantAccess(reasonCode: OrgTenantAccessDenyReason, orgId: string | null = null): OrgTenantAccessDecision {
  return Object.freeze({ allowed: false as const, reasonCode, orgId, role: null, seatId: null })
}

/**
 * Resolves tenant access strictly from authenticated `tokenIdentifier`, active
 * `orgId` match on BOTH membership AND target record (plus organization & seat),
 * active membership, permitted role, and valid non-expired seat. Fails closed on
 * cross-org mismatch, caller-supplied extra keys, personal records, or revoked seats.
 */
export function evaluateOrgTenantAccess(rawInput: unknown): OrgTenantAccessDecision {
  const parsed = orgTenantAccessInputSchema.safeParse(rawInput)
  if (!parsed.success) return denyTenantAccess('invalid_access_request')

  const {
    authenticatedTokenIdentifier, requestedOrgId, action, organization, membership, seat, targetRecord, nowMs, requiredRoles,
  } = parsed.data

  if (organization.orgId !== requestedOrgId) return denyTenantAccess('cross_org_mismatch', requestedOrgId)
  if (organization.status !== 'active') return denyTenantAccess('org_inactive', requestedOrgId)
  if (targetRecord.orgId !== requestedOrgId) return denyTenantAccess('cross_org_target_mismatch', requestedOrgId)
  if (targetRecord.ownershipClass === 'personal_portable') return denyTenantAccess('personal_record_isolated', requestedOrgId)
  if (membership === null) return denyTenantAccess('membership_missing', requestedOrgId)
  if (membership.orgId !== requestedOrgId) return denyTenantAccess('cross_org_membership_mismatch', requestedOrgId)
  if (membership.tokenIdentifier !== authenticatedTokenIdentifier) return denyTenantAccess('principal_mismatch', requestedOrgId)
  if (membership.status !== 'active') {
    const r: OrgTenantAccessDenyReason = membership.status === 'offboarded' ? 'membership_offboarded' : membership.status === 'revoked' ? 'membership_revoked' : 'membership_inactive'
    return denyTenantAccess(r, requestedOrgId)
  }

  const permitted = ORG_ROLE_PERMISSIONS[targetRecord.resourceScope][action] ?? []
  if (!permitted.includes(membership.role) || (requiredRoles !== undefined && !requiredRoles.includes(membership.role))) return denyTenantAccess('role_not_permitted', requestedOrgId)

  if (seat === null || membership.seatId === null || seat.seatId !== membership.seatId) return denyTenantAccess('seat_missing', requestedOrgId)
  if (seat.orgId !== requestedOrgId) return denyTenantAccess('seat_cross_org_mismatch', requestedOrgId)
  if (seat.assignedTokenIdentifier !== authenticatedTokenIdentifier) return denyTenantAccess('seat_principal_mismatch', requestedOrgId)
  if (seat.status !== 'active') {
    const r: OrgTenantAccessDenyReason = seat.status === 'revoked' ? 'seat_revoked' : seat.status === 'expired' ? 'seat_expired' : 'seat_inactive'
    return denyTenantAccess(r, requestedOrgId)
  }
  if (seat.expiresAtMs != null && seat.expiresAtMs <= nowMs) return denyTenantAccess('seat_expired', requestedOrgId)

  return Object.freeze({
    allowed: true as const, reasonCode: 'allowed' as const, orgId: requestedOrgId,
    role: membership.role, seatId: seat.seatId, ownershipClass: targetRecord.ownershipClass,
  })
}

export const orgOffboardingRecordSchema = z.object({
  recordId: stableEntityIdSchema, ownershipClass: orgRecordOwnershipClassSchema,
  ownerOrgId: orgIdSchema.nullable(), ownerTokenIdentifier: tokenIdentifierSchema.nullable(),
}).strict().superRefine((d, ctx) => {
  if (d.ownershipClass === 'personal_portable' && d.ownerTokenIdentifier === null) addIssue(ctx, ['ownerTokenIdentifier'], 'ownerTokenIdentifier required')
  if (d.ownershipClass !== 'personal_portable' && d.ownerOrgId === null) addIssue(ctx, ['ownerOrgId'], 'ownerOrgId required')
})
export type OrgOffboardingRecord = z.infer<typeof orgOffboardingRecordSchema>

export const orgOffboardingPortabilityInputSchema = z.object({
  trigger: z.enum(['org_member_offboarded', 'personal_account_deleted']),
  orgId: orgIdSchema, memberTokenIdentifier: tokenIdentifierSchema, records: z.array(orgOffboardingRecordSchema).max(256),
}).strict()
export type OrgOffboardingPortabilityInput = z.infer<typeof orgOffboardingPortabilityInputSchema>

export type OrgRecordPortabilityDisposition =
  | 'preserved_for_learner' | 'retained_by_org_access_revoked' | 'deleted_with_personal_account'
  | 'preserved_by_org_retention' | 'unaffected_other_org' | 'unaffected_other_learner'

export interface OrgOffboardingRecordOutcome {
  readonly recordId: string, readonly ownershipClass: OrgRecordOwnershipClass
  readonly disposition: OrgRecordPortabilityDisposition, readonly learnerRetainsAccess: boolean, readonly orgRetainsRecord: boolean
}

export type OrgOffboardingPortabilityResult =
  | {
    readonly ok: true, readonly trigger: 'org_member_offboarded' | 'personal_account_deleted', readonly orgId: string
    readonly immediateRevocations: Readonly<{
      orgPrivateTracks: 'revoked', orgCohortDashboards: 'revoked', orgByokZdr: 'revoked'
      orgSsoBinding: 'revoked', seatAllocation: 'revoked'
    }>
    readonly learnerPersonalMasteryPreserved: boolean, readonly orgOwnedRecordsPreservedUnderRetention: boolean
    readonly recordOutcomes: readonly OrgOffboardingRecordOutcome[]
  }
  | { readonly ok: false, readonly reasonCode: 'invalid_offboarding_request' }

export function evaluateOffboardingPortability(rawInput: unknown): OrgOffboardingPortabilityResult {
  const parsed = orgOffboardingPortabilityInputSchema.safeParse(rawInput)
  if (!parsed.success) return Object.freeze({ ok: false as const, reasonCode: 'invalid_offboarding_request' as const })

  const { trigger, orgId, memberTokenIdentifier, records } = parsed.data
  const recordOutcomes: OrgOffboardingRecordOutcome[] = records.map((record) => {
    if (record.ownershipClass === 'personal_portable') {
      if (record.ownerTokenIdentifier !== memberTokenIdentifier) return Object.freeze({ recordId: record.recordId, ownershipClass: record.ownershipClass, disposition: 'unaffected_other_learner' as const, learnerRetainsAccess: false, orgRetainsRecord: false })
      const preserved = trigger === 'org_member_offboarded'
      return Object.freeze({ recordId: record.recordId, ownershipClass: record.ownershipClass, disposition: preserved ? 'preserved_for_learner' as const : 'deleted_with_personal_account' as const, learnerRetainsAccess: preserved, orgRetainsRecord: false })
    }
    if (record.ownerOrgId !== orgId) return Object.freeze({ recordId: record.recordId, ownershipClass: record.ownershipClass, disposition: 'unaffected_other_org' as const, learnerRetainsAccess: false, orgRetainsRecord: true })
    return Object.freeze({ recordId: record.recordId, ownershipClass: record.ownershipClass, disposition: trigger === 'org_member_offboarded' ? 'retained_by_org_access_revoked' as const : 'preserved_by_org_retention' as const, learnerRetainsAccess: false, orgRetainsRecord: true })
  })

  return Object.freeze({
    ok: true as const, trigger, orgId,
    immediateRevocations: Object.freeze({ orgPrivateTracks: 'revoked' as const, orgCohortDashboards: 'revoked' as const, orgByokZdr: 'revoked' as const, orgSsoBinding: 'revoked' as const, seatAllocation: 'revoked' as const }),
    learnerPersonalMasteryPreserved: trigger === 'org_member_offboarded', orgOwnedRecordsPreservedUnderRetention: true, recordOutcomes: Object.freeze(recordOutcomes),
  })
}

// 4. Anonymized Cohort Mastery & Retention Dashboard (#564 Disclosure Control & Learn #20 Isolation)
export const ORG_COHORT_FORBIDDEN_INDIVIDUAL_KEYS = Object.freeze([
  'learnerName', 'fullName', 'displayName', 'email', 'userEmail', 'tokenIdentifier', 'learnerId', 'userId',
  'subjectId', 'externalSubject', 'learners', 'participants', 'members', 'rows', 'learnerRows', 'individualScores', 'perLearner',
] as const)
export const ORG_COHORT_FORBIDDEN_LEARN20_KEYS = Object.freeze([
  ...new Set([...M3_LEARN_STANDARD_20_FORBIDDEN_KEYS, 'expectedAnswers', 'heldOutPrompts', 'referenceSolution', 'rubricVersion', 'scorerVersion', 'gradingRubric', 'solutionKey']),
] as const)

const FORBIDDEN_INDIVIDUAL_KEY_SET: ReadonlySet<string> = new Set(ORG_COHORT_FORBIDDEN_INDIVIDUAL_KEYS.map(k => k.toLowerCase()))
const FORBIDDEN_LEARN20_KEY_SET: ReadonlySet<string> = new Set(ORG_COHORT_FORBIDDEN_LEARN20_KEYS.map(k => k.toLowerCase()))

function containsNormalizedForbiddenKey(payload: unknown, forbiddenSet: ReadonlySet<string>, maxDepth = 16): boolean {
  const ancestors = new WeakSet<object>()
  function walk(node: unknown, depth: number): boolean {
    if (depth > maxDepth) return true
    if (node === null || typeof node !== 'object') return false
    if (ancestors.has(node)) return true
    ancestors.add(node)
    try {
      if (Array.isArray(node)) return node.some(item => walk(item, depth + 1))
      for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
        const normalized = key.replace(/\p{Cf}/gu, '').replace(/[_\-.:\s]/gu, '').toLowerCase()
        if (forbiddenSet.has(normalized) || walk(value, depth + 1)) return true
      }
      return false
    }
    finally { ancestors.delete(node) }
  }
  return walk(payload, 0)
}

export function containsIndividualLearnerKeys(payload: unknown, maxDepth = 16): boolean { return containsNormalizedForbiddenKey(payload, FORBIDDEN_INDIVIDUAL_KEY_SET, maxDepth) }
export function containsLearn20ForbiddenKeys(payload: unknown, maxDepth = 16): boolean { return containsNormalizedForbiddenKey(payload, FORBIDDEN_LEARN20_KEY_SET, maxDepth) }

export const orgCohortPopulationMetricsSchema = z.object({
  distinctLearnerCount: nonNegSafeIntSchema, masteryRatePercent: percentSchema,
  retention30dRatePercent: percentSchema.nullable(), activeWeeklyRatePercent: percentSchema,
  medianSessionsCompleted: z.number().refine(Number.isFinite, 'Finite required').refine(v => v >= 0, 'Must be >= 0'),
}).strict()
export type OrgCohortPopulationMetrics = z.infer<typeof orgCohortPopulationMetricsSchema>

const requireDeclaredParentIfNeeded = (d: { partitionRelation: OrgCohortPartitionRelation, parentDistinctLearnerCount?: number }, ctx: z.RefinementCtx) => {
  if (d.partitionRelation === 'disjoint_of_declared_parent' && d.parentDistinctLearnerCount === undefined) addIssue(ctx, ['parentDistinctLearnerCount'], 'disjoint_of_declared_parent requires parentDistinctLearnerCount')
}

export const orgCohortFilterSliceInputSchema = z.object({
  sliceId: dashboardSliceKeySchema, label: safeAnonymizedCohortLabelSchema(1, 96), partitionId: dashboardPartitionKeySchema,
  partitionRelation: orgCohortPartitionRelationSchema, distinctLearnerCount: nonNegSafeIntSchema, masteryRatePercent: percentSchema,
  retention30dRatePercent: percentSchema.nullable(), activeWeeklyRatePercent: percentSchema, parentDistinctLearnerCount: nonNegSafeIntSchema.optional(),
}).strict().superRefine(requireDeclaredParentIfNeeded)
export type OrgCohortFilterSliceInput = z.infer<typeof orgCohortFilterSliceInputSchema>

export const orgCohortTrackCellInputSchema = z.object({
  trackId: dashboardTrackKeySchema, trackTitle: safeAnonymizedCohortLabelSchema(1, 120), partitionId: dashboardPartitionKeySchema,
  partitionRelation: orgCohortPartitionRelationSchema, distinctLearnerCount: nonNegSafeIntSchema, masteryRatePercent: percentSchema,
  retention30dRatePercent: percentSchema.nullable(), completionRatePercent: percentSchema, parentDistinctLearnerCount: nonNegSafeIntSchema.optional(),
}).strict().superRefine(requireDeclaredParentIfNeeded)
export type OrgCohortTrackCellInput = z.infer<typeof orgCohortTrackCellInputSchema>

export const orgCohortDashboardInputSchema = z.object({
  orgId: orgIdSchema, cohortId: dashboardCohortKeySchema, formalMultiViewerDisclosureApproved: z.boolean(),
  cohortTotalDistinctLearners: nonNegSafeIntSchema, publishedPopulation: orgCohortPopulationMetricsSchema,
  approvedFilterSliceLabels: z.record(dashboardSliceKeySchema, safeAnonymizedCohortLabelSchema(1, 96)).refine(r => Object.keys(r).length <= 64, 'Too many approvedFilterSliceLabels'),
  approvedTrackTitles: z.record(dashboardTrackKeySchema, safeAnonymizedCohortLabelSchema(1, 120)).refine(r => Object.keys(r).length <= 128, 'Too many approvedTrackTitles'),
  filterSlices: z.array(orgCohortFilterSliceInputSchema).max(32), trackCells: z.array(orgCohortTrackCellInputSchema).max(64),
}).strict().superRefine((d, ctx) => {
  const seenSlices = new Set<string>()
  const seenTracks = new Set<string>()
  d.filterSlices.forEach((s, i) => { if (seenSlices.has(s.sliceId)) addIssue(ctx, ['filterSlices', i, 'sliceId'], `Duplicate sliceId "${s.sliceId}"`); seenSlices.add(s.sliceId) })
  d.trackCells.forEach((c, i) => { if (seenTracks.has(c.trackId)) addIssue(ctx, ['trackCells', i, 'trackId'], `Duplicate trackId "${c.trackId}"`); seenTracks.add(c.trackId) })
})
export type OrgCohortDashboardInput = z.infer<typeof orgCohortDashboardInputSchema>

const suppressedSliceKeySchema = z.string().regex(/^slice-suppressed-[1-9][0-9]*$/u, 'Suppressed sliceId must be opaque positional key')
const suppressedTrackKeySchema = z.string().regex(/^track-suppressed-[1-9][0-9]*$/u, 'Suppressed trackId must be opaque positional key')

export const orgCohortFilterSliceOutputSchema = z.discriminatedUnion('status', [
  z.object({ sliceId: dashboardSliceKeySchema, label: safeAnonymizedCohortLabelSchema(1, 96), status: z.literal('published'), distinctLearnerCount: z.number().int().min(ORG_COHORT_MIN_DISTINCT_LEARNERS), masteryRatePercent: percentSchema, retention30dRatePercent: percentSchema.nullable(), activeWeeklyRatePercent: percentSchema }).strict(),
  z.object({ sliceId: suppressedSliceKeySchema, status: z.literal('insufficient_data_suppressed') }).strict(),
])
export type OrgCohortFilterSliceOutput = z.infer<typeof orgCohortFilterSliceOutputSchema>

export const orgCohortTrackCellOutputSchema = z.discriminatedUnion('status', [
  z.object({ trackId: dashboardTrackKeySchema, trackTitle: safeAnonymizedCohortLabelSchema(1, 120), status: z.literal('published'), distinctLearnerCount: z.number().int().min(ORG_COHORT_MIN_DISTINCT_LEARNERS), masteryRatePercent: percentSchema, retention30dRatePercent: percentSchema.nullable(), completionRatePercent: percentSchema }).strict(),
  z.object({ trackId: suppressedTrackKeySchema, status: z.literal('insufficient_data_suppressed') }).strict(),
])
export type OrgCohortTrackCellOutput = z.infer<typeof orgCohortTrackCellOutputSchema>

export const orgCohortDashboardOutputSchema = z.discriminatedUnion('status', [
  z.object({ status: z.literal('published'), orgId: orgIdSchema, cohortId: dashboardCohortKeySchema, reasonCode: z.literal('published_k_anonymity_verified'), minDistinctLearners: z.literal(ORG_COHORT_MIN_DISTINCT_LEARNERS), publishedPopulation: orgCohortPopulationMetricsSchema.extend({ distinctLearnerCount: z.number().int().min(ORG_COHORT_MIN_DISTINCT_LEARNERS) }).strict(), filterSlices: z.array(orgCohortFilterSliceOutputSchema), trackCells: z.array(orgCohortTrackCellOutputSchema) }).strict(),
  z.object({ status: z.literal('insufficient_data_suppressed'), orgId: orgIdSchema, cohortId: z.null(), reasonCode: z.enum(['below_k_anonymity_or_complement_floor', 'inconsistent_cohort_cardinality']), minDistinctLearners: z.literal(ORG_COHORT_MIN_DISTINCT_LEARNERS), publishedPopulation: z.null(), filterSlices: z.tuple([]), trackCells: z.tuple([]) }).strict(),
  z.object({ status: z.literal('disclosure_hold'), orgId: orgIdSchema.nullable(), cohortId: z.null(), reasonCode: z.enum(['formal_multi_viewer_disclosure_not_approved', 'invalid_dashboard_input', 'individual_learner_fields_forbidden', 'learn20_forbidden_field', 'unapproved_export_label']), minDistinctLearners: z.literal(ORG_COHORT_MIN_DISTINCT_LEARNERS), publishedPopulation: z.null(), filterSlices: z.tuple([]), trackCells: z.tuple([]) }).strict(),
])
export type OrgCohortDashboardOutput = z.infer<typeof orgCohortDashboardOutputSchema>

/** Verifies primary `k >= 5` AND complementary suppression (`complement === 0 || complement >= 5`). */
export function isCohortGroupDisclosureSafe(distinctLearnerCount: number, parentDistinctLearnerCount: number): boolean {
  if (!Number.isSafeInteger(distinctLearnerCount) || !Number.isSafeInteger(parentDistinctLearnerCount)) return false
  if (parentDistinctLearnerCount < ORG_COHORT_MIN_DISTINCT_LEARNERS || distinctLearnerCount < ORG_COHORT_MIN_DISTINCT_LEARNERS || distinctLearnerCount > parentDistinctLearnerCount) return false
  const complementCount = parentDistinctLearnerCount - distinctLearnerCount
  return complementCount === 0 || complementCount >= ORG_COHORT_MIN_DISTINCT_LEARNERS
}

interface PartitionableItem { readonly id: string, readonly partitionId: string, readonly partitionRelation: OrgCohortPartitionRelation, readonly distinctLearnerCount: number, readonly declaredParentDistinctLearnerCount: number | undefined }
const isUnsafeResidual = (total: number, sum: number): boolean => sum > 0 && (total - sum < 0 || (total - sum > 0 && total - sum < ORG_COHORT_MIN_DISTINCT_LEARNERS))
const sortSuppressionCandidates = (items: readonly PartitionableItem[]): PartitionableItem[] => [...items].sort((a, b) => a.distinctLearnerCount - b.distinctLearnerCount || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
const sumCounts = (items: readonly PartitionableItem[]): number => items.reduce((acc, item) => acc + item.distinctLearnerCount, 0)

function resolvePartitionSuppressionSet(items: readonly PartitionableItem[], publishedTotal: number, cohortTotal: number): ReadonlySet<string> {
  const suppressed = new Set<string>()
  const byPartition = new Map<string, PartitionableItem[]>()
  for (const item of items) {
    const bucket = byPartition.get(item.partitionId) ?? []
    bucket.push(item)
    byPartition.set(item.partitionId, bucket)
    const effectiveParent = item.declaredParentDistinctLearnerCount ?? publishedTotal
    const relationConsistent = item.partitionRelation !== 'disjoint_of_published_population' || item.declaredParentDistinctLearnerCount === undefined || item.declaredParentDistinctLearnerCount === publishedTotal
    const itemSafe = relationConsistent && effectiveParent <= publishedTotal
      && isCohortGroupDisclosureSafe(effectiveParent, publishedTotal) && isCohortGroupDisclosureSafe(effectiveParent, cohortTotal)
      && isCohortGroupDisclosureSafe(item.distinctLearnerCount, effectiveParent) && isCohortGroupDisclosureSafe(item.distinctLearnerCount, publishedTotal) && isCohortGroupDisclosureSafe(item.distinctLearnerCount, cohortTotal)
    if (!itemSafe) suppressed.add(item.id)
  }

  for (const groupItems of byPartition.values()) {
    const suppressAll = () => { for (const item of groupItems) suppressed.add(item.id) }
    const relations = new Set(groupItems.map(item => item.partitionRelation))
    if (relations.size !== 1) { suppressAll(); continue }
    const relation = groupItems[0]!.partitionRelation
    if (relation === 'independent_overlap') continue
    if (sumCounts(groupItems) > publishedTotal || sumCounts(groupItems) > cohortTotal) { suppressAll(); continue }

    const declaredParents = new Map<number, PartitionableItem[]>()
    let inconsistent = false
    for (const item of groupItems) {
      if (relation === 'disjoint_of_published_population' && item.declaredParentDistinctLearnerCount !== undefined && item.declaredParentDistinctLearnerCount !== publishedTotal) { inconsistent = true; break }
      if (item.declaredParentDistinctLearnerCount !== undefined) {
        const sub = declaredParents.get(item.declaredParentDistinctLearnerCount) ?? []
        sub.push(item)
        declaredParents.set(item.declaredParentDistinctLearnerCount, sub)
      }
    }
    if (inconsistent || [...declaredParents.entries()].some(([parentTotal, sub]) => sumCounts(sub) > parentTotal)) { suppressAll(); continue }

    let changed = true
    while (changed) {
      changed = false
      for (const [parentTotal, subItems] of declaredParents.entries()) {
        const active = sortSuppressionCandidates(subItems.filter(item => !suppressed.has(item.id)))
        let sum = sumCounts(active)
        if (sum > parentTotal) { suppressAll(); changed = false; break }
        for (const victim of active) { if (!isUnsafeResidual(parentTotal, sum)) break; suppressed.add(victim.id); sum -= victim.distinctLearnerCount; changed = true }
      }
      const activeAll = sortSuppressionCandidates(groupItems.filter(item => !suppressed.has(item.id)))
      let totalSum = sumCounts(activeAll)
      if (totalSum > publishedTotal || totalSum > cohortTotal) { suppressAll(); break }
      for (const victim of activeAll) { if (!isUnsafeResidual(publishedTotal, totalSum) && !isUnsafeResidual(cohortTotal, totalSum)) break; suppressed.add(victim.id); totalSum -= victim.distinctLearnerCount; changed = true }
    }
  }
  return suppressed
}

const emptyDashboard = (status: 'disclosure_hold' | 'insufficient_data_suppressed', reasonCode: string, orgId: string | null = null): OrgCohortDashboardOutput => Object.freeze({
  status, orgId, cohortId: null, reasonCode, minDistinctLearners: ORG_COHORT_MIN_DISTINCT_LEARNERS, publishedPopulation: null, filterSlices: Object.freeze([]), trackCells: Object.freeze([]),
}) as OrgCohortDashboardOutput

const hasApprovedAggregateLabel = (registry: Record<string, string>, key: string, expectedLabel: string): boolean => Object.prototype.hasOwnProperty.call(registry, key) && registry[key] === expectedLabel && isSafeAnonymizedCohortLabel(registry[key]!)

export function projectAnonymizedCohortDashboard(rawInput: unknown): OrgCohortDashboardOutput {
  if (containsLearn20ForbiddenKeys(rawInput)) return emptyDashboard('disclosure_hold', 'learn20_forbidden_field')
  if (containsIndividualLearnerKeys(rawInput)) return emptyDashboard('disclosure_hold', 'individual_learner_fields_forbidden')
  const parsed = orgCohortDashboardInputSchema.safeParse(rawInput)
  if (!parsed.success) return emptyDashboard('disclosure_hold', 'invalid_dashboard_input')

  const input = parsed.data
  if (input.formalMultiViewerDisclosureApproved !== true) return emptyDashboard('disclosure_hold', 'formal_multi_viewer_disclosure_not_approved', input.orgId)
  if (input.filterSlices.some(s => !hasApprovedAggregateLabel(input.approvedFilterSliceLabels, s.sliceId, s.label)) || input.trackCells.some(c => !hasApprovedAggregateLabel(input.approvedTrackTitles, c.trackId, c.trackTitle))) return emptyDashboard('disclosure_hold', 'unapproved_export_label', input.orgId)
  if (input.publishedPopulation.distinctLearnerCount > input.cohortTotalDistinctLearners) return emptyDashboard('insufficient_data_suppressed', 'inconsistent_cohort_cardinality', input.orgId)
  if (!isCohortGroupDisclosureSafe(input.publishedPopulation.distinctLearnerCount, input.cohortTotalDistinctLearners)) return emptyDashboard('insufficient_data_suppressed', 'below_k_anonymity_or_complement_floor', input.orgId)

  const publishedTotal = input.publishedPopulation.distinctLearnerCount
  const suppressedKeys = resolvePartitionSuppressionSet([
    ...input.filterSlices.map(s => ({ id: `slice:${s.sliceId}`, partitionId: s.partitionId, partitionRelation: s.partitionRelation, distinctLearnerCount: s.distinctLearnerCount, declaredParentDistinctLearnerCount: s.parentDistinctLearnerCount })),
    ...input.trackCells.map(c => ({ id: `track:${c.trackId}`, partitionId: c.partitionId, partitionRelation: c.partitionRelation, distinctLearnerCount: c.distinctLearnerCount, declaredParentDistinctLearnerCount: c.parentDistinctLearnerCount })),
  ], publishedTotal, input.cohortTotalDistinctLearners)

  const filterSlices: OrgCohortFilterSliceOutput[] = input.filterSlices.map((s, idx) => (
    suppressedKeys.has(`slice:${s.sliceId}`)
      ? Object.freeze({ sliceId: `slice-suppressed-${idx + 1}`, status: 'insufficient_data_suppressed' as const })
      : Object.freeze({ sliceId: s.sliceId, label: input.approvedFilterSliceLabels[s.sliceId]!, status: 'published' as const, distinctLearnerCount: s.distinctLearnerCount, masteryRatePercent: s.masteryRatePercent, retention30dRatePercent: s.retention30dRatePercent, activeWeeklyRatePercent: s.activeWeeklyRatePercent })
  ))
  const trackCells: OrgCohortTrackCellOutput[] = input.trackCells.map((c, idx) => (
    suppressedKeys.has(`track:${c.trackId}`)
      ? Object.freeze({ trackId: `track-suppressed-${idx + 1}`, status: 'insufficient_data_suppressed' as const })
      : Object.freeze({ trackId: c.trackId, trackTitle: input.approvedTrackTitles[c.trackId]!, status: 'published' as const, distinctLearnerCount: c.distinctLearnerCount, masteryRatePercent: c.masteryRatePercent, retention30dRatePercent: c.retention30dRatePercent, completionRatePercent: c.completionRatePercent })
  ))

  return Object.freeze(orgCohortDashboardOutputSchema.parse({
    status: 'published', orgId: input.orgId, cohortId: input.cohortId, reasonCode: 'published_k_anonymity_verified',
    minDistinctLearners: ORG_COHORT_MIN_DISTINCT_LEARNERS, publishedPopulation: { ...input.publishedPopulation }, filterSlices, trackCells,
  }))
}

// 5. Org BYOK AAD Envelope Metadata & Mandatory ZDR Fail-Closed Policy
export const orgByokEnvelopeMetadataSchema = z.object({
  orgId: orgIdSchema, purpose: z.literal(ORG_BYOK_ENVELOPE_PURPOSE), provider: orgByokProviderSchema,
  keyId: stableEntityIdSchema, keyVersion: z.number().int().min(1).max(1_000_000),
  zdrVerified: z.boolean(), zdrVerifiedAtMs: timestampMsSchema.nullable(),
  status: orgByokCredentialStatusSchema, allowedModels: z.array(modelIdSchema).min(1).max(64).optional(),
}).strict().superRefine((d, ctx) => { if (d.zdrVerified && d.zdrVerifiedAtMs === null) addIssue(ctx, ['zdrVerifiedAtMs'], 'zdrVerified: true requires non-null zdrVerifiedAtMs') })
export type OrgByokEnvelopeMetadata = z.infer<typeof orgByokEnvelopeMetadataSchema>

export function buildOrgByokAadDescriptor(rawMetadata: OrgByokEnvelopeMetadata): string {
  const m = orgByokEnvelopeMetadataSchema.parse(rawMetadata)
  const fields = [m.purpose, m.orgId, m.provider, m.keyId, String(m.keyVersion)]
  return `budds-m5-org-byok-aad-v1:${fields.map(f => `${f.length}:${f}`).join('|')}`
}

export function isOrgZdrProviderModelSupported(provider: ByokProvider, model: string): boolean {
  if (typeof model !== 'string' || !MODEL_ID_RE.test(model)) return false
  if (provider === 'openrouter') return OPENROUTER_ZDR_MODEL_RE.test(model)
  if (provider === 'openai') return OPENAI_ZDR_MODEL_RE.test(model)
  if (provider === 'anthropic') return ANTHROPIC_ZDR_MODEL_RE.test(model)
  if (provider === 'gemini') return GEMINI_ZDR_MODEL_RE.test(model)
  return false
}

export const orgInferenceRoutingInputSchema = z.object({
  orgId: orgIdSchema, orgStatus: orgStatusSchema, mandatoryZdr: z.boolean(), requestedLane: orgInferenceLaneSchema,
  requestedModel: modelIdSchema, orgCredential: orgByokEnvelopeMetadataSchema.nullable(),
  nowMs: timestampMsSchema, maxZdrVerificationAgeMs: z.number().int().min(1_000).max(365 * 24 * 60 * 60 * 1_000).optional(),
}).strict()
export type OrgInferenceRoutingInput = z.infer<typeof orgInferenceRoutingInputSchema>

export type OrgInferenceDenyReason =
  | 'invalid_routing_request' | 'org_inactive' | 'org_credential_missing' | 'org_credential_cross_org_mismatch'
  | 'org_credential_revoked' | 'org_credential_rotated' | 'zdr_verification_missing'
  | 'zdr_verification_stale' | 'zdr_provider_or_model_unsupported' | 'zdr_allowlist_required' | 'zdr_model_not_in_org_allowlist'

export type OrgInferenceRoutingDecision =
  | {
    readonly allowed: true
    readonly reasonCode: 'allowed_org_byok_mandatory_zdr' | 'allowed_org_byok_standard' | 'allowed_non_zdr_requested_lane'
    readonly effectiveLane: OrgInferenceLane, readonly overrodeRequestedLane: boolean, readonly orgId: string
    readonly provider: ByokProvider | null, readonly keyId: string | null, readonly keyVersion: number | null
    readonly model: string, readonly requireZeroDataRetention: boolean, readonly denyProviderDataCollection: boolean
    readonly allowProviderFallback: false, readonly allowPayloadLogging: false, readonly allowGatewayCache: false
  }
  | {
    readonly allowed: false, readonly reasonCode: OrgInferenceDenyReason, readonly effectiveLane: null
    readonly overrodeRequestedLane: false, readonly requireZeroDataRetention: true, readonly denyProviderDataCollection: true
    readonly allowProviderFallback: false, readonly allowPayloadLogging: false, readonly allowGatewayCache: false
  }

function denyOrgInference(reasonCode: OrgInferenceDenyReason): OrgInferenceRoutingDecision {
  return Object.freeze({
    allowed: false as const, reasonCode, effectiveLane: null, overrodeRequestedLane: false as const,
    requireZeroDataRetention: true as const, denyProviderDataCollection: true as const,
    allowProviderFallback: false as const, allowPayloadLogging: false as const, allowGatewayCache: false as const,
  })
}

function validateActiveOrgCredential(orgId: string, credential: OrgByokEnvelopeMetadata | null): OrgInferenceDenyReason | null {
  if (credential === null) return 'org_credential_missing'
  if (credential.orgId !== orgId) return 'org_credential_cross_org_mismatch'
  if (credential.status === 'revoked') return 'org_credential_revoked'
  if (credential.status === 'rotated') return 'org_credential_rotated'
  return null
}

function isZdrVerificationFresh(cred: OrgByokEnvelopeMetadata, nowMs: number, maxAgeMs: number): boolean {
  return cred.zdrVerified === true && cred.zdrVerifiedAtMs !== null && cred.zdrVerifiedAtMs <= nowMs && nowMs - cred.zdrVerifiedAtMs <= maxAgeMs
}

function allowOrgInference(
  reasonCode: 'allowed_org_byok_mandatory_zdr' | 'allowed_org_byok_standard' | 'allowed_non_zdr_requested_lane',
  effectiveLane: OrgInferenceLane, overrodeRequestedLane: boolean, orgId: string, model: string,
  requireZeroDataRetention: boolean, denyProviderDataCollection: boolean, cred: OrgByokEnvelopeMetadata | null = null,
): OrgInferenceRoutingDecision {
  return Object.freeze({
    allowed: true as const, reasonCode, effectiveLane, overrodeRequestedLane, orgId,
    provider: cred?.provider ?? null, keyId: cred?.keyId ?? null, keyVersion: cred?.keyVersion ?? null,
    model, requireZeroDataRetention, denyProviderDataCollection,
    allowProviderFallback: false as const, allowPayloadLogging: false as const, allowGatewayCache: false as const,
  })
}

/**
 * Resolves inference routing policy. When `mandatoryZdr === true`, unconditionally
 * overrides personal BYOK / open-weight / hosted preferences, requires an active
 * org credential with live ZDR verification, an explicit ZDR-verified model allowlist,
 * and a supported ZDR provider/model, failing closed with ZERO silent fallback.
 */
export function resolveOrgInferenceRoutingPolicy(rawInput: unknown): OrgInferenceRoutingDecision {
  const parsed = orgInferenceRoutingInputSchema.safeParse(rawInput)
  if (!parsed.success) return denyOrgInference('invalid_routing_request')

  const { orgId, orgStatus, mandatoryZdr, requestedLane, requestedModel, orgCredential, nowMs, maxZdrVerificationAgeMs } = parsed.data
  if (orgStatus !== 'active') return denyOrgInference('org_inactive')
  const maxAgeMs = maxZdrVerificationAgeMs ?? ORG_ZDR_DEFAULT_MAX_VERIFICATION_AGE_MS

  if (mandatoryZdr) {
    const credError = validateActiveOrgCredential(orgId, orgCredential)
    if (credError !== null) return denyOrgInference(credError)
    const cred = orgCredential!
    if (cred.zdrVerified !== true || cred.zdrVerifiedAtMs === null) return denyOrgInference('zdr_verification_missing')
    if (!isZdrVerificationFresh(cred, nowMs, maxAgeMs)) return denyOrgInference('zdr_verification_stale')
    if (!isOrgZdrProviderModelSupported(cred.provider, requestedModel)) return denyOrgInference('zdr_provider_or_model_unsupported')
    if (!cred.allowedModels || cred.allowedModels.length === 0) return denyOrgInference('zdr_allowlist_required')
    if (!cred.allowedModels.every(m => isOrgZdrProviderModelSupported(cred.provider, m))) return denyOrgInference('zdr_provider_or_model_unsupported')
    if (!cred.allowedModels.includes(requestedModel)) return denyOrgInference('zdr_model_not_in_org_allowlist')
    return allowOrgInference('allowed_org_byok_mandatory_zdr', 'org_byok', requestedLane !== 'org_byok', orgId, requestedModel, true, true, cred)
  }

  if (requestedLane === 'org_byok') {
    const credError = validateActiveOrgCredential(orgId, orgCredential)
    if (credError !== null) return denyOrgInference(credError)
    const cred = orgCredential!
    if (!isOrgZdrProviderModelSupported(cred.provider, requestedModel)) return denyOrgInference('zdr_provider_or_model_unsupported')
    if (cred.allowedModels !== undefined && !cred.allowedModels.includes(requestedModel)) return denyOrgInference('zdr_model_not_in_org_allowlist')
    return allowOrgInference('allowed_org_byok_standard', 'org_byok', false, orgId, requestedModel, isZdrVerificationFresh(cred, nowMs, maxAgeMs), true, cred)
  }

  return allowOrgInference('allowed_non_zdr_requested_lane', requestedLane, false, orgId, requestedModel, false, false, null)
}

// 6. Verified SSO Identity Linking & Idempotent Org-Scoped SCIM Transitions
export const orgSsoIdentityBindingSchema = z.object({
  bindingId: stableEntityIdSchema, orgId: orgIdSchema, idpId: stableEntityIdSchema, idpIssuer: idpIssuerSchema,
  externalSubject: externalSubjectSchema, protocol: orgSsoProtocolSchema, canonicalTokenIdentifier: tokenIdentifierSchema,
  status: orgSsoBindingStatusSchema, verifiedAtMs: timestampMsSchema, revokedAtMs: timestampMsSchema.nullable().optional(),
}).strict().superRefine((d, ctx) => {
  if (d.status === 'revoked' && d.revokedAtMs == null) addIssue(ctx, ['revokedAtMs'], 'revoked SSO binding requires revokedAtMs')
  if (d.status === 'active' && d.revokedAtMs != null) addIssue(ctx, ['revokedAtMs'], 'active SSO binding cannot have revokedAtMs')
})
export type OrgSsoIdentityBinding = z.infer<typeof orgSsoIdentityBindingSchema>

export const ssoIdentityLinkInputSchema = z.object({
  orgId: orgIdSchema, idpId: stableEntityIdSchema, idpIssuer: idpIssuerSchema, externalSubject: externalSubjectSchema, protocol: orgSsoProtocolSchema,
  verifiedEmail: z.string().max(254).regex(SIMPLE_EMAIL_RE, 'Invalid verified email').refine(isSafeOrgText, 'Unsafe email'),
  verifiedEmailDomain: tenantDomainSchema, allowedTenantDomains: z.array(tenantDomainSchema).min(1).max(32),
  authenticatedPersonalTokenIdentifier: tokenIdentifierSchema.nullable(), explicitLinkAuthorized: z.boolean(),
  explicitReauthorizeRevokedSubject: z.boolean().optional(), existingBindingsForTuple: z.array(orgSsoIdentityBindingSchema).max(16),
  existingPersonalAccountMatchedByEmailOnly: z.boolean(), nowMs: timestampMsSchema,
}).strict()
export type SsoIdentityLinkInput = z.infer<typeof ssoIdentityLinkInputSchema>

export type SsoIdentityLinkDenyReason =
  | 'invalid_sso_link_request' | 'verified_email_domain_mismatch' | 'tenant_domain_not_allowed'
  | 'binding_tuple_mismatch' | 'binding_protocol_mismatch' | 'ambiguous_duplicate_external_subject'
  | 'external_subject_bound_to_different_account' | 'external_subject_revoked'
  | 'implicit_email_or_domain_merge_forbidden' | 'authenticated_personal_identity_required_for_link'
  | 'explicit_link_authorization_required'

export type SsoIdentityLinkDecision =
  | {
    readonly allowed: true
    readonly action: 'authenticate_existing_binding' | 'link_to_existing_personal_account' | 'provision_new_account_and_bind'
    readonly reasonCode: 'verified_binding_matched' | 'explicit_verified_link_authorized' | 'new_verified_sso_binding'
    readonly orgId: string, readonly idpId: string, readonly idpIssuer: string, readonly externalSubject: string
    readonly canonicalTokenIdentifier: string | null, readonly bindingId: string | null, readonly preservedPersonalIdentity: true
  }
  | { readonly allowed: false, readonly action: 'reject', readonly reasonCode: SsoIdentityLinkDenyReason, readonly canonicalTokenIdentifier: null }

function rejectSsoLink(reasonCode: SsoIdentityLinkDenyReason): SsoIdentityLinkDecision {
  return Object.freeze({ allowed: false as const, action: 'reject' as const, reasonCode, canonicalTokenIdentifier: null })
}

export function evaluateSsoIdentityLink(rawInput: unknown): SsoIdentityLinkDecision {
  const parsed = ssoIdentityLinkInputSchema.safeParse(rawInput)
  if (!parsed.success) return rejectSsoLink('invalid_sso_link_request')

  const {
    orgId, idpId, idpIssuer, externalSubject, protocol, verifiedEmail, verifiedEmailDomain, allowedTenantDomains,
    authenticatedPersonalTokenIdentifier, explicitLinkAuthorized, explicitReauthorizeRevokedSubject,
    existingBindingsForTuple, existingPersonalAccountMatchedByEmailOnly,
  } = parsed.data

  const emailDomain = verifiedEmail.slice(verifiedEmail.lastIndexOf('@') + 1).toLowerCase()
  if (emailDomain !== verifiedEmailDomain) return rejectSsoLink('verified_email_domain_mismatch')
  if (!allowedTenantDomains.includes(verifiedEmailDomain)) return rejectSsoLink('tenant_domain_not_allowed')

  const allow = (
    action: 'authenticate_existing_binding' | 'link_to_existing_personal_account' | 'provision_new_account_and_bind',
    reasonCode: 'verified_binding_matched' | 'explicit_verified_link_authorized' | 'new_verified_sso_binding',
    canonicalTokenIdentifier: string | null, bindingId: string | null,
  ): SsoIdentityLinkDecision => Object.freeze({
    allowed: true as const, action, reasonCode, orgId, idpId, idpIssuer, externalSubject,
    canonicalTokenIdentifier, bindingId, preservedPersonalIdentity: true as const,
  })

  for (const b of existingBindingsForTuple) {
    if (b.orgId !== orgId || b.idpId !== idpId || b.idpIssuer !== idpIssuer || b.externalSubject !== externalSubject) return rejectSsoLink('binding_tuple_mismatch')
    if (b.protocol !== protocol) return rejectSsoLink('binding_protocol_mismatch')
  }

  const activeBindings = existingBindingsForTuple.filter(b => b.status === 'active')
  if (activeBindings.length > 1) return rejectSsoLink('ambiguous_duplicate_external_subject')
  if (activeBindings.length === 1) {
    const matched = activeBindings[0]!
    if (authenticatedPersonalTokenIdentifier !== null && authenticatedPersonalTokenIdentifier !== matched.canonicalTokenIdentifier) return rejectSsoLink('external_subject_bound_to_different_account')
    return allow('authenticate_existing_binding', 'verified_binding_matched', matched.canonicalTokenIdentifier, matched.bindingId)
  }
  if (existingBindingsForTuple.some(b => b.status === 'revoked') && explicitReauthorizeRevokedSubject !== true) return rejectSsoLink('external_subject_revoked')
  if (existingPersonalAccountMatchedByEmailOnly) {
    if (!explicitLinkAuthorized) return rejectSsoLink('implicit_email_or_domain_merge_forbidden')
    if (authenticatedPersonalTokenIdentifier === null) return rejectSsoLink('authenticated_personal_identity_required_for_link')
    return allow('link_to_existing_personal_account', 'explicit_verified_link_authorized', authenticatedPersonalTokenIdentifier, null)
  }
  if (authenticatedPersonalTokenIdentifier !== null) {
    if (!explicitLinkAuthorized) return rejectSsoLink('explicit_link_authorization_required')
    return allow('link_to_existing_personal_account', 'explicit_verified_link_authorized', authenticatedPersonalTokenIdentifier, null)
  }
  return allow('provision_new_account_and_bind', 'new_verified_sso_binding', null, null)
}

export const scimVerifiedIdentityTupleSchema = z.object({
  idpId: stableEntityIdSchema, idpIssuer: idpIssuerSchema, protocol: orgSsoProtocolSchema, externalSubject: externalSubjectSchema,
}).strict()
export type ScimVerifiedIdentityTuple = z.infer<typeof scimVerifiedIdentityTupleSchema>

export const scimProvisionInputSchema = z.object({
  idempotencyKey: stableEntityIdSchema, transitionType: z.enum(['provision', 'update_role', 'suspend']),
  orgId: orgIdSchema, verifiedBinding: scimVerifiedIdentityTupleSchema,
  canonicalTokenIdentifier: tokenIdentifierSchema, targetRole: orgRoleSchema,
  existingMembership: orgMembershipSchema.nullable(), allocatedSeat: orgSeatAllocationSchema.nullable(),
  existingSsoBindings: z.array(orgSsoIdentityBindingSchema).max(64),
  activeOrgSeatCount: nonNegSafeIntSchema, orgSeatLimit: z.number().int().min(1).max(ORG_MAX_SEAT_LIMIT), nowMs: timestampMsSchema,
}).strict()
export type ScimProvisionInput = z.infer<typeof scimProvisionInputSchema>

export type ScimProvisionDecision =
  | {
    readonly ok: true, readonly idempotencyKey: string, readonly orgId: string, readonly idempotentNoOp: boolean
    readonly nextMembershipStatus: 'active' | 'suspended', readonly nextRole: OrgRole
    readonly seatId: string | null, readonly seatReassignedFrom: string | null
  }
  | {
    readonly ok: false
    readonly reasonCode:
      | 'invalid_scim_provision_request' | 'cross_org_membership_mismatch' | 'principal_mismatch'
      | 'binding_authority_missing' | 'binding_tuple_mismatch' | 'binding_issuer_mismatch' | 'binding_protocol_mismatch' | 'ambiguous_duplicate_external_subject'
      | 'seat_limit_exceeded' | 'seat_cross_org_mismatch' | 'seat_principal_mismatch'
      | 'seat_revoked' | 'seat_expired' | 'membership_missing_for_update' | 'membership_terminal_state'
  }

type ScimBindingConflictReason = 'binding_tuple_mismatch' | 'binding_issuer_mismatch' | 'binding_protocol_mismatch' | 'principal_mismatch'
const checkActiveScimBindingConflict = (b: OrgSsoIdentityBinding, vb: ScimVerifiedIdentityTuple, principal: string): ScimBindingConflictReason | null => (
  b.idpId !== vb.idpId ? 'binding_tuple_mismatch' : b.idpIssuer !== vb.idpIssuer ? 'binding_issuer_mismatch' : b.protocol !== vb.protocol ? 'binding_protocol_mismatch' : b.canonicalTokenIdentifier !== principal ? 'principal_mismatch' : null
)
const isExactScimBinding = (b: OrgSsoIdentityBinding, orgId: string, vb: ScimVerifiedIdentityTuple, principal: string): boolean => (
  b.orgId === orgId && b.idpId === vb.idpId && b.idpIssuer === vb.idpIssuer && b.protocol === vb.protocol && b.externalSubject === vb.externalSubject && b.canonicalTokenIdentifier === principal
)

export function evaluateScimProvision(rawInput: unknown): ScimProvisionDecision {
  const parsed = scimProvisionInputSchema.safeParse(rawInput)
  if (!parsed.success) return Object.freeze({ ok: false as const, reasonCode: 'invalid_scim_provision_request' as const })

  const {
    idempotencyKey, transitionType, orgId, verifiedBinding, canonicalTokenIdentifier, targetRole,
    existingMembership, allocatedSeat, existingSsoBindings, activeOrgSeatCount, orgSeatLimit, nowMs,
  } = parsed.data
  const fail = (reasonCode: Extract<ScimProvisionDecision, { ok: false }>['reasonCode']): ScimProvisionDecision => Object.freeze({ ok: false as const, reasonCode })
  const succeed = (idempotentNoOp: boolean, nextMembershipStatus: 'active' | 'suspended', nextRole: OrgRole, seatId: string | null, seatReassignedFrom: string | null): ScimProvisionDecision => Object.freeze({ ok: true as const, idempotencyKey, orgId, idempotentNoOp, nextMembershipStatus, nextRole, seatId, seatReassignedFrom })

  let matchingActiveBindings = 0
  for (const b of existingSsoBindings) {
    if (b.orgId !== orgId) return fail('binding_tuple_mismatch')
    if (b.status !== 'active' || b.externalSubject !== verifiedBinding.externalSubject) continue
    const conflict = checkActiveScimBindingConflict(b, verifiedBinding, canonicalTokenIdentifier)
    if (conflict !== null) return fail(conflict)
    matchingActiveBindings += 1
  }
  if (matchingActiveBindings > 1) return fail('ambiguous_duplicate_external_subject')
  if ((existingMembership !== null || transitionType === 'suspend' || transitionType === 'update_role') && matchingActiveBindings === 0) return fail('binding_authority_missing')

  if (existingMembership !== null) {
    if (existingMembership.orgId !== orgId) return fail('cross_org_membership_mismatch')
    if (existingMembership.tokenIdentifier !== canonicalTokenIdentifier) return fail('principal_mismatch')
  }
  if (allocatedSeat !== null) {
    if (allocatedSeat.orgId !== orgId) return fail('seat_cross_org_mismatch')
    if (allocatedSeat.status === 'revoked') return fail('seat_revoked')
    if (allocatedSeat.status === 'expired' || (allocatedSeat.expiresAtMs !== null && allocatedSeat.expiresAtMs <= nowMs)) return fail('seat_expired')
    if (allocatedSeat.status === 'active' && allocatedSeat.assignedTokenIdentifier !== canonicalTokenIdentifier) return fail('seat_principal_mismatch')
  }

  if (transitionType === 'suspend') {
    if (existingMembership === null) return fail('membership_missing_for_update')
    if (existingMembership.status === 'offboarded' || existingMembership.status === 'revoked') return fail('membership_terminal_state')
    return succeed(existingMembership.status === 'suspended', 'suspended', existingMembership.role, existingMembership.seatId, null)
  }
  if (transitionType === 'update_role') {
    if (existingMembership === null || existingMembership.status !== 'active') return fail('membership_missing_for_update')
    const resolvedSeatId = allocatedSeat?.seatId ?? existingMembership.seatId
    if (existingMembership.seatId === null && resolvedSeatId !== null && activeOrgSeatCount >= orgSeatLimit) return fail('seat_limit_exceeded')
    const reassignedFrom = existingMembership.seatId !== null && resolvedSeatId !== null && resolvedSeatId !== existingMembership.seatId ? existingMembership.seatId : null
    return succeed(existingMembership.role === targetRole && resolvedSeatId === existingMembership.seatId, 'active', targetRole, resolvedSeatId, reassignedFrom)
  }
  const activeExistingSeatId = existingMembership !== null && existingMembership.status === 'active' ? existingMembership.seatId : null
  const resolvedSeatId = allocatedSeat?.seatId ?? activeExistingSeatId
  const reassignedFrom = activeExistingSeatId !== null && resolvedSeatId !== null && resolvedSeatId !== activeExistingSeatId ? activeExistingSeatId : null
  if (existingMembership !== null && existingMembership.status === 'active' && existingMembership.role === targetRole && activeExistingSeatId !== null && resolvedSeatId === activeExistingSeatId) {
    return succeed(true, 'active', targetRole, activeExistingSeatId, null)
  }
  if (activeExistingSeatId === null && activeOrgSeatCount >= orgSeatLimit) return fail('seat_limit_exceeded')
  return succeed(false, 'active', targetRole, resolvedSeatId, reassignedFrom)
}

export const scimDeprovisionInputSchema = z.object({
  idempotencyKey: stableEntityIdSchema, orgId: orgIdSchema, verifiedBinding: scimVerifiedIdentityTupleSchema,
  canonicalTokenIdentifier: tokenIdentifierSchema,
  memberships: z.array(orgMembershipSchema).max(64), seats: z.array(orgSeatAllocationSchema).max(64),
  ssoBindings: z.array(orgSsoIdentityBindingSchema).max(64),
  personalHistoryRecordCount: nonNegSafeIntSchema, nowMs: timestampMsSchema,
}).strict()
export type ScimDeprovisionInput = z.infer<typeof scimDeprovisionInputSchema>

export type ScimDeprovisionDecision =
  | {
    readonly ok: true, readonly idempotencyKey: string, readonly orgId: string, readonly idempotentNoOp: boolean
    readonly offboardedMembershipIds: readonly string[], readonly revokedSeatIds: readonly string[], readonly revokedBindingIds: readonly string[]
    readonly preservedOtherOrgMembershipIds: readonly string[], readonly preservedOtherOrgSeatIds: readonly string[], readonly preservedOtherOrgBindingIds: readonly string[]
    readonly updatedMemberships: readonly OrgMembership[], readonly updatedSeats: readonly OrgSeatAllocation[], readonly updatedSsoBindings: readonly OrgSsoIdentityBinding[]
    readonly personalHistoryPreserved: true, readonly personalHistoryDeletedCount: 0, readonly retainedPersonalHistoryRecordCount: number
  }
  | { readonly ok: false, readonly reasonCode: 'invalid_scim_deprovision_request' | 'binding_authority_missing' | 'ambiguous_duplicate_external_subject' | ScimBindingConflictReason }

export function evaluateScimDeprovision(rawInput: unknown): ScimDeprovisionDecision {
  const parsed = scimDeprovisionInputSchema.safeParse(rawInput)
  if (!parsed.success) return Object.freeze({ ok: false as const, reasonCode: 'invalid_scim_deprovision_request' as const })

  const { idempotencyKey, orgId, verifiedBinding, canonicalTokenIdentifier, memberships, seats, ssoBindings, personalHistoryRecordCount, nowMs } = parsed.data
  const fail = (reasonCode: Extract<ScimDeprovisionDecision, { ok: false }>['reasonCode']): ScimDeprovisionDecision => Object.freeze({ ok: false as const, reasonCode })

  let exactActiveMatches = 0
  let exactRevokedMatches = 0
  let fallbackConflict: ScimBindingConflictReason | null = null
  for (const b of ssoBindings) {
    if (b.orgId !== orgId || b.externalSubject !== verifiedBinding.externalSubject) continue
    const sameTuple = b.idpId === verifiedBinding.idpId && b.idpIssuer === verifiedBinding.idpIssuer && b.protocol === verifiedBinding.protocol
    if (b.status === 'active') {
      if (sameTuple) {
        if (b.canonicalTokenIdentifier !== canonicalTokenIdentifier) return fail('principal_mismatch')
        exactActiveMatches += 1
      }
      else if (fallbackConflict === null) { fallbackConflict = checkActiveScimBindingConflict(b, verifiedBinding, canonicalTokenIdentifier) }
    }
    else if (sameTuple && b.canonicalTokenIdentifier === canonicalTokenIdentifier) { exactRevokedMatches += 1 }
  }
  if (exactActiveMatches > 1) return fail('ambiguous_duplicate_external_subject')
  const hasNonTerminalTargetMembership = memberships.some(m => m.orgId === orgId && m.tokenIdentifier === canonicalTokenIdentifier && m.status !== 'offboarded' && m.status !== 'revoked')
  const hasNonRevokedTargetSeat = seats.some(s => s.orgId === orgId && s.assignedTokenIdentifier === canonicalTokenIdentifier && s.status !== 'revoked')
  if (exactActiveMatches === 0 && (exactRevokedMatches === 0 || hasNonTerminalTargetMembership || hasNonRevokedTargetSeat)) return fail(fallbackConflict ?? 'binding_authority_missing')

  const offboardedMembershipIds: string[] = []
  const preservedOtherOrgMembershipIds: string[] = []
  const targetSeatIds = new Set<string>()
  let changed = false

  const updatedMemberships: OrgMembership[] = memberships.map((m) => {
    if (m.orgId !== orgId || m.tokenIdentifier !== canonicalTokenIdentifier) { if (m.orgId !== orgId && m.tokenIdentifier === canonicalTokenIdentifier) preservedOtherOrgMembershipIds.push(m.membershipId); return Object.freeze({ ...m }) }
    if (m.status === 'offboarded' || m.status === 'revoked') return Object.freeze({ ...m })
    if (m.seatId !== null) targetSeatIds.add(m.seatId)
    changed = true
    offboardedMembershipIds.push(m.membershipId)
    return Object.freeze({ ...m, status: 'offboarded' as const, seatId: null, offboardedAtMs: nowMs })
  })

  const revokedSeatIds: string[] = []
  const preservedOtherOrgSeatIds: string[] = []
  const updatedSeats: OrgSeatAllocation[] = seats.map((s) => {
    const ownedByOtherPrincipal = s.assignedTokenIdentifier !== null && s.assignedTokenIdentifier !== canonicalTokenIdentifier
    const isTarget = s.orgId === orgId && !ownedByOtherPrincipal && (s.assignedTokenIdentifier === canonicalTokenIdentifier || targetSeatIds.has(s.seatId))
    if (!isTarget) { if (s.orgId !== orgId && s.assignedTokenIdentifier === canonicalTokenIdentifier) preservedOtherOrgSeatIds.push(s.seatId); return Object.freeze({ ...s }) }
    if (s.status === 'revoked') return Object.freeze({ ...s })
    changed = true
    revokedSeatIds.push(s.seatId)
    return Object.freeze({ ...s, status: 'revoked' as const, assignedTokenIdentifier: null, revokedAtMs: nowMs })
  })

  const revokedBindingIds: string[] = []
  const preservedOtherOrgBindingIds: string[] = []
  const updatedSsoBindings: OrgSsoIdentityBinding[] = ssoBindings.map((b) => {
    if (!isExactScimBinding(b, orgId, verifiedBinding, canonicalTokenIdentifier)) { if (b.orgId !== orgId && b.canonicalTokenIdentifier === canonicalTokenIdentifier) preservedOtherOrgBindingIds.push(b.bindingId); return Object.freeze({ ...b }) }
    if (b.status === 'revoked') return Object.freeze({ ...b })
    changed = true
    revokedBindingIds.push(b.bindingId)
    return Object.freeze({ ...b, status: 'revoked' as const, revokedAtMs: nowMs })
  })

  return Object.freeze({
    ok: true as const, idempotencyKey, orgId, idempotentNoOp: !changed,
    offboardedMembershipIds: Object.freeze(offboardedMembershipIds), revokedSeatIds: Object.freeze(revokedSeatIds),
    revokedBindingIds: Object.freeze(revokedBindingIds), preservedOtherOrgMembershipIds: Object.freeze(preservedOtherOrgMembershipIds),
    preservedOtherOrgSeatIds: Object.freeze(preservedOtherOrgSeatIds), preservedOtherOrgBindingIds: Object.freeze(preservedOtherOrgBindingIds),
    updatedMemberships: Object.freeze(updatedMemberships), updatedSeats: Object.freeze(updatedSeats),
    updatedSsoBindings: Object.freeze(updatedSsoBindings),
    personalHistoryPreserved: true as const, personalHistoryDeletedCount: 0 as const, retainedPersonalHistoryRecordCount: personalHistoryRecordCount,
  })
}
