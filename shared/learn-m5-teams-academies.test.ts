import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { LEARN_REPORT_MINIMUM_CONTRIBUTING_LEARNERS } from './learn-v2-measurement-report-policy'
import {
  HAS_M5_TEAMS_CAPABILITIES,
  LEARN_M5_TEAMS_CAPABILITIES,
  LEARN_M5_TEAMS_CONTRACT_VERSION,
  ORG_BYOK_ENVELOPE_PURPOSE,
  ORG_COHORT_MIN_DISTINCT_LEARNERS,
  ORG_SEAT_PRICE_CENTS_MONTHLY,
  ORG_ZDR_DEFAULT_MAX_VERIFICATION_AGE_MS,
  buildOrgByokAadDescriptor,
  computeOrgMonthlySeatCostCents,
  containsIndividualLearnerKeys,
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
  orgByokEnvelopeMetadataSchema,
  orgCohortDashboardInputSchema,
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

function makeOrg(overrides: Partial<OrgRecord> = {}): OrgRecord {
  return {
    orgId: 'org-fixture-01',
    slug: 'acme-academy',
    displayName: 'Acme Academy',
    status: 'active',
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
    role: 'learner',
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
    credentialId: 'cred-fixture-01',
    keyVersion: 2,
    zdrVerified: true,
    zdrVerifiedAtMs: BASE_NOW_MS - 60_000,
    status: 'active',
    ...overrides,
  }
}

function makeDashboardInput(overrides: Partial<OrgCohortDashboardInput> = {}): OrgCohortDashboardInput {
  return {
    orgId: 'org-fixture-01',
    cohortId: 'cohort-fixture-01',
    formalMultiViewerDisclosureApproved: true,
    cohortTotalDistinctLearners: 20,
    publishedPopulation: {
      distinctLearnerCount: 20,
      masteryRatePercent: 74.5,
      retention30dRatePercent: 68.2,
      activeWeeklyRatePercent: 85.0,
      medianSessionsCompleted: 9,
    },
    filterSlices: [
      {
        sliceId: 'slice-eng',
        label: 'Engineering',
        distinctLearnerCount: 12,
        masteryRatePercent: 79.0,
        retention30dRatePercent: 71.0,
        activeWeeklyRatePercent: 88.0,
      },
      {
        sliceId: 'slice-ops',
        label: 'Operations',
        distinctLearnerCount: 8,
        masteryRatePercent: 67.5,
        retention30dRatePercent: 64.0,
        activeWeeklyRatePercent: 80.5,
      },
    ],
    trackCells: [
      {
        trackId: 'track-sql',
        trackTitle: 'SQL Foundations',
        distinctLearnerCount: 15,
        masteryRatePercent: 82.0,
        retention30dRatePercent: 76.0,
        completionRatePercent: 90.0,
      },
      {
        trackId: 'track-sec',
        trackTitle: 'Security Basics',
        distinctLearnerCount: 5,
        masteryRatePercent: 60.0,
        retention30dRatePercent: null,
        completionRatePercent: 72.0,
      },
    ],
    ...overrides,
  }
}

function makeSsoBinding(overrides: Partial<OrgSsoIdentityBinding> = {}): OrgSsoIdentityBinding {
  return {
    bindingId: 'bind-fixture-01',
    orgId: 'org-fixture-01',
    idpId: 'idp-fixture-01',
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
    expect(orgRecordSchema.safeParse(makeOrg()).success).toBe(true)
    expect(orgRecordSchema.safeParse({ ...makeOrg(), seatUnitPriceCents: 1900 }).success).toBe(false)
    expect(orgRecordSchema.safeParse({ ...makeOrg(), extraField: true }).success).toBe(false)
    expect(orgRecordSchema.safeParse({ ...makeOrg(), updatedAtMs: BASE_NOW_MS - 20_000 }).success).toBe(false)

    expect(orgMembershipSchema.safeParse(makeMembership()).success).toBe(true)
    expect(orgMembershipSchema.safeParse(makeMembership({ status: 'offboarded' })).success).toBe(false)
    expect(orgMembershipSchema.safeParse(makeMembership({ status: 'active', revokedAtMs: BASE_NOW_MS })).success).toBe(false)

    expect(orgSeatAllocationSchema.safeParse(makeSeat()).success).toBe(true)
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
      membership: makeMembership({ role: 'learner' }),
      seat: makeSeat(),
      targetRecord: makeTargetRecord({ resourceScope: 'org_private_track' }),
      nowMs: BASE_NOW_MS,
    })
    expect(decision).toEqual({
      allowed: true,
      reasonCode: 'allowed',
      orgId: 'org-fixture-01',
      role: 'learner',
      seatId: 'seat-fixture-01',
      ownershipClass: 'org_owned_instructional',
    })

    // Instructor can read anonymized cohort dashboard
    const instructorDash = evaluateOrgTenantAccess({
      authenticatedTokenIdentifier: 'issuer.example|instructor-01',
      requestedOrgId: 'org-fixture-01',
      action: 'read',
      organization: makeOrg(),
      membership: makeMembership({ tokenIdentifier: 'issuer.example|instructor-01', role: 'instructor' }),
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
      membership: makeMembership({ role: 'owner' }),
      targetRecord: makeTargetRecord({ ownershipClass: 'personal_portable' }),
    })).toMatchObject({ allowed: false, reasonCode: 'personal_record_isolated' })

    // Offboarded membership fails closed
    expect(evaluateOrgTenantAccess({
      ...base,
      membership: makeMembership({ status: 'offboarded', offboardedAtMs: BASE_NOW_MS - 10 }),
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
      membership: makeMembership({ role: 'instructor' }),
      requiredRoles: ['owner', 'admin'],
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
  it('enforces #564 formal multi-viewer disclosure approval hold fail-closed', () => {
    const held = projectAnonymizedCohortDashboard(makeDashboardInput({ formalMultiViewerDisclosureApproved: false }))
    expect(held).toEqual({
      status: 'disclosure_hold',
      orgId: 'org-fixture-01',
      cohortId: 'cohort-fixture-01',
      reasonCode: 'formal_multi_viewer_disclosure_not_approved',
      minDistinctLearners: 5,
      publishedPopulation: null,
      filterSlices: [],
      trackCells: [],
    })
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
      reasonCode: 'inconsistent_cohort_cardinality',
      publishedPopulation: null,
    })

    // Primary < 5 population (4 learners) -> neutral suppressed state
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
      cohortId: 'cohort-fixture-01',
      reasonCode: 'below_k_anonymity_or_complement_floor',
      minDistinctLearners: 5,
      publishedPopulation: null,
      filterSlices: [],
      trackCells: [],
    })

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
    expect(unsafePopComplement.publishedPopulation).toBeNull()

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
          sliceId: 'slice-large-complement-unsafe',
          label: 'Large Unsafe Complement',
          distinctLearnerCount: 9,
          masteryRatePercent: 81,
          retention30dRatePercent: 70,
          activeWeeklyRatePercent: 90,
        },
        {
          sliceId: 'slice-safe',
          label: 'Safe Half',
          distinctLearnerCount: 6,
          masteryRatePercent: 72,
          retention30dRatePercent: 62,
          activeWeeklyRatePercent: 84,
        },
      ],
      trackCells: [
        {
          trackId: 'track-unsafe-complement',
          trackTitle: 'Near-Full Track',
          distinctLearnerCount: 10,
          masteryRatePercent: 88,
          retention30dRatePercent: 80,
          completionRatePercent: 92,
        },
      ],
    }))
    expect(directComplement.status).toBe('published')
    if (directComplement.status !== 'published') throw new Error('expected published')
    const suppressedSlice = directComplement.filterSlices.find(s => s.sliceId === 'slice-large-complement-unsafe')!
    expect(suppressedSlice).toEqual({
      sliceId: 'slice-large-complement-unsafe',
      label: 'Large Unsafe Complement',
      status: 'insufficient_data_suppressed',
    })
    expect('distinctLearnerCount' in suppressedSlice).toBe(false)
    expect('masteryRatePercent' in suppressedSlice).toBe(false)

    const suppressedTrack = directComplement.trackCells[0]!
    expect(suppressedTrack).toEqual({
      trackId: 'track-unsafe-complement',
      trackTitle: 'Near-Full Track',
      status: 'insufficient_data_suppressed',
    })
    expect('completionRatePercent' in suppressedTrack).toBe(false)
  })

  it('applies secondary complementary suppression across sibling partition slices so summing published slices cannot isolate < 5 learners', () => {
    // 15 learners split into 6 + 6 + 3: slice-c (3) is suppressed, and if both slice-a (6) and slice-b (6)
    // remained published, 15 - (6 + 6) = 3 would isolate slice-c. Secondary suppression must suppress one 6-learner slice.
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
        { sliceId: 'slice-a', label: 'Group A', distinctLearnerCount: 6, masteryRatePercent: 71, retention30dRatePercent: 61, activeWeeklyRatePercent: 81 },
        { sliceId: 'slice-b', label: 'Group B', distinctLearnerCount: 6, masteryRatePercent: 72, retention30dRatePercent: 62, activeWeeklyRatePercent: 82 },
        { sliceId: 'slice-c', label: 'Group C', distinctLearnerCount: 3, masteryRatePercent: 65, retention30dRatePercent: 55, activeWeeklyRatePercent: 75 },
      ],
      trackCells: [],
    }))
    expect(result.status).toBe('published')
    if (result.status !== 'published') throw new Error('expected published')
    const publishedSlices = result.filterSlices.filter(s => s.status === 'published')
    expect(publishedSlices).toHaveLength(1)
    const publishedSum = publishedSlices.reduce((acc, s) => acc + s.distinctLearnerCount, 0)
    expect(15 - publishedSum).toBeGreaterThanOrEqual(ORG_COHORT_MIN_DISTINCT_LEARNERS)
    expect(result.filterSlices.find(s => s.sliceId === 'slice-c')?.status).toBe('insufficient_data_suppressed')
  })
})

