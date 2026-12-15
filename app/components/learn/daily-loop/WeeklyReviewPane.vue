<script setup lang="ts">
import { computed, ref } from 'vue'
import {
  ArrowRight,
  CheckCircle2,
  Clock,
  Download,
  FileText,
} from '@lucide/vue'
import type { M2MisconceptionStatus } from '~~/shared/learn-m2-timetable'
import {
  DAILY_LOOP_BTN_OUTLINE,
  DAILY_LOOP_BTN_PRIMARY,
  DAILY_LOOP_FOCUS_RING,
  DAILY_LOOP_STATUS_PILL,
  formatBudgetMinutes,
  formatHoursDecimal,
  formatMonthDayRange,
  type DailyLoopMisconceptionItemDto,
  type DailyLoopMisconceptionRegisterDto,
  type DailyLoopWeeklyReviewSummaryDto,
} from '~/utils/learn-daily-loop'

const props = defineProps<{
  weeklyReview: DailyLoopWeeklyReviewSummaryDto | null
  misconceptionRegister: DailyLoopMisconceptionRegisterDto | null
  misconceptionFilter: 'all' | M2MisconceptionStatus
  easingDecision: 'accepted' | 'kept' | null
  acceptedEasingTargetMinutes: number | null
  confirmedPracticeKeys: Readonly<Record<string, boolean>>
  busyAction: string | null
  ctaDisabled: boolean
}>()

const emit = defineEmits<{
  'update:misconceptionFilter': [filter: 'all' | M2MisconceptionStatus]
  'accept-lighter-week': []
  'keep-pace': []
  'update-misconception-status': [payload: {
    resolutionKey?: string
    tag: string
    objectiveId?: string | null
    conceptKey?: string | null
    status: M2MisconceptionStatus
  }]
  'confirm-practice': [item: DailyLoopMisconceptionItemDto]
  'open-subject-practice': [learningVoidId: string]
  'export-transcript': [format: 'markdown' | 'json']
}>()

const headingRef = ref<HTMLElement | null>(null)
defineExpose({
  focusHeading: () => headingRef.value?.focus(),
})

const expandedPracticeKey = ref<string | null>(null)

const FILTERS: ReadonlyArray<{ value: 'all' | M2MisconceptionStatus, label: string }> = [
  { value: 'all', label: 'All' },
  { value: 'active', label: 'Active' },
  { value: 'improving', label: 'Improving' },
  { value: 'resolved', label: 'Resolved' },
]

const dateRangeLabel = computed(() => {
  if (!props.weeklyReview?.windowStartLocalDate || !props.weeklyReview?.windowEndLocalDate) {
    return 'Past 7 days'
  }
  return formatMonthDayRange(props.weeklyReview.windowStartLocalDate, props.weeklyReview.windowEndLocalDate)
})

const showEasingPrompt = computed(() =>
  Boolean(
    props.weeklyReview?.shouldSuggestEasing
    && props.weeklyReview.suggestedWeeklyTargetMinutes !== null,
  ),
)

const showEasingStrip = computed(() =>
  showEasingPrompt.value
  || (props.easingDecision === 'accepted' && props.acceptedEasingTargetMinutes !== null),
)

const headerPill = computed(() => {
  if (showEasingPrompt.value && props.easingDecision === null) {
    return { tone: 'attention' as const, label: 'Load easing available' }
  }
  return { tone: 'success' as const, label: 'On steady pace' }
})

const capabilitiesEarnedText = computed(() => {
  const retained = props.weeklyReview?.retainedCapabilitiesCount ?? 0
  const independent = Math.max(0, (props.weeklyReview?.completedCapabilitiesCount ?? 0) - retained)
  return `${retained} Retained · ${independent} Independent`
})

const recurringBlockerText = computed(() => {
  const missed = props.weeklyReview?.consecutiveMissedDays ?? 0
  if (missed === 0) return 'No recurring missed-day blockers'
  return missed === 1 ? '1 missed study day this week' : `${missed} consecutive missed days`
})

const easingHeading = computed(() => {
  if (props.easingDecision === 'accepted' && props.acceptedEasingTargetMinutes !== null) {
    return `Next week eased to ${formatBudgetMinutes(props.acceptedEasingTargetMinutes)}`
  }
  const suggested = props.weeklyReview?.suggestedWeeklyTargetMinutes
  const missedDays = props.weeklyReview?.consecutiveMissedDays ?? 0
  if (suggested !== null && suggested !== undefined) {
    return `Ease next week to ${formatBudgetMinutes(suggested)} after ${missedDays} consecutive missed ${missedDays === 1 ? 'day' : 'days'}?`
  }
  return 'Load easing available'
})

