<script setup lang="ts">
import { computed, nextTick, ref, useId, watch } from 'vue'
import { AlertTriangle, ArrowLeft, ArrowRight, Check, CheckCircle2, ChevronDown, Compass, Copy, FileText, GitBranch, Link2, LoaderCircle, Lock, Plus, ShieldAlert, ShieldCheck, Terminal } from '@lucide/vue'
import type { CapstoneLifecycleState, RecordLocalCapstoneOutcomeInput } from '#shared/learn-m5-capstones'
import { CAPSTONE_DEFENSE_RULES, formatCapstoneUtcDate, formatCapstoneUtcDateTime, useLearnM5Capstones, type CapstoneBridgeMetaInput, type CapstoneDeliverableTab, type CapstonePrerequisiteItemInput, type CapstoneStation, type CapstoneWriteupSummaryInput, type LearnM5CapstoneCapabilityFlags } from '~/composables/useLearnM5Capstones'
import CapstoneCompetenceLinkPane from './CapstoneCompetenceLinkPane.vue'

// All boolean props are strictly required (G-08: zero optional boolean props coercing undefined -> false).
const props = defineProps<{
  enabled: boolean; checkingAccess: boolean; showBackAction: boolean; linkConsentEnabled: boolean; previouslyRevokedOrWithdrawn: boolean
  capabilities?: LearnM5CapstoneCapabilityFlags | null; lifecycleState?: CapstoneLifecycleState | null; subjectTitle?: string | null; milestoneTitle?: string | null
  capstoneTitle?: string | null; capabilityLabel?: string | null; deliverable?: unknown; writeup?: CapstoneWriteupSummaryInput | null
  localLabSummary?: unknown; localOutcomeInput?: RecordLocalCapstoneOutcomeInput | null; localBridgeMeta?: CapstoneBridgeMetaInput | null
  prerequisites?: readonly CapstonePrerequisiteItemInput[] | null; sealedDefense?: unknown; publicVerification?: unknown; withdrawalAuthority?: unknown
  backingSourceUrls?: readonly string[] | null; revocationState?: 'active' | 'revoked' | null; heldOutTexts?: readonly string[] | null
  nowMs?: number; initialStation?: CapstoneStation; initialDeliverableTab?: CapstoneDeliverableTab
}>()

