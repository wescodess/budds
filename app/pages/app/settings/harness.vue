<script setup lang="ts">
import { ArrowLeft, ShieldAlert } from '@lucide/vue'
import HarnessWorkbenchShell from '~/components/learn/harness/HarnessWorkbenchShell.vue'
import { useLearnM3HarnessSettings } from '~/composables/useLearnM3HarnessSettings'
import { HARNESS_BTN_OUTLINE } from '~/utils/learn-m3-harness-settings'

definePageMeta({
  navActive: 'harness-settings',
})

useHead({
  title: 'AI Harness & Connections — Budds',
})

const {
  accessState,
  isCapabilityOffPreview,
  harnessPreferencesAvailable,
  byokVaultAvailable,
  remoteMcpAvailable,
  loading,
  actionsDisabled,
  busyAction,
  openRouterExchanging,
  selectedLane,
  preferences,
  activeCredentials,
  revokedCredentials,
  openRouterCredential,
  hasActiveByokCredential,
  activeBridgeGrants,
  activeRemoteMcpGrants,
  actionBanner,
  pendingRevokeTarget,
  liveAnnouncement,
  selectLane,
  dismissBanner,
  requestRevokeConfirmation,
  cancelRevokeConfirmation,
  setDefaultLane,
  setStrictZeroDataRetention,
  setFallbackToOpenWeight,
  startOpenRouterPkce,
  saveDirectApiKey,
  confirmPendingRevocation,
  reloadServerState,
} = useLearnM3HarnessSettings()
</script>

<template>
  <div class="flex min-h-[700px] flex-1 flex-col bg-background text-foreground">
    <!-- Fail-Closed Learn V2 Access Denied Card -->
    <section
      v-if="accessState === 'denied'"
      data-testid="harness-access-denied"
      aria-labelledby="harness-denied-heading"
      class="mx-auto my-8 flex w-full max-w-xl flex-col gap-4 px-4 sm:px-6"
    >
      <div class="flex flex-col gap-3 rounded-xl border border-border bg-card p-6">
        <div class="flex items-start gap-3">
          <ShieldAlert class="mt-0.5 size-5 shrink-0 text-[var(--learn-error)]" aria-hidden="true" />
          <div class="min-w-0 flex-1">
            <h1
              id="harness-denied-heading"
              class="font-dm-sans text-xl font-bold leading-[1.33] text-foreground"
            >
              AI Harness &amp; Connections unavailable
            </h1>
            <p class="mt-1.5 text-sm leading-[1.6] text-muted-foreground">
              Learn V2 harness settings are not available for this account. No credentials or external connections were loaded.
            </p>
          </div>
        </div>
        <div class="pt-1">
          <NuxtLink
            to="/app"
            data-testid="harness-denied-return-link"
            :class="HARNESS_BTN_OUTLINE"
          >
            <ArrowLeft class="size-4 shrink-0" aria-hidden="true" />
            <span>Return to Budds</span>
          </NuxtLink>
        </div>
      </div>
    </section>

    <!-- Split Master-Detail Harness Workbench (checking disabled / default-off preview / live) -->
    <HarnessWorkbenchShell
      v-else
      :access-state="accessState"
      :is-capability-off-preview="isCapabilityOffPreview"
      :harness-preferences-available="harnessPreferencesAvailable"
      :byok-vault-available="byokVaultAvailable"
      :remote-mcp-available="remoteMcpAvailable"
      :loading="loading"
      :actions-disabled="actionsDisabled"
      :busy-action="busyAction"
      :open-router-exchanging="openRouterExchanging"
      :selected-lane="selectedLane"
      :preferences="preferences"
      :active-credentials="activeCredentials"
      :revoked-credentials="revokedCredentials"
      :open-router-credential="openRouterCredential"
      :has-active-byok-credential="hasActiveByokCredential"
      :active-bridge-grants="activeBridgeGrants"
      :active-remote-mcp-grants="activeRemoteMcpGrants"
      :action-banner="actionBanner"
      :pending-revoke-target="pendingRevokeTarget"
      :live-announcement="liveAnnouncement"
      :save-direct-api-key="saveDirectApiKey"
      @select-lane="selectLane"
      @set-default-lane="setDefaultLane"
      @toggle-zdr="setStrictZeroDataRetention"
      @toggle-fallback="setFallbackToOpenWeight"
      @start-openrouter="startOpenRouterPkce"
      @request-revoke="requestRevokeConfirmation"
      @confirm-revoke="confirmPendingRevocation"
      @cancel-revoke="cancelRevokeConfirmation"
      @dismiss-banner="dismissBanner"
      @reload-state="reloadServerState"
    />
  </div>
</template>