const easingMessage = computed(() => {
  const confirmedTarget = props.acceptedEasingTargetMinutes ?? props.weeklyReview?.suggestedWeeklyTargetMinutes
  const currentCap = props.weeklyReview?.weeklyBudgetCapMinutes ?? 300
  if (props.easingDecision === 'accepted' && confirmedTarget) {
    return `Saved: Next week eased to ${formatBudgetMinutes(confirmedTarget)}. Completed minutes and mastery rungs stay unchanged.`
  }
  if (props.easingDecision === 'kept') {
    return `Kept current ${formatBudgetMinutes(currentCap)} weekly pace.`
  }
  return 'Lowers your weekly target gently for next week. Completed minutes and mastery rungs stay unchanged.'
})

const filteredMisconceptions = computed(() => {
  const items = props.misconceptionRegister?.items ?? []
  if (props.misconceptionFilter === 'all') return items
  return items.filter(item => item.status === props.misconceptionFilter)
})

function statusDotTone(status: M2MisconceptionStatus): string {
  switch (status) {
    case 'active':
      return 'text-[var(--learn-attention)]'
    case 'improving':
      return 'text-primary'
    case 'resolved':
      return 'text-green-700 dark:text-green-400'
  }
}

function misconceptionHeadline(item: DailyLoopMisconceptionItemDto): string {
  if (item.status === 'resolved') return `${item.tag} — resolved`
  if (item.recurrenceCount > 0) return `${item.tag} — seen ${item.recurrenceCount}×`
  return item.tag
}

function misconceptionSubline(item: DailyLoopMisconceptionItemDto): string {
  const parts: string[] = []
  if (item.subjectTitle) parts.push(item.subjectTitle)
  if (item.objectiveTitle) parts.push(`Concept: ${item.objectiveTitle}`)
  if (item.learnerNote) parts.push(item.learnerNote)
  return parts.length > 0 ? parts.join(' · ') : 'Optional Layer 2 reflection pattern'
}

function togglePracticeStrip(resolutionKey: string) {
  expandedPracticeKey.value = expandedPracticeKey.value === resolutionKey ? null : resolutionKey
}

function practiceConfirmLabel(item: DailyLoopMisconceptionItemDto): string {
  if (props.busyAction === `misconception:${item.resolutionKey}`) {
    return 'Saving…'
  }
  if (props.confirmedPracticeKeys[item.resolutionKey]) {
    return item.learningVoidId
      ? 'Marked improving'
      : 'Marked improving · Saved in register'
  }
  return 'Mark improving'
}

function handleConfirmPractice(item: DailyLoopMisconceptionItemDto) {
  if (props.confirmedPracticeKeys[item.resolutionKey]) return
  emit('confirm-practice', item)
}

function handleOpenSubjectPractice(item: DailyLoopMisconceptionItemDto) {
  if (!item.learningVoidId) return
  emit('open-subject-practice', item.learningVoidId)
}

function handleStatusChange(item: DailyLoopMisconceptionItemDto, event: Event) {
  const select = event.target as HTMLSelectElement
  const nextStatus = select.value as M2MisconceptionStatus
  if (nextStatus === item.status) return
  select.value = item.status
  emit('update-misconception-status', {
    resolutionKey: item.resolutionKey,
    tag: item.tag,
    objectiveId: item.objectiveId,
    conceptKey: item.conceptKey,
    status: nextStatus,
  })
}
</script>

