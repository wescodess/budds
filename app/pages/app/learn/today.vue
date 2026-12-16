<script setup lang="ts">
import type { ComputedRef } from 'vue'
import type { FunctionReturnType } from 'convex/server'
import type { Infer } from 'convex/values'
import type { todayCheckPointersValidator } from '~~/convex/lib/learnV2PublicContract'
import { api } from '#convex/api'
import { getErrorMessage } from '~~/shared/errors'
import { LEARN_MEASUREMENT_CAPABILITIES } from '#shared/learn-v2-measurement-storage-manifest'
import { LEARN_TODAY_CHECK_POINTER_VERSION, learnTodayCheckPointerSchema } from '#shared/learn-v2-today-check'
import { learnTodayPlanNotice } from '~/utils/learn-today-plan'
import type { LearnTodayCheckPointer } from '#shared/learn-v2-today-check'
import { createLearnCommandIdempotencyKey, type LearnTodayTeachingProjection } from '#shared/learn-v2-teaching-api'
import { LearnM2DailyLoopEntry, LEARN_M2_DAILY_LOOP_ENTRY_ENABLED } from '~/lib/learn-m2-daily-loop-entry'
import { LEARN_PHASE_F_GRADED_ACTIVITY_ENTRY_ENABLED } from '~/lib/learn-phase-f-graded-activity-entry'
import { LEARN_M4_PHASE_F_PLANNER_ENTRY_ENABLED } from '~/lib/learn-m4-phase-f-planner-entry'
import { createLearnM4PhaseFTodayBridge, type PhaseFTodayResultLike } from '~/lib/learn-m4-phase-f-today-bridge'
import { useTreatmentTeachingQuery } from '~/composables/useTreatmentTeachingQuery'
import { adaptTreatmentToday, readTeachingContract, routeTeachingCommand } from '~/utils/learn-v2-teaching-router'

type TodayCheckEnvelope = Infer<typeof todayCheckPointersValidator>
type TodayAssessmentState = {
  status?: string
  assessmentOpportunityId?: string
  revision?: number
  phase?: string
  submissionId?: string | null
}
type TodayResult = ({ status: 'ready', learningVoidId?: string, sessionId: string, sessionRevision: number, sessionStatus?: string, content: { revision: number }, plan: { revisionId?: string, recordRevision: number, blueprintRevisionId?: string, blueprintRecordRevision: number }, objective: { id?: string, title: string, capability?: string | null, estimatedMinutes?: number | null }, scheduledStartAt: number, scheduledEndAt?: number | null, timezone: string, mastery?: { state?: string, nextReviewAt?: number | null }, nextScheduledAt?: number | null, assessment?: { kind: string, check?: unknown, state?: TodayAssessmentState | null, format?: string, responseSpec?: { kind?: string, maxSelections?: number, unit?: string } | null, responseSlotId?: string | null, opportunityMode?: 'standard' | 'test_only', deliveredOptions?: ReadonlyArray<{ optionId: string, text: string }> | null, subjectTitle?: string, sessionTitle?: string, activityTitle?: string, stimulusTitle?: string, nextTeachingTitle?: string | null, nextTeachingDescription?: string | null }, phaseFGradedActivity?: PhaseFTodayResultLike['phaseFGradedActivity'], phaseFPlanner?: PhaseFTodayResultLike['phaseFPlanner'], assessmentPurpose?: string, teachingProjection?: LearnTodayTeachingProjection | null, reason?: string } | { status: 'pending' | 'blocked' | 'empty', reason?: string, sessionId?: string, sessionRevision?: number, canRetryGeneration?: boolean, nextScheduledAt?: number | null }) & {
  checkPointers?: TodayCheckEnvelope
  admittedChecks?: FunctionReturnType<typeof api.learnV2Today.getToday>['admittedChecks']
  planRoute?: string
  planIncomplete?: true
  treatmentAssessmentOpportunityId?: string
}
const { allowed, checkingAccess, treatmentContract } = useLearnV2Access()
// Treatment accounts discover Today through the versioned registration; ordinary
// accounts keep the unchanged ordinary query and retry command.
const treatment = computed(() => readTeachingContract(treatmentContract))
const ordinaryAllowed = computed(() => allowed.value && !treatment.value)
const today = import.meta.client ? useConvexQuery(api.learnV2Today.getToday, LEARN_MEASUREMENT_CAPABILITIES.responses ? { pointerVersion: LEARN_TODAY_CHECK_POINTER_VERSION } : {}, { enabled: ordinaryAllowed }) : { data: ref<TodayResult | null>(null) }
const treatmentToday = import.meta.client
  ? useTreatmentTeachingQuery(api.learnV2Teaching.getToday, computed(() => ({ contract: treatment.value ?? 'learn-v2.teaching.v1' as const })), { enabled: computed(() => allowed.value && !!treatment.value) })
  : { data: ref<unknown>(null) }
