<script setup lang="ts">
import { Check, EyeOff, ShieldAlert, ShieldCheck } from '@lucide/vue'
import {
  CAPSTONE_VERIFIER_EXPOSED_FIELDS,
  CAPSTONE_VERIFIER_WITHHELD_FIELDS,
  formatCapstoneUtcDate,
  type CapstonePublicVerifierProjection,
} from '~/composables/useLearnM5Capstones'

// Strictly required boolean props only (G-08: zero optional booleans).
defineProps<{
  isRevoked: boolean
  publicLinkActive: boolean
  tokenShort: string
  waitingReason: string
  capabilityLabel: string
  verifier: CapstonePublicVerifierProjection | null
}>()
</script>

<template>
  <section aria-label="Public verification sheet preview" data-testid="capstone-public-verifier-sheet" class="flex flex-col gap-3">
    <template v-if="isRevoked">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <span class="font-inter text-xs font-medium text-muted-foreground">External verifier view · {{ tokenShort }}</span>
        <span class="inline-flex items-center gap-1.5 rounded-sm border border-border bg-card px-2 py-0.5 font-inter text-xs font-medium text-foreground">
          <span class="size-[7px] shrink-0 rounded-full bg-destructive" aria-hidden="true" /><span>Fail-closed · Unavailable</span>
        </span>
      </div>
      <div role="alert" data-testid="capstone-verifier-revoked-alert" class="flex items-start gap-2.5 rounded-xl border border-destructive bg-destructive/10 px-3.5 py-3">
        <ShieldAlert class="mt-0.5 size-[18px] shrink-0 text-destructive" aria-hidden="true" />
        <div class="flex min-w-0 flex-1 flex-col gap-1">
          <span class="text-sm font-medium text-foreground">Verification record unavailable (revoked or withdrawn)</span>
          <span class="text-sm leading-relaxed text-foreground break-words">
            This competence link has been revoked by the owner or suspended due to a backing source rights withdrawal. Budds fails closed and serves no capability claim, repository metadata, or source excerpt.
          </span>
        </div>
      </div>
      <dl class="flex flex-col divide-y divide-border">
        <div class="flex flex-wrap items-baseline justify-between gap-2 py-2"><dt class="font-inter text-xs font-medium text-muted-foreground">Public link status</dt><dd class="text-[13.5px] font-medium text-foreground">Revoked / Withdrawn · Fail-closed</dd></div>
        <div class="flex flex-wrap items-baseline justify-between gap-2 py-2"><dt class="font-inter text-xs font-medium text-muted-foreground">Disclosed personal data</dt><dd class="text-[13.5px] font-medium text-foreground">None (zero PII, email, or repo contents)</dd></div>
        <div class="flex flex-wrap items-baseline justify-between gap-2 py-2"><dt class="font-inter text-xs font-medium text-muted-foreground">Disclosed assessment data</dt><dd class="text-[13.5px] font-medium text-foreground">None (zero rubrics, prompts, or private sources)</dd></div>
      </dl>
    </template>

    <template v-else-if="publicLinkActive && verifier?.verified">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <span class="font-inter text-xs font-medium text-muted-foreground">External verifier view · Read-only public sheet</span>
        <span class="inline-flex items-center gap-1.5 rounded-sm border border-border bg-card px-2 py-0.5 font-inter text-xs font-medium text-foreground">
          <span class="size-[7px] shrink-0 rounded-full bg-green-700 dark:bg-green-400" aria-hidden="true" /><span>Verified · Active</span>
        </span>
      </div>
      <div role="status" class="flex items-start gap-2.5 rounded-xl border border-green-700/40 bg-green-700/[0.07] px-3.5 py-3 dark:border-green-400/40 dark:bg-green-400/[0.08]">
        <ShieldCheck class="mt-0.5 size-[18px] shrink-0 text-green-700 dark:text-green-400" aria-hidden="true" />
        <div class="flex min-w-0 flex-1 flex-col gap-0.5">
          <span data-testid="capstone-verifier-label" class="font-dm-sans text-[15px] font-semibold leading-snug text-foreground break-words">{{ verifier.capabilityLabel }}</span>
          <span class="font-inter text-xs font-medium text-foreground">Cryptographically anchored by Budds Learn · Verified live against canonical rights status</span>
        </div>
      </div>
      <dl class="flex flex-col divide-y divide-border">
        <div class="flex flex-col gap-0.5 py-2"><dt class="font-inter text-xs font-medium text-muted-foreground">Milestone</dt><dd class="text-[13.5px] font-medium text-foreground break-words">{{ verifier.milestoneTitle }}</dd></div>
        <div class="flex flex-col gap-0.5 py-2"><dt class="font-inter text-xs font-medium text-muted-foreground">Verification basis</dt><dd class="text-[13.5px] font-medium text-foreground break-words">{{ verifier.verificationBasis }}</dd></div>
        <div class="flex flex-wrap items-baseline justify-between gap-2 py-2"><dt class="font-inter text-xs font-medium text-muted-foreground">Issued &amp; valid through</dt><dd class="text-left text-[13.5px] font-medium text-foreground tabular-nums sm:text-right">{{ formatCapstoneUtcDate(verifier.issuedAt) }} — {{ formatCapstoneUtcDate(verifier.expiresAt) }}</dd></div>
        <div class="flex flex-col gap-0.5 py-2"><dt class="font-inter text-xs font-medium text-muted-foreground">Cryptographic commitment</dt><dd class="font-mono text-[12.5px] text-foreground break-words [overflow-wrap:anywhere]">sha256:{{ verifier.evidenceCommitmentDigest }}</dd></div>
        <div class="flex flex-col gap-0.5 py-2"><dt class="font-inter text-xs font-medium text-muted-foreground">Opaque verification URL</dt><dd class="font-mono text-[12.5px] text-foreground break-words [overflow-wrap:anywhere]">{{ verifier.opaqueUrl }}</dd></div>
      </dl>
      <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div class="flex flex-col gap-1.5 rounded-lg border border-border bg-background p-3">
          <span class="font-inter text-xs font-medium text-foreground">Shown to verifiers</span>
          <div v-for="item in CAPSTONE_VERIFIER_EXPOSED_FIELDS" :key="item" class="flex items-start gap-2 text-[13px] leading-snug text-foreground">
            <Check class="mt-0.5 size-3.5 shrink-0 text-green-700 dark:text-green-400" aria-hidden="true" /><span class="break-words">{{ item }}</span>
          </div>
        </div>
        <div class="flex flex-col gap-1.5 rounded-lg border border-border bg-background p-3">
          <span class="font-inter text-xs font-medium text-foreground">Strictly withheld</span>
          <div v-for="item in CAPSTONE_VERIFIER_WITHHELD_FIELDS" :key="item" class="flex items-start gap-2 text-[13px] leading-snug text-foreground">
            <EyeOff class="mt-0.5 size-3.5 shrink-0 text-primary" aria-hidden="true" /><span class="break-words">{{ item }}</span>
          </div>
        </div>
      </div>
    </template>

    <template v-else>
      <div class="flex flex-wrap items-center justify-between gap-2">
        <span class="font-inter text-xs font-medium text-muted-foreground">External verifier view preview</span>
        <span class="inline-flex items-center gap-1.5 rounded-sm border border-border bg-background px-2 py-0.5 font-inter text-xs font-medium text-muted-foreground">
          <span class="size-[7px] shrink-0 rounded-full bg-[var(--learn-attention)]" aria-hidden="true" /><span>Not publicly issued</span>
        </span>
      </div>
      <div role="status" class="flex items-start gap-2.5 rounded-xl border border-[var(--learn-attention)] bg-source-highlight px-3.5 py-3">
        <EyeOff class="mt-0.5 size-4 shrink-0 text-[var(--learn-attention)]" aria-hidden="true" />
        <div class="flex min-w-0 flex-1 flex-col gap-0.5">
          <span class="text-sm font-medium text-foreground">No active public link at this URL</span>
          <span class="font-inter text-xs font-medium leading-relaxed text-foreground break-words">{{ waitingReason }}</span>
        </div>
      </div>
      <dl class="flex flex-col divide-y divide-border">
        <div class="flex flex-col gap-0.5 py-2"><dt class="font-inter text-xs font-medium text-muted-foreground">Server-approved label (when awarded)</dt><dd class="text-[13.5px] font-medium text-foreground break-words">{{ capabilityLabel }}</dd></div>
        <div class="flex flex-col gap-0.5 py-2"><dt class="font-inter text-xs font-medium text-muted-foreground">Privacy guarantee</dt><dd class="text-[13.5px] font-medium text-foreground">Zero PII, email, repo code, private sources, or rubrics</dd></div>
      </dl>
    </template>
  </section>
</template>
