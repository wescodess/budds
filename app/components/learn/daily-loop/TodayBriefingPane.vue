<script setup lang="ts">
import { computed, ref } from 'vue'
import {
  ArrowRight,
  Calendar,
  CheckCircle2,
  RotateCcw,
} from '@lucide/vue'
import {
  M2_ENERGY_MODE_MINUTES,
  isCompletedTimetableBlock,
  type CrossSubjectTimetableResult,
  type DailyEnergyPlanResult,
  type M2DailyEnergyMode,
  type MissedSessionReflowResult,
} from '~~/shared/learn-m2-timetable'
import {
  DAILY_LOOP_BTN_GHOST,
  DAILY_LOOP_BTN_OUTLINE,
  DAILY_LOOP_BTN_PRIMARY,
  DAILY_LOOP_STATUS_PILL,
  formatBudgetMinutes,
  formatEnergyModeLabel,
  formatLifecycleLabel,
  formatLocalDateHeading,
  formatPriorityLabel,
  formatSlotDateTime,
  formatStartSessionCta,
  formatUnplacedReflowReason,
  type DailyLoopIcsExportDto,
  type DailyLoopMisconceptionItemDto,
  type DailyLoopPortfolioSubjectDto,
  type DailyLoopWeekRibbonCell,
  type DailyLoopWeeklyReviewSummaryDto,
} from '~/utils/learn-daily-loop'

const props = defineProps<{
  todayLocalDate: string
  activeEnergyMode: M2DailyEnergyMode
  activeEnergyPlan: DailyEnergyPlanResult | null
  subjects: readonly DailyLoopPortfolioSubjectDto[]
  timetable: CrossSubjectTimetableResult | null
  weekRibbon: readonly DailyLoopWeekRibbonCell[]
  weeklyReview: DailyLoopWeeklyReviewSummaryDto | null
  reflowState: {
    applied: boolean
    deferred: boolean
    inventoryTruncated: boolean
    result: MissedSessionReflowResult | null
  }
  preservedMisconception: DailyLoopMisconceptionItemDto | null
  lastIcsExport: DailyLoopIcsExportDto | null
  todaySessionTitle?: string | null
  todaySessionLearningVoidId?: string | null
  todaySessionId?: string | null
  todaySessionBriefing?: string | null
  busyAction: string | null
  ctaDisabled: boolean
}>()

const emit = defineEmits<{
  'start-session': [payload: { learningVoidId?: string, studySessionId?: string, plannedMinutes: number }]
  'apply-reflow': []
  'defer-reflow': []
  'open-portfolio': [focusSubjectId?: string | null]
  'export-ics': []
}>()

const headingRef = ref<HTMLElement | null>(null)
defineExpose({
  focusHeading: () => headingRef.value?.focus(),
})

const activeOrMaintenanceSubjects = computed(() =>
  props.subjects.filter(s => s.lifecycle === 'active' || s.lifecycle === 'maintenance'),
)
const pausedSubjects = computed(() =>
  props.subjects.filter(s => s.lifecycle === 'paused'),
)
const hasActiveSubjects = computed(() => activeOrMaintenanceSubjects.value.length > 0)

const todayTimetableBlocks = computed(() =>
  (props.timetable?.blocks ?? []).filter(b => b.localDate === props.todayLocalDate),
)
const todayCompletedBlocks = computed(() =>
  todayTimetableBlocks.value.filter(isCompletedTimetableBlock),
)
const todayOpenBlocks = computed(() =>
  todayTimetableBlocks.value.filter(b => !isCompletedTimetableBlock(b)),
)
const completedSessionIds = computed(() =>
  new Set(
    (props.timetable?.blocks ?? [])
      .filter(isCompletedTimetableBlock)
      .map(b => b.existingSessionId)
      .filter((id): id is string => Boolean(id)),
  ),
)
const actionableSelectedItems = computed(() =>
  (props.activeEnergyPlan?.selectedItems ?? []).filter(item =>
    !item.existingSessionId || !completedSessionIds.value.has(item.existingSessionId),
  ),
)
const leadItem = computed(() => actionableSelectedItems.value[0] ?? null)
const allTodaySessionsCompleted = computed(() =>
  hasActiveSubjects.value
  && todayCompletedBlocks.value.length > 0
  && todayOpenBlocks.value.length === 0
  && leadItem.value === null,
)
const completedMinutesToday = computed(() =>
  todayCompletedBlocks.value.reduce((sum, block) => sum + block.durationMinutes, 0),
)
const leadSubject = computed(() => {
  if (leadItem.value) {
    return props.subjects.find(s => s.learningVoidId === leadItem.value!.learningVoidId)
      ?? activeOrMaintenanceSubjects.value[0]
      ?? null
  }
  return activeOrMaintenanceSubjects.value[0] ?? null
})

