<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import {
  AlertTriangle,
  CheckCircle2,
  CircleAlert,
  Layers,
} from '@lucide/vue'
import type {
  M2SubjectLifecycle,
  M2SubjectPriority,
} from '~~/shared/learn-m2-timetable'
import type { M2ParentPostAdvanceLifecycle } from '~~/shared/learn-m2-expanding-maps'
import type { DailyLoopFeasibilityPreviewState } from '~/composables/useLearnDailyLoop'
import {
  DAILY_LOOP_BTN_GHOST,
  DAILY_LOOP_BTN_OUTLINE,
  DAILY_LOOP_BTN_PRIMARY,
  DAILY_LOOP_FOCUS_RING,
  DAILY_LOOP_SELECT,
  DAILY_LOOP_STATUS_PILL,
  formatBlockingReasonLabel,
  formatBudgetMinutes,
  formatDepthLabel,
  formatMinutesCompact,
  formatSlotDateTime,
  type DailyLoopFeasibilityTradeoffOption,
  type DailyLoopPortfolioSubjectDto,
  type DailyLoopProgressionProposalDto,
  type DailyLoopWeeklyBudgetProfileDto,
  type DailyLoopWeeklyBudgetSummaryDto,
} from '~/utils/learn-daily-loop'

const props = defineProps<{
  subjects: readonly DailyLoopPortfolioSubjectDto[]
  selectedSubjectId: string | null
  weeklyBudget: DailyLoopWeeklyBudgetProfileDto | null
  budgetSummary: DailyLoopWeeklyBudgetSummaryDto | null
  feasibilityPreview: DailyLoopFeasibilityPreviewState | null
  tradeoffOptions: readonly DailyLoopFeasibilityTradeoffOption[]
  selectedTradeoffId: string | null
  expandingMapsDisabledByServer: boolean
  progressionProposals: Readonly<Record<string, DailyLoopProgressionProposalDto>>
  progressionLoadingIds: Readonly<Record<string, boolean>>
  withdrawnLockedSubjectIds: readonly string[]
  busyAction: string | null
  ctaDisabled: boolean
}>()

const emit = defineEmits<{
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
}>()

const headingRef = ref<HTMLElement | null>(null)
defineExpose({
  focusHeading: () => headingRef.value?.focus(),
})

const BUDGET_PRESETS = [90, 120, 180, 240, 300, 345, 360, 420, 480, 600] as const

const draftWeeklyCap = ref<number>(
  props.weeklyBudget?.weeklyMinutesCap
  ?? props.budgetSummary?.effectiveWeeklyBudgetMinutes
  ?? 300,
)

watch(
  () => props.weeklyBudget?.weeklyMinutesCap ?? props.budgetSummary?.effectiveWeeklyBudgetMinutes,
  (nextCap) => {
    if (typeof nextCap === 'number' && Number.isFinite(nextCap)) {
      draftWeeklyCap.value = nextCap
    }
  },
  { immediate: true },
)

const budgetCapChoices = computed(() => {
  const set = new Set<number>(BUDGET_PRESETS)
  set.add(draftWeeklyCap.value)
  if (props.weeklyBudget?.weeklyMinutesCap) set.add(props.weeklyBudget.weeklyMinutesCap)
  return [...set].sort((a, b) => a - b)
})

const expandedAdvanceSubjectId = ref<string | null>(null)
const postAdvanceLifecycleBySubject = ref<Record<string, M2ParentPostAdvanceLifecycle>>({})

const isOverBudgetPreview = computed(() =>
  props.feasibilityPreview !== null
  && props.feasibilityPreview.feasibility.status !== 'fits_within_budget',
)

const isFitsPreview = computed(() =>
  props.feasibilityPreview !== null
  && props.feasibilityPreview.feasibility.status === 'fits_within_budget',
)

