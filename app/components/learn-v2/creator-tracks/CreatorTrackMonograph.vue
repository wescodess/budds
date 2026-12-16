<script setup lang="ts">
import { computed, nextTick, ref, useId, watch } from 'vue'
import { AlertTriangle, CheckCircle2, Compass, GitFork, LoaderCircle, Pencil, Plus, RefreshCw, ShieldAlert, ShieldCheck } from '@lucide/vue'
import type { CanonicalWithdrawalAuthority, CreatorTrackPurchaseEntitlement } from '#shared/learn-m5-creator-tracks'
import {
  useLearnM5CreatorTracks, type CreatorTrackEnrollEvent, type CreatorTrackForkEvent,
  type CreatorTrackIdentity, type CreatorTrackLiveSyncState, type CreatorTrackMode, type CreatorTrackPublishEvent,
} from '~/composables/useLearnM5CreatorTracks'
import CreatorTrackDirectoryPane from './CreatorTrackDirectoryPane.vue'
import CreatorTrackDraftPublishPane from './CreatorTrackDraftPublishPane.vue'

// All boolean props are strictly required (G-08: zero optional boolean props coercing undefined -> false).
const props = defineProps<{
  enabled: boolean; checkingAccess: boolean; openTrackSchemaEnabled: boolean; trackForkAndPublishEnabled: boolean; paidCreatorCommerceEnabled: boolean
  publishedRevisions?: readonly unknown[] | null; draft?: unknown
  withdrawalAuthority?: CanonicalWithdrawalAuthority | null; withdrawnCanonicalUrls?: ReadonlySet<string> | ReadonlyArray<string> | null
  enrolledTrackIds?: readonly string[] | null; purchaseEntitlements?: Readonly<Record<string, CreatorTrackPurchaseEntitlement | null | undefined>> | null
  creatorIdentity?: CreatorTrackIdentity | null; initialMode?: CreatorTrackMode; nowMs?: number; liveSync?: CreatorTrackLiveSyncState | null
}>()

const emit = defineEmits<{
  'mode-change': [mode: CreatorTrackMode]; 'enroll': [payload: CreatorTrackEnrollEvent]; 'fork': [payload: CreatorTrackForkEvent]
  'publish': [payload: CreatorTrackPublishEvent]; 'replace-withdrawn': [payload: { readonly epoch: number }]
}>()

const baseId = useId()
const rootRef = ref<HTMLElement | null>(null); const mainHeadingRef = ref<HTMLHeadingElement | null>(null)
const suppressedHeadingRef = ref<HTMLHeadingElement | null>(null); const unavailableHeadingRef = ref<HTMLHeadingElement | null>(null)
const emptyHeadingRef = ref<HTMLHeadingElement | null>(null); const checkingBannerRef = ref<HTMLElement | null>(null)

const controller = useLearnM5CreatorTracks({
  enabled: () => props.enabled, checkingAccess: () => props.checkingAccess,
  capabilities: () => ({ openTrackSchema: props.openTrackSchemaEnabled, trackForkAndPublish: props.trackForkAndPublishEnabled, paidCreatorCommerce: props.paidCreatorCommerceEnabled }),
  publishedRevisions: () => props.publishedRevisions, draft: () => props.draft,
  withdrawalAuthority: () => props.withdrawalAuthority, withdrawnCanonicalUrls: () => props.withdrawnCanonicalUrls,
  enrolledTrackIds: () => props.enrolledTrackIds, purchaseEntitlements: () => props.purchaseEntitlements,
  creatorIdentity: () => props.creatorIdentity, initialMode: props.initialMode, nowMs: () => props.nowMs, liveSync: () => props.liveSync,
  onModeChange: mode => emit('mode-change', mode), onEnroll: payload => emit('enroll', payload),
  onFork: payload => emit('fork', payload), onPublish: payload => emit('publish', payload), onReplaceWithdrawn: payload => emit('replace-withdrawn', payload),
})

