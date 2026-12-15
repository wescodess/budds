<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Circle,
  CircleAlert,
  CircleDot,
  Clock,
  ShieldCheck,
  X,
} from '@lucide/vue'
import type { ByokProvider } from '~~/shared/learn-m3-byok-crypto'
import type { BuddsHarnessLane } from '~~/shared/learn-m3-harness-mcp'
import {
  bannerBorderClass,
  formatMaskedSuffixDisplay,
  formatProviderLabel,
  formatRailSummary,
  getHarnessLaneEntry,
  HARNESS_BTN_DANGER_FILL,
  HARNESS_BTN_GHOST,
  HARNESS_BTN_OUTLINE,
  HARNESS_BTN_PRIMARY,
  HARNESS_CONVEX_AUTHORITY_STATEMENT,
  HARNESS_FOCUS_RING,
  HARNESS_LANE_CATALOG,
  HARNESS_SELECT,
  isBuddsHarnessLane,
  statusToneIconClass,
  type HarnessAccessState,
  type HarnessActionBanner,
  type HarnessCredentialMetadataDto,
  type HarnessOAuthGrantDto,
  type HarnessPreferencesDto,
  type HarnessRevokeConfirmationTarget,
  type HarnessStatusTone,
} from '~/utils/learn-m3-harness-settings'
import HarnessBridgePane from './HarnessBridgePane.vue'
import HarnessByokPane from './HarnessByokPane.vue'
import HarnessOpenWeightPane from './HarnessOpenWeightPane.vue'
import HarnessRemoteMcpPane from './HarnessRemoteMcpPane.vue'

const props = defineProps<{
  accessState: HarnessAccessState
  isCapabilityOffPreview: boolean
  harnessPreferencesAvailable: boolean
  byokVaultAvailable: boolean
  remoteMcpAvailable: boolean
  loading: boolean
  actionsDisabled: boolean
  busyAction: string | null
  openRouterExchanging: boolean
  selectedLane: BuddsHarnessLane
  preferences: HarnessPreferencesDto
  activeCredentials: readonly HarnessCredentialMetadataDto[]
  revokedCredentials: readonly HarnessCredentialMetadataDto[]
  openRouterCredential: HarnessCredentialMetadataDto | null
  hasActiveByokCredential: boolean
  activeBridgeGrants: readonly HarnessOAuthGrantDto[]
  activeRemoteMcpGrants: readonly HarnessOAuthGrantDto[]
  actionBanner: HarnessActionBanner | null
  pendingRevokeTarget: HarnessRevokeConfirmationTarget | null
  liveAnnouncement: string
  saveDirectApiKey: (input: {
    readonly provider: ByokProvider
    readonly apiKey: string
    readonly activateLane?: boolean
  }) => Promise<{ readonly ok: true, readonly maskedDisplay: string } | { readonly ok: false, readonly message: string }>
}>()

const emit = defineEmits<{
  'select-lane': [lane: BuddsHarnessLane]
  'set-default-lane': [lane: BuddsHarnessLane]
  'toggle-zdr': [nextValue: boolean]
  'toggle-fallback': [nextValue: boolean]
  'start-openrouter': []
  'request-revoke': [target: HarnessRevokeConfirmationTarget]
  'confirm-revoke': []
  'cancel-revoke': []
  'dismiss-banner': []
  'reload-state': []
}>()

const mobileRailExpanded = ref(false)
const openWeightPaneRef = ref<{ focusHeading: () => void } | null>(null)
const bridgePaneRef = ref<{ focusHeading: () => void } | null>(null)
const remoteMcpPaneRef = ref<{ focusHeading: () => void } | null>(null)
const byokPaneRef = ref<{ focusHeading: () => void, focusKeyInput: () => void } | null>(null)
const revokeConfirmBtnRef = ref<HTMLButtonElement | null>(null)

const activeLaneEntry = computed(() => getHarnessLaneEntry(props.selectedLane))

const effectiveDefaultLane = computed<BuddsHarnessLane>(() =>
  props.isCapabilityOffPreview ? 'web_open_weight' : props.preferences.activeLane,
)