<template>
  <article
    data-testid="daily-loop-pane-review"
    class="flex min-w-0 flex-col gap-5"
  >
    <header class="flex flex-wrap items-start justify-between gap-3 border-b border-border pb-4">
      <div class="min-w-0 flex-1 basis-[220px]">
        <span class="font-inter text-xs font-medium leading-normal text-muted-foreground">
          Reflection &amp; How you're learning · {{ dateRangeLabel }}
        </span>
        <h2
          ref="headingRef"
          tabindex="-1"
          data-testid="daily-loop-review-title"
          class="mt-0.5 font-dm-sans text-[22px] font-bold leading-[1.32] tracking-[-0.015em] text-foreground focus:outline-none [overflow-wrap:anywhere]"
        >
          Weekly review &amp; misconception register
        </h2>
      </div>
      <span
        data-testid="daily-loop-review-pill"
        :class="[DAILY_LOOP_STATUS_PILL, 'shrink-0']"
      >
        <span
          :class="headerPill.tone === 'attention' ? 'text-[var(--learn-attention)]' : 'text-green-700 dark:text-green-400'"
          aria-hidden="true"
        >●</span>
        <span>{{ headerPill.label }}</span>
      </span>
    </header>

    <div
      aria-label="Weekly review summary metrics"
      data-testid="daily-loop-review-facts"
      class="grid grid-cols-1 gap-3 rounded-xl border border-border bg-card px-4 py-3.5 min-[780px]:grid-cols-3"
    >
      <div class="flex min-w-0 flex-col gap-0.5">
        <span class="font-inter text-xs font-medium text-muted-foreground">Actual vs. planned</span>
        <span
          data-testid="daily-loop-fact-minutes"
          class="text-sm font-medium text-foreground tabular-nums"
        >
          {{ weeklyReview?.actualActiveStudyMinutes ?? 0 }} min / {{ weeklyReview?.plannedMinutes ?? 0 }} min
        </span>
      </div>
      <div class="flex min-w-0 flex-col gap-0.5">
        <span class="font-inter text-xs font-medium text-muted-foreground">Capabilities earned</span>
        <span
          data-testid="daily-loop-fact-capabilities"
          class="text-sm font-medium text-foreground [overflow-wrap:anywhere]"
        >
          {{ capabilitiesEarnedText }}
        </span>
      </div>
      <div class="flex min-w-0 flex-col gap-0.5">
        <span class="font-inter text-xs font-medium text-muted-foreground">Recurring blocker</span>
        <span
          data-testid="daily-loop-fact-blocker"
          class="text-sm font-medium text-foreground [overflow-wrap:anywhere]"
        >
          {{ recurringBlockerText }}
        </span>
      </div>
    </div>

    <div
      v-if="showEasingStrip"
      role="status"
      data-testid="daily-loop-easing-strip"
      class="flex flex-wrap items-start justify-between gap-x-3.5 gap-y-2.5 rounded-r-lg border border-border border-l-[3px] border-l-primary bg-card px-3.5 py-3"
    >
      <div class="flex min-w-0 flex-1 basis-[220px] items-start gap-2.5">
        <Clock class="mt-0.5 size-5 shrink-0 text-primary" aria-hidden="true" />
        <div class="min-w-0">
          <p class="text-sm font-medium leading-[1.6] text-foreground [overflow-wrap:anywhere]">
            {{ easingHeading }}
          </p>
          <p
            data-testid="daily-loop-easing-message"
            class="text-sm leading-[1.6] text-muted-foreground [overflow-wrap:anywhere]"
          >
            {{ easingMessage }}
          </p>
        </div>
      </div>

      <div
        v-if="easingDecision === null && weeklyReview?.suggestedWeeklyTargetMinutes"
        class="flex flex-wrap items-center gap-2"
      >
        <button
          type="button"
          data-testid="daily-loop-ease-accept"
          :disabled="ctaDisabled"
          :class="[DAILY_LOOP_BTN_PRIMARY, 'w-full sm:w-auto']"
          @click="emit('accept-lighter-week')"
        >
          {{ busyAction === 'budget:save'
            ? 'Saving lighter week…'
            : `Accept lighter week (${formatHoursDecimal(weeklyReview.suggestedWeeklyTargetMinutes)})` }}
        </button>
        <button
          type="button"
          data-testid="daily-loop-ease-keep"
          :disabled="ctaDisabled"
          :class="DAILY_LOOP_BTN_OUTLINE"
          @click="emit('keep-pace')"
        >
          Keep pace ({{ formatHoursDecimal(weeklyReview.weeklyBudgetCapMinutes) }})
        </button>
      </div>
    </div>

    <div
      data-testid="daily-loop-transcript-bar"
      class="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card px-4 py-3.5"
    >
      <div class="min-w-0 flex-1 basis-[220px]">
        <p class="text-sm font-medium text-foreground">
          Verified academic transcript
        </p>
        <p class="font-inter text-xs font-medium text-muted-foreground">
          Server-verified Independent and Retained capabilities only · Zero private sources or rubrics
        </p>
      </div>
      <div class="flex flex-wrap items-center gap-2">
        <button
          type="button"
          data-testid="daily-loop-export-transcript-md"
          :disabled="ctaDisabled"
          :class="DAILY_LOOP_BTN_OUTLINE"
          @click="emit('export-transcript', 'markdown')"
        >
          <Download class="size-4 shrink-0" aria-hidden="true" />
          <span>{{ busyAction === 'export:transcript:markdown' ? 'Exporting…' : 'Export Markdown (.md)' }}</span>
        </button>
        <button
          type="button"
          data-testid="daily-loop-export-transcript-json"
          :disabled="ctaDisabled"
          :class="DAILY_LOOP_BTN_OUTLINE"
          @click="emit('export-transcript', 'json')"
        >
          <FileText class="size-4 shrink-0" aria-hidden="true" />
          <span>{{ busyAction === 'export:transcript:json' ? 'Exporting…' : 'Export JSON' }}</span>
        </button>
        <NuxtLink
          to="/app/learn/how-youre-learning"
          data-testid="daily-loop-open-how-youre-learning"
          :class="DAILY_LOOP_BTN_OUTLINE"
        >
          Concept proof notebook
        </NuxtLink>
      </div>
    </div>

    <div class="flex min-w-0 flex-col gap-3 border-t border-border pt-3">
      <div class="flex flex-wrap items-end justify-between gap-3">
        <div class="min-w-0">
          <span class="font-inter text-xs font-medium text-muted-foreground">
            Layer 2 · Optional scaffolding only · Zero answer keys or rubrics
          </span>
          <h3 class="mt-0.5 font-dm-sans text-lg font-semibold leading-[1.4] text-foreground">
            Misconception register
          </h3>
        </div>

        <div
          role="group"
          aria-label="Filter misconceptions by status"
          class="flex flex-wrap items-center gap-1.5"
        >
          <button
            v-for="filter in FILTERS"
            :key="filter.value"
            type="button"
            :data-testid="`daily-loop-misc-filter-${filter.value}`"
            :aria-pressed="misconceptionFilter === filter.value ? 'true' : 'false'"
            :class="[
              'inline-flex min-h-11 items-center justify-center rounded-xl border px-3 py-1.5 font-inter text-xs transition-colors motion-reduce:transition-none',
              DAILY_LOOP_FOCUS_RING,
              misconceptionFilter === filter.value
                ? 'border-primary bg-[var(--learn-evidence)] font-semibold text-foreground'
                : 'border-input bg-background font-medium text-muted-foreground hover:bg-secondary hover:text-foreground',
            ]"
            @click="emit('update:misconceptionFilter', filter.value)"
          >
            {{ filter.label }}
          </button>
        </div>
      </div>

      <div
        v-if="filteredMisconceptions.length === 0"
        data-testid="daily-loop-misc-empty"
        class="rounded-xl border border-border bg-card p-5"
      >
        <p class="text-sm font-medium text-foreground">
          No misconception patterns in this view
        </p>
        <p class="mt-1 text-sm text-muted-foreground">
          Recurring patterns from your formative checks appear here as optional Layer 2 scaffolding.
        </p>
      </div>

      <ul
        v-else
        aria-label="Recurring misconceptions across subjects"
        data-testid="daily-loop-misc-list"
        class="list-none border-t border-border"
      >
        <li
          v-for="item in filteredMisconceptions"
          :key="item.resolutionKey"
          :data-testid="`daily-loop-misc-row-${item.resolutionKey}`"
          class="flex flex-col gap-2.5 border-b border-border py-3.5 last:border-b-0"
        >
          <div class="flex flex-wrap items-start justify-between gap-x-3.5 gap-y-2.5">
            <div class="min-w-0 flex-1 basis-[240px]">
              <p class="text-sm font-medium leading-[1.6] text-foreground break-words [overflow-wrap:anywhere]">
                {{ misconceptionHeadline(item) }}
              </p>
              <p class="font-inter text-xs font-medium leading-normal text-muted-foreground break-words [overflow-wrap:anywhere]">
                {{ misconceptionSubline(item) }}
              </p>
            </div>

            <div class="flex flex-wrap items-center gap-2">
              <span
                class="inline-flex min-h-11 items-center gap-2 rounded-xl border border-input bg-background pl-3 pr-1.5"
              >
                <span :class="['text-xs leading-none', statusDotTone(item.status)]" aria-hidden="true">●</span>
                <select
                  :value="item.status"
                  :aria-label="`Status for ${item.tag}`"
                  :data-testid="`daily-loop-misc-status-${item.resolutionKey}`"
                  :disabled="ctaDisabled"
                  :class="[
                    'min-h-11 rounded-lg bg-background py-1.5 pr-2 font-inter text-xs font-medium text-foreground transition-colors disabled:cursor-not-allowed disabled:opacity-50 motion-reduce:transition-none',
                    DAILY_LOOP_FOCUS_RING,
                  ]"
                  @change="handleStatusChange(item, $event)"
                >
                  <option value="active">Active</option>
                  <option value="improving">Improving</option>
                  <option value="resolved">Resolved</option>
                </select>
              </span>

              <button
                v-if="item.status !== 'resolved'"
                type="button"
                :data-testid="`daily-loop-misc-practice-toggle-${item.resolutionKey}`"
                :aria-expanded="expandedPracticeKey === item.resolutionKey ? 'true' : 'false'"
                :aria-controls="`daily-loop-misc-consequence-${item.resolutionKey}`"
                :disabled="ctaDisabled"
                :class="DAILY_LOOP_BTN_OUTLINE"
                @click="togglePracticeStrip(item.resolutionKey)"
              >
                Practise unseen case
              </button>
            </div>
          </div>

          <div
            v-if="expandedPracticeKey === item.resolutionKey && item.status !== 'resolved'"
            :id="`daily-loop-misc-consequence-${item.resolutionKey}`"
            :data-testid="`daily-loop-misc-consequence-${item.resolutionKey}`"
            class="flex flex-col gap-2 rounded-r-lg border-l-2 border-l-primary bg-card px-3 py-2.5"
          >
            <p class="text-sm font-medium text-foreground [overflow-wrap:anywhere]">
              <template v-if="confirmedPracticeKeys[item.resolutionKey]">
                {{ item.learningVoidId
                  ? `Marked Improving in your register — ready to practise in ${item.subjectTitle ?? 'this subject'}`
                  : 'Marked Improving and saved in your misconception register' }}
              </template>
              <template v-else>
                {{ item.learningVoidId
                  ? `Mark this misconception Improving in your register and open ${item.subjectTitle ?? 'this subject'} to practise?`
                  : 'Mark this misconception Improving in your register?' }}
              </template>
            </p>
            <p class="font-inter text-xs font-medium text-muted-foreground [overflow-wrap:anywhere]">
              {{ item.learningVoidId
                ? `Marks this misconception Improving in your register so you can open ${item.subjectTitle ?? 'this subject'} to practise an unseen case. Never grants mastery or displays keys.`
                : 'Marks this misconception Improving in your register so you can revisit it in your study workspace. Never grants mastery or displays keys.' }}
            </p>
            <div class="flex flex-wrap items-center gap-2">
              <button
                type="button"
                :data-testid="`daily-loop-misc-practice-confirm-${item.resolutionKey}`"
                :aria-pressed="confirmedPracticeKeys[item.resolutionKey] ? 'true' : 'false'"
                :disabled="ctaDisabled"
                :class="[
                  DAILY_LOOP_BTN_OUTLINE,
                  confirmedPracticeKeys[item.resolutionKey] ? 'border-primary bg-[var(--learn-evidence)]' : '',
                ]"
                @click="handleConfirmPractice(item)"
              >
                <CheckCircle2
                  v-if="confirmedPracticeKeys[item.resolutionKey]"
                  class="size-4 shrink-0 text-green-700 dark:text-green-400"
                  aria-hidden="true"
                />
                <span>{{ practiceConfirmLabel(item) }}</span>
              </button>

              <button
                v-if="confirmedPracticeKeys[item.resolutionKey] && item.learningVoidId"
                type="button"
                :data-testid="`daily-loop-misc-open-subject-${item.resolutionKey}`"
                :disabled="ctaDisabled"
                :class="DAILY_LOOP_BTN_OUTLINE"
                @click="handleOpenSubjectPractice(item)"
              >
                <span>Open subject to practise</span>
                <ArrowRight class="size-4 shrink-0" aria-hidden="true" />
              </button>
            </div>
          </div>
        </li>
      </ul>
    </div>
  </article>
</template>
