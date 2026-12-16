<script setup lang="ts">
import { computed, nextTick, ref, useId, watch } from 'vue'
import { AlertCircle, AlertTriangle, CheckCircle2, LoaderCircle, ShieldCheck } from '@lucide/vue'
import type { OrgInferenceLane, OrgInferenceRoutingDecision, ScimProvisionDecision, SsoIdentityLinkDecision } from '#shared/learn-m5-teams-academies'
import { computeTeamsOpaqueFingerprint, formatOrgMonthlyUsd, useLearnM5TeamsAcademies, type OrgByokWriteOnlySubmission, type OrgInferenceRoutingPosture, type OrgScopedPortabilitySummary, type OrgScopedScimDeprovisionSummary, type TeamsGovernancePane } from '~/composables/useLearnM5TeamsAcademies'
import TeamsByokZdrSsoPane from './TeamsByokZdrSsoPane.vue'
import TeamsCohortMasteryPane from './TeamsCohortMasteryPane.vue'
import TeamsPrivateTracksSeatsPane from './TeamsPrivateTracksSeatsPane.vue'

// All boolean props are strictly required (G-08: zero optional boolean props coercing undefined -> false).
const props = defineProps<{
  enabled: boolean; checkingAccess: boolean; orgTenancyEnabled: boolean; orgPrivateTracksEnabled: boolean
  anonymizedCohortDashboardsEnabled: boolean; orgByokZdrEnabled: boolean; ssoScimEnabled: boolean
  authenticatedTokenIdentifier?: string | null; requestedOrgId?: string | null; organization?: unknown; membership?: unknown; seat?: unknown; targetRecord?: unknown
  activeSeatCount?: number; cohortDashboard?: unknown; privateTracks?: readonly unknown[] | null; seatGroups?: readonly unknown[] | null
  orgCredential?: unknown; requestedInferenceLane?: OrgInferenceLane | null; requestedInferenceModel?: string | null; maxZdrVerificationAgeMs?: number | null
  ssoBindings?: readonly unknown[] | null; ssoScimPosture?: unknown; nowMs?: number | null; initialPane?: TeamsGovernancePane
}>()

const emit = defineEmits<{
  'pane-change': [pane: TeamsGovernancePane]; 'export-cohort-summary': [payload: { readonly orgId: string; readonly cohortId: string; readonly sliceId: string; readonly epoch: number }]
  'create-private-track': [payload: { readonly orgId: string; readonly epoch: number }]; 'edit-private-track': [payload: { readonly orgId: string; readonly trackId: string; readonly epoch: number }]
  'adjust-seat-count': [payload: { readonly orgId: string; readonly currentSeatLimit: number; readonly activeSeatCount: number; readonly epoch: number }]
  'toggle-mandatory-zdr': [payload: { readonly orgId: string; readonly mandatoryZdr: boolean; readonly routingDecision: OrgInferenceRoutingDecision; readonly epoch: number }]
  'submit-byok-key': [payload: OrgByokWriteOnlySubmission]; 'verify-zdr-attestation': [payload: { readonly orgId: string; readonly routingDecision: OrgInferenceRoutingPosture; readonly epoch: number }]
  'revoke-byok-key': [payload: { readonly orgId: string; readonly keyId: string; readonly epoch: number }]; 'rotate-scim-token': [payload: { readonly orgId: string; readonly epoch: number }]
  'inspect-idp-metadata': [payload: { readonly orgId: string; readonly idpIssuer: string; readonly epoch: number }]
  'evaluate-sso-link': [decision: SsoIdentityLinkDecision]; 'evaluate-scim-provision': [decision: ScimProvisionDecision]
  'evaluate-scim-deprovision': [decision: OrgScopedScimDeprovisionSummary]; 'evaluate-portability': [result: OrgScopedPortabilitySummary]
}>()