const railSummaryText = computed(() =>
  formatRailSummary(props.preferences, props.isCapabilityOffPreview),
)

const demotePanePrimaryCta = computed(() =>
  Boolean(
    props.pendingRevokeTarget
    || (props.actionBanner && props.actionBanner.tone === 'error' && props.actionBanner.retryAction),
  ),
)

interface LaneRailStatus {
  readonly subtitle: string
  readonly tone: HarnessStatusTone
  readonly icon: 'primary' | 'success' | 'attention' | 'error' | 'muted'
}

const laneRailStatusByLane = computed<Record<BuddsHarnessLane, LaneRailStatus>>(() => {
  const def = effectiveDefaultLane.value
  const off = props.isCapabilityOffPreview

  // Lane 1: web_open_weight
  const openStatus: LaneRailStatus = def === 'web_open_weight'
    ? { subtitle: 'Active default · Included', tone: 'primary', icon: 'primary' }
    : {
        subtitle: props.preferences.fallbackToOpenWeight
          ? 'Included baseline · Fallback ready'
          : 'Included baseline · Standby',
        tone: 'success',
        icon: 'success',
      }

  // Lane 2: budds_bridge
  let bridgeStatus: LaneRailStatus
  if (off || !props.remoteMcpAvailable) {
    bridgeStatus = { subtitle: 'Preview · Disabled', tone: 'muted', icon: 'muted' }
  }
  else if (props.activeBridgeGrants.length > 0) {
    const first = props.activeBridgeGrants[0]!
    const label = first.deviceLabel?.trim() || `${props.activeBridgeGrants.length} active`
    bridgeStatus = def === 'budds_bridge'
      ? { subtitle: `Active default · ${label}`, tone: 'primary', icon: 'primary' }
      : { subtitle: `Paired · ${label}`, tone: 'success', icon: 'success' }
  }
  else {
    bridgeStatus = { subtitle: 'Not paired · Optional', tone: 'muted', icon: 'muted' }
  }

  // Lane 3: remote_mcp
  let mcpStatus: LaneRailStatus
  if (off || !props.remoteMcpAvailable) {
    mcpStatus = { subtitle: 'Preview · Disabled', tone: 'muted', icon: 'muted' }
  }
  else if (props.activeRemoteMcpGrants.length > 0) {
    const count = props.activeRemoteMcpGrants.length
    const sessionText = count === 1 ? '1 active session' : `${count} active sessions`
    mcpStatus = def === 'remote_mcp'
      ? { subtitle: `Active default · ${sessionText}`, tone: 'primary', icon: 'primary' }
      : { subtitle: `Connected · ${sessionText}`, tone: 'success', icon: 'success' }
  }
  else {
    mcpStatus = { subtitle: 'Not connected · Zero install', tone: 'muted', icon: 'muted' }
  }

  // Lane 4: byok_openrouter
  let byokStatus: LaneRailStatus
  if (off || !props.byokVaultAvailable) {
    byokStatus = { subtitle: 'Preview · Disabled', tone: 'muted', icon: 'muted' }
  }
  else if (props.openRouterExchanging || props.busyAction === 'openrouter-start') {
    byokStatus = { subtitle: 'Connecting · PKCE handshake', tone: 'attention', icon: 'attention' }
  }
  else if (props.hasActiveByokCredential) {
    const primaryCred = props.openRouterCredential ?? props.activeCredentials[0]!
    const mask = formatMaskedSuffixDisplay(primaryCred.maskedSuffix)
    byokStatus = def === 'byok_openrouter'
      ? { subtitle: `Active default · ${mask}`, tone: 'primary', icon: 'primary' }
      : { subtitle: `Encrypted · ${props.activeCredentials.length} active (${mask})`, tone: 'success', icon: 'success' }
  }
  else {
    byokStatus = { subtitle: 'Not configured · Optional', tone: 'muted', icon: 'muted' }
  }

  return {
    web_open_weight: openStatus,
    budds_bridge: bridgeStatus,
    remote_mcp: mcpStatus,
    byok_openrouter: byokStatus,
  }
})

