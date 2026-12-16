<script setup lang="ts">
import { computed, nextTick, ref, useId, watch } from 'vue'
import { ChevronDown, ShieldAlert, XCircle } from '@lucide/vue'
import {
  formatCapstoneUtcDate,
  type CapstonePublicVerifierProjection,
  type CapstoneVerifySubView,
} from '~/composables/useLearnM5Capstones'
import CapstonePublicVerifierSheet from './CapstonePublicVerifierSheet.vue'

// Strictly required boolean props only (G-08: zero optional booleans coercing undefined -> false).
const props = defineProps<{
  verifySubView: CapstoneVerifySubView; linksCapabilityEnabled: boolean; checkingAccess: boolean; controlsDisabled: boolean
  isEmpty: boolean; isAwarded: boolean; isRevoked: boolean; publicLinkActive: boolean; confirmRevokeOpen: boolean; copiedLink: boolean
  capabilityLabel: string; verifier: CapstonePublicVerifierProjection | null
}>()
const emit = defineEmits<{ 'toggle-consent': []; 'open-revoke': []; 'cancel-revoke': []; 'confirm-revoke': [] }>()
const consentLabelId = `${useId()}-consent-label`
const openRevokeBtnRef = ref<HTMLButtonElement | null>(null)
const confirmRevokeBtnRef = ref<HTMLButtonElement | null>(null)
const focusRing = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--learn-focus-ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-background'

const consentDisabled = computed(() => props.controlsDisabled || !props.linksCapabilityEnabled || !props.isAwarded || props.isRevoked)
const consentHelp = computed(() => {
  if (!props.linksCapabilityEnabled) return 'Verifiable competence links are currently turned off for this workspace.'
  if (props.isRevoked) return 'Public link is revoked or suspended (fail-closed). Issue a fresh opaque link once rights checks clear.'
  if (props.isAwarded) return 'Explicit opt-in. Uses an opaque token with server-approved capability wording only.'
  return 'Requires Capstone Awarded (Phase E Retained + passed sealed unassisted defense).'
})
const waitingReason = computed(() => {
  if (!props.linksCapabilityEnabled) return 'Public verification links are currently disabled behind the capability gate.'
  if (props.isEmpty) return 'Attach an applied deliverable and pass the sealed unassisted defense before a public verification sheet can be issued.'
  if (!props.isAwarded) return 'Local bridge checks (awardsMastery: false) never activate this sheet. Complete the sealed unassisted defense and turn on owner consent to issue a verifiable link.'
  if (props.checkingAccess) return 'Confirming server entitlement and live source rights before exposing public verification controls.'
  return 'Your capstone is awarded, and public sharing is currently off. Turn on explicit consent to generate a live verifier link.'
})
const tokenShort = computed(() => {
  const refVal = props.verifier?.credentialRef
  return !refVal ? 'opaque link' : (refVal.length > 14 ? `${refVal.slice(0, 9)}…${refVal.slice(-4)}` : refVal)
})

watch(() => props.confirmRevokeOpen, async (open, prev) => {
  if (typeof document === 'undefined' || open === prev) return
  await nextTick()
  if (props.confirmRevokeOpen !== open) return
  if (open) confirmRevokeBtnRef.value?.focus()
  else openRevokeBtnRef.value?.focus()
})
</script>

