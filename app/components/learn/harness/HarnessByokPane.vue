<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { CheckCircle2, Circle, CircleDot, Clock, KeyRound, Lock } from '@lucide/vue'
import type { ByokProvider } from '~~/shared/learn-m3-byok-crypto'
import {
  formatConnectionSourceLabel,
  formatHarnessTimestamp,
  formatMaskedSuffixDisplay,
  formatProviderLabel,
  HARNESS_BTN_DANGER_OUTLINE,
  HARNESS_BTN_OUTLINE,
  HARNESS_BTN_PRIMARY,
  HARNESS_BYOK_PROVIDER_OPTIONS,
  HARNESS_FOCUS_RING,
  HARNESS_INPUT,
  HARNESS_SELECT,
  statusToneIconClass,
  validateDirectApiKeyInput,
  type HarnessAccessState,
  type HarnessCredentialMetadataDto,
  type HarnessPreferencesDto,
  type HarnessRevokeConfirmationTarget,
  type HarnessStatusTone,
} from '~/utils/learn-m3-harness-settings'

const props = defineProps<{
  accessState: HarnessAccessState
  preferences: HarnessPreferencesDto
  activeCredentials: readonly HarnessCredentialMetadataDto[]
  revokedCredentials: readonly HarnessCredentialMetadataDto[]
  openRouterCredential: HarnessCredentialMetadataDto | null
  hasActiveByokCredential: boolean
  harnessPreferencesAvailable: boolean
  byokVaultAvailable: boolean
  isCapabilityOffPreview: boolean
  actionsDisabled: boolean
  busyAction: string | null
  openRouterExchanging: boolean
  demotePrimaryCta: boolean
  saveDirectApiKey: (input: {
    readonly provider: ByokProvider
    readonly apiKey: string
    readonly activateLane?: boolean
  }) => Promise<{ readonly ok: true, readonly maskedDisplay: string } | { readonly ok: false, readonly message: string }>
}>()

const emit = defineEmits<{
  'start-openrouter': []
  'set-default-lane': []
  'toggle-zdr': [nextValue: boolean]
  'toggle-fallback': [nextValue: boolean]
  'request-revoke-credential': [target: HarnessRevokeConfirmationTarget]
}>()

const headingRef = ref<HTMLElement | null>(null)
const apiKeyInputRef = ref<HTMLInputElement | null>(null)
const selectedProvider = ref<ByokProvider>('anthropic')
const hasApiKeyInput = ref(false)
const keyFormError = ref<string | null>(null)
const keyFormNotice = ref<string | null>(null)

function clearApiKeyInput() {
  if (apiKeyInputRef.value) {
    apiKeyInputRef.value.value = ''
  }
  hasApiKeyInput.value = false
}

function handleApiKeyInput(event: Event) {
  keyFormError.value = null
  const target = event.target as HTMLInputElement | null
  hasApiKeyInput.value = (target?.value.trim().length ?? 0) > 0
}

watch(
  () => [
    props.accessState,
    props.byokVaultAvailable,
    props.isCapabilityOffPreview,
    props.actionsDisabled,
  ] as const,
  ([nextAccess, nextVaultAvailable, nextOffPreview, nextActionsDisabled], prev) => {
    if (
      nextAccess !== 'allowed'
      || !nextVaultAvailable
      || nextOffPreview
      || nextActionsDisabled
      || (prev !== undefined && (
        nextAccess !== prev[0]
        || nextVaultAvailable !== prev[1]
        || nextOffPreview !== prev[2]
        || nextActionsDisabled !== prev[3]
      ))
    ) {
      clearApiKeyInput()
    }
  },
  { flush: 'sync' },
)

onBeforeUnmount(() => {
  clearApiKeyInput()
})

const isDefault = computed(() => props.preferences.activeLane === 'byok_openrouter')
const isStartingOpenRouter = computed(() => props.busyAction === 'openrouter-start')
const isSavingKey = computed(() => props.busyAction?.startsWith('save-key:') ?? false)
const selectedProviderHasActiveKey = computed(() =>
  props.activeCredentials.some(cred => cred.provider === selectedProvider.value),
)

const pillState = computed<{ label: string, tone: HarnessStatusTone, kind: 'primary' | 'success' | 'attention' | 'muted' }>(() => {
  if (props.isCapabilityOffPreview || !props.byokVaultAvailable) {
    return { label: 'Preview · Disabled', tone: 'muted', kind: 'muted' }
  }
  if (props.openRouterExchanging || isStartingOpenRouter.value) {
    return { label: 'Connecting · Handshake in progress', tone: 'attention', kind: 'attention' }
  }
  if (props.hasActiveByokCredential) {
    return isDefault.value
      ? { label: 'Active default · Encrypted', tone: 'primary', kind: 'primary' }
      : { label: `Connected · ${props.activeCredentials.length} active`, tone: 'success', kind: 'success' }
  }
  return { label: 'Not configured', tone: 'muted', kind: 'muted' }
})