const ordinaryRetry = import.meta.client ? useConvexMutation(api.learnV2SessionContent.retrySessionContentGeneration) : { mutate: async () => ({}) }
const treatmentRetry = import.meta.client ? useConvexMutation(api.learnV2Teaching.retrySessionContentGeneration) : { mutate: async () => ({}) }
type RetryArgs = { studySessionId: never, expectedSessionRevision: number, idempotencyKey: string }
const retryMutation = { mutate: routeTeachingCommand(treatment, (args: RetryArgs) => ordinaryRetry.mutate(args) as Promise<unknown>, args => treatmentRetry.mutate(args as never), 'result') }
const result = computed(() => (treatment.value ? adaptTreatmentToday(treatmentToday.data?.value) : today.data?.value) as TodayResult | null | undefined)
const planNotice = computed(() => learnTodayPlanNotice(result.value))
const retrying = ref(false)
const retryError = ref<string | null>(null)
const retryKey = ref<string | null>(null)
const sessionActive = ref(false)
watch(() => result.value?.status === 'blocked' ? `${result.value.sessionId ?? ''}:${result.value.sessionRevision ?? ''}` : null, (value, previous) => {
  if (value !== previous) retryKey.value = null
})
const blockedMessage = computed(() => {
  if (result.value?.status !== 'blocked') return ''
  if (result.value.reason === 'evidence_unavailable' || result.value.reason === 'content_evidence_unavailable') return 'The accepted source evidence is no longer available. Review this Void’s sources before retrying.'
  return 'The provider returned material, but Budds could not safely publish it as a learning session. Your accepted plan and evidence are preserved.'
})
async function retryGeneration() {
  if (result.value?.status !== 'blocked' || !result.value.sessionId || result.value.sessionRevision === undefined || retrying.value) return
  retrying.value = true
  retryError.value = null
  retryKey.value ??= createLearnCommandIdempotencyKey('learn-v2-session-retry')
  try {
    await retryMutation.mutate({
      studySessionId: result.value.sessionId as never,
      expectedSessionRevision: result.value.sessionRevision,
      idempotencyKey: retryKey.value,
    })
  } catch (cause) {
    retryError.value = getErrorMessage(cause, 'Could not retry this session yet. Your plan is unchanged.')
  } finally {
    retrying.value = false
  }
}
const liveCandidate = computed(() => {
  if (result.value?.status !== 'ready') return null
  const row = result.value
  const admission = row.admittedChecks?.find(({ destination }) => destination.kind === 'today' && destination.studySessionId === row.sessionId)
  return { ...(row.learningVoidId ? { learningVoidId: row.learningVoidId } : {}), studySessionId: row.sessionId, ...(row.sessionStatus ? { status: row.sessionStatus } : {}), ...(row.assessmentPurpose ? { assessmentPurpose: row.assessmentPurpose } : {}), assessmentOpportunityId: admission?.assessmentOpportunityId ?? row.treatmentAssessmentOpportunityId, sessionRevision: row.sessionRevision, contentRevision: row.content.revision, planRecordRevision: row.plan.recordRevision, blueprintRecordRevision: row.plan.blueprintRecordRevision, objectiveTitle: row.objective.title, capability: row.objective.capability ?? undefined, estimatedMinutes: row.objective.estimatedMinutes ?? 10, scheduledStartAt: row.scheduledStartAt, scheduledEndAt: row.scheduledEndAt ?? undefined, timezone: row.timezone, reason: 'today', masteryState: row.mastery?.state, nextScheduledAt: row.nextScheduledAt ?? row.mastery?.nextReviewAt ?? undefined, teachingProjection: row.teachingProjection ?? null, progress: { retained: 0, independent: 0, total: 0 } }
})
const READY_NATIVE_CHECK_PHASES = new Set(['ready', 'test_open'])
const DELAYED_ASSESSMENT_PURPOSES = new Set(['retained_transfer', 'measurement_delayed', 'measurement_cold'])
const nativeCheckActive = computed(() => {
  if (result.value?.status !== 'ready') return false
  const row = result.value
  if (
    treatment.value
    && row.treatmentAssessmentOpportunityId
    && row.assessmentPurpose
    && DELAYED_ASSESSMENT_PURPOSES.has(row.assessmentPurpose)
  ) {
    return true
  }
  if (!LEARN_MEASUREMENT_CAPABILITIES.responses) return false
  const assessment = row.assessment
  if (
    assessment?.kind === 'check'
    && !assessment.check
    && assessment.state?.status === 'available'
    && !assessment.state.submissionId
    && typeof assessment.state.phase === 'string'
    && READY_NATIVE_CHECK_PHASES.has(assessment.state.phase)
  ) {
    return true
  }
  return Boolean(
    row.admittedChecks?.some(admission =>
      admission.state === 'ready'
      && admission.destination.kind === 'today'
      && admission.destination.studySessionId === row.sessionId,
    ),
  )
})
const retainedCandidate = shallowRef<NonNullable<typeof liveCandidate.value> | null>(null)
const retainedNativeCheckActive = ref(false)
watch([liveCandidate, nativeCheckActive], ([value, active]) => {
  if (value && !sessionActive.value) {
    retainedCandidate.value = value
    retainedNativeCheckActive.value = active
  }
  else if (
    sessionActive.value
    && value
    && retainedCandidate.value
    && value.studySessionId === retainedCandidate.value.studySessionId
    && active
  ) {
    retainedNativeCheckActive.value = true
  }
}, { immediate: true })
const candidate = computed(() => sessionActive.value ? retainedCandidate.value : liveCandidate.value)
const effectiveNativeCheckActive = computed(() =>
  sessionActive.value
    ? (retainedNativeCheckActive.value
      || (liveCandidate.value?.studySessionId === retainedCandidate.value?.studySessionId && nativeCheckActive.value))
    : nativeCheckActive.value,
)
const checkPointers = computed(() => LEARN_MEASUREMENT_CAPABILITIES.responses ? result.value?.checkPointers ?? null : null)
const listedPointers = computed(() => checkPointers.value ? [checkPointers.value] : [])
const planPage = computed(() => result.value?.status === 'blocked' && planNotice.value && (planNotice.value.kind === 'capacity' || result.value.reason === 'today_candidate_limit') ? planNotice.value : null)
const sidePlanNotices = computed(() => planNotice.value && !planPage.value && result.value?.status !== 'ready' ? [planNotice.value] : [])
const planPageChecks = shallowRef<LearnTodayCheckPointer[]>([])
const planPageContext = computed(() => listedPointers.value.length && planPageChecks.value.some(check => check.state === 'ready') ? 'check' as const : 'none' as const)
const checkLock = computed(() => {
  const assessment = LEARN_MEASUREMENT_CAPABILITIES.responses && result.value?.status === 'ready' ? result.value.assessment : null
  const parsed = assessment?.kind === 'check' && assessment.check ? learnTodayCheckPointerSchema.safeParse(assessment.check) : null
  return parsed?.success && parsed.data.state === 'ready' ? parsed.data : null
})
const todayRoot = useTemplateRef<HTMLElement>('todayRoot')
useTodayCheckPresentation({
  root: todayRoot,
  firstPage: () => ordinaryAllowed.value ? today.data?.value as FunctionReturnType<typeof api.learnV2Today.getToday> | null | undefined : null,
  nativeSessionId: () => sessionActive.value || checkLock.value ? null : liveCandidate.value?.studySessionId,
})
const LEARN_M4_PHASE_F_TODAY_ENABLED = LEARN_PHASE_F_GRADED_ACTIVITY_ENTRY_ENABLED || LEARN_M4_PHASE_F_PLANNER_ENTRY_ENABLED
const phaseFTodayBridge = LEARN_M4_PHASE_F_TODAY_ENABLED
  ? createLearnM4PhaseFTodayBridge({
      result,
      candidate,
      allowed,
      checkingAccess,
      hasBlockingCanvasCheck: computed(() => Boolean(checkLock.value)),
    })
  : null
