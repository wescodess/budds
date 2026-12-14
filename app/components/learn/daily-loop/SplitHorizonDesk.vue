<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import {
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  CircleAlert,
  Clock,
  X,
} from '@lucide/vue'
import type {
  CrossSubjectTimetableResult,
  DailyEnergyPlanResult,
  M2DailyEnergyMode,
  M2MisconceptionStatus,
  M2SubjectLifecycle,
  M2SubjectPriority,
  MissedSessionReflowResult,
} from '~~/shared/learn-m2-timetable'
import type { M2ParentPostAdvanceLifecycle } from '~~/shared/learn-m2-expanding-maps'
import type {
  DailyLoopActionFeedback,
  DailyLoopFeasibilityPreviewState,
} from '~/composables/useLearnDailyLoop'
import {
  DAILY_LOOP_BTN_GHOST,
  DAILY_LOOP_BTN_OUTLINE,
  formatLocalDateShort,
  type DailyLoopFeasibilityTradeoffOption,
  type DailyLoopIcsExportDto,
  type DailyLoopMisconceptionItemDto,
  type DailyLoopMisconceptionRegisterDto,
  type DailyLoopPane,
  type DailyLoopPortfolioSubjectDto,
  type DailyLoopProgressionProposalDto,
  type DailyLoopWeekRibbonCell,
  type DailyLoopWeeklyBudgetProfileDto,
  type DailyLoopWeeklyBudgetSummaryDto,
  type DailyLoopWeeklyReviewSummaryDto,
} from '~/utils/learn-daily-loop'
import DailyLoopIndex from './DailyLoopIndex.vue'
import PortfolioTradeoffPane from './PortfolioTradeoffPane.vue'
import TodayBriefingPane from './TodayBriefingPane.vue'
import WeeklyReviewPane from './WeeklyReviewPane.vue'

const props = defineProps<{
  checkingAccess: boolean
  loading: boolean
  busyAction: string | null
  ctaDisabled: boolean
  activePane: DailyLoopPane
  selectedSubjectId: string | null
  todayLocalDate: string
  activeEnergyMode: M2DailyEnergyMode
  activeEnergyPlan: DailyEnergyPlanResult | null
  subjects: readonly DailyLoopPortfolioSubjectDto[]
  weeklyBudget: DailyLoopWeeklyBudgetProfileDto | null
  budgetSummary: DailyLoopWeeklyBudgetSummaryDto | null
  timetable: CrossSubjectTimetableResult | null
  weekRibbon: readonly DailyLoopWeekRibbonCell[]
  weeklyReview: DailyLoopWeeklyReviewSummaryDto | null
  misconceptionRegister: DailyLoopMisconceptionRegisterDto | null
  misconceptionFilter: 'all' | M2MisconceptionStatus
  reflowState: {
    applied: boolean
    deferred: boolean
    inventoryTruncated: boolean
    result: MissedSessionReflowResult | null
  }
  feasibilityPreview: DailyLoopFeasibilityPreviewState | null
  tradeoffOptions: readonly DailyLoopFeasibilityTradeoffOption[]
  selectedTradeoffId: string | null
  easingDecision: 'accepted' | 'kept' | null
  acceptedEasingTargetMinutes: number | null
  confirmedPracticeKeys: Readonly<Record<string, boolean>>
  expandingMapsDisabledByServer: boolean
  progressionProposals: Readonly<Record<string, DailyLoopProgressionProposalDto>>
  progressionLoadingIds: Readonly<Record<string, boolean>>
  withdrawnLockedSubjectIds: readonly string[]
  lastIcsExport: DailyLoopIcsExportDto | null
  syncError: string | null
  actionFeedback: DailyLoopActionFeedback | null
  liveAnnouncement: string
  todaySessionTitle?: string | null
  todaySessionLearningVoidId?: string | null
  todaySessionId?: string | null
  todaySessionBriefing?: string | null
}>()

