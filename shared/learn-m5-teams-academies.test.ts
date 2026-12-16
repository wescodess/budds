import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { M3_LEARN_STANDARD_20_FORBIDDEN_KEYS } from './learn-m3-harness-mcp'
import { LEARN_REPORT_MINIMUM_CONTRIBUTING_LEARNERS } from './learn-v2-measurement-report-policy'
import {
  HAS_M5_TEAMS_CAPABILITIES,
  LEARN_M5_TEAMS_CAPABILITIES,
  LEARN_M5_TEAMS_CONTRACT_VERSION,
  ORG_BYOK_ENVELOPE_PURPOSE,
  ORG_COHORT_FORBIDDEN_LEARN20_KEYS,
  ORG_COHORT_MIN_DISTINCT_LEARNERS,
  ORG_ROLES,
  ORG_SEAT_PRICE_CENTS_MONTHLY,
  ORG_ZDR_DEFAULT_MAX_VERIFICATION_AGE_MS,
  buildOrgByokAadDescriptor,
  computeOrgMonthlySeatCostCents,
  containsIndividualLearnerKeys,
  containsLearn20ForbiddenKeys,
  dashboardCohortKeySchema,
  dashboardPartitionKeySchema,
  dashboardSliceKeySchema,
  dashboardTrackKeySchema,
  evaluateOffboardingPortability,
  evaluateOrgTenantAccess,
  evaluateScimDeprovision,
  evaluateScimProvision,
  evaluateSsoIdentityLink,
  hasAnyLearnM5TeamsCapabilityEnabled,
  isCohortGroupDisclosureSafe,
  isLearnM5AnonymizedCohortDashboardsEnabled,
  isLearnM5OrgByokZdrEnabled,
  isLearnM5OrgPrivateTracksEnabled,
  isLearnM5OrgTenancyEnabled,
  isLearnM5SsoScimEnabled,
  isLearnM5TeamsCapabilityEnabled,
  isOrgZdrProviderModelSupported,
  isSafeAnonymizedCohortLabel,
  isSafeOpaqueDashboardKey,
  opaqueDashboardKeySchema,
  orgByokEnvelopeMetadataSchema,
  orgCohortDashboardInputSchema,
  orgCohortDashboardOutputSchema,
  orgMembershipSchema,
  orgRecordSchema,
  orgSeatAllocationSchema,
  orgSsoIdentityBindingSchema,
  projectAnonymizedCohortDashboard,
  resolveOrgInferenceRoutingPolicy,
  type OrgByokEnvelopeMetadata,
  type OrgCohortDashboardInput,
  type OrgMembership,
  type OrgRecord,
  type OrgSeatAllocation,
  type OrgSsoIdentityBinding,
  type OrgTargetRecord,
} from './learn-m5-teams-academies'

const BASE_NOW_MS = 1_765_000_000_000
const DEFAULT_IDP_ISSUER = 'https://idp.acme-academy.example'
const DEFAULT_TENANT_DOMAINS = ['acme-academy.example']

function makeOrg(overrides: Partial<OrgRecord> = {}): OrgRecord {
  return {
    orgId: 'org-fixture-01',
    slug: 'acme-academy',
    displayName: 'Acme Academy',
    status: 'active',
    allowedTenantDomains: [...DEFAULT_TENANT_DOMAINS],
    seatLimit: 25,
    seatUnitPriceCents: ORG_SEAT_PRICE_CENTS_MONTHLY,
    billingCurrency: 'USD',
    mandatoryZdr: true,
    createdAtMs: BASE_NOW_MS - 10_000,
    updatedAtMs: BASE_NOW_MS - 1_000,
    ...overrides,
  }
}

function makeMembership(overrides: Partial<OrgMembership> = {}): OrgMembership {
  return {
    membershipId: 'mem-fixture-01',
    orgId: 'org-fixture-01',
    tokenIdentifier: 'issuer.example|learner-01',
    role: 'org_learner',
    status: 'active',
    seatId: 'seat-fixture-01',
    assignedAtMs: BASE_NOW_MS - 5_000,
    ...overrides,
  }
}

function makeSeat(overrides: Partial<OrgSeatAllocation> = {}): OrgSeatAllocation {
  return {
    seatId: 'seat-fixture-01',
    orgId: 'org-fixture-01',
    assignedTokenIdentifier: 'issuer.example|learner-01',
    status: 'active',
    unitPriceCents: ORG_SEAT_PRICE_CENTS_MONTHLY,
    billingInterval: 'month',
    billingCurrency: 'USD',
    allocatedAtMs: BASE_NOW_MS - 5_000,
    expiresAtMs: BASE_NOW_MS + 86_400_000,
    ...overrides,
  }
}

function makeTargetRecord(overrides: Partial<OrgTargetRecord> = {}): OrgTargetRecord {
  return {
    recordId: 'track-fixture-01',
    orgId: 'org-fixture-01',
    ownershipClass: 'org_owned_instructional',
    resourceScope: 'org_private_track',
    ...overrides,
  }
}

function makeOrgCredential(overrides: Partial<OrgByokEnvelopeMetadata> = {}): OrgByokEnvelopeMetadata {
  return {
    orgId: 'org-fixture-01',
    purpose: ORG_BYOK_ENVELOPE_PURPOSE,
    provider: 'openrouter',
    keyId: 'cred-fixture-01',
    keyVersion: 2,
    zdrVerified: true,
    zdrVerifiedAtMs: BASE_NOW_MS - 60_000,
    status: 'active',
    allowedModels: ['anthropic/claude-sonnet-5.5'],
    ...overrides,
  }
}

function makeDashboardInput(overrides: Partial<OrgCohortDashboardInput> = {}): OrgCohortDashboardInput {
  const filterSlices = overrides.filterSlices ?? [
    {
      sliceId: 'slice-01',
      label: 'Engineering',
      partitionId: 'part-01',
      partitionRelation: 'disjoint_of_published_population' as const,
      distinctLearnerCount: 12,
      masteryRatePercent: 79.0,
      retention30dRatePercent: 71.0,
      activeWeeklyRatePercent: 88.0,
    },
    {
      sliceId: 'slice-02',
      label: 'Operations',
      partitionId: 'part-01',
      partitionRelation: 'disjoint_of_published_population' as const,
      distinctLearnerCount: 8,
      masteryRatePercent: 67.5,
      retention30dRatePercent: 64.0,
      activeWeeklyRatePercent: 80.5,
    },
  ]
  const trackCells = overrides.trackCells ?? [
    {
      trackId: 'track-01',
      trackTitle: 'SQL Foundations',
      partitionId: 'part-02',
      partitionRelation: 'disjoint_of_published_population' as const,
      distinctLearnerCount: 15,
      masteryRatePercent: 82.0,
      retention30dRatePercent: 76.0,
      completionRatePercent: 90.0,
    },
    {
      trackId: 'track-02',
      trackTitle: 'Security Basics',
      partitionId: 'part-02',
      partitionRelation: 'disjoint_of_published_population' as const,
      distinctLearnerCount: 5,
      masteryRatePercent: 60.0,
      retention30dRatePercent: null,
      completionRatePercent: 72.0,
    },
  ]
  const approvedFilterSliceLabels = overrides.approvedFilterSliceLabels
    ?? Object.fromEntries(filterSlices.map(s => [s.sliceId, s.label]))
  const approvedTrackTitles = overrides.approvedTrackTitles
    ?? Object.fromEntries(trackCells.map(c => [c.trackId, c.trackTitle]))

  return {
    orgId: 'org-fixture-01',
    cohortId: 'cohort-01',
    formalMultiViewerDisclosureApproved: true,
    cohortTotalDistinctLearners: 20,
    publishedPopulation: {
      distinctLearnerCount: 20,
      masteryRatePercent: 74.5,
      retention30dRatePercent: 68.2,
      activeWeeklyRatePercent: 85.0,
      medianSessionsCompleted: 9,
    },
    approvedFilterSliceLabels,
    approvedTrackTitles,
    filterSlices,
    trackCells,
    ...overrides,
  }
}

function makeSsoBinding(overrides: Partial<OrgSsoIdentityBinding> = {}): OrgSsoIdentityBinding {
  return {
    bindingId: 'bind-fixture-01',
    orgId: 'org-fixture-01',
    idpId: 'idp-fixture-01',
    idpIssuer: DEFAULT_IDP_ISSUER,
    externalSubject: 'subj-fixture-01',
    protocol: 'oidc',
    canonicalTokenIdentifier: 'issuer.example|learner-01',
    status: 'active',
    verifiedAtMs: BASE_NOW_MS - 30_000,
    ...overrides,
  }
}

