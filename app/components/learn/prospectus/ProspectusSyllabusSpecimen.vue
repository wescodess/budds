<script setup lang="ts">
import { computed } from 'vue'
import { AlertTriangle } from '@lucide/vue'
import {
  PROSPECTUS_AUTHORITY_PENDING_NOTICE,
  PROSPECTUS_AUTHORITY_UNAVAILABLE_NOTICE,
  PROSPECTUS_CADENCE_OPTIONS,
  PROSPECTUS_CITE_PILL,
  PROSPECTUS_FOCUS_RING,
  PROSPECTUS_MASTERY_LADDER_RUNGS,
  type ProspectusCadencePreset,
  type ProspectusTrackCardView,
  type ProspectusWithdrawalAuthorityStatus,
} from '~/utils/learn-m3-prospectus'

const props = withDefaults(defineProps<{
  track: ProspectusTrackCardView
  cadence: ProspectusCadencePreset
  hintIndex: number
  withdrawalAuthorityStatus?: ProspectusWithdrawalAuthorityStatus
}>(), {
  withdrawalAuthorityStatus: 'resolved',
})

const emit = defineEmits<{
  'update:cadence': [preset: ProspectusCadencePreset]
  'update:hintIndex': [index: number]
}>()

const activeCadenceOption = computed(
  () => PROSPECTUS_CADENCE_OPTIONS.find(option => option.id === props.cadence) ?? PROSPECTUS_CADENCE_OPTIONS[1]!,
)

const isSuppressed = computed(
  () => props.withdrawalAuthorityStatus !== 'resolved'
    || !props.track.specimen
    || props.track.preview.availability === 'source_withdrawn_suppressed',
)

const suppressionNoticeText = computed(() => {
  if (props.withdrawalAuthorityStatus === 'pending') {
    return PROSPECTUS_AUTHORITY_PENDING_NOTICE
  }
  if (props.withdrawalAuthorityStatus === 'unavailable') {
    return PROSPECTUS_AUTHORITY_UNAVAILABLE_NOTICE
  }
  return props.track.preview.suppressionNotice ?? 'This starter track is temporarily suppressed pending a source rights review.'
})

const safeHintIndex = computed(() => {
  const stepCount = props.track.specimen?.hintSteps.length ?? 0
  if (stepCount === 0) return 0
  if (!Number.isInteger(props.hintIndex) || props.hintIndex < 0) return 0
  return Math.min(props.hintIndex, stepCount - 1)
})

const activeHintStep = computed(
  () => props.track.specimen?.hintSteps[safeHintIndex.value] ?? props.track.specimen?.hintSteps[0] ?? null,
)
</script>

