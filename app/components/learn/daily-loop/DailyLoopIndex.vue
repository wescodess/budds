<script setup lang="ts">
import { computed } from 'vue'
import {
  Archive,
  CheckCircle2,
  CircleAlert,
  CircleDot,
  Clock,
  PauseCircle,
  Sun,
} from '@lucide/vue'
import {
  M2_ENERGY_MODE_MINUTES,
  type DailyEnergyPlanResult,
  type M2DailyEnergyMode,
} from '~~/shared/learn-m2-timetable'
import type { DailyLoopFeasibilityPreviewState } from '~/composables/useLearnDailyLoop'
import {
  DAILY_LOOP_FOCUS_RING,
  formatBudgetMinutes,
  formatEnergyModeShortLabel,
  formatLifecycleLabel,
  formatMinutesCompact,
  formatPriorityLabel,
  formatWeekdayOnly,
  type DailyLoopMisconceptionRegisterDto,
  type DailyLoopPane,
  type DailyLoopPortfolioSubjectDto,
  type DailyLoopWeeklyBudgetSummaryDto,
  type DailyLoopWeeklyReviewSummaryDto,
} from '~/utils/learn-daily-loop'

const props = defineProps<{
  activePane: DailyLoopPane
  selectedSubjectId: string | null
  todayLocalDate: string
  activeEnergyMode: M2DailyEnergyMode
  activeEnergyPlan: DailyEnergyPlanResult | null
  subjects: readonly DailyLoopPortfolioSubjectDto[]
  budgetSummary: DailyLoopWeeklyBudgetSummaryDto | null
  hasOverlaps: boolean
  persistedConflictCount: number
  feasibilityPreview: DailyLoopFeasibilityPreviewState | null
  weeklyReview: DailyLoopWeeklyReviewSummaryDto | null
  misconceptionRegister: DailyLoopMisconceptionRegisterDto | null
  ctaDisabled: boolean
}>()

const emit = defineEmits<{
  'select-pane': [pane: DailyLoopPane, focusSubjectId?: string | null]
  'select-energy': [mode: M2DailyEnergyMode]
  'select-subject': [subject: DailyLoopPortfolioSubjectDto]
}>()

const ENERGY_MODES: readonly M2DailyEnergyMode[] = ['full_45', 'standard_25', 'minimum_15']

const activeOrMaintenanceSubjects = computed(() =>
  props.subjects.filter(s => s.lifecycle === 'active' || s.lifecycle === 'maintenance'),
)

const hasActiveSubjects = computed(() => activeOrMaintenanceSubjects.value.length > 0)

const budgetSummaryLine = computed(() => {
  const cap = props.budgetSummary?.effectiveWeeklyBudgetMinutes ?? 300
  const allocated = props.budgetSummary?.allocatedMinutes ?? 0

  if (props.feasibilityPreview && props.feasibilityPreview.feasibility.status !== 'fits_within_budget') {
    const f = props.feasibilityPreview.feasibility
    return `${formatBudgetMinutes(f.totalRequestedMinutes)} / ${formatBudgetMinutes(f.effectiveWeeklyBudgetMinutes)} · Over by ${formatMinutesCompact(f.deficitMinutes)}`
  }
  if (!hasActiveSubjects.value) {
    return `0h 00m / ${formatBudgetMinutes(cap)} · 0 active subjects`
  }
  const overlapText = props.hasOverlaps
    ? `${props.persistedConflictCount} ${props.persistedConflictCount === 1 ? 'conflict' : 'conflicts'}`
    : '0 overlaps'
  return `${formatBudgetMinutes(allocated)} / ${formatBudgetMinutes(cap)} weekly budget · ${overlapText}`
})

const todayIndexSubtitle = computed(() => {
  if (!hasActiveSubjects.value) return '0 active subjects'
  const plan = props.activeEnergyPlan
  if (plan && plan.selectedItems.length === 0 && plan.plannedMinutes === 0) {
    return 'No open sessions remaining'
  }
  if (props.activeEnergyMode === 'minimum_15') {
    const mins = plan?.plannedMinutes || M2_ENERGY_MODE_MINUTES.minimum_15
    return `Minimum Day · ${mins}m`
  }
  if (plan && plan.selectedItems.length > 1) {
    const first = plan.selectedItems[0]!
    const second = plan.selectedItems[1]!
    return `${first.subjectTitle.split(/\s+/u)[0]} ${first.plannedMinutes}m + ${second.subjectTitle.split(/\s+/u)[0]} ${second.plannedMinutes}m · ${plan.plannedMinutes}m`
  }
  if (plan && plan.selectedItems.length === 1) {
    const first = plan.selectedItems[0]!
    return `${first.subjectTitle} · ${first.plannedMinutes}m`
  }
  const leadSubject = activeOrMaintenanceSubjects.value[0]
  const targetMins = M2_ENERGY_MODE_MINUTES[props.activeEnergyMode]
  return leadSubject ? `${leadSubject.title} · ${targetMins}m` : `${targetMins}m planned`
})