const ring = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--learn-focus-ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-background'
const modes = Object.freeze([{ id: 'catalog' as const, label: 'Open Directory' }, { id: 'authoring' as const, label: 'Private Draft' }, { id: 'publish_review' as const, label: 'Publish Check' }])
const emptyForkDisabled = computed(() => controller.gatedActionsDisabled.value || controller.projectedCatalog.value.length === 0)
const emptyBlankDisabled = computed(() => controller.gatedActionsDisabled.value || !controller.canForkAndPublish.value)

// Focus retention across lifecycle, checkingAccess, and live withdrawal transitions (G-08, flush: 'pre' captures focus before buttons disable/unmount).
watch(
  () => [controller.lifecycle.value, controller.isCheckingAccess.value] as const,
  async ([nextState, nextChecking], [prevState, prevChecking]) => {
    if (typeof document === 'undefined' || (nextState === prevState && nextChecking === prevChecking)) return
    const root = rootRef.value; const active = document.activeElement
    if (!root || !active || !root.contains(active) || active === document.body) return
    const capturedEpoch = controller.controllerEpoch.value
    await nextTick()
    if (controller.controllerEpoch.value !== capturedEpoch) return
    const current = document.activeElement as HTMLElement | null
    const dropped = !current || current === document.body || !root.contains(current) || ('disabled' in current && Boolean((current as HTMLButtonElement).disabled))
    if (nextState === 'withdrawn_suppressed') suppressedHeadingRef.value?.focus()
    else if (nextState === 'unavailable') unavailableHeadingRef.value?.focus()
    else if (dropped && nextChecking) (checkingBannerRef.value ?? mainHeadingRef.value)?.focus()
    else if (dropped && nextState === 'empty') (emptyHeadingRef.value ?? mainHeadingRef.value)?.focus()
    else if (dropped) mainHeadingRef.value?.focus()
  },
  { flush: 'pre' },
)

defineExpose({ controller })
</script>