const revokeHeadline = computed(() => {
  const target = props.pendingRevokeTarget
  if (!target) return ''
  if (target.kind === 'byok_credential') {
    const providerLabel = formatProviderLabel(target.provider)
    const mask = formatMaskedSuffixDisplay(target.maskedSuffix)
    return `Immediately revoke ${providerLabel} credential (${mask})?`
  }
  return `Immediately revoke ${target.displayLabel}?`
})

const revokeDetail = computed(() => {
  const target = props.pendingRevokeTarget
  if (!target) return ''
  if (target.kind === 'byok_credential') {
    if (target.willFallbackToOpenWeight) {
      return 'Encrypted key material is scrubbed fail-closed right away. Because this is your last active BYOK credential, your default lane will automatically fall back to Budds Open-Weight Default.'
    }
    return 'Encrypted key material is scrubbed fail-closed right away and cannot be reused. Any in-progress study drafts remain safe in Convex.'
  }
  return 'Access and refresh tokens fail closed right away. Any in-progress study drafts remain safe in Convex, and future sessions continue on Budds Open-Weight Default.'
})

const revokeConfirmLabel = computed(() => {
  const target = props.pendingRevokeTarget
  if (!target) return 'Revoke'
  if (props.busyAction?.startsWith('revoke-')) return 'Revoking…'
  return target.kind === 'byok_credential' ? 'Revoke credential' : 'Revoke OAuth token'
})

async function focusActivePaneHeading() {
  await nextTick()
  switch (props.selectedLane) {
    case 'web_open_weight':
      openWeightPaneRef.value?.focusHeading()
      return
    case 'budds_bridge':
      bridgePaneRef.value?.focusHeading()
      return
    case 'remote_mcp':
      remoteMcpPaneRef.value?.focusHeading()
      return
    case 'byok_openrouter':
      byokPaneRef.value?.focusHeading()
      return
  }
}

function handleSelectLaneFromRail(lane: BuddsHarnessLane) {
  const wasMobileOpen = mobileRailExpanded.value
  mobileRailExpanded.value = false
  emit('select-lane', lane)
  if (wasMobileOpen) {
    void focusActivePaneHeading()
  }
}

function handleOpenByokFromOpenWeight() {
  mobileRailExpanded.value = false
  emit('select-lane', 'byok_openrouter')
  void focusActivePaneHeading()
}

function handleDefaultLaneSelectChange(event: Event) {
  const select = event.target as HTMLSelectElement | null
  const value = select?.value
  if (!isBuddsHarnessLane(value)) return
  if (value === 'byok_openrouter' && !props.hasActiveByokCredential) {
    emit('select-lane', 'byok_openrouter')
  }
  emit('set-default-lane', value)
  // Keep select value synced with server-confirmed default until mutation confirms.
  if (select && value !== effectiveDefaultLane.value) {
    select.value = effectiveDefaultLane.value
  }
}

function handleBannerRetry() {
  const retry = props.actionBanner?.retryAction
  if (retry === 'openrouter-start') {
    emit('start-openrouter')
  }
  else if (retry === 'fallback-open-weight') {
    emit('set-default-lane', 'web_open_weight')
  }
  else if (retry === 'reload') {
    emit('reload-state')
  }
}

function handleDismissBanner() {
  emit('dismiss-banner')
  void nextTick(() => {
    if (typeof document !== 'undefined' && (!document.activeElement || document.activeElement === document.body)) {
      void focusActivePaneHeading()
    }
  })
}

watch(
  () => props.pendingRevokeTarget,
  (nextTarget, prevTarget) => {
    if (nextTarget && !prevTarget) {
      void nextTick(() => {
        revokeConfirmBtnRef.value?.focus()
      })
    }
    else if (!nextTarget && prevTarget) {
      void focusActivePaneHeading()
    }
  },
)
</script>