function actionableSessionId(sessionId?: string | null, status?: string | null): string | undefined {
  if (!sessionId) return undefined
  if (status === 'completed' || completedSessionIds.value.has(sessionId)) return undefined
  return sessionId
}

const plannedMinutesToday = computed(() => {
  if (!hasActiveSubjects.value || allTodaySessionsCompleted.value) return 0
  if (actionableSelectedItems.value.length > 0) {
    return actionableSelectedItems.value.reduce((sum, item) => sum + item.plannedMinutes, 0)
  }
  if (props.activeEnergyPlan && props.activeEnergyPlan.plannedMinutes > 0 && props.activeEnergyPlan.selectedItems.length === 0) {
    return props.activeEnergyPlan.plannedMinutes
  }
  return M2_ENERGY_MODE_MINUTES[props.activeEnergyMode]
})

const headerKicker = computed(() => {
  const datePart = formatLocalDateHeading(props.todayLocalDate)
  if (!hasActiveSubjects.value) return `${datePart} · 0 active subjects`
  if (allTodaySessionsCompleted.value) return `${datePart} · Sessions complete`
  return `${datePart} · ${formatEnergyModeLabel(props.activeEnergyMode)}`
})

const todaySessionMatchesLead = computed(() => {
  if (allTodaySessionsCompleted.value) return false
  const expectedVoidId = props.todaySessionLearningVoidId ?? null
  const expectedSessionId = props.todaySessionId ?? null
  if (!expectedVoidId && !expectedSessionId) return true
  const leadVoidId = leadItem.value?.learningVoidId ?? leadSubject.value?.learningVoidId ?? null
  const leadSessionId = actionableSessionId(leadItem.value?.existingSessionId)
    ?? actionableSessionId(
      leadSubject.value?.nextScheduledSession?.studySessionId,
      leadSubject.value?.nextScheduledSession?.status,
    )
    ?? null
  if (expectedVoidId && leadVoidId !== expectedVoidId) {
    return false
  }
  if (expectedSessionId && leadSessionId && leadSessionId !== expectedSessionId) {
    return false
  }
  if (expectedSessionId && !expectedVoidId && !leadSessionId) {
    return false
  }
  return true
})

const headerTitle = computed(() => {
  if (!hasActiveSubjects.value || allTodaySessionsCompleted.value) return 'Today'
  if (todaySessionMatchesLead.value && props.todaySessionTitle && props.todaySessionTitle.trim().length > 0) {
    return props.todaySessionTitle
  }
  if (leadItem.value) return leadItem.value.subjectTitle
  return leadSubject.value?.title ?? 'Today'
})

const cardSubjectMeta = computed(() => {
  if (!leadSubject.value) return 'Personal University · Active track'
  return `${leadSubject.value.title} · ${formatLifecycleLabel(leadSubject.value.lifecycle)} · ${formatPriorityLabel(leadSubject.value.priority)} priority`
})

const cardBriefingCopy = computed(() => {
  if (todaySessionMatchesLead.value && props.todaySessionBriefing && props.todaySessionBriefing.trim().length > 0) {
    return props.todaySessionBriefing
  }
  if (props.activeEnergyPlan?.guiltFreeMessage) {
    return props.activeEnergyPlan.guiltFreeMessage
  }
  return 'Start with an unassisted retrieval check, then continue through unseen transfer practice grounded in your accepted sources.'
})