const baseId = useId(); const mobileRailOpen = ref(false); const openKeyFormSignal = ref(0)
const rootRef = ref<HTMLElement | null>(null); const orgHeadingRef = ref<HTMLHeadingElement | null>(null); const checkingBannerRef = ref<HTMLElement | null>(null)
const zdrAlertRef = ref<HTMLElement | null>(null); const deniedHeadingRef = ref<HTMLHeadingElement | null>(null)
const unavailableHeadingRef = ref<HTMLHeadingElement | null>(null); const emptyHeadingRef = ref<HTMLHeadingElement | null>(null); const inspectorRef = ref<HTMLElement | null>(null)

const controller = useLearnM5TeamsAcademies({
  enabled: () => props.enabled, checkingAccess: () => props.checkingAccess,
  capabilities: () => ({ orgTenancy: props.orgTenancyEnabled, orgPrivateTracks: props.orgPrivateTracksEnabled, anonymizedCohortDashboards: props.anonymizedCohortDashboardsEnabled, orgByokZdr: props.orgByokZdrEnabled, ssoScim: props.ssoScimEnabled }),
  authenticatedTokenIdentifier: () => props.authenticatedTokenIdentifier, requestedOrgId: () => props.requestedOrgId,
  organization: () => props.organization, membership: () => props.membership, seat: () => props.seat, targetRecord: () => props.targetRecord,
  activeSeatCount: () => props.activeSeatCount, cohortDashboard: () => props.cohortDashboard, privateTracks: () => props.privateTracks,
  seatGroups: () => props.seatGroups, orgCredential: () => props.orgCredential, requestedInferenceLane: () => props.requestedInferenceLane,
  requestedInferenceModel: () => props.requestedInferenceModel, maxZdrVerificationAgeMs: () => props.maxZdrVerificationAgeMs,
  ssoBindings: () => props.ssoBindings, ssoScimPosture: () => props.ssoScimPosture, nowMs: () => props.nowMs, initialPane: props.initialPane,
  onPaneChange: p => emit('pane-change', p), onExportCohortSummary: p => emit('export-cohort-summary', p),
  onCreatePrivateTrack: p => emit('create-private-track', p), onEditPrivateTrack: p => emit('edit-private-track', p),
  onAdjustSeatCount: p => emit('adjust-seat-count', p), onToggleMandatoryZdr: p => emit('toggle-mandatory-zdr', p),
  onSubmitByokKey: p => emit('submit-byok-key', p), onVerifyZdrAttestation: p => emit('verify-zdr-attestation', p),
  onRevokeByokKey: p => emit('revoke-byok-key', p), onRotateScimToken: p => emit('rotate-scim-token', p),
  onInspectIdpMetadata: p => emit('inspect-idp-metadata', p), onEvaluateSsoLink: d => emit('evaluate-sso-link', d),
  onEvaluateScimProvision: d => emit('evaluate-scim-provision', d), onEvaluateScimDeprovision: d => emit('evaluate-scim-deprovision', d), onEvaluatePortability: r => emit('evaluate-portability', r),
})