const emit = defineEmits<{ 'back-to-session': []; 'station-change': [station: CapstoneStation]; 'attach-deliverable': []; 'enter-defense-handoff': []; 'begin-sealed-defense': []; 'toggle-link-consent': [nextEnabled: boolean]; 'copy-link': [opaqueUrl: string]; 'revoke-link': []; 'reissue-link': [] }>()
const alertHeadingId = `${useId()}-alert-heading`
const [folioRootRef, mainHeadingRef, alertHeadingRef] = [ref<HTMLElement | null>(null), ref<HTMLHeadingElement | null>(null), ref<HTMLHeadingElement | null>(null)]
const focusRing = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--learn-focus-ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-background'
const controller = useLearnM5Capstones({
  enabled: () => props.enabled, capabilities: () => props.capabilities, checkingAccess: () => props.checkingAccess, lifecycleState: () => props.lifecycleState,
  subjectTitle: () => props.subjectTitle, milestoneTitle: () => props.milestoneTitle, capstoneTitle: () => props.capstoneTitle, capabilityLabel: () => props.capabilityLabel,
  deliverable: () => props.deliverable, writeup: () => props.writeup, localLabSummary: () => props.localLabSummary, localOutcomeInput: () => props.localOutcomeInput,
  localBridgeMeta: () => props.localBridgeMeta, prerequisites: () => props.prerequisites, sealedDefense: () => props.sealedDefense, publicVerification: () => props.publicVerification,
  withdrawalAuthority: () => props.withdrawalAuthority, backingSourceUrls: () => props.backingSourceUrls, revocationState: () => props.revocationState,
  previouslyRevokedOrWithdrawn: () => props.previouslyRevokedOrWithdrawn, linkConsentEnabled: () => props.linkConsentEnabled, heldOutTexts: () => props.heldOutTexts,
  nowMs: () => props.nowMs, initialStation: props.initialStation, initialDeliverableTab: props.initialDeliverableTab,
  onStationChange: s => emit('station-change', s), onAttachDeliverable: () => emit('attach-deliverable'), onEnterDefenseHandoff: () => emit('enter-defense-handoff'),
  onBeginSealedDefense: () => emit('begin-sealed-defense'), onToggleLinkConsent: n => emit('toggle-link-consent', n), onCopyLink: u => emit('copy-link', u),
  onRevokeLink: () => emit('revoke-link'), onReissueLink: () => emit('reissue-link'),
})
const st = computed(() => controller.state.value)
const stationOptions: ReadonlyArray<{ readonly id: CapstoneStation, readonly label: string }> = Object.freeze([{ id: 'apply', label: '1. Apply & attach' }, { id: 'defense', label: '2. Sealed defense' }, { id: 'verify', label: '3. Competence link' }])
const deliverableTabs: ReadonlyArray<{ readonly id: CapstoneDeliverableTab, readonly label: string }> = Object.freeze([{ id: 'github', label: 'GitHub commit' }, { id: 'writeup', label: 'Technical writeup' }, { id: 'bridge', label: 'Local budds-bridge' }])
const displayHeading = computed(() => controller.lifecycle.value === 'unavailable' ? 'Applied Capstone unavailable' : (controller.isRedacted.value ? 'Applied Capstone' : st.value.capstoneTitle))
const redactedHeading = computed(() => st.value.backingSourceWithdrawn ? 'Verification record unavailable (backing source withdrawn)' : (st.value.publicVerifier?.reason === 'owner_deleted' ? 'Verification record unavailable (account deleted)' : 'Verification record unavailable (revoked · reissue unavailable)'))
const redactedFooter = computed(() => st.value.backingSourceWithdrawn ? `Fail-closed canonical rights withdrawal · ${st.value.withdrawnSourceCount > 0 ? `${st.value.withdrawnSourceCount} backing ${st.value.withdrawnSourceCount === 1 ? 'source' : 'sources'} under review` : 'Live rights authority unavailable'} · Zero PII or source content disclosed` : 'Fail-closed revocation · Reissuance not authorized · Zero PII or private content disclosed')
const frameHeading = computed(() => controller.activeStation.value === 'apply' ? (controller.lifecycle.value === 'empty_unstarted' ? 'Applied capstone · Not yet started' : `Applied deliverable & local check · ${controller.modeLabel}`) : (controller.activeStation.value === 'defense' ? 'Unassisted conceptual defense · Learn Standard #20' : 'Verifiable competence link & public verifier sheet'))
const dockCaption = computed(() => {
  const [s, lc, passed, scoredAuth] = [controller.activeStation.value, controller.lifecycle.value, controller.isDefensePassed.value, controller.isDefenseScoredAuthoritative.value]
  if (s === 'apply') return lc === 'empty_unstarted' ? `${controller.retainedPrerequisitesCount.value} of ${st.value.prerequisites.length} Phase E prerequisites Retained` : (controller.isAwarded.value ? 'Capstone awarded · Deliverable pinned to your private record.' : (lc === 'defense_scored' ? (passed ? 'Defense passed · Awaiting Phase E Retained award completion.' : (scoredAuth ? 'Sealed defense verdict recorded · Not passed (retake ineligible).' : 'Defense verdict verification unavailable · Cannot restart while pending.')) : 'Next required gate: Sealed unassisted defense check.'))
  if (s === 'defense') return lc === 'defense_handoff' ? 'External tutors & MCP physically paused on entry.' : (lc === 'defense_scored' ? (passed ? 'Sealed defense verdict recorded · Cannot be restarted.' : (scoredAuth ? 'Scored verdict is final · Defense cannot be restarted.' : 'Verdict verification unavailable · Attempt cannot be restarted.')) : 'No timer · Leaving voids the attempt without penalty.')
  return controller.isRevokedOrWithdrawn.value ? 'Link fails closed immediately for all verifiers.' : 'Owner-controlled · Zero PII, repo code, or rubrics ever shared.'
})
const dockAction = computed<{ label: string, icon: 'plus' | 'arrow' | 'lock' | 'copy' | 'check' | 'link' | 'shield', disabled: boolean, run: () => void }>(() => {
  const [s, lc, off] = [controller.activeStation.value, controller.lifecycle.value, controller.controlsDisabled.value]
  if (s === 'apply' && lc === 'empty_unstarted') return { label: 'Attach first deliverable', icon: 'plus', disabled: off, run: () => controller.requestAttachDeliverable() }
  if ((s === 'apply' || s === 'defense') && controller.isAwarded.value) return { label: s === 'apply' ? 'Manage competence link' : 'Open competence link', icon: 'arrow', disabled: off, run: () => controller.setStation('verify') }
  if (lc === 'defense_scored') return s === 'defense' ? { label: controller.isDefensePassed.value ? 'Defense verdict recorded' : (controller.isDefenseScoredAuthoritative.value ? 'Defense scored · Not passed' : 'Defense verdict unavailable'), icon: controller.isDefensePassed.value ? 'check' : 'lock', disabled: true, run: () => {} } : { label: 'View defense verdict', icon: 'arrow', disabled: off, run: () => controller.setStation('defense') }
  if (s === 'defense' && lc === 'empty_unstarted') return { label: 'Attach deliverable first', icon: 'plus', disabled: off, run: () => controller.requestAttachDeliverable() }
  if (s === 'defense' && lc === 'defense_handoff') return { label: 'Begin sealed defense', icon: 'lock', disabled: !controller.canBeginSealedDefense.value, run: () => controller.requestBeginSealedDefense() }
  if (s === 'verify' && controller.publicLinkActive.value) return { label: controller.copiedLink.value ? 'Copied opaque link' : 'Copy opaque public link', icon: controller.copiedLink.value ? 'check' : 'copy', disabled: off, run: () => void controller.copyOpaqueLink() }
  if (s === 'verify' && controller.isRevokedOrWithdrawn.value) return { label: 'Issue fresh opaque link', icon: 'link', disabled: !controller.canReissueLink.value, run: () => controller.requestReissueLink() }
  if (s === 'verify' && controller.isAwarded.value) return { label: 'Enable public verification link', icon: 'shield', disabled: off || !controller.linksCapabilityEnabled.value, run: () => controller.requestToggleLinkConsent() }
  return { label: s === 'verify' ? 'Go to sealed defense' : 'Enter sealed defense check', icon: 'lock', disabled: off || !st.value.deliverable, run: () => controller.requestEnterDefenseHandoff() }
})

// Focus retention across lifecycle transitions, redaction & pending-access disabling (Learn Standard #17 / G-08).
watch([() => controller.lifecycle.value, () => props.checkingAccess, () => controller.isRedacted.value], async ([nextState, nextChecking, nextRedacted], [prevState, prevChecking, prevRedacted]) => {
  if (typeof document === 'undefined' || (nextState === prevState && nextChecking === prevChecking && nextRedacted === prevRedacted)) return
  const [root, active] = [folioRootRef.value, document.activeElement]
  if (!root || !active || !root.contains(active) || active === document.body) return
  const capturedEpoch = controller.controllerEpoch.value
  await nextTick()
  if (controller.controllerEpoch.value !== capturedEpoch) return
  if (nextState === 'unavailable' || nextRedacted) alertHeadingRef.value?.focus()
  else if (nextState !== prevState || nextRedacted !== prevRedacted || (nextChecking && (!active.isConnected || (active instanceof HTMLButtonElement && active.disabled)))) mainHeadingRef.value?.focus()
})