const headerBadge = computed(() => {
  if (isOverBudgetPreview.value && props.feasibilityPreview) {
    const f = props.feasibilityPreview.feasibility
    return {
      tone: 'attention' as const,
      label: `${formatBudgetMinutes(f.totalRequestedMinutes)} / ${formatBudgetMinutes(f.effectiveWeeklyBudgetMinutes)} (+${formatMinutesCompact(f.deficitMinutes)} over)`,
    }
  }
  const allocated = props.budgetSummary?.allocatedMinutes ?? 0
  const cap = props.budgetSummary?.effectiveWeeklyBudgetMinutes ?? props.weeklyBudget?.effectiveWeeklyBudgetMinutes ?? 300
  return {
    tone: 'success' as const,
    label: `${formatBudgetMinutes(allocated)} / ${formatBudgetMinutes(cap)} · Balanced`,
  }
})

const timezone = computed(() =>
  props.weeklyBudget?.timezone ?? props.budgetSummary?.timezone ?? 'UTC',
)

function subjectScheduleCaption(subject: DailyLoopPortfolioSubjectDto): string {
  const mins = subject.targetWeeklyMinutes ?? subject.weeklyAllocatedMinutes
  const minsPart = mins > 0 ? `${formatBudgetMinutes(mins)}/wk` : '0m/wk'
  if (subject.lifecycle === 'paused') {
    return `${minsPart} · Paused — prior mastery rungs stay preserved`
  }
  if (subject.lifecycle === 'archived') {
    return 'Archived — prior mastery rungs stay preserved'
  }
  if (subject.nextScheduledSession) {
    const slot = formatSlotDateTime(subject.nextScheduledSession.scheduledStartAt, timezone.value)
    return `${minsPart} · Next session ${slot}`
  }
  return `${minsPart} · Conflict-free weekly allocation`
}

function handleLifecycleChange(subject: DailyLoopPortfolioSubjectDto, event: Event) {
  const select = event.target as HTMLSelectElement
  const nextLifecycle = select.value as M2SubjectLifecycle
  if (nextLifecycle === subject.lifecycle) return

  // Keep native select aligned with confirmed props so DOM never stays stuck on a rejected mutation.
  select.value = subject.lifecycle

  if (nextLifecycle === 'active' && (subject.lifecycle === 'paused' || subject.lifecycle === 'archived')) {
    emit('preview-activation', subject)
    return
  }

  emit('update-subject', {
    learningVoidId: subject.learningVoidId,
    lifecycle: nextLifecycle,
    priority: subject.priority,
    ...(subject.targetWeeklyMinutes !== null ? { targetWeeklyMinutes: subject.targetWeeklyMinutes } : {}),
  })
}

function handlePriorityChange(subject: DailyLoopPortfolioSubjectDto, event: Event) {
  const select = event.target as HTMLSelectElement
  const nextPriority = select.value as M2SubjectPriority
  if (nextPriority === subject.priority) return
  select.value = subject.priority
  emit('update-subject', {
    learningVoidId: subject.learningVoidId,
    lifecycle: subject.lifecycle,
    priority: nextPriority,
    ...(subject.targetWeeklyMinutes !== null ? { targetWeeklyMinutes: subject.targetWeeklyMinutes } : {}),
  })
}

function getPostAdvanceLifecycle(learningVoidId: string): M2ParentPostAdvanceLifecycle {
  return postAdvanceLifecycleBySubject.value[learningVoidId] ?? 'maintenance'
}

function setPostAdvanceLifecycle(learningVoidId: string, event: Event) {
  const select = event.target as HTMLSelectElement
  postAdvanceLifecycleBySubject.value = {
    ...postAdvanceLifecycleBySubject.value,
    [learningVoidId]: select.value === 'archived' ? 'archived' : 'maintenance',
  }
}

function toggleAdvanceConfirm(learningVoidId: string) {
  expandedAdvanceSubjectId.value = expandedAdvanceSubjectId.value === learningVoidId ? null : learningVoidId
}

function isSubjectWithdrawnLocked(learningVoidId: string): boolean {
  return props.withdrawnLockedSubjectIds.includes(learningVoidId)
}

watch(
  () => props.withdrawnLockedSubjectIds,
  (lockedIds) => {
    if (expandedAdvanceSubjectId.value && lockedIds.includes(expandedAdvanceSubjectId.value)) {
      expandedAdvanceSubjectId.value = null
    }
  },
)

function handleSaveBudget() {
  emit('save-weekly-budget', draftWeeklyCap.value)
}
</script>