async function handleSaveDirectKey() {
  if (props.actionsDisabled || !props.byokVaultAvailable) {
    clearApiKeyInput()
    return
  }
  keyFormError.value = null
  keyFormNotice.value = null

  // Read uncontrolled input once and clear DOM immediately BEFORE validation
  // failure or awaiting the async vault call so plaintext never lingers in DOM
  // or reactive Vue state across failures or access-state transitions.
  const rawApiKey = apiKeyInputRef.value?.value ?? ''
  clearApiKeyInput()

  const validated = validateDirectApiKeyInput(rawApiKey)
  if (!validated.ok) {
    keyFormError.value = validated.message
    return
  }

  const outcome = await props.saveDirectApiKey({
    provider: selectedProvider.value,
    apiKey: validated.apiKey,
    activateLane: true,
  })

  if (outcome.ok) {
    keyFormError.value = null
    keyFormNotice.value = `Encrypted & saved (${outcome.maskedDisplay}). Plaintext input cleared.`
  }
  else {
    keyFormError.value = outcome.message
  }
}

async function beginRotateForProvider(provider: ByokProvider) {
  selectedProvider.value = provider
  keyFormError.value = null
  keyFormNotice.value = `Paste a new ${formatProviderLabel(provider)} key below to rotate and replace the current credential atomically.`
  await nextTick()
  apiKeyInputRef.value?.focus()
}

function triggerRevokeCredential(credential: HarnessCredentialMetadataDto) {
  const remainingActive = props.activeCredentials.filter(item => item.keyId !== credential.keyId)
  const willFallback = props.preferences.activeLane === 'byok_openrouter' && remainingActive.length === 0
  emit('request-revoke-credential', {
    kind: 'byok_credential',
    keyId: credential.keyId,
    provider: credential.provider,
    connectionSource: credential.connectionSource,
    maskedSuffix: credential.maskedSuffix,
    willFallbackToOpenWeight: willFallback,
  })
}

defineExpose({
  focusHeading() {
    headingRef.value?.focus()
  },
  focusKeyInput() {
    apiKeyInputRef.value?.focus()
  },
})
</script>

