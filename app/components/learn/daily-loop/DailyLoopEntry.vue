<script setup lang="ts">
import type { PropType } from 'vue'
import {
  useLearnDailyLoop,
  type LearnDailyLoopAccessOverride,
  type LearnDailyLoopClient,
} from '~/composables/useLearnDailyLoop'
import { DAILY_LOOP_BTN_OUTLINE, type DailyLoopPane } from '~/utils/learn-daily-loop'
import SplitHorizonDesk from './SplitHorizonDesk.vue'

// Runtime prop defaults use `null` for optional booleans so omitted props
// never silently coerce `undefined -> false` in Vue 3 (G-08).
const props = defineProps({
  enabled: {
    type: Boolean as PropType<boolean | null>,
    default: null,
  },
  allowed: {
    type: Boolean as PropType<boolean | null>,
    default: null,
  },
  checkingAccess: {
    type: Boolean as PropType<boolean | null>,
    default: null,
  },
  client: {
    type: Object as PropType<LearnDailyLoopClient | null>,
    default: null,
  },
  nowUtcMs: {
    type: Number as PropType<number | undefined>,
    default: undefined,
  },
  initialPane: {
    type: String as PropType<DailyLoopPane>,
    default: 'today',
  },
  todaySessionTitle: {
    type: String as PropType<string | null>,
    default: null,
  },
  todaySessionLearningVoidId: {
    type: String as PropType<string | null>,
    default: null,
  },
  todaySessionId: {
    type: String as PropType<string | null>,
    default: null,
  },
  todaySessionBriefing: {
    type: String as PropType<string | null>,
    default: null,
  },
  downloadHandler: {
    type: Function as PropType<((filename: string, content: string, mimeType: string) => boolean) | undefined>,
    default: undefined,
  },
})

const emit = defineEmits<{
  'start-session': [payload: { learningVoidId?: string, studySessionId?: string, plannedMinutes: number }]
  'open-subject-practice': [learningVoidId: string]
}>()

const hasAccessOverride = props.allowed !== null || props.checkingAccess !== null
const accessOverride: LearnDailyLoopAccessOverride | null = hasAccessOverride
  ? {
      allowed: () => props.allowed === true,
      checkingAccess: () => props.checkingAccess === true,
    }
  : null

const dailyLoop = useLearnDailyLoop({
  enabled: () => (props.enabled === null ? undefined : props.enabled),
  client: props.client,
  access: accessOverride,
  nowUtcMs: () => props.nowUtcMs,
  initialPane: props.initialPane,
  downloadHandler: props.downloadHandler,
})

defineExpose({
  dailyLoop,
})
</script>

