<script setup lang="ts">
import { computed, useId } from 'vue'
import { AlertTriangle, Check, CheckCircle2, ChevronDown, FileCode, GitFork, Lock, Send, ShieldCheck } from '@lucide/vue'
import type { CreatorTrackDraft, CreatorTrackRightsVerificationResult, CreatorTrackStandard20Violation } from '#shared/learn-m5-creator-tracks'
import { CREATOR_TRACK_BOUNDARY_EXCLUDED, CREATOR_TRACK_BOUNDARY_INCLUDED, type CreatorTrackDraftPatch } from '~/composables/useLearnM5CreatorTracks'

// All boolean props are strictly required (G-08).
const props = defineProps<{
  mode: 'authoring' | 'publish_review'; checkingAccess: boolean; canEdit: boolean; publishDisabled: boolean; showJsonPreview: boolean
  draft: CreatorTrackDraft; rights: CreatorTrackRightsVerificationResult | null
  standard20Violations: readonly CreatorTrackStandard20Violation[]; schemaIssues: readonly string[]
  allowlistedPayloadJson: string; jsonPreviewUnavailableReason: string | null; nextRevisionNumber: number; publishedSuccessRevision: number | null
}>()

const emit = defineEmits<{
  'update-field': [patch: CreatorTrackDraftPatch]; 'remove-held-out': []; 'toggle-json': []
  'go-catalog': []; 'go-authoring': []; 'go-publish-review': []; 'publish': []
}>()

const idBase = useId()
const ring = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--learn-focus-ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-background'
const inputCls = `min-h-11 w-full rounded-xl border border-input bg-background px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground disabled:cursor-not-allowed disabled:opacity-55 ${ring}`
const boundaryCols = [
  { key: 'included', title: 'Included in public budds.track.v1 JSON', items: CREATOR_TRACK_BOUNDARY_INCLUDED, ok: true },
  { key: 'excluded', title: 'Physically excluded from publication', items: CREATOR_TRACK_BOUNDARY_EXCLUDED, ok: false },
] as const

const heldOutCount = computed(() => props.rights?.heldOutSourceAliases.length ?? 0)
const admittedCount = computed(() => props.rights?.admittedT0SourceAliases.length ?? 0)
const primarySourceUrl = computed(() => props.draft.manifest.sources[0]?.canonicalUrl ?? '')
const canStripHeldOut = computed(() => props.canEdit && !props.checkingAccess && heldOutCount.value > 0 && admittedCount.value > 0)
const reviewCtaDisabled = computed(() => props.checkingAccess || !props.canEdit)

const cadenceFields = computed(() => [
  { key: 'estimatedWeeks' as const, testId: 'creator-track-draft-weeks', label: 'Estimated weeks', min: 1, max: 52, val: props.draft.manifest.cadence.estimatedWeeks },
  { key: 'weeklyMinutes' as const, testId: 'creator-track-draft-weekly', label: 'Weekly minutes', min: 15, max: 2400, val: props.draft.manifest.cadence.weeklyMinutes },
  { key: 'minimumDayMinutes' as const, testId: 'creator-track-draft-minday', label: 'Minimum Day (≥15m)', min: 15, max: 60, val: props.draft.manifest.cadence.minimumDayMinutes },
])

const deltaCells = computed(() => [
  { label: 'Immutable revision', value: props.draft.basePublishedRevisionNumber ? `v${props.draft.basePublishedRevisionNumber} → v${props.nextRevisionNumber}` : `Draft → v${props.nextRevisionNumber}` },
  { label: 'OER rights status', value: heldOutCount.value > 0 ? `${admittedCount.value} T0 verified · ${heldOutCount.value} held out` : `${admittedCount.value}/${props.draft.manifest.sources.length} T0 verified` },
  { label: 'Standard #20 isolation', value: props.standard20Violations.length === 0 ? '0 private files · 0 rubrics' : `${props.standard20Violations.length} violation(s) blocked` },
])

