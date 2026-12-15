<script setup lang="ts">
import { computed, onScopeDispose, ref } from 'vue'
import { Check, CheckCircle2, Circle, CircleDot, Copy, ShieldCheck } from '@lucide/vue'
import {
  formatGrantDisplayName,
  formatHarnessTimestamp,
  formatOAuthScopeBadge,
  HARNESS_BTN_DANGER_OUTLINE,
  HARNESS_BTN_OUTLINE,
  HARNESS_BTN_PRIMARY,
  HARNESS_FROZEN_MCP_TOOLS,
  HARNESS_MCP_CONTRACT_VERSION,
  HARNESS_REMOTE_MCP_ENDPOINT,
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
const copyState = ref<'idle' | 'copied' | 'failed'>('idle')
let copyTimer: ReturnType<typeof setTimeout> | null = null

onScopeDispose(() => {
  if (copyTimer) clearTimeout(copyTimer)
})

const isDefault = computed(() => props.preferences.activeLane === 'remote_mcp')
const hasActiveGrants = computed(() => props.activeGrants.length > 0)

const pillState = computed<{ label: string, tone: HarnessStatusTone, kind: 'primary' | 'success' | 'muted' }>(() => {
  if (props.isCapabilityOffPreview || !props.remoteMcpAvailable) {
    return { label: 'Preview · Disabled', tone: 'muted', kind: 'muted' }
  }
  if (hasActiveGrants.value) {
    const count = props.activeGrants.length
    const label = count === 1 ? '1 active OAuth session' : `${count} active OAuth sessions`
    return isDefault.value
      ? { label: `Active default · ${label}`, tone: 'primary', kind: 'primary' }
      : { label, tone: 'success', kind: 'success' }
  }
  return { label: '0 active sessions', tone: 'muted', kind: 'muted' }
})

async function copyEndpointUrl() {
  if (copyTimer) clearTimeout(copyTimer)
  try {
    if (typeof navigator === 'undefined' || typeof navigator.clipboard?.writeText !== 'function') {
      copyState.value = 'failed'
    }
    else {
      await navigator.clipboard.writeText(HARNESS_REMOTE_MCP_ENDPOINT)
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
    lane: 'remote_mcp',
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
    data-testid="harness-pane-remote_mcp"
    class="flex min-w-0 flex-col gap-5"
  >
    <header class="flex flex-col items-start gap-2.5 border-b border-border pb-4 sm:flex-row sm:items-start sm:justify-between">
      <div class="min-w-0 w-full sm:flex-1">
        <span class="break-all font-inter text-xs font-medium text-muted-foreground">
          Lane 3 · remote_mcp · {{ HARNESS_REMOTE_MCP_ENDPOINT }}
        </span>
        <h2
          ref="headingRef"
          tabindex="-1"
          class="mt-0.5 break-words font-dm-sans text-[22px] font-bold leading-[1.32] tracking-[-0.015em] text-foreground focus:outline-none"
        >
          Remote MCP Connector
        </h2>
      </div>
      <span
        data-testid="harness-remote-mcp-status-pill"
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
        <Circle
          v-else
          :class="['size-3.5 shrink-0', statusToneIconClass(pillState.tone)]"
          aria-hidden="true"
        />
        <span>{{ pillState.label }}</span>
      </span>
    </header>

    <div class="flex flex-col gap-4 rounded-xl border border-border bg-card p-5">
      <div class="min-w-0">
        <h3 class="font-dm-sans text-[15px] font-semibold leading-[1.45] text-foreground">
          Connect ChatGPT or Claude with zero CLI install
        </h3>
        <p class="mt-1 text-sm leading-[1.6] text-muted-foreground">
          Add Budds' hosted Remote MCP endpoint in ChatGPT Connectors or Claude Remote MCP to study with your existing subscription at $0 Budds LLM cost. Every tool call is authenticated via OAuth 2.1 + PKCE and scoped strictly to your learner ID.
        </p>
      </div>

      <div class="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-background px-3 py-2.5">
        <code
          data-testid="harness-remote-mcp-endpoint"
          class="min-w-0 flex-1 break-all font-mono text-[13px] text-foreground"
        >{{ HARNESS_REMOTE_MCP_ENDPOINT }}</code>
        <div class="flex flex-wrap gap-2">
          <button
            type="button"
            data-testid="harness-remote-mcp-copy-url"
            :class="HARNESS_BTN_OUTLINE"
            @click="copyEndpointUrl"
          >
            <Check v-if="copyState === 'copied'" class="size-4 shrink-0 text-green-700 dark:text-green-400" aria-hidden="true" />
            <Copy v-else class="size-4 shrink-0" aria-hidden="true" />
            <span>{{ copyState === 'copied' ? 'Copied' : 'Copy MCP URL' }}</span>
          </button>
          <button
            type="button"
            data-testid="harness-set-default-remote_mcp"
            :disabled="actionsDisabled || !harnessPreferencesAvailable || isDefault"
            :class="['w-full sm:w-auto', (isDefault || demotePrimaryCta || isCapabilityOffPreview || !harnessPreferencesAvailable || actionsDisabled) ? HARNESS_BTN_OUTLINE : HARNESS_BTN_PRIMARY]"
            @click="emit('set-default-lane')"
          >
            {{
              isDefault
                ? 'Active default lane'
                : busyAction === 'set-lane:remote_mcp'
                  ? 'Saving default…'
                  : 'Make Remote MCP default'
            }}
          </button>
        </div>
      </div>

      <p
        v-if="copyState === 'failed'"
        role="status"
        data-testid="harness-remote-mcp-copy-feedback"
        class="font-inter text-xs font-medium text-muted-foreground"
      >
        Clipboard unavailable — select and copy the MCP URL manually.
      </p>

      <div v-if="hasActiveGrants" data-testid="harness-remote-mcp-grants-list">
        <span class="font-inter text-xs font-medium text-muted-foreground">
          Active OAuth 2.1 + PKCE client sessions
        </span>
        <ul class="mt-1.5 divide-y divide-border border-t border-border">
          <li
            v-for="grant in activeGrants"
            :key="grant.grantId"
            :data-testid="`harness-mcp-grant-${grant.grantId}`"
            class="flex flex-wrap items-center justify-between gap-3 py-3.5"
          >
            <div class="min-w-0 flex-1 basis-[220px]">
              <p class="break-words text-sm font-medium text-foreground">
                {{ formatGrantDisplayName(grant) }}
              </p>
              <p class="mt-0.5 break-words font-inter text-xs font-medium text-muted-foreground tabular-nums">
                Scoped to your learner ID ·
                {{ grant.lastUsedAt ? `Last tool call ${formatHarnessTimestamp(grant.lastUsedAt)}` : `Authorized ${formatHarnessTimestamp(grant.createdAt)}` }}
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
              :data-testid="`harness-revoke-mcp-grant-${grant.grantId}`"
              :disabled="actionsDisabled"
              :class="HARNESS_BTN_DANGER_OUTLINE"
              @click="triggerRevokeGrant(grant)"
            >
              Revoke
            </button>
          </li>
        </ul>
      </div>

      <p
        v-else
        data-testid="harness-remote-mcp-grants-empty"
        class="font-inter text-xs font-medium leading-[1.5] text-muted-foreground"
      >
        No Remote MCP clients authorized yet. Add <code class="font-mono text-xs text-foreground">{{ HARNESS_REMOTE_MCP_ENDPOINT }}</code> in ChatGPT Connectors or Claude Remote MCP to authorize via OAuth 2.1 + PKCE.
      </p>
    </div>

    <div
      data-testid="harness-mcp-tools-card"
      class="flex flex-col gap-3.5 rounded-xl border border-border bg-card p-5"
    >
      <div class="flex items-start gap-2.5">
        <ShieldCheck class="mt-0.5 size-4 shrink-0 text-green-700 dark:text-green-400" aria-hidden="true" />
        <div class="min-w-0">
          <span class="font-inter text-xs font-medium text-muted-foreground">
            Frozen contract · {{ HARNESS_MCP_CONTRACT_VERSION }} · Zero answer keys or rubrics exposed
          </span>
          <h3 class="mt-0.5 font-dm-sans text-[15px] font-semibold leading-[1.45] text-foreground">
            {{ HARNESS_FROZEN_MCP_TOOLS.length }} authoritative Convex MCP tools
          </h3>
        </div>
      </div>

      <div
        data-testid="harness-mcp-tools-grid"
        class="grid grid-cols-1 gap-3 border-t border-border pt-3.5 sm:grid-cols-2"
      >
        <div
          v-for="tool in HARNESS_FROZEN_MCP_TOOLS"
          :key="tool.name"
          :data-testid="`harness-mcp-tool-${tool.name}`"
          class="flex min-w-0 flex-col gap-1"
        >
          <div class="flex flex-wrap items-center gap-1.5">
            <code class="break-all font-mono text-[13px] text-foreground">{{ tool.name }}</code>
            <span
              :data-testid="`harness-mcp-tool-scope-${tool.name}`"
              class="inline-flex items-center rounded-md border border-border bg-background px-1.5 py-0.5 font-inter text-[11px] font-medium text-foreground"
            >
              {{ tool.scopeBadgeLabel }}
            </span>
            <span
              v-if="tool.requiresConfirmation"
              class="inline-flex items-center rounded-md border border-border bg-background px-1.5 py-0.5 font-inter text-[11px] font-medium text-muted-foreground"
            >
              Confirm token
            </span>
          </div>
          <p class="break-words font-inter text-xs font-medium leading-[1.5] text-muted-foreground">
            {{ tool.description }}
          </p>
        </div>
      </div>
    </div>
  </article>
</template>