const ring = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--learn-focus-ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-background'
const activeMonthlyCostLabel = computed(() => formatOrgMonthlyUsd(controller.activeMonthlyCostCents.value))
const poolMonthlyCostLabel = computed(() => formatOrgMonthlyUsd(controller.poolMonthlyCostCents.value))
const activeSectionTitle = computed(() => (controller.lifecycle.value === 'empty' ? 'New workspace setup' : controller.activePane.value === 'mastery' ? 'Cohort mastery & retention' : controller.activePane.value === 'tracks' ? 'Private tracks & seats' : 'BYOK, ZDR & SSO/SCIM'))
const railItems = computed(() => {
  const dash = controller.cohortDashboard.value; const perms = controller.permissions.value
  const masterySub = controller.effectiveCohortStatus.value === 'published' && dash?.status === 'published' ? `#564 verified · ${Math.round(dash.publishedPopulation.masteryRatePercent)}% independent` : controller.effectiveCohortStatus.value === 'insufficient_data_suppressed' ? '#564 withheld (k < 5)' : controller.effectiveCohortStatus.value === 'disclosure_hold' ? '#564 disclosure hold' : 'No cohort telemetry yet'
  const masteryDot = controller.effectiveCohortStatus.value === 'published' ? 'bg-[var(--learn-success)]' : controller.effectiveCohortStatus.value === 'disclosure_hold' ? 'bg-[var(--learn-focus-ring)] dark:bg-[var(--learn-attention)]' : 'bg-muted-foreground'
  const hasByokZdr = perms.canReadByokConfig && Boolean(controller.orgByokPosture.value?.zdrVerified) && controller.effectiveMandatoryZdr.value; const hasSso = perms.canReadSsoScim && controller.ssoScimPosture.value !== null
  const policySub = controller.zdrBlocked.value ? 'ZDR blocked — key required' : !perms.canReadByokConfig && !perms.canReadSsoScim ? 'Admin scope · Governance policy' : hasByokZdr && hasSso ? 'Mandatory ZDR on · SSO verified' : hasByokZdr ? 'Mandatory ZDR on · SSO pending' : hasSso ? 'SSO verified · BYOK pending' : 'BYOK & SSO pending setup'
  const policyDot = controller.zdrBlocked.value ? 'bg-destructive' : hasByokZdr ? 'bg-[var(--learn-success)]' : 'bg-muted-foreground'
  const tracksSub = perms.canReadSeats ? `${controller.privateTracks.value.length} private ${controller.privateTracks.value.length === 1 ? 'track' : 'tracks'} · ${controller.activeSeatCount.value}/${controller.seatLimit.value} seats` : `${controller.privateTracks.value.length} private ${controller.privateTracks.value.length === 1 ? 'track' : 'tracks'} · Seats: admin scope`
  return [
    { id: 'mastery' as const, title: 'Cohort mastery & retention', sub: masterySub, dot: masteryDot },
    { id: 'tracks' as const, title: 'Private tracks & seats', sub: tracksSub, dot: 'bg-primary' },
    { id: 'policy' as const, title: 'BYOK, ZDR & SSO/SCIM', sub: policySub, dot: policyDot },
  ]
})

const policyPaneKey = computed(() => computeTeamsOpaqueFingerprint({ orgId: controller.activeOrganization.value?.orgId ?? '', token: controller.activeMembership.value?.tokenIdentifier ?? '', role: controller.activeRole.value ?? '' }))
watch(() => [controller.isEnabled.value, controller.activeOrganization.value?.orgId ?? '', controller.activeMembership.value?.tokenIdentifier ?? '', controller.activeRole.value ?? ''] as const, () => { openKeyFormSignal.value = 0; mobileRailOpen.value = false }, { flush: 'sync' })

async function selectPaneFromRail(pane: TeamsGovernancePane): Promise<void> {
  const wasMobileOpen = mobileRailOpen.value; openKeyFormSignal.value = 0; controller.setPane(pane); mobileRailOpen.value = false
  if (wasMobileOpen) { const capturedEpoch = controller.controllerEpoch.value; await nextTick(); if (controller.controllerEpoch.value === capturedEpoch) inspectorRef.value?.focus() }
}
function handleConfigureZdrKey(): void { if (!controller.manageByokDisabled.value) { controller.setPane('policy'); mobileRailOpen.value = false; openKeyFormSignal.value += 1 } }