describe('M5-03A pure module guarantees & default-off capability gate', () => {
  it('stays 100% module-load-pure and <= 950 lines with zero forbidden runtime imports', () => {
    const sourcePath = fileURLToPath(new URL('./learn-m5-teams-academies.ts', import.meta.url))
    const source = readFileSync(sourcePath, 'utf8')
    const lineCount = source.split('\n').length
    expect(lineCount).toBeLessThanOrEqual(950)
    const codeOnly = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '')
    expect(codeOnly).not.toMatch(/from\s+['"](?:convex\/|node:|nuxt|vue|nitropack|h3)|Math\.random\(|fetch\(|window\.|document\./)
  })

  it('keeps all M5 Teams capabilities frozen and default-off', () => {
    expect(LEARN_M5_TEAMS_CONTRACT_VERSION).toBe('learn-v2.m5-teams-academies.v1')
    expect(Object.isFrozen(LEARN_M5_TEAMS_CAPABILITIES)).toBe(true)
    expect(LEARN_M5_TEAMS_CAPABILITIES).toEqual({
      orgTenancy: false,
      orgPrivateTracks: false,
      anonymizedCohortDashboards: false,
      orgByokZdr: false,
      ssoScim: false,
    })
    expect(HAS_M5_TEAMS_CAPABILITIES).toBe(false)
    expect(hasAnyLearnM5TeamsCapabilityEnabled()).toBe(false)
    expect(isLearnM5OrgTenancyEnabled()).toBe(false)
    expect(isLearnM5OrgPrivateTracksEnabled()).toBe(false)
    expect(isLearnM5AnonymizedCohortDashboardsEnabled()).toBe(false)
    expect(isLearnM5OrgByokZdrEnabled()).toBe(false)
    expect(isLearnM5SsoScimEnabled()).toBe(false)
    expect(isLearnM5TeamsCapabilityEnabled('orgTenancy')).toBe(false)
    expect(isLearnM5TeamsCapabilityEnabled('unknownFlag' as never)).toBe(false)
  })

  it('aligns k-anonymity floor with measurement report policy and $29/seat/mo pricing', () => {
    expect(ORG_COHORT_MIN_DISTINCT_LEARNERS).toBe(5)
    expect(ORG_COHORT_MIN_DISTINCT_LEARNERS).toBe(LEARN_REPORT_MINIMUM_CONTRIBUTING_LEARNERS)
    expect(ORG_SEAT_PRICE_CENTS_MONTHLY).toBe(2900)
    expect(computeOrgMonthlySeatCostCents(0)).toBe(0)
    expect(computeOrgMonthlySeatCostCents(10)).toBe(29_000)
    expect(() => computeOrgMonthlySeatCostCents(-1)).toThrow(RangeError)
    expect(() => computeOrgMonthlySeatCostCents(1.5)).toThrow(RangeError)
  })
})

describe('M5-03A tenant isolation, seat validation & offboarding portability', () => {
  it('enforces strict schemas for org records, memberships, and $29/seat allocations', () => {
    expect(ORG_ROLES).toEqual(['org_owner', 'org_admin', 'org_instructor', 'org_learner'])
    expect(orgRecordSchema.safeParse(makeOrg()).success).toBe(true)
    expect(orgRecordSchema.safeParse({ ...makeOrg(), allowedTenantDomains: [] }).success).toBe(false)
    expect(orgRecordSchema.safeParse({ ...makeOrg(), allowedTenantDomains: ['UPPER.EXAMPLE'] }).success).toBe(false)
    expect(orgRecordSchema.safeParse({ ...makeOrg(), seatUnitPriceCents: 1900 }).success).toBe(false)
    expect(orgRecordSchema.safeParse({ ...makeOrg(), extraField: true }).success).toBe(false)
    expect(orgRecordSchema.safeParse({ ...makeOrg(), updatedAtMs: BASE_NOW_MS - 20_000 }).success).toBe(false)

    expect(orgMembershipSchema.safeParse(makeMembership()).success).toBe(true)
    expect(orgMembershipSchema.safeParse({ ...makeMembership(), role: 'learner' }).success).toBe(false)
    expect(orgMembershipSchema.safeParse(makeMembership({ status: 'offboarded', seatId: null })).success).toBe(false)
    expect(orgMembershipSchema.safeParse(makeMembership({ status: 'offboarded', offboardedAtMs: BASE_NOW_MS - 10, seatId: 'seat-fixture-01' })).success).toBe(false)
    expect(orgMembershipSchema.safeParse(makeMembership({ status: 'revoked', revokedAtMs: BASE_NOW_MS - 10, seatId: 'seat-fixture-01' })).success).toBe(false)
    expect(orgMembershipSchema.safeParse(makeMembership({ status: 'offboarded', offboardedAtMs: BASE_NOW_MS - 10, seatId: null })).success).toBe(true)
    expect(orgMembershipSchema.safeParse(makeMembership({ status: 'active', revokedAtMs: BASE_NOW_MS })).success).toBe(false)

    expect(orgSeatAllocationSchema.safeParse(makeSeat()).success).toBe(true)
    expect(orgSeatAllocationSchema.safeParse(makeSeat({ expiresAtMs: null })).success).toBe(true)
    const seatMissingExpires = { ...makeSeat() } as Record<string, unknown>
    delete seatMissingExpires.expiresAtMs
    expect(orgSeatAllocationSchema.safeParse(seatMissingExpires).success).toBe(false)
    expect(orgSeatAllocationSchema.safeParse(makeSeat({ assignedTokenIdentifier: null })).success).toBe(false)
    expect(orgSeatAllocationSchema.safeParse(makeSeat({ status: 'unassigned', assignedTokenIdentifier: null })).success).toBe(true)
    expect(orgSeatAllocationSchema.safeParse(makeSeat({ status: 'revoked' })).success).toBe(false)
  })

  it('grants tenant access only when authenticated principal, active org/membership/seat, role, and target org all match', () => {
    const decision = evaluateOrgTenantAccess({
      authenticatedTokenIdentifier: 'issuer.example|learner-01',
      requestedOrgId: 'org-fixture-01',
      action: 'read',
      organization: makeOrg(),
      membership: makeMembership({ role: 'org_learner' }),
      seat: makeSeat(),
      targetRecord: makeTargetRecord({ resourceScope: 'org_private_track' }),
      nowMs: BASE_NOW_MS,
    })
    expect(decision).toEqual({
      allowed: true,
      reasonCode: 'allowed',
      orgId: 'org-fixture-01',
      role: 'org_learner',
      seatId: 'seat-fixture-01',
      ownershipClass: 'org_owned_instructional',
    })

    // Instructor can read anonymized cohort dashboard
    const instructorDash = evaluateOrgTenantAccess({
      authenticatedTokenIdentifier: 'issuer.example|instructor-01',
      requestedOrgId: 'org-fixture-01',
      action: 'read',
      organization: makeOrg(),
      membership: makeMembership({ tokenIdentifier: 'issuer.example|instructor-01', role: 'org_instructor' }),
      seat: makeSeat({ assignedTokenIdentifier: 'issuer.example|instructor-01' }),
      targetRecord: makeTargetRecord({ ownershipClass: 'org_owned_admin', resourceScope: 'org_cohort_dashboard' }),
      nowMs: BASE_NOW_MS,
    })
    expect(instructorDash.allowed).toBe(true)
  })

  it('fails closed on caller-supplied learnerId extras, cross-org mismatch, personal records, role violation, and offboarded/revoked/expired seats', () => {
    const base = {
      authenticatedTokenIdentifier: 'issuer.example|learner-01',
      requestedOrgId: 'org-fixture-01',
      action: 'read' as const,
      organization: makeOrg(),
      membership: makeMembership(),
      seat: makeSeat(),
      targetRecord: makeTargetRecord(),
      nowMs: BASE_NOW_MS,
    }

    // Reject caller-supplied learnerId impersonation key via .strict()
    expect(evaluateOrgTenantAccess({ ...base, learnerId: 'issuer.example|learner-02' })).toMatchObject({
      allowed: false,
      reasonCode: 'invalid_access_request',
    })

    // Cross-org target record mismatch
    expect(evaluateOrgTenantAccess({
      ...base,
      targetRecord: makeTargetRecord({ orgId: 'org-fixture-02' }),
    })).toMatchObject({ allowed: false, reasonCode: 'cross_org_target_mismatch' })

    // Cross-org membership mismatch
    expect(evaluateOrgTenantAccess({
      ...base,
      membership: makeMembership({ orgId: 'org-fixture-02' }),
    })).toMatchObject({ allowed: false, reasonCode: 'cross_org_membership_mismatch' })

    // Principal mismatch (cannot borrow another member's membership)
    expect(evaluateOrgTenantAccess({
      ...base,
      authenticatedTokenIdentifier: 'issuer.example|learner-02',
    })).toMatchObject({ allowed: false, reasonCode: 'principal_mismatch' })

    // Personal portable records are isolated from org tenancy
    expect(evaluateOrgTenantAccess({
      ...base,
      membership: makeMembership({ role: 'org_owner' }),
      targetRecord: makeTargetRecord({ ownershipClass: 'personal_portable' }),
    })).toMatchObject({ allowed: false, reasonCode: 'personal_record_isolated' })

    // Offboarded membership fails closed
    expect(evaluateOrgTenantAccess({
      ...base,
      membership: makeMembership({ status: 'offboarded', seatId: null, offboardedAtMs: BASE_NOW_MS - 10 }),
    })).toMatchObject({ allowed: false, reasonCode: 'membership_offboarded' })

    // Revoked seat fails closed
    expect(evaluateOrgTenantAccess({
      ...base,
      seat: makeSeat({ status: 'revoked', assignedTokenIdentifier: null, revokedAtMs: BASE_NOW_MS - 10 }),
    })).toMatchObject({ allowed: false, reasonCode: 'seat_principal_mismatch' })

    expect(evaluateOrgTenantAccess({
      ...base,
      seat: makeSeat({ status: 'revoked', revokedAtMs: BASE_NOW_MS - 10 }),
    })).toMatchObject({ allowed: false, reasonCode: 'seat_revoked' })

    // Seat expiring exactly at nowMs fails closed
    expect(evaluateOrgTenantAccess({
      ...base,
      seat: makeSeat({ expiresAtMs: BASE_NOW_MS }),
    })).toMatchObject({ allowed: false, reasonCode: 'seat_expired' })

    // Learner cannot read cohort dashboard or manage BYOK
    expect(evaluateOrgTenantAccess({
      ...base,
      targetRecord: makeTargetRecord({ ownershipClass: 'org_owned_admin', resourceScope: 'org_cohort_dashboard' }),
    })).toMatchObject({ allowed: false, reasonCode: 'role_not_permitted' })

    // Required roles narrows without widening
    expect(evaluateOrgTenantAccess({
      ...base,
      membership: makeMembership({ role: 'org_instructor' }),
      requiredRoles: ['org_owner', 'org_admin'],
    })).toMatchObject({ allowed: false, reasonCode: 'role_not_permitted' })

    // Suspended or archived organization fails closed
    expect(evaluateOrgTenantAccess({
      ...base,
      organization: makeOrg({ status: 'suspended' }),
    })).toMatchObject({ allowed: false, reasonCode: 'org_inactive' })
  })

  it('evaluates offboarding portability for both org offboarding and personal account deletion', () => {
    const records = [
      { recordId: 'rec-personal-01', ownershipClass: 'personal_portable' as const, ownerOrgId: null, ownerTokenIdentifier: 'issuer.example|learner-01' },
      { recordId: 'rec-personal-other', ownershipClass: 'personal_portable' as const, ownerOrgId: null, ownerTokenIdentifier: 'issuer.example|learner-02' },
      { recordId: 'rec-org-track', ownershipClass: 'org_owned_instructional' as const, ownerOrgId: 'org-fixture-01', ownerTokenIdentifier: null },
      { recordId: 'rec-org-admin', ownershipClass: 'org_owned_admin' as const, ownerOrgId: 'org-fixture-01', ownerTokenIdentifier: null },
      { recordId: 'rec-other-org', ownershipClass: 'org_owned_instructional' as const, ownerOrgId: 'org-fixture-02', ownerTokenIdentifier: null },
    ]

    const offboarded = evaluateOffboardingPortability({
      trigger: 'org_member_offboarded',
      orgId: 'org-fixture-01',
      memberTokenIdentifier: 'issuer.example|learner-01',
      records,
    })
    expect(offboarded.ok).toBe(true)
    if (!offboarded.ok) throw new Error('expected ok')
    expect(offboarded.immediateRevocations).toEqual({
      orgPrivateTracks: 'revoked',
      orgCohortDashboards: 'revoked',
      orgByokZdr: 'revoked',
      orgSsoBinding: 'revoked',
      seatAllocation: 'revoked',
    })
    expect(offboarded.learnerPersonalMasteryPreserved).toBe(true)
    expect(offboarded.recordOutcomes.map(r => [r.recordId, r.disposition, r.learnerRetainsAccess, r.orgRetainsRecord])).toEqual([
      ['rec-personal-01', 'preserved_for_learner', true, false],
      ['rec-personal-other', 'unaffected_other_learner', false, false],
      ['rec-org-track', 'retained_by_org_access_revoked', false, true],
      ['rec-org-admin', 'retained_by_org_access_revoked', false, true],
      ['rec-other-org', 'unaffected_other_org', false, true],
    ])

    const personalDeleted = evaluateOffboardingPortability({
      trigger: 'personal_account_deleted',
      orgId: 'org-fixture-01',
      memberTokenIdentifier: 'issuer.example|learner-01',
      records,
    })
    expect(personalDeleted.ok).toBe(true)
    if (!personalDeleted.ok) throw new Error('expected ok')
    expect(personalDeleted.learnerPersonalMasteryPreserved).toBe(false)
    expect(personalDeleted.orgOwnedRecordsPreservedUnderRetention).toBe(true)
    expect(personalDeleted.recordOutcomes.map(r => [r.recordId, r.disposition, r.orgRetainsRecord])).toEqual([
      ['rec-personal-01', 'deleted_with_personal_account', false],
      ['rec-personal-other', 'unaffected_other_learner', false],
      ['rec-org-track', 'preserved_by_org_retention', true],
      ['rec-org-admin', 'preserved_by_org_retention', true],
      ['rec-other-org', 'unaffected_other_org', true],
    ])
  })
})

describe('M5-03A anonymized cohort dashboard & #564 disclosure control', () => {
  it('enforces #564 formal multi-viewer disclosure approval hold fail-closed and redacts cohortId', () => {
    const held = projectAnonymizedCohortDashboard(makeDashboardInput({ formalMultiViewerDisclosureApproved: false }))
    expect(held).toEqual({
      status: 'disclosure_hold',
      orgId: 'org-fixture-01',
      cohortId: null,
      reasonCode: 'formal_multi_viewer_disclosure_not_approved',
      minDistinctLearners: 5,
      publishedPopulation: null,
      filterSlices: [],
      trackCells: [],
    })
    expect(orgCohortDashboardOutputSchema.safeParse(held).success).toBe(true)
    expect(JSON.stringify(held)).not.toContain('cohort-01')
  })

  it('rejects any individual learner PII or per-learner row fields', () => {
    expect(containsIndividualLearnerKeys({ learnerName: 'Ada' })).toBe(true)
    expect(containsIndividualLearnerKeys({ nested: { token_identifier: 'tok-01' } })).toBe(true)
    expect(containsIndividualLearnerKeys({ rows: [{ score: 90 }] })).toBe(true)
    expect(containsIndividualLearnerKeys(makeDashboardInput())).toBe(false)

    const piiAttempt = projectAnonymizedCohortDashboard({
      ...makeDashboardInput(),
      email: 'learner@example.edu',
    })
    expect(piiAttempt).toMatchObject({
      status: 'disclosure_hold',
      reasonCode: 'individual_learner_fields_forbidden',
      publishedPopulation: null,
      filterSlices: [],
      trackCells: [],
    })

    // Strict schema also rejects unknown extra properties
    expect(orgCohortDashboardInputSchema.safeParse({ ...makeDashboardInput(), extraMetrics: 1 }).success).toBe(false)
  })

  it('publishes valid k >= 5 aggregates when primary and complementary counts are all >= 5 or 0', () => {
    const published = projectAnonymizedCohortDashboard(makeDashboardInput())
    expect(published.status).toBe('published')
    if (published.status !== 'published') throw new Error('expected published')
    expect(published.publishedPopulation.distinctLearnerCount).toBe(20)
    expect(published.filterSlices.every(s => s.status === 'published')).toBe(true)
    expect(published.trackCells.every(c => c.status === 'published')).toBe(true)

    // Full-parent slice (complement === 0) is safe
    expect(isCohortGroupDisclosureSafe(5, 5)).toBe(true)
    expect(isCohortGroupDisclosureSafe(5, 10)).toBe(true)
  })

  it('suppresses population, filter slices, and track cells on primary < 5 OR complementary 1..4 differencing without leaking counts', () => {
    // Inconsistent cardinality (published subset > total cohort) fails closed
    const inconsistent = projectAnonymizedCohortDashboard(makeDashboardInput({
      cohortTotalDistinctLearners: 10,
      publishedPopulation: {
        distinctLearnerCount: 12,
        masteryRatePercent: 70,
        retention30dRatePercent: 60,
        activeWeeklyRatePercent: 80,
        medianSessionsCompleted: 5,
      },
    }))
    expect(inconsistent).toMatchObject({
      status: 'insufficient_data_suppressed',
      cohortId: null,
      reasonCode: 'inconsistent_cohort_cardinality',
      publishedPopulation: null,
    })
    expect(orgCohortDashboardOutputSchema.safeParse(inconsistent).success).toBe(true)
    expect(JSON.stringify(inconsistent)).not.toContain('cohort-01')

    // Primary < 5 population (4 learners) -> neutral suppressed state with cohortId redacted
    const smallPop = projectAnonymizedCohortDashboard(makeDashboardInput({
      cohortTotalDistinctLearners: 4,
      publishedPopulation: {
        distinctLearnerCount: 4,
        masteryRatePercent: 80,
        retention30dRatePercent: 75,
        activeWeeklyRatePercent: 90,
        medianSessionsCompleted: 6,
      },
    }))
    expect(smallPop).toEqual({
      status: 'insufficient_data_suppressed',
      orgId: 'org-fixture-01',
      cohortId: null,
      reasonCode: 'below_k_anonymity_or_complement_floor',
      minDistinctLearners: 5,
      publishedPopulation: null,
      filterSlices: [],
      trackCells: [],
    })
    expect(orgCohortDashboardOutputSchema.safeParse(smallPop).success).toBe(true)
    expect(JSON.stringify(smallPop)).not.toContain('cohort-01')

    // Population subset complement < 5 (9 of 12 -> complement = 3 < 5)
    const unsafePopComplement = projectAnonymizedCohortDashboard(makeDashboardInput({
      cohortTotalDistinctLearners: 12,
      publishedPopulation: {
        distinctLearnerCount: 9,
        masteryRatePercent: 70,
        retention30dRatePercent: 60,
        activeWeeklyRatePercent: 80,
        medianSessionsCompleted: 5,
      },
    }))
    expect(unsafePopComplement.status).toBe('insufficient_data_suppressed')
    expect(unsafePopComplement.cohortId).toBeNull()
    expect(unsafePopComplement.publishedPopulation).toBeNull()
    expect(JSON.stringify(unsafePopComplement)).not.toContain('cohort-01')

    // Direct complementary suppression on slice (9 of 12 -> complement 3) and track cell (10 of 12 -> complement 2)
    const directComplement = projectAnonymizedCohortDashboard(makeDashboardInput({
      cohortTotalDistinctLearners: 12,
      publishedPopulation: {
        distinctLearnerCount: 12,
        masteryRatePercent: 75,
        retention30dRatePercent: 65,
        activeWeeklyRatePercent: 85,
        medianSessionsCompleted: 7,
      },
      filterSlices: [
        {
          sliceId: 'slice-91',
          label: 'Large Unsafe Complement',
          partitionId: 'part-01',
          partitionRelation: 'disjoint_of_published_population',
          distinctLearnerCount: 9,
          masteryRatePercent: 81,
          retention30dRatePercent: 70,
          activeWeeklyRatePercent: 90,
        },
        {
          sliceId: 'slice-92',
          label: 'Safe Half',
          partitionId: 'part-03',
          partitionRelation: 'disjoint_of_published_population',
          distinctLearnerCount: 6,
          masteryRatePercent: 72,
          retention30dRatePercent: 62,
          activeWeeklyRatePercent: 84,
        },
      ],
      trackCells: [
        {
          trackId: 'track-91',
          trackTitle: 'Near-Full Track',
          partitionId: 'part-02',
          partitionRelation: 'disjoint_of_published_population',
          distinctLearnerCount: 10,
          masteryRatePercent: 88,
          retention30dRatePercent: 80,
          completionRatePercent: 92,
        },
      ],
    }))
    expect(directComplement.status).toBe('published')
    if (directComplement.status !== 'published') throw new Error('expected published')
    const suppressedSlice = directComplement.filterSlices[0]!
    expect(suppressedSlice).toEqual({
      sliceId: 'slice-suppressed-1',
      status: 'insufficient_data_suppressed',
    })
    expect('label' in suppressedSlice).toBe(false)
    expect('distinctLearnerCount' in suppressedSlice).toBe(false)
    expect('masteryRatePercent' in suppressedSlice).toBe(false)
    expect(JSON.stringify(directComplement)).not.toContain('slice-91')
    expect(directComplement.filterSlices[1]).toMatchObject({ sliceId: 'slice-92', status: 'published', distinctLearnerCount: 6 })

    const suppressedTrack = directComplement.trackCells[0]!
    expect(suppressedTrack).toEqual({
      trackId: 'track-suppressed-1',
      status: 'insufficient_data_suppressed',
    })
    expect('trackTitle' in suppressedTrack).toBe(false)
    expect('completionRatePercent' in suppressedTrack).toBe(false)
    expect(JSON.stringify(directComplement)).not.toContain('track-91')
  })

  it('applies secondary complementary suppression across sibling partition slices so summing published slices cannot isolate < 5 learners', () => {
    // 15 learners split into 6 + 6 + 3: slice-03 (3) is suppressed, and if both slice-01 (6) and slice-02 (6)
    // remained published, 15 - (6 + 6) = 3 would isolate slice-03. Secondary suppression must suppress one 6-learner slice.
    const result = projectAnonymizedCohortDashboard(makeDashboardInput({
      cohortTotalDistinctLearners: 15,
      publishedPopulation: {
        distinctLearnerCount: 15,
        masteryRatePercent: 70,
        retention30dRatePercent: 60,
        activeWeeklyRatePercent: 80,
        medianSessionsCompleted: 6,
      },
      filterSlices: [
        { sliceId: 'slice-01', label: 'Group A', partitionId: 'part-01', partitionRelation: 'disjoint_of_published_population', distinctLearnerCount: 6, masteryRatePercent: 71, retention30dRatePercent: 61, activeWeeklyRatePercent: 81 },
        { sliceId: 'slice-02', label: 'Group B', partitionId: 'part-01', partitionRelation: 'disjoint_of_published_population', distinctLearnerCount: 6, masteryRatePercent: 72, retention30dRatePercent: 62, activeWeeklyRatePercent: 82 },
        { sliceId: 'slice-03', label: 'Group C', partitionId: 'part-01', partitionRelation: 'disjoint_of_published_population', distinctLearnerCount: 3, masteryRatePercent: 65, retention30dRatePercent: 55, activeWeeklyRatePercent: 75 },
      ],
      trackCells: [],
    }))
    expect(result.status).toBe('published')
    if (result.status !== 'published') throw new Error('expected published')
    const publishedSlices = result.filterSlices.filter(s => s.status === 'published')
    expect(publishedSlices).toHaveLength(1)
    const publishedSum = publishedSlices.reduce((acc, s) => acc + s.distinctLearnerCount, 0)
    expect(15 - publishedSum).toBeGreaterThanOrEqual(ORG_COHORT_MIN_DISTINCT_LEARNERS)
    expect(result.filterSlices[2]).toEqual({ sliceId: 'slice-suppressed-3', status: 'insufficient_data_suppressed' })
    expect(JSON.stringify(result)).not.toContain('slice-03')
  })

  it('closes parentDistinctLearnerCount spoofing, cross-bucket parent splitting, inconsistent sum > parentTotal, mixed partition relations, and cross-surface slice+track shared partitions (#564)', () => {
    // Case 1: cohort=20, pop=20, slice={19, parent:19} -> must be suppressed (complement 20 - 19 = 1 < 5)
    const spoofedEqualParent = projectAnonymizedCohortDashboard(makeDashboardInput({
      cohortTotalDistinctLearners: 20,
      publishedPopulation: { distinctLearnerCount: 20, masteryRatePercent: 75, retention30dRatePercent: 65, activeWeeklyRatePercent: 85, medianSessionsCompleted: 7 },
      filterSlices: [{ sliceId: 'slice-19', label: 'Subset A', partitionId: 'part-01', partitionRelation: 'disjoint_of_declared_parent', distinctLearnerCount: 19, parentDistinctLearnerCount: 19, masteryRatePercent: 76, retention30dRatePercent: 66, activeWeeklyRatePercent: 86 }],
      trackCells: [],
    }))
    expect(spoofedEqualParent.status).toBe('published')
    if (spoofedEqualParent.status !== 'published') throw new Error('expected published')
    expect(spoofedEqualParent.filterSlices[0]).toEqual({ sliceId: 'slice-suppressed-1', status: 'insufficient_data_suppressed' })

    // Case 2: cohort=25, pop=20, slice={19, parent:25} -> must be suppressed (parent > pop AND 20 - 19 = 1 < 5)
    const spoofedCohortParent = projectAnonymizedCohortDashboard(makeDashboardInput({
      cohortTotalDistinctLearners: 25,
      publishedPopulation: { distinctLearnerCount: 20, masteryRatePercent: 75, retention30dRatePercent: 65, activeWeeklyRatePercent: 85, medianSessionsCompleted: 7 },
      filterSlices: [{ sliceId: 'slice-25', label: 'Subset B', partitionId: 'part-01', partitionRelation: 'disjoint_of_declared_parent', distinctLearnerCount: 19, parentDistinctLearnerCount: 25, masteryRatePercent: 76, retention30dRatePercent: 66, activeWeeklyRatePercent: 86 }],
      trackCells: [],
    }))
    expect(spoofedCohortParent.status).toBe('published')
    if (spoofedCohortParent.status !== 'published') throw new Error('expected published')
    expect(spoofedCohortParent.filterSlices[0]).toEqual({ sliceId: 'slice-suppressed-1', status: 'insufficient_data_suppressed' })

    // Case 3: cohort=15, pop=15, slices=[6, 6] (unlisted 3-learner remainder) -> complementary suppression triggered
    const unlistedRemainder = projectAnonymizedCohortDashboard(makeDashboardInput({
      cohortTotalDistinctLearners: 15,
      publishedPopulation: { distinctLearnerCount: 15, masteryRatePercent: 70, retention30dRatePercent: 60, activeWeeklyRatePercent: 80, medianSessionsCompleted: 6 },
      filterSlices: [
        { sliceId: 'slice-01', label: 'Group A', partitionId: 'part-01', partitionRelation: 'disjoint_of_published_population', distinctLearnerCount: 6, masteryRatePercent: 71, retention30dRatePercent: 61, activeWeeklyRatePercent: 81 },
        { sliceId: 'slice-02', label: 'Group B', partitionId: 'part-01', partitionRelation: 'disjoint_of_published_population', distinctLearnerCount: 6, masteryRatePercent: 72, retention30dRatePercent: 62, activeWeeklyRatePercent: 82 },
      ],
      trackCells: [],
    }))
    expect(unlistedRemainder.status).toBe('published')
    if (unlistedRemainder.status !== 'published') throw new Error('expected published')
    const publishedSlices = unlistedRemainder.filterSlices.filter(s => s.status === 'published')
    expect(publishedSlices).toHaveLength(1)
    expect(15 - publishedSlices[0]!.distinctLearnerCount).toBeGreaterThanOrEqual(ORG_COHORT_MIN_DISTINCT_LEARNERS)

    // Case 4 (P1 #2): 15-learner population with two 6-learner slices splitting parentDistinctLearnerCount (6 vs 15)
    // Must still reconcile cross-bucket against publishedPopulation (15) & cohortTotal (15) so 15 - 6 - 6 = 3 is NOT exposed!
    const splitParentBuckets = projectAnonymizedCohortDashboard(makeDashboardInput({
      cohortTotalDistinctLearners: 15,
      publishedPopulation: { distinctLearnerCount: 15, masteryRatePercent: 70, retention30dRatePercent: 60, activeWeeklyRatePercent: 80, medianSessionsCompleted: 6 },
      filterSlices: [
        { sliceId: 'slice-01', label: 'Group A', partitionId: 'part-01', partitionRelation: 'disjoint_of_declared_parent', distinctLearnerCount: 6, parentDistinctLearnerCount: 6, masteryRatePercent: 71, retention30dRatePercent: 61, activeWeeklyRatePercent: 81 },
        { sliceId: 'slice-02', label: 'Group B', partitionId: 'part-01', partitionRelation: 'disjoint_of_declared_parent', distinctLearnerCount: 6, parentDistinctLearnerCount: 15, masteryRatePercent: 72, retention30dRatePercent: 62, activeWeeklyRatePercent: 82 },
      ],
      trackCells: [],
    }))
    expect(splitParentBuckets.status).toBe('published')
    if (splitParentBuckets.status !== 'published') throw new Error('expected published')
    const splitPublished = splitParentBuckets.filterSlices.filter(s => s.status === 'published')
    expect(splitPublished).toHaveLength(1)
    expect(15 - splitPublished[0]!.distinctLearnerCount).toBeGreaterThanOrEqual(ORG_COHORT_MIN_DISTINCT_LEARNERS)

    // Case 5 (P1 #2): sum > publishedTotal / parentTotal in disjoint partition -> fail-closed (suppress ALL in partition, never skip!)
    const overSumPopulation = projectAnonymizedCohortDashboard(makeDashboardInput({
      cohortTotalDistinctLearners: 15,
      publishedPopulation: { distinctLearnerCount: 15, masteryRatePercent: 70, retention30dRatePercent: 60, activeWeeklyRatePercent: 80, medianSessionsCompleted: 6 },
      filterSlices: [
        { sliceId: 'slice-01', label: 'Group A', partitionId: 'part-01', partitionRelation: 'disjoint_of_published_population', distinctLearnerCount: 10, masteryRatePercent: 71, retention30dRatePercent: 61, activeWeeklyRatePercent: 81 },
        { sliceId: 'slice-02', label: 'Group B', partitionId: 'part-01', partitionRelation: 'disjoint_of_published_population', distinctLearnerCount: 10, masteryRatePercent: 72, retention30dRatePercent: 62, activeWeeklyRatePercent: 82 },
      ],
      trackCells: [],
    }))
    expect(overSumPopulation.status).toBe('published')
    if (overSumPopulation.status !== 'published') throw new Error('expected published')
    expect(overSumPopulation.filterSlices).toEqual([
      { sliceId: 'slice-suppressed-1', status: 'insufficient_data_suppressed' },
      { sliceId: 'slice-suppressed-2', status: 'insufficient_data_suppressed' },
    ])

    const overSumDeclaredParent = projectAnonymizedCohortDashboard(makeDashboardInput({
      cohortTotalDistinctLearners: 20,
      publishedPopulation: { distinctLearnerCount: 20, masteryRatePercent: 75, retention30dRatePercent: 65, activeWeeklyRatePercent: 85, medianSessionsCompleted: 7 },
      filterSlices: [
        { sliceId: 'slice-01', label: 'Group A', partitionId: 'part-01', partitionRelation: 'disjoint_of_declared_parent', distinctLearnerCount: 7, parentDistinctLearnerCount: 12, masteryRatePercent: 71, retention30dRatePercent: 61, activeWeeklyRatePercent: 81 },
        { sliceId: 'slice-02', label: 'Group B', partitionId: 'part-01', partitionRelation: 'disjoint_of_declared_parent', distinctLearnerCount: 7, parentDistinctLearnerCount: 12, masteryRatePercent: 72, retention30dRatePercent: 62, activeWeeklyRatePercent: 82 },
      ],
      trackCells: [],
    }))
    expect(overSumDeclaredParent.status).toBe('published')
    if (overSumDeclaredParent.status !== 'published') throw new Error('expected published')
    expect(overSumDeclaredParent.filterSlices.every(s => s.status === 'insufficient_data_suppressed')).toBe(true)

    // Case 6 (P1 #2): ambiguous/mixed partitionRelation inside same partitionId -> fail-closed (suppress ALL)
    const mixedRelation = projectAnonymizedCohortDashboard(makeDashboardInput({
      cohortTotalDistinctLearners: 15,
      publishedPopulation: { distinctLearnerCount: 15, masteryRatePercent: 70, retention30dRatePercent: 60, activeWeeklyRatePercent: 80, medianSessionsCompleted: 6 },
      filterSlices: [
        { sliceId: 'slice-01', label: 'Group A', partitionId: 'part-01', partitionRelation: 'disjoint_of_published_population', distinctLearnerCount: 6, masteryRatePercent: 71, retention30dRatePercent: 61, activeWeeklyRatePercent: 81 },
        { sliceId: 'slice-02', label: 'Group B', partitionId: 'part-01', partitionRelation: 'independent_overlap', distinctLearnerCount: 6, masteryRatePercent: 72, retention30dRatePercent: 62, activeWeeklyRatePercent: 82 },
      ],
      trackCells: [],
    }))
    expect(mixedRelation.status).toBe('published')
    if (mixedRelation.status !== 'published') throw new Error('expected published')
    expect(mixedRelation.filterSlices.every(s => s.status === 'insufficient_data_suppressed')).toBe(true)

    // Case 7: explicit independent_overlap tracks with overlapping enrollment (sum > population) still publish when each cell is disclosure-safe
    const overlapTracks = projectAnonymizedCohortDashboard(makeDashboardInput({
      cohortTotalDistinctLearners: 20,
      publishedPopulation: { distinctLearnerCount: 20, masteryRatePercent: 75, retention30dRatePercent: 65, activeWeeklyRatePercent: 85, medianSessionsCompleted: 7 },
      filterSlices: [],
      trackCells: [
        { trackId: 'track-01', trackTitle: 'SQL Foundations', partitionId: 'part-02', partitionRelation: 'independent_overlap', distinctLearnerCount: 15, masteryRatePercent: 80, retention30dRatePercent: 70, completionRatePercent: 90 },
        { trackId: 'track-02', trackTitle: 'Security Basics', partitionId: 'part-02', partitionRelation: 'independent_overlap', distinctLearnerCount: 12, masteryRatePercent: 74, retention30dRatePercent: 64, completionRatePercent: 85 },
      ],
    }))
    expect(overlapTracks.status).toBe('published')
    if (overlapTracks.status !== 'published') throw new Error('expected published')
    expect(overlapTracks.trackCells.every(c => c.status === 'published')).toBe(true)

    // Case 8 (Cycle 2 P1 #2): cross-surface complementary suppression when filterSlice + trackCell share disjoint partitionId part-01
    // 6-learner slice + 6-learner track in publishedTotal=15 would leave 3-learner remainder (< 5) -> MUST suppress at least one!
    const crossSurfaceRemainder = projectAnonymizedCohortDashboard(makeDashboardInput({
      cohortTotalDistinctLearners: 15,
      publishedPopulation: { distinctLearnerCount: 15, masteryRatePercent: 70, retention30dRatePercent: 60, activeWeeklyRatePercent: 80, medianSessionsCompleted: 6 },
      filterSlices: [
        { sliceId: 'slice-01', label: 'Group A', partitionId: 'part-01', partitionRelation: 'disjoint_of_published_population', distinctLearnerCount: 6, masteryRatePercent: 71, retention30dRatePercent: 61, activeWeeklyRatePercent: 81 },
      ],
      trackCells: [
        { trackId: 'track-01', trackTitle: 'Track A', partitionId: 'part-01', partitionRelation: 'disjoint_of_published_population', distinctLearnerCount: 6, masteryRatePercent: 72, retention30dRatePercent: 62, completionRatePercent: 82 },
      ],
    }))
    expect(crossSurfaceRemainder.status).toBe('published')
    if (crossSurfaceRemainder.status !== 'published') throw new Error('expected published')
    const crossPublishedSum = crossSurfaceRemainder.filterSlices.filter(s => s.status === 'published').reduce((a, s) => a + s.distinctLearnerCount, 0)
      + crossSurfaceRemainder.trackCells.filter(c => c.status === 'published').reduce((a, c) => a + c.distinctLearnerCount, 0)
    expect(crossPublishedSum).toBeLessThanOrEqual(10)
    expect(15 - crossPublishedSum === 0 || 15 - crossPublishedSum >= ORG_COHORT_MIN_DISTINCT_LEARNERS).toBe(true)
    expect(crossSurfaceRemainder.filterSlices[0]!.status === 'insufficient_data_suppressed' || crossSurfaceRemainder.trackCells[0]!.status === 'insufficient_data_suppressed').toBe(true)

    // Case 9 (Cycle 2 P1 #2): cross-surface mixed partitionRelation in shared part-01 -> suppress BOTH fail-closed
    const crossSurfaceMixed = projectAnonymizedCohortDashboard(makeDashboardInput({
      cohortTotalDistinctLearners: 15,
      publishedPopulation: { distinctLearnerCount: 15, masteryRatePercent: 70, retention30dRatePercent: 60, activeWeeklyRatePercent: 80, medianSessionsCompleted: 6 },
      filterSlices: [
        { sliceId: 'slice-01', label: 'Group A', partitionId: 'part-01', partitionRelation: 'disjoint_of_published_population', distinctLearnerCount: 6, masteryRatePercent: 71, retention30dRatePercent: 61, activeWeeklyRatePercent: 81 },
      ],
      trackCells: [
        { trackId: 'track-01', trackTitle: 'Track A', partitionId: 'part-01', partitionRelation: 'independent_overlap', distinctLearnerCount: 6, masteryRatePercent: 72, retention30dRatePercent: 62, completionRatePercent: 82 },
      ],
    }))
    expect(crossSurfaceMixed.status).toBe('published')
    if (crossSurfaceMixed.status !== 'published') throw new Error('expected published')
    expect(crossSurfaceMixed.filterSlices).toEqual([{ sliceId: 'slice-suppressed-1', status: 'insufficient_data_suppressed' }])
    expect(crossSurfaceMixed.trackCells).toEqual([{ trackId: 'track-suppressed-1', status: 'insufficient_data_suppressed' }])

    // Case 10 (Cycle 2 P1 #2): cross-surface disjoint sum (10 + 10 = 20 > publishedTotal 15) -> suppress BOTH fail-closed
    const crossSurfaceOverSum = projectAnonymizedCohortDashboard(makeDashboardInput({
      cohortTotalDistinctLearners: 15,
      publishedPopulation: { distinctLearnerCount: 15, masteryRatePercent: 70, retention30dRatePercent: 60, activeWeeklyRatePercent: 80, medianSessionsCompleted: 6 },
      filterSlices: [
        { sliceId: 'slice-01', label: 'Group A', partitionId: 'part-01', partitionRelation: 'disjoint_of_published_population', distinctLearnerCount: 10, masteryRatePercent: 71, retention30dRatePercent: 61, activeWeeklyRatePercent: 81 },
      ],
      trackCells: [
        { trackId: 'track-01', trackTitle: 'Track A', partitionId: 'part-01', partitionRelation: 'disjoint_of_published_population', distinctLearnerCount: 10, masteryRatePercent: 72, retention30dRatePercent: 62, completionRatePercent: 82 },
      ],
    }))
    expect(crossSurfaceOverSum.status).toBe('published')
    if (crossSurfaceOverSum.status !== 'published') throw new Error('expected published')
    expect(crossSurfaceOverSum.filterSlices).toEqual([{ sliceId: 'slice-suppressed-1', status: 'insufficient_data_suppressed' }])
    expect(crossSurfaceOverSum.trackCells).toEqual([{ trackId: 'track-suppressed-1', status: 'insufficient_data_suppressed' }])
  })

  it('requires server-approved aggregate labels and strictly generated numeric opaque dashboard keys, rejecting prefixed personal names and learner-token IDs', () => {
    for (const validKey of ['cohort-01', 'cohort-0042', 'slice-01', 'slice-123456789012', 'track-02', 'part-01']) {
      expect(isSafeOpaqueDashboardKey(validKey)).toBe(true)
      expect(opaqueDashboardKeySchema.safeParse(validKey).success).toBe(true)
    }
    expect(dashboardCohortKeySchema.safeParse('cohort-0042').success).toBe(true)
    expect(dashboardSliceKeySchema.safeParse('slice-01').success).toBe(true)
    expect(dashboardTrackKeySchema.safeParse('track-02').success).toBe(true)
    expect(dashboardPartitionKeySchema.safeParse('part-01').success).toBe(true)

    for (const badKey of [
      'cohort-alice-johnson',
      'slice-alice-johnson',
      'slice-bob-smith',
      'track-jane-doe',
      'track-bob-smith',
      'part-charlie-brown',
      'part-jane-doe',
      'slice-eng',
      'track-sql-01',
      'partition-01',
      'cohort-1',
      'cohort-1234567890123',
      'cohort_01',
      'slice-suppressed-1',
      'track-suppressed-1',
      'learner-01',
      'user_alice',
      'student-42',
      'slice-learner-01',
      'track-user_alice',
      'Alice Johnson',
      'Alice_Johnson',
      'alice@acme.example',
      'https://acme.example/u1',
      'issuer.example|learner-01',
      '550e8400-e29b-41d4-a716-446655440000',
      '550e8400e29b41d4a716446655440000',
      '__proto__',
    ]) {
      expect(isSafeOpaqueDashboardKey(badKey)).toBe(false)
      expect(opaqueDashboardKeySchema.safeParse(badKey).success).toBe(false)
      expect(dashboardCohortKeySchema.safeParse(badKey).success).toBe(false)
      expect(dashboardSliceKeySchema.safeParse(badKey).success).toBe(false)
      expect(dashboardTrackKeySchema.safeParse(badKey).success).toBe(false)
      expect(dashboardPartitionKeySchema.safeParse(badKey).success).toBe(false)
    }

    // Personal name ("Alice Johnson") or any unapproved aggregate label fails closed with unapproved_export_label
    // and redacts cohortId to null on BOTH publishable (>= 5) and small (< 5) slices/tracks
    const personalNameSlice = projectAnonymizedCohortDashboard(makeDashboardInput({
      approvedFilterSliceLabels: { 'slice-01': 'Engineering', 'slice-02': 'Operations' },
      filterSlices: [
        { sliceId: 'slice-01', label: 'Alice Johnson', partitionId: 'part-01', partitionRelation: 'disjoint_of_published_population', distinctLearnerCount: 12, masteryRatePercent: 79, retention30dRatePercent: 71, activeWeeklyRatePercent: 88 },
      ],
    }))
    expect(personalNameSlice).toMatchObject({
      status: 'disclosure_hold',
      cohortId: null,
      reasonCode: 'unapproved_export_label',
      publishedPopulation: null,
      filterSlices: [],
      trackCells: [],
    })
    expect(JSON.stringify(personalNameSlice)).not.toContain('Alice Johnson')
    expect(JSON.stringify(personalNameSlice)).not.toContain('cohort-01')

    const personalNameSuppressedAttempt = projectAnonymizedCohortDashboard(makeDashboardInput({
      approvedFilterSliceLabels: { 'slice-01': 'Engineering' },
      filterSlices: [
        { sliceId: 'slice-99', label: 'Alice Johnson', partitionId: 'part-01', partitionRelation: 'disjoint_of_published_population', distinctLearnerCount: 3, masteryRatePercent: 70, retention30dRatePercent: 60, activeWeeklyRatePercent: 80 },
      ],
    }))
    expect(personalNameSuppressedAttempt).toMatchObject({ status: 'disclosure_hold', cohortId: null, reasonCode: 'unapproved_export_label' })
    expect(JSON.stringify(personalNameSuppressedAttempt)).not.toContain('Alice Johnson')

    const unapprovedTrackTitle = projectAnonymizedCohortDashboard(makeDashboardInput({
      approvedTrackTitles: { 'track-01': 'SQL Foundations' },
      trackCells: [
        { trackId: 'track-01', trackTitle: 'Alice Johnson Private Plan', partitionId: 'part-02', partitionRelation: 'disjoint_of_published_population', distinctLearnerCount: 15, masteryRatePercent: 82, retention30dRatePercent: 76, completionRatePercent: 90 },
      ],
    }))
    expect(unapprovedTrackTitle).toMatchObject({ status: 'disclosure_hold', cohortId: null, reasonCode: 'unapproved_export_label' })
    expect(JSON.stringify(unapprovedTrackTitle)).not.toContain('Alice Johnson')

    // Prefixed personal names & learner-token IDs as cohortId/sliceId/trackId/partitionId fail closed with cohortId: null and zero leakage
    const badPrefixedCohort = projectAnonymizedCohortDashboard({ ...makeDashboardInput(), cohortId: 'cohort-alice-johnson' })
    expect(badPrefixedCohort).toMatchObject({ status: 'disclosure_hold', cohortId: null, reasonCode: 'invalid_dashboard_input', filterSlices: [], trackCells: [] })
    expect(JSON.stringify(badPrefixedCohort)).not.toContain('alice-johnson')

    const badPrefixedSlice = projectAnonymizedCohortDashboard({
      ...makeDashboardInput(),
      approvedFilterSliceLabels: { 'slice-alice-johnson': 'Engineering' },
      filterSlices: [{ sliceId: 'slice-alice-johnson', label: 'Engineering', partitionId: 'part-01', partitionRelation: 'disjoint_of_published_population', distinctLearnerCount: 10, masteryRatePercent: 75, retention30dRatePercent: 65, activeWeeklyRatePercent: 85 }],
    })
    expect(badPrefixedSlice).toMatchObject({ status: 'disclosure_hold', cohortId: null, reasonCode: 'invalid_dashboard_input', filterSlices: [], trackCells: [] })
    expect(JSON.stringify(badPrefixedSlice)).not.toContain('alice-johnson')

    const badPrefixedTrack = projectAnonymizedCohortDashboard({
      ...makeDashboardInput(),
      approvedTrackTitles: { 'track-bob-smith': 'SQL Foundations' },
      trackCells: [{ trackId: 'track-bob-smith', trackTitle: 'SQL Foundations', partitionId: 'part-02', partitionRelation: 'disjoint_of_published_population', distinctLearnerCount: 10, masteryRatePercent: 75, retention30dRatePercent: 65, completionRatePercent: 85 }],
    })
    expect(badPrefixedTrack).toMatchObject({ status: 'disclosure_hold', cohortId: null, reasonCode: 'invalid_dashboard_input', filterSlices: [], trackCells: [] })
    expect(JSON.stringify(badPrefixedTrack)).not.toContain('bob-smith')

    const badPrefixedPart = projectAnonymizedCohortDashboard({
      ...makeDashboardInput(),
      filterSlices: [{ sliceId: 'slice-01', label: 'Engineering', partitionId: 'part-jane-doe', partitionRelation: 'disjoint_of_published_population', distinctLearnerCount: 10, masteryRatePercent: 75, retention30dRatePercent: 65, activeWeeklyRatePercent: 85 }],
    })
    expect(badPrefixedPart).toMatchObject({ status: 'disclosure_hold', cohortId: null, reasonCode: 'invalid_dashboard_input', filterSlices: [], trackCells: [] })
    expect(JSON.stringify(badPrefixedPart)).not.toContain('jane-doe')

    for (const tokenKey of ['learner-01', 'user_alice', 'slice-learner-01', 'alice-johnson']) {
      const badSliceKey = projectAnonymizedCohortDashboard({
        ...makeDashboardInput(),
        approvedFilterSliceLabels: { [tokenKey]: 'Engineering' },
        filterSlices: [{ sliceId: tokenKey, label: 'Engineering', partitionId: 'part-01', partitionRelation: 'disjoint_of_published_population', distinctLearnerCount: 3, masteryRatePercent: 70, retention30dRatePercent: 60, activeWeeklyRatePercent: 80 }],
      })
      expect(badSliceKey).toMatchObject({ status: 'disclosure_hold', cohortId: null, reasonCode: 'invalid_dashboard_input', filterSlices: [], trackCells: [] })
      expect(JSON.stringify(badSliceKey)).not.toContain(tokenKey)

      const badTrackKey = projectAnonymizedCohortDashboard({
        ...makeDashboardInput(),
        approvedTrackTitles: { [tokenKey]: 'SQL Foundations' },
        trackCells: [{ trackId: tokenKey, trackTitle: 'SQL Foundations', partitionId: 'part-02', partitionRelation: 'disjoint_of_published_population', distinctLearnerCount: 3, masteryRatePercent: 70, retention30dRatePercent: 60, completionRatePercent: 80 }],
      })
      expect(badTrackKey).toMatchObject({ status: 'disclosure_hold', cohortId: null, reasonCode: 'invalid_dashboard_input', filterSlices: [], trackCells: [] })
      expect(JSON.stringify(badTrackKey)).not.toContain(tokenKey)

      const badCohortKey = projectAnonymizedCohortDashboard({
        ...makeDashboardInput(),
        cohortId: tokenKey,
      })
      expect(badCohortKey).toMatchObject({ status: 'disclosure_hold', cohortId: null, reasonCode: 'invalid_dashboard_input', filterSlices: [], trackCells: [] })
      expect(JSON.stringify(badCohortKey)).not.toContain(tokenKey)
    }
  })

  it('rejects emails, URLs, IPv4/IPv6 addresses, and learner identifier tokens in cohort slice labels and track titles', () => {
    expect(isSafeAnonymizedCohortLabel('Engineering')).toBe(true)
    expect(isSafeAnonymizedCohortLabel('Module 1: SQL Foundations')).toBe(true)
    for (const unsafeLabel of [
      'alice@acme-academy.example',
      'https://acme.example/learner',
      'http://internal.example',
      'mailto:alice@acme.example',
      'ftp://files.acme.example',
      'tel:+15551234567',
      'data:text/plain,hello',
      '192.168.1.42',
      '2001:db8::1',
      '::1',
      '2001:0db8:85a3:0000:0000:8a2e:0370:7334',
      'issuer.example|learner-01',
      'Track learner-01',
      'user_alice',
      '550e8400-e29b-41d4-a716-446655440000',
    ]) {
      expect(isSafeAnonymizedCohortLabel(unsafeLabel)).toBe(false)
      const sliceAttempt = projectAnonymizedCohortDashboard(makeDashboardInput({
        filterSlices: [{ sliceId: 'slice-99', label: unsafeLabel, partitionId: 'part-01', partitionRelation: 'disjoint_of_published_population', distinctLearnerCount: 3, masteryRatePercent: 70, retention30dRatePercent: 60, activeWeeklyRatePercent: 80 }],
      }))
      expect(sliceAttempt).toMatchObject({ status: 'disclosure_hold', cohortId: null, reasonCode: 'invalid_dashboard_input', publishedPopulation: null, filterSlices: [], trackCells: [] })

      const trackAttempt = projectAnonymizedCohortDashboard(makeDashboardInput({
        trackCells: [{ trackId: 'track-99', trackTitle: unsafeLabel, partitionId: 'part-02', partitionRelation: 'disjoint_of_published_population', distinctLearnerCount: 3, masteryRatePercent: 70, retention30dRatePercent: 60, completionRatePercent: 80 }],
      }))
      expect(trackAttempt).toMatchObject({ status: 'disclosure_hold', cohortId: null, reasonCode: 'invalid_dashboard_input', publishedPopulation: null, filterSlices: [], trackCells: [] })
    }
  })

  it('fails closed with learn20_forbidden_field when cohort analytics payloads contain Learn Standard #20 assessment keys', () => {
    for (const key of M3_LEARN_STANDARD_20_FORBIDDEN_KEYS) {
      expect(ORG_COHORT_FORBIDDEN_LEARN20_KEYS).toContain(key)
    }
    expect(ORG_COHORT_FORBIDDEN_LEARN20_KEYS).toContain('answerKey')
    expect(ORG_COHORT_FORBIDDEN_LEARN20_KEYS).toContain('rubricCriteria')
    expect(ORG_COHORT_FORBIDDEN_LEARN20_KEYS).toContain('rubricSnapshot')
    expect(ORG_COHORT_FORBIDDEN_LEARN20_KEYS).toContain('criteria')
    expect(ORG_COHORT_FORBIDDEN_LEARN20_KEYS).toContain('criterionWeights')
    expect(ORG_COHORT_FORBIDDEN_LEARN20_KEYS).toContain('criterionResults')
    expect(ORG_COHORT_FORBIDDEN_LEARN20_KEYS).toContain('heldOutPrompt')
    expect(containsLearn20ForbiddenKeys(makeDashboardInput())).toBe(false)

    for (const forbiddenPayload of [
      { ...makeDashboardInput(), answerKey: 'B' },
      { ...makeDashboardInput(), nested: { rubric_criteria: ['cite primary source'] } },
      { ...makeDashboardInput(), nested: { rubricSnapshot: { version: 2 } } },
      { ...makeDashboardInput(), nested: { criteria: ['explain tradeoffs'] } },
      { ...makeDashboardInput(), nested: { criterionWeights: { accuracy: 0.6 } } },
      { ...makeDashboardInput(), nested: { criterionResults: [{ passed: true }] } },
      { ...makeDashboardInput(), nested: { 'held-out-prompt': 'hidden prompt' } },
      { ...makeDashboardInput(), nested: { scoringPrompt: 'score 0..4', rubricVersion: 'v2' } },
      { ...makeDashboardInput(), nested: { referenceSolution: 'SELECT 1', scorerVersion: 's1' } },
    ]) {
      expect(containsLearn20ForbiddenKeys(forbiddenPayload)).toBe(true)
      expect(projectAnonymizedCohortDashboard(forbiddenPayload)).toMatchObject({
        status: 'disclosure_hold',
        reasonCode: 'learn20_forbidden_field',
        publishedPopulation: null,
        filterSlices: [],
        trackCells: [],
      })
    }
  })
})

describe('M5-03A Org BYOK envelope metadata & mandatory ZDR fail-closed routing', () => {
  it('validates strict org BYOK AAD metadata using keyId and rejects plaintext key properties', () => {
    const cred = makeOrgCredential()
    expect(orgByokEnvelopeMetadataSchema.safeParse(cred).success).toBe(true)
    expect(orgByokEnvelopeMetadataSchema.safeParse({ ...cred, credentialId: 'legacy-field' }).success).toBe(false)
    expect(orgByokEnvelopeMetadataSchema.safeParse({ ...cred, apiKey: 'fixture-key-value' }).success).toBe(false)
    expect(orgByokEnvelopeMetadataSchema.safeParse({ ...cred, rawSecret: 'fixture-secret-value' }).success).toBe(false)
    expect(orgByokEnvelopeMetadataSchema.safeParse({ ...cred, purpose: 'personal_byok_v1' }).success).toBe(false)
    expect(orgByokEnvelopeMetadataSchema.safeParse({ ...cred, zdrVerified: true, zdrVerifiedAtMs: null }).success).toBe(false)

    const aadA = buildOrgByokAadDescriptor(cred)
    const aadB = buildOrgByokAadDescriptor(makeOrgCredential({ orgId: 'org-fixture-02' }))
    const aadC = buildOrgByokAadDescriptor(makeOrgCredential({ keyId: 'cred-fixture-02' }))
    expect(aadA).toContain('org_byok_v1')
    expect(aadA).toContain('cred-fixture-01')
    expect(aadA).not.toBe(aadB)
    expect(aadA).not.toBe(aadC)
  })

  it('overrides personal/open-weight/hosted preferences when mandatoryZdr is enabled and enforces strict ZDR flags', () => {
    for (const requestedLane of ['personal_byok', 'open_weight_default', 'hosted_budds', 'budds_bridge', 'remote_mcp'] as const) {
      const decision = resolveOrgInferenceRoutingPolicy({
        orgId: 'org-fixture-01',
        orgStatus: 'active',
        mandatoryZdr: true,
        requestedLane,
        requestedModel: 'anthropic/claude-sonnet-5.5',
        orgCredential: makeOrgCredential({ provider: 'openrouter' }),
        nowMs: BASE_NOW_MS,
      })
      expect(decision).toEqual({
        allowed: true,
        reasonCode: 'allowed_org_byok_mandatory_zdr',
        effectiveLane: 'org_byok',
        overrodeRequestedLane: true,
        orgId: 'org-fixture-01',
        provider: 'openrouter',
        keyId: 'cred-fixture-01',
        keyVersion: 2,
        model: 'anthropic/claude-sonnet-5.5',
        requireZeroDataRetention: true,
        denyProviderDataCollection: true,
        allowProviderFallback: false,
        allowPayloadLogging: false,
        allowGatewayCache: false,
      })
    }
  })

  it('fails closed with zero silent fallback on inactive org, missing allowlist, stale verification, openrouter/auto, cross-provider mismatch, or revoked key', () => {
    const base = {
      orgId: 'org-fixture-01',
      orgStatus: 'active' as const,
      mandatoryZdr: true,
      requestedLane: 'open_weight_default' as const,
      requestedModel: 'anthropic/claude-sonnet-5.5',
      orgCredential: makeOrgCredential(),
      nowMs: BASE_NOW_MS,
    }

    const cases = [
      [{ ...base, orgStatus: 'suspended' as const }, 'org_inactive'],
      [{ ...base, orgStatus: 'archived' as const }, 'org_inactive'],
      [{ ...base, orgCredential: null }, 'org_credential_missing'],
      [{ ...base, orgCredential: makeOrgCredential({ orgId: 'org-fixture-02' }) }, 'org_credential_cross_org_mismatch'],
      [{ ...base, orgCredential: makeOrgCredential({ status: 'revoked' }) }, 'org_credential_revoked'],
      [{ ...base, orgCredential: makeOrgCredential({ status: 'rotated' }) }, 'org_credential_rotated'],
      [{ ...base, orgCredential: makeOrgCredential({ zdrVerified: false, zdrVerifiedAtMs: null }) }, 'zdr_verification_missing'],
      [{ ...base, orgCredential: makeOrgCredential({ zdrVerified: false, zdrVerifiedAtMs: BASE_NOW_MS - 1_000 }) }, 'zdr_verification_missing'],
      [{ ...base, orgCredential: makeOrgCredential({ zdrVerifiedAtMs: BASE_NOW_MS - ORG_ZDR_DEFAULT_MAX_VERIFICATION_AGE_MS - 1 }) }, 'zdr_verification_stale'],
      [{ ...base, orgCredential: makeOrgCredential({ zdrVerifiedAtMs: BASE_NOW_MS + 1_000 }) }, 'zdr_verification_stale'],
      [{ ...base, requestedModel: 'openrouter/auto' }, 'zdr_provider_or_model_unsupported'],
      [{ ...base, requestedModel: 'meta-llama/llama-4-scout:free' }, 'zdr_provider_or_model_unsupported'],
      [{ ...base, requestedModel: 'anthropic/claude-sonnet-5.5:extended' }, 'zdr_provider_or_model_unsupported'],
      [{ ...base, orgCredential: makeOrgCredential({ provider: 'openai', allowedModels: ['gpt-5.4-mini'] }), requestedModel: 'claude-sonnet-5-5' }, 'zdr_provider_or_model_unsupported'],
      [{ ...base, orgCredential: makeOrgCredential({ allowedModels: undefined }) }, 'zdr_allowlist_required'],
      [{ ...base, orgCredential: makeOrgCredential({ allowedModels: [] }) }, 'invalid_routing_request'],
      [{ ...base, orgCredential: makeOrgCredential({ allowedModels: ['anthropic/claude-sonnet-5.5', 'openrouter/auto'] }) }, 'zdr_provider_or_model_unsupported'],
      [{ ...base, orgCredential: makeOrgCredential({ allowedModels: ['openai/gpt-5.4-mini'] }) }, 'zdr_model_not_in_org_allowlist'],
    ] as const

    for (const [input, expectedReason] of cases) {
      const decision = resolveOrgInferenceRoutingPolicy(input)
      expect(decision).toEqual({
        allowed: false,
        reasonCode: expectedReason,
        effectiveLane: null,
        overrodeRequestedLane: false,
        requireZeroDataRetention: true,
        denyProviderDataCollection: true,
        allowProviderFallback: false,
        allowPayloadLogging: false,
        allowGatewayCache: false,
      })
    }

    expect(isOrgZdrProviderModelSupported('openrouter', 'anthropic/claude-sonnet-5.5')).toBe(true)
    expect(isOrgZdrProviderModelSupported('openrouter', 'openrouter/auto')).toBe(false)
    expect(isOrgZdrProviderModelSupported('openrouter', 'qwen/qwen3-32b:free')).toBe(false)
    expect(isOrgZdrProviderModelSupported('openrouter', 'anthropic/claude-sonnet-5.5:extended')).toBe(false)
    expect(isOrgZdrProviderModelSupported('openrouter', 'anthropic/claude-sonnet-5.5:online')).toBe(false)
    expect(isOrgZdrProviderModelSupported('openai', 'gpt-5.4-mini')).toBe(true)
    expect(isOrgZdrProviderModelSupported('anthropic', 'claude-sonnet-5-5')).toBe(true)
    expect(isOrgZdrProviderModelSupported('gemini', 'gemini-4-neon')).toBe(true)

    // Non-mandatory ZDR allows non-org lanes cleanly on active orgs and fails closed on inactive orgs
    const nonZdrOpenWeight = resolveOrgInferenceRoutingPolicy({
      orgId: 'org-fixture-01',
      orgStatus: 'active',
      mandatoryZdr: false,
      requestedLane: 'open_weight_default',
      requestedModel: 'qwen/qwen3-32b',
      orgCredential: null,
      nowMs: BASE_NOW_MS,
    })
    expect(nonZdrOpenWeight).toMatchObject({
      allowed: true,
      effectiveLane: 'open_weight_default',
      overrodeRequestedLane: false,
      requireZeroDataRetention: false,
    })

    expect(resolveOrgInferenceRoutingPolicy({
      orgId: 'org-fixture-01',
      orgStatus: 'suspended',
      mandatoryZdr: false,
      requestedLane: 'open_weight_default',
      requestedModel: 'qwen/qwen3-32b',
      orgCredential: null,
      nowMs: BASE_NOW_MS,
    })).toMatchObject({ allowed: false, reasonCode: 'org_inactive', effectiveLane: null })

    // Standard org_byok (mandatoryZdr: false) still rejects cross-provider model mismatches & openrouter/auto
    expect(resolveOrgInferenceRoutingPolicy({
      orgId: 'org-fixture-01',
      orgStatus: 'active',
      mandatoryZdr: false,
      requestedLane: 'org_byok',
      requestedModel: 'claude-sonnet-5-5',
      orgCredential: makeOrgCredential({ provider: 'openai', allowedModels: undefined }),
      nowMs: BASE_NOW_MS,
    })).toMatchObject({ allowed: false, reasonCode: 'zdr_provider_or_model_unsupported', effectiveLane: null })

    // Standard org_byok checks zdrVerifiedAtMs freshness before emitting requireZeroDataRetention: true
    expect(resolveOrgInferenceRoutingPolicy({
      orgId: 'org-fixture-01',
      orgStatus: 'active',
      mandatoryZdr: false,
      requestedLane: 'org_byok',
      requestedModel: 'anthropic/claude-sonnet-5.5',
      orgCredential: makeOrgCredential({ zdrVerified: true, zdrVerifiedAtMs: BASE_NOW_MS - ORG_ZDR_DEFAULT_MAX_VERIFICATION_AGE_MS - 1 }),
      nowMs: BASE_NOW_MS,
    })).toMatchObject({ allowed: true, reasonCode: 'allowed_org_byok_standard', requireZeroDataRetention: false })

    expect(resolveOrgInferenceRoutingPolicy({
      orgId: 'org-fixture-01',
      orgStatus: 'active',
      mandatoryZdr: false,
      requestedLane: 'org_byok',
      requestedModel: 'anthropic/claude-sonnet-5.5',
      orgCredential: makeOrgCredential({ zdrVerified: true, zdrVerifiedAtMs: BASE_NOW_MS - 1_000 }),
      nowMs: BASE_NOW_MS,
    })).toMatchObject({ allowed: true, reasonCode: 'allowed_org_byok_standard', requireZeroDataRetention: true })

    const nonZdrRevokedOrgByok = resolveOrgInferenceRoutingPolicy({
      orgId: 'org-fixture-01',
      orgStatus: 'active',
      mandatoryZdr: false,
      requestedLane: 'org_byok',
      requestedModel: 'anthropic/claude-sonnet-5.5',
      orgCredential: makeOrgCredential({ status: 'revoked' }),
      nowMs: BASE_NOW_MS,
    })
    expect(nonZdrRevokedOrgByok).toMatchObject({
      allowed: false,
      reasonCode: 'org_credential_revoked',
      effectiveLane: null,
    })
  })
})

describe('M5-03A verified SSO identity linking & org-scoped idempotent SCIM transitions', () => {
  it('enforces tenant domain match, idpIssuer, protocol parity, revoked-subject fail-closed, and rejects implicit email merging', () => {
    expect(orgSsoIdentityBindingSchema.safeParse(makeSsoBinding()).success).toBe(true)
    const baseSso = {
      orgId: 'org-fixture-01',
      idpId: 'idp-fixture-01',
      idpIssuer: DEFAULT_IDP_ISSUER,
      externalSubject: 'subj-fixture-01',
      protocol: 'oidc' as const,
      verifiedEmail: 'learner@acme-academy.example',
      verifiedEmailDomain: 'acme-academy.example',
      allowedTenantDomains: [...DEFAULT_TENANT_DOMAINS],
      authenticatedPersonalTokenIdentifier: null as string | null,
      explicitLinkAuthorized: false,
      existingBindingsForTuple: [] as OrgSsoIdentityBinding[],
      existingPersonalAccountMatchedByEmailOnly: false,
      nowMs: BASE_NOW_MS,
    }

    // Domain mismatch between verifiedEmail and verifiedEmailDomain -> rejected
    expect(evaluateSsoIdentityLink({
      ...baseSso,
      verifiedEmail: 'learner@other.example',
      verifiedEmailDomain: 'acme-academy.example',
    })).toEqual({ allowed: false, action: 'reject', reasonCode: 'verified_email_domain_mismatch', canonicalTokenIdentifier: null })

    // External email domain not in allowedTenantDomains -> rejected
    expect(evaluateSsoIdentityLink({
      ...baseSso,
      verifiedEmail: 'learner@external.example',
      verifiedEmailDomain: 'external.example',
    })).toEqual({ allowed: false, action: 'reject', reasonCode: 'tenant_domain_not_allowed', canonicalTokenIdentifier: null })

    // Protocol mismatch (oidc login against saml2 binding and vice versa) -> rejected
    expect(evaluateSsoIdentityLink({
      ...baseSso,
      protocol: 'oidc',
      existingBindingsForTuple: [makeSsoBinding({ protocol: 'saml2' })],
    })).toEqual({ allowed: false, action: 'reject', reasonCode: 'binding_protocol_mismatch', canonicalTokenIdentifier: null })

    expect(evaluateSsoIdentityLink({
      ...baseSso,
      protocol: 'saml2',
      existingBindingsForTuple: [makeSsoBinding({ protocol: 'oidc' })],
    })).toEqual({ allowed: false, action: 'reject', reasonCode: 'binding_protocol_mismatch', canonicalTokenIdentifier: null })

    // idpIssuer mismatch -> rejected
    expect(evaluateSsoIdentityLink({
      ...baseSso,
      idpIssuer: 'https://other-idp.acme-academy.example',
      existingBindingsForTuple: [makeSsoBinding({ idpIssuer: DEFAULT_IDP_ISSUER })],
    })).toEqual({ allowed: false, action: 'reject', reasonCode: 'binding_tuple_mismatch', canonicalTokenIdentifier: null })

    // Revoked external subject with no active binding fails closed unless explicitly re-authorized
    expect(evaluateSsoIdentityLink({
      ...baseSso,
      existingBindingsForTuple: [makeSsoBinding({ bindingId: 'bind-revoked', status: 'revoked', revokedAtMs: BASE_NOW_MS - 1_000 })],
    })).toEqual({ allowed: false, action: 'reject', reasonCode: 'external_subject_revoked', canonicalTokenIdentifier: null })

    expect(evaluateSsoIdentityLink({
      ...baseSso,
      explicitReauthorizeRevokedSubject: true,
      existingBindingsForTuple: [makeSsoBinding({ bindingId: 'bind-revoked', status: 'revoked', revokedAtMs: BASE_NOW_MS - 1_000 })],
    })).toMatchObject({ allowed: true, action: 'provision_new_account_and_bind', reasonCode: 'new_verified_sso_binding' })

    // Implicit email-only merge onto existing personal account -> rejected
    const implicitMerge = evaluateSsoIdentityLink({
      ...baseSso,
      authenticatedPersonalTokenIdentifier: 'issuer.example|learner-01',
      explicitLinkAuthorized: false,
      existingPersonalAccountMatchedByEmailOnly: true,
    })
    expect(implicitMerge).toEqual({
      allowed: false,
      action: 'reject',
      reasonCode: 'implicit_email_or_domain_merge_forbidden',
      canonicalTokenIdentifier: null,
    })

    // Ambiguous duplicate active bindings for same (orgId, idpId, idpIssuer, externalSubject, protocol) -> rejected
    const duplicate = evaluateSsoIdentityLink({
      ...baseSso,
      protocol: 'saml2',
      existingBindingsForTuple: [
        makeSsoBinding({ bindingId: 'bind-fixture-01', protocol: 'saml2', canonicalTokenIdentifier: 'issuer.example|learner-01' }),
        makeSsoBinding({ bindingId: 'bind-fixture-02', protocol: 'saml2', canonicalTokenIdentifier: 'issuer.example|learner-02' }),
      ],
    })
    expect(duplicate).toEqual({
      allowed: false,
      action: 'reject',
      reasonCode: 'ambiguous_duplicate_external_subject',
      canonicalTokenIdentifier: null,
    })

    // Explicit authorized link preserves canonical personal tokenIdentifier
    const explicitLink = evaluateSsoIdentityLink({
      ...baseSso,
      authenticatedPersonalTokenIdentifier: 'issuer.example|learner-01',
      explicitLinkAuthorized: true,
      existingPersonalAccountMatchedByEmailOnly: true,
    })
    expect(explicitLink).toEqual({
      allowed: true,
      action: 'link_to_existing_personal_account',
      reasonCode: 'explicit_verified_link_authorized',
      orgId: 'org-fixture-01',
      idpId: 'idp-fixture-01',
      idpIssuer: DEFAULT_IDP_ISSUER,
      externalSubject: 'subj-fixture-01',
      canonicalTokenIdentifier: 'issuer.example|learner-01',
      bindingId: null,
      preservedPersonalIdentity: true,
    })

    // Existing single active verified binding authenticates while ignoring historical revoked bindings
    const existing = evaluateSsoIdentityLink({
      ...baseSso,
      existingBindingsForTuple: [
        makeSsoBinding({ bindingId: 'bind-old', status: 'revoked', revokedAtMs: BASE_NOW_MS - 10_000 }),
        makeSsoBinding({ bindingId: 'bind-active', status: 'active' }),
      ],
    })
    expect(existing).toMatchObject({
      allowed: true,
      action: 'authenticate_existing_binding',
      canonicalTokenIdentifier: 'issuer.example|learner-01',
      bindingId: 'bind-active',
      preservedPersonalIdentity: true,
    })

    // Cross-account hijack attempt against an already-bound subject -> rejected
    const hijack = evaluateSsoIdentityLink({
      ...baseSso,
      authenticatedPersonalTokenIdentifier: 'issuer.example|learner-02',
      explicitLinkAuthorized: true,
      existingBindingsForTuple: [makeSsoBinding({ canonicalTokenIdentifier: 'issuer.example|learner-01' })],
    })
    expect(hijack).toMatchObject({
      allowed: false,
      action: 'reject',
      reasonCode: 'external_subject_bound_to_different_account',
      canonicalTokenIdentifier: null,
    })

    // Brand-new verified subject without email match provisions fresh account + binding
    const freshProvision = evaluateSsoIdentityLink({
      ...baseSso,
      externalSubject: 'subj-fixture-new',
      protocol: 'saml2',
    })
    expect(freshProvision).toMatchObject({
      allowed: true,
      action: 'provision_new_account_and_bind',
      reasonCode: 'new_verified_sso_binding',
      preservedPersonalIdentity: true,
    })
  })

  it('runs idempotent SCIM provisioning, seat reassignment, and strictly org-scoped SCIM deprovisioning with complete 5-tuple binding enforcement', () => {
    const defaultVerifiedBinding = {
      idpId: 'idp-fixture-01',
      idpIssuer: DEFAULT_IDP_ISSUER,
      protocol: 'oidc' as const,
      externalSubject: 'subj-fixture-01',
    }
    const baseProv = {
      idempotencyKey: 'op-01',
      transitionType: 'provision' as const,
      orgId: 'org-fixture-01',
      verifiedBinding: defaultVerifiedBinding,
      canonicalTokenIdentifier: 'issuer.example|learner-01',
      targetRole: 'org_learner' as const,
      existingMembership: null as OrgMembership | null,
      allocatedSeat: null as OrgSeatAllocation | null,
      existingSsoBindings: [] as OrgSsoIdentityBinding[],
      activeOrgSeatCount: 10,
      orgSeatLimit: 25,
      nowMs: BASE_NOW_MS,
    }

    expect(evaluateScimProvision({ ...baseProv, activeOrgSeatCount: 25 })).toEqual({ ok: false, reasonCode: 'seat_limit_exceeded' })

    // P1 #3: SCIM provision validates exact (orgId, idpId, idpIssuer, protocol, externalSubject) against active bindings
    expect(evaluateScimProvision({
      ...baseProv,
      verifiedBinding: { ...defaultVerifiedBinding, idpIssuer: 'https://new-idp.example' },
      existingSsoBindings: [makeSsoBinding({ idpIssuer: 'https://old-idp.example', protocol: 'oidc' })],
    })).toEqual({ ok: false, reasonCode: 'binding_issuer_mismatch' })

    expect(evaluateScimProvision({
      ...baseProv,
      verifiedBinding: { ...defaultVerifiedBinding, protocol: 'oidc' },
      existingSsoBindings: [makeSsoBinding({ protocol: 'saml2' })],
    })).toEqual({ ok: false, reasonCode: 'binding_protocol_mismatch' })

    expect(evaluateScimProvision({
      ...baseProv,
      verifiedBinding: { ...defaultVerifiedBinding, protocol: 'saml2' },
      existingSsoBindings: [makeSsoBinding({ protocol: 'oidc' })],
    })).toEqual({ ok: false, reasonCode: 'binding_protocol_mismatch' })

    // Revoked old-issuer/protocol binding does NOT block provisioning under the new issuer/protocol
    expect(evaluateScimProvision({
      ...baseProv,
      verifiedBinding: { ...defaultVerifiedBinding, idpIssuer: 'https://new-idp.example', protocol: 'saml2' },
      existingSsoBindings: [makeSsoBinding({ idpIssuer: 'https://old-idp.example', protocol: 'oidc', status: 'revoked', revokedAtMs: BASE_NOW_MS - 1_000 })],
    })).toMatchObject({ ok: true, idempotentNoOp: false, nextMembershipStatus: 'active' })

    // Cross-learner allocatedSeat, revoked seat, and expired seat fail closed
    expect(evaluateScimProvision({
      ...baseProv,
      allocatedSeat: makeSeat({ seatId: 'seat-other', assignedTokenIdentifier: 'issuer.example|learner-02' }),
    })).toEqual({ ok: false, reasonCode: 'seat_principal_mismatch' })

    expect(evaluateScimProvision({
      ...baseProv,
      allocatedSeat: makeSeat({ seatId: 'seat-rev', status: 'revoked', assignedTokenIdentifier: null, revokedAtMs: BASE_NOW_MS - 1_000 }),
    })).toEqual({ ok: false, reasonCode: 'seat_revoked' })

    expect(evaluateScimProvision({
      ...baseProv,
      allocatedSeat: makeSeat({ seatId: 'seat-exp-status', status: 'expired' }),
    })).toEqual({ ok: false, reasonCode: 'seat_expired' })

    expect(evaluateScimProvision({
      ...baseProv,
      allocatedSeat: makeSeat({ seatId: 'seat-exp-ts', expiresAtMs: BASE_NOW_MS }),
    })).toEqual({ ok: false, reasonCode: 'seat_expired' })

    // Terminal suspend rejection on offboarded and revoked memberships (with valid active binding authority)
    expect(evaluateScimProvision({
      ...baseProv,
      transitionType: 'suspend',
      existingMembership: makeMembership({ status: 'offboarded', seatId: null, offboardedAtMs: BASE_NOW_MS - 500 }),
      existingSsoBindings: [makeSsoBinding()],
    })).toEqual({ ok: false, reasonCode: 'membership_terminal_state' })

    expect(evaluateScimProvision({
      ...baseProv,
      transitionType: 'suspend',
      existingMembership: makeMembership({ status: 'revoked', seatId: null, revokedAtMs: BASE_NOW_MS - 500 }),
      existingSsoBindings: [makeSsoBinding()],
    })).toEqual({ ok: false, reasonCode: 'membership_terminal_state' })

    // Re-provisioning a suspended membership NEVER reuses stale existingMembership.seatId (requires active binding authority)
    expect(evaluateScimProvision({
      ...baseProv,
      existingMembership: makeMembership({ status: 'suspended', seatId: 'seat-stale-01' }),
      allocatedSeat: null,
      existingSsoBindings: [makeSsoBinding()],
    })).toMatchObject({ ok: true, idempotentNoOp: false, nextMembershipStatus: 'active', seatId: null, seatReassignedFrom: null })

    expect(evaluateScimProvision({
      ...baseProv,
      existingMembership: makeMembership({ status: 'suspended', seatId: 'seat-stale-01' }),
      allocatedSeat: makeSeat({ seatId: 'seat-fresh-02', status: 'unassigned', assignedTokenIdentifier: null, expiresAtMs: null }),
      existingSsoBindings: [makeSsoBinding()],
    })).toMatchObject({ ok: true, idempotentNoOp: false, nextMembershipStatus: 'active', seatId: 'seat-fresh-02', seatReassignedFrom: null })

    // Cycle 2 P1 #3: Initial provision with no existing membership/binding succeeds; existing-member provision, update_role, and suspend
    // MUST fail closed when active exact 5-tuple binding authority is missing, revoked-only, unlinked, or mismatched!
    expect(evaluateScimProvision({ ...baseProv, existingMembership: null, existingSsoBindings: [] })).toMatchObject({
      ok: true,
      idempotentNoOp: false,
      nextMembershipStatus: 'active',
    })
    for (const transitionType of ['provision', 'update_role', 'suspend'] as const) {
      expect(evaluateScimProvision({
        ...baseProv,
        transitionType,
        existingMembership: makeMembership(),
        existingSsoBindings: [],
      })).toEqual({ ok: false, reasonCode: 'binding_authority_missing' })

      expect(evaluateScimProvision({
        ...baseProv,
        transitionType,
        existingMembership: makeMembership(),
        existingSsoBindings: [makeSsoBinding({ status: 'revoked', revokedAtMs: BASE_NOW_MS - 1_000 })],
      })).toEqual({ ok: false, reasonCode: 'binding_authority_missing' })

      // Active binding for same principal under a DIFFERENT externalSubject (unlinked tuple) fails closed
      expect(evaluateScimProvision({
        ...baseProv,
        transitionType,
        existingMembership: makeMembership(),
        existingSsoBindings: [makeSsoBinding({ externalSubject: 'subj-other-99' })],
      })).toEqual({ ok: false, reasonCode: 'binding_authority_missing' })

      // Mismatched 5-tuple components against existing active binding fail closed
      expect(evaluateScimProvision({
        ...baseProv,
        transitionType,
        existingMembership: makeMembership(),
        existingSsoBindings: [makeSsoBinding({ idpId: 'idp-other-02' })],
      })).toEqual({ ok: false, reasonCode: 'binding_tuple_mismatch' })

      expect(evaluateScimProvision({
        ...baseProv,
        transitionType,
        existingMembership: makeMembership(),
        existingSsoBindings: [makeSsoBinding({ idpIssuer: 'https://other-idp.example' })],
      })).toEqual({ ok: false, reasonCode: 'binding_issuer_mismatch' })

      expect(evaluateScimProvision({
        ...baseProv,
        transitionType,
        existingMembership: makeMembership(),
        existingSsoBindings: [makeSsoBinding({ protocol: 'saml2' })],
      })).toEqual({ ok: false, reasonCode: 'binding_protocol_mismatch' })

      expect(evaluateScimProvision({
        ...baseProv,
        transitionType,
        existingMembership: makeMembership(),
        existingSsoBindings: [makeSsoBinding({ canonicalTokenIdentifier: 'issuer.example|learner-02' })],
      })).toEqual({ ok: false, reasonCode: 'principal_mismatch' })
    }

    // P2 #4: Unchanged live seat returns idempotentNoOp: true; replacement seat returns idempotentNoOp: false with new seatId & seatReassignedFrom
    const idempotentProv = evaluateScimProvision({
      ...baseProv,
      idempotencyKey: 'op-02',
      existingMembership: makeMembership(),
      allocatedSeat: makeSeat(),
      existingSsoBindings: [makeSsoBinding()],
      activeOrgSeatCount: 25,
    })
    expect(idempotentProv).toEqual({
      ok: true,
      idempotencyKey: 'op-02',
      orgId: 'org-fixture-01',
      idempotentNoOp: true,
      nextMembershipStatus: 'active',
      nextRole: 'org_learner',
      seatId: 'seat-fixture-01',
      seatReassignedFrom: null,
    })

    const replacementSeat = makeSeat({ seatId: 'seat-replacement-02' })
    const reassignedProv = evaluateScimProvision({
      ...baseProv,
      idempotencyKey: 'op-05',
      existingMembership: makeMembership({ seatId: 'seat-fixture-01' }),
      allocatedSeat: replacementSeat,
      existingSsoBindings: [makeSsoBinding()],
      activeOrgSeatCount: 25,
    })
    expect(reassignedProv).toEqual({
      ok: true,
      idempotencyKey: 'op-05',
      orgId: 'org-fixture-01',
      idempotentNoOp: false,
      nextMembershipStatus: 'active',
      nextRole: 'org_learner',
      seatId: 'seat-replacement-02',
      seatReassignedFrom: 'seat-fixture-01',
    })

    // update_role attaching a first seat to a seatless active membership enforces seat limit and is NOT an idempotent no-op
    expect(evaluateScimProvision({
      ...baseProv,
      idempotencyKey: 'op-05b',
      transitionType: 'update_role',
      existingMembership: makeMembership({ seatId: null }),
      allocatedSeat: makeSeat({ seatId: 'seat-first-01', status: 'unassigned', assignedTokenIdentifier: null, expiresAtMs: null }),
      existingSsoBindings: [makeSsoBinding()],
      activeOrgSeatCount: 25,
      orgSeatLimit: 25,
    })).toEqual({ ok: false, reasonCode: 'seat_limit_exceeded' })

    expect(evaluateScimProvision({
      ...baseProv,
      idempotencyKey: 'op-05c',
      transitionType: 'update_role',
      existingMembership: makeMembership({ seatId: null }),
      allocatedSeat: makeSeat({ seatId: 'seat-first-01', status: 'unassigned', assignedTokenIdentifier: null, expiresAtMs: null }),
      existingSsoBindings: [makeSsoBinding()],
      activeOrgSeatCount: 10,
      orgSeatLimit: 25,
    })).toEqual({
      ok: true,
      idempotencyKey: 'op-05c',
      orgId: 'org-fixture-01',
      idempotentNoOp: false,
      nextMembershipStatus: 'active',
      nextRole: 'org_learner',
      seatId: 'seat-first-01',
      seatReassignedFrom: null,
    })
    if (!reassignedProv.ok) throw new Error('expected ok')
    expect(evaluateOrgTenantAccess({
      authenticatedTokenIdentifier: 'issuer.example|learner-01',
      requestedOrgId: 'org-fixture-01',
      action: 'read',
      organization: makeOrg(),
      membership: makeMembership({ seatId: reassignedProv.seatId }),
      seat: replacementSeat,
      targetRecord: makeTargetRecord(),
      nowMs: BASE_NOW_MS,
    })).toMatchObject({ allowed: true, reasonCode: 'allowed', seatId: 'seat-replacement-02' })
    expect(evaluateOrgTenantAccess({
      authenticatedTokenIdentifier: 'issuer.example|learner-01',
      requestedOrgId: 'org-fixture-01',
      action: 'read',
      organization: makeOrg(),
      membership: makeMembership({ seatId: 'seat-fixture-01' }),
      seat: replacementSeat,
      targetRecord: makeTargetRecord(),
      nowMs: BASE_NOW_MS,
    })).toMatchObject({ allowed: false, reasonCode: 'seat_missing' })

    // Deprovision org-fixture-01 while learner is ALSO an active member of org-fixture-02 with 42 personal records,
    // a stale suspended membership references a seat recycled to learner-02, AND an IdP issuer/protocol transition
    // has active new-issuer and saml2 bindings in the SAME org (must NOT be revoked together!)
    const deprovInput = {
      idempotencyKey: 'op-03',
      orgId: 'org-fixture-01',
      verifiedBinding: {
        idpId: 'idp-fixture-01',
        idpIssuer: 'https://old-idp.example',
        protocol: 'oidc' as const,
        externalSubject: 'subj-fixture-01',
      },
      canonicalTokenIdentifier: 'issuer.example|learner-01',
      memberships: [
        makeMembership({ membershipId: 'mem-org1', orgId: 'org-fixture-01', seatId: 'seat-org1' }),
        makeMembership({ membershipId: 'mem-org1-stale', orgId: 'org-fixture-01', status: 'suspended', seatId: 'seat-recycled-other' }),
        makeMembership({ membershipId: 'mem-org2', orgId: 'org-fixture-02', seatId: 'seat-org2', role: 'org_instructor' }),
      ],
      seats: [
        makeSeat({ seatId: 'seat-org1', orgId: 'org-fixture-01' }),
        makeSeat({ seatId: 'seat-recycled-other', orgId: 'org-fixture-01', assignedTokenIdentifier: 'issuer.example|learner-02' }),
        makeSeat({ seatId: 'seat-org2', orgId: 'org-fixture-02' }),
      ],
      ssoBindings: [
        makeSsoBinding({ bindingId: 'bind-org1-old-oidc', orgId: 'org-fixture-01', idpIssuer: 'https://old-idp.example', protocol: 'oidc', externalSubject: 'subj-fixture-01' }),
        makeSsoBinding({ bindingId: 'bind-org1-new-issuer', orgId: 'org-fixture-01', idpIssuer: 'https://new-idp.example', protocol: 'oidc', externalSubject: 'subj-new-issuer-01' }),
        makeSsoBinding({ bindingId: 'bind-org1-old-saml2', orgId: 'org-fixture-01', idpIssuer: 'https://old-idp.example', protocol: 'saml2', externalSubject: 'subj-saml2-01' }),
        makeSsoBinding({ bindingId: 'bind-org2', orgId: 'org-fixture-02', idpId: 'idp-fixture-02', externalSubject: 'subj-fixture-02' }),
      ],
      personalHistoryRecordCount: 42,
      nowMs: BASE_NOW_MS,
    }

    const first = evaluateScimDeprovision(deprovInput)
    expect(first.ok).toBe(true)
    if (!first.ok) throw new Error('expected ok')
    expect(first.idempotentNoOp).toBe(false)
    expect(first.offboardedMembershipIds).toEqual(['mem-org1', 'mem-org1-stale'])
    expect(first.revokedSeatIds).toEqual(['seat-org1'])
    expect(first.revokedBindingIds).toEqual(['bind-org1-old-oidc'])
    expect(first.preservedOtherOrgMembershipIds).toEqual(['mem-org2'])
    expect(first.preservedOtherOrgSeatIds).toEqual(['seat-org2'])
    expect(first.preservedOtherOrgBindingIds).toEqual(['bind-org2'])
    expect(first.personalHistoryPreserved).toBe(true)
    expect(first.personalHistoryDeletedCount).toBe(0)
    expect(first.retainedPersonalHistoryRecordCount).toBe(42)

    // Recycled seat belonging to learner-02, different-issuer/protocol same-org bindings, AND Org 2 remain active untouched
    expect(first.updatedSeats.find(s => s.seatId === 'seat-recycled-other')?.status).toBe('active')
    expect(first.updatedSeats.find(s => s.seatId === 'seat-recycled-other')?.assignedTokenIdentifier).toBe('issuer.example|learner-02')
    expect(first.updatedMemberships.find(m => m.membershipId === 'mem-org2')?.status).toBe('active')
    expect(first.updatedSeats.find(s => s.seatId === 'seat-org2')?.status).toBe('active')
    expect(first.updatedSsoBindings.find(b => b.bindingId === 'bind-org1-old-oidc')?.status).toBe('revoked')
    expect(first.updatedSsoBindings.find(b => b.bindingId === 'bind-org1-new-issuer')?.status).toBe('active')
    expect(first.updatedSsoBindings.find(b => b.bindingId === 'bind-org1-old-saml2')?.status).toBe('active')
    expect(first.updatedSsoBindings.find(b => b.bindingId === 'bind-org2')?.status).toBe('active')

    // Replay is idempotent once memberships are offboarded, seats are revoked, and the exact 5-tuple binding is revoked
    const replay = evaluateScimDeprovision({
      ...deprovInput,
      idempotencyKey: 'op-04',
      memberships: [...first.updatedMemberships],
      seats: [...first.updatedSeats],
      ssoBindings: [...first.updatedSsoBindings],
    })
    expect(replay.ok).toBe(true)
    if (!replay.ok) throw new Error('expected ok')
    expect(replay.idempotentNoOp).toBe(true)
    expect(replay.offboardedMembershipIds).toEqual([])
    expect(replay.revokedSeatIds).toEqual([])
    expect(replay.revokedBindingIds).toEqual([])
    expect(replay.preservedOtherOrgMembershipIds).toEqual(['mem-org2'])
    expect(replay.preservedOtherOrgSeatIds).toEqual(['seat-org2'])
    expect(replay.preservedOtherOrgBindingIds).toEqual(['bind-org2'])
    expect(replay.retainedPersonalHistoryRecordCount).toBe(42)

    // Cycle 2 P1 #3: SCIM deprovision MUST fail closed without offboarding/revoking whenever binding authority is missing,
    // mismatched, ambiguous, cross-org only, or revoked-only while active memberships or seats remain!
    const singleBindingDeprov = {
      ...deprovInput,
      ssoBindings: [
        makeSsoBinding({ bindingId: 'bind-org1-old-oidc', orgId: 'org-fixture-01', idpIssuer: 'https://old-idp.example', protocol: 'oidc', externalSubject: 'subj-fixture-01' }),
      ],
    }
    expect(evaluateScimDeprovision({ ...singleBindingDeprov, ssoBindings: [] })).toEqual({ ok: false, reasonCode: 'binding_authority_missing' })
    expect(evaluateScimDeprovision({
      ...singleBindingDeprov,
      ssoBindings: [makeSsoBinding({ bindingId: 'bind-org2-same-tuple', orgId: 'org-fixture-02', idpIssuer: 'https://old-idp.example', protocol: 'oidc', externalSubject: 'subj-fixture-01' })],
    })).toEqual({ ok: false, reasonCode: 'binding_authority_missing' })
    expect(evaluateScimDeprovision({
      ...singleBindingDeprov,
      verifiedBinding: { ...deprovInput.verifiedBinding, externalSubject: 'subj-unlinked-99' },
    })).toEqual({ ok: false, reasonCode: 'binding_authority_missing' })
    expect(evaluateScimDeprovision({
      ...singleBindingDeprov,
      verifiedBinding: { ...deprovInput.verifiedBinding, idpId: 'idp-wrong-02' },
    })).toEqual({ ok: false, reasonCode: 'binding_tuple_mismatch' })
    expect(evaluateScimDeprovision({
      ...singleBindingDeprov,
      verifiedBinding: { ...deprovInput.verifiedBinding, idpIssuer: 'https://wrong-idp.example' },
    })).toEqual({ ok: false, reasonCode: 'binding_issuer_mismatch' })
    expect(evaluateScimDeprovision({
      ...singleBindingDeprov,
      verifiedBinding: { ...deprovInput.verifiedBinding, protocol: 'saml2' },
    })).toEqual({ ok: false, reasonCode: 'binding_protocol_mismatch' })
    expect(evaluateScimDeprovision({
      ...singleBindingDeprov,
      canonicalTokenIdentifier: 'issuer.example|learner-02',
    })).toEqual({ ok: false, reasonCode: 'principal_mismatch' })
    expect(evaluateScimDeprovision({
      ...singleBindingDeprov,
      ssoBindings: [
        makeSsoBinding({ bindingId: 'bind-dup-1', orgId: 'org-fixture-01', idpIssuer: 'https://old-idp.example', protocol: 'oidc', externalSubject: 'subj-fixture-01' }),
        makeSsoBinding({ bindingId: 'bind-dup-2', orgId: 'org-fixture-01', idpIssuer: 'https://old-idp.example', protocol: 'oidc', externalSubject: 'subj-fixture-01' }),
      ],
    })).toEqual({ ok: false, reasonCode: 'ambiguous_duplicate_external_subject' })
    // Revoked-only binding against still-active membership fails closed
    expect(evaluateScimDeprovision({
      ...singleBindingDeprov,
      ssoBindings: [
        makeSsoBinding({ bindingId: 'bind-revoked', orgId: 'org-fixture-01', idpIssuer: 'https://old-idp.example', protocol: 'oidc', externalSubject: 'subj-fixture-01', status: 'revoked', revokedAtMs: BASE_NOW_MS - 1_000 }),
      ],
    })).toEqual({ ok: false, reasonCode: 'binding_authority_missing' })
    // Revoked-only binding when memberships are offboarded but an active seat still remains fails closed
    expect(evaluateScimDeprovision({
      ...singleBindingDeprov,
      memberships: [...first.updatedMemberships],
      seats: [makeSeat({ seatId: 'seat-org1', orgId: 'org-fixture-01' })],
      ssoBindings: [
        makeSsoBinding({ bindingId: 'bind-revoked', orgId: 'org-fixture-01', idpIssuer: 'https://old-idp.example', protocol: 'oidc', externalSubject: 'subj-fixture-01', status: 'revoked', revokedAtMs: BASE_NOW_MS - 1_000 }),
      ],
    })).toEqual({ ok: false, reasonCode: 'binding_authority_missing' })
  })
})