const todaySessionPhaseFProps: ComputedRef<Record<string, unknown>> | undefined = LEARN_M4_PHASE_F_TODAY_ENABLED
  ? computed(() => ({
      phaseFGradedActivity: phaseFTodayBridge?.gradedActivity.value ?? null,
    }))
  : undefined
const hasBlockingTodayGate = computed(() =>
  Boolean(
    planPage.value
    || result.value?.status === 'blocked'
    || checkLock.value
    || nativeCheckActive.value
    || (LEARN_PHASE_F_GRADED_ACTIVITY_ENTRY_ENABLED && phaseFTodayBridge?.gradedActivity.value),
  ),
)
const showDailyLoopDesk = computed(() =>
  Boolean(
    LEARN_M2_DAILY_LOOP_ENTRY_ENABLED
    && LearnM2DailyLoopEntry
    && result.value
    && !sessionActive.value
    && !hasBlockingTodayGate.value,
  ),
)
function handleDailyLoopStartSession(payload: { learningVoidId?: string, studySessionId?: string, plannedMinutes: number }) {
  if (!LEARN_M2_DAILY_LOOP_ENTRY_ENABLED) return
  const current = candidate.value
  const exactSessionMatch = Boolean(
    current !== null
    && payload.studySessionId
    && current.studySessionId === payload.studySessionId,
  )
  const sessionMatches = !payload.studySessionId || exactSessionMatch
  const voidMatches = !payload.learningVoidId
    || (current !== null && current.learningVoidId === payload.learningVoidId)
    || (exactSessionMatch && current !== null && current.learningVoidId === undefined)
  if (current && sessionMatches && voidMatches) {
    beginSession()
    return
  }
  if (payload.learningVoidId && payload.studySessionId) {
    void navigateTo(`/app/learn/${encodeURIComponent(payload.learningVoidId)}/sessions/${encodeURIComponent(payload.studySessionId)}`)
    return
  }
  if (payload.learningVoidId) {
    void navigateTo(`/app/learn/${encodeURIComponent(payload.learningVoidId)}`)
  }
}
function handleDailyLoopOpenSubjectPractice(learningVoidId: string) {
  if (!LEARN_M2_DAILY_LOOP_ENTRY_ENABLED) return
  const trimmed = learningVoidId.trim()
  if (!trimmed) return
  void navigateTo(`/app/learn/${encodeURIComponent(trimmed)}`)
}
function beginSession() {
  if (!sessionActive.value) {
    retainedCandidate.value = liveCandidate.value ?? retainedCandidate.value
    retainedNativeCheckActive.value = liveCandidate.value ? nativeCheckActive.value : retainedNativeCheckActive.value
  }
  sessionActive.value = true
}
function completeSession() {
  sessionActive.value = true
}
function continueAfterGradedActivity() {
  if (LEARN_M4_PHASE_F_TODAY_ENABLED) {
    phaseFTodayBridge?.onContinueNext()
  }
  sessionActive.value = false
  retainedCandidate.value = liveCandidate.value
  retainedNativeCheckActive.value = liveCandidate.value ? nativeCheckActive.value : false
}
function leaveSession() {
  sessionActive.value = false
  retainedCandidate.value = null
  retainedNativeCheckActive.value = false
  void navigateTo('/app/learn')
}
</script>