// Focus retention across lifecycle, checkingAccess, ZDR block, and pane swaps (G-08).
watch(() => [controller.lifecycle.value, controller.isCheckingAccess.value, controller.zdrBlocked.value, controller.activePane.value] as const, async ([ns, nc, nz, np], [ps, pc, pz, pp]) => {
  if (typeof document === 'undefined' || (ns === ps && nc === pc && nz === pz && np === pp)) return
  const root = rootRef.value; const active = document.activeElement
  if (!root || !active || !root.contains(active) || active === document.body) return
  const capturedEpoch = controller.controllerEpoch.value; await nextTick()
  if (controller.controllerEpoch.value !== capturedEpoch) return
  const current = document.activeElement as HTMLElement | null
  const dropped = !current || current === document.body || !root.contains(current) || ('disabled' in current && Boolean((current as HTMLButtonElement).disabled))
  if (ns === 'access_denied') deniedHeadingRef.value?.focus()
  else if (ns === 'unavailable') unavailableHeadingRef.value?.focus()
  else if (dropped && nc) (checkingBannerRef.value ?? orgHeadingRef.value ?? inspectorRef.value)?.focus()
  else if (dropped && nz) (zdrAlertRef.value ?? inspectorRef.value)?.focus()
  else if (dropped && ns === 'empty') (emptyHeadingRef.value ?? inspectorRef.value)?.focus()
  else if (dropped) (inspectorRef.value ?? orgHeadingRef.value)?.focus()
}, { flush: 'pre' })

defineExpose({ controller })
</script>