<template>
  <article
    data-testid="harness-pane-byok_openrouter"
    class="flex min-w-0 flex-col gap-5"
  >
    <header class="flex flex-col items-start gap-2.5 border-b border-border pb-4 sm:flex-row sm:items-start sm:justify-between">
      <div class="min-w-0 w-full sm:flex-1">
        <span class="font-inter text-xs font-medium text-muted-foreground">
          Lane 4 · byok_openrouter
        </span>
        <h2
          ref="headingRef"
          tabindex="-1"
          class="mt-0.5 break-words font-dm-sans text-[22px] font-bold leading-[1.32] tracking-[-0.015em] text-foreground focus:outline-none"
        >
          BYOK &amp; OpenRouter OAuth PKCE
        </h2>
      </div>
      <span
        data-testid="harness-byok-status-pill"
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

    <!-- OpenRouter OAuth PKCE Card -->
    <div
      data-testid="harness-openrouter-card"
      class="flex flex-col gap-4 rounded-xl border border-border bg-card p-5"
    >
      <div class="flex flex-wrap items-start justify-between gap-3">
        <div class="min-w-0 flex-1 basis-[240px]">
          <h3 class="font-dm-sans text-[15px] font-semibold leading-[1.45] text-foreground">
            OpenRouter OAuth PKCE
          </h3>
          <p class="mt-0.5 text-sm leading-[1.6] text-muted-foreground">
            Connect in one click with a scoped S256 PKCE handshake. Your exchanged key is encrypted immediately with server-side AES-256-GCM and never returned to the browser.
          </p>
        </div>

        <div class="flex w-full flex-wrap gap-2 sm:w-auto">
          <button
            type="button"
            data-testid="harness-connect-openrouter-btn"
            :disabled="actionsDisabled || !byokVaultAvailable"
            :class="['w-full sm:w-auto', (openRouterCredential || demotePrimaryCta || isCapabilityOffPreview || !byokVaultAvailable || actionsDisabled) ? HARNESS_BTN_OUTLINE : HARNESS_BTN_PRIMARY]"
            @click="emit('start-openrouter')"
          >
            {{
              openRouterExchanging
                ? 'Completing OpenRouter handshake…'
                : isStartingOpenRouter
                  ? 'Redirecting to OpenRouter…'
                  : openRouterCredential
                    ? 'Reconnect OpenRouter'
                    : 'Connect OpenRouter'
            }}
          </button>
          <button
            v-if="openRouterCredential"
            type="button"
            data-testid="harness-disconnect-openrouter-btn"
            :disabled="actionsDisabled || !byokVaultAvailable"
            :class="HARNESS_BTN_DANGER_OUTLINE"
            @click="triggerRevokeCredential(openRouterCredential)"
          >
            Disconnect
          </button>
        </div>
      </div>

      <div
        v-if="openRouterExchanging"
        role="status"
        data-testid="harness-openrouter-exchanging-status"
        class="flex items-start gap-2.5 rounded-r-lg border border-border border-l-[3px] border-l-[var(--learn-attention)] bg-background px-3.5 py-3"
      >
        <Clock class="mt-0.5 size-4 shrink-0 text-[var(--learn-attention)]" aria-hidden="true" />
        <p class="text-sm text-foreground">
          Completing OpenRouter OAuth PKCE exchange and encrypting your credential in the vault…
        </p>
      </div>

      <div
        v-if="openRouterCredential"
        data-testid="harness-openrouter-connected-details"
        class="grid grid-cols-1 gap-3 rounded-lg border border-border bg-background p-3.5 sm:grid-cols-3"
      >
        <div class="flex min-w-0 flex-col gap-0.5">
          <span class="font-inter text-xs font-medium text-muted-foreground">Masked credential</span>
          <span class="font-mono text-[13px] font-medium text-foreground">
            {{ formatMaskedSuffixDisplay(openRouterCredential.maskedSuffix) }}
          </span>
        </div>
        <div class="flex min-w-0 flex-col gap-0.5">
          <span class="font-inter text-xs font-medium text-muted-foreground">Vault generation</span>
          <span class="text-sm font-medium text-foreground tabular-nums">
            Gen {{ openRouterCredential.generation }} · Key {{ openRouterCredential.keyVersion }}
          </span>
        </div>
        <div class="flex min-w-0 flex-col gap-0.5">
          <span class="font-inter text-xs font-medium text-muted-foreground">Updated</span>
          <span class="text-sm font-medium text-foreground tabular-nums">
            {{ formatHarnessTimestamp(openRouterCredential.updatedAt) }}
          </span>
        </div>
      </div>

      <div v-if="hasActiveByokCredential && !isDefault" class="flex flex-wrap gap-2">
        <button
          type="button"
          data-testid="harness-set-default-byok_openrouter"
          :disabled="actionsDisabled || !harnessPreferencesAvailable"
          :class="['w-full sm:w-auto', (demotePrimaryCta || !harnessPreferencesAvailable || actionsDisabled) ? HARNESS_BTN_OUTLINE : HARNESS_BTN_PRIMARY]"
          @click="emit('set-default-lane')"
        >
          {{ busyAction === 'set-lane:byok_openrouter' ? 'Saving default…' : 'Set BYOK as default lane' }}
        </button>
      </div>
    </div>

    <!-- Direct AES-GCM Encrypted API Keys Card -->
    <div
      data-testid="harness-direct-keys-card"
      class="flex flex-col gap-4 rounded-xl border border-border bg-card p-5"
    >
      <div class="flex items-start gap-2.5">
        <Lock class="mt-0.5 size-4 shrink-0 text-primary" aria-hidden="true" />
        <div class="min-w-0">
          <h3 class="font-dm-sans text-[15px] font-semibold leading-[1.45] text-foreground">
            Direct encrypted API keys
          </h3>
          <p class="mt-0.5 text-sm leading-[1.6] text-muted-foreground">
            Stored via server-side AES-256-GCM encryption (write-only). Budds only displays masked metadata (<code class="font-mono text-[13px] text-foreground">••••XXXX</code>) so keys can be audited, rotated, or revoked fail-closed instantly.
          </p>
        </div>
      </div>

      <ul
        v-if="activeCredentials.length > 0"
        data-testid="harness-byok-credentials-list"
        class="divide-y divide-border border-t border-border"
      >
        <li
          v-for="cred in activeCredentials"
          :key="cred.keyId"
          :data-testid="`harness-byok-credential-${cred.keyId}`"
          class="flex flex-wrap items-center justify-between gap-3 py-3.5"
        >
          <div class="min-w-0 flex-1 basis-[220px]">
            <p class="break-words text-sm font-medium text-foreground">
              {{ formatProviderLabel(cred.provider) }} ·
              <span class="font-mono text-[13px]">{{ formatMaskedSuffixDisplay(cred.maskedSuffix) }}</span>
            </p>
            <p class="mt-0.5 break-words font-inter text-xs font-medium text-muted-foreground tabular-nums">
              {{ formatConnectionSourceLabel(cred.connectionSource) }} · Gen {{ cred.generation }} · Key {{ cred.keyVersion }} · Updated {{ formatHarnessTimestamp(cred.updatedAt) }}
            </p>
          </div>
          <div class="flex flex-wrap gap-1.5">
            <button
              type="button"
              :data-testid="`harness-rotate-credential-${cred.keyId}`"
              :disabled="actionsDisabled || !byokVaultAvailable"
              :class="HARNESS_BTN_OUTLINE"
              @click="beginRotateForProvider(cred.provider)"
            >
              Rotate
            </button>
            <button
              type="button"
              :data-testid="`harness-revoke-credential-${cred.keyId}`"
              :disabled="actionsDisabled || !byokVaultAvailable"
              :class="HARNESS_BTN_DANGER_OUTLINE"
              @click="triggerRevokeCredential(cred)"
            >
              Revoke credential
            </button>
          </div>
        </li>
      </ul>

      <p
        v-else
        data-testid="harness-byok-credentials-empty"
        class="font-inter text-xs font-medium leading-[1.5] text-muted-foreground"
      >
        No active BYOK credentials saved yet. Connect OpenRouter above or encrypt a direct provider key below.
      </p>

      <!-- Write-Only Key Form -->
      <form
        data-testid="harness-direct-key-form"
        class="flex flex-col gap-3 border-t border-border pt-4"
        @submit.prevent="handleSaveDirectKey"
      >
        <div class="grid grid-cols-1 gap-3 sm:grid-cols-[172px_minmax(0,1fr)] sm:items-end">
          <div class="flex min-w-0 flex-col gap-1.5">
            <label for="harness-byok-provider" class="font-inter text-xs font-medium text-muted-foreground">
              Provider
            </label>
            <select
              id="harness-byok-provider"
              v-model="selectedProvider"
              data-testid="harness-byok-provider-select"
              :disabled="actionsDisabled || !byokVaultAvailable"
              :class="HARNESS_SELECT"
            >
              <option
                v-for="option in HARNESS_BYOK_PROVIDER_OPTIONS"
                :key="option.value"
                :value="option.value"
              >
                {{ option.label }}
              </option>
            </select>
          </div>

          <div class="flex min-w-0 flex-col gap-1.5">
            <label for="harness-byok-key-input" class="font-inter text-xs font-medium text-muted-foreground">
              Write-only API key
            </label>
            <input
              id="harness-byok-key-input"
              ref="apiKeyInputRef"
              data-testid="harness-byok-key-input"
              type="password"
              autocomplete="off"
              autocapitalize="off"
              autocorrect="off"
              spellcheck="false"
              placeholder="Paste key to encrypt with AES-GCM…"
              :disabled="actionsDisabled || !byokVaultAvailable"
              :aria-invalid="keyFormError ? 'true' : 'false'"
              :aria-describedby="keyFormError ? 'harness-byok-key-error' : undefined"
              :class="['font-mono text-[13px]', HARNESS_INPUT]"
              @input="handleApiKeyInput"
            >
          </div>
        </div>

        <p
          v-if="keyFormError"
          id="harness-byok-key-error"
          role="alert"
          data-testid="harness-byok-key-error"
          class="font-inter text-xs font-medium text-foreground"
        >
          {{ keyFormError }}
        </p>

        <div class="flex flex-wrap items-center gap-3">
          <button
            type="submit"
            data-testid="harness-save-direct-key-btn"
            :disabled="actionsDisabled || !byokVaultAvailable || !hasApiKeyInput"
            :class="['w-full sm:w-auto', HARNESS_BTN_OUTLINE]"
          >
            <KeyRound class="size-4 shrink-0" aria-hidden="true" />
            <span>
              {{
                isSavingKey
                  ? 'Encrypting & saving…'
                  : selectedProviderHasActiveKey
                    ? 'Rotate & encrypt key'
                    : 'Encrypt & save key'
              }}
            </span>
          </button>
          <span
            v-if="keyFormNotice"
            role="status"
            data-tone="neutral"
            data-testid="harness-byok-key-status"
            class="min-w-0 break-words font-inter text-xs font-medium text-muted-foreground"
          >
            {{ keyFormNotice }}
          </span>
        </div>
      </form>

      <!-- Strict Zero Data Retention (ZDR) & Fallback Controls -->
      <div class="flex flex-col gap-2.5 border-t border-border pt-4">
        <div class="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-background px-3.5 py-3">
          <div class="min-w-0 flex-1">
            <p class="text-sm font-medium text-foreground">
              Strict Zero Data Retention (ZDR)
            </p>
            <p class="font-inter text-xs font-medium text-muted-foreground">
              Route BYOK requests only to provider endpoints that honor zero prompt retention.
            </p>
          </div>
          <button
            type="button"
            role="switch"
            data-testid="harness-zdr-switch"
            :aria-checked="preferences.strictZeroDataRetention ? 'true' : 'false'"
            aria-label="Strict Zero Data Retention"
            :disabled="actionsDisabled || !byokVaultAvailable"
            :class="['inline-flex min-h-11 shrink-0 items-center gap-2 rounded-xl px-1.5 py-1 disabled:cursor-not-allowed disabled:opacity-50', HARNESS_FOCUS_RING]"
            @click="emit('toggle-zdr', !preferences.strictZeroDataRetention)"
          >
            <span
              :class="[
                'relative inline-block h-[22px] w-10 shrink-0 rounded-full border transition-colors motion-reduce:transition-none',
                preferences.strictZeroDataRetention
                  ? 'border-primary bg-primary'
                  : 'border-input bg-secondary',
              ]"
            >
              <span
                :class="[
                  'absolute top-[2px] size-4 rounded-full transition-all motion-reduce:transition-none',
                  preferences.strictZeroDataRetention
                    ? 'left-[20px] bg-primary-foreground'
                    : 'left-[2px] bg-foreground',
                ]"
              />
            </span>
            <span class="font-inter text-xs font-medium text-foreground">
              {{ preferences.strictZeroDataRetention ? 'On' : 'Off' }}
            </span>
          </button>
        </div>

        <div class="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-background px-3.5 py-3">
          <div class="min-w-0 flex-1">
            <p class="text-sm font-medium text-foreground">
              Automatic fallback to Open-Weight Default
            </p>
            <p class="font-inter text-xs font-medium text-muted-foreground">
              If a BYOK credential fails, hits rate limits, or is revoked, continue on Budds Open-Weight Default.
            </p>
          </div>
          <button
            type="button"
            role="switch"
            data-testid="harness-byok-fallback-switch"
            :aria-checked="preferences.fallbackToOpenWeight ? 'true' : 'false'"
            aria-label="Automatic fallback to Open-Weight Default"
            :disabled="actionsDisabled || !byokVaultAvailable"
            :class="['inline-flex min-h-11 shrink-0 items-center gap-2 rounded-xl px-1.5 py-1 disabled:cursor-not-allowed disabled:opacity-50', HARNESS_FOCUS_RING]"
            @click="emit('toggle-fallback', !preferences.fallbackToOpenWeight)"
          >
            <span
              :class="[
                'relative inline-block h-[22px] w-10 shrink-0 rounded-full border transition-colors motion-reduce:transition-none',
                preferences.fallbackToOpenWeight
                  ? 'border-primary bg-primary'
                  : 'border-input bg-secondary',
              ]"
            >
              <span
                :class="[
                  'absolute top-[2px] size-4 rounded-full transition-all motion-reduce:transition-none',
                  preferences.fallbackToOpenWeight
                    ? 'left-[20px] bg-primary-foreground'
                    : 'left-[2px] bg-foreground',
                ]"
              />
            </span>
            <span class="font-inter text-xs font-medium text-foreground">
              {{ preferences.fallbackToOpenWeight ? 'On' : 'Off' }}
            </span>
          </button>
        </div>
      </div>

      <div
        v-if="revokedCredentials.length > 0"
        data-testid="harness-revoked-credentials-summary"
        class="border-t border-border pt-3"
      >
        <p class="font-inter text-xs font-medium text-muted-foreground">
          Revoked credentials ({{ revokedCredentials.length }} scrubbed fail-closed):
          <span
            v-for="(cred, idx) in revokedCredentials.slice(0, 4)"
            :key="cred.keyId"
            class="font-mono text-xs text-foreground"
          >{{ idx > 0 ? ', ' : ' ' }}{{ formatProviderLabel(cred.provider) }} {{ formatMaskedSuffixDisplay(cred.maskedSuffix) }}</span>
        </p>
      </div>
    </div>
  </article>
</template>