const reviewIndexSubtitle = computed(() => {
  const actual = props.weeklyReview?.actualActiveStudyMinutes ?? 0
  const planned = props.weeklyReview?.plannedMinutes ?? 0
  const activePatterns = props.misconceptionRegister?.activeCount ?? 0
  return `${actual}m / ${planned}m · ${activePatterns} active ${activePatterns === 1 ? 'pattern' : 'patterns'}`
})

const reviewNeedsAttention = computed(() =>
  (props.misconceptionRegister?.activeCount ?? 0) > 0
  || Boolean(props.weeklyReview?.shouldSuggestEasing),
)

function subjectSubtitle(subject: DailyLoopPortfolioSubjectDto): string {
  if (subject.lifecycle === 'paused') {
    return 'Paused · Activate to preview tradeoff'
  }
  if (subject.lifecycle === 'archived') {
    return 'Archived · Prior proofs preserved'
  }
  const mins = subject.targetWeeklyMinutes ?? subject.weeklyAllocatedMinutes
  const minsLabel = mins > 0 ? `${formatBudgetMinutes(mins)}/wk` : 'Flexible'
  return `${formatLifecycleLabel(subject.lifecycle)} · ${formatPriorityLabel(subject.priority)} · ${minsLabel}`
}

function subjectIcon(subject: DailyLoopPortfolioSubjectDto) {
  if (subject.lifecycle === 'paused') return PauseCircle
  if (subject.lifecycle === 'archived') return Archive
  if (subject.lifecycle === 'maintenance') return Clock
  if (subject.priority === 'high') return CheckCircle2
  return CircleDot
}

function subjectIconTone(subject: DailyLoopPortfolioSubjectDto): string {
  if (subject.lifecycle === 'active' && subject.priority === 'high') {
    return 'text-green-700 dark:text-green-400'
  }
  if (subject.lifecycle === 'active') {
    return 'text-primary'
  }
  return 'text-muted-foreground'
}

function isSubjectSelected(subject: DailyLoopPortfolioSubjectDto): boolean {
  return props.activePane === 'portfolio' && props.selectedSubjectId === subject.learningVoidId
}
</script>