const queueSummaryLine = computed(() => {
  const plan = props.activeEnergyPlan
  if (props.activeEnergyMode === 'minimum_15') {
    const deferredCount = plan?.deferredItems.length ?? 0
    return deferredCount > 0
      ? `Minimum Day: 1 core check today · ${deferredCount} remaining ${deferredCount === 1 ? 'block' : 'blocks'} deferred cleanly with zero penalty`
      : 'Minimum Day: 1 focused core check today · Deferred blocks stay queued with zero penalty'
  }
  if (actionableSelectedItems.value.length > 1) {
    const names = actionableSelectedItems.value
      .slice(0, 2)
      .map(item => `${item.subjectTitle} (${item.plannedMinutes}m)`)
      .join(' followed by ')
    return `Queue at ${formatEnergyModeLabel(props.activeEnergyMode)}: ${names}`
  }
  const second = activeOrMaintenanceSubjects.value.find(s => s.learningVoidId !== leadSubject.value?.learningVoidId)
  if (second) {
    return `Queue at ${formatEnergyModeLabel(props.activeEnergyMode)}: 1 session today · ${second.title} stays on schedule`
  }
  return `Queue at ${formatEnergyModeLabel(props.activeEnergyMode)}: 1 focused session today · 0 overlaps`
})

const weekSummaryLine = computed(() => {
  const cap = props.timetable?.effectiveWeeklyBudgetMinutes ?? 300
  if (!hasActiveSubjects.value) {
    return `0h 00m / ${formatBudgetMinutes(cap)} · 0 active subjects`
  }
  const allocated = props.timetable?.allocatedMinutes ?? 0
  const overlapText = props.timetable?.hasOverlaps
    ? `${props.timetable.persistedConflictCount} persisted ${props.timetable.persistedConflictCount === 1 ? 'conflict' : 'conflicts'}`
    : '0 overlaps'
  return `${formatBudgetMinutes(allocated)} / ${formatBudgetMinutes(cap)} · ${overlapText}`
})

const firstReflowed = computed(() => props.reflowState.result?.reflowedSessions[0] ?? null)
const firstUnplaced = computed(() => props.reflowState.result?.unplacedSessions[0] ?? null)
const totalReflowed = computed(() => props.reflowState.result?.totalReflowed ?? props.reflowState.result?.reflowedSessions.length ?? 0)
const totalUnplaced = computed(() => props.reflowState.result?.totalUnplaced ?? props.reflowState.result?.unplacedSessions.length ?? 0)
const reflowTimezone = computed(() => props.reflowState.result?.timezone ?? 'UTC')

const isReflowSuccessState = computed(() =>
  props.reflowState.applied && totalUnplaced.value === 0,
)

const showReflowStrip = computed(() => {
  if (!hasActiveSubjects.value) return false
  if (props.reflowState.result) {
    return totalReflowed.value > 0
      || totalUnplaced.value > 0
      || props.reflowState.applied
      || props.reflowState.deferred
  }
  return (props.weeklyReview?.consecutiveMissedDays ?? 0) > 0
})

