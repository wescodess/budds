<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, useId, watch } from 'vue'
import { Lock } from '@lucide/vue'
import type { ByokProvider } from '#shared/learn-m3-byok-crypto'
import { formatTeamsUtcDate, type OrgByokDisplayPosture, type OrgInferenceRoutingPosture, type OrgSsoScimPostureSummary } from '~/composables/useLearnM5TeamsAcademies'

// All boolean props are strictly required (G-08).
const props = defineProps<{
  checkingAccess: boolean; canReadByok: boolean; manageByokDisabled: boolean; canReadSsoScim: boolean; manageSsoScimDisabled: boolean
  mandatoryZdr: boolean; zdrBlocked: boolean; byokCapabilityEnabled: boolean; ssoCapabilityEnabled: boolean; openKeyFormSignal: number
  byokPosture: OrgByokDisplayPosture | null; routingDecision: OrgInferenceRoutingPosture | null; zdrBlockedReason: string | null
  ssoPosture: OrgSsoScimPostureSummary | null; ssoBindingsCount: number; allowedTenantDomains: readonly string[]; byokProviders: readonly ByokProvider[]
}>()
const emit = defineEmits<{
  'toggle-mandatory-zdr': []; 'submit-byok-key': [payload: { readonly provider: ByokProvider; readonly plaintextKey: string; readonly allowedModels: readonly string[] }]
  'verify-zdr': []; 'revoke-key': []; 'rotate-scim-token': []; 'inspect-idp': []
}>()

const baseId = useId(); const showKeyForm = ref(false); const selectedProvider = ref<ByokProvider>('openrouter'); const allowedModelsInput = ref('anthropic/claude-sonnet-4'); const keyInputRef = ref<HTMLInputElement | null>(null)
const ring = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--learn-focus-ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-background'
const clearKeyInput = (): void => { if (keyInputRef.value) keyInputRef.value.value = '' }
onBeforeUnmount(() => clearKeyInput())
watch(() => props.manageByokDisabled, (disabled) => { if (disabled) { clearKeyInput(); showKeyForm.value = false } }, { flush: 'sync' })
watch(() => props.openKeyFormSignal, async (n) => { if (n > 0 && !props.manageByokDisabled && props.canReadByok && props.byokCapabilityEnabled) { showKeyForm.value = true; await nextTick(); keyInputRef.value?.focus() } }, { immediate: true })

const policyPill = computed(() => (props.zdrBlocked ? { dot: 'bg-destructive', text: 'ZDR blocked · Fail closed' } : !props.canReadByok || !props.byokCapabilityEnabled ? { dot: 'bg-muted-foreground', text: 'Admin scope required' } : props.byokPosture && props.mandatoryZdr ? { dot: 'bg-[var(--learn-success)]', text: 'AES-256-GCM · ZDR enforced' } : { dot: 'bg-muted-foreground', text: 'Not configured' }))
const vaultBadge = computed(() => (!props.canReadByok || !props.byokCapabilityEnabled ? { dot: 'bg-muted-foreground', text: 'Admin scope required' } : props.zdrBlocked ? { dot: 'bg-destructive', text: 'Verification missing' } : props.byokPosture?.status === 'active' && props.byokPosture.zdrVerified ? { dot: 'bg-[var(--learn-success)]', text: 'Envelope verified' } : { dot: 'bg-muted-foreground', text: 'No key stored' }))
const revokeDisabled = computed(() => props.manageByokDisabled || !props.byokPosture || props.byokPosture.status === 'revoked')
async function openWriteOnlyKeyForm(): Promise<void> { if (!props.manageByokDisabled) { showKeyForm.value = true; await nextTick(); keyInputRef.value?.focus() } }
function handleSubmitWriteOnlyKey(): void {
  if (props.manageByokDisabled) { clearKeyInput(); showKeyForm.value = false; return }
  const raw = keyInputRef.value?.value ?? ''; const models = allowedModelsInput.value.split(',').map(s => s.trim()).filter(Boolean)
  clearKeyInput(); emit('submit-byok-key', { provider: selectedProvider.value, plaintextKey: raw, allowedModels: models }); showKeyForm.value = false
}
function handleCancelKeyForm(): void { clearKeyInput(); showKeyForm.value = false }
</script>

