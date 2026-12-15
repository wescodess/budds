<script setup lang="ts">
import { computed, onScopeDispose, ref } from 'vue'
import { CheckCircle2, Circle, CircleDot, Clock, Copy, Check, Terminal } from '@lucide/vue'
import {
  formatGrantDisplayName,
  formatHarnessTimestamp,
  formatOAuthScopeBadge,
  HARNESS_BRIDGE_PAIR_COMMAND,
  HARNESS_BTN_DANGER_OUTLINE,
  HARNESS_BTN_OUTLINE,
  HARNESS_BTN_PRIMARY,
  statusToneIconClass,
  type HarnessOAuthGrantDto,
  type HarnessPreferencesDto,
  type HarnessRevokeConfirmationTarget,
  type HarnessStatusTone,
} from '~/utils/learn-m3-harness-settings'

const props = defineProps<{
  preferences: HarnessPreferencesDto
  activeGrants: readonly HarnessOAuthGrantDto[]
  harnessPreferencesAvailable: boolean
  remoteMcpAvailable: boolean
  isCapabilityOffPreview: boolean
  actionsDisabled: boolean
  busyAction: string | null
  demotePrimaryCta: boolean
}>()

const emit = defineEmits<{
  'set-default-lane': []
  'request-revoke-grant': [target: HarnessRevokeConfirmationTarget]
}>()

const headingRef = ref<HTMLElement | null>(null)
const showPairPanel = ref(false)
const copyState = ref<'idle' | 'copied' | 'failed'>('idle')
let copyTimer: ReturnType<typeof setTimeout> | null = null

onScopeDispose(() => {
  if (copyTimer) clearTimeout(copyTimer)
})

const isDefault = computed(() => props.preferences.activeLane === 'budds_bridge')
const hasActiveGrants = computed(() => props.activeGrants.length > 0)
const isPairingView = computed(() => showPairPanel.value || !hasActiveGrants.value)

const pillState = computed<{ label: string, tone: HarnessStatusTone, kind: 'primary' | 'success' | 'attention' | 'muted' }>(() => {
  if (props.isCapabilityOffPreview || !props.remoteMcpAvailable) {
    return { label: 'Preview · Disabled', tone: 'muted', kind: 'muted' }
  }
  if (hasActiveGrants.value) {
    const count = props.activeGrants.length
    const suffix = count === 1 ? '1 active session' : `${count} active sessions`
    return isDefault.value
      ? { label: `Active default · ${suffix}`, tone: 'primary', kind: 'primary' }
      : { label: `Paired · ${suffix}`, tone: 'success', kind: 'success' }
  }
  if (showPairPanel.value) {
    return { label: 'Connecting · Ready to pair', tone: 'attention', kind: 'attention' }
  }
  return { label: 'Not paired · Optional', tone: 'muted', kind: 'muted' }
})

async function copyPairCommand() {
  if (copyTimer) clearTimeout(copyTimer)
  try {
    if (typeof navigator === 'undefined' || typeof navigator.clipboard?.writeText !== 'function') {
      copyState.value = 'failed'
    }
    else {
      await navigator.clipboard.writeText(HARNESS_BRIDGE_PAIR_COMMAND)
      copyState.value = 'copied'
    }
  }
  catch {
    // Clipboard access may be restricted in headless or non-HTTPS contexts.
    copyState.value = 'failed'
  }
  copyTimer = setTimeout(() => {
    copyState.value = 'idle'
  }, copyState.value === 'failed' ? 3500 : 1500)
}

function triggerRevokeGrant(grant: HarnessOAuthGrantDto) {
  emit('request-revoke-grant', {
    kind: 'oauth_grant',
    grantId: grant.grantId,
    lane: 'budds_bridge',
    displayLabel: formatGrantDisplayName(grant),
    clientId: grant.clientId,
  })
}

defineExpose({
  focusHeading() {
    headingRef.value?.focus()
  },
})
</script>