const emit = defineEmits<{
  'select-pane': [pane: DailyLoopPane, focusSubjectId?: string | null]
  'select-energy': [mode: M2DailyEnergyMode]
  'retry-sync': []
  'clear-feedback': []
  'start-session': [payload: { learningVoidId?: string, studySessionId?: string, plannedMinutes: number }]
  'apply-reflow': []
  'defer-reflow': []
  'export-ics': []
  'select-tradeoff': [optionId: string]
  'confirm-tradeoff': []
  'cancel-tradeoff': []
  'preview-activation': [subject: DailyLoopPortfolioSubjectDto]
  'update-subject': [payload: {
    learningVoidId: string
    lifecycle: M2SubjectLifecycle
    priority: M2SubjectPriority
    targetWeeklyMinutes?: number
  }]
  'save-weekly-budget': [weeklyMinutesCap: number]
  'load-progression': [learningVoidId: string]
  'move-to-maintenance': [learningVoidId: string]
  'advance-next-level': [payload: {
    learningVoidId: string
    parentLifecycleAfterAdvance: M2ParentPostAdvanceLifecycle
  }]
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

const mobileIndexExpanded = ref(false)
const todayPaneRef = ref<{ focusHeading: () => void } | null>(null)
const portfolioPaneRef = ref<{ focusHeading: () => void } | null>(null)
const reviewPaneRef = ref<{ focusHeading: () => void } | null>(null)

const hasHydratedData = computed(() =>
  props.budgetSummary !== null
  || props.timetable !== null
  || props.weeklyReview !== null
  || props.subjects.length > 0,
)

const preservedMisconception = computed<DailyLoopMisconceptionItemDto | null>(() => {
  const items = props.misconceptionRegister?.items ?? []
  return items.find(i => i.status !== 'resolved') ?? items[0] ?? null
})

const activeMobileHeading = computed(() => {
  if (props.activePane === 'portfolio') return 'Portfolio & Tradeoffs'
  if (props.activePane === 'review') return 'Weekly Review & Misconceptions'
  return `Today · ${formatLocalDateShort(props.todayLocalDate)}`
})

async function focusActivePaneHeading() {
  await nextTick()
  if (props.activePane === 'today') {
    todayPaneRef.value?.focusHeading()
  }
  else if (props.activePane === 'portfolio') {
    portfolioPaneRef.value?.focusHeading()
  }
  else {
    reviewPaneRef.value?.focusHeading()
  }
}

function handleSelectPane(pane: DailyLoopPane, focusSubjectId?: string | null) {
  mobileIndexExpanded.value = false
  emit('select-pane', pane, focusSubjectId)
}

function handleSelectSubject(subject: DailyLoopPortfolioSubjectDto) {
  mobileIndexExpanded.value = false
  if (subject.lifecycle === 'paused') {
    emit('preview-activation', subject)
  }
  else {
    emit('select-pane', 'portfolio', subject.learningVoidId)
  }
}

// Move keyboard focus to the newly active pane heading on every pane transition,
// including async transitions such as clicking a paused subject to preview feasibility.
watch(() => props.activePane, (nextPane, prevPane) => {
  if (nextPane !== prevPane) {
    void focusActivePaneHeading()
  }
})

// Keep keyboard focus anchored if a sync error strip disappears after retry.
watch(() => props.syncError, (nextError, prevError) => {
  if (prevError && !nextError) {
    if (typeof document !== 'undefined' && (!document.activeElement || document.activeElement === document.body)) {
      void focusActivePaneHeading()
    }
  }
})

function feedbackBorderClass(tone: DailyLoopActionFeedback['tone']): string {
  switch (tone) {
    case 'success':
      return 'border-l-[var(--learn-success)]'
    case 'attention':
      return 'border-l-[var(--learn-attention)]'
    case 'error':
      return 'border-l-[var(--learn-error)]'
    case 'primary':
      return 'border-l-primary'
  }
}
</script>

<template>
  <div
    data-testid="daily-loop-split-horizon"
    class="grid min-h-full w-full min-w-0 flex-1 grid-cols-1 overflow-x-clip bg-background text-foreground min-[960px]:grid-cols-[304px_minmax(0,1fr)]"
  >
    <section
      aria-label="Daily loop navigation"
      data-testid="daily-loop-index-column"
      class="flex min-w-0 flex-col gap-4 border-b border-border bg-background px-4 py-3.5 min-[960px]:border-r min-[960px]:border-b-0 min-[960px]:px-3.5 min-[960px]:pt-5 min-[960px]:pb-10"
    >
      <div
        data-testid="daily-loop-mobile-bar"
        class="flex items-center justify-between gap-2.5 min-[960px]:hidden"
      >
        <div class="min-w-0 flex-1">
          <p
            data-testid="daily-loop-mobile-current"
            class="truncate text-sm font-medium text-foreground"
          >
            {{ activeMobileHeading }}
          </p>
          <p class="font-inter text-xs font-medium text-muted-foreground">
            Switch desk view
          </p>
        </div>
        <button
          type="button"
          data-testid="daily-loop-mobile-index-toggle"
          :aria-expanded="mobileIndexExpanded ? 'true' : 'false'"
          aria-controls="daily-loop-index-body"
          :class="['shrink-0', DAILY_LOOP_BTN_OUTLINE]"
          @click="mobileIndexExpanded = !mobileIndexExpanded"
        >
          <span>{{ mobileIndexExpanded ? 'Hide index' : 'Browse index' }}</span>
          <ChevronUp v-if="mobileIndexExpanded" class="size-4 shrink-0" aria-hidden="true" />
          <ChevronDown v-else class="size-4 shrink-0" aria-hidden="true" />
        </button>
      </div>

      <div
        id="daily-loop-index-body"
        :class="[
          'min-w-0 flex-col gap-4',
          mobileIndexExpanded ? 'flex' : 'hidden min-[960px]:flex',
        ]"
      >
        <DailyLoopIndex
          :active-pane="activePane"
          :selected-subject-id="selectedSubjectId"
          :today-local-date="todayLocalDate"
          :active-energy-mode="activeEnergyMode"
          :active-energy-plan="activeEnergyPlan"
          :subjects="subjects"
          :budget-summary="budgetSummary"
          :has-overlaps="Boolean(timetable?.hasOverlaps)"
          :persisted-conflict-count="timetable?.persistedConflictCount ?? 0"
          :feasibility-preview="feasibilityPreview"
          :weekly-review="weeklyReview"
          :misconception-register="misconceptionRegister"
          :cta-disabled="ctaDisabled"
          @select-pane="handleSelectPane"
          @select-energy="emit('select-energy', $event)"
          @select-subject="handleSelectSubject"
        />
      </div>
    </section>

    <section
      aria-label="Focused study desk"
      data-testid="daily-loop-desk"
      class="flex w-full min-w-0 max-w-[820px] flex-col gap-5 px-3 py-4 sm:px-8 sm:pt-7 sm:pb-16"
    >
      <p
        aria-live="polite"
        data-testid="daily-loop-live-region"
        data-tone="neutral"
        class="sr-only"
      >
        {{ liveAnnouncement }}
      </p>

      <div
        v-if="checkingAccess"
        role="status"
        aria-live="polite"
        data-testid="daily-loop-access-pending"
        class="flex items-start gap-2.5 rounded-r-lg border border-border border-l-[3px] border-l-[var(--learn-attention)] bg-card px-3.5 py-3"
      >
        <Clock class="mt-0.5 size-5 shrink-0 text-[var(--learn-attention)]" aria-hidden="true" />
        <div class="min-w-0">
          <p class="text-sm font-medium text-foreground">
            Checking access…
          </p>
          <p class="text-sm text-muted-foreground">
            Study actions unlock as soon as your account access is confirmed.
          </p>
        </div>
      </div>

      <div
        v-if="syncError"
        role="alert"
        data-testid="daily-loop-sync-error"
        class="flex flex-wrap items-start justify-between gap-x-3.5 gap-y-2.5 rounded-r-lg border border-border border-l-[3px] border-l-[var(--learn-error)] bg-card px-3.5 py-3"
      >
        <div class="flex min-w-0 flex-1 basis-[220px] items-start gap-2.5">
          <CircleAlert class="mt-0.5 size-5 shrink-0 text-[var(--learn-error)]" aria-hidden="true" />
          <div class="min-w-0">
            <p class="text-sm font-medium leading-[1.6] text-foreground">
              Could not sync your weekly timetable right now
            </p>
            <p class="text-sm leading-[1.6] text-muted-foreground [overflow-wrap:anywhere]">
              {{ syncError }}
            </p>
          </div>
        </div>
        <button
          type="button"
          data-testid="daily-loop-retry-sync"
          :disabled="ctaDisabled || loading"
          :class="[DAILY_LOOP_BTN_OUTLINE, 'shrink-0']"
          @click="emit('retry-sync')"
        >
          {{ loading ? 'Retrying…' : 'Retry sync' }}
        </button>
      </div>

      <div
        v-if="actionFeedback"
        :role="actionFeedback.tone === 'error' ? 'alert' : 'status'"
        data-testid="daily-loop-action-feedback"
        :class="[
          'flex items-start justify-between gap-3 rounded-r-lg border border-border border-l-[3px] bg-card px-3.5 py-3',
          feedbackBorderClass(actionFeedback.tone),
        ]"
      >
        <div class="flex min-w-0 flex-1 items-start gap-2.5">
          <CheckCircle2
            v-if="actionFeedback.tone === 'success'"
            class="mt-0.5 size-5 shrink-0 text-green-700 dark:text-green-400"
            aria-hidden="true"
          />
          <CircleAlert
            v-else-if="actionFeedback.tone === 'error'"
            class="mt-0.5 size-5 shrink-0 text-[var(--learn-error)]"
            aria-hidden="true"
          />
          <CircleAlert
            v-else-if="actionFeedback.tone === 'attention'"
            class="mt-0.5 size-5 shrink-0 text-[var(--learn-attention)]"
            aria-hidden="true"
          />
          <Clock
            v-else
            class="mt-0.5 size-5 shrink-0 text-primary"
            aria-hidden="true"
          />
          <p class="min-w-0 text-sm font-medium leading-[1.6] text-foreground [overflow-wrap:anywhere]">
            {{ actionFeedback.message }}
          </p>
        </div>
        <button
          type="button"
          aria-label="Dismiss status message"
          data-testid="daily-loop-dismiss-feedback"
          :class="[DAILY_LOOP_BTN_GHOST, 'shrink-0']"
          @click="emit('clear-feedback')"
        >
          <X class="size-4" aria-hidden="true" />
        </button>
      </div>

      <div
        v-if="loading && !hasHydratedData && !syncError"
        role="status"
        aria-live="polite"
        data-testid="daily-loop-loading"
        class="flex items-center gap-2.5 rounded-xl border border-border bg-card p-5"
      >
        <Clock class="size-5 shrink-0 text-[var(--learn-attention)]" aria-hidden="true" />
        <p class="text-sm font-medium text-foreground">
          Loading your weekly study desk…
        </p>
      </div>

      <TodayBriefingPane
        v-else-if="activePane === 'today'"
        ref="todayPaneRef"
        :today-local-date="todayLocalDate"
        :active-energy-mode="activeEnergyMode"
        :active-energy-plan="activeEnergyPlan"
        :subjects="subjects"
        :timetable="timetable"
        :week-ribbon="weekRibbon"
        :weekly-review="weeklyReview"
        :reflow-state="reflowState"
        :preserved-misconception="preservedMisconception"
        :last-ics-export="lastIcsExport"
        :today-session-title="todaySessionTitle"
        :today-session-learning-void-id="todaySessionLearningVoidId"
        :today-session-id="todaySessionId"
        :today-session-briefing="todaySessionBriefing"
        :busy-action="busyAction"
        :cta-disabled="ctaDisabled"
        @start-session="emit('start-session', $event)"
        @apply-reflow="emit('apply-reflow')"
        @defer-reflow="emit('defer-reflow')"
        @open-portfolio="handleSelectPane('portfolio', $event)"
        @export-ics="emit('export-ics')"
      />

      <PortfolioTradeoffPane
        v-else-if="activePane === 'portfolio'"
        ref="portfolioPaneRef"
        :subjects="subjects"
        :selected-subject-id="selectedSubjectId"
        :weekly-budget="weeklyBudget"
        :budget-summary="budgetSummary"
        :feasibility-preview="feasibilityPreview"
        :tradeoff-options="tradeoffOptions"
        :selected-tradeoff-id="selectedTradeoffId"
        :expanding-maps-disabled-by-server="expandingMapsDisabledByServer"
        :progression-proposals="progressionProposals"
        :progression-loading-ids="progressionLoadingIds"
        :withdrawn-locked-subject-ids="withdrawnLockedSubjectIds"
        :busy-action="busyAction"
        :cta-disabled="ctaDisabled"
        @select-tradeoff="emit('select-tradeoff', $event)"
        @confirm-tradeoff="emit('confirm-tradeoff')"
        @cancel-tradeoff="emit('cancel-tradeoff')"
        @preview-activation="emit('preview-activation', $event)"
        @update-subject="emit('update-subject', $event)"
        @save-weekly-budget="emit('save-weekly-budget', $event)"
        @load-progression="emit('load-progression', $event)"
        @move-to-maintenance="emit('move-to-maintenance', $event)"
        @advance-next-level="emit('advance-next-level', $event)"
      />

      <WeeklyReviewPane
        v-else
        ref="reviewPaneRef"
        :weekly-review="weeklyReview"
        :misconception-register="misconceptionRegister"
        :misconception-filter="misconceptionFilter"
        :easing-decision="easingDecision"
        :accepted-easing-target-minutes="acceptedEasingTargetMinutes"
        :confirmed-practice-keys="confirmedPracticeKeys"
        :busy-action="busyAction"
        :cta-disabled="ctaDisabled"
        @update:misconception-filter="emit('update:misconceptionFilter', $event)"
        @accept-lighter-week="emit('accept-lighter-week')"
        @keep-pace="emit('keep-pace')"
        @update-misconception-status="emit('update-misconception-status', $event)"
        @confirm-practice="emit('confirm-practice', $event)"
        @open-subject-practice="emit('open-subject-practice', $event)"
        @export-transcript="emit('export-transcript', $event)"
      />
    </section>
  </div>
</template>