<template>
  <div data-testid="teams-pane-policy" class="flex min-w-0 flex-col gap-5">
    <header class="flex flex-wrap items-start justify-between gap-x-4 gap-y-3 border-b border-border pb-4">
      <div class="flex min-w-0 flex-[1_1_260px] flex-col gap-1">
        <span class="font-inter text-xs font-medium text-muted-foreground">Org cryptographic vault &amp; identity boundary</span>
        <h2 class="font-dm-sans text-[22px] font-bold leading-snug tracking-tight text-foreground break-words [overflow-wrap:anywhere]">Org BYOK, Mandatory ZDR &amp; SSO/SCIM</h2>
      </div>
      <span data-testid="teams-policy-pill" class="inline-flex max-w-full items-center gap-1.5 rounded-lg border border-border bg-card px-2.5 py-1 font-inter text-xs font-medium text-foreground"><span :class="`size-[7px] shrink-0 rounded-full ${policyPill.dot}`" aria-hidden="true" /><span>{{ policyPill.text }}</span></span>
    </header>

    <div class="flex min-w-0 flex-col gap-3.5 rounded-xl border border-border bg-card p-4">
      <div class="flex flex-wrap items-start justify-between gap-2.5">
        <div class="min-w-0 flex-[1_1_240px]">
          <h3 class="font-dm-sans text-[15px] font-semibold text-foreground">Encrypted Org BYOK vault</h3>
          <p class="font-inter text-xs font-medium text-muted-foreground">Write-only AES-256-GCM envelope encryption. Plaintext keys are never re-read or returned to any browser.</p>
        </div>
        <span data-testid="teams-vault-badge" class="inline-flex items-center gap-1.5 rounded-lg border border-border bg-background px-2.5 py-1 font-inter text-xs font-medium text-foreground"><span :class="`size-[7px] shrink-0 rounded-full ${vaultBadge.dot}`" aria-hidden="true" /><span>{{ vaultBadge.text }}</span></span>
      </div>

      <template v-if="canReadByok && byokCapabilityEnabled">
        <div class="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
          <div class="flex min-w-0 flex-col gap-1.5 rounded-lg border border-border bg-background px-3.5 py-3"><span class="font-inter text-xs font-medium text-muted-foreground">Active envelope key</span><span data-testid="teams-byok-envelope-id" class="font-mono text-xs text-foreground break-all">{{ byokPosture ? `${byokPosture.keyId} · v${byokPosture.keyVersion} · ${byokPosture.status}` : 'No verified ZDR envelope key stored' }}</span><span class="font-mono text-xs text-muted-foreground break-all">{{ byokPosture ? byokPosture.aadDescriptor : 'AES-256-GCM write-only vault awaiting key' }}</span></div>
          <div class="flex min-w-0 flex-col gap-1.5 rounded-lg border border-border bg-background px-3.5 py-3"><span class="font-inter text-xs font-medium text-muted-foreground">Verified provider route</span><span class="font-mono text-xs text-foreground break-words [overflow-wrap:anywhere]">{{ byokPosture ? `${byokPosture.provider} · ${byokPosture.allowedModels.join(', ') || 'No ZDR allowlist'}` : 'No provider route configured' }}</span><span class="font-inter text-xs font-medium text-muted-foreground">{{ zdrBlocked ? (zdrBlockedReason ?? 'ZDR attestation missing — fail closed active') : byokPosture?.zdrVerified ? `ZDR attestation confirmed · ${formatTeamsUtcDate(byokPosture.zdrVerifiedAtMs)}` : 'ZDR attestation pending' }}</span></div>
        </div>

        <div class="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-background px-3.5 py-3">
          <div class="min-w-0 flex-[1_1_240px]">
            <p class="text-sm font-medium text-foreground">Enforce mandatory Org ZDR</p>
            <p class="font-inter text-xs font-medium text-muted-foreground">When Org ZDR is enforced, non-ZDR providers and personal/hosted fallback lanes are blocked — missing ZDR verification fails closed rather than falling back.</p>
          </div>
          <button type="button" role="switch" data-testid="teams-zdr-switch" :aria-checked="mandatoryZdr ? 'true' : 'false'" aria-label="Enforce mandatory Org ZDR" :disabled="manageByokDisabled" :aria-disabled="manageByokDisabled ? 'true' : undefined" :class="`inline-flex min-h-11 min-w-11 shrink-0 items-center gap-2.5 rounded-xl px-1.5 py-1 disabled:cursor-not-allowed disabled:opacity-50 ${ring}`" @click="emit('toggle-mandatory-zdr')">
            <span :class="`relative inline-flex h-6 w-[42px] items-center rounded-full border p-0.5 transition-colors ${mandatoryZdr ? 'border-primary bg-primary' : 'border-input bg-background'}`"><span :class="`size-[18px] rounded-full transition-transform ${mandatoryZdr ? 'translate-x-[18px] bg-primary-foreground' : 'translate-x-0 bg-foreground'}`" /></span>
            <span class="font-inter text-xs font-medium text-foreground">{{ mandatoryZdr ? 'On' : 'Off' }}</span>
          </button>
        </div>

        <div data-testid="teams-zdr-lanes-box" class="flex flex-col gap-1 rounded-lg border border-border bg-background px-3.5 py-3">
          <span class="font-inter text-xs font-medium text-foreground">Fail-closed lane enforcement</span>
          <p class="font-inter text-xs font-medium text-muted-foreground">{{ zdrBlocked ? 'Org ZDR active with missing or invalid verification: all org AI sessions fail closed immediately (allowProviderFallback: false). Zero fallback to personal BYOK or hosted non-ZDR lanes.' : mandatoryZdr ? `Org ZDR active (${routingDecision?.reasonCode ?? 'allowed_org_byok_mandatory_zdr'}): Budds Hosted Open-Weight fallback, personal BYOK keys, payload logging, and gateway caching are strictly blocked.` : 'Org ZDR is off: org sessions use configured lane policy without mandatory ZDR override.' }}</p>
        </div>

        <form v-if="showKeyForm" data-testid="teams-byok-writeonly-form" class="flex flex-col gap-3 rounded-lg border border-input bg-background p-3.5" @submit.prevent="handleSubmitWriteOnlyKey">
          <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div class="flex flex-col gap-1">
              <label :for="`${baseId}-provider`" class="font-inter text-xs font-medium text-muted-foreground">ZDR provider</label>
              <select :id="`${baseId}-provider`" v-model="selectedProvider" data-testid="teams-byok-provider-select" :class="`min-h-11 w-full rounded-xl border border-input bg-card px-3 py-2 text-sm text-foreground ${ring}`"><option v-for="p in byokProviders" :key="p" :value="p">{{ p }}</option></select>
            </div>
            <div class="flex flex-col gap-1">
              <label :for="`${baseId}-models`" class="font-inter text-xs font-medium text-muted-foreground">ZDR-verified model allowlist</label>
              <input :id="`${baseId}-models`" v-model="allowedModelsInput" data-testid="teams-byok-models-input" type="text" placeholder="anthropic/claude-sonnet-4" :class="`min-h-11 w-full rounded-xl border border-input bg-card px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground ${ring}`">
            </div>
          </div>
          <div class="flex flex-col gap-1">
            <label :for="`${baseId}-secret`" class="font-inter text-xs font-medium text-muted-foreground">Write-only API key (cleared immediately on submit; never retained in state)</label>
            <input :id="`${baseId}-secret`" ref="keyInputRef" data-testid="teams-byok-key-input" type="password" autocomplete="off" placeholder="Paste provider API key for AES-256-GCM encryption" :class="`min-h-11 w-full rounded-xl border border-input bg-card px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground ${ring}`">
          </div>
          <div class="flex flex-wrap items-center gap-2">
            <button type="submit" data-testid="teams-submit-byok-cta" :disabled="manageByokDisabled" :aria-disabled="manageByokDisabled ? 'true' : undefined" :class="`inline-flex min-h-11 min-w-11 items-center justify-center rounded-2xl bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50 ${ring}`">Encrypt &amp; store org key</button>
            <button type="button" data-testid="teams-cancel-byok-cta" :class="`inline-flex min-h-11 min-w-11 items-center justify-center rounded-2xl border border-input bg-transparent px-3.5 py-2 text-[13px] font-medium text-foreground hover:bg-secondary ${ring}`" @click="handleCancelKeyForm">Cancel</button>
          </div>
        </form>

        <div class="flex flex-wrap items-center gap-2">
          <button type="button" data-testid="teams-rotate-key-cta" :disabled="manageByokDisabled" :aria-disabled="manageByokDisabled ? 'true' : undefined" :class="`inline-flex min-h-11 min-w-11 items-center justify-center rounded-2xl px-4 py-2 disabled:cursor-not-allowed disabled:opacity-50 ${zdrBlocked ? 'border border-input bg-transparent text-[13px] font-medium text-foreground hover:bg-secondary' : 'bg-primary text-sm font-semibold text-primary-foreground hover:opacity-90'} ${ring}`" @click="openWriteOnlyKeyForm">{{ byokPosture ? 'Rotate org key' : 'Store ZDR org key' }}</button>
          <button type="button" data-testid="teams-verify-zdr-cta" :disabled="manageByokDisabled" :aria-disabled="manageByokDisabled ? 'true' : undefined" :class="`inline-flex min-h-11 min-w-11 items-center justify-center rounded-2xl border border-input bg-transparent px-3.5 py-2 text-[13px] font-medium text-foreground hover:bg-secondary disabled:cursor-not-allowed disabled:opacity-50 ${ring}`" @click="emit('verify-zdr')">Verify ZDR attestation</button>
          <button type="button" data-testid="teams-revoke-key-cta" :disabled="revokeDisabled" :aria-disabled="revokeDisabled ? 'true' : undefined" :class="`inline-flex min-h-11 min-w-11 items-center justify-center rounded-2xl border border-destructive bg-transparent px-3.5 py-2 text-[13px] font-medium text-foreground hover:bg-destructive/10 disabled:cursor-not-allowed disabled:opacity-50 ${ring}`" @click="emit('revoke-key')">Revoke key</button>
        </div>
      </template>
      <div v-else class="rounded-lg border border-border bg-background px-3.5 py-3 font-inter text-xs font-medium text-muted-foreground">Org BYOK vault configuration requires organization admin role and enabled orgByokZdr capability.</div>
    </div>

    <div class="flex min-w-0 flex-col gap-3.5 rounded-xl border border-border bg-card p-4">
      <div class="flex flex-wrap items-start justify-between gap-2.5">
        <div class="min-w-0 flex-[1_1_240px]">
          <h3 class="font-dm-sans text-[15px] font-semibold text-foreground">Verified SSO &amp; SCIM 2.0 identity linking</h3>
          <p class="font-inter text-xs font-medium text-muted-foreground">Immutable external subject binding prevents account takeover and preserves learner portability.</p>
        </div>
        <span class="inline-flex items-center gap-1.5 rounded-lg border border-border bg-background px-2.5 py-1 font-inter text-xs font-medium text-foreground"><span :class="`size-[7px] shrink-0 rounded-full ${canReadSsoScim && ssoCapabilityEnabled && ssoPosture ? 'bg-[var(--learn-success)]' : 'bg-muted-foreground'}`" aria-hidden="true" /><span>{{ canReadSsoScim && ssoCapabilityEnabled && ssoPosture ? 'Verified binding' : 'Pending setup' }}</span></span>
      </div>

      <template v-if="canReadSsoScim && ssoCapabilityEnabled">
        <div class="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
          <div class="flex min-w-0 flex-col gap-1.5 rounded-lg border border-border bg-background px-3.5 py-3"><span class="font-inter text-xs font-medium text-muted-foreground">Identity provider</span><span class="text-sm font-medium text-foreground break-words [overflow-wrap:anywhere]">{{ ssoPosture ? `${ssoPosture.idpDisplayName} · ${ssoPosture.protocols.join(' + ')}` : 'Not configured' }}</span><span class="font-mono text-xs text-muted-foreground break-words [overflow-wrap:anywhere]">{{ ssoPosture?.idpIssuer ?? `Allowed domains: ${allowedTenantDomains.join(', ')}` }}</span></div>
          <div class="flex min-w-0 flex-col gap-1.5 rounded-lg border border-border bg-background px-3.5 py-3"><span class="font-inter text-xs font-medium text-muted-foreground">SCIM 2.0 provisioning</span><span class="text-sm font-medium text-foreground break-words [overflow-wrap:anywhere]">{{ ssoPosture?.scimEnabled ? `SCIM 2.0 active${ssoPosture.scimTokenSuffix ? ` · Token …${ssoPosture.scimTokenSuffix}` : ''} · ${ssoPosture.lastSyncedLabel}` : 'SCIM 2.0 inactive' }}</span><span class="font-inter text-xs font-medium tabular-nums text-muted-foreground">{{ ssoBindingsCount }} verified immutable {{ ssoBindingsCount === 1 ? 'binding' : 'bindings' }} · Offboarding preserves personal history.</span></div>
        </div>

        <div class="flex flex-col gap-1.5 rounded-lg border border-border bg-background px-3.5 py-3">
          <div class="flex items-center gap-2"><Lock class="size-4 shrink-0 text-[var(--learn-success)]" aria-hidden="true" /><span class="font-inter text-xs font-medium text-foreground">Explicit user linking · Email auto-merge permanently disabled</span></div>
          <p class="font-inter text-xs font-medium text-muted-foreground">Members bind their organization seat via immutable external subject (<span class="font-mono text-foreground">sub</span> / <span class="font-mono text-foreground">NameID</span>) after explicit consent. Matching email addresses never auto-merge accounts.</p>
        </div>

        <div class="flex flex-wrap items-center gap-2">
          <button type="button" data-testid="teams-rotate-scim-cta" :disabled="manageSsoScimDisabled" :aria-disabled="manageSsoScimDisabled ? 'true' : undefined" :class="`inline-flex min-h-11 min-w-11 items-center justify-center rounded-2xl border border-input bg-transparent px-3.5 py-2 text-[13px] font-medium text-foreground hover:bg-secondary disabled:cursor-not-allowed disabled:opacity-50 ${ring}`" @click="emit('rotate-scim-token')">Rotate SCIM token</button>
          <button type="button" data-testid="teams-inspect-idp-cta" :disabled="manageSsoScimDisabled || !ssoPosture" :aria-disabled="manageSsoScimDisabled || !ssoPosture ? 'true' : undefined" :class="`inline-flex min-h-11 min-w-11 items-center justify-center rounded-xl px-3 py-2 text-[13px] font-medium text-foreground hover:bg-secondary disabled:cursor-not-allowed disabled:opacity-50 ${ring}`" @click="emit('inspect-idp')">Inspect IdP metadata</button>
        </div>
      </template>
      <div v-else class="rounded-lg border border-border bg-background px-3.5 py-3 font-inter text-xs font-medium text-muted-foreground">Verified SSO &amp; SCIM 2.0 administration requires organization admin role and enabled ssoScim capability.</div>
    </div>
  </div>
</template>