const publishGateBanner = computed(() => {
  if (props.standard20Violations.length > 0) return { role: 'alert', testId: 'creator-track-s20-alert', tone: 'error' as const, title: 'Learn Standard #20 structural isolation blocked publication', copy: `${props.standard20Violations[0]?.detail ?? ''} Remove private or assessment references in Private Draft before publishing.`, showStrip: false }
  if (heldOutCount.value > 0) return { role: 'alert', testId: 'creator-track-held-out-alert', tone: 'attention' as const, title: `${heldOutCount.value} candidate ${heldOutCount.value === 1 ? 'reference is' : 'references are'} held out of T0 verification`, copy: admittedCount.value > 0 ? 'Unverified references are excluded from T0 mastery authority. Remove held-out sources to publish a 100% verified revision.' : 'Unverified references are excluded from T0 mastery authority. Supply an authoritatively verified T0 source before publishing.', showStrip: admittedCount.value > 0 }
  if (props.schemaIssues.length > 0) return { role: 'alert', testId: 'creator-track-schema-alert', tone: 'error' as const, title: 'Draft schema check needs attention before publishing', copy: props.schemaIssues[0] ?? 'Draft manifest did not satisfy budds.track.v1 constraints.', showStrip: false }
  if (!props.allowlistedPayloadJson && props.jsonPreviewUnavailableReason) return { role: 'alert', testId: 'creator-track-preview-unavailable-alert', tone: 'attention' as const, title: 'Draft is not yet ready for immutable publication', copy: props.jsonPreviewUnavailableReason, showStrip: false }
  return { role: 'status', testId: 'creator-track-verified-banner', tone: 'success' as const, title: `All attached sources verified for T0 OER publication (${admittedCount.value}/${props.draft.manifest.sources.length})`, copy: 'Approved OER licenses, canonical digests, and Standard #20 isolation are confirmed.', showStrip: false }
})

const onText = (field: 'title' | 'summary' | 'sourceUrl', e: Event) => emit('update-field', { [field]: (e.target as HTMLInputElement | HTMLTextAreaElement).value })
const onNum = (field: 'estimatedWeeks' | 'weeklyMinutes' | 'minimumDayMinutes', e: Event) => emit('update-field', { [field]: Number((e.target as HTMLInputElement).value) })
</script>