<template>
  <article
    data-testid="harness-pane-budds_bridge"
    class="flex min-w-0 flex-col gap-5"
  >
    <header class="flex flex-col items-start gap-2.5 border-b border-border pb-4 sm:flex-row sm:items-start sm:justify-between">
      <div class="min-w-0 w-full sm:flex-1">
        <span class="font-inter text-xs font-medium text-muted-foreground">
          Lane 2 · budds_bridge (Open-source MIT)
        </span>
        <h2
          ref="headingRef"
          tabindex="-1"
          class="mt-0.5 break-words font-dm-sans text-[22px] font-bold leading-[1.32] tracking-[-0.015em] text-foreground focus:outline-none"
        >
          Local Companion &amp; ACP Bridge
        </h2>
      </div>
      <span
        data-testid="harness-bridge-status-pill"
        class="inline-flex max-w-full shrink-0 items-center gap-1.5 rounded-lg border border-border bg-background px-2.5 py-1 font-inter text-xs font-medium text-foreground"
      >
        <CircleDot
          v-if="pillState.kind === 'primary'"
          :class="['size-3.5 shrink-0', statusToneIconClass(pillState.tone)]"
          aria-hidden="true"
        />
        <CheckCircle2
          v-else-if="pillState.kind === 'success'"
          :class="['size-3.5 shrink-0', statusToneIconClass(pillState.tone)]"
          aria-hidden="true"
        />
        <Clock
          v-else-if="pillState.kind === 'attention'"
          :class="['size-3.5 shrink-0', statusToneIconClass(pillState.tone)]"
          aria-hidden="true"
        />
        <Circle
          v-else
          :class="['size-3.5 shrink-0', statusToneIconClass(pillState.tone)]"
          aria-hidden="true"
        />
        <span>{{ pillState.label }}</span>
      </span>
    </header>

    <div
      v-if="hasActiveGrants"
      data-testid="harness-bridge-facts"
      class="grid grid-cols-1 gap-3 rounded-xl border border-border bg-card p-4 sm:grid-cols-3"
    >
      <div class="flex min-w-0 flex-col gap-0.5">
        <span class="font-inter text-xs font-medium text-muted-foreground">Paired machines</span>
        <span class="break-words text-sm font-medium text-foreground tabular-nums">
          {{ activeGrants.length }} active {{ activeGrants.length === 1 ? 'grant' : 'grants' }}
        </span>
      </div>
      <div class="flex min-w-0 flex-col gap-0.5">
        <span class="font-inter text-xs font-medium text-muted-foreground">Local code labs</span>
        <span class="break-words text-sm font-medium text-foreground">Signed pass/fail summaries</span>
      </div>
      <div class="flex min-w-0 flex-col gap-0.5">
        <span class="font-inter text-xs font-medium text-muted-foreground">Budds LLM cost</span>
        <span class="break-words text-sm font-medium text-foreground tabular-nums">$0 · Uses local machine</span>
      </div>
    </div>

    <div class="flex flex-col gap-4 rounded-xl border border-border bg-card p-5">
      <div class="min-w-0">
        <h3 class="font-dm-sans text-[15px] font-semibold leading-[1.45] text-foreground">
          Run authenticated local CLI &amp; ACP agents for Personal University sessions
        </h3>
        <p class="mt-1 text-sm leading-[1.6] text-muted-foreground">
          Pair <code class="font-mono text-[13px] text-foreground">budds-bridge</code> on your workstation to connect local code labs and study agents over loopback OAuth 2.1 + PKCE. Refresh tokens stay in your OS Keychain — Budds never displays raw local daemon tokens in the browser.
        </p>
      </div>

      <div v-if="hasActiveGrants" data-testid="harness-bridge-grants-list">
        <span class="font-inter text-xs font-medium text-muted-foreground">
          Active Local Bridge OAuth grants
        </span>
        <ul class="mt-1.5 divide-y divide-border border-t border-border">
          <li
            v-for="grant in activeGrants"
            :key="grant.grantId"
            :data-testid="`harness-bridge-grant-${grant.grantId}`"
            class="flex flex-wrap items-center justify-between gap-3 py-3.5"
          >
            <div class="min-w-0 flex-1 basis-[220px]">
              <p class="break-words text-sm font-medium text-foreground">
                {{ formatGrantDisplayName(grant) }}
              </p>
              <p class="mt-0.5 break-words font-inter text-xs font-medium text-muted-foreground tabular-nums">
                Scoped to your learner ID ·
                {{ grant.lastUsedAt ? `Last used ${formatHarnessTimestamp(grant.lastUsedAt)}` : `Paired ${formatHarnessTimestamp(grant.createdAt)}` }}
              </p>
              <div class="mt-1.5 flex flex-wrap gap-1.5">
                <span
                  v-for="scope in grant.scopes"
                  :key="scope"
                  class="inline-flex items-center rounded-md border border-border bg-background px-2 py-0.5 font-inter text-xs font-medium text-foreground"
                >
                  {{ formatOAuthScopeBadge(scope) }}
                </span>
              </div>
            </div>
            <button
              type="button"
              :data-testid="`harness-revoke-bridge-grant-${grant.grantId}`"
              :disabled="actionsDisabled"
              :class="HARNESS_BTN_DANGER_OUTLINE"
              @click="triggerRevokeGrant(grant)"
            >
              Unpair machine
            </button>
          </li>
        </ul>
      </div>

      <div
        v-if="isPairingView"
        data-testid="harness-bridge-pair-section"
        class="flex flex-col gap-3 rounded-lg border border-border bg-background p-4"
      >
        <div class="flex items-start gap-2.5">
          <Terminal class="mt-0.5 size-4 shrink-0 text-primary" aria-hidden="true" />
          <div class="min-w-0 flex-1">
            <h4 class="font-dm-sans text-sm font-semibold text-foreground">
              Pair your workstation with <code class="font-mono text-[13px]">budds-bridge</code>
            </h4>
            <p class="mt-0.5 font-inter text-xs font-medium text-muted-foreground">
              Run the open-source MIT companion command in your terminal to complete loopback OAuth 2.1 + PKCE pairing (<code class="font-mono text-xs text-foreground">127.0.0.1</code>).
            </p>
          </div>
        </div>

        <div class="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-card px-3 py-2.5">
          <code
            data-testid="harness-bridge-pair-command"
            class="min-w-0 flex-1 break-all font-mono text-[13px] text-foreground"
          >{{ HARNESS_BRIDGE_PAIR_COMMAND }}</code>
          <button
            type="button"
            data-testid="harness-bridge-copy-command"
            :class="HARNESS_BTN_OUTLINE"
            @click="copyPairCommand"
          >
            <Check v-if="copyState === 'copied'" class="size-4 shrink-0 text-green-700 dark:text-green-400" aria-hidden="true" />
            <Copy v-else class="size-4 shrink-0" aria-hidden="true" />
            <span>{{ copyState === 'copied' ? 'Copied' : 'Copy command' }}</span>
          </button>
        </div>

        <p
          v-if="copyState === 'failed'"
          role="status"
          data-testid="harness-bridge-copy-feedback"
          class="font-inter text-xs font-medium text-muted-foreground"
        >
          Clipboard unavailable — select and copy the command manually.
        </p>

        <div
          role="status"
          data-tone="neutral"
          class="flex items-start gap-2 rounded-r-lg border border-border border-l-[3px] border-l-primary bg-card px-3 py-2.5"
        >
          <Clock class="mt-0.5 size-4 shrink-0 text-primary" aria-hidden="true" />
          <p class="font-inter text-xs font-medium text-foreground">
            Loopback PKCE handshake ready · Local model credentials never leave your computer.
          </p>
        </div>
      </div>

      <div class="flex flex-wrap gap-2">
        <button
          type="button"
          data-testid="harness-set-default-budds_bridge"
          :disabled="actionsDisabled || !harnessPreferencesAvailable || isDefault"
          :class="['w-full sm:w-auto', (isDefault || demotePrimaryCta || isCapabilityOffPreview || !harnessPreferencesAvailable || actionsDisabled) ? HARNESS_BTN_OUTLINE : HARNESS_BTN_PRIMARY]"
          @click="emit('set-default-lane')"
        >
          {{
            isDefault
              ? 'Active default lane'
              : busyAction === 'set-lane:budds_bridge'
                ? 'Saving default…'
                : 'Make Local Bridge default'
          }}
        </button>
        <button
          v-if="hasActiveGrants"
          type="button"
          data-testid="harness-bridge-toggle-pair"
          :class="HARNESS_BTN_OUTLINE"
          @click="showPairPanel = !showPairPanel"
        >
          {{ showPairPanel ? 'Hide pairing command' : 'Pair another machine' }}
        </button>
      </div>
    </div>
  </article>
</template>