<template>
  <div v-if="controller.isEnabled.value" ref="rootRef" data-testid="teams-governance-desk" :data-lifecycle="controller.lifecycle.value" :data-pane="controller.activePane.value" :data-zdr-blocked="controller.zdrBlocked.value ? 'true' : 'false'" :data-epoch="controller.controllerEpoch.value" class="min-h-[760px] w-full bg-background text-foreground">
    <div role="status" aria-live="polite" aria-atomic="true" data-tone="neutral" data-testid="teams-live-region" class="sr-only">{{ controller.liveAnnouncement.value }}</div>

    <div v-if="controller.lifecycle.value === 'access_denied' || controller.lifecycle.value === 'unavailable'" class="mx-auto flex max-w-[860px] flex-col gap-4 px-4 py-8 sm:px-8">
      <section v-if="controller.lifecycle.value === 'access_denied'" role="alert" data-testid="teams-access-denied-panel" :data-reason="controller.accessDecision.value && !controller.accessDecision.value.allowed ? controller.accessDecision.value.reasonCode : 'invalid_access_request'" class="flex flex-col gap-3 rounded-xl border border-border border-l-[3px] border-l-destructive bg-card p-5">
        <div class="flex items-start gap-3"><AlertTriangle class="mt-0.5 size-5 shrink-0 text-destructive" aria-hidden="true" /><h1 ref="deniedHeadingRef" tabindex="-1" :class="`font-dm-sans text-lg font-semibold text-foreground ${ring}`">Organization workspace access denied</h1></div>
        <p class="text-sm leading-relaxed text-foreground break-words">{{ controller.accessDeniedMessage.value }}</p>
      </section>
      <section v-else role="alert" data-testid="teams-unavailable-panel" :data-reason="controller.unavailableReason.value ?? 'invalid_envelope'" class="flex flex-col gap-3 rounded-xl border border-border border-l-[3px] border-l-destructive bg-card p-5">
        <div class="flex items-start gap-3"><AlertTriangle class="mt-0.5 size-5 shrink-0 text-destructive" aria-hidden="true" /><h1 ref="unavailableHeadingRef" tabindex="-1" :class="`font-dm-sans text-lg font-semibold text-foreground ${ring}`">Organization workspace withheld fail-closed</h1></div>
        <p class="text-sm leading-relaxed text-foreground break-words">{{ controller.unavailableMessage.value }}</p>
      </section>
    </div>

    <div v-else class="grid min-h-[760px] w-full grid-cols-1 min-[961px]:grid-cols-[316px_minmax(0,1fr)]">
      <section aria-label="Organization workspace index" data-testid="teams-governance-rail" class="flex min-w-0 flex-col gap-4 border-b border-border bg-background px-4 py-3.5 min-[961px]:border-b-0 min-[961px]:border-r min-[961px]:px-3.5 min-[961px]:pb-8 min-[961px]:pt-5">
        <div class="flex items-center justify-between gap-2.5 rounded-xl border border-border bg-card px-3 py-2.5 min-[961px]:hidden">
          <div class="min-w-0 flex-1"><p data-testid="teams-mobile-section" class="text-sm font-medium text-foreground break-words">{{ activeSectionTitle }}</p><p class="font-inter text-xs font-medium text-muted-foreground">Teams &amp; Academies · $29/seat/mo</p></div>
          <button type="button" data-testid="teams-mobile-browse-btn" :aria-expanded="mobileRailOpen ? 'true' : 'false'" :aria-controls="`${baseId}-rail-body`" :class="`inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-2xl border border-input bg-transparent px-3.5 py-2 text-[13px] font-medium text-foreground hover:bg-secondary ${ring}`" @click="mobileRailOpen = !mobileRailOpen">Browse sections</button>
        </div>

        <div :id="`${baseId}-rail-body`" data-testid="teams-rail-body" :class="`${mobileRailOpen ? 'flex' : 'hidden min-[961px]:flex'} min-w-0 flex-1 flex-col gap-4`">
          <div class="flex flex-col gap-1.5 px-1.5">
            <span class="font-inter text-xs font-medium text-muted-foreground">Teams &amp; Academies · $29/seat/mo</span>
            <h1 ref="orgHeadingRef" tabindex="-1" data-testid="teams-org-name" :class="`font-dm-sans text-xl font-bold leading-snug tracking-tight text-foreground break-words [overflow-wrap:anywhere] ${ring}`">{{ controller.activeOrganization.value?.displayName }}</h1>
            <span data-testid="teams-org-slug" class="font-mono text-xs text-muted-foreground break-words [overflow-wrap:anywhere]">{{ controller.activeOrganization.value?.slug }}</span>
          </div>
          <div class="flex flex-col gap-2 rounded-xl border border-border bg-card p-3">
            <template v-if="controller.permissions.value.canReadSeats">
              <div class="flex items-baseline justify-between gap-2"><span class="font-inter text-xs font-medium text-muted-foreground">Seat allocation</span><span data-testid="teams-rail-seat-ratio" class="font-inter text-xs font-medium tabular-nums text-foreground">{{ controller.activeSeatCount.value }} / {{ controller.seatLimit.value }} seats</span></div>
              <div class="h-2 w-full overflow-hidden rounded-full bg-foreground/12" aria-hidden="true"><div class="h-full rounded-full bg-[var(--learn-focus-ring)] dark:bg-primary" :style="{ width: `${controller.seatUtilizationPercent.value ?? 0}%` }" /></div>
              <span data-testid="teams-rail-seat-meta" class="font-inter text-xs font-medium tabular-nums text-muted-foreground">{{ `${controller.openSeatCount.value} open · ${poolMonthlyCostLabel} billed` }}</span>
            </template>
            <template v-else><span class="font-inter text-xs font-medium text-muted-foreground">Seat allocation</span><span data-testid="teams-rail-seat-admin-notice" class="font-inter text-xs font-medium text-muted-foreground">Org admin role required to view seat counts and billing.</span></template>
          </div>
          <nav aria-label="Organization sections" class="flex flex-col gap-1 border-t border-border pt-3">
            <span class="px-2 pb-1 font-inter text-xs font-medium text-muted-foreground">Workspace sections</span>
            <button v-for="item in railItems" :key="item.id" type="button" :data-testid="`teams-rail-btn-${item.id}`" :aria-current="controller.lifecycle.value !== 'empty' && controller.activePane.value === item.id ? 'true' : undefined" :class="`flex min-h-14 w-full items-center justify-between gap-2.5 rounded-r-xl border-l-2 px-3 py-2.5 text-left transition-colors ${controller.lifecycle.value !== 'empty' && controller.activePane.value === item.id ? 'border-l-primary bg-source-highlight text-foreground' : 'border-l-transparent text-muted-foreground hover:bg-secondary/60 hover:text-foreground'} ${ring}`" @click="selectPaneFromRail(item.id)">
              <span class="flex min-w-0 flex-col gap-0.5"><span class="text-sm font-medium text-foreground break-words [overflow-wrap:anywhere]">{{ item.title }}</span><span class="font-inter text-xs font-medium text-muted-foreground break-words [overflow-wrap:anywhere]">{{ item.sub }}</span></span>
              <span :class="`size-[7px] shrink-0 rounded-full ${item.dot}`" aria-hidden="true" />
            </button>
          </nav>
          <div class="mt-auto flex flex-col gap-1.5 rounded-xl border border-border bg-card p-3">
            <div class="flex items-center gap-2"><ShieldCheck class="size-4 shrink-0 text-[var(--learn-success)]" aria-hidden="true" /><span class="font-inter text-xs font-medium text-foreground">Privacy &amp; portability charter</span></div>
            <p class="font-inter text-xs font-medium text-muted-foreground">Aggregates enforce the #564 k &gt;= 5 privacy floor with zero learner identifiers. SCIM offboarding revokes org tracks without deleting personal study history.</p>
          </div>
        </div>
      </section>

      <section ref="inspectorRef" tabindex="-1" aria-label="Active workspace inspector" data-testid="teams-inspector" :class="`flex min-w-0 w-full max-w-[860px] flex-col gap-5 px-3 py-4 sm:px-6 min-[961px]:px-8 min-[961px]:pb-12 min-[961px]:pt-7 ${ring}`">
        <div v-if="controller.isCheckingAccess.value" ref="checkingBannerRef" tabindex="-1" role="status" data-testid="teams-checking-access-banner" :class="`flex items-start gap-2.5 rounded-xl border border-border border-l-[3px] border-l-[var(--learn-attention)] bg-card p-3.5 ${ring}`">
          <LoaderCircle class="mt-0.5 size-4 shrink-0 text-[var(--learn-focus-ring)] dark:text-[var(--learn-attention)] motion-safe:animate-spin" aria-hidden="true" />
          <div class="min-w-0 flex-1"><p class="text-sm font-medium text-foreground">Verifying org admin access and live entitlement</p><p class="font-inter text-xs font-medium text-muted-foreground">Mutating actions remain disabled until Convex confirms your organization role and capability flags.</p></div>
        </div>

        <div v-if="controller.zdrBlocked.value" ref="zdrAlertRef" tabindex="-1" role="alert" data-testid="teams-zdr-blocked-alert" :data-reason="controller.routingDecision.value && !controller.routingDecision.value.allowed ? controller.routingDecision.value.reasonCode : 'zdr_blocked'" :class="`flex flex-col gap-3 rounded-xl border border-destructive bg-destructive/8 dark:bg-destructive/12 p-4 ${ring}`">
          <div class="flex items-start gap-2.5">
            <AlertCircle class="mt-0.5 size-5 shrink-0 text-destructive" aria-hidden="true" />
            <div class="flex min-w-0 flex-1 flex-col gap-1"><p class="text-sm font-semibold text-foreground">Org AI sessions blocked — Mandatory Org ZDR verification failed</p><p class="text-sm leading-relaxed text-foreground/90">{{ controller.zdrBlockedReasonLabel.value }} Budds has failed closed rather than falling back to personal BYOK or hosted non-ZDR lanes. Private track reading remains available while AI tutoring and grading checks stay paused.</p></div>
          </div>
          <div class="flex flex-wrap items-center gap-2">
            <button type="button" data-testid="teams-zdr-configure-cta" :disabled="controller.manageByokDisabled.value" :aria-disabled="controller.manageByokDisabled.value ? 'true' : undefined" :class="`inline-flex min-h-11 min-w-11 items-center justify-center rounded-2xl bg-destructive px-4 py-2 text-sm font-semibold text-white dark:text-primary-foreground hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50 ${ring}`" @click="handleConfigureZdrKey">Configure ZDR-verified org key</button>
            <button type="button" data-testid="teams-zdr-recheck-cta" :disabled="controller.manageByokDisabled.value" :aria-disabled="controller.manageByokDisabled.value ? 'true' : undefined" :class="`inline-flex min-h-11 min-w-11 items-center justify-center rounded-2xl border border-input bg-card px-3.5 py-2 text-[13px] font-medium text-foreground hover:bg-secondary disabled:cursor-not-allowed disabled:opacity-50 ${ring}`" @click="controller.verifyZdrAttestation()">Re-check attestation</button>
          </div>
        </div>

        <div v-if="controller.statusMessage.value" role="status" data-tone="neutral" data-testid="teams-status-banner" class="flex items-start gap-2.5 rounded-xl border border-border bg-card p-3.5"><CheckCircle2 class="mt-0.5 size-4 shrink-0 text-[var(--learn-success)]" aria-hidden="true" /><p class="font-inter text-xs font-medium text-foreground break-words">{{ controller.statusMessage.value }}</p></div>
        <div v-if="controller.actionError.value" role="alert" data-testid="teams-action-error" class="flex items-start gap-2.5 rounded-xl border border-destructive bg-card p-3.5"><AlertTriangle class="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden="true" /><p class="font-inter text-xs font-medium text-foreground break-words">{{ controller.actionError.value }}</p></div>

        <div v-if="controller.lifecycle.value === 'empty'" data-testid="teams-empty-view" class="flex flex-col gap-4 rounded-xl border border-border bg-card px-6 py-7">
          <div class="flex flex-wrap items-center justify-between gap-2.5">
            <span class="inline-flex items-center gap-1.5 rounded-lg border border-border bg-background px-2.5 py-1 font-inter text-xs font-medium text-foreground"><span class="size-[7px] shrink-0 rounded-full bg-muted-foreground" aria-hidden="true" /><span>New Teams &amp; Academies workspace</span></span>
            <span class="font-inter text-xs font-medium tabular-nums text-muted-foreground">{{ controller.permissions.value.canReadSeats ? `0 / ${controller.seatLimit.value} seats assigned · $29/seat/mo` : 'Seats & billing · Admin scope required' }}</span>
          </div>
          <div class="flex flex-col gap-1.5">
            <h2 ref="emptyHeadingRef" tabindex="-1" :class="`font-dm-sans text-[22px] font-bold text-foreground break-words [overflow-wrap:anywhere] ${ring}`">Set up {{ controller.activeOrganization.value?.displayName }}</h2>
            <p class="text-sm leading-relaxed text-muted-foreground">Author your first private track on grounded internal sources, invite learners via SCIM or explicit account linking, and optionally enforce Org BYOK with Mandatory Zero Data Retention. Anonymized cohort retention publishes once at least 5 distinct learners contribute (#564).</p>
          </div>
          <div class="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
            <div class="flex flex-col gap-1 rounded-lg border border-border bg-background px-3.5 py-3"><span class="font-inter text-xs font-medium text-foreground">1. Private tracks</span><p class="font-inter text-xs font-medium text-muted-foreground">No private tracks authored yet. Build on internal RFCs, handbooks, or OER sources.</p></div>
            <div class="flex flex-col gap-1 rounded-lg border border-border bg-background px-3.5 py-3"><span class="font-inter text-xs font-medium text-foreground">2. Seats &amp; SCIM</span><p class="font-inter text-xs font-medium text-muted-foreground">{{ controller.permissions.value.canReadSeats ? `${controller.seatLimit.value} seats ready. Offboarded learners always keep their personal study history.` : 'Seat allocation requires organization admin role. Offboarded learners always keep their personal study history.' }}</p></div>
            <div class="flex flex-col gap-1 rounded-lg border border-border bg-background px-3.5 py-3"><span class="font-inter text-xs font-medium text-foreground">3. BYOK &amp; Org ZDR</span><p class="font-inter text-xs font-medium text-muted-foreground">Not configured. Store an AES-256-GCM org key before enabling Mandatory ZDR.</p></div>
          </div>
          <div class="flex flex-wrap items-center gap-2">
            <button type="button" data-testid="teams-empty-create-track-cta" :disabled="controller.createTrackDisabled.value" :aria-disabled="controller.createTrackDisabled.value ? 'true' : undefined" :class="`inline-flex min-h-11 min-w-11 items-center justify-center rounded-2xl bg-primary px-4 py-2.5 text-sm font-semibold text-primary-foreground hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50 ${ring}`" @click="controller.triggerCreatePrivateTrack()">Create first private track</button>
            <button type="button" data-testid="teams-empty-policy-cta" :class="`inline-flex min-h-11 min-w-11 items-center justify-center rounded-2xl border border-input bg-transparent px-3.5 py-2 text-[13px] font-medium text-foreground hover:bg-secondary ${ring}`" @click="controller.setPane('policy')">Configure BYOK &amp; SSO</button>
          </div>
        </div>

        <TeamsCohortMasteryPane v-else-if="controller.activePane.value === 'mastery'" :checking-access="controller.isCheckingAccess.value" :export-disabled="controller.exportCohortDisabled.value" :capability-enabled="controller.capabilities.value.anonymizedCohortDashboards" :dashboard="controller.cohortDashboard.value" :effective-status="controller.effectiveCohortStatus.value" :selected-slice-id="controller.selectedCohortSliceId.value" :selected-slice="controller.selectedCohortSlice.value" :min-distinct-learners="controller.minCohortLearners" @select-slice="controller.selectCohortSlice($event)" @reset-filter="controller.resetCohortFilter()" @export-summary="controller.exportAnonymizedCohortSummary()" />
        <TeamsPrivateTracksSeatsPane v-else-if="controller.activePane.value === 'tracks'" :checking-access="controller.isCheckingAccess.value" :create-track-disabled="controller.createTrackDisabled.value" :adjust-seats-disabled="controller.adjustSeatsDisabled.value" :can-read-seats="controller.permissions.value.canReadSeats" :tracks-capability-enabled="controller.capabilities.value.orgPrivateTracks" :tracks="controller.privateTracks.value" :seat-groups="controller.seatGroups.value" :active-seat-count="controller.activeSeatCount.value" :seat-limit="controller.seatLimit.value" :open-seat-count="controller.openSeatCount.value" :active-monthly-cost-label="activeMonthlyCostLabel" :pool-monthly-cost-label="poolMonthlyCostLabel" @create-track="controller.triggerCreatePrivateTrack()" @edit-track="controller.triggerEditPrivateTrack($event)" @adjust-seats="controller.triggerAdjustSeatCount()" />
        <TeamsByokZdrSsoPane v-else :key="policyPaneKey" :checking-access="controller.isCheckingAccess.value" :can-read-byok="controller.permissions.value.canReadByokConfig" :manage-byok-disabled="controller.manageByokDisabled.value" :can-read-sso-scim="controller.permissions.value.canReadSsoScim" :manage-sso-scim-disabled="controller.manageSsoScimDisabled.value" :mandatory-zdr="controller.effectiveMandatoryZdr.value" :zdr-blocked="controller.zdrBlocked.value" :byok-capability-enabled="controller.capabilities.value.orgByokZdr" :sso-capability-enabled="controller.capabilities.value.ssoScim" :open-key-form-signal="openKeyFormSignal" :byok-posture="controller.orgByokPosture.value" :routing-decision="controller.routingDecision.value" :zdr-blocked-reason="controller.zdrBlockedReasonLabel.value" :sso-posture="controller.ssoScimPosture.value" :sso-bindings-count="controller.ssoBindings.value.length" :allowed-tenant-domains="controller.activeOrganization.value?.allowedTenantDomains ?? []" :byok-providers="controller.byokProviders" @toggle-mandatory-zdr="controller.toggleMandatoryZdr()" @submit-byok-key="controller.submitWriteOnlyByokKey($event)" @verify-zdr="controller.verifyZdrAttestation()" @revoke-key="controller.revokeOrgByokKey()" @rotate-scim-token="controller.rotateScimToken()" @inspect-idp="controller.inspectIdpMetadata()" />
      </section>
    </div>
  </div>
</template>