describe('M5-03A Org BYOK envelope metadata & mandatory ZDR fail-closed routing', () => {
  it('validates strict org BYOK AAD metadata and rejects plaintext key properties', () => {
    const cred = makeOrgCredential()
    expect(orgByokEnvelopeMetadataSchema.safeParse(cred).success).toBe(true)
    expect(orgByokEnvelopeMetadataSchema.safeParse({ ...cred, apiKey: 'fixture-key-value' }).success).toBe(false)
    expect(orgByokEnvelopeMetadataSchema.safeParse({ ...cred, rawSecret: 'fixture-secret-value' }).success).toBe(false)
    expect(orgByokEnvelopeMetadataSchema.safeParse({ ...cred, purpose: 'personal_byok_v1' }).success).toBe(false)
    expect(orgByokEnvelopeMetadataSchema.safeParse({ ...cred, zdrVerified: true, zdrVerifiedAtMs: null }).success).toBe(false)

    const aadA = buildOrgByokAadDescriptor(cred)
    const aadB = buildOrgByokAadDescriptor(makeOrgCredential({ orgId: 'org-fixture-02' }))
    expect(aadA).toContain('org_byok_v1')
    expect(aadA).not.toBe(aadB)
  })

  it('overrides personal/open-weight/hosted preferences when mandatoryZdr is enabled and enforces strict ZDR flags', () => {
    for (const requestedLane of ['personal_byok', 'open_weight_default', 'hosted_budds', 'budds_bridge', 'remote_mcp'] as const) {
      const decision = resolveOrgInferenceRoutingPolicy({
        orgId: 'org-fixture-01',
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
        credentialId: 'cred-fixture-01',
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

  it('fails closed with zero silent fallback on missing verification, stale verification, revoked/rotated key, cross-org key, or unsupported model', () => {
    const base = {
      orgId: 'org-fixture-01',
      mandatoryZdr: true,
      requestedLane: 'open_weight_default' as const,
      requestedModel: 'anthropic/claude-sonnet-5.5',
      orgCredential: makeOrgCredential(),
      nowMs: BASE_NOW_MS,
    }

    const cases = [
      [{ ...base, orgCredential: null }, 'org_credential_missing'],
      [{ ...base, orgCredential: makeOrgCredential({ orgId: 'org-fixture-02' }) }, 'org_credential_cross_org_mismatch'],
      [{ ...base, orgCredential: makeOrgCredential({ status: 'revoked' }) }, 'org_credential_revoked'],
      [{ ...base, orgCredential: makeOrgCredential({ status: 'rotated' }) }, 'org_credential_rotated'],
      [{ ...base, orgCredential: makeOrgCredential({ zdrVerified: false, zdrVerifiedAtMs: null }) }, 'zdr_verification_missing'],
      [{ ...base, orgCredential: makeOrgCredential({ zdrVerified: false, zdrVerifiedAtMs: BASE_NOW_MS - 1_000 }) }, 'zdr_verification_missing'],
      [{ ...base, orgCredential: makeOrgCredential({ zdrVerifiedAtMs: BASE_NOW_MS - ORG_ZDR_DEFAULT_MAX_VERIFICATION_AGE_MS - 1 }) }, 'zdr_verification_stale'],
      [{ ...base, orgCredential: makeOrgCredential({ zdrVerifiedAtMs: BASE_NOW_MS + 1_000 }) }, 'zdr_verification_stale'],
      [{ ...base, requestedModel: 'meta-llama/llama-4-scout:free' }, 'zdr_provider_or_model_unsupported'],
      [{ ...base, orgCredential: makeOrgCredential({ provider: 'openai' }), requestedModel: 'claude-sonnet-5-5' }, 'zdr_provider_or_model_unsupported'],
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
    expect(isOrgZdrProviderModelSupported('openrouter', 'qwen/qwen3-32b:free')).toBe(false)
    expect(isOrgZdrProviderModelSupported('openai', 'gpt-5.4-mini')).toBe(true)
    expect(isOrgZdrProviderModelSupported('anthropic', 'claude-sonnet-5-5')).toBe(true)
    expect(isOrgZdrProviderModelSupported('gemini', 'gemini-4-neon')).toBe(true)

    // Non-mandatory ZDR allows non-org lanes cleanly while still failing closed on revoked org_byok requests
    const nonZdrOpenWeight = resolveOrgInferenceRoutingPolicy({
      orgId: 'org-fixture-01',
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

    const nonZdrRevokedOrgByok = resolveOrgInferenceRoutingPolicy({
      orgId: 'org-fixture-01',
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
  it('rejects implicit email-only or domain-only auto-merging and ambiguous duplicate bindings', () => {
    expect(orgSsoIdentityBindingSchema.safeParse(makeSsoBinding()).success).toBe(true)

    // Implicit email-only merge onto existing personal account -> rejected
    const implicitMerge = evaluateSsoIdentityLink({
      orgId: 'org-fixture-01',
      idpId: 'idp-fixture-01',
      externalSubject: 'subj-fixture-01',
      protocol: 'oidc',
      verifiedEmail: 'learner@acme-academy.example',
      verifiedEmailDomain: 'acme-academy.example',
      authenticatedPersonalTokenIdentifier: 'issuer.example|learner-01',
      explicitLinkAuthorized: false,
      existingBindingsForTuple: [],
      existingPersonalAccountMatchedByEmailOnly: true,
      nowMs: BASE_NOW_MS,
    })
    expect(implicitMerge).toEqual({
      allowed: false,
      action: 'reject',
      reasonCode: 'implicit_email_or_domain_merge_forbidden',
      canonicalTokenIdentifier: null,
    })

    // Ambiguous duplicate active bindings for same (orgId, idpId, externalSubject) -> rejected
    const duplicate = evaluateSsoIdentityLink({
      orgId: 'org-fixture-01',
      idpId: 'idp-fixture-01',
      externalSubject: 'subj-fixture-01',
      protocol: 'saml2',
      authenticatedPersonalTokenIdentifier: null,
      explicitLinkAuthorized: false,
      existingBindingsForTuple: [
        makeSsoBinding({ bindingId: 'bind-fixture-01', canonicalTokenIdentifier: 'issuer.example|learner-01' }),
        makeSsoBinding({ bindingId: 'bind-fixture-02', canonicalTokenIdentifier: 'issuer.example|learner-02' }),
      ],
      existingPersonalAccountMatchedByEmailOnly: false,
      nowMs: BASE_NOW_MS,
    })
    expect(duplicate).toEqual({
      allowed: false,
      action: 'reject',
      reasonCode: 'ambiguous_duplicate_external_subject',
      canonicalTokenIdentifier: null,
    })

    // Explicit authorized link preserves canonical personal tokenIdentifier
    const explicitLink = evaluateSsoIdentityLink({
      orgId: 'org-fixture-01',
      idpId: 'idp-fixture-01',
      externalSubject: 'subj-fixture-01',
      protocol: 'oidc',
      verifiedEmail: 'learner@acme-academy.example',
      authenticatedPersonalTokenIdentifier: 'issuer.example|learner-01',
      explicitLinkAuthorized: true,
      existingBindingsForTuple: [],
      existingPersonalAccountMatchedByEmailOnly: true,
      nowMs: BASE_NOW_MS,
    })
    expect(explicitLink).toEqual({
      allowed: true,
      action: 'link_to_existing_personal_account',
      reasonCode: 'explicit_verified_link_authorized',
      orgId: 'org-fixture-01',
      idpId: 'idp-fixture-01',
      externalSubject: 'subj-fixture-01',
      canonicalTokenIdentifier: 'issuer.example|learner-01',
      bindingId: null,
      preservedPersonalIdentity: true,
    })

    // Existing single active verified binding authenticates while ignoring historical revoked bindings
    const existing = evaluateSsoIdentityLink({
      orgId: 'org-fixture-01',
      idpId: 'idp-fixture-01',
      externalSubject: 'subj-fixture-01',
      protocol: 'oidc',
      authenticatedPersonalTokenIdentifier: null,
      explicitLinkAuthorized: false,
      existingBindingsForTuple: [
        makeSsoBinding({ bindingId: 'bind-old', status: 'revoked', revokedAtMs: BASE_NOW_MS - 10_000 }),
        makeSsoBinding({ bindingId: 'bind-active', status: 'active' }),
      ],
      existingPersonalAccountMatchedByEmailOnly: false,
      nowMs: BASE_NOW_MS,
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
      orgId: 'org-fixture-01',
      idpId: 'idp-fixture-01',
      externalSubject: 'subj-fixture-01',
      protocol: 'oidc',
      authenticatedPersonalTokenIdentifier: 'issuer.example|learner-02',
      explicitLinkAuthorized: true,
      existingBindingsForTuple: [makeSsoBinding({ canonicalTokenIdentifier: 'issuer.example|learner-01' })],
      existingPersonalAccountMatchedByEmailOnly: false,
      nowMs: BASE_NOW_MS,
    })
    expect(hijack).toMatchObject({
      allowed: false,
      action: 'reject',
      reasonCode: 'external_subject_bound_to_different_account',
      canonicalTokenIdentifier: null,
    })

    // Brand-new verified subject without email match provisions fresh account + binding
    const freshProvision = evaluateSsoIdentityLink({
      orgId: 'org-fixture-01',
      idpId: 'idp-fixture-01',
      externalSubject: 'subj-fixture-new',
      protocol: 'saml2',
      authenticatedPersonalTokenIdentifier: null,
      explicitLinkAuthorized: false,
      existingBindingsForTuple: [],
      existingPersonalAccountMatchedByEmailOnly: false,
      nowMs: BASE_NOW_MS,
    })
    expect(freshProvision).toMatchObject({
      allowed: true,
      action: 'provision_new_account_and_bind',
      reasonCode: 'new_verified_sso_binding',
      preservedPersonalIdentity: true,
    })
  })

  it('runs idempotent SCIM provisioning and strictly org-scoped SCIM deprovisioning without deleting unrelated orgs or personal history', () => {
    const seatLimitHit = evaluateScimProvision({
      idempotencyKey: 'op-01',
      transitionType: 'provision',
      orgId: 'org-fixture-01',
      idpId: 'idp-fixture-01',
      externalSubject: 'subj-fixture-01',
      canonicalTokenIdentifier: 'issuer.example|learner-01',
      targetRole: 'learner',
      existingMembership: null,
      allocatedSeat: null,
      activeOrgSeatCount: 25,
      orgSeatLimit: 25,
      nowMs: BASE_NOW_MS,
    })
    expect(seatLimitHit).toEqual({ ok: false, reasonCode: 'seat_limit_exceeded' })

    const idempotentProv = evaluateScimProvision({
      idempotencyKey: 'op-02',
      transitionType: 'provision',
      orgId: 'org-fixture-01',
      idpId: 'idp-fixture-01',
      externalSubject: 'subj-fixture-01',
      canonicalTokenIdentifier: 'issuer.example|learner-01',
      targetRole: 'learner',
      existingMembership: makeMembership(),
      allocatedSeat: makeSeat(),
      activeOrgSeatCount: 25,
      orgSeatLimit: 25,
      nowMs: BASE_NOW_MS,
    })
    expect(idempotentProv).toMatchObject({ ok: true, idempotentNoOp: true, nextMembershipStatus: 'active', nextRole: 'learner' })

    // Deprovision org-fixture-01 while learner is ALSO an active member of org-fixture-02 with 42 personal records
    const deprovInput = {
      idempotencyKey: 'op-03',
      orgId: 'org-fixture-01',
      idpId: 'idp-fixture-01',
      externalSubject: 'subj-fixture-01',
      canonicalTokenIdentifier: 'issuer.example|learner-01',
      memberships: [
        makeMembership({ membershipId: 'mem-org1', orgId: 'org-fixture-01', seatId: 'seat-org1' }),
        makeMembership({ membershipId: 'mem-org2', orgId: 'org-fixture-02', seatId: 'seat-org2', role: 'instructor' }),
      ],
      seats: [
        makeSeat({ seatId: 'seat-org1', orgId: 'org-fixture-01' }),
        makeSeat({ seatId: 'seat-org2', orgId: 'org-fixture-02' }),
      ],
      ssoBindings: [
        makeSsoBinding({ bindingId: 'bind-org1', orgId: 'org-fixture-01' }),
        makeSsoBinding({ bindingId: 'bind-org2', orgId: 'org-fixture-02', idpId: 'idp-fixture-02', externalSubject: 'subj-fixture-02' }),
      ],
      personalHistoryRecordCount: 42,
      nowMs: BASE_NOW_MS,
    }

    const first = evaluateScimDeprovision(deprovInput)
    expect(first.ok).toBe(true)
    if (!first.ok) throw new Error('expected ok')
    expect(first.idempotentNoOp).toBe(false)
    expect(first.offboardedMembershipIds).toEqual(['mem-org1'])
    expect(first.revokedSeatIds).toEqual(['seat-org1'])
    expect(first.revokedBindingIds).toEqual(['bind-org1'])
    expect(first.preservedOtherOrgMembershipIds).toEqual(['mem-org2'])
    expect(first.preservedOtherOrgSeatIds).toEqual(['seat-org2'])
    expect(first.preservedOtherOrgBindingIds).toEqual(['bind-org2'])
    expect(first.personalHistoryPreserved).toBe(true)
    expect(first.personalHistoryDeletedCount).toBe(0)
    expect(first.retainedPersonalHistoryRecordCount).toBe(42)

    // Org 2 membership/seat/binding remain active untouched
    expect(first.updatedMemberships.find(m => m.membershipId === 'mem-org2')?.status).toBe('active')
    expect(first.updatedSeats.find(s => s.seatId === 'seat-org2')?.status).toBe('active')
    expect(first.updatedSsoBindings.find(b => b.bindingId === 'bind-org2')?.status).toBe('active')

    // Replay is idempotent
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
    expect(replay.retainedPersonalHistoryRecordCount).toBe(42)
  })
})