<template>
  <article
    data-testid="daily-loop-pane-portfolio"
    class="flex min-w-0 flex-col gap-5"
  >
    <header class="flex flex-wrap items-start justify-between gap-3 border-b border-border pb-4">
      <div class="min-w-0 flex-1 basis-[220px]">
        <span class="font-inter text-xs font-medium leading-normal text-muted-foreground">
          Multi-subject portfolio · Shared weekly availability
        </span>
        <h2
          ref="headingRef"
          tabindex="-1"
          data-testid="daily-loop-portfolio-title"
          class="mt-0.5 font-dm-sans text-[22px] font-bold leading-[1.32] tracking-[-0.015em] text-foreground focus:outline-none [overflow-wrap:anywhere]"
        >
          Weekly budget &amp; feasibility tradeoffs
        </h2>
      </div>
      <span
        data-testid="daily-loop-portfolio-badge"
        :class="[DAILY_LOOP_STATUS_PILL, 'shrink-0 tabular-nums']"
      >
        <span
          :class="headerBadge.tone === 'attention' ? 'text-[var(--learn-attention)]' : 'text-green-700 dark:text-green-400'"
          aria-hidden="true"
        >●</span>
        <span>{{ headerBadge.label }}</span>
      </span>
    </header>

    <template v-if="isOverBudgetPreview && feasibilityPreview">
      <div
        role="status"
        data-testid="daily-loop-tradeoff-strip"
        class="flex flex-wrap items-start justify-between gap-x-3.5 gap-y-2.5 rounded-r-lg border border-border border-l-[3px] border-l-[var(--learn-attention)] bg-card px-3.5 py-3"
      >
        <div class="flex min-w-0 flex-1 basis-[220px] items-start gap-2.5">
          <AlertTriangle class="mt-0.5 size-5 shrink-0 text-[var(--learn-attention)]" aria-hidden="true" />
          <div class="min-w-0">
            <p class="text-sm font-medium leading-[1.6] text-foreground [overflow-wrap:anywhere]">
              Activating {{ feasibilityPreview.candidateTitle }} (+{{ formatMinutesCompact(feasibilityPreview.requestedWeeklyMinutes) }}/wk) exceeds your {{ formatBudgetMinutes(feasibilityPreview.feasibility.effectiveWeeklyBudgetMinutes) }} budget by {{ formatMinutesCompact(feasibilityPreview.feasibility.deficitMinutes) }}
            </p>
            <p class="text-sm leading-[1.6] text-muted-foreground">
              {{ tradeoffOptions.length > 0
                ? 'Choose one conflict-free adjustment below before confirming. Completed history and mastery ladders stay untouched.'
                : 'Completed history and mastery ladders stay untouched while this subject remains paused.' }}
            </p>
          </div>
        </div>
      </div>

      <div
        v-if="tradeoffOptions.length > 0"
        role="group"
        aria-label="Feasibility tradeoff options"
        data-testid="daily-loop-tradeoff-options"
        class="flex flex-col gap-2"
      >
        <button
          v-for="option in tradeoffOptions"
          :key="option.id"
          type="button"
          :data-testid="`daily-loop-tradeoff-option-${option.kind}`"
          :data-option-id="option.id"
          :aria-pressed="selectedTradeoffId === option.id ? 'true' : 'false'"
          :disabled="ctaDisabled"
          :class="[
            'flex min-h-11 w-full flex-wrap items-baseline justify-between gap-x-3 gap-y-1.5 rounded-lg border px-3.5 py-2.5 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-50 motion-reduce:transition-none',
            DAILY_LOOP_FOCUS_RING,
            selectedTradeoffId === option.id
              ? 'border-primary bg-[var(--learn-evidence)] text-foreground'
              : 'border-input bg-background text-foreground hover:bg-secondary',
          ]"
          @click="emit('select-tradeoff', option.id)"
        >
          <span class="text-sm font-medium leading-[1.5] text-foreground [overflow-wrap:anywhere]">
            {{ option.label }}
          </span>
          <span class="font-inter text-xs font-medium text-foreground tabular-nums">
            {{ option.impactLabel }}
          </span>
        </button>
      </div>

      <div
        v-else
        data-testid="daily-loop-tradeoff-no-options"
        class="rounded-xl border border-border bg-card px-4 py-3.5"
      >
        <p class="text-sm font-medium leading-[1.6] text-foreground [overflow-wrap:anywhere]">
          No automatic adjustment covers this weekly overrun
        </p>
        <p class="mt-1 text-sm leading-[1.6] text-muted-foreground [overflow-wrap:anywhere]">
          Lower {{ feasibilityPreview.candidateTitle }}’s weekly target or free additional weekly availability before activating.
        </p>
      </div>

      <div class="flex flex-wrap items-center gap-2.5">
        <button
          v-if="tradeoffOptions.length > 0"
          type="button"
          data-testid="daily-loop-confirm-tradeoff"
          :disabled="ctaDisabled || !selectedTradeoffId"
          :class="[DAILY_LOOP_BTN_PRIMARY, 'w-full sm:w-auto']"
          @click="emit('confirm-tradeoff')"
        >
          {{ busyAction === 'tradeoff:confirm' ? 'Applying tradeoff…' : 'Confirm tradeoff & activate' }}
        </button>
        <button
          type="button"
          data-testid="daily-loop-cancel-tradeoff"
          :disabled="ctaDisabled"
          :class="[DAILY_LOOP_BTN_OUTLINE, 'min-w-0 break-words [overflow-wrap:anywhere]']"
          @click="emit('cancel-tradeoff')"
        >
          <span class="min-w-0 [overflow-wrap:anywhere]">Keep {{ feasibilityPreview.candidateTitle }} paused</span>
        </button>
      </div>
    </template>

    <div
      v-else-if="isFitsPreview && feasibilityPreview"
      role="status"
      data-testid="daily-loop-feasibility-fits"
      class="flex flex-wrap items-center justify-between gap-3 rounded-r-lg border border-border border-l-[3px] border-l-[var(--learn-success)] bg-card px-3.5 py-3"
    >
      <div class="flex min-w-0 flex-1 basis-[220px] items-start gap-2.5">
        <CheckCircle2 class="mt-0.5 size-5 shrink-0 text-green-700 dark:text-green-400" aria-hidden="true" />
        <div class="min-w-0">
          <p class="text-sm font-medium leading-[1.6] text-foreground [overflow-wrap:anywhere]">
            {{ feasibilityPreview.candidateTitle }} fits within your weekly budget
          </p>
          <p class="text-sm leading-[1.6] text-muted-foreground tabular-nums">
            {{ formatMinutesCompact(feasibilityPreview.feasibility.remainingMinutesAfterCandidate) }} remaining after activation · 0 overlaps.
          </p>
        </div>
      </div>
      <div class="flex flex-wrap items-center gap-2">
        <button
          type="button"
          data-testid="daily-loop-confirm-fits"
          :disabled="ctaDisabled"
          :class="[DAILY_LOOP_BTN_PRIMARY, 'min-w-0 break-words [overflow-wrap:anywhere]']"
          @click="emit('confirm-tradeoff')"
        >
          <span class="min-w-0 [overflow-wrap:anywhere]">Activate {{ feasibilityPreview.candidateTitle }}</span>
        </button>
        <button
          type="button"
          data-testid="daily-loop-cancel-fits"
          :disabled="ctaDisabled"
          :class="DAILY_LOOP_BTN_OUTLINE"
          @click="emit('cancel-tradeoff')"
        >
          Cancel
        </button>
      </div>
    </div>

    <div
      data-testid="daily-loop-weekly-budget-bar"
      class="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card px-4 py-3.5"
    >
      <div class="min-w-0 flex-1 basis-[220px]">
        <p class="text-sm font-medium text-foreground">
          Weekly study budget
        </p>
        <p class="font-inter text-xs font-medium text-muted-foreground tabular-nums">
          {{ weeklyBudget?.dailyWindows.length ?? 5 }} availability windows · {{ timezone }} · 0 overlaps enforced
        </p>
      </div>
      <div class="flex flex-wrap items-center gap-2">
        <label class="sr-only" for="daily-loop-weekly-cap-select">Weekly study budget cap</label>
        <select
          id="daily-loop-weekly-cap-select"
          v-model.number="draftWeeklyCap"
          data-testid="daily-loop-weekly-cap-select"
          :disabled="ctaDisabled"
          :class="DAILY_LOOP_SELECT"
        >
          <option
            v-for="mins in budgetCapChoices"
            :key="mins"
            :value="mins"
          >
            {{ formatBudgetMinutes(mins) }} / week
          </option>
        </select>
        <button
          type="button"
          data-testid="daily-loop-save-weekly-budget"
          :disabled="ctaDisabled"
          :class="DAILY_LOOP_BTN_OUTLINE"
          @click="handleSaveBudget"
        >
          {{ busyAction === 'budget:save' ? 'Saving…' : 'Save budget' }}
        </button>
      </div>
    </div>

    <div
      v-if="subjects.length === 0"
      data-testid="daily-loop-portfolio-empty"
      class="rounded-xl border border-border bg-card p-5"
    >
      <p class="text-sm font-medium text-foreground">
        No subjects in your portfolio yet
      </p>
      <p class="mt-1 text-sm text-muted-foreground">
        Create a learning plan to schedule conflict-free weekly study sessions across subjects.
      </p>
    </div>

    <ul
      v-else
      aria-label="Subject lifecycle and priority controls"
      data-testid="daily-loop-subject-list"
      class="list-none border-t border-border"
    >
      <li
        v-for="subject in subjects"
        :key="subject.learningVoidId"
        :data-testid="`daily-loop-subject-row-${subject.learningVoidId}`"
        :class="[
          'flex flex-col gap-2.5 border-b border-border py-3.5 last:border-b-0',
          selectedSubjectId === subject.learningVoidId ? 'bg-[var(--learn-evidence)] px-2.5 -mx-2.5 rounded-lg' : '',
        ]"
      >
        <div class="flex flex-wrap items-start justify-between gap-x-3.5 gap-y-2.5">
          <div class="min-w-0 flex-1 basis-[220px]">
            <p class="text-sm font-medium leading-[1.6] text-foreground break-words [overflow-wrap:anywhere]">
              {{ subject.title }}
            </p>
            <p class="font-inter text-xs font-medium leading-normal text-muted-foreground tabular-nums break-words [overflow-wrap:anywhere]">
              {{ subjectScheduleCaption(subject) }}
            </p>
          </div>

          <div class="flex flex-wrap items-center gap-2">
            <select
              :value="subject.lifecycle"
              :aria-label="`${subject.title} status`"
              :data-testid="`daily-loop-lifecycle-${subject.learningVoidId}`"
              :disabled="ctaDisabled"
              :class="DAILY_LOOP_SELECT"
              @change="handleLifecycleChange(subject, $event)"
            >
              <option value="active">Active</option>
              <option value="maintenance">Maintenance</option>
              <option value="paused">Paused</option>
              <option value="archived">Archived</option>
            </select>

            <select
              :value="subject.priority"
              :aria-label="`${subject.title} priority`"
              :data-testid="`daily-loop-priority-${subject.learningVoidId}`"
              :disabled="ctaDisabled"
              :class="DAILY_LOOP_SELECT"
              @change="handlePriorityChange(subject, $event)"
            >
              <option value="high">High</option>
              <option value="medium">Medium</option>
              <option value="low">Low</option>
            </select>

            <button
              v-if="subject.lifecycle === 'paused'"
              type="button"
              :data-testid="`daily-loop-preview-activate-${subject.learningVoidId}`"
              :disabled="ctaDisabled"
              :class="DAILY_LOOP_BTN_OUTLINE"
              @click="emit('preview-activation', subject)"
            >
              Preview tradeoff
            </button>

            <button
              v-else-if="!expandingMapsDisabledByServer && !progressionProposals[subject.learningVoidId] && !isSubjectWithdrawnLocked(subject.learningVoidId) && (subject.lifecycle === 'active' || subject.lifecycle === 'maintenance')"
              type="button"
              :data-testid="`daily-loop-check-progression-${subject.learningVoidId}`"
              :disabled="ctaDisabled || Boolean(progressionLoadingIds[subject.learningVoidId])"
              :class="DAILY_LOOP_BTN_GHOST"
              @click="emit('load-progression', subject.learningVoidId)"
            >
              <Layers class="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
              <span>{{ progressionLoadingIds[subject.learningVoidId] ? 'Checking…' : 'Level N+1' }}</span>
            </button>
          </div>
        </div>

        <div
          v-if="isSubjectWithdrawnLocked(subject.learningVoidId) && (!progressionProposals[subject.learningVoidId] || expandingMapsDisabledByServer || subject.lifecycle === 'archived')"
          role="status"
          :data-testid="`daily-loop-progression-withdrawn-${subject.learningVoidId}`"
          class="flex items-start gap-2 rounded-md border border-border bg-card px-2.5 py-2"
        >
          <CircleAlert class="mt-0.5 size-4 shrink-0 text-[var(--learn-error)]" aria-hidden="true" />
          <p class="font-inter text-xs font-medium text-foreground">
            Progression actions are locked while withdrawn source lineage is being refreshed.
          </p>
        </div>

        <template v-if="!expandingMapsDisabledByServer && subject.lifecycle !== 'archived' && progressionProposals[subject.learningVoidId]">
          <div
            :data-testid="`daily-loop-progression-${subject.learningVoidId}`"
            class="flex flex-col gap-2 rounded-r-md border-l-2 border-l-primary bg-background px-3 py-2.5"
          >
            <div class="flex flex-wrap items-center justify-between gap-2">
              <div class="flex min-w-0 items-center gap-2">
                <Layers class="size-4 shrink-0 text-primary" aria-hidden="true" />
                <span class="font-inter text-xs font-medium text-foreground">
                  Level {{ progressionProposals[subject.learningVoidId]!.currentLevel }} · {{ formatDepthLabel(progressionProposals[subject.learningVoidId]!.currentDepth) }}
                </span>
                <span class="font-inter text-xs font-medium text-muted-foreground tabular-nums">
                  {{ progressionProposals[subject.learningVoidId]!.readiness.verifiedCapabilityCount }} of {{ progressionProposals[subject.learningVoidId]!.readiness.totalObjectiveCount }} verified · {{ progressionProposals[subject.learningVoidId]!.readiness.carriedConceptCount }} carried
                </span>
              </div>

              <span
                v-if="progressionProposals[subject.learningVoidId]!.advancedToLearningVoidId"
                :data-testid="`daily-loop-progression-advanced-${subject.learningVoidId}`"
                class="font-inter text-xs font-medium text-muted-foreground"
              >
                Advanced to Level {{ progressionProposals[subject.learningVoidId]!.currentLevel + 1 }} · Prior ladder preserved
              </span>
            </div>

            <div
              v-if="progressionProposals[subject.learningVoidId]!.readiness.excludedWithdrawnCount > 0 || isSubjectWithdrawnLocked(subject.learningVoidId)"
              role="status"
              :data-testid="`daily-loop-progression-withdrawn-${subject.learningVoidId}`"
              class="flex items-start gap-2 rounded-md border border-border bg-card px-2.5 py-2"
            >
              <CircleAlert class="mt-0.5 size-4 shrink-0 text-[var(--learn-error)]" aria-hidden="true" />
              <p class="font-inter text-xs font-medium text-foreground">
                {{ progressionProposals[subject.learningVoidId]!.readiness.excludedWithdrawnCount > 0
                  ? `${progressionProposals[subject.learningVoidId]!.readiness.excludedWithdrawnCount} verified ${progressionProposals[subject.learningVoidId]!.readiness.excludedWithdrawnCount === 1 ? 'capability' : 'capabilities'} excluded due to withdrawn source lineage. Withdrawn proofs never carry forward.`
                  : 'Progression actions are locked while withdrawn source lineage is being refreshed.' }}
              </p>
            </div>

            <div
              v-if="progressionProposals[subject.learningVoidId]!.readiness.eligibleForProgression && !isSubjectWithdrawnLocked(subject.learningVoidId)"
              class="flex flex-wrap items-center gap-2"
            >
              <button
                v-if="progressionProposals[subject.learningVoidId]!.readiness.canMoveToMaintenance && subject.lifecycle !== 'maintenance'"
                type="button"
                :data-testid="`daily-loop-move-maintenance-${subject.learningVoidId}`"
                :disabled="ctaDisabled"
                :class="DAILY_LOOP_BTN_OUTLINE"
                @click="emit('move-to-maintenance', subject.learningVoidId)"
              >
                {{ busyAction === `maintenance:${subject.learningVoidId}`
                  ? 'Moving to maintenance…'
                  : `Move to maintenance (every ${progressionProposals[subject.learningVoidId]!.maintenanceProposal.recommendedCadenceDays}d · ${progressionProposals[subject.learningVoidId]!.maintenanceProposal.recommendedWeeklyMaintenanceMinutes}m/wk)` }}
              </button>

              <button
                v-if="progressionProposals[subject.learningVoidId]!.readiness.canAdvanceToNextLevel"
                type="button"
                :data-testid="`daily-loop-advance-toggle-${subject.learningVoidId}`"
                :aria-expanded="expandedAdvanceSubjectId === subject.learningVoidId ? 'true' : 'false'"
                :aria-controls="`daily-loop-advance-confirm-${subject.learningVoidId}`"
                :disabled="ctaDisabled"
                :class="DAILY_LOOP_BTN_OUTLINE"
                @click="toggleAdvanceConfirm(subject.learningVoidId)"
              >
                Advance to {{ progressionProposals[subject.learningVoidId]!.nextLevelProposal.levelTag }}
              </button>
            </div>

            <p
              v-else-if="!progressionProposals[subject.learningVoidId]!.advancedToLearningVoidId"
              class="font-inter text-xs font-medium text-muted-foreground"
            >
              {{ formatBlockingReasonLabel(progressionProposals[subject.learningVoidId]!.readiness.blockingReason) }}
            </p>

            <div
              v-if="expandedAdvanceSubjectId === subject.learningVoidId && progressionProposals[subject.learningVoidId]!.readiness.canAdvanceToNextLevel && !isSubjectWithdrawnLocked(subject.learningVoidId)"
              :id="`daily-loop-advance-confirm-${subject.learningVoidId}`"
              :data-testid="`daily-loop-advance-panel-${subject.learningVoidId}`"
              class="mt-1 flex flex-col gap-2.5 rounded-lg border border-border bg-card p-3"
            >
              <p class="text-sm font-medium text-foreground [overflow-wrap:anywhere]">
                Start {{ progressionProposals[subject.learningVoidId]!.nextLevelProposal.proposedTitle }}?
              </p>
              <p class="font-inter text-xs font-medium text-muted-foreground">
                Carries {{ progressionProposals[subject.learningVoidId]!.nextLevelProposal.carriedPrerequisites.length }} exact verified prerequisites forward. Your Level {{ progressionProposals[subject.learningVoidId]!.currentLevel }} mastery ladder stays untouched.
              </p>
              <div class="flex flex-wrap items-center gap-2">
                <label class="sr-only" :for="`daily-loop-parent-lifecycle-${subject.learningVoidId}`">
                  Completed level lifecycle after advancing
                </label>
                <select
                  :id="`daily-loop-parent-lifecycle-${subject.learningVoidId}`"
                  :value="getPostAdvanceLifecycle(subject.learningVoidId)"
                  :data-testid="`daily-loop-parent-lifecycle-${subject.learningVoidId}`"
                  :disabled="ctaDisabled"
                  :class="DAILY_LOOP_SELECT"
                  @change="setPostAdvanceLifecycle(subject.learningVoidId, $event)"
                >
                  <option value="maintenance">Keep Level {{ progressionProposals[subject.learningVoidId]!.currentLevel }} in Maintenance</option>
                  <option value="archived">Archive Level {{ progressionProposals[subject.learningVoidId]!.currentLevel }}</option>
                </select>
                <button
                  type="button"
                  :data-testid="`daily-loop-advance-confirm-btn-${subject.learningVoidId}`"
                  :disabled="ctaDisabled"
                  :class="DAILY_LOOP_BTN_OUTLINE"
                  @click="emit('advance-next-level', {
                    learningVoidId: subject.learningVoidId,
                    parentLifecycleAfterAdvance: getPostAdvanceLifecycle(subject.learningVoidId),
                  })"
                >
                  {{ busyAction === `advance:${subject.learningVoidId}`
                    ? 'Creating next level…'
                    : `Confirm ${progressionProposals[subject.learningVoidId]!.nextLevelProposal.levelTag}` }}
                </button>
              </div>
            </div>
          </div>
        </template>
      </li>
    </ul>
  </article>
</template>