<template>
  <div v-if="controller.isEnabled.value" ref="rootRef" data-testid="creator-track-monograph" :data-lifecycle="controller.lifecycle.value" :data-mode="controller.activeMode.value" :data-epoch="controller.controllerEpoch.value" class="w-full">
    <div role="status" aria-live="polite" aria-atomic="true" data-tone="neutral" data-testid="creator-track-live-region" class="sr-only">{{ controller.liveAnnouncement.value }}</div>

    <header class="mx-auto flex w-full max-w-[780px] flex-wrap items-center justify-between gap-x-4 gap-y-2 px-3.5 pb-2 pt-5 sm:px-6">
      <div class="inline-flex min-w-0 items-center gap-2 font-inter text-[12.5px] font-medium text-muted-foreground">
        <span class="size-2 shrink-0 rounded-full bg-primary" aria-hidden="true" /><span class="shrink-0">Budds</span><span aria-hidden="true">/</span>
        <span class="truncate text-foreground">Open Tracks &amp; Publishing Studio</span>
      </div>
      <span class="font-inter text-xs font-medium tabular-nums text-muted-foreground">Schema: budds.track.v1</span>
    </header>

    <div class="mx-auto flex min-h-[760px] w-full max-w-[780px] flex-col gap-[18px] px-3.5 pb-16 pt-2.5 sm:px-6">
      <div class="flex flex-col gap-2">
        <h1 ref="mainHeadingRef" tabindex="-1" data-testid="creator-track-heading" :class="`font-dm-sans text-2xl font-bold leading-tight tracking-tight text-foreground break-words ${ring}`">Open Track Monograph &amp; Publishing Folio</h1>
        <p class="max-w-[64ch] text-sm leading-relaxed text-muted-foreground">Browse free, OER-attributed learning tracks, fork into a private draft, and verify Standard #20 isolation before publishing an immutable revision.</p>
      </div>

      <nav v-if="controller.lifecycle.value !== 'unavailable'" aria-label="Track studio mode" data-testid="creator-track-mode-rail" class="grid grid-cols-1 gap-1.5 rounded-2xl border border-border bg-card p-1 sm:grid-cols-3">
        <button v-for="m in modes" :key="m.id" type="button" :data-testid="`creator-track-mode-${m.id}`" :aria-pressed="controller.activeMode.value === m.id" :class="`inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border px-3 py-2 font-dm-sans text-[13.5px] transition-colors ${controller.activeMode.value === m.id ? 'border-primary bg-background font-semibold text-foreground' : 'border-transparent font-medium text-muted-foreground hover:bg-secondary/60 hover:text-foreground'} ${ring}`" @click="controller.setMode(m.id)">
          <Compass v-if="m.id === 'catalog'" class="size-4 shrink-0" aria-hidden="true" />
          <Pencil v-else-if="m.id === 'authoring'" class="size-4 shrink-0" aria-hidden="true" />
          <ShieldCheck v-else class="size-4 shrink-0" aria-hidden="true" />
          <span>{{ m.label }}</span>
        </button>
      </nav>

      <section v-if="controller.isCheckingAccess.value && controller.lifecycle.value !== 'unavailable'" ref="checkingBannerRef" tabindex="-1" role="status" aria-live="polite" data-testid="creator-track-checking-access-banner" :class="`flex items-start gap-3 rounded-xl border border-border border-l-[3px] border-l-[var(--learn-attention)] bg-card p-4 ${ring}`">
        <LoaderCircle class="mt-0.5 size-4 shrink-0 text-[var(--learn-focus-ring)] dark:text-[var(--learn-attention)] motion-safe:animate-spin" aria-hidden="true" />
        <div class="min-w-0">
          <p class="text-sm font-semibold text-foreground">Checking track permissions</p>
          <p class="mt-0.5 text-[13px] text-muted-foreground">Confirming enrollment, fork, and publishing access with the server. Gated actions stay disabled until access resolves.</p>
        </div>
      </section>

      <div v-if="controller.statusMessage.value && !controller.isWithdrawn.value && controller.lifecycle.value !== 'unavailable'" role="status" aria-live="polite" data-testid="creator-track-status-banner" class="flex items-start gap-2.5 rounded-xl border border-border border-l-[3px] border-l-[var(--learn-success)] bg-card p-3.5">
        <CheckCircle2 class="mt-0.5 size-4 shrink-0 text-green-700 dark:text-green-400" aria-hidden="true" />
        <p class="text-sm font-semibold text-foreground break-words">{{ controller.statusMessage.value }}</p>
      </div>

      <div v-if="controller.actionError.value && !controller.isWithdrawn.value && controller.lifecycle.value !== 'unavailable'" role="alert" data-testid="creator-track-action-error" class="flex items-start gap-2.5 rounded-xl border border-border border-l-[3px] border-l-destructive bg-card p-3.5">
        <AlertTriangle class="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden="true" />
        <p class="text-sm font-semibold text-foreground break-words">{{ controller.actionError.value }}</p>
      </div>

      <section v-if="controller.lifecycle.value === 'unavailable'" role="alert" :aria-labelledby="`${baseId}-unavail`" data-testid="creator-track-unavailable-panel" :data-reason="controller.unavailableReason.value ?? 'invalid_envelope'" class="flex flex-col gap-3 rounded-xl border border-border border-l-[3px] border-l-destructive bg-card p-5 sm:p-6">
        <div class="flex items-start gap-3">
          <AlertTriangle class="mt-0.5 size-5 shrink-0 text-destructive" aria-hidden="true" />
          <h2 :id="`${baseId}-unavail`" ref="unavailableHeadingRef" tabindex="-1" :class="`font-dm-sans text-lg font-semibold leading-snug text-foreground ${ring}`">
            {{ controller.unavailableReason.value === 'withdrawal_authority_unavailable' ? 'Live rights-withdrawal authority unavailable' : 'Track monograph withheld' }}
          </h2>
        </div>
        <p class="text-sm leading-relaxed text-foreground break-words">{{ controller.unavailableMessage.value }}</p>
      </section>

      <section v-else-if="controller.lifecycle.value === 'withdrawn_suppressed'" role="alert" :aria-labelledby="`${baseId}-suppressed`" data-testid="creator-track-withdrawn-panel" class="flex flex-col gap-4 rounded-xl border border-border border-l-[3px] border-l-destructive bg-card p-5 sm:p-6">
        <div class="flex flex-wrap items-center gap-2">
          <span class="inline-flex items-center gap-1.5 rounded-lg border border-border bg-background px-2.5 py-1 font-inter text-xs font-medium text-foreground">
            <span class="size-[7px] shrink-0 rounded-full bg-destructive" aria-hidden="true" /><span>source_withdrawn_suppressed</span>
          </span>
          <span class="inline-flex items-center rounded-lg border border-border bg-background px-2.5 py-1 font-inter text-xs font-medium text-muted-foreground">
            Distribution paused · {{ controller.withdrawnSourceCount.value }} withdrawn {{ controller.withdrawnSourceCount.value === 1 ? 'source' : 'sources' }}{{ controller.inheritedWithdrawalTriggered.value ? ' · Upstream fork cascade' : '' }}
          </span>
        </div>
        <div class="flex items-start gap-3">
          <ShieldAlert class="mt-0.5 size-5 shrink-0 text-destructive" aria-hidden="true" />
          <h2 :id="`${baseId}-suppressed`" ref="suppressedHeadingRef" tabindex="-1" data-testid="creator-track-suppression-title" :class="`font-dm-sans text-lg font-semibold leading-snug text-foreground break-words ${ring}`">{{ controller.suppressionTitle.value }}</h2>
        </div>
        <p data-testid="creator-track-suppression-notice" class="text-sm leading-relaxed text-foreground break-words">{{ controller.suppressionNotice.value }}</p>
        <div class="flex flex-col gap-1.5 rounded-lg border border-dashed border-input bg-background p-3.5">
          <p class="font-inter text-xs font-medium text-foreground">Withdrawn upstream reference · Redacted</p>
          <p class="font-inter text-xs font-medium text-muted-foreground">Source title, summary, manifest, canonical URL, domain, and derived lineage text have been scrubbed fail-closed pending canonical rights review.</p>
        </div>
        <p class="font-inter text-xs font-medium text-foreground">Open a clean private draft to attach a verified CC-BY-4.0, CC0-1.0, or Public-Domain replacement source before publishing a new immutable revision.</p>
        <div class="flex flex-wrap items-center gap-2.5">
          <button type="button" data-testid="creator-track-replace-cta" :disabled="controller.replaceDisabled.value" :aria-disabled="controller.replaceDisabled.value ? 'true' : undefined" :class="`inline-flex min-h-11 items-center gap-2 rounded-xl bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50 ${ring}`" @click="controller.openReplacementDraft()">
            <RefreshCw class="size-4 shrink-0" aria-hidden="true" /><span>Open Private Draft to Replace Source</span>
          </button>
          <button v-if="controller.projectedCatalog.value.length > 0" type="button" data-testid="creator-track-browse-verified-cta" :class="`inline-flex min-h-11 items-center rounded-xl border border-input bg-background px-4 py-2 text-[13.5px] font-medium text-foreground hover:border-primary hover:bg-secondary ${ring}`" @click="controller.browseVerifiedTracks()">Browse Verified Tracks</button>
          <button type="button" data-testid="creator-track-enroll-paused" disabled aria-disabled="true" class="inline-flex min-h-11 cursor-not-allowed items-center rounded-xl border border-input bg-background px-4 py-2 text-[13.5px] font-medium text-foreground opacity-50">Enroll (Paused)</button>
        </div>
      </section>

      <section v-else-if="controller.lifecycle.value === 'empty'" data-testid="creator-track-empty-panel" class="flex flex-col overflow-hidden rounded-2xl border border-border bg-card">
        <div class="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-3 sm:px-5">
          <span class="font-inter text-xs font-medium text-foreground">{{ controller.activeMode.value === 'catalog' ? 'Open Track Directory · No published tracks yet' : 'Creator Studio · No active private draft' }}</span>
          <span class="rounded-lg border border-border bg-background px-2.5 py-0.5 font-inter text-xs font-medium tabular-nums text-muted-foreground">{{ controller.projectedCatalog.value.length }} published {{ controller.projectedCatalog.value.length === 1 ? 'track' : 'tracks' }}</span>
        </div>
        <div class="flex flex-col items-start gap-3.5 px-5 py-8">
          <GitFork class="size-5 text-primary" aria-hidden="true" />
          <h2 ref="emptyHeadingRef" tabindex="-1" :class="`font-dm-sans text-lg font-semibold leading-snug text-foreground ${ring}`">Start a curriculum track from verified open sources</h2>
          <p class="max-w-[60ch] text-sm leading-relaxed text-muted-foreground">Fork any public budds.track.v1 curriculum to inherit its CC-BY-4.0 or CC0 attribution cleanly, or start a blank private draft. Private folders, personal notes, and Standard #20 assessment rubrics never leave your workspace.</p>
          <div class="flex flex-wrap items-center gap-2.5 pt-1">
            <button type="button" data-testid="creator-track-empty-fork-cta" :disabled="emptyForkDisabled" :aria-disabled="emptyForkDisabled ? 'true' : undefined" :class="`inline-flex min-h-11 items-center gap-2 rounded-xl bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50 ${ring}`" @click="controller.setMode('catalog')">
              <Compass class="size-4 shrink-0" aria-hidden="true" /><span>Fork an Open Track</span>
            </button>
            <button type="button" data-testid="creator-track-empty-blank-cta" :disabled="emptyBlankDisabled" :aria-disabled="emptyBlankDisabled ? 'true' : undefined" :class="`inline-flex min-h-11 items-center gap-2 rounded-xl border border-input bg-background px-4 py-2 text-[13.5px] font-medium text-foreground hover:border-primary hover:bg-secondary disabled:cursor-not-allowed disabled:opacity-50 ${ring}`" @click="controller.startBlankDraft()">
              <Plus class="size-4 shrink-0" aria-hidden="true" /><span>Start Blank OER Draft</span>
            </button>
          </div>
        </div>
      </section>

      <CreatorTrackDirectoryPane
        v-else-if="controller.activeMode.value === 'catalog' && controller.activeTrack.value"
        :checking-access="controller.isCheckingAccess.value" :enroll-disabled="controller.enrollDisabled.value"
        :fork-disabled="controller.forkDisabled.value" :is-enrolled="controller.isSelectedTrackEnrolled.value"
        :tracks="controller.filteredCatalog.value" :active-track="controller.activeTrack.value"
        :enrollment="controller.activeEnrollment.value" :available-disciplines="controller.availableDisciplines.value"
        :discipline-filter="controller.disciplineFilter.value"
        @filter-discipline="controller.setDisciplineFilter($event)" @select-track="controller.selectTrack($event)"
        @enroll="controller.enrollSelectedTrack()" @fork="controller.forkSelectedTrack()"
      />

      <CreatorTrackDraftPublishPane
        v-else-if="(controller.activeMode.value === 'authoring' || controller.activeMode.value === 'publish_review') && controller.workingDraft.value"
        :mode="controller.activeMode.value" :checking-access="controller.isCheckingAccess.value"
        :can-edit="controller.canForkAndPublish.value" :publish-disabled="controller.publishDisabled.value"
        :show-json-preview="controller.showJsonPreview.value" :draft="controller.workingDraft.value"
        :rights="controller.draftRights.value" :standard20-violations="controller.draftStandard20Violations.value"
        :schema-issues="controller.draftSchemaIssues.value" :allowlisted-payload-json="controller.allowlistedPayloadJson.value" :json-preview-unavailable-reason="controller.jsonPreviewUnavailableReason.value"
        :next-revision-number="controller.nextRevisionNumber.value" :published-success-revision="controller.publishedSuccessRevision.value"
        @update-field="controller.updateDraftField($event)" @remove-held-out="controller.removeHeldOutSources()"
        @toggle-json="controller.toggleJsonPreview()" @go-catalog="controller.setMode('catalog')"
        @go-authoring="controller.setMode('authoring')" @go-publish-review="controller.setMode('publish_review')"
        @publish="controller.publishWorkingDraft()"
      />
    </div>
  </div>
</template>