const reflowHeading = computed(() => {
  if (props.reflowState.deferred) {
    return firstReflowed.value
      ? `Kept ${firstReflowed.value.subjectTitle} in backlog`
      : 'Kept open sessions in backlog'
  }
  if (props.reflowState.applied) {
    if (firstReflowed.value && totalUnplaced.value > 0) {
      const slotLabel = formatSlotDateTime(firstReflowed.value.newStartAt, reflowTimezone.value)
      const unplacedLabel = totalUnplaced.value === 1
        ? '1 session still unplaced'
        : `${totalUnplaced.value} sessions still unplaced`
      return `Moved ${firstReflowed.value.subjectTitle} to ${slotLabel} · ${unplacedLabel}`
    }
    if (firstReflowed.value) {
      const slotLabel = formatSlotDateTime(firstReflowed.value.newStartAt, reflowTimezone.value)
      return totalReflowed.value > 1
        ? `Moved ${firstReflowed.value.subjectTitle} to ${slotLabel} (+${totalReflowed.value - 1} more)`
        : `Moved ${firstReflowed.value.subjectTitle} to ${slotLabel}`
    }
    if (firstUnplaced.value) {
      return 'Could not fit all missed sessions automatically'
    }
    return 'No open sessions needed reflow'
  }
  if (firstReflowed.value && totalUnplaced.value > 0) {
    const unplacedLabel = totalUnplaced.value === 1
      ? '1 session could not fit'
      : `${totalUnplaced.value} sessions could not fit`
    return `Earlier ${firstReflowed.value.subjectTitle} session stayed open · ${unplacedLabel}`
  }
  if (firstReflowed.value) {
    return `Earlier ${firstReflowed.value.subjectTitle} session stayed open`
  }
  if (firstUnplaced.value) {
    return totalUnplaced.value === 1
      ? '1 open study session could not fit in your current weekly budget'
      : `${totalUnplaced.value} open study sessions could not fit in your current weekly budget`
  }
  const missedDays = props.weeklyReview?.consecutiveMissedDays ?? 1
  return missedDays <= 1
    ? 'Yesterday’s study session stayed open'
    : `${missedDays} recent study sessions stayed open`
})

const reflowBody = computed(() => {
  if (props.reflowState.deferred) {
    return 'Nothing was penalized. You can reflow into an open window whenever you are ready.'
  }
  if (props.reflowState.applied) {
    if (firstReflowed.value && firstUnplaced.value) {
      const unplacedCountText = totalUnplaced.value === 1
        ? '1 session could not be placed'
        : `${totalUnplaced.value} sessions could not be placed`
      return `Reflowed ${totalReflowed.value} ${totalReflowed.value === 1 ? 'session' : 'sessions'} with zero overlaps. ${unplacedCountText}: ${formatUnplacedReflowReason(firstUnplaced.value.reason)}`
    }
    if (firstReflowed.value) {
      return 'Weekly schedule updated cleanly with zero overlaps and zero penalty.'
    }
    if (firstUnplaced.value) {
      return formatUnplacedReflowReason(firstUnplaced.value.reason)
    }
    return 'All scheduled study sessions are already placed with zero overlaps and zero penalty.'
  }
  if (firstReflowed.value && firstUnplaced.value) {
    const slotLabel = formatSlotDateTime(firstReflowed.value.newStartAt, reflowTimezone.value)
    const unplacedCountText = totalUnplaced.value === 1
      ? '1 session still cannot fit'
      : `${totalUnplaced.value} sessions still cannot fit`
    return `Auto-reflow places ${firstReflowed.value.subjectTitle} on ${slotLabel} with zero overlaps. ${unplacedCountText}: ${formatUnplacedReflowReason(firstUnplaced.value.reason)}`
  }
  if (firstUnplaced.value) {
    return formatUnplacedReflowReason(firstUnplaced.value.reason)
  }
  if (firstReflowed.value) {
    const slotLabel = formatSlotDateTime(firstReflowed.value.newStartAt, reflowTimezone.value)
    return `Auto-reflow places ${firstReflowed.value.subjectTitle} on ${slotLabel} with zero overlaps and zero penalty.`
  }
  return 'Auto-reflow moves open sessions into your next available study window with zero overlaps and zero penalty.'
})

const reflowAcceptLabel = computed(() => {
  if (props.busyAction === 'reflow:apply') return 'Reflowing…'
  if (firstReflowed.value) {
    const slotLabel = formatSlotDateTime(firstReflowed.value.newStartAt, reflowTimezone.value)
    return `Reflow to ${slotLabel}`
  }
  return 'Reflow missed sessions'
})

function handleStartSession() {
  if (!hasActiveSubjects.value || allTodaySessionsCompleted.value) return
  const targetSessionId = actionableSessionId(leadItem.value?.existingSessionId)
    ?? actionableSessionId(
      leadSubject.value?.nextScheduledSession?.studySessionId,
      leadSubject.value?.nextScheduledSession?.status,
    )
  emit('start-session', {
    learningVoidId: leadItem.value?.learningVoidId ?? leadSubject.value?.learningVoidId,
    studySessionId: targetSessionId,
    plannedMinutes: plannedMinutesToday.value,
  })
}