<template>
  <div
    data-testid="harness-workbench-shell"
    class="grid min-h-[700px] w-full min-w-0 flex-1 grid-cols-1 overflow-x-clip bg-background text-foreground min-[960px]:grid-cols-[316px_minmax(0,1fr)]"
  >
    <!-- Left Lane Index Rail (316px desktop; collapsible Browse lanes on mobile) -->
    <section
      aria-label="AI harness lane index"
      data-testid="harness-lane-rail"
      class="flex min-w-0 flex-col gap-4 border-b border-border bg-background px-4 py-3.5 min-[960px]:border-r min-[960px]:border-b-0 min-[960px]:px-3.5 min-[960px]:pt-[22px] min-[960px]:pb-9"
    >
      <!-- Rail Header (always visible h1 across desktop & mobile; mobile includes Browse lanes toggle) -->
      <div
        data-testid="harness-mobile-rail-bar"
        class="flex items-center justify-between gap-2.5 min-[960px]:block min-[960px]:px-1.5"
      >
        <div class="flex min-w-0 flex-1 flex-col gap-0.5">
          <h1
            data-testid="harness-workbench-heading"
            class="font-dm-sans text-xl font-bold leading-[1.32] tracking-[-0.015em] text-foreground"
          >
            AI harness
          </h1>
          <p
            data-testid="harness-mobile-current-lane"
            class="truncate font-inter text-xs font-medium text-muted-foreground min-[960px]:hidden"
          >
            {{ activeLaneEntry.shortLabel }}
          </p>
          <p
            data-testid="harness-rail-summary"
            class="hidden break-words font-inter text-xs font-medium text-muted-foreground min-[960px]:block"
          >
            {{ railSummaryText }}
          </p>
        </div>
        <button
          type="button"
          data-testid="harness-mobile-browse-lanes"
          :aria-expanded="mobileRailExpanded ? 'true' : 'false'"
          aria-controls="harness-rail-body"
          :class="['shrink-0 min-[960px]:hidden', HARNESS_BTN_OUTLINE]"
          @click="mobileRailExpanded = !mobileRailExpanded"
        >
          <span>{{ mobileRailExpanded ? 'Hide lanes' : 'Browse lanes' }}</span>
          <ChevronUp v-if="mobileRailExpanded" class="size-4 shrink-0" aria-hidden="true" />
          <ChevronDown v-else class="size-4 shrink-0" aria-hidden="true" />
        </button>
      </div>

      <!-- Rail Content -->
      <div
        id="harness-rail-body"
        data-testid="harness-rail-body"
        :class="[
          'flex min-w-0 flex-col gap-4',
          mobileRailExpanded ? 'flex' : 'hidden min-[960px]:flex',
        ]"
      >
        <p class="break-words px-1.5 font-inter text-xs font-medium text-muted-foreground min-[960px]:hidden">
          {{ railSummaryText }}
        </p>

        <div class="flex min-w-0 flex-col gap-1">
          <label
            for="harness-default-lane-select"
            class="px-2.5 font-inter text-xs font-medium text-muted-foreground"
          >
            Active default lane
          </label>
          <select
            id="harness-default-lane-select"
            data-testid="harness-default-lane-select"
            :value="effectiveDefaultLane"
            :disabled="actionsDisabled || !harnessPreferencesAvailable"
            :class="HARNESS_SELECT"
            @change="handleDefaultLaneSelectChange"
          >
            <option
              v-for="entry in HARNESS_LANE_CATALOG"
              :key="entry.lane"
              :value="entry.lane"
            >
              {{ entry.selectOptionLabel }}
            </option>
          </select>
        </div>

        <div class="flex min-w-0 flex-col gap-1 border-t border-border pt-3">
          <span class="px-2.5 pb-1 font-inter text-xs font-medium text-muted-foreground">
            Four harness lanes
          </span>

          <button
            v-for="entry in HARNESS_LANE_CATALOG"
            :key="entry.lane"
            type="button"
            :data-testid="`harness-rail-lane-${entry.lane}`"
            :aria-current="selectedLane === entry.lane ? 'true' : 'false'"
            :class="[
              'flex min-h-[54px] w-full items-start justify-between gap-2.5 rounded-[10px] border px-2.5 py-2.5 text-left transition-colors motion-reduce:transition-none',
              selectedLane === entry.lane
                ? 'border-primary bg-[var(--learn-evidence)] text-foreground'
                : 'border-transparent text-foreground hover:bg-secondary',
              HARNESS_FOCUS_RING,
            ]"
            @click="handleSelectLaneFromRail(entry.lane)"
          >
            <span class="flex min-w-0 flex-1 flex-col gap-0.5">
              <span class="break-words text-sm font-medium leading-[1.38] text-foreground">
                {{ entry.railTitle }}
              </span>
              <span
                :data-testid="`harness-rail-sub-${entry.lane}`"
                class="break-words font-inter text-xs font-medium text-muted-foreground"
              >
                {{ laneRailStatusByLane[entry.lane].subtitle }}
              </span>
            </span>

            <span
              :class="['mt-0.5 shrink-0', statusToneIconClass(laneRailStatusByLane[entry.lane].tone)]"
              aria-hidden="true"
            >
              <CircleDot v-if="laneRailStatusByLane[entry.lane].icon === 'primary'" class="size-4" />
              <CheckCircle2 v-else-if="laneRailStatusByLane[entry.lane].icon === 'success'" class="size-4" />
              <Clock v-else-if="laneRailStatusByLane[entry.lane].icon === 'attention'" class="size-4" />
              <CircleAlert v-else-if="laneRailStatusByLane[entry.lane].icon === 'error'" class="size-4" />
              <Circle v-else class="size-4" />
            </span>
          </button>
        </div>

        <!-- Pinned Convex Authority Guarantee -->
        <div
          data-testid="harness-convex-authority-callout"
          class="mt-1 flex flex-col gap-1.5 rounded-xl border border-border bg-card p-3"
        >
          <div class="flex items-center gap-2">
            <ShieldCheck class="size-4 shrink-0 text-green-700 dark:text-green-400" aria-hidden="true" />
            <span class="font-inter text-xs font-medium text-foreground">
              Convex authority guarantee
            </span>
          </div>
          <p class="font-inter text-xs font-medium leading-[1.5] text-muted-foreground">
            {{ HARNESS_CONVEX_AUTHORITY_STATEMENT }}
          </p>
        </div>
      </div>
    </section>

    <!-- Right Lane Configuration Inspector -->
    <section
      aria-label="Selected lane configuration"
      data-testid="harness-inspector-desk"
      class="flex w-full min-w-0 max-w-[820px] flex-col gap-5 px-4 py-5 sm:px-8 sm:pt-7 sm:pb-16"
    >
      <!-- Checking Access Banner -->
      <div
        v-if="accessState === 'checking'"
        role="status"
        data-testid="harness-checking-access-banner"
        class="flex items-start gap-2.5 rounded-r-lg border border-border border-l-[3px] border-l-[var(--learn-attention)] bg-card px-4 py-3.5"
      >
        <Clock class="mt-0.5 size-4 shrink-0 text-[var(--learn-attention)]" aria-hidden="true" />
        <div class="min-w-0 flex-1">
          <p class="text-sm font-medium text-foreground">
            Checking Learn V2 access…
          </p>
          <p class="font-inter text-xs font-medium text-muted-foreground">
            Connection and vault controls stay disabled until Budds verifies your account access.
          </p>
        </div>
      </div>

      <!-- Default-Off Capability Preview Strip -->
      <div
        v-else-if="isCapabilityOffPreview"
        role="status"
        data-testid="harness-capability-off-banner"
        class="flex items-start gap-2.5 rounded-r-lg border border-border border-l-[3px] border-l-[var(--learn-attention)] bg-card px-4 py-3.5"
      >
        <Clock class="mt-0.5 size-4 shrink-0 text-[var(--learn-attention)]" aria-hidden="true" />
        <div class="min-w-0 flex-1">
          <p class="text-sm font-medium text-foreground">
            External AI harness lanes are not enabled for this workspace yet
          </p>
          <p class="mt-0.5 text-sm leading-[1.5] text-muted-foreground">
            Budds Open-Weight Default (<code class="font-mono text-[13px] text-foreground">web_open_weight</code>) is active as your built-in study baseline. You can inspect all four lane contracts below; write and pairing controls activate automatically once enabled.
          </p>
        </div>
      </div>

      <!-- Action / OAuth / Conflict / Error Banner -->
      <div
        v-if="actionBanner"
        :role="actionBanner.tone === 'error' ? 'alert' : 'status'"
        data-testid="harness-action-banner"
        :class="[
          'flex flex-col gap-3 rounded-r-lg border border-border border-l-[3px] bg-card px-4 py-3.5',
          bannerBorderClass(actionBanner.tone),
        ]"
      >
        <div class="flex items-start justify-between gap-3">
          <div class="flex min-w-0 flex-1 items-start gap-2.5">
            <CircleAlert
              v-if="actionBanner.tone === 'error'"
              class="mt-0.5 size-5 shrink-0 text-[var(--learn-error)]"
              aria-hidden="true"
            />
            <CheckCircle2
              v-else-if="actionBanner.tone === 'success'"
              class="mt-0.5 size-5 shrink-0 text-green-700 dark:text-green-400"
              aria-hidden="true"
            />
            <Clock
              v-else-if="actionBanner.tone === 'attention'"
              class="mt-0.5 size-5 shrink-0 text-[var(--learn-attention)]"
              aria-hidden="true"
            />
            <CircleDot
              v-else
              class="mt-0.5 size-5 shrink-0 text-primary"
              aria-hidden="true"
            />
            <div class="min-w-0 flex-1">
              <p
                data-testid="harness-action-banner-headline"
                class="break-words text-sm font-medium text-foreground"
              >
                {{ actionBanner.headline }}
              </p>
              <p
                data-testid="harness-action-banner-detail"
                class="mt-0.5 break-words text-sm leading-[1.55] text-muted-foreground"
              >
                {{ actionBanner.detail }}
              </p>
            </div>
          </div>

          <button
            type="button"
            data-testid="harness-action-banner-dismiss"
            aria-label="Dismiss notification"
            :class="['shrink-0', HARNESS_BTN_GHOST]"
            @click="handleDismissBanner"
          >
            <X class="size-4" aria-hidden="true" />
          </button>
        </div>

        <div v-if="actionBanner.retryAction" class="flex flex-wrap gap-2">
          <button
            type="button"
            data-testid="harness-action-banner-retry"
            :disabled="actionsDisabled || (actionBanner.retryAction === 'fallback-open-weight' && !harnessPreferencesAvailable)"
            :class="actionBanner.tone === 'error' ? HARNESS_BTN_PRIMARY : HARNESS_BTN_OUTLINE"
            @click="handleBannerRetry"
          >
            {{
              actionBanner.retryAction === 'openrouter-start'
                ? 'Try connecting again'
                : actionBanner.retryAction === 'fallback-open-weight'
                  ? 'Use Open-Weight Default'
                  : 'Reload latest settings'
            }}
          </button>
        </div>
      </div>

      <!-- Inline Fail-Closed Revocation Confirmation Strip -->
      <div
        v-if="pendingRevokeTarget"
        role="region"
        aria-label="Revocation confirmation"
        data-testid="harness-revoke-confirm-strip"
        class="flex flex-col gap-3 rounded-r-lg border border-border border-l-[3px] border-l-[var(--learn-error)] bg-card px-4 py-3.5"
      >
        <div class="flex items-start gap-2.5">
          <AlertTriangle class="mt-0.5 size-5 shrink-0 text-[var(--learn-error)]" aria-hidden="true" />
          <div class="min-w-0 flex-1">
            <p class="break-words text-sm font-medium text-foreground">
              {{ revokeHeadline }}
            </p>
            <p class="mt-0.5 break-words text-sm leading-[1.55] text-muted-foreground">
              {{ revokeDetail }}
            </p>
          </div>
        </div>
        <div class="flex flex-wrap gap-2">
          <button
            ref="revokeConfirmBtnRef"
            type="button"
            data-testid="harness-revoke-confirm-btn"
            :disabled="actionsDisabled"
            :class="['w-full sm:w-auto', HARNESS_BTN_DANGER_FILL]"
            @click="emit('confirm-revoke')"
          >
            {{ revokeConfirmLabel }}
          </button>
          <button
            type="button"
            data-testid="harness-revoke-cancel-btn"
            :disabled="busyAction !== null"
            :class="HARNESS_BTN_OUTLINE"
            @click="emit('cancel-revoke')"
          >
            Cancel
          </button>
        </div>
      </div>

      <!-- Loading Status (while allowed queries settle) -->
      <div
        v-if="loading"
        role="status"
        data-tone="neutral"
        data-testid="harness-loading-status"
        class="rounded-xl border border-border bg-card px-4 py-3 text-sm text-muted-foreground"
      >
        Syncing your AI harness configuration…
      </div>

      <!-- Selected Lane Configuration Inspector Pane -->
      <HarnessOpenWeightPane
        v-if="selectedLane === 'web_open_weight'"
        ref="openWeightPaneRef"
        :preferences="preferences"
        :harness-preferences-available="harnessPreferencesAvailable"
        :is-capability-off-preview="isCapabilityOffPreview"
        :actions-disabled="actionsDisabled"
        :busy-action="busyAction"
        :demote-primary-cta="demotePanePrimaryCta"
        @set-default-lane="emit('set-default-lane', 'web_open_weight')"
        @toggle-fallback="emit('toggle-fallback', $event)"
        @open-byok="handleOpenByokFromOpenWeight"
      />

      <HarnessBridgePane
        v-else-if="selectedLane === 'budds_bridge'"
        ref="bridgePaneRef"
        :preferences="preferences"
        :active-grants="activeBridgeGrants"
        :harness-preferences-available="harnessPreferencesAvailable"
        :remote-mcp-available="remoteMcpAvailable"
        :is-capability-off-preview="isCapabilityOffPreview"
        :actions-disabled="actionsDisabled"
        :busy-action="busyAction"
        :demote-primary-cta="demotePanePrimaryCta"
        @set-default-lane="emit('set-default-lane', 'budds_bridge')"
        @request-revoke-grant="emit('request-revoke', $event)"
      />

      <HarnessRemoteMcpPane
        v-else-if="selectedLane === 'remote_mcp'"
        ref="remoteMcpPaneRef"
        :preferences="preferences"
        :active-grants="activeRemoteMcpGrants"
        :harness-preferences-available="harnessPreferencesAvailable"
        :remote-mcp-available="remoteMcpAvailable"
        :is-capability-off-preview="isCapabilityOffPreview"
        :actions-disabled="actionsDisabled"
        :busy-action="busyAction"
        :demote-primary-cta="demotePanePrimaryCta"
        @set-default-lane="emit('set-default-lane', 'remote_mcp')"
        @request-revoke-grant="emit('request-revoke', $event)"
      />

      <HarnessByokPane
        v-else
        ref="byokPaneRef"
        :access-state="accessState"
        :preferences="preferences"
        :active-credentials="activeCredentials"
        :revoked-credentials="revokedCredentials"
        :open-router-credential="openRouterCredential"
        :has-active-byok-credential="hasActiveByokCredential"
        :harness-preferences-available="harnessPreferencesAvailable"
        :byok-vault-available="byokVaultAvailable"
        :is-capability-off-preview="isCapabilityOffPreview"
        :actions-disabled="actionsDisabled"
        :busy-action="busyAction"
        :open-router-exchanging="openRouterExchanging"
        :demote-primary-cta="demotePanePrimaryCta"
        :save-direct-api-key="saveDirectApiKey"
        @start-openrouter="emit('start-openrouter')"
        @set-default-lane="emit('set-default-lane', 'byok_openrouter')"
        @toggle-zdr="emit('toggle-zdr', $event)"
        @toggle-fallback="emit('toggle-fallback', $event)"
        @request-revoke-credential="emit('request-revoke', $event)"
      />

      <p class="sr-only" aria-live="polite" data-testid="harness-live-announcement">
        {{ liveAnnouncement }}
      </p>
    </section>
  </div>
</template>