<template>
  <main ref="todayRoot" class="min-h-full">
    <section v-if="checkingAccess" data-testid="learn-v2-today-access-pending" class="mx-auto max-w-2xl p-6" aria-live="polite"><h1 class="text-2xl font-semibold">Today</h1><p class="mt-2 text-muted-foreground">Checking access…</p></section>
    <section v-else-if="!allowed" data-testid="learn-v2-today-denied" class="mx-auto max-w-2xl p-6"><h1 class="text-2xl font-semibold">Today</h1><p class="mt-2 text-muted-foreground">This learning experience is not available for this account.</p></section>
    <template v-else-if="showDailyLoopDesk">
      <div v-if="listedPointers.length > 0" class="mx-auto max-w-4xl px-4 pt-4 sm:px-6">
        <LearnV2MeasurementTodayChecks v-for="(envelope, index) in listedPointers" :key="index" :envelope />
      </div>
      <div v-for="plan in sidePlanNotices" :key="plan.kind" class="mx-auto max-w-4xl px-4 pt-4 sm:px-6">
        <LearnV2TodayPlanNotice :notice="plan" context="alongside" />
      </div>
      <component
        :is="LearnM2DailyLoopEntry"
        :enabled="LEARN_M2_DAILY_LOOP_ENTRY_ENABLED"
        :allowed="allowed"
        :checking-access="checkingAccess"
        :today-session-title="candidate?.objectiveTitle ?? null"
        :today-session-learning-void-id="candidate?.learningVoidId ?? null"
        :today-session-id="candidate?.studySessionId ?? null"
        @start-session="handleDailyLoopStartSession"
        @open-subject-practice="handleDailyLoopOpenSubjectPractice"
      />
    </template>
    <template v-else-if="!result || result.status === 'pending'">
      <section data-testid="learn-v2-today-pending" class="mx-auto max-w-2xl p-6" aria-live="polite"><h1 class="text-2xl font-semibold">Today</h1><p class="mt-2 text-muted-foreground">{{ result?.reason ?? 'Preparing your study session…' }}</p><LearnV2MeasurementTodayChecks v-for="(envelope, index) in listedPointers" :key="index" class="mt-5" :envelope /></section>
      <div v-for="plan in sidePlanNotices" :key="plan.kind" class="mx-auto max-w-2xl px-6 pb-6"><LearnV2TodayPlanNotice :notice="plan" context="alongside" /></div>
    </template>
    <section v-else-if="planPage" data-testid="learn-v2-today-plan" class="mx-auto max-w-2xl p-6">
      <h1 class="text-2xl font-semibold">Today</h1>
      <LearnV2MeasurementTodayChecks v-for="(envelope, index) in listedPointers" :key="index" class="mt-4" :envelope @checks="planPageChecks = $event" />
      <LearnV2TodayPlanNotice class="mt-4" :notice="planPage" :context="planPageContext" />
    </section>
    <template v-else-if="result.status === 'blocked'">
      <section data-testid="learn-v2-today-blocked" class="mx-auto max-w-2xl p-6">
        <p class="font-inter text-xs font-medium uppercase tracking-[0.16em] text-primary">Session recovery</p>
        <h1 class="mt-2 font-dm-sans text-2xl font-semibold">Your learning plan is safe</h1>
        <p class="mt-3 leading-7 text-muted-foreground">{{ blockedMessage }}</p>
        <p v-if="retryError" role="alert" data-testid="learn-v2-retry-error" class="mt-4 rounded-lg border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm text-destructive">{{ retryError }}</p>
        <button v-if="result.canRetryGeneration" type="button" data-testid="learn-v2-retry-generation" :disabled="retrying" class="mt-6 inline-flex min-h-11 items-center rounded-lg bg-primary px-5 py-2.5 text-sm font-semibold text-primary-foreground transition-colors hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50" @click="retryGeneration">{{ retrying ? 'Preparing a fresh session…' : 'Retry session generation' }}</button>
        <LearnV2MeasurementTodayChecks v-for="(envelope, index) in listedPointers" :key="index" class="mt-6" :envelope />
      </section>
      <div v-for="plan in sidePlanNotices" :key="plan.kind" class="mx-auto max-w-2xl px-6 pb-6"><LearnV2TodayPlanNotice :notice="plan" context="alongside" /></div>
    </template>
    <template v-else-if="result.status !== 'ready' && !candidate">
      <section :data-testid="`learn-v2-today-${result.status}`" class="mx-auto max-w-2xl p-6"><h1 class="text-2xl font-semibold">Today</h1><p class="mt-2 text-muted-foreground">{{ result.reason ?? (result.status === 'empty' ? 'Nothing is scheduled for today.' : 'This session needs attention before it can begin.') }}</p><LearnV2MeasurementTodayChecks v-for="(envelope, index) in listedPointers" :key="index" class="mt-5" :envelope /></section>
      <div v-for="plan in sidePlanNotices" :key="plan.kind" class="mx-auto max-w-2xl px-6 pb-6"><LearnV2TodayPlanNotice :notice="plan" context="alongside" /></div>
    </template>
    <template v-else-if="candidate">
      <LearnV2TodaySession :candidate :teaching-projection="candidate.teachingProjection ?? null" :check-pointers="checkPointers" :check-lock="checkLock" :native-check-active="effectiveNativeCheckActive" :plan-notice="planNotice" v-bind="todaySessionPhaseFProps" @started="beginSession" @completed="completeSession" @continue-next="continueAfterGradedActivity" @leave="leaveSession" />
      <div class="mx-auto w-full max-w-3xl px-4 pb-6 sm:px-6">
        <LearnV2CalendarProjectionCard :study-session-id="candidate.studySessionId" :scheduled-start-at="candidate.scheduledStartAt" />
      </div>
    </template>
  </main>
</template>