<template>
  <div :data-testid="mode === 'authoring' ? 'creator-track-authoring-frame' : 'creator-track-publish-frame'" class="flex flex-col overflow-hidden rounded-2xl border border-border bg-card">
    <div class="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-3 sm:px-5">
      <div class="flex flex-wrap items-center gap-2">
        <span class="inline-flex items-center gap-1.5 rounded-lg border border-primary bg-source-highlight px-2.5 py-1 font-inter text-xs font-medium text-foreground">
          <span class="size-[7px] shrink-0 rounded-full bg-primary" aria-hidden="true" />
          <span>{{ mode === 'authoring' ? `Private draft · rev ${nextRevisionNumber} (unpublished)` : `Pre-Publish Verification · v${nextRevisionNumber}` }}</span>
        </span>
        <span v-if="mode === 'authoring'" class="inline-flex items-center gap-1.5 rounded-lg border border-border bg-background px-2.5 py-1 font-inter text-xs font-medium text-muted-foreground">
          <span class="size-[7px] shrink-0 rounded-full bg-muted-foreground" aria-hidden="true" /><span>{{ draft.basePublishedRevisionNumber ? `Published: v${draft.basePublishedRevisionNumber} · Immutable` : 'Not yet published' }}</span>
        </span>
        <span v-else class="inline-flex items-center gap-1.5 rounded-lg border border-border bg-background px-2.5 py-1 font-inter text-xs font-medium text-foreground">
          <span :class="`size-[7px] shrink-0 rounded-full ${standard20Violations.length === 0 ? 'bg-green-700 dark:bg-green-400' : 'bg-destructive'}`" aria-hidden="true" />
          <span>{{ standard20Violations.length === 0 ? 'Standard #20 Clean' : `Standard #20 Blocked (${standard20Violations.length})` }}</span>
        </span>
      </div>
      <span class="font-inter text-xs font-medium text-muted-foreground">{{ mode === 'authoring' ? 'Edits stay private until published' : 'Immutable snapshot target: budds.track.v1' }}</span>
    </div>

    <div class="flex flex-col gap-4 p-4 sm:p-5">
      <template v-if="mode === 'authoring'">
        <div role="status" class="flex items-start gap-2.5 rounded-lg border border-border border-l-[3px] border-l-[var(--learn-success)] bg-background p-3.5">
          <ShieldCheck class="mt-0.5 size-4 shrink-0 text-green-700 dark:text-green-400" aria-hidden="true" />
          <div class="min-w-0">
            <p class="text-sm font-semibold text-foreground">Private draft separated from immutable published revisions</p>
            <p class="mt-0.5 text-[13px] text-muted-foreground break-words">Enrolled learners on {{ draft.basePublishedRevisionNumber ? `v${draft.basePublishedRevisionNumber}` : 'prior revisions' }} stay unaffected while you edit. Publishing creates immutable revision v{{ nextRevisionNumber }}.</p>
          </div>
        </div>

        <div v-if="draft.forkLineage" class="flex items-start gap-2.5 rounded-lg border border-border bg-background p-3">
          <GitFork class="mt-0.5 size-4 shrink-0 text-primary" aria-hidden="true" />
          <div class="min-w-0">
            <p class="font-inter text-xs font-medium text-foreground">Inherited upstream fork attribution locked</p>
            <p class="font-inter text-xs font-medium text-muted-foreground break-words [overflow-wrap:anywhere]">Forked from {{ draft.forkLineage.parentTrackId }} · v{{ draft.forkLineage.parentRevisionNumber }} ({{ draft.forkLineage.licenseId }}). Upstream provenance cannot be stripped on publish.</p>
          </div>
        </div>

        <section aria-labelledby="draft-identity-heading" class="flex flex-col gap-3">
          <h2 id="draft-identity-heading" class="font-dm-sans text-lg font-semibold text-foreground">Track identity &amp; cadence</h2>
          <div class="flex flex-col gap-1.5">
            <label :for="`${idBase}-title`" class="font-inter text-xs font-medium text-foreground">Track title</label>
            <input :id="`${idBase}-title`" data-testid="creator-track-draft-title" type="text" :value="draft.manifest.title" :disabled="checkingAccess || !canEdit" :class="inputCls" @input="onText('title', $event)">
          </div>
          <div class="flex flex-col gap-1.5">
            <label :for="`${idBase}-summary`" class="font-inter text-xs font-medium text-foreground">Public summary (included in budds.track.v1)</label>
            <textarea :id="`${idBase}-summary`" data-testid="creator-track-draft-summary" rows="3" :value="draft.manifest.summary" :disabled="checkingAccess || !canEdit" :class="inputCls" @input="onText('summary', $event)" />
          </div>
          <div class="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div v-for="f in cadenceFields" :key="f.key" class="flex flex-col gap-1.5">
              <label :for="`${idBase}-${f.key}`" class="font-inter text-xs font-medium text-foreground">{{ f.label }}</label>
              <input :id="`${idBase}-${f.key}`" :data-testid="f.testId" type="number" :min="f.min" :max="f.max" :value="f.val" :disabled="checkingAccess || !canEdit" :class="`${inputCls} tabular-nums`" @input="onNum(f.key, $event)">
            </div>
          </div>
          <div class="flex flex-col gap-1.5">
            <label :for="`${idBase}-source-url`" class="font-inter text-xs font-medium text-foreground">Primary T0 OER source canonical URL</label>
            <input :id="`${idBase}-source-url`" data-testid="creator-track-draft-source-url" type="url" :value="primarySourceUrl" :disabled="checkingAccess || !canEdit" :class="`${inputCls} font-mono text-[13px]`" @input="onText('sourceUrl', $event)">
          </div>
        </section>

        <section aria-labelledby="draft-sources-heading" class="flex flex-col gap-2.5 border-t border-border pt-4">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <h2 id="draft-sources-heading" class="font-dm-sans text-lg font-semibold text-foreground">OER sources &amp; rights verification</h2>
            <button v-if="heldOutCount > 0" type="button" data-testid="creator-track-remove-held-out" :disabled="!canStripHeldOut" :aria-disabled="!canStripHeldOut ? 'true' : undefined" :class="`inline-flex min-h-11 items-center rounded-xl border border-input bg-background px-3 py-1.5 font-inter text-xs font-medium text-foreground hover:border-primary hover:bg-secondary disabled:cursor-not-allowed disabled:opacity-50 ${ring}`" @click="emit('remove-held-out')">Remove unverified candidate</button>
          </div>
          <div v-for="src in draft.manifest.sources" :key="src.sourceAlias" :class="`flex flex-col gap-1 rounded-lg border border-border bg-background p-3.5 ${src.rightsVerificationStatus === 'unverified_hold' ? 'border-l-[3px] border-l-[var(--learn-attention)]' : ''}`">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <span class="font-dm-sans text-sm font-semibold text-foreground break-words [overflow-wrap:anywhere]">{{ src.title }}</span>
              <span class="inline-flex items-center gap-1.5 rounded-lg border border-border bg-card px-2 py-0.5 font-inter text-xs font-medium text-foreground">
                <span :class="`size-[7px] shrink-0 rounded-full ${src.rightsVerificationStatus === 'unverified_hold' ? 'bg-[var(--learn-attention)]' : 'bg-green-700 dark:bg-green-400'}`" aria-hidden="true" />
                <span>{{ src.rightsVerificationStatus === 'unverified_hold' ? 'Held out of T0 · Pending verification' : `T0 · Verified OER (${src.licenseId})` }}</span>
              </span>
            </div>
            <p class="font-inter text-xs font-medium text-muted-foreground break-words [overflow-wrap:anywhere]">{{ src.attribution }}</p>
          </div>
        </section>
      </template>

      <template v-else>
        <div v-if="publishedSuccessRevision !== null" role="status" data-testid="creator-track-published-banner" class="flex items-start gap-2.5 rounded-lg border border-border border-l-[3px] border-l-[var(--learn-success)] bg-background p-3.5">
          <CheckCircle2 class="mt-0.5 size-4 shrink-0 text-green-700 dark:text-green-400" aria-hidden="true" />
          <div class="min-w-0">
            <p class="text-sm font-semibold text-foreground">Immutable revision v{{ publishedSuccessRevision }} published to Open Track Directory</p>
            <p class="mt-0.5 text-[13px] text-muted-foreground">Available as a free public track under budds.track.v1. Your private draft stays isolated for future edits.</p>
          </div>
        </div>

        <div :role="publishGateBanner.role" :data-testid="publishGateBanner.testId" :class="`flex items-start gap-2.5 rounded-lg border border-border border-l-[3px] bg-background p-3.5 ${publishGateBanner.tone === 'error' ? 'border-l-destructive' : publishGateBanner.tone === 'attention' ? 'border-l-[var(--learn-attention)]' : 'border-l-[var(--learn-success)]'}`">
          <ShieldCheck v-if="publishGateBanner.tone === 'success'" class="mt-0.5 size-4 shrink-0 text-green-700 dark:text-green-400" aria-hidden="true" />
          <AlertTriangle v-else :class="`mt-0.5 size-4 shrink-0 ${publishGateBanner.tone === 'error' ? 'text-destructive' : 'text-[var(--learn-focus-ring)] dark:text-[var(--learn-attention)]'}`" aria-hidden="true" />
          <div class="min-w-0 flex-1">
            <p class="text-sm font-semibold text-foreground">{{ publishGateBanner.title }}</p>
            <p class="mt-0.5 text-[13px] text-muted-foreground break-words">{{ publishGateBanner.copy }}</p>
            <button v-if="publishGateBanner.showStrip" type="button" data-testid="creator-track-strip-held-out" :disabled="!canStripHeldOut" :aria-disabled="!canStripHeldOut ? 'true' : undefined" :class="`mt-2 inline-flex min-h-11 items-center rounded-xl border border-input bg-background px-3.5 py-1.5 font-inter text-xs font-medium text-foreground hover:border-primary hover:bg-secondary disabled:cursor-not-allowed disabled:opacity-50 ${ring}`" @click="emit('remove-held-out')">Remove unverified candidate</button>
          </div>
        </div>

        <div aria-label="Revision summary" class="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
          <div v-for="cell in deltaCells" :key="cell.label" class="flex flex-col gap-0.5 rounded-lg border border-border bg-background p-3">
            <span class="font-inter text-xs font-medium text-muted-foreground">{{ cell.label }}</span>
            <span class="font-inter text-xs font-medium tabular-nums text-foreground">{{ cell.value }}</span>
          </div>
        </div>
      </template>

      <component :is="mode === 'authoring' ? 'details' : 'section'" :aria-labelledby="mode === 'publish_review' ? 'pub-boundary-heading' : undefined" :class="mode === 'authoring' ? 'overflow-hidden rounded-lg border border-border bg-background' : 'flex flex-col gap-2.5'">
        <summary v-if="mode === 'authoring'" :class="`flex min-h-11 cursor-pointer list-none items-center justify-between gap-2 px-3.5 py-2.5 font-inter text-xs font-medium text-foreground hover:bg-secondary/50 ${ring}`">
          <span>Publication Boundary · Learn Standard #20 preview (what publishes vs. what stays private)</span>
          <ChevronDown class="size-4 shrink-0" aria-hidden="true" />
        </summary>
        <h2 v-else id="pub-boundary-heading" class="font-dm-sans text-lg font-semibold text-foreground">Publication Boundary &amp; Learn Standard #20 check</h2>
        <div :class="mode === 'authoring' ? 'grid grid-cols-1 gap-3 border-t border-border p-3.5 sm:grid-cols-2' : 'grid grid-cols-1 gap-3 sm:grid-cols-2'">
          <div v-for="col in boundaryCols" :key="col.key" :class="`flex flex-col gap-2 rounded-lg border border-border border-t-2 p-3.5 ${mode === 'authoring' ? 'bg-card' : 'bg-background'} ${col.ok ? 'border-t-[var(--learn-success)]' : 'border-t-destructive'}`">
            <p class="font-inter text-xs font-medium text-foreground">{{ col.title }}</p>
            <ul class="flex flex-col gap-1.5 text-[13px] text-foreground">
              <li v-for="item in col.items" :key="item" class="flex items-start gap-2 break-words">
                <CheckCircle2 v-if="col.ok" class="mt-0.5 size-4 shrink-0 text-green-700 dark:text-green-400" aria-hidden="true" />
                <Lock v-else class="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden="true" /><span>{{ item }}</span>
              </li>
            </ul>
          </div>
        </div>
      </component>

      <section v-if="mode === 'publish_review'" aria-labelledby="pub-json-heading" class="flex flex-col gap-2.5 border-t border-border pt-4">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <h2 id="pub-json-heading" class="font-dm-sans text-lg font-semibold text-foreground">Allowlisted budds.track.v1 payload</h2>
          <button type="button" data-testid="creator-track-toggle-json" :aria-expanded="showJsonPreview" :disabled="standard20Violations.length > 0 || !allowlistedPayloadJson" :aria-disabled="(standard20Violations.length > 0 || !allowlistedPayloadJson) ? 'true' : undefined" :class="`inline-flex min-h-11 items-center gap-1.5 rounded-xl border border-input bg-background px-3 py-1.5 font-inter text-xs font-medium text-foreground hover:border-primary hover:bg-secondary disabled:cursor-not-allowed disabled:opacity-50 ${ring}`" @click="emit('toggle-json')">
            <FileCode class="size-4 shrink-0" aria-hidden="true" /><span>{{ showJsonPreview ? 'Hide JSON manifest' : 'Inspect exact JSON manifest' }}</span>
          </button>
        </div>
        <pre v-if="showJsonPreview && allowlistedPayloadJson" data-testid="creator-track-json-preview" tabindex="0" role="region" aria-label="Exact budds.track.v1 published revision JSON" :class="`max-h-[340px] overflow-y-auto whitespace-pre-wrap break-words rounded-lg border border-border bg-background px-3.5 py-3.5 pb-4 font-mono text-xs leading-relaxed text-foreground [overflow-wrap:anywhere] ${ring}`">{{ allowlistedPayloadJson }}</pre>
        <p v-else-if="!allowlistedPayloadJson" data-testid="creator-track-json-unavailable" class="font-inter text-xs font-medium text-muted-foreground break-words">{{ jsonPreviewUnavailableReason ?? 'Exact JSON preview unavailable until the draft passes all pre-publish verification checks.' }}</p>
        <p v-else class="font-inter text-xs font-medium text-muted-foreground">Exact published revision JSON ready (budds.track.v1) · 0 private folder refs · 0 held-out rubric fields.</p>
      </section>
    </div>

    <div :data-testid="mode === 'authoring' ? 'creator-track-authoring-dock' : 'creator-track-publish-dock'" class="flex flex-wrap items-center justify-between gap-3 border-t border-border bg-background px-4 py-4 sm:px-5">
      <div class="min-w-0 flex-1">
        <p class="font-inter text-xs font-medium text-foreground">{{ mode === 'authoring' ? 'Private draft isolated · 0 private folders linked to export' : `Publishing freezes revision v${nextRevisionNumber} permanently` }}</p>
        <p v-if="mode === 'publish_review'" class="font-inter text-xs font-medium text-muted-foreground">Future edits always happen in a separate private draft.</p>
      </div>
      <div class="flex flex-wrap items-center gap-2.5">
        <template v-if="mode === 'authoring'">
          <button type="button" data-testid="creator-track-back-directory" :class="`inline-flex min-h-11 items-center rounded-xl border border-input bg-background px-4 py-2 text-[13.5px] font-medium text-foreground hover:border-primary hover:bg-secondary ${ring}`" @click="emit('go-catalog')">Back to Directory</button>
          <button type="button" data-testid="creator-track-review-publish-cta" :disabled="reviewCtaDisabled" :aria-disabled="reviewCtaDisabled ? 'true' : undefined" :class="`inline-flex min-h-11 items-center gap-2 rounded-xl bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50 ${ring}`" @click="emit('go-publish-review')">
            <ShieldCheck class="size-4 shrink-0" aria-hidden="true" /><span>Review Publication Boundary</span>
          </button>
        </template>
        <template v-else>
          <button type="button" data-testid="creator-track-edit-draft-cta" :class="`inline-flex min-h-11 items-center rounded-xl border border-input bg-background px-4 py-2 text-[13.5px] font-medium text-foreground hover:border-primary hover:bg-secondary ${ring}`" @click="emit('go-authoring')">Edit Private Draft</button>
          <button type="button" data-testid="creator-track-publish-cta" :disabled="publishDisabled" :aria-disabled="publishDisabled ? 'true' : undefined" :class="`inline-flex min-h-11 items-center gap-2 rounded-xl bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50 ${ring}`" @click="emit('publish')">
            <Check v-if="publishedSuccessRevision !== null" class="size-4 shrink-0" aria-hidden="true" /><Send v-else class="size-4 shrink-0" aria-hidden="true" />
            <span>{{ publishedSuccessRevision !== null ? `Published v${publishedSuccessRevision}` : 'Publish Immutable Revision' }}</span>
          </button>
        </template>
      </div>
    </div>
  </div>
</template>