<template>
  <nav
    aria-label="Daily loop and subject index"
    data-testid="daily-loop-index"
    class="flex min-w-0 flex-col gap-4"
  >
    <div class="flex min-w-0 flex-col gap-1 px-1.5">
      <h1
        data-testid="daily-loop-heading"
        class="font-dm-sans text-xl font-bold leading-[1.32] tracking-[-0.015em] text-foreground [overflow-wrap:anywhere]"
      >
        Daily loop
      </h1>
      <p
        data-testid="daily-loop-index-budget"
        class="font-inter text-xs font-medium leading-normal text-muted-foreground tabular-nums [overflow-wrap:anywhere]"
      >
        {{ budgetSummaryLine }}
      </p>
    </div>

    <div
      v-if="hasActiveSubjects"
      data-testid="daily-loop-energy-group"
      class="flex min-w-0 flex-col gap-1"
    >
      <span class="px-2.5 py-0.5 font-inter text-xs font-medium leading-normal text-muted-foreground">
        Today's energy
      </span>
      <div
        role="group"
        aria-label="Energy selector for today"
        class="grid grid-cols-3 gap-1 px-1"
      >
        <button
          v-for="mode in ENERGY_MODES"
          :key="mode"
          type="button"
          :data-testid="`daily-loop-energy-${mode}`"
          :aria-pressed="activeEnergyMode === mode ? 'true' : 'false'"
          :disabled="ctaDisabled"
          :class="[
            'min-h-11 rounded-lg border px-1 py-1.5 text-center font-inter text-xs leading-tight transition-colors disabled:cursor-not-allowed disabled:opacity-50 motion-reduce:transition-none',
            DAILY_LOOP_FOCUS_RING,
            activeEnergyMode === mode
              ? 'border-primary bg-[var(--learn-evidence)] font-semibold text-foreground'
              : 'border-input bg-background font-medium text-muted-foreground hover:bg-secondary hover:text-foreground',
          ]"
          @click="emit('select-energy', mode)"
        >
          {{ formatEnergyModeShortLabel(mode) }}
        </button>
      </div>
    </div>

    <div class="flex min-w-0 flex-col gap-1">
      <span class="px-2.5 py-0.5 font-inter text-xs font-medium leading-normal text-muted-foreground">
        Today
      </span>
      <button
        type="button"
        data-testid="daily-loop-nav-today"
        :aria-current="activePane === 'today' ? 'page' : undefined"
        :class="[
          'flex min-h-11 w-full min-w-0 items-start justify-between gap-2 rounded-lg border px-2.5 py-2.5 text-left transition-colors motion-reduce:transition-none',
          DAILY_LOOP_FOCUS_RING,
          activePane === 'today'
            ? 'border-primary bg-[var(--learn-evidence)] text-foreground'
            : 'border-transparent text-foreground hover:bg-secondary',
        ]"
        @click="emit('select-pane', 'today')"
      >
        <span class="flex min-w-0 flex-1 flex-col gap-0.5">
          <span class="text-[13px] font-medium leading-[1.4] text-foreground [overflow-wrap:anywhere]">
            {{ formatWeekdayOnly(todayLocalDate) }} briefing
          </span>
          <span
            data-testid="daily-loop-nav-today-sub"
            class="font-inter text-xs font-medium leading-normal text-muted-foreground tabular-nums [overflow-wrap:anywhere]"
          >
            {{ todayIndexSubtitle }}
          </span>
        </span>
        <Sun class="mt-0.5 size-4 shrink-0 text-primary" aria-hidden="true" />
      </button>
    </div>

    <div class="flex min-w-0 flex-col gap-1 border-t border-border pt-3">
      <div class="flex items-center justify-between gap-2 pl-2.5 pr-1">
        <span class="font-inter text-xs font-medium leading-normal text-muted-foreground">
          Subject portfolio
        </span>
        <button
          type="button"
          data-testid="daily-loop-nav-portfolio"
          :aria-current="activePane === 'portfolio' && !selectedSubjectId ? 'page' : undefined"
          :class="[
            'inline-flex min-h-11 items-center rounded-lg px-2.5 font-inter text-xs font-medium text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground motion-reduce:transition-none',
            DAILY_LOOP_FOCUS_RING,
          ]"
          @click="emit('select-pane', 'portfolio', null)"
        >
          Manage
        </button>
      </div>

      <p
        v-if="subjects.length === 0"
        data-testid="daily-loop-index-subjects-empty"
        class="px-2.5 py-2 font-inter text-xs font-medium leading-normal text-muted-foreground"
      >
        No subjects in your portfolio yet.
      </p>

      <button
        v-for="subject in subjects"
        :key="subject.learningVoidId"
        type="button"
        :data-testid="`daily-loop-index-subject-${subject.learningVoidId}`"
        :aria-current="isSubjectSelected(subject) ? 'page' : undefined"
        :class="[
          'flex min-h-11 w-full min-w-0 items-start justify-between gap-2 rounded-lg border px-2.5 py-2.5 text-left transition-colors motion-reduce:transition-none',
          DAILY_LOOP_FOCUS_RING,
          isSubjectSelected(subject)
            ? 'border-primary bg-[var(--learn-evidence)] text-foreground'
            : 'border-transparent text-foreground hover:bg-secondary',
        ]"
        @click="emit('select-subject', subject)"
      >
        <span class="flex min-w-0 flex-1 flex-col gap-0.5">
          <span class="text-[13px] font-medium leading-[1.4] text-foreground break-words [overflow-wrap:anywhere]">
            {{ subject.title }}
          </span>
          <span class="font-inter text-xs font-medium leading-normal text-muted-foreground tabular-nums break-words [overflow-wrap:anywhere]">
            {{ subjectSubtitle(subject) }}
          </span>
        </span>
        <component
          :is="subjectIcon(subject)"
          :class="['mt-0.5 size-4 shrink-0', subjectIconTone(subject)]"
          aria-hidden="true"
        />
      </button>
    </div>

    <div class="flex min-w-0 flex-col gap-1 border-t border-border pt-3">
      <span class="px-2.5 py-0.5 font-inter text-xs font-medium leading-normal text-muted-foreground">
        Reflection &amp; How you're learning
      </span>
      <button
        type="button"
        data-testid="daily-loop-nav-review"
        :aria-current="activePane === 'review' ? 'page' : undefined"
        :class="[
          'flex min-h-11 w-full min-w-0 items-start justify-between gap-2 rounded-lg border px-2.5 py-2.5 text-left transition-colors motion-reduce:transition-none',
          DAILY_LOOP_FOCUS_RING,
          activePane === 'review'
            ? 'border-primary bg-[var(--learn-evidence)] text-foreground'
            : 'border-transparent text-foreground hover:bg-secondary',
        ]"
        @click="emit('select-pane', 'review')"
      >
        <span class="flex min-w-0 flex-1 flex-col gap-0.5">
          <span class="text-[13px] font-medium leading-[1.4] text-foreground [overflow-wrap:anywhere]">
            Weekly review &amp; Misconceptions
          </span>
          <span
            data-testid="daily-loop-nav-review-sub"
            class="font-inter text-xs font-medium leading-normal text-muted-foreground tabular-nums [overflow-wrap:anywhere]"
          >
            {{ reviewIndexSubtitle }}
          </span>
        </span>
        <CircleAlert
          v-if="reviewNeedsAttention"
          class="mt-0.5 size-4 shrink-0 text-[var(--learn-attention)]"
          aria-hidden="true"
        />
        <CheckCircle2
          v-else
          class="mt-0.5 size-4 shrink-0 text-green-700 dark:text-green-400"
          aria-hidden="true"
        />
      </button>
    </div>
  </nav>
</template>