<template>
  <template v-if="dailyLoop.enabled.value">
    <section
      v-if="dailyLoop.serverDisabled.value || dailyLoop.accessDenied.value"
      data-testid="daily-loop-unavailable"
      class="mx-auto flex w-full max-w-2xl flex-col gap-3 p-6"
    >
      <h1 class="font-dm-sans text-2xl font-bold leading-[1.33] text-foreground">
        Daily loop
      </h1>
      <p class="text-sm leading-[1.6] text-muted-foreground">
        {{ dailyLoop.serverDisabled.value
          ? 'The Personal University daily loop is not enabled right now.'
          : 'This learning experience is not available for this account.' }}
      </p>
      <div class="pt-1">
        <NuxtLink to="/app/learn" :class="DAILY_LOOP_BTN_OUTLINE">
          Back to Learn
        </NuxtLink>
      </div>
    </section>

    <SplitHorizonDesk
      v-else
      :checking-access="dailyLoop.checkingAccess.value"
      :loading="dailyLoop.loading.value"
      :busy-action="dailyLoop.busyAction.value"
      :cta-disabled="dailyLoop.ctaDisabled.value"
      :active-pane="dailyLoop.activePane.value"
      :selected-subject-id="dailyLoop.selectedSubjectId.value"
      :today-local-date="dailyLoop.todayLocalDate.value"
      :active-energy-mode="dailyLoop.activeEnergyMode.value"
      :active-energy-plan="dailyLoop.activeEnergyPlan.value"
      :subjects="dailyLoop.portfolio.value?.subjects ?? []"
      :weekly-budget="dailyLoop.weeklyBudget.value"
      :budget-summary="dailyLoop.portfolio.value?.weeklyBudgetSummary ?? null"
      :timetable="dailyLoop.timetableState.value?.timetable ?? null"
      :week-ribbon="dailyLoop.weekRibbon.value"
      :weekly-review="dailyLoop.weeklyReview.value"
      :misconception-register="dailyLoop.misconceptionRegister.value"
      :misconception-filter="dailyLoop.misconceptionFilter.value"
      :reflow-state="dailyLoop.reflowState.value"
      :feasibility-preview="dailyLoop.feasibilityPreview.value"
      :tradeoff-options="dailyLoop.tradeoffOptions.value"
      :selected-tradeoff-id="dailyLoop.selectedTradeoffId.value"
      :easing-decision="dailyLoop.easingDecision.value"
      :accepted-easing-target-minutes="dailyLoop.acceptedEasingTargetMinutes.value"
      :confirmed-practice-keys="dailyLoop.confirmedPracticeKeys.value"
      :expanding-maps-disabled-by-server="dailyLoop.expandingMapsDisabledByServer.value"
      :progression-proposals="dailyLoop.progressionProposals.value"
      :progression-loading-ids="dailyLoop.progressionLoadingIds.value"
      :withdrawn-locked-subject-ids="dailyLoop.withdrawnLockedSubjectIds.value"
      :last-ics-export="dailyLoop.lastIcsExport.value"
      :sync-error="dailyLoop.syncError.value"
      :action-feedback="dailyLoop.actionFeedback.value"
      :live-announcement="dailyLoop.liveAnnouncement.value"
      :today-session-title="todaySessionTitle"
      :today-session-learning-void-id="todaySessionLearningVoidId"
      :today-session-id="todaySessionId"
      :today-session-briefing="todaySessionBriefing"
      @select-pane="(pane, subjectId) => dailyLoop.selectPane(pane, subjectId)"
      @select-energy="dailyLoop.selectEnergyMode"
      @retry-sync="dailyLoop.refreshAll"
      @clear-feedback="dailyLoop.clearActionFeedback"
      @start-session="emit('start-session', $event)"
      @apply-reflow="dailyLoop.applyMissedReflow"
      @defer-reflow="dailyLoop.deferMissedReflow"
      @export-ics="dailyLoop.exportIcsSchedule()"
      @select-tradeoff="dailyLoop.selectTradeoffOption"
      @confirm-tradeoff="dailyLoop.confirmFeasibilityTradeoff"
      @cancel-tradeoff="dailyLoop.cancelFeasibilityPreview"
      @preview-activation="dailyLoop.previewSubjectActivation"
      @update-subject="dailyLoop.updateSubjectSettings"
      @save-weekly-budget="dailyLoop.saveWeeklyBudgetCap"
      @load-progression="dailyLoop.loadProgressionProposal"
      @move-to-maintenance="dailyLoop.moveSubjectToMaintenance"
      @advance-next-level="payload => dailyLoop.advanceSubjectToNextLevel(payload.learningVoidId, { parentLifecycleAfterAdvance: payload.parentLifecycleAfterAdvance })"
      @update:misconception-filter="filter => { dailyLoop.misconceptionFilter.value = filter }"
      @accept-lighter-week="dailyLoop.acceptLighterWeek"
      @keep-pace="dailyLoop.keepCurrentPace"
      @update-misconception-status="dailyLoop.updateMisconception"
      @confirm-practice="dailyLoop.confirmMisconceptionPractice"
      @open-subject-practice="emit('open-subject-practice', $event)"
      @export-transcript="format => dailyLoop.exportAcademicTranscript(format)"
    />
  </template>
</template>