function handleResumeSubject() {
  emit('open-portfolio', pausedSubjects.value[0]?.learningVoidId ?? null)
}
</script>

<template>
  <article
    data-testid="daily-loop-pane-today"
    class="flex min-w-0 flex-col gap-5"
  >
    <header class="flex flex-wrap items-start justify-between gap-3 border-b border-border pb-4">
      <div class="min-w-0 flex-1 basis-[220px]">
        <span
          data-testid="daily-loop-today-kicker"
          class="font-inter text-xs font-medium leading-normal text-muted-foreground"
        >
          {{ headerKicker }}
        </span>
        <h2
          ref="headingRef"
          tabindex="-1"
          data-testid="daily-loop-today-title"
          class="mt-0.5 font-dm-sans text-[22px] font-bold leading-[1.32] tracking-[-0.015em] text-foreground focus:outline-none [overflow-wrap:anywhere]"
        >
          {{ headerTitle }}
        </h2>
      </div>
      <span
        data-testid="daily-loop-today-pill"
        :class="[DAILY_LOOP_STATUS_PILL, 'shrink-0 tabular-nums']"
      >
        <CheckCircle2
          v-if="allTodaySessionsCompleted"
          class="size-3.5 shrink-0 text-green-700 dark:text-green-400"
          aria-hidden="true"
        />
        <span v-else class="text-primary" aria-hidden="true">●</span>
        <span>{{ allTodaySessionsCompleted ? `${completedMinutesToday} min completed` : `${plannedMinutesToday} min planned` }}</span>
      </span>
    </header>

    <div
      v-if="showReflowStrip"
      role="status"
      data-testid="daily-loop-reflow-strip"
      :class="[
        'flex flex-wrap items-start justify-between gap-x-3.5 gap-y-2.5 rounded-r-lg border border-border border-l-[3px] bg-card px-3.5 py-3',
        isReflowSuccessState ? 'border-l-[var(--learn-success)]' : 'border-l-[var(--learn-attention)]',
      ]"
    >
      <div class="flex min-w-0 flex-1 basis-[220px] items-start gap-2.5">
        <CheckCircle2
          v-if="isReflowSuccessState"
          class="mt-0.5 size-5 shrink-0 text-green-700 dark:text-green-400"
          aria-hidden="true"
        />
        <RotateCcw
          v-else
          class="mt-0.5 size-5 shrink-0 text-[var(--learn-attention)]"
          aria-hidden="true"
        />
        <div class="min-w-0">
          <p
            data-testid="daily-loop-reflow-heading"
            class="text-sm font-medium leading-[1.6] text-foreground [overflow-wrap:anywhere]"
          >
            {{ reflowHeading }}
          </p>
          <p
            data-testid="daily-loop-reflow-body"
            class="text-sm leading-[1.6] text-muted-foreground [overflow-wrap:anywhere]"
          >
            {{ reflowBody }}
          </p>
        </div>
      </div>
      <div
        v-if="!reflowState.applied && !reflowState.deferred"
        class="flex flex-wrap items-center gap-2"
      >
        <button
          type="button"
          data-testid="daily-loop-reflow-accept"
          :disabled="ctaDisabled"
          :class="DAILY_LOOP_BTN_OUTLINE"
          @click="emit('apply-reflow')"
        >
          {{ reflowAcceptLabel }}
        </button>
        <button
          type="button"
          data-testid="daily-loop-reflow-defer"
          :disabled="ctaDisabled"
          :class="DAILY_LOOP_BTN_GHOST"
          @click="emit('defer-reflow')"
        >
          Keep for later
        </button>
      </div>
    </div>

    <div
      v-if="!hasActiveSubjects"
      data-testid="daily-loop-empty-card"
      class="flex flex-col gap-3 rounded-xl border border-border bg-card p-5"
    >
      <span class="font-inter text-xs font-medium text-muted-foreground">
        0 active subjects · {{ pausedSubjects.length }} paused {{ pausedSubjects.length === 1 ? 'subject' : 'subjects' }}
      </span>
      <h3 class="font-dm-sans text-lg font-semibold leading-[1.4] text-foreground">
        No active sessions queued today
      </h3>
      <p class="text-sm leading-[1.6] text-muted-foreground">
        Resume any paused subject from the index to regenerate your conflict-free week. Prior mastery rungs and misconception tags stay preserved.
      </p>
      <div class="pt-1">
        <button
          type="button"
          data-testid="daily-loop-empty-resume-cta"
          :disabled="ctaDisabled"
          :class="[DAILY_LOOP_BTN_PRIMARY, 'w-full sm:w-auto']"
          @click="handleResumeSubject"
        >
          Resume a subject
        </button>
      </div>
    </div>

    <div
      v-else-if="allTodaySessionsCompleted"
      data-testid="daily-loop-completed-card"
      class="flex flex-col gap-3 rounded-xl border border-border bg-card p-5"
    >
      <div class="flex items-start gap-2.5">
        <CheckCircle2
          class="mt-0.5 size-5 shrink-0 text-green-700 dark:text-green-400"
          aria-hidden="true"
        />
        <div class="min-w-0">
          <span class="font-inter text-xs font-medium text-muted-foreground tabular-nums">
            {{ completedMinutesToday }} min completed today · 0 sessions remaining
          </span>
          <h3 class="mt-0.5 font-dm-sans text-lg font-semibold leading-[1.4] text-foreground">
            Today's scheduled sessions are complete
          </h3>
          <p class="mt-1 text-sm leading-[1.6] text-muted-foreground">
            Your completed study time stays counted in this week's budget and mastery progress. Review your portfolio or adjust next week's plan whenever you are ready.
          </p>
        </div>
      </div>
      <div class="flex flex-wrap items-center gap-2 border-t border-border pt-3">
        <button
          type="button"
          data-testid="daily-loop-jump-portfolio"
          :disabled="ctaDisabled"
          :class="[DAILY_LOOP_BTN_OUTLINE, 'shrink-0']"
          @click="emit('open-portfolio', null)"
        >
          Portfolio &amp; tradeoffs
        </button>
      </div>
    </div>

    <div
      v-else
      data-testid="daily-loop-active-card"
      class="flex flex-col gap-4 rounded-xl border border-border bg-card p-5"
    >
      <div class="flex flex-wrap items-start justify-between gap-3">
        <div class="min-w-0 flex-1 basis-[260px]">
          <p
            data-testid="daily-loop-card-subject-meta"
            class="font-inter text-xs font-medium leading-normal text-muted-foreground [overflow-wrap:anywhere]"
          >
            {{ cardSubjectMeta }}
          </p>
          <p
            data-testid="daily-loop-card-copy"
            class="mt-1 text-sm leading-[1.6] text-foreground [overflow-wrap:anywhere]"
          >
            {{ cardBriefingCopy }}
          </p>
        </div>
        <button
          type="button"
          data-testid="daily-loop-start-cta"
          :disabled="ctaDisabled"
          :class="[DAILY_LOOP_BTN_PRIMARY, 'w-full shrink-0 sm:w-auto']"
          @click="handleStartSession"
        >
          <span>{{ formatStartSessionCta(activeEnergyMode, plannedMinutesToday) }}</span>
          <ArrowRight class="size-4 shrink-0" aria-hidden="true" />
        </button>
      </div>

      <div class="flex flex-wrap items-center justify-between gap-x-3.5 gap-y-2.5 border-t border-border pt-3">
        <span
          data-testid="daily-loop-card-queue"
          class="min-w-0 flex-1 basis-[220px] font-inter text-xs font-medium leading-normal text-muted-foreground [overflow-wrap:anywhere]"
        >
          {{ queueSummaryLine }}
        </span>
        <button
          type="button"
          data-testid="daily-loop-jump-portfolio"
          :disabled="ctaDisabled"
          :class="[DAILY_LOOP_BTN_OUTLINE, 'shrink-0']"
          @click="emit('open-portfolio', null)"
        >
          Portfolio &amp; tradeoffs
        </button>
      </div>
    </div>

    <div class="flex min-w-0 flex-col gap-2">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div class="flex min-w-0 flex-col gap-0.5">
          <h3 class="font-dm-sans text-[15px] font-semibold leading-[1.45] text-foreground">
            This week's conflict-free schedule
          </h3>
          <span
            data-testid="daily-loop-week-summary"
            class="font-inter text-xs font-medium text-muted-foreground tabular-nums"
          >
            {{ weekSummaryLine }}
          </span>
        </div>

        <button
          type="button"
          data-testid="daily-loop-export-ics"
          :disabled="ctaDisabled"
          :class="[DAILY_LOOP_BTN_OUTLINE, 'shrink-0']"
          @click="emit('export-ics')"
        >
          <Calendar class="size-4 shrink-0" aria-hidden="true" />
          <span>{{ busyAction === 'export:ics' ? 'Exporting .ics…' : 'Export .ics schedule' }}</span>
        </button>
      </div>

      <div
        v-if="!hasActiveSubjects"
        data-testid="daily-loop-week-empty"
        class="rounded-xl border border-border bg-card px-4 py-3.5"
      >
        <p class="font-inter text-xs font-medium text-muted-foreground">
          No sessions scheduled this week · 0 active subjects. Resume a subject to populate your timetable.
        </p>
      </div>

      <div
        v-else
        data-testid="daily-loop-week-ribbon"
        aria-label="Weekly schedule summary"
        class="grid grid-cols-1 overflow-hidden rounded-xl border border-border bg-card min-[780px]:grid-cols-7"
      >
        <div
          v-for="cell in weekRibbon"
          :key="cell.localDate"
          :data-testid="`daily-loop-ribbon-day-${cell.localDate}`"
          :title="`${cell.fullDayLabel}: ${cell.summaryText}`"
          :class="[
            'flex min-w-0 flex-row flex-wrap items-baseline justify-between gap-1 border-b border-border px-3 py-2 last:border-b-0 min-[780px]:flex-col min-[780px]:justify-start min-[780px]:border-r min-[780px]:border-b-0 min-[780px]:px-2 min-[780px]:py-2.5 min-[780px]:last:border-r-0',
            cell.isToday ? 'bg-[var(--learn-evidence)]' : '',
          ]"
        >
          <span class="font-inter text-xs font-medium leading-normal text-foreground">
            {{ cell.shortDayLabel }}
          </span>
          <span class="font-inter text-xs font-medium leading-normal text-muted-foreground tabular-nums [overflow-wrap:anywhere]">
            {{ cell.summaryText }}
          </span>
        </div>
      </div>

      <p
        v-if="lastIcsExport"
        data-testid="daily-loop-ics-status"
        class="font-inter text-xs font-medium text-muted-foreground"
      >
        Last calendar export: {{ lastIcsExport.filename }} ({{ lastIcsExport.eventCount }} {{ lastIcsExport.eventCount === 1 ? 'session' : 'sessions' }} · RFC 5545)
      </p>
    </div>

    <div
      v-if="!hasActiveSubjects && preservedMisconception"
      data-testid="daily-loop-preserved-misconception"
      class="rounded-xl border border-border bg-card p-5"
    >
      <span class="font-inter text-xs font-medium text-muted-foreground">
        How you're learning · Layer 2 Misconception register (preserved while paused)
      </span>
      <p class="mt-1.5 text-sm font-medium leading-[1.6] text-foreground break-words [overflow-wrap:anywhere]">
        {{ preservedMisconception.tag }} — seen {{ preservedMisconception.recurrenceCount }}×
      </p>
      <p
        v-if="preservedMisconception.subjectTitle"
        class="mt-1 font-inter text-xs font-medium text-muted-foreground break-words [overflow-wrap:anywhere]"
      >
        {{ preservedMisconception.subjectTitle }}
      </p>
    </div>
  </article>
</template>