<template>
  <aside
    aria-label="Interactive syllabus specimen"
    data-testid="prospectus-syllabus-specimen"
    class="min-w-0 overflow-hidden rounded-xl border border-border bg-card"
  >
    <div class="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-3.5 sm:px-5">
      <div class="min-w-0 flex-1 basis-40">
        <p class="font-inter text-xs font-medium text-muted-foreground" data-testid="specimen-week-meta">
          <template v-if="withdrawalAuthorityStatus === 'resolved' && track.preview.cadence.estimatedWeeks > 0">
            Syllabus specimen · Week 1 of {{ track.preview.cadence.estimatedWeeks }}
          </template>
          <template v-else-if="withdrawalAuthorityStatus === 'pending'">
            Syllabus specimen · Verifying availability
          </template>
          <template v-else>
            Syllabus specimen · Verification paused
          </template>
        </p>
        <p class="break-words text-base font-semibold text-foreground" data-testid="specimen-track-title">
          {{ track.preview.title }}
        </p>
      </div>
      <span :class="PROSPECTUS_CITE_PILL" data-testid="specimen-license-badge">
        {{ track.licenseSummaryLine }}
      </span>
    </div>

    <div class="flex min-w-0 flex-col gap-3.5 px-4 py-4 sm:px-5">
      <div>
        <p class="mb-1.5 font-inter text-xs font-medium text-muted-foreground">
          Today’s session budget
        </p>
        <div
          role="group"
          aria-label="Session duration preview"
          class="flex flex-wrap gap-1.5"
        >
          <button
            v-for="option in PROSPECTUS_CADENCE_OPTIONS"
            :key="option.id"
            type="button"
            :data-testid="`specimen-cadence-${option.id}`"
            :aria-pressed="cadence === option.id"
            class="inline-flex min-h-11 items-center justify-center rounded-lg border px-3 py-1.5 font-inter text-xs font-medium transition-colors motion-reduce:transition-none"
            :class="[
              PROSPECTUS_FOCUS_RING,
              cadence === option.id
                ? 'border-primary bg-primary/10 text-foreground'
                : 'border-input bg-background text-muted-foreground hover:bg-secondary hover:text-foreground',
            ]"
            @click="emit('update:cadence', option.id)"
          >
            {{ option.label }}
          </button>
        </div>
        <p
          class="mt-1.5 font-inter text-xs font-medium text-muted-foreground"
          data-testid="specimen-cadence-note"
          aria-live="polite"
        >
          {{ activeCadenceOption.summaryNote }}
        </p>
      </div>

      <div
        v-if="withdrawalAuthorityStatus === 'pending'"
        role="status"
        data-testid="specimen-authority-notice"
        class="rounded-lg border border-border bg-background p-3.5"
      >
        <p class="break-words text-sm text-muted-foreground">
          {{ suppressionNoticeText }}
        </p>
      </div>

      <div
        v-else-if="withdrawalAuthorityStatus === 'unavailable'"
        role="alert"
        data-testid="specimen-authority-notice"
        class="flex items-start gap-2.5 rounded-lg border border-input border-l-[3px] border-l-[var(--learn-attention)] bg-background p-3.5"
      >
        <AlertTriangle class="mt-0.5 size-4 shrink-0 text-[var(--learn-attention)]" aria-hidden="true" />
        <p class="min-w-0 flex-1 break-words text-sm text-foreground">
          {{ suppressionNoticeText }}
        </p>
      </div>

      <div
        v-else-if="isSuppressed"
        role="alert"
        data-testid="specimen-withdrawal-alert"
        class="flex items-start gap-2.5 rounded-lg border border-input border-l-[3px] border-l-[var(--learn-attention)] bg-background p-3.5"
      >
        <AlertTriangle class="mt-0.5 size-4 shrink-0 text-[var(--learn-attention)]" aria-hidden="true" />
        <p class="min-w-0 flex-1 break-words text-sm text-foreground">
          {{ suppressionNoticeText }}
        </p>
      </div>

      <template v-else-if="track.specimen">
        <div class="flex flex-col gap-1.5 rounded-r-lg border-l-2 border-primary bg-source-highlight px-3.5 py-3">
          <span class="font-inter text-xs font-medium text-foreground" data-testid="specimen-passage-ref">
            T0 excerpt format · {{ track.specimen.passageReference }}
          </span>
          <p
            class="break-words font-mono text-[13px] leading-[1.54] text-foreground"
            data-testid="specimen-passage-excerpt"
          >
            “{{ track.specimen.passageExcerpt }}”
          </p>
          <p class="font-inter text-xs font-medium text-muted-foreground" data-testid="specimen-provenance-disclosure">
            {{ track.specimen.provenanceDisclosure }}
          </p>
        </div>

        <div>
          <p class="mb-1.5 font-inter text-xs font-medium text-muted-foreground">
            Anti-sycophancy hint ladder (click to inspect)
          </p>
          <div
            role="group"
            aria-label="Progressive hint level"
            class="flex flex-wrap gap-1.5"
          >
            <button
              v-for="(step, idx) in track.specimen.hintSteps"
              :key="step.levelCode"
              type="button"
              :data-testid="`specimen-hint-${step.levelCode.toLowerCase()}`"
              :aria-pressed="safeHintIndex === idx"
              class="inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg border px-2.5 py-1.5 font-inter text-xs font-medium transition-colors motion-reduce:transition-none"
              :class="[
                PROSPECTUS_FOCUS_RING,
                safeHintIndex === idx
                  ? 'border-primary bg-primary/10 text-foreground'
                  : 'border-input bg-background text-muted-foreground hover:bg-secondary hover:text-foreground',
              ]"
              @click="emit('update:hintIndex', idx)"
            >
              {{ step.buttonLabel }}
            </button>
          </div>
          <div v-if="activeHintStep" class="mt-2 space-y-1" aria-live="polite">
            <p class="font-inter text-xs font-medium text-muted-foreground" data-testid="specimen-hint-heading">
              {{ activeHintStep.stepHeading }}
            </p>
            <p class="break-words text-sm text-foreground" data-testid="specimen-hint-text">
              {{ activeHintStep.guidanceText }}
            </p>
          </div>
        </div>
      </template>
    </div>

    <div
      aria-label="Mastery ladder"
      data-testid="prospectus-mastery-ladder"
      class="flex flex-wrap items-center gap-x-2.5 gap-y-1.5 border-t border-border bg-background px-4 py-3 sm:px-5"
    >
      <template v-for="(rung, index) in PROSPECTUS_MASTERY_LADDER_RUNGS" :key="rung.id">
        <span
          class="inline-flex items-center gap-1.5 font-inter text-xs font-medium"
          :class="rung.activeInSpecimen ? 'text-foreground' : 'text-muted-foreground'"
        >
          <span
            aria-hidden="true"
            class="inline-block size-[7px] rounded-full"
            :class="rung.activeInSpecimen ? 'bg-primary' : 'bg-border'"
          />
          <span>{{ rung.label }}</span>
        </span>
        <span
          v-if="index < PROSPECTUS_MASTERY_LADDER_RUNGS.length - 1"
          aria-hidden="true"
          class="font-inter text-xs text-muted-foreground"
        >
          →
        </span>
      </template>
    </div>
  </aside>
</template>
