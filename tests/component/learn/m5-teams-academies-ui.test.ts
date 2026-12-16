import { readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { nextTick, ref } from 'vue'
import { mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import {
  HAS_M5_TEAMS_CAPABILITIES,
  LEARN_M5_TEAMS_CAPABILITIES,
  ORG_BYOK_ENVELOPE_PURPOSE,
  ORG_COHORT_MIN_DISTINCT_LEARNERS,
  ORG_SEAT_PRICE_CENTS_MONTHLY,
  buildOrgByokAadDescriptor,
  computeOrgMonthlySeatCostCents,
  type OrgByokEnvelopeMetadata,
  type OrgCohortDashboardInput,
  type OrgMembership,
  type OrgRecord,
  type OrgSeatAllocation,
  type OrgSsoIdentityBinding,
  type OrgTargetRecord,
} from '~~/shared/learn-m5-teams-academies'
import TeamsSplitGovernanceDesk from '~/components/learn-v2/teams-academies/TeamsSplitGovernanceDesk.vue'
import {
  DEFAULT_TEAMS_CAPABILITIES,
  LEARN_M5_TEAMS_UI_ENABLED,
  computeTeamsOpaqueFingerprint,
  formatOrgMonthlyUsd,
  useLearnM5TeamsAcademies,
  type LearnM5TeamsCapabilityFlags,
  type OrgPrivateTrackSummary,
  type OrgScimSeatGroupSummary,
  type OrgSsoScimPostureSummary,
} from '~/composables/useLearnM5TeamsAcademies'

const REPO_ROOT = resolve(import.meta.dirname, '../../..')
const NOW_MS = 1_795_000_000_000
const ADMIN_TOKEN = 'idp.meridian.example|admin-01'
const INSTRUCTOR_TOKEN = 'idp.meridian.example|instructor-01'
const LEARNER_TOKEN = 'idp.meridian.example|learner-01'
const ORG_A_ID = 'org-meridian-01'
const ORG_B_ID = 'org-northbridge-02'
const IDP_ISSUER = 'https://meridian.okta.com/oauth2/aus4x9v2k8p1'
const ALL_CAPS: LearnM5TeamsCapabilityFlags = {
  orgTenancy: true,
  orgPrivateTracks: true,
  anonymizedCohortDashboards: true,
  orgByokZdr: true,
  ssoScim: true,
}

function makeOrg(overrides: Partial<OrgRecord> = {}): OrgRecord {
  return {
    orgId: ORG_A_ID,
    slug: 'meridian-systems-academy',
    displayName: 'Meridian Systems Academy',
    status: 'active',
    allowedTenantDomains: ['meridian.example'],
    seatLimit: 50,
    seatUnitPriceCents: ORG_SEAT_PRICE_CENTS_MONTHLY,
    billingCurrency: 'USD',
    mandatoryZdr: true,
    createdAtMs: NOW_MS - 30 * 86_400_000,
    updatedAtMs: NOW_MS - 60_000,
    ...overrides,
  }
}

function makeMembership(overrides: Partial<OrgMembership> = {}): OrgMembership {
  return {
    membershipId: 'mem-admin-01',
    orgId: ORG_A_ID,
    tokenIdentifier: ADMIN_TOKEN,
    role: 'org_admin',
    status: 'active',
    seatId: 'seat-admin-01',
    assignedAtMs: NOW_MS - 10 * 86_400_000,
    ...overrides,
  }
}

function makeSeat(overrides: Partial<OrgSeatAllocation> = {}): OrgSeatAllocation {
  return {
    seatId: 'seat-admin-01',
    orgId: ORG_A_ID,
    assignedTokenIdentifier: ADMIN_TOKEN,
    status: 'active',
    unitPriceCents: ORG_SEAT_PRICE_CENTS_MONTHLY,
    billingInterval: 'month',
    billingCurrency: 'USD',
    allocatedAtMs: NOW_MS - 10 * 86_400_000,
    expiresAtMs: NOW_MS + 90 * 86_400_000,
    ...overrides,
  }
}

function makeCredential(overrides: Partial<OrgByokEnvelopeMetadata> = {}): OrgByokEnvelopeMetadata {
  return {
    orgId: ORG_A_ID,
    purpose: ORG_BYOK_ENVELOPE_PURPOSE,
    provider: 'openrouter',
    keyId: 'org-byok-key-8f2a',
    keyVersion: 3,
    zdrVerified: true,
    zdrVerifiedAtMs: NOW_MS - 2 * 86_400_000,
    status: 'active',
    allowedModels: ['anthropic/claude-sonnet-4', 'openai/gpt-5'],
    ...overrides,
  }
}

function makeCohortDashboard(overrides: Partial<OrgCohortDashboardInput> = {}): OrgCohortDashboardInput {
  return {
    orgId: ORG_A_ID,
    cohortId: 'cohort-202601',
    formalMultiViewerDisclosureApproved: true,
    cohortTotalDistinctLearners: 36,
    publishedPopulation: {
      distinctLearnerCount: 36,
      masteryRatePercent: 74,
      retention30dRatePercent: 68,
      activeWeeklyRatePercent: 86,
      medianSessionsCompleted: 11,
    },
    approvedFilterSliceLabels: {
      'slice-01': 'Engineering Core',
      'slice-02': 'Data Infrastructure',
      'slice-03': 'Security Fellows Pilot',
    },
    approvedTrackTitles: {
      'track-01': 'Distributed Systems & Consensus',
      'track-02': 'Production Observability & Tracing',
      'track-03': 'Zero-Trust Cryptography Pilot',
    },
    filterSlices: [
      {
        sliceId: 'slice-01',
        label: 'Engineering Core',
        partitionId: 'part-01',
        partitionRelation: 'independent_overlap',
        distinctLearnerCount: 21,
        masteryRatePercent: 79,
        retention30dRatePercent: 73,
        activeWeeklyRatePercent: 90,
      },
      {
        sliceId: 'slice-02',
        label: 'Data Infrastructure',
        partitionId: 'part-02',
        partitionRelation: 'independent_overlap',
        distinctLearnerCount: 11,
        masteryRatePercent: 71,
        retention30dRatePercent: 64,
        activeWeeklyRatePercent: 82,
      },
      {
        sliceId: 'slice-03',
        label: 'Security Fellows Pilot',
        partitionId: 'part-03',
        partitionRelation: 'independent_overlap',
        distinctLearnerCount: 4,
        masteryRatePercent: 65,
        retention30dRatePercent: 58,
        activeWeeklyRatePercent: 75,
      },
    ],
    trackCells: [
      {
        trackId: 'track-01',
        trackTitle: 'Distributed Systems & Consensus',
        partitionId: 'part-04',
        partitionRelation: 'independent_overlap',
        distinctLearnerCount: 21,
        masteryRatePercent: 79,
        retention30dRatePercent: 73,
        completionRatePercent: 84,
      },
      {
        trackId: 'track-02',
        trackTitle: 'Production Observability & Tracing',
        partitionId: 'part-05',
        partitionRelation: 'independent_overlap',
        distinctLearnerCount: 15,
        masteryRatePercent: 76,
        retention30dRatePercent: 70,
        completionRatePercent: 81,
      },
      {
        trackId: 'track-03',
        trackTitle: 'Zero-Trust Cryptography Pilot',
        partitionId: 'part-06',
        partitionRelation: 'independent_overlap',
        distinctLearnerCount: 3,
        masteryRatePercent: 62,
        retention30dRatePercent: 54,
        completionRatePercent: 60,
      },
    ],
    ...overrides,
  }
}

function makePrivateTracks(orgId = ORG_A_ID): OrgPrivateTrackSummary[] {
  return [
    {
      trackId: 'org-trk-dist-01',
      orgId,
      slug: 'distributed-systems-consensus',
      title: 'Distributed Systems & Consensus',
      groundingLabel: 'T0 · Internal RFCs + OER',
      conceptCount: 12,
      cohortLabel: 'Engineering Core',
      status: 'published',
      cohortSuppressed: false,
    },
    {
      trackId: 'org-trk-zt-02',
      orgId,
      slug: 'zero-trust-crypto-pilot',
      title: 'Zero-Trust Cryptography Pilot',
      groundingLabel: 'T0 · Security Standards',
      conceptCount: 6,
      cohortLabel: 'Security Fellows',
      status: 'pilot_suppressed',
      cohortSuppressed: true,
    },
  ]
}

function makeSeatGroups(orgId = ORG_A_ID): OrgScimSeatGroupSummary[] {
  return [
    {
      groupId: 'grp-eng-01',
      orgId,
      name: 'Engineering Core',
      scimGroupKey: 'scim-grp-eng-core',
      assignedSeatCount: 21,
      assignedTrackCount: 3,
      note: 'SCIM synced · Personal mastery stays portable',
    },
    {
      groupId: 'grp-sec-02',
      orgId,
      name: 'Security Fellows',
      scimGroupKey: 'scim-grp-sec-fellows',
      assignedSeatCount: 4,
      assignedTrackCount: 1,
      note: 'SCIM synced · Pilot metrics withheld until at least 5 contributors',
    },
  ]
}

function makeSsoBinding(overrides: Partial<OrgSsoIdentityBinding> = {}): OrgSsoIdentityBinding {
  return {
    bindingId: 'sso-bind-01',
    orgId: ORG_A_ID,
    idpId: 'idp-okta-01',
    idpIssuer: IDP_ISSUER,
    externalSubject: '00u8f9a1b2c3d4e5',
    protocol: 'oidc',
    canonicalTokenIdentifier: ADMIN_TOKEN,
    status: 'active',
    verifiedAtMs: NOW_MS - 5 * 86_400_000,
    ...overrides,
  }
}

function makeSsoPosture(overrides: Partial<OrgSsoScimPostureSummary> = {}): OrgSsoScimPostureSummary {
  return {
    orgId: ORG_A_ID,
    idpDisplayName: 'Okta Workforce Identity',
    idpIssuer: IDP_ISSUER,
    protocols: ['oidc', 'saml2'],
    scimEnabled: true,
    scimTokenSuffix: '4c9d',
    lastSyncedLabel: 'Synced 18m ago',
    ...overrides,
  }
}

function mountDesk(overrides: Record<string, unknown> = {}) {
  return mount(TeamsSplitGovernanceDesk, {
    attachTo: document.body,
    props: {
      enabled: true,
      checkingAccess: false,
      orgTenancyEnabled: true,
      orgPrivateTracksEnabled: true,
      anonymizedCohortDashboardsEnabled: true,
      orgByokZdrEnabled: true,
      ssoScimEnabled: true,
      authenticatedTokenIdentifier: ADMIN_TOKEN,
      requestedOrgId: ORG_A_ID,
      organization: makeOrg(),
      membership: makeMembership(),
      seat: makeSeat(),
      activeSeatCount: 38,
      cohortDashboard: makeCohortDashboard(),
      privateTracks: makePrivateTracks(),
      seatGroups: makeSeatGroups(),
      orgCredential: makeCredential(),
      ssoBindings: [makeSsoBinding()],
      ssoScimPosture: makeSsoPosture(),
      nowMs: NOW_MS,
      ...overrides,
    },
  })
}

describe('M5-03B-UI Teams & Academies Split Governance Desk & Pure Composable', () => {
  it('enforces default-off capability flags (G-04/G-07), renders nothing when off, and wipes hydrated state on disable', async () => {
    expect(HAS_M5_TEAMS_CAPABILITIES).toBe(false)
    expect(LEARN_M5_TEAMS_UI_ENABLED).toBe(false)
    expect(Object.values(LEARN_M5_TEAMS_CAPABILITIES).every(v => v === false)).toBe(true)
    expect(Object.values(DEFAULT_TEAMS_CAPABILITIES).every(v => v === false)).toBe(true)

    // Default capabilities without override stay strictly disabled
    const defaultCtrl = useLearnM5TeamsAcademies({
      enabled: true,
      checkingAccess: false,
      authenticatedTokenIdentifier: ADMIN_TOKEN,
      requestedOrgId: ORG_A_ID,
      organization: makeOrg(),
      membership: makeMembership(),
      seat: makeSeat(),
      nowMs: NOW_MS,
    })
    expect(defaultCtrl.lifecycle.value).toBe('disabled')
    expect(defaultCtrl.isEnabled.value).toBe(false)
    expect(defaultCtrl.activeOrganization.value).toBeNull()

    const wrapper = mountDesk({ enabled: false })
    expect(wrapper.find('[data-testid="teams-governance-desk"]').exists()).toBe(false)
    wrapper.unmount()

    // Mid-session true -> false immediately wipes ALL hydrated org state (G-01)
    const enabledRef = ref(true)
    const liveCtrl = useLearnM5TeamsAcademies({
      enabled: enabledRef,
      checkingAccess: false,
      capabilities: ALL_CAPS,
      authenticatedTokenIdentifier: ADMIN_TOKEN,
      requestedOrgId: ORG_A_ID,
      organization: makeOrg(),
      membership: makeMembership(),
      seat: makeSeat(),
      activeSeatCount: 38,
      cohortDashboard: makeCohortDashboard(),
      privateTracks: makePrivateTracks(),
      seatGroups: makeSeatGroups(),
      orgCredential: makeCredential(),
      ssoBindings: [makeSsoBinding()],
      ssoScimPosture: makeSsoPosture(),
      nowMs: NOW_MS,
    })
    expect(liveCtrl.lifecycle.value).toBe('ready')
    expect(liveCtrl.activeOrganization.value?.orgId).toBe(ORG_A_ID)
    expect(liveCtrl.cohortDashboard.value?.status).toBe('published')
    expect(liveCtrl.privateTracks.value.length).toBe(2)
    expect(liveCtrl.orgByokPosture.value?.keyId).toBe('org-byok-key-8f2a')
    expect(liveCtrl.ssoBindings.value.length).toBe(1)

    enabledRef.value = false
    expect(liveCtrl.lifecycle.value).toBe('disabled')
    expect(liveCtrl.activeOrganization.value).toBeNull()
    expect(liveCtrl.cohortDashboard.value).toBeNull()
    expect(liveCtrl.privateTracks.value).toEqual([])
    expect(liveCtrl.seatGroups.value).toEqual([])
    expect(liveCtrl.orgByokPosture.value).toBeNull()
    expect(liveCtrl.routingDecision.value).toBeNull()
    expect(liveCtrl.ssoBindings.value).toEqual([])
    expect(liveCtrl.ssoScimPosture.value).toBeNull()
    expect(liveCtrl.activeSeatCount.value).toBe(0)
  })

  it('preserves explicit identity/org latch across disable/re-enable, wipes on org switch, and handles direct falsy literals', () => {
    const enabledRef = ref(true)
    const tokenRef = ref<string | null | undefined>(ADMIN_TOKEN)
    const orgIdRef = ref<string | null | undefined>(ORG_A_ID)
    const orgRef = ref<OrgRecord>(makeOrg())
    const membershipRef = ref<OrgMembership>(makeMembership())
    const seatRef = ref<OrgSeatAllocation>(makeSeat())
    const tracksRef = ref<OrgPrivateTrackSummary[]>(makePrivateTracks(ORG_A_ID))
    const credRef = ref<OrgByokEnvelopeMetadata | null>(makeCredential())

    const onToggleZdr = vi.fn()
    const ctrl = useLearnM5TeamsAcademies({
      enabled: enabledRef,
      checkingAccess: false,
      capabilities: ALL_CAPS,
      authenticatedTokenIdentifier: tokenRef,
      requestedOrgId: orgIdRef,
      organization: orgRef,
      membership: membershipRef,
      seat: seatRef,
      activeSeatCount: 38,
      cohortDashboard: makeCohortDashboard(),
      privateTracks: tracksRef,
      orgCredential: credRef,
      nowMs: NOW_MS,
      onToggleMandatoryZdr: onToggleZdr,
    })
    expect(ctrl.lifecycle.value).toBe('ready')
    const prospectiveOff = ctrl.toggleMandatoryZdr()
    expect(prospectiveOff?.allowed).toBe(true)
    expect(onToggleZdr).toHaveBeenCalledWith(expect.objectContaining({ orgId: ORG_A_ID, mandatoryZdr: false }))
    // Server-confirmed only (G-06): effectiveMandatoryZdr stays bound to authoritative org.mandatoryZdr until server updates
    expect(ctrl.effectiveMandatoryZdr.value).toBe(true)

    // Sign out -> disable -> re-enable while signed out MUST stay denied and never resurrect org state
    tokenRef.value = undefined
    expect(ctrl.lifecycle.value).toBe('access_denied')
    expect(ctrl.activeOrganization.value).toBeNull()
    expect(ctrl.privateTracks.value).toEqual([])
    enabledRef.value = false
    expect(ctrl.lifecycle.value).toBe('disabled')
    enabledRef.value = true
    expect(ctrl.lifecycle.value).toBe('access_denied')
    expect(ctrl.activeOrganization.value).toBeNull()
    expect(ctrl.cohortDashboard.value).toBeNull()

    // Switch org to ORG_B -> wipes ORG_A state and local ZDR overrides cleanly
    tokenRef.value = ADMIN_TOKEN
    orgIdRef.value = ORG_B_ID
    orgRef.value = makeOrg({ orgId: ORG_B_ID, slug: 'northbridge-academy', displayName: 'Northbridge Academy', mandatoryZdr: true })
    membershipRef.value = makeMembership({ orgId: ORG_B_ID })
    seatRef.value = makeSeat({ orgId: ORG_B_ID })
    tracksRef.value = makePrivateTracks(ORG_B_ID)
    credRef.value = makeCredential({ orgId: ORG_B_ID, keyId: 'org-b-key-01' })
    // Cohort dashboard still carries ORG_A_ID -> rejected fail-closed as cross_org_mismatch!
    expect(ctrl.lifecycle.value).toBe('unavailable')
    expect(ctrl.unavailableReason.value).toBe('cross_org_mismatch')
    expect(ctrl.activeOrganization.value).toBeNull()

    // Direct falsy literal inputs fail closed cleanly (matching #948 hardening)
    const emptyTokenCtrl = useLearnM5TeamsAcademies({
      enabled: true, checkingAccess: false, capabilities: ALL_CAPS,
      authenticatedTokenIdentifier: '', requestedOrgId: ORG_A_ID,
      organization: makeOrg(), membership: makeMembership(), seat: makeSeat(), nowMs: NOW_MS,
    })
    expect(emptyTokenCtrl.lifecycle.value).toBe('access_denied')

    const zeroNowCtrl = useLearnM5TeamsAcademies({
      enabled: true, checkingAccess: false, capabilities: ALL_CAPS,
      authenticatedTokenIdentifier: ADMIN_TOKEN, requestedOrgId: ORG_A_ID,
      organization: makeOrg(), membership: makeMembership(), seat: makeSeat(), nowMs: 0,
    })
    expect(zeroNowCtrl.lifecycle.value).toBe('unavailable')
    expect(zeroNowCtrl.unavailableReason.value).toBe('invalid_envelope')

    const badSeatCountCtrl = useLearnM5TeamsAcademies({
      enabled: true, checkingAccess: false, capabilities: ALL_CAPS,
      authenticatedTokenIdentifier: ADMIN_TOKEN, requestedOrgId: ORG_A_ID,
      organization: makeOrg(), membership: makeMembership(), seat: makeSeat(), activeSeatCount: -1, nowMs: NOW_MS,
    })
    expect(badSeatCountCtrl.lifecycle.value).toBe('unavailable')
  })

  it('enforces strict orgId tenant isolation, role authorization, seat expiry, and personal-record boundary fail-closed', () => {
    const denyCases: Array<{ label: string; opts: Record<string, unknown>; expectedReason: string }> = [
      { label: 'cross-org requestedOrgId', opts: { requestedOrgId: ORG_B_ID }, expectedReason: 'cross_org_mismatch' },
      { label: 'suspended org', opts: { organization: makeOrg({ status: 'suspended' }) }, expectedReason: 'org_inactive' },
      { label: 'personal_portable targetRecord', opts: { targetRecord: { recordId: 'pers-1', orgId: ORG_A_ID, ownershipClass: 'personal_portable', resourceScope: 'org_private_track' } satisfies OrgTargetRecord }, expectedReason: 'personal_record_isolated' },
      { label: 'offboarded membership', opts: { membership: makeMembership({ status: 'offboarded', seatId: null, offboardedAtMs: NOW_MS - 1_000 }) }, expectedReason: 'membership_offboarded' },
      { label: 'revoked membership', opts: { membership: makeMembership({ status: 'revoked', seatId: null, revokedAtMs: NOW_MS - 1_000 }) }, expectedReason: 'membership_revoked' },
      { label: 'org_learner role denied governance desk', opts: { authenticatedTokenIdentifier: LEARNER_TOKEN, membership: makeMembership({ tokenIdentifier: LEARNER_TOKEN, role: 'org_learner' }), seat: makeSeat({ assignedTokenIdentifier: LEARNER_TOKEN }) }, expectedReason: 'role_not_permitted' },
      { label: 'expired seat', opts: { seat: makeSeat({ expiresAtMs: NOW_MS - 1 }) }, expectedReason: 'seat_expired' },
      { label: 'revoked seat', opts: { seat: makeSeat({ status: 'revoked', revokedAtMs: NOW_MS - 1_000 }) }, expectedReason: 'seat_revoked' },
      { label: 'principal mismatch', opts: { authenticatedTokenIdentifier: 'idp.meridian.example|other-user' }, expectedReason: 'principal_mismatch' },
    ]
    for (const c of denyCases) {
      const ctrl = useLearnM5TeamsAcademies({
        enabled: true, checkingAccess: false, capabilities: ALL_CAPS,
        authenticatedTokenIdentifier: ADMIN_TOKEN, requestedOrgId: ORG_A_ID,
        organization: makeOrg(), membership: makeMembership(), seat: makeSeat(),
        cohortDashboard: makeCohortDashboard(), privateTracks: makePrivateTracks(), orgCredential: makeCredential(),
        nowMs: NOW_MS, ...c.opts,
      })
      expect(ctrl.lifecycle.value, c.label).toBe('access_denied')
      expect(ctrl.accessDecision.value?.reasonCode, c.label).toBe(c.expectedReason)
      expect(ctrl.activeOrganization.value, c.label).toBeNull()
      expect(ctrl.cohortDashboard.value, c.label).toBeNull()
      expect(ctrl.privateTracks.value, c.label).toEqual([])
      expect(ctrl.orgByokPosture.value, c.label).toBeNull()
    }

    // org_instructor CAN read cohort dashboard + write private tracks, but CANNOT read/manage BYOK, SSO/SCIM, or billing seats
    const instructorCtrl = useLearnM5TeamsAcademies({
      enabled: true, checkingAccess: false, capabilities: ALL_CAPS,
      authenticatedTokenIdentifier: INSTRUCTOR_TOKEN, requestedOrgId: ORG_A_ID,
      organization: makeOrg(), membership: makeMembership({ tokenIdentifier: INSTRUCTOR_TOKEN, role: 'org_instructor' }),
      seat: makeSeat({ assignedTokenIdentifier: INSTRUCTOR_TOKEN }), activeSeatCount: 38,
      cohortDashboard: makeCohortDashboard(), privateTracks: makePrivateTracks(), seatGroups: makeSeatGroups(),
      orgCredential: makeCredential({ zdrVerified: false, zdrVerifiedAtMs: null }),
      ssoBindings: [makeSsoBinding()], ssoScimPosture: makeSsoPosture(), nowMs: NOW_MS,
    })
    expect(instructorCtrl.lifecycle.value).toBe('ready')
    expect(instructorCtrl.permissions.value.canReadCohortDashboard).toBe(true)
    expect(instructorCtrl.permissions.value.canWritePrivateTracks).toBe(true)
    expect(instructorCtrl.permissions.value.canReadByokConfig).toBe(false)
    expect(instructorCtrl.permissions.value.canManageByokConfig).toBe(false)
    expect(instructorCtrl.permissions.value.canReadSsoScim).toBe(false)
    expect(instructorCtrl.permissions.value.canReadSeats).toBe(false)
    expect(instructorCtrl.activeSeatCount.value).toBe(0)
    expect(instructorCtrl.seatLimit.value).toBe(0)
    expect(instructorCtrl.openSeatCount.value).toBe(0)
    expect(instructorCtrl.seatUtilizationPercent.value).toBeNull()
    expect(instructorCtrl.seatGroups.value).toEqual([])
    expect(instructorCtrl.activeMonthlyCostCents.value).toBe(0)
    expect(instructorCtrl.poolMonthlyCostCents.value).toBe(0)
    expect(instructorCtrl.orgByokPosture.value).toBeNull()
    expect(instructorCtrl.ssoBindings.value).toEqual([])
    expect(instructorCtrl.ssoScimPosture.value).toBeNull()
    expect(instructorCtrl.activeOrganization.value).toMatchObject({ orgId: ORG_A_ID, slug: 'meridian-systems-academy', displayName: 'Meridian Systems Academy', status: 'active', mandatoryZdr: true })
    for (const forbiddenKey of ['seatLimit', 'seatUnitPriceCents', 'billingCurrency', 'allowedTenantDomains'] as const) {
      expect(forbiddenKey in (instructorCtrl.activeOrganization.value ?? {}), `instructor activeOrganization must omit ${forbiddenKey}`).toBe(false)
      expect((instructorCtrl.activeOrganization.value as Record<string, unknown> | null)?.[forbiddenKey]).toBeUndefined()
    }
    // Pinned ZDR fail-closed alert STILL surfaces for instructors because org AI sessions are blocked!
    expect(instructorCtrl.zdrBlocked.value).toBe(true)
    expect(instructorCtrl.manageByokDisabled.value).toBe(true)

    // Instructor with valid verified orgCredential receives ONLY redacted routing posture (zero BYOK provider/keyId/keyVersion/model)
    const instructorAllowedRoutingCtrl = useLearnM5TeamsAcademies({
      enabled: true, checkingAccess: false, capabilities: ALL_CAPS,
      authenticatedTokenIdentifier: INSTRUCTOR_TOKEN, requestedOrgId: ORG_A_ID,
      organization: makeOrg(), membership: makeMembership({ tokenIdentifier: INSTRUCTOR_TOKEN, role: 'org_instructor' }),
      seat: makeSeat({ assignedTokenIdentifier: INSTRUCTOR_TOKEN }), activeSeatCount: 38,
      cohortDashboard: makeCohortDashboard(), privateTracks: makePrivateTracks(), seatGroups: makeSeatGroups(),
      orgCredential: makeCredential(), ssoBindings: [makeSsoBinding()], ssoScimPosture: makeSsoPosture(), nowMs: NOW_MS,
    })
    expect(instructorAllowedRoutingCtrl.zdrBlocked.value).toBe(false)
    expect(instructorAllowedRoutingCtrl.routingDecision.value).toMatchObject({
      allowed: true, reasonCode: 'allowed_org_byok_mandatory_zdr',
      provider: null, keyId: null, keyVersion: null, model: null,
      requireZeroDataRetention: true, denyProviderDataCollection: true,
      allowProviderFallback: false, allowPayloadLogging: false, allowGatewayCache: false,
    })

    // Instructor with only unreadable seatGroups and zero readable tracks/cohort/seats/cred resolves to empty lifecycle
    const instructorEmptyCtrl = useLearnM5TeamsAcademies({
      enabled: true, checkingAccess: false, capabilities: ALL_CAPS,
      authenticatedTokenIdentifier: INSTRUCTOR_TOKEN, requestedOrgId: ORG_A_ID,
      organization: makeOrg({ mandatoryZdr: false }), membership: makeMembership({ tokenIdentifier: INSTRUCTOR_TOKEN, role: 'org_instructor' }),
      seat: makeSeat({ assignedTokenIdentifier: INSTRUCTOR_TOKEN }), activeSeatCount: 0,
      cohortDashboard: null, privateTracks: [], seatGroups: makeSeatGroups(), orgCredential: null, nowMs: NOW_MS,
    })
    expect(instructorEmptyCtrl.lifecycle.value).toBe('empty')
    expect(instructorEmptyCtrl.seatGroups.value).toEqual([])

    // org_learner entering on org_private_track targetRecord hydrates ONLY readable tracks — never cohortDashboard, seat ratios, billing totals, BYOK metadata, or SSO/SCIM
    const learnerTarget: OrgTargetRecord = {
      recordId: 'trk-read-01', orgId: ORG_A_ID, ownershipClass: 'org_owned_instructional', resourceScope: 'org_private_track',
    }
    const learnerCtrl = useLearnM5TeamsAcademies({
      enabled: true, checkingAccess: false, capabilities: ALL_CAPS,
      authenticatedTokenIdentifier: LEARNER_TOKEN, requestedOrgId: ORG_A_ID,
      organization: makeOrg(), membership: makeMembership({ tokenIdentifier: LEARNER_TOKEN, role: 'org_learner' }),
      seat: makeSeat({ assignedTokenIdentifier: LEARNER_TOKEN }), targetRecord: learnerTarget, activeSeatCount: 38,
      cohortDashboard: makeCohortDashboard(), privateTracks: makePrivateTracks(), seatGroups: makeSeatGroups(),
      orgCredential: makeCredential(), ssoBindings: [makeSsoBinding()], ssoScimPosture: makeSsoPosture(), nowMs: NOW_MS,
    })
    expect(learnerCtrl.lifecycle.value).toBe('ready')
    expect(learnerCtrl.permissions.value.canReadPrivateTracks).toBe(true)
    expect(learnerCtrl.permissions.value.canWritePrivateTracks).toBe(false)
    expect(learnerCtrl.permissions.value.canReadCohortDashboard).toBe(false)
    expect(learnerCtrl.permissions.value.canReadSeats).toBe(false)
    expect(learnerCtrl.privateTracks.value.length).toBe(2)
    expect(learnerCtrl.cohortDashboard.value).toBeNull()
    expect(learnerCtrl.activeSeatCount.value).toBe(0)
    expect(learnerCtrl.seatLimit.value).toBe(0)
    expect(learnerCtrl.seatUtilizationPercent.value).toBeNull()
    expect(learnerCtrl.seatGroups.value).toEqual([])
    expect(learnerCtrl.activeMonthlyCostCents.value).toBe(0)
    expect(learnerCtrl.poolMonthlyCostCents.value).toBe(0)
    expect(learnerCtrl.orgByokPosture.value).toBeNull()
    expect(learnerCtrl.routingDecision.value).toMatchObject({
      allowed: true, provider: null, keyId: null, keyVersion: null, model: null,
      allowProviderFallback: false, allowPayloadLogging: false, allowGatewayCache: false,
    })
    expect(learnerCtrl.ssoBindings.value).toEqual([])
    expect(learnerCtrl.ssoScimPosture.value).toBeNull()
    expect(learnerCtrl.activeOrganization.value).toMatchObject({ orgId: ORG_A_ID, slug: 'meridian-systems-academy', displayName: 'Meridian Systems Academy', status: 'active', mandatoryZdr: true })
    for (const forbiddenKey of ['seatLimit', 'seatUnitPriceCents', 'billingCurrency', 'allowedTenantDomains'] as const) {
      expect(forbiddenKey in (learnerCtrl.activeOrganization.value ?? {}), `learner activeOrganization must omit ${forbiddenKey}`).toBe(false)
      expect((learnerCtrl.activeOrganization.value as Record<string, unknown> | null)?.[forbiddenKey]).toBeUndefined()
    }

    // Mounted desk hides seat counts/ratios, billing totals, and BYOK metadata in BOTH rail and tracks pane for non-admins
    for (const roleCase of [
      { token: INSTRUCTOR_TOKEN, role: 'org_instructor' as const, targetRecord: undefined },
      { token: LEARNER_TOKEN, role: 'org_learner' as const, targetRecord: learnerTarget },
    ]) {
      const roleWrapper = mountDesk({
        initialPane: 'tracks',
        authenticatedTokenIdentifier: roleCase.token,
        membership: makeMembership({ tokenIdentifier: roleCase.token, role: roleCase.role }),
        seat: makeSeat({ assignedTokenIdentifier: roleCase.token }),
        targetRecord: roleCase.targetRecord,
      })
      expect(roleWrapper.find('[data-testid="teams-rail-seat-admin-notice"]').exists(), roleCase.role).toBe(true)
      expect(roleWrapper.find('[data-testid="teams-rail-seat-ratio"]').exists(), roleCase.role).toBe(false)
      expect(roleWrapper.find('[data-testid="teams-rail-seat-meta"]').exists(), roleCase.role).toBe(false)
      expect(roleWrapper.get('[data-testid="teams-rail-btn-policy"]').text(), roleCase.role).toContain('Admin scope · Governance policy')
      expect(roleWrapper.get('[data-testid="teams-rail-btn-policy"]').text(), roleCase.role).not.toContain('SSO verified')
      expect(roleWrapper.find('[data-testid="teams-seat-groups-admin-notice"]').exists(), roleCase.role).toBe(true)
      expect(roleWrapper.find('[data-testid="teams-seat-group-grp-eng-01"]').exists(), roleCase.role).toBe(false)
      expect(roleWrapper.text(), roleCase.role).not.toContain('No SCIM provisioning groups synced yet.')
      expect(roleWrapper.text(), roleCase.role).not.toContain('38 / 50')
      expect(roleWrapper.text(), roleCase.role).not.toContain('38/50')
      expect(roleWrapper.text(), roleCase.role).not.toContain('0 / 0')
      expect(roleWrapper.text(), roleCase.role).not.toContain('$1,450/mo')
      expect(roleWrapper.text(), roleCase.role).not.toContain('$1,102/mo')
      expect(roleWrapper.html(), roleCase.role).not.toContain('org-byok-key-8f2a')
      expect(roleWrapper.html(), roleCase.role).not.toContain('anthropic/claude-sonnet-4')
      roleWrapper.unmount()
    }

    // Admin left-rail policySub reflects actual SSO posture presence (never says "SSO verified" when ssoScimPosture is null)
    const adminNoSsoWrapper = mountDesk({ ssoScimPosture: null })
    expect(adminNoSsoWrapper.get('[data-testid="teams-rail-btn-policy"]').text()).toContain('Mandatory ZDR on · SSO pending')
    expect(adminNoSsoWrapper.get('[data-testid="teams-rail-btn-policy"]').text()).not.toContain('SSO verified')
    adminNoSsoWrapper.unmount()
    const adminWithSsoWrapper = mountDesk()
    expect(adminWithSsoWrapper.get('[data-testid="teams-rail-btn-policy"]').text()).toContain('Mandatory ZDR on · SSO verified')
    adminWithSsoWrapper.unmount()
  })

  it('enforces #564 k >= 5 disclosure control, formal multi-viewer hold, and Learn Standard #20 / PII isolation with zero leaked values', async () => {
    expect(ORG_COHORT_MIN_DISTINCT_LEARNERS).toBe(5)

    // 1. Published cohort with a k < 5 track cell and k < 5 filter slice
    const wrapper = mountDesk()
    expect(wrapper.get('[data-testid="teams-kpi-independent"]').text()).toBe('74%')
    expect(wrapper.get('[data-testid="teams-kpi-retained"]').text()).toBe('68%')
    // Suppressed track-03 MUST be projected to opaque track-suppressed-3 with ZERO leaked title/rates!
    expect(wrapper.find('[data-testid="teams-track-cell-track-suppressed-3"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="teams-pane-mastery"]').text()).not.toContain('Zero-Trust Cryptography Pilot')
    expect(wrapper.get('[data-testid="teams-pane-mastery"]').text()).not.toContain('62%')
    expect(wrapper.get('[data-testid="teams-pane-mastery"]').text()).not.toContain('54%')

    // Selecting suppressed slice switches to #564 neutral suppression shield and hides export CTA
    await wrapper.get('[data-testid="teams-cohort-filter"]').setValue('slice-suppressed-3')
    expect(wrapper.find('[data-testid="teams-cohort-suppressed-shield"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="teams-cohort-suppressed-shield"]').attributes('data-tone')).toBe('neutral')
    expect(wrapper.find('[data-testid="teams-export-cohort-cta"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="teams-pane-mastery"]').text()).not.toContain('Security Fellows Pilot')
    expect(wrapper.get('[data-testid="teams-pane-mastery"]').text()).not.toContain('65%')

    // Clicking "View all eligible org cohorts" restores active view and focus to filter select
    await wrapper.get('[data-testid="teams-clear-suppression-cta"]').trigger('click')
    await nextTick()
    expect(wrapper.find('[data-testid="teams-mastery-active"]').exists()).toBe(true)
    expect((document.activeElement as HTMLElement | null)?.getAttribute('data-testid')).toBe('teams-cohort-filter')
    wrapper.unmount()

    // 2. Formal #564 multi-viewer disclosure hold (formalMultiViewerDisclosureApproved: false)
    const holdWrapper = mountDesk({ cohortDashboard: makeCohortDashboard({ formalMultiViewerDisclosureApproved: false }) })
    expect(holdWrapper.find('[data-testid="teams-cohort-disclosure-hold"]').exists()).toBe(true)
    expect(holdWrapper.get('[data-testid="teams-cohort-disclosure-hold"]').text()).toContain('formal_multi_viewer_disclosure_not_approved')
    expect(holdWrapper.find('[data-testid="teams-mastery-active"]').exists()).toBe(false)
    expect(holdWrapper.find('[data-testid="teams-export-cohort-cta"]').exists()).toBe(false)
    expect(holdWrapper.text()).not.toContain('74%')
    holdWrapper.unmount()

    // 3. Whole-cohort k < 5 suppression
    const smallWrapper = mountDesk({
      cohortDashboard: makeCohortDashboard({
        cohortTotalDistinctLearners: 4,
        publishedPopulation: { distinctLearnerCount: 4, masteryRatePercent: 81, retention30dRatePercent: 72, activeWeeklyRatePercent: 90, medianSessionsCompleted: 8 },
        filterSlices: [], trackCells: [],
      }),
    })
    expect(smallWrapper.find('[data-testid="teams-cohort-suppressed-shield"]').exists()).toBe(true)
    expect(smallWrapper.text()).not.toContain('81%')
    smallWrapper.unmount()

    // 4. Individual learner PII or Learn Standard #20 keys inside cohortDashboard -> disclosure_hold with ZERO leaked values
    const piiWrapper = mountDesk({
      cohortDashboard: { ...makeCohortDashboard(), learnerRows: [{ learnerName: 'Leaked Learner', email: 'leaked@meridian.example' }] },
    })
    expect(piiWrapper.find('[data-testid="teams-cohort-disclosure-hold"]').exists()).toBe(true)
    expect(piiWrapper.get('[data-testid="teams-cohort-disclosure-hold"]').text()).toContain('individual_learner_fields_forbidden')
    expect(piiWrapper.html()).not.toContain('Leaked Learner')
    expect(piiWrapper.html()).not.toContain('leaked@meridian.example')
    piiWrapper.unmount()

    const learn20Wrapper = mountDesk({
      cohortDashboard: { ...makeCohortDashboard(), gradingRubric: 'SECRET RUBRIC CRITERIA' },
    })
    expect(learn20Wrapper.find('[data-testid="teams-cohort-disclosure-hold"]').exists()).toBe(true)
    expect(learn20Wrapper.get('[data-testid="teams-cohort-disclosure-hold"]').text()).toContain('learn20_forbidden_field')
    expect(learn20Wrapper.html()).not.toContain('SECRET RUBRIC CRITERIA')
    learn20Wrapper.unmount()

    // 5. #20 or individual learner keys inside privateTracks or seatGroups -> fail-closed unavailable
    const leakTrackCtrl = useLearnM5TeamsAcademies({
      enabled: true, checkingAccess: false, capabilities: ALL_CAPS,
      authenticatedTokenIdentifier: ADMIN_TOKEN, requestedOrgId: ORG_A_ID,
      organization: makeOrg(), membership: makeMembership(), seat: makeSeat(),
      privateTracks: [{ ...makePrivateTracks()[0], answerKey: 'SECRET_ANSWER_42' }], nowMs: NOW_MS,
    })
    expect(leakTrackCtrl.lifecycle.value).toBe('unavailable')
    expect(leakTrackCtrl.unavailableReason.value).toBe('disclosure_rejected')
    expect(leakTrackCtrl.privateTracks.value).toEqual([])
  })

  it('computes $29/seat/mo pricing via computeOrgMonthlySeatCostCents and wires Private Tracks & Seats pane cleanly', async () => {
    expect(computeOrgMonthlySeatCostCents(50)).toBe(145_000)
    expect(computeOrgMonthlySeatCostCents(38)).toBe(110_200)
    expect(formatOrgMonthlyUsd(145_000)).toBe('$1,450/mo')
    expect(formatOrgMonthlyUsd(110_200)).toBe('$1,102/mo')

    const wrapper = mountDesk({ initialPane: 'tracks' })
    expect(wrapper.get('[data-testid="teams-rail-seat-ratio"]').text()).toBe('38 / 50 seats')
    expect(wrapper.get('[data-testid="teams-rail-seat-meta"]').text()).toContain('12 open · $1,450/mo billed')
    expect(wrapper.get('[data-testid="teams-seat-summary-line"]').text()).toContain('38 / 50 seats assigned · 12 open seats · $29/seat/mo ($1,450/mo pool · $1,102/mo active)')
    expect(wrapper.find('[data-testid="teams-private-track-org-trk-dist-01"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="teams-seat-group-grp-eng-01"]').exists()).toBe(true)

    await wrapper.get('[data-testid="teams-create-track-cta"]').trigger('click')
    expect(wrapper.emitted('create-private-track')?.length).toBe(1)
    await wrapper.get('[data-testid="teams-edit-track-org-trk-dist-01"]').trigger('click')
    expect(wrapper.emitted('edit-private-track')?.[0]?.[0]).toMatchObject({ orgId: ORG_A_ID, trackId: 'org-trk-dist-01' })
    await wrapper.get('[data-testid="teams-adjust-seats-cta"]').trigger('click')
    expect(wrapper.emitted('adjust-seat-count')?.[0]?.[0]).toMatchObject({ orgId: ORG_A_ID, currentSeatLimit: 50, activeSeatCount: 38 })
    wrapper.unmount()
  })

  it('enforces Mandatory Org ZDR fail-closed across ALL panes, bans plaintext key hydration, and wipes write-only key inputs immediately', async () => {
    // 1. Plaintext API key inside orgCredential fails closed immediately (zero browser secret hydration)
    const secretCtrl = useLearnM5TeamsAcademies({
      enabled: true, checkingAccess: false, capabilities: ALL_CAPS,
      authenticatedTokenIdentifier: ADMIN_TOKEN, requestedOrgId: ORG_A_ID,
      organization: makeOrg(), membership: makeMembership(), seat: makeSeat(),
      orgCredential: { ...makeCredential(), apiKey: 'sk-or-live-forbidden-plaintext' }, nowMs: NOW_MS,
    })
    expect(secretCtrl.lifecycle.value).toBe('unavailable')
    expect(secretCtrl.unavailableReason.value).toBe('plaintext_secret_forbidden')
    expect(secretCtrl.orgByokPosture.value).toBeNull()

    // 2. Mandatory ZDR with stale attestation or missing credential -> zdrBlocked pinned across mastery, tracks, AND policy panes
    const staleWrapper = mountDesk({
      initialPane: 'mastery',
      orgCredential: makeCredential({ zdrVerifiedAtMs: NOW_MS - 45 * 86_400_000 }),
    })
    expect(staleWrapper.get('[data-testid="teams-governance-desk"]').attributes('data-zdr-blocked')).toBe('true')
    expect(staleWrapper.get('[data-testid="teams-zdr-blocked-alert"]').attributes('data-reason')).toBe('zdr_verification_stale')
    // Switch to tracks pane -> alert STILL pinned!
    await staleWrapper.get('[data-testid="teams-rail-btn-tracks"]').trigger('click')
    expect(staleWrapper.find('[data-testid="teams-pane-tracks"]').exists()).toBe(true)
    expect(staleWrapper.find('[data-testid="teams-zdr-blocked-alert"]').exists()).toBe(true)
    // Click "Configure ZDR-verified org key" -> jumps to policy pane and opens write-only key form
    await staleWrapper.get('[data-testid="teams-zdr-configure-cta"]').trigger('click')
    await nextTick()
    expect(staleWrapper.find('[data-testid="teams-pane-policy"]').exists()).toBe(true)
    expect(staleWrapper.find('[data-testid="teams-byok-writeonly-form"]').exists()).toBe(true)

    // Submit write-only key -> emits once, clears input immediately, NEVER retains secret in DOM or state, stays fail-closed until server confirms (G-06)
    const keyInput = staleWrapper.get('[data-testid="teams-byok-key-input"]')
    const sentinelSecret = 'sk-or-v1-ephemeral-writeonly-99887766'
    await keyInput.setValue(sentinelSecret)
    await staleWrapper.get('[data-testid="teams-byok-writeonly-form"]').trigger('submit')
    const submitted = staleWrapper.emitted('submit-byok-key')
    expect(submitted?.length).toBe(1)
    expect(submitted?.[0]?.[0]).toMatchObject({ orgId: ORG_A_ID, provider: 'openrouter', plaintextKey: sentinelSecret, allowedModels: ['anthropic/claude-sonnet-4'] })
    expect(staleWrapper.html()).not.toContain(sentinelSecret)
    expect(staleWrapper.vm.controller.statusMessage.value).not.toContain(sentinelSecret)
    expect(staleWrapper.vm.controller.templateFingerprint.value).not.toContain(sentinelSecret)
    expect(staleWrapper.vm.controller.zdrBlocked.value).toBe(true)
    staleWrapper.unmount()

    // 3. Verified BYOK displays canonical AAD descriptor and keeps revocation server-confirmed (G-06) until Convex updates orgCredential
    const verifiedWrapper = mountDesk({ initialPane: 'policy' })
    expect(verifiedWrapper.vm.controller.zdrBlocked.value).toBe(false)
    expect(verifiedWrapper.get('[data-testid="teams-pane-policy"]').text()).toContain(buildOrgByokAadDescriptor(makeCredential()))
    await verifiedWrapper.get('[data-testid="teams-revoke-key-cta"]').trigger('click')
    expect(verifiedWrapper.emitted('revoke-byok-key')?.length).toBe(1)
    expect(verifiedWrapper.vm.controller.zdrBlocked.value).toBe(false)
    expect(verifiedWrapper.vm.controller.statusMessage.value).toContain('Requested Org BYOK key revocation')
    await verifiedWrapper.setProps({ orgCredential: makeCredential({ status: 'revoked', zdrVerified: false, zdrVerifiedAtMs: null }) })
    expect(verifiedWrapper.vm.controller.zdrBlocked.value).toBe(true)
    expect(verifiedWrapper.find('[data-testid="teams-zdr-blocked-alert"]').exists()).toBe(true)
    expect(verifiedWrapper.get('[data-testid="teams-zdr-blocked-alert"]').attributes('data-reason')).toBe('org_credential_revoked')
    verifiedWrapper.unmount()

    // 4. toggleMandatoryZdr() NEVER optimistically clears zdrBlocked before authoritative organization.mandatoryZdr updates (G-06)
    const blockedWrapper = mountDesk({ initialPane: 'policy', orgCredential: null })
    expect(blockedWrapper.vm.controller.zdrBlocked.value).toBe(true)
    expect(blockedWrapper.vm.controller.effectiveMandatoryZdr.value).toBe(true)
    await blockedWrapper.get('[data-testid="teams-zdr-switch"]').trigger('click')
    const zdrEmits = blockedWrapper.emitted('toggle-mandatory-zdr')
    expect(zdrEmits?.length).toBe(1)
    expect(zdrEmits?.[0]?.[0]).toMatchObject({ orgId: ORG_A_ID, mandatoryZdr: false })
    expect(blockedWrapper.vm.controller.effectiveMandatoryZdr.value).toBe(true)
    expect(blockedWrapper.vm.controller.zdrBlocked.value).toBe(true)
    expect(blockedWrapper.find('[data-testid="teams-zdr-blocked-alert"]').exists()).toBe(true)
    await blockedWrapper.setProps({ organization: makeOrg({ mandatoryZdr: false }) })
    expect(blockedWrapper.vm.controller.effectiveMandatoryZdr.value).toBe(false)
    expect(blockedWrapper.vm.controller.zdrBlocked.value).toBe(false)
    expect(blockedWrapper.find('[data-testid="teams-zdr-blocked-alert"]').exists()).toBe(false)
    blockedWrapper.unmount()

    // 5. Direct Org A -> Org B admin switch wipes unsaved Org A write-only BYOK input and resets openKeyFormSignal cleanly
    const orgSwitchWrapper = mountDesk({ initialPane: 'mastery', orgCredential: null })
    await orgSwitchWrapper.get('[data-testid="teams-zdr-configure-cta"]').trigger('click')
    await nextTick()
    expect(orgSwitchWrapper.find('[data-testid="teams-byok-writeonly-form"]').exists()).toBe(true)
    const orgAInputEl = orgSwitchWrapper.get('[data-testid="teams-byok-key-input"]').element as HTMLInputElement
    const unsavedOrgAValue = 'org-a-unsaved-writeonly-value-0001'
    await orgSwitchWrapper.get('[data-testid="teams-byok-key-input"]').setValue(unsavedOrgAValue)
    expect(orgAInputEl.value).toBe(unsavedOrgAValue)

    const orgBToken = 'idp.northbridge.example|admin-02'
    await orgSwitchWrapper.setProps({
      authenticatedTokenIdentifier: orgBToken,
      requestedOrgId: ORG_B_ID,
      organization: makeOrg({ orgId: ORG_B_ID, slug: 'northbridge-academy', displayName: 'Northbridge Academy', mandatoryZdr: true }),
      membership: makeMembership({ membershipId: 'mem-b-01', orgId: ORG_B_ID, tokenIdentifier: orgBToken, seatId: 'seat-b-01' }),
      seat: makeSeat({ seatId: 'seat-b-01', orgId: ORG_B_ID, assignedTokenIdentifier: orgBToken }),
      cohortDashboard: makeCohortDashboard({ orgId: ORG_B_ID }),
      privateTracks: makePrivateTracks(ORG_B_ID),
      seatGroups: makeSeatGroups(ORG_B_ID),
      orgCredential: null,
      ssoBindings: [makeSsoBinding({ bindingId: 'sso-b-01', orgId: ORG_B_ID, canonicalTokenIdentifier: orgBToken })],
      ssoScimPosture: makeSsoPosture({ orgId: ORG_B_ID }),
    })
    await nextTick()
    expect(orgAInputEl.value).toBe('')
    expect(orgSwitchWrapper.find('[data-testid="teams-byok-writeonly-form"]').exists()).toBe(false)
    expect(orgSwitchWrapper.html()).not.toContain(unsavedOrgAValue)
    await orgSwitchWrapper.get('[data-testid="teams-rotate-key-cta"]').trigger('click')
    await nextTick()
    expect((orgSwitchWrapper.get('[data-testid="teams-byok-key-input"]').element as HTMLInputElement).value).toBe('')
    orgSwitchWrapper.unmount()

    // 6. verifyZdrAttestation() NEVER reports verified solely from decision.allowed (e.g. mandatoryZdr: false, zdrVerified: false) (G-06)
    const onVerify = vi.fn()
    const stdRouteCtrl = useLearnM5TeamsAcademies({
      enabled: true, checkingAccess: false, capabilities: ALL_CAPS,
      authenticatedTokenIdentifier: ADMIN_TOKEN, requestedOrgId: ORG_A_ID,
      organization: makeOrg({ mandatoryZdr: false }), membership: makeMembership(), seat: makeSeat(),
      orgCredential: makeCredential({ zdrVerified: false, zdrVerifiedAtMs: null }), nowMs: NOW_MS,
      onVerifyZdrAttestation: onVerify,
    })
    expect(stdRouteCtrl.routingDecision.value?.allowed).toBe(true)
    expect(stdRouteCtrl.routingDecision.value?.reasonCode).toBe('allowed_org_byok_standard')
    const verifyRes = stdRouteCtrl.verifyZdrAttestation()
    expect(verifyRes?.allowed).toBe(true)
    expect(onVerify).toHaveBeenCalledTimes(1)
    expect(stdRouteCtrl.statusMessage.value).toBe('Org ZDR attestation verification requested — awaiting server confirmation.')
    expect(stdRouteCtrl.statusMessage.value.toLowerCase()).not.toContain('attestation verified')
    expect(stdRouteCtrl.liveAnnouncement.value.toLowerCase()).not.toContain('attestation verified')
  })

  it('projects org-scoped identifier-free SCIM/portability previews and wipes privileged state on same-principal org_admin -> org_instructor downgrade', async () => {
    const onSso = vi.fn(); const onProv = vi.fn(); const onDeprov = vi.fn(); const onPort = vi.fn()
    const membershipRef = ref<OrgMembership>(makeMembership())
    const ctrl = useLearnM5TeamsAcademies({
      enabled: true, checkingAccess: false, capabilities: ALL_CAPS,
      authenticatedTokenIdentifier: ADMIN_TOKEN, requestedOrgId: ORG_A_ID,
      organization: makeOrg(), membership: membershipRef, seat: makeSeat(), activeSeatCount: 38,
      seatGroups: makeSeatGroups(), orgCredential: makeCredential(),
      ssoBindings: [makeSsoBinding()], ssoScimPosture: makeSsoPosture(), nowMs: NOW_MS,
      onEvaluateSsoLink: onSso, onEvaluateScimProvision: onProv, onEvaluateScimDeprovision: onDeprov, onEvaluatePortability: onPort,
    })

    // Rejects email-only implicit merging fail-closed
    const implicitDeny = ctrl.evaluateSsoLinkPreview({
      orgId: ORG_A_ID, idpId: 'idp-okta-01', idpIssuer: IDP_ISSUER, externalSubject: '00u-new-subj', protocol: 'oidc',
      verifiedEmail: 'learner@meridian.example', verifiedEmailDomain: 'meridian.example', allowedTenantDomains: ['meridian.example'],
      authenticatedPersonalTokenIdentifier: LEARNER_TOKEN, explicitLinkAuthorized: false,
      existingBindingsForTuple: [], existingPersonalAccountMatchedByEmailOnly: true, nowMs: NOW_MS,
    })
    expect(implicitDeny?.allowed).toBe(false)
    expect(implicitDeny?.reasonCode).toBe('implicit_email_or_domain_merge_forbidden')

    // Allows explicit immutable external subject binding with personal identity preserved
    const explicitOk = ctrl.evaluateSsoLinkPreview({
      orgId: ORG_A_ID, idpId: 'idp-okta-01', idpIssuer: IDP_ISSUER, externalSubject: '00u-new-subj', protocol: 'oidc',
      verifiedEmail: 'learner@meridian.example', verifiedEmailDomain: 'meridian.example', allowedTenantDomains: ['meridian.example'],
      authenticatedPersonalTokenIdentifier: LEARNER_TOKEN, explicitLinkAuthorized: true,
      existingBindingsForTuple: [], existingPersonalAccountMatchedByEmailOnly: true, nowMs: NOW_MS,
    })
    expect(explicitOk?.allowed).toBe(true)
    expect(explicitOk?.allowed && explicitOk.preservedPersonalIdentity).toBe(true)

    // Rejects cross-org SSO link evaluation fail-closed
    const crossOrgSso = ctrl.evaluateSsoLinkPreview({ orgId: ORG_B_ID })
    expect(crossOrgSso?.allowed).toBe(false)
    expect(crossOrgSso?.reasonCode).toBe('binding_tuple_mismatch')

    // SCIM provision enforces seat ceiling
    const seatCapDeny = ctrl.evaluateScimProvisionPreview({
      idempotencyKey: 'scim-req-01', transitionType: 'provision', orgId: ORG_A_ID,
      verifiedBinding: { idpId: 'idp-okta-01', idpIssuer: IDP_ISSUER, protocol: 'oidc', externalSubject: '00u-new-subj' },
      canonicalTokenIdentifier: LEARNER_TOKEN, targetRole: 'org_learner',
      existingMembership: null, allocatedSeat: null, existingSsoBindings: [],
      activeOrgSeatCount: 50, orgSeatLimit: 50, nowMs: NOW_MS,
    })
    expect(seatCapDeny?.ok).toBe(false)
    expect(!seatCapDeny?.ok && seatCapDeny?.reasonCode).toBe('seat_limit_exceeded')

    // SCIM deprovision projects strict org-scoped, identifier-free summary (ZERO Org B IDs, ZERO individual history counts like 42)
    const deprovInput = {
      idempotencyKey: 'scim-idem-0001', orgId: ORG_A_ID,
      verifiedBinding: { idpId: 'idp-okta-01', idpIssuer: IDP_ISSUER, protocol: 'oidc', externalSubject: '00u-learner-01' },
      canonicalTokenIdentifier: LEARNER_TOKEN,
      memberships: [
        makeMembership({ membershipId: 'mem-l1', orgId: ORG_A_ID, tokenIdentifier: LEARNER_TOKEN, role: 'org_learner', seatId: 'seat-l1' }),
        makeMembership({ membershipId: 'mem-other', orgId: ORG_B_ID, tokenIdentifier: LEARNER_TOKEN, role: 'org_learner', seatId: 'seat-other' }),
      ],
      seats: [
        makeSeat({ seatId: 'seat-l1', orgId: ORG_A_ID, assignedTokenIdentifier: LEARNER_TOKEN }),
        makeSeat({ seatId: 'seat-other', orgId: ORG_B_ID, assignedTokenIdentifier: LEARNER_TOKEN }),
      ],
      ssoBindings: [
        makeSsoBinding({ bindingId: 'sso-l1', externalSubject: '00u-learner-01', canonicalTokenIdentifier: LEARNER_TOKEN }),
        makeSsoBinding({ bindingId: 'sso-other', orgId: ORG_B_ID, externalSubject: '00u-other-org', canonicalTokenIdentifier: LEARNER_TOKEN }),
      ],
      personalHistoryRecordCount: 42, nowMs: NOW_MS,
    }
    const deprov = ctrl.evaluateScimDeprovisionPreview(deprovInput)
    expect(deprov).toEqual({
      ok: true, idempotencyKey: 'scim-idem-0001', orgId: ORG_A_ID, idempotentNoOp: false,
      offboardedCount: 1, revokedSeatCount: 1, revokedBindingCount: 1,
      personalHistoryPreserved: true, personalHistoryDeletedCount: 0,
    })
    const deprovSerialized = JSON.stringify({ ret: deprov, state: ctrl.lastScimDeprovisionDecision.value, emitted: onDeprov.mock.calls[0]?.[0], status: ctrl.statusMessage.value, live: ctrl.liveAnnouncement.value })
    for (const forbidden of ['mem-other', 'seat-other', 'sso-other', ORG_B_ID, 'mem-l1', 'seat-l1', 'sso-l1', '42', 'retainedPersonalHistoryRecordCount', 'preservedOtherOrg', 'updatedMemberships', 'updatedSeats', 'updatedSsoBindings']) {
      expect(deprovSerialized, `must not leak ${forbidden}`).not.toContain(forbidden)
    }
    expect(ctrl.statusMessage.value).toBe('SCIM deprovision previewed — org access revoked; personal learning history preserved.')

    // Mounted desk DOM announcements also never expose Org B IDs or individual history count (42)
    const mountedAdmin = mountDesk()
    mountedAdmin.vm.controller.evaluateScimDeprovisionPreview(deprovInput)
    await nextTick()
    expect(mountedAdmin.get('[data-testid="teams-status-banner"]').text()).toBe('SCIM deprovision previewed — org access revoked; personal learning history preserved.')
    expect(mountedAdmin.html()).not.toContain('mem-other')
    expect(mountedAdmin.html()).not.toContain('seat-other')
    expect(mountedAdmin.html()).not.toContain('sso-other')
    expect(mountedAdmin.get('[data-testid="teams-live-region"]').text()).not.toContain('42')
    mountedAdmin.unmount()

    // Offboarding portability projects org-scoped counts only (ZERO other-org, other-learner, or personal record IDs)
    const portability = ctrl.evaluatePortabilityPreview({
      trigger: 'org_member_offboarded', orgId: ORG_A_ID, memberTokenIdentifier: LEARNER_TOKEN,
      records: [
        { recordId: 'rec-personal-1', ownershipClass: 'personal_portable', ownerOrgId: null, ownerTokenIdentifier: LEARNER_TOKEN },
        { recordId: 'rec-other-learner-88', ownershipClass: 'personal_portable', ownerOrgId: null, ownerTokenIdentifier: INSTRUCTOR_TOKEN },
        { recordId: 'rec-other-org-99', ownershipClass: 'org_owned_instructional', ownerOrgId: ORG_B_ID, ownerTokenIdentifier: null },
        { recordId: 'rec-org-1', ownershipClass: 'org_owned_instructional', ownerOrgId: ORG_A_ID, ownerTokenIdentifier: null },
      ],
    })
    expect(portability).toEqual({
      ok: true, trigger: 'org_member_offboarded', orgId: ORG_A_ID,
      immediateRevocations: { orgPrivateTracks: 'revoked', orgCohortDashboards: 'revoked', orgByokZdr: 'revoked', orgSsoBinding: 'revoked', seatAllocation: 'revoked' },
      learnerPersonalMasteryPreserved: true, orgOwnedRecordsPreservedUnderRetention: true,
      orgOwnedAccessRevokedCount: 1, orgOwnedRetainedCount: 1,
    })
    const portSerialized = JSON.stringify({ ret: portability, state: ctrl.lastPortabilityResult.value, emitted: onPort.mock.calls[0]?.[0] })
    for (const forbidden of ['rec-other-org-99', 'rec-other-learner-88', 'rec-personal-1', 'rec-org-1', ORG_B_ID]) {
      expect(portSerialized, `portability must not leak ${forbidden}`).not.toContain(forbidden)
    }
    expect(onSso).toHaveBeenCalledTimes(3)
    expect(onProv).toHaveBeenCalledTimes(1)
    expect(onDeprov).toHaveBeenCalledTimes(1)
    expect(onPort).toHaveBeenCalledTimes(1)

    // Pre-downgrade sanity: admin holds seat counts, billing/domain org fields, full BYOK routing metadata, and all 4 privileged preview results
    expect(ctrl.activeSeatCount.value).toBe(38)
    expect(ctrl.seatLimit.value).toBe(50)
    expect(ctrl.seatUtilizationPercent.value).toBe(76)
    expect(ctrl.activeOrganization.value).toMatchObject({
      orgId: ORG_A_ID, seatLimit: 50, seatUnitPriceCents: 2900, billingCurrency: 'USD', allowedTenantDomains: ['meridian.example'],
    })
    expect(ctrl.routingDecision.value).toMatchObject({ allowed: true, provider: 'openrouter', keyId: 'org-byok-key-8f2a', keyVersion: 3, model: 'anthropic/claude-sonnet-4' })
    expect(ctrl.lastSsoLinkDecision.value).not.toBeNull()
    expect(ctrl.lastScimProvisionDecision.value).not.toBeNull()
    expect(ctrl.lastScimDeprovisionDecision.value).not.toBeNull()
    expect(ctrl.lastPortabilityResult.value).not.toBeNull()

    // Same-principal org_admin -> org_instructor downgrade immediately wipes seat counts, BYOK routing metadata, and privileged SCIM/SSO previews!
    membershipRef.value = makeMembership({ role: 'org_instructor' })
    expect(ctrl.activeRole.value).toBe('org_instructor')
    expect(ctrl.activeOrganization.value).toMatchObject({ orgId: ORG_A_ID, slug: 'meridian-systems-academy', displayName: 'Meridian Systems Academy', status: 'active', mandatoryZdr: true })
    for (const forbiddenKey of ['seatLimit', 'seatUnitPriceCents', 'billingCurrency', 'allowedTenantDomains'] as const) {
      expect(forbiddenKey in (ctrl.activeOrganization.value ?? {}), `downgraded activeOrganization must drop ${forbiddenKey}`).toBe(false)
      expect((ctrl.activeOrganization.value as Record<string, unknown> | null)?.[forbiddenKey]).toBeUndefined()
    }
    expect(ctrl.activeSeatCount.value).toBe(0)
    expect(ctrl.seatLimit.value).toBe(0)
    expect(ctrl.openSeatCount.value).toBe(0)
    expect(ctrl.seatUtilizationPercent.value).toBeNull()
    expect(ctrl.activeMonthlyCostCents.value).toBe(0)
    expect(ctrl.poolMonthlyCostCents.value).toBe(0)
    expect(ctrl.seatGroups.value).toEqual([])
    expect(ctrl.orgByokPosture.value).toBeNull()
    expect(ctrl.ssoBindings.value).toEqual([])
    expect(ctrl.ssoScimPosture.value).toBeNull()
    expect(ctrl.routingDecision.value).toMatchObject({
      allowed: true, provider: null, keyId: null, keyVersion: null, model: null,
      requireZeroDataRetention: true, denyProviderDataCollection: true,
      allowProviderFallback: false, allowPayloadLogging: false, allowGatewayCache: false,
    })
    expect(ctrl.lastSsoLinkDecision.value).toBeNull()
    expect(ctrl.lastScimProvisionDecision.value).toBeNull()
    expect(ctrl.lastScimDeprovisionDecision.value).toBeNull()
    expect(ctrl.lastPortabilityResult.value).toBeNull()
    expect(ctrl.statusMessage.value).toBe('')
    expect(ctrl.liveAnnouncement.value).toBe('')
  })

  it('strictly disables ALL gated action CTAs while checkingAccess is true and preserves focus across transitions (G-06/G-08)', async () => {
    const wrapper = mountDesk({ checkingAccess: true, orgCredential: null })
    expect(wrapper.find('[data-testid="teams-checking-access-banner"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="teams-export-cohort-cta"]').attributes('disabled')).toBeDefined()
    expect(wrapper.get('[data-testid="teams-export-cohort-cta"]').attributes('aria-disabled')).toBe('true')
    expect(wrapper.get('[data-testid="teams-zdr-configure-cta"]').attributes('disabled')).toBeDefined()
    expect(wrapper.get('[data-testid="teams-zdr-recheck-cta"]').attributes('disabled')).toBeDefined()

    await wrapper.get('[data-testid="teams-rail-btn-tracks"]').trigger('click')
    expect(wrapper.get('[data-testid="teams-create-track-cta"]').attributes('disabled')).toBeDefined()
    expect(wrapper.get('[data-testid="teams-edit-track-org-trk-dist-01"]').attributes('disabled')).toBeDefined()
    expect(wrapper.get('[data-testid="teams-adjust-seats-cta"]').attributes('disabled')).toBeDefined()

    await wrapper.get('[data-testid="teams-rail-btn-policy"]').trigger('click')
    expect(wrapper.get('[data-testid="teams-zdr-switch"]').attributes('disabled')).toBeDefined()
    expect(wrapper.get('[data-testid="teams-rotate-key-cta"]').attributes('disabled')).toBeDefined()
    expect(wrapper.get('[data-testid="teams-verify-zdr-cta"]').attributes('disabled')).toBeDefined()
    expect(wrapper.get('[data-testid="teams-rotate-scim-cta"]').attributes('disabled')).toBeDefined()
    expect(wrapper.get('[data-testid="teams-inspect-idp-cta"]').attributes('disabled')).toBeDefined()

    // Focus retention when checkingAccess flips false -> true while focused on a gated CTA
    await wrapper.setProps({ checkingAccess: false })
    const rotateBtn = wrapper.get('[data-testid="teams-rotate-key-cta"]').element as HTMLButtonElement
    rotateBtn.focus()
    expect(document.activeElement).toBe(rotateBtn)
    await wrapper.setProps({ checkingAccess: true })
    await nextTick()
    expect(wrapper.element.contains(document.activeElement)).toBe(true)
    expect(document.activeElement).not.toBe(document.body)
    wrapper.unmount()

    // Empty state also disables gated CTA while checkingAccess is true
    const emptyWrapper = mountDesk({
      checkingAccess: true, organization: makeOrg({ mandatoryZdr: false }),
      activeSeatCount: 0, cohortDashboard: null, privateTracks: [], seatGroups: [], orgCredential: null,
    })
    expect(emptyWrapper.find('[data-testid="teams-empty-view"]').exists()).toBe(true)
    expect(emptyWrapper.get('[data-testid="teams-empty-create-track-cta"]').attributes('disabled')).toBeDefined()
    emptyWrapper.unmount()
  })

  it('passes static source hygiene audit (zero raw hex, zero <style>, zero 100vh/100dvh, zero optional boolean props, opaque fingerprints)', () => {
    const compDir = resolve(REPO_ROOT, 'app/components/learn-v2/teams-academies')
    const vueFiles = readdirSync(compDir).filter(f => f.endsWith('.vue'))
    expect(vueFiles.length).toBeGreaterThanOrEqual(4)
    for (const file of vueFiles) {
      const src = readFileSync(resolve(compDir, file), 'utf8')
      expect(src, `${file} <style>`).not.toMatch(/<style\b/i)
      expect(src, `${file} raw hex`).not.toMatch(/-\[(?:[a-z-]+:)?#(?:[\da-f]{3}|[\da-f]{4}|[\da-f]{6}|[\da-f]{8})\]|#[0-9a-f]{6}\b/i)
      expect(src, `${file} 100vh/100dvh`).not.toMatch(/\b100d?vh\b/i)
      expect(src, `${file} optional boolean prop`).not.toMatch(/\?:\s*boolean\b/)
      expect(src, `${file} role="tablist"`).not.toContain('role="tablist"')
      expect(src, `${file} literal Tailwind green/emerald`).not.toMatch(/\b(?:bg|text|border)-(?:green|emerald)-\d+\b/)
    }
    const fp = computeTeamsOpaqueFingerprint({ token: ADMIN_TOKEN, org: ORG_A_ID, subject: '00u8f9a1b2c3d4e5' })
    expect(fp).toMatch(/^tmfp_[0-9a-f]{32}$/)
    expect(fp).not.toContain(ADMIN_TOKEN)
    expect(fp).not.toContain(ORG_A_ID)
    expect(fp).not.toContain('00u8f9a1b2c3d4e5')
  })
})