const handleBack = (): void => { if (!props.checkingAccess && !controller.isRedacted.value) emit('back-to-session') }
defineExpose({ controller })
</script>

<template>
  <div v-if="controller.isEnabled.value" ref="folioRootRef" data-testid="capstone-quiet-void-folio" :data-lifecycle="controller.lifecycle.value" :data-station="controller.activeStation.value" :data-epoch="controller.controllerEpoch.value" class="w-full">
    <div role="status" aria-live="polite" aria-atomic="true" data-tone="neutral" data-testid="capstone-live-region" class="sr-only">{{ controller.liveAnnouncement.value }}</div>

    <header class="mx-auto flex w-full max-w-[780px] flex-wrap items-center justify-between gap-x-4 gap-y-2 px-3.5 pb-2 pt-5 sm:px-6">
      <nav aria-label="Breadcrumb" class="inline-flex min-w-0 flex-wrap items-center gap-2 font-inter text-[12.5px] font-medium text-muted-foreground">
        <span class="size-[7px] shrink-0 rounded-full bg-primary" aria-hidden="true" /><span>Learn</span><span aria-hidden="true">/</span>
        <span data-testid="capstone-subject-crumb" class="truncate">{{ st.subjectTitle }}</span><span aria-hidden="true">/</span><span class="shrink-0 text-foreground">Applied Capstone</span>
      </nav>
      <div class="flex flex-wrap items-center gap-2">
        <span data-testid="capstone-headline-pill" class="inline-flex max-w-full items-center gap-1.5 rounded-sm border border-border bg-background px-2.5 py-1 font-inter text-xs font-medium text-muted-foreground">
          <span :class="`size-[7px] shrink-0 rounded-full ${controller.headlineMeta.value.dotClass}`" aria-hidden="true" /><span class="break-words">{{ controller.headlineMeta.value.label }}</span>
        </span>
        <button v-if="showBackAction && !controller.isRedacted.value" type="button" data-testid="capstone-back-button" :disabled="checkingAccess" :aria-disabled="checkingAccess ? 'true' : undefined" :class="`inline-flex min-h-11 shrink-0 items-center justify-center gap-1.5 rounded-lg border border-border bg-transparent px-3 py-2 text-[13px] font-medium text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50 ${focusRing}`" @click="handleBack">
          <ArrowLeft class="size-4 shrink-0" aria-hidden="true" /><span>Back to session</span>
        </button>
      </div>
    </header>

    <div class="mx-auto flex min-h-[760px] w-full max-w-[780px] flex-col gap-[18px] px-3.5 pb-16 pt-2.5 sm:px-6">
      <div class="flex flex-col gap-2.5">
        <span class="font-inter text-xs font-medium text-muted-foreground break-words">{{ st.milestoneTitle }}</span>
        <h1 ref="mainHeadingRef" tabindex="-1" data-testid="capstone-heading" :class="`font-dm-sans text-2xl font-bold leading-[1.3] tracking-tight text-foreground break-words ${focusRing}`">{{ displayHeading }}</h1>
        <div v-if="controller.lifecycle.value !== 'unavailable'" class="flex flex-wrap items-center gap-2">
          <span v-if="st.prerequisites.length > 0" data-testid="capstone-prereq-pill" class="inline-flex max-w-full items-center gap-1.5 rounded-sm border border-border bg-card px-2.5 py-1 font-inter text-xs font-medium text-foreground">
            <span class="size-[7px] shrink-0 rounded-full bg-green-700 dark:bg-green-400" aria-hidden="true" /><span>Phase E: {{ controller.retainedPrerequisitesCount.value }}/{{ st.prerequisites.length }} Retained (T0)</span>
          </span>
          <span class="inline-flex items-center rounded-sm border border-border bg-background px-2.5 py-1 font-mono text-[11.5px] text-muted-foreground">{{ controller.modeLabel }}</span>
          <span v-if="controller.lifecycle.value !== 'empty_unstarted'" data-testid="capstone-boundary-pill" class="inline-flex max-w-full items-center gap-1.5 rounded-sm border border-border bg-background px-2.5 py-1 font-inter text-xs font-medium text-muted-foreground">
            <span :class="`size-[7px] shrink-0 rounded-full ${controller.isRedacted.value || (controller.lifecycle.value === 'defense_scored' && !controller.isDefensePassed.value && controller.isDefenseScoredAuthoritative.value) ? 'bg-destructive' : (controller.isDefensePassed.value ? 'bg-green-700 dark:bg-green-400' : 'bg-[var(--learn-attention)]')}`" aria-hidden="true" />
            <span>{{ st.backingSourceWithdrawn ? 'Backing source withdrawn · Fail-closed' : (controller.isRedacted.value ? 'Verification closed · Fail-closed' : (controller.isDefensePassed.value ? 'Defense passed · Standard #20' : (controller.lifecycle.value === 'defense_scored' ? (controller.isDefenseScoredAuthoritative.value ? 'Defense not passed · Standard #20' : 'Defense verdict unavailable · Standard #20') : 'Bridge check · awardsMastery: false'))) }}</span>
          </span>
        </div>
      </div>

      <section v-if="checkingAccess && controller.lifecycle.value !== 'unavailable'" role="status" aria-live="polite" data-testid="capstone-checking-access-banner" class="flex items-start gap-2.5 rounded-xl border border-border border-l-[3px] border-l-[var(--learn-attention)] bg-card px-3.5 py-3">
        <LoaderCircle class="mt-0.5 size-4 shrink-0 text-[var(--learn-attention)] motion-safe:animate-spin" aria-hidden="true" />
        <div class="flex min-w-0 flex-1 flex-col gap-0.5"><span class="text-sm font-medium text-foreground">Checking server entitlement and live source rights…</span><span class="font-inter text-xs font-medium leading-relaxed text-muted-foreground break-words">Gated capstone, defense, and verification actions stay disabled until server verification completes (checkingAccess).</span></div>
      </section>

      <section v-if="controller.lifecycle.value === 'unavailable'" role="alert" :aria-labelledby="alertHeadingId" data-testid="capstone-unavailable-panel" :data-reason="st.unavailableReason ?? 'invalid_envelope'" class="flex flex-col gap-3 rounded-xl border border-border border-l-[3px] border-l-destructive bg-card p-5 sm:p-6">
        <div class="flex items-start gap-3"><AlertTriangle class="mt-0.5 size-5 shrink-0 text-destructive" aria-hidden="true" /><h2 :id="alertHeadingId" ref="alertHeadingRef" tabindex="-1" :class="`font-dm-sans text-lg font-semibold leading-snug text-foreground ${focusRing}`">Applied Capstone surface withheld</h2></div>
        <p class="text-sm leading-relaxed text-foreground break-words">{{ st.unavailableMessage ?? 'This Applied Capstone surface could not be verified for safe display and has been withheld.' }}</p>
      </section>

      <template v-else>
        <ol aria-label="Capstone verification stages" data-testid="capstone-lifecycle-rail" class="grid grid-cols-1 gap-1.5 rounded-xl border border-border bg-card p-2.5 min-[400px]:grid-cols-2 sm:grid-cols-5">
          <li v-for="stage in controller.stages.value" :key="stage.id" :data-stage-id="stage.id" :data-stage-status="stage.status" :class="`flex min-w-0 flex-col gap-0.5 rounded-lg border px-2 py-1.5 ${stage.status === 'current' ? 'border-primary bg-source-highlight' : stage.status === 'observed' ? 'border-border bg-background' : stage.status === 'error' ? 'border-destructive bg-destructive/10' : 'border-transparent'}`">
            <div class="flex min-w-0 items-start gap-1.5">
              <CheckCircle2 v-if="stage.status === 'done' || stage.status === 'awarded'" class="mt-0.5 size-3.5 shrink-0 text-green-700 dark:text-green-400" aria-hidden="true" />
              <Terminal v-else-if="stage.status === 'observed'" class="mt-0.5 size-3.5 shrink-0 text-[var(--learn-attention)]" aria-hidden="true" />
              <Lock v-else-if="stage.status === 'current'" class="mt-0.5 size-3.5 shrink-0 text-primary" aria-hidden="true" />
              <ShieldAlert v-else-if="stage.status === 'error'" class="mt-0.5 size-3.5 shrink-0 text-destructive" aria-hidden="true" />
              <span v-else class="mt-[5px] size-[7px] shrink-0 rounded-full bg-muted-foreground" aria-hidden="true" />
              <span class="font-inter text-[11.5px] font-semibold leading-snug text-foreground break-words">{{ stage.label }}</span>
            </div>
            <span :class="`font-inter text-[11px] font-medium leading-snug break-words ${stage.status === 'current' || stage.status === 'error' ? 'text-foreground' : 'text-muted-foreground'}`">{{ stage.detail }}</span>
          </li>
        </ol>

        <nav v-if="!controller.isRedacted.value" aria-label="Capstone workspace stages" data-testid="capstone-station-switcher" class="grid grid-cols-1 gap-1.5 rounded-2xl border border-border bg-card p-1 sm:grid-cols-3">
          <button v-for="station in stationOptions" :key="station.id" type="button" :data-testid="`capstone-station-${station.id}`" :aria-pressed="controller.activeStation.value === station.id" :class="`inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border px-3 py-2 font-dm-sans text-[13.5px] transition-colors ${controller.activeStation.value === station.id ? 'border-primary bg-background font-semibold text-foreground' : 'border-transparent font-medium text-muted-foreground hover:bg-secondary/60 hover:text-foreground'} ${focusRing}`" @click="controller.setStation(station.id)">
            <GitBranch v-if="station.id === 'apply'" :class="`size-4 shrink-0 ${controller.activeStation.value === 'apply' ? 'text-primary' : ''}`" aria-hidden="true" />
            <Lock v-else-if="station.id === 'defense'" :class="`size-4 shrink-0 ${controller.activeStation.value === 'defense' ? 'text-primary' : ''}`" aria-hidden="true" />
            <ShieldCheck v-else :class="`size-4 shrink-0 ${controller.activeStation.value === 'verify' ? 'text-primary' : ''}`" aria-hidden="true" />
            <span>{{ station.label }}</span>
          </button>
        </nav>

        <section v-if="controller.isRedacted.value" role="alert" :aria-labelledby="alertHeadingId" data-testid="capstone-withdrawn-panel" :data-redacted-reason="st.publicVerifier?.reason ?? 'revoked'" class="flex flex-col gap-3.5 rounded-2xl border border-destructive bg-card p-5 sm:p-6">
          <div class="flex items-start gap-3">
            <ShieldAlert class="mt-0.5 size-5 shrink-0 text-destructive" aria-hidden="true" />
            <div class="flex min-w-0 flex-1 flex-col gap-1.5">
              <h2 :id="alertHeadingId" ref="alertHeadingRef" tabindex="-1" :class="`font-dm-sans text-lg font-semibold leading-snug text-foreground ${focusRing}`">{{ redactedHeading }}</h2>
              <p class="text-sm leading-relaxed text-foreground break-words">{{ st.backingSourceWithdrawn ? 'A backing source rights withdrawal or unavailable canonical authority has immediately closed this capstone surface and public verification link. Budds fails closed and serves no capability claim, repository metadata, writeup text, or source excerpt.' : 'This capstone surface and public verification link have been closed fail-closed. Budds serves no capability claim, deliverable metadata, defense record, credential reference, or private content.' }}</p>
            </div>
          </div>
          <p class="border-t border-border pt-3 font-inter text-xs font-medium text-muted-foreground">{{ redactedFooter }}</p>
        </section>

        <section v-else :aria-label="frameHeading" data-testid="capstone-folio-frame" class="flex flex-col overflow-hidden rounded-2xl border border-border bg-card">
          <div class="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 border-b border-border px-3.5 py-3.5 sm:px-[18px]">
            <h2 class="font-dm-sans text-[15px] font-semibold leading-snug text-foreground break-words">{{ frameHeading }}</h2>
            <span v-if="controller.activeStation.value === 'apply'" class="font-inter text-xs font-medium text-muted-foreground">{{ controller.lifecycle.value === 'empty_unstarted' ? 'Phase E Retained ready' : 'Local checks never award mastery' }}</span>
            <span v-else-if="controller.activeStation.value === 'defense'" class="font-inter text-xs font-medium text-muted-foreground">Zero answer keys · Zero rubrics</span>
            <div v-else role="group" aria-label="Competence link view" class="inline-flex flex-wrap items-center gap-1 rounded-lg border border-border bg-background p-1">
              <button type="button" data-testid="capstone-verify-sub-owner" :aria-pressed="controller.verifySubView.value === 'owner'" :class="`inline-flex min-h-11 items-center justify-center rounded-md px-3 py-1.5 font-inter text-xs font-medium transition-colors ${controller.verifySubView.value === 'owner' ? 'border border-primary bg-source-highlight text-foreground' : 'border border-transparent text-muted-foreground hover:text-foreground'} ${focusRing}`" @click="controller.setVerifySubView('owner')">Owner controls</button>
              <button type="button" data-testid="capstone-verify-sub-verifier" :aria-pressed="controller.verifySubView.value === 'verifier'" :class="`inline-flex min-h-11 items-center justify-center rounded-md px-3 py-1.5 font-inter text-xs font-medium transition-colors ${controller.verifySubView.value === 'verifier' ? 'border border-primary bg-source-highlight text-foreground' : 'border border-transparent text-muted-foreground hover:text-foreground'} ${focusRing}`" @click="controller.setVerifySubView('verifier')">Public verifier view</button>
            </div>
          </div>

          <div class="flex flex-col gap-4 px-3.5 py-5 sm:px-[18px]">
            <template v-if="controller.activeStation.value === 'apply'">
              <div v-if="controller.lifecycle.value === 'empty_unstarted'" data-testid="capstone-empty-body" class="flex flex-col gap-3.5">
                <div role="status" data-tone="neutral" class="flex items-start gap-2.5 rounded-xl border border-border bg-background px-3.5 py-3">
                  <Compass class="mt-0.5 size-[18px] shrink-0 text-primary" aria-hidden="true" />
                  <div class="flex min-w-0 flex-1 flex-col gap-0.5"><span class="text-sm font-medium text-foreground">No applied capstone started for this milestone yet</span><span class="font-inter text-xs font-medium leading-relaxed text-foreground break-words">Your {{ controller.retainedPrerequisitesCount.value }} Phase E Retained prerequisites are verified. Attach a real GitHub commit, technical writeup, or local budds-bridge lab run to begin.</span></div>
                </div>
                <dl class="flex flex-col divide-y divide-border">
                  <div class="flex flex-wrap items-baseline justify-between gap-2 py-2.5"><dt class="font-inter text-xs font-medium text-muted-foreground">Step 1 · Apply</dt><dd class="text-[13.5px] font-medium text-foreground">Attach a pinned GitHub commit, writeup, or local budds-bridge run (awardsMastery: false)</dd></div>
                  <div class="flex flex-wrap items-baseline justify-between gap-2 py-2.5"><dt class="font-inter text-xs font-medium text-muted-foreground">Step 2 · Defend</dt><dd class="text-[13.5px] font-medium text-foreground">Complete a sealed in-app unassisted defense (“Why did you choose X over Y?”)</dd></div>
                  <div class="flex flex-wrap items-baseline justify-between gap-2 py-2.5"><dt class="font-inter text-xs font-medium text-muted-foreground">Step 3 · Share (optional)</dt><dd class="text-[13.5px] font-medium text-foreground">Issue or revoke an opaque verifiable competence link with zero PII</dd></div>
                </dl>
              </div>
              <template v-else>
                <div class="flex flex-col gap-3">
                  <div role="group" aria-label="Deliverable evidence type" class="flex flex-wrap gap-1.5">
                    <button v-for="tab in deliverableTabs" :key="tab.id" type="button" :data-testid="`capstone-deliv-tab-${tab.id}`" :aria-pressed="controller.selectedDeliverableTab.value === tab.id" :class="`inline-flex min-h-11 items-center justify-center gap-1.5 rounded-xl border px-3 py-2 text-[13px] font-medium transition-colors ${controller.selectedDeliverableTab.value === tab.id ? 'border-primary bg-source-highlight text-foreground' : 'border-border bg-transparent text-foreground hover:border-input hover:bg-secondary/50'} ${focusRing}`" @click="controller.setDeliverableTab(tab.id)">
                      <GitBranch v-if="tab.id === 'github'" :class="`size-4 shrink-0 ${controller.selectedDeliverableTab.value === 'github' ? 'text-primary' : ''}`" aria-hidden="true" />
                      <FileText v-else-if="tab.id === 'writeup'" :class="`size-4 shrink-0 ${controller.selectedDeliverableTab.value === 'writeup' ? 'text-primary' : ''}`" aria-hidden="true" />
                      <Terminal v-else :class="`size-4 shrink-0 ${controller.selectedDeliverableTab.value === 'bridge' ? 'text-primary' : ''}`" aria-hidden="true" />
                      <span>{{ tab.label }}</span>
                    </button>
                  </div>
                  <div v-if="controller.selectedDeliverableTab.value === 'github' && st.deliverable" data-testid="capstone-deliv-github" class="flex flex-col gap-2">
                    <dl class="flex flex-col divide-y divide-border">
                      <div v-if="st.deliverable.artifactUrl" class="flex flex-col gap-0.5 py-2"><dt class="font-inter text-xs font-medium text-muted-foreground">Repository &amp; commit pin</dt><dd class="font-mono text-[12.5px] text-foreground break-words [overflow-wrap:anywhere]">{{ st.deliverable.artifactUrl }}</dd></div>
                      <div class="flex flex-col gap-0.5 py-2"><dt class="font-inter text-xs font-medium text-muted-foreground">Pinned revision ({{ st.deliverable.revisionPinKind }})</dt><dd class="font-mono text-[12.5px] text-foreground break-words [overflow-wrap:anywhere]">{{ st.deliverable.artifactRevision }}</dd></div>
                      <div class="flex flex-col gap-0.5 py-2"><dt class="font-inter text-xs font-medium text-muted-foreground">Server-computed digest</dt><dd class="font-mono text-[12.5px] text-foreground break-words [overflow-wrap:anywhere]">sha256:{{ st.deliverable.deliverableSha256 }}</dd></div>
                      <div class="flex flex-wrap items-baseline justify-between gap-2 py-2"><dt class="font-inter text-xs font-medium text-muted-foreground">Attached</dt><dd class="text-left text-[13.5px] font-medium text-foreground tabular-nums sm:text-right">{{ formatCapstoneUtcDateTime(st.deliverable.attachedAtMs) }}</dd></div>
                    </dl>
                    <p class="text-sm leading-relaxed text-muted-foreground break-words">{{ st.deliverable.summary }}</p>
                  </div>
                  <div v-else-if="controller.selectedDeliverableTab.value === 'writeup'" data-testid="capstone-deliv-writeup" class="flex flex-col gap-2.5">
                    <template v-if="st.writeup">
                      <dl class="flex flex-col divide-y divide-border">
                        <div class="flex flex-wrap items-baseline justify-between gap-2 py-2"><dt class="font-inter text-xs font-medium text-muted-foreground">Attached essay / design memo</dt><dd class="text-left font-mono text-[12.5px] text-foreground break-words [overflow-wrap:anywhere] sm:text-right">{{ st.writeup.filename }}</dd></div>
                        <div class="flex flex-wrap items-baseline justify-between gap-2 py-2"><dt class="font-inter text-xs font-medium text-muted-foreground">Length</dt><dd class="text-left text-[13.5px] font-medium text-foreground tabular-nums sm:text-right">{{ st.writeup.wordCountLabel }}</dd></div>
                        <div class="flex flex-wrap items-baseline justify-between gap-2 py-2"><dt class="font-inter text-xs font-medium text-muted-foreground">Last saved</dt><dd class="text-left text-[13.5px] font-medium text-foreground tabular-nums sm:text-right">{{ st.writeup.updatedAtLabel }}</dd></div>
                      </dl>
                      <p class="rounded-lg border border-border bg-background px-3 py-2.5 text-sm leading-relaxed text-foreground break-words">{{ st.writeup.excerpt }}</p>
                    </template>
                    <p v-else class="text-sm text-muted-foreground">No technical writeup memo attached yet. Your pinned deliverable summary remains ready for sealed defense.</p>
                  </div>
                  <div v-else data-testid="capstone-deliv-bridge" class="flex flex-col gap-2.5">
                    <template v-if="st.bridge">
                      <div role="status" data-testid="capstone-bridge-boundary-banner" class="flex items-start gap-2.5 rounded-xl border border-[var(--learn-attention)] bg-source-highlight px-3.5 py-3">
                        <AlertTriangle class="mt-0.5 size-4 shrink-0 text-[var(--learn-attention)]" aria-hidden="true" />
                        <div class="flex min-w-0 flex-1 flex-col gap-0.5"><span class="text-sm font-medium text-foreground">Local bridge observation recorded · awardsMastery: false</span><span class="font-inter text-xs font-medium leading-relaxed text-foreground break-words">{{ st.bridge.boundaryNote }}</span></div>
                      </div>
                      <dl class="flex flex-col divide-y divide-border">
                        <div class="flex flex-wrap items-baseline justify-between gap-2 py-2"><dt class="font-inter text-xs font-medium text-muted-foreground">Local command</dt><dd class="text-left font-mono text-[12.5px] text-foreground break-words [overflow-wrap:anywhere] sm:text-right">{{ st.bridge.commandLabel }}</dd></div>
                        <div class="flex flex-wrap items-baseline justify-between gap-2 py-2"><dt class="font-inter text-xs font-medium text-muted-foreground">Observed locally</dt><dd class="text-left text-[13.5px] font-medium text-foreground sm:text-right">{{ st.bridge.observedSummary }}</dd></div>
                        <div class="flex flex-wrap items-baseline justify-between gap-2 py-2"><dt class="font-inter text-xs font-medium text-muted-foreground">Workstation</dt><dd class="text-left font-mono text-[12.5px] text-foreground break-words [overflow-wrap:anywhere] sm:text-right">{{ st.bridge.workstationLabel }} · {{ st.bridge.bridgeVersion }}</dd></div>
                        <div class="flex flex-wrap items-baseline justify-between gap-2 py-2"><dt class="font-inter text-xs font-medium text-muted-foreground">Mastery effect</dt><dd class="text-left font-mono text-[12.5px] text-foreground break-words [overflow-wrap:anywhere] sm:text-right">{{ controller.isDefensePassed.value ? 'awardsMastery: false (observed locally; mastery conferred by sealed defense)' : 'awardsMastery: false (unassisted defense still required)' }}</dd></div>
                      </dl>
                    </template>
                    <div v-else role="status" data-tone="neutral" class="flex items-start gap-2.5 rounded-xl border border-border bg-background px-3.5 py-3">
                      <Terminal class="mt-0.5 size-4 shrink-0 text-primary" aria-hidden="true" />
                      <div class="flex min-w-0 flex-1 flex-col gap-0.5"><span class="text-sm font-medium text-foreground">{{ controller.bridgeCapabilityEnabled.value ? 'No local budds-bridge run recorded · awardsMastery: false' : 'Local budds-bridge verification is disabled' }}</span><span class="font-inter text-xs font-medium text-muted-foreground">Local bridge checks are optional learner observations and never substitute for the sealed unassisted defense.</span></div>
                    </div>
                  </div>
                </div>
                <details v-if="st.prerequisites.length > 0" data-testid="capstone-prereqs-disclosure" class="group border-t border-border pt-3">
                  <summary :class="`flex min-h-11 cursor-pointer list-none items-center justify-between gap-2.5 font-inter text-[12.5px] font-medium text-foreground [&::-webkit-details-marker]:hidden ${focusRing}`">
                    <span>Phase E Retained prerequisites ({{ controller.retainedPrerequisitesCount.value }} of {{ st.prerequisites.length }} verified · T0)</span><ChevronDown class="size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-180" aria-hidden="true" />
                  </summary>
                  <div class="flex flex-col divide-y divide-border pt-2">
                    <div v-for="prereq in st.prerequisites" :key="prereq.objectiveId" class="flex flex-wrap items-center justify-between gap-2 py-2">
                      <div class="flex min-w-0 items-center gap-2">
                        <CheckCircle2 v-if="prereq.rung === 'retained' && prereq.liveReadiness && prereq.evidenceAvailability === 'available'" class="size-4 shrink-0 text-green-700 dark:text-green-400" aria-hidden="true" />
                        <AlertTriangle v-else class="size-4 shrink-0 text-[var(--learn-attention)]" aria-hidden="true" />
                        <span class="text-sm text-foreground break-words">{{ prereq.label }}</span>
                        <span v-if="prereq.citationIndex" class="inline-flex min-h-6 min-w-6 items-center justify-center rounded-sm bg-primary px-1.5 font-inter text-[11.5px] font-semibold text-primary-foreground">[{{ prereq.citationIndex }}]</span>
                      </div>
                      <span class="font-inter text-xs font-medium text-muted-foreground tabular-nums">{{ prereq.rung === 'retained' ? 'Retained' : prereq.rung }}{{ prereq.spanLabel ? ` · ${prereq.spanLabel}` : '' }}</span>
                    </div>
                  </div>
                </details>
              </template>
            </template>

            <template v-else-if="controller.activeStation.value === 'defense'">
              <div v-if="controller.isDefensePassed.value && st.defense" role="status" data-testid="capstone-defense-passed" class="flex items-start gap-2.5 rounded-xl border border-green-700/40 bg-green-700/[0.07] px-3.5 py-3 dark:border-green-400/40 dark:bg-green-400/[0.08]">
                <CheckCircle2 class="mt-0.5 size-[18px] shrink-0 text-green-700 dark:text-green-400" aria-hidden="true" />
                <div class="flex min-w-0 flex-1 flex-col gap-0.5"><span class="text-sm font-medium text-foreground">{{ controller.isRevokedOrWithdrawn.value ? 'Unassisted defense passed · Private milestone record intact' : (controller.isAwarded.value ? 'Unassisted defense passed & milestone mastered' : 'Unassisted defense passed · Awaiting milestone award') }}</span><span class="font-inter text-xs font-medium leading-relaxed text-foreground break-words">Independent server-scored verdict recorded · Unassisted defense passed ({{ formatCapstoneUtcDate(st.defense.scoredAtMs) }}). Answer keys, scoring rubrics, and held-out prompts remain structurally isolated (Learn Standard #20).</span></div>
              </div>
              <div v-else-if="controller.lifecycle.value === 'defense_scored' && controller.isDefenseScoredAuthoritative.value && st.defense" role="status" data-testid="capstone-defense-failed" class="flex items-start gap-2.5 rounded-xl border border-destructive bg-destructive/10 px-3.5 py-3">
                <ShieldAlert class="mt-0.5 size-[18px] shrink-0 text-destructive" aria-hidden="true" />
                <div class="flex min-w-0 flex-1 flex-col gap-0.5"><span class="text-sm font-medium text-foreground">Unassisted defense scored · Not passed (retake ineligible)</span><span class="font-inter text-xs font-medium leading-relaxed text-foreground break-words">Independent server-scored verdict recorded ({{ formatCapstoneUtcDate(st.defense.scoredAtMs) }}). This sealed defense attempt is final and cannot be restarted. Answer keys, scoring rubrics, and held-out prompts remain structurally isolated (Learn Standard #20).</span></div>
              </div>
              <div v-else-if="controller.lifecycle.value === 'defense_scored'" role="status" data-testid="capstone-defense-verdict-unavailable" class="flex items-start gap-2.5 rounded-xl border border-[var(--learn-attention)] bg-source-highlight px-3.5 py-3">
                <AlertTriangle class="mt-0.5 size-[18px] shrink-0 text-[var(--learn-attention)]" aria-hidden="true" />
                <div class="flex min-w-0 flex-1 flex-col gap-0.5"><span class="text-sm font-medium text-foreground">Defense verdict unavailable · Verification pending</span><span class="font-inter text-xs font-medium leading-relaxed text-foreground break-words">An authoritative server-scored verdict matching your attached deliverable is not available yet. This attempt cannot be restarted while verification is unavailable.</span></div>
              </div>
              <div v-else data-testid="capstone-defense-handoff" class="flex flex-col gap-3">
                <div v-if="controller.lifecycle.value === 'empty_unstarted'" role="status" class="flex items-start gap-2.5 rounded-xl border border-[var(--learn-attention)] bg-source-highlight px-3.5 py-3">
                  <AlertTriangle class="mt-0.5 size-4 shrink-0 text-[var(--learn-attention)]" aria-hidden="true" />
                  <div class="flex min-w-0 flex-1 flex-col gap-0.5"><span class="text-sm font-medium text-foreground">Attach a deliverable first</span><span class="font-inter text-xs font-medium text-foreground">Your unassisted defense questions are grounded in your attached GitHub commit or writeup.</span></div>
                </div>
                <div role="status" :data-tone="controller.lifecycle.value === 'defense_handoff' ? undefined : 'neutral'" :class="`flex items-start gap-2.5 rounded-xl border px-3.5 py-3 ${controller.lifecycle.value === 'defense_handoff' ? 'border-[var(--learn-attention)] bg-source-highlight' : 'border-border bg-background'}`">
                  <Lock :class="`mt-0.5 size-[17px] shrink-0 ${controller.lifecycle.value === 'defense_handoff' ? 'text-[var(--learn-attention)]' : 'text-primary'}`" aria-hidden="true" />
                  <div class="flex min-w-0 flex-1 flex-col gap-0.5"><span class="text-sm font-medium text-foreground">{{ controller.lifecycle.value === 'defense_handoff' ? 'Sealed defense room ready · External tutors disconnected' : 'Unassisted conceptual defense · “Why did you choose X over Y?”' }}</span><span class="font-inter text-xs font-medium text-foreground">3 tradeoff questions · 12–18 min · untimed · Sealed in-app check (Learn Standard #20)</span></div>
                </div>
                <ul class="flex flex-col gap-2">
                  <li v-for="rule in CAPSTONE_DEFENSE_RULES" :key="rule" class="flex items-start gap-2.5 text-[13.5px] leading-relaxed text-foreground"><span class="mt-2 size-1.5 shrink-0 rounded-full bg-primary" aria-hidden="true" /><span class="break-words">{{ rule }}</span></li>
                </ul>
                <div v-if="controller.lifecycle.value === 'defense_handoff'" data-testid="capstone-defense-isolation-strip" class="rounded-lg border border-border bg-background px-3 py-2.5 font-inter text-xs font-medium text-foreground">Isolation check: Remote MCP paused · Local budds-bridge paused · Study hints off · Zero rubrics loaded</div>
              </div>
            </template>

            <CapstoneCompetenceLinkPane
              v-else :verify-sub-view="controller.verifySubView.value" :links-capability-enabled="controller.linksCapabilityEnabled.value"
              :checking-access="checkingAccess" :controls-disabled="controller.controlsDisabled.value"
              :is-empty="controller.lifecycle.value === 'empty_unstarted'" :is-awarded="controller.isAwarded.value"
              :is-revoked="controller.isRevokedOrWithdrawn.value" :public-link-active="controller.publicLinkActive.value"
              :confirm-revoke-open="controller.confirmRevokeOpen.value" :copied-link="controller.copiedLink.value"
              :capability-label="st.capabilityLabel" :verifier="st.publicVerifier"
              @toggle-consent="controller.requestToggleLinkConsent()" @open-revoke="controller.openRevokeConfirm()"
              @cancel-revoke="controller.cancelRevokeConfirm()" @confirm-revoke="controller.confirmRevokeLink()"
            />
          </div>

          <div data-testid="capstone-folio-dock" class="flex flex-wrap items-center justify-between gap-x-3.5 gap-y-2.5 border-t border-border bg-background px-3.5 py-3.5 sm:px-[18px]">
            <span class="font-inter text-xs font-medium text-muted-foreground break-words">{{ dockCaption }}</span>
            <button type="button" data-testid="capstone-dock-primary" :disabled="dockAction.disabled" :aria-disabled="dockAction.disabled ? 'true' : undefined" :class="`inline-flex min-h-11 items-center justify-center gap-2 rounded-xl bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50 ${focusRing}`" @click="dockAction.run()">
              <Plus v-if="dockAction.icon === 'plus'" class="size-4 shrink-0" aria-hidden="true" /><Lock v-else-if="dockAction.icon === 'lock'" class="size-4 shrink-0" aria-hidden="true" /><Check v-else-if="dockAction.icon === 'check'" class="size-4 shrink-0" aria-hidden="true" /><Copy v-else-if="dockAction.icon === 'copy'" class="size-4 shrink-0" aria-hidden="true" /><Link2 v-else-if="dockAction.icon === 'link'" class="size-4 shrink-0" aria-hidden="true" /><ShieldCheck v-else-if="dockAction.icon === 'shield'" class="size-4 shrink-0" aria-hidden="true" />
              <span>{{ dockAction.label }}</span><ArrowRight v-if="dockAction.icon === 'arrow'" class="size-4 shrink-0" aria-hidden="true" />
            </button>
          </div>
        </section>
      </template>
    </div>
  </div>
</template>