<template>
  <div data-testid="capstone-verify-pane" class="flex flex-col gap-3.5">
    <template v-if="verifySubView === 'owner'">
      <div class="flex items-center justify-between gap-3.5 rounded-xl border border-border bg-background px-3.5 py-3">
        <div class="flex min-w-0 flex-col gap-0.5">
          <span :id="consentLabelId" class="text-sm font-medium leading-snug text-foreground break-words">Owner consent · Issue public verification link</span>
          <span class="font-inter text-xs font-medium leading-relaxed text-muted-foreground break-words">{{ consentHelp }}</span>
        </div>
        <button
          type="button" role="switch" data-testid="capstone-consent-switch"
          :aria-labelledby="consentLabelId" :aria-checked="publicLinkActive ? 'true' : 'false'"
          :disabled="consentDisabled" :aria-disabled="consentDisabled ? 'true' : undefined"
          :class="`inline-flex min-h-11 min-w-12 shrink-0 items-center justify-center rounded-full p-1 disabled:cursor-not-allowed disabled:opacity-50 ${focusRing}`"
          @click="emit('toggle-consent')"
        >
          <span :class="`relative inline-flex h-7 w-12 items-center rounded-full border p-[3px] transition-colors ${publicLinkActive ? 'border-primary bg-primary' : 'border-input bg-secondary'}`" aria-hidden="true">
            <span :class="`size-5 rounded-full transition-transform ${publicLinkActive ? 'translate-x-5 bg-primary-foreground' : 'translate-x-0 bg-foreground'}`" />
          </span>
        </button>
      </div>

      <template v-if="publicLinkActive && verifier?.verified && verifier.opaqueUrl">
        <div class="flex flex-col gap-0.5 rounded-lg border border-border bg-background px-3 py-2.5">
          <span class="font-inter text-xs font-medium text-muted-foreground">Opaque public verification URL</span>
          <span data-testid="capstone-opaque-url" class="font-mono text-[12.5px] leading-relaxed text-foreground break-words [overflow-wrap:anywhere]">{{ verifier.opaqueUrl }}</span>
        </div>
        <p v-if="copiedLink" role="status" data-tone="neutral" data-testid="capstone-copied-status" class="font-inter text-xs font-medium text-foreground">
          Opaque link copied to clipboard. Zero PII or email is included in this URL.
        </p>
        <dl class="flex flex-col divide-y divide-border">
          <div class="flex flex-col gap-0.5 py-2"><dt class="font-inter text-xs font-medium text-muted-foreground">Server-approved label</dt><dd class="text-[13.5px] font-medium text-foreground break-words">{{ verifier.capabilityLabel }}</dd></div>
          <div class="flex flex-wrap items-baseline justify-between gap-2 py-2"><dt class="font-inter text-xs font-medium text-muted-foreground">Status &amp; expiry</dt><dd class="text-[13.5px] font-medium text-foreground tabular-nums">Active · Valid through {{ formatCapstoneUtcDate(verifier.expiresAt) }}</dd></div>
        </dl>

        <div v-if="confirmRevokeOpen" role="alert" data-testid="capstone-revoke-confirm" class="flex flex-col gap-2.5 rounded-xl border border-destructive bg-destructive/10 p-3.5">
          <div class="flex items-start gap-2.5">
            <ShieldAlert class="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden="true" />
            <div class="flex min-w-0 flex-1 flex-col gap-1">
              <span class="text-sm font-medium text-foreground">Revoke this public verification link immediately?</span>
              <span class="text-sm leading-relaxed text-foreground break-words">
                Any employer or verifier opening this URL will immediately see a fail-closed revoked notice. Your earned Milestone Mastered record remains untouched in your private portfolio.
              </span>
            </div>
          </div>
          <div class="flex flex-wrap items-center gap-2">
            <button ref="confirmRevokeBtnRef" type="button" data-testid="capstone-confirm-revoke-btn" :disabled="controlsDisabled" :aria-disabled="controlsDisabled ? 'true' : undefined" :class="`inline-flex min-h-11 items-center justify-center gap-1.5 rounded-xl bg-destructive px-4 py-2 text-[13.5px] font-semibold text-white transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50 dark:text-primary-foreground ${focusRing}`" @click="emit('confirm-revoke')">
              <XCircle class="size-4 shrink-0" aria-hidden="true" /><span>Revoke link now</span>
            </button>
            <button type="button" data-testid="capstone-cancel-revoke-btn" :class="`inline-flex min-h-11 items-center justify-center rounded-xl border border-input bg-background px-3.5 py-2 text-[13.5px] font-medium text-foreground transition-colors hover:border-primary hover:bg-secondary ${focusRing}`" @click="emit('cancel-revoke')">
              <span>Keep link active</span>
            </button>
          </div>
        </div>
        <div v-else class="flex flex-wrap items-center justify-between gap-2.5 pt-1">
          <span class="font-inter text-xs font-medium text-muted-foreground">Expires {{ formatCapstoneUtcDate(verifier.expiresAt) }} · You can revoke public access in one click at any time.</span>
          <button ref="openRevokeBtnRef" type="button" data-testid="capstone-open-revoke-btn" :disabled="controlsDisabled" :aria-disabled="controlsDisabled ? 'true' : undefined" :class="`inline-flex min-h-11 items-center justify-center gap-1.5 rounded-xl border border-destructive bg-background px-3.5 py-2 text-[13.5px] font-medium text-foreground transition-colors hover:bg-destructive/10 disabled:cursor-not-allowed disabled:opacity-50 ${focusRing}`" @click="emit('open-revoke')">
            <ShieldAlert class="size-4 shrink-0 text-destructive" aria-hidden="true" /><span>Revoke public link</span>
          </button>
        </div>
      </template>

      <div v-else-if="isRevoked" role="alert" data-testid="capstone-owner-revoked-alert" class="flex items-start gap-2.5 rounded-xl border border-destructive bg-destructive/10 px-3.5 py-3">
        <ShieldAlert class="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden="true" />
        <div class="flex min-w-0 flex-1 flex-col gap-1">
          <span class="text-sm font-medium text-foreground">Public link revoked or backing source withdrawn (fail-closed)</span>
          <span class="font-inter text-xs font-medium leading-relaxed text-foreground break-words">External verifiers now see an unavailable fail-closed notice with zero capability details or private data.</span>
        </div>
      </div>

      <details data-testid="capstone-verifier-disclosure" :open="publicLinkActive || isRevoked" class="group border-t border-border pt-3">
        <summary :class="`flex min-h-11 cursor-pointer list-none items-center justify-between gap-2.5 font-inter text-[12.5px] font-medium text-foreground [&::-webkit-details-marker]:hidden ${focusRing}`">
          <span>Preview exact external verifier sheet (zero PII)</span>
          <ChevronDown class="size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-180" aria-hidden="true" />
        </summary>
        <div class="pt-3">
          <CapstonePublicVerifierSheet :is-revoked="isRevoked" :public-link-active="publicLinkActive" :token-short="tokenShort" :waiting-reason="waitingReason" :capability-label="capabilityLabel" :verifier="verifier" />
        </div>
      </details>
    </template>

    <CapstonePublicVerifierSheet v-else :is-revoked="isRevoked" :public-link-active="publicLinkActive" :token-short="tokenShort" :waiting-reason="waitingReason" :capability-label="capabilityLabel" :verifier="verifier" />
  </div>
</template>
