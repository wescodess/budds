<script setup lang="ts">
import { nextTick, onScopeDispose, toValue, watch } from 'vue'
import { useLearnV2Journey } from '~/composables/useLearnV2Journey'
import type { LearnScheduleInput } from '~/types/learn-v2-journey'
import { isInvalidLearnDeepLinkParam, resolveLearnDeepLinkState } from '~/utils/learn-deep-link-recovery'

const route = useRoute()
const router = useRouter()
const id = computed(() => String(route.params.learningVoidId ?? ''))
const journey = useLearnV2Journey(id, { calibrationProjection: true })
const response = ref('')
const confidence = ref(3)
const responseInput = ref<HTMLTextAreaElement | null>(null)
const completeButton = ref<{ $el?: HTMLElement } | HTMLElement | null>(null)
let submitGeneration = 0
let contextGeneration = 0
let inFlightObjectiveId: string | null = null
let inFlightAcceptScope: { readonly voidId: string, readonly blueprintId: string } | null = null
let disposed = false
onScopeDispose(() => {
  disposed = true
  contextGeneration += 1
  submitGeneration += 1
  inFlightObjectiveId = null
  inFlightAcceptScope = null
})

const { allowed, checkingAccess, busy, error, mission, readFailure } = journey
const missionPending = computed(() => 'missionPending' in journey ? Boolean(toValue(journey.missionPending)) : (!mission.value && !readFailure.value))
const missionError = computed(() => ('missionError' in journey ? toValue(journey.missionError) : null) ?? null)
const calibrationState = computed(() => ('calibrationState' in journey ? toValue(journey.calibrationState) : null) ?? null)
const calibrationFallbackActive = computed(() => ('calibrationFallbackActive' in journey ? Boolean(toValue(journey.calibrationFallbackActive)) : false))
const calibrationStatePending = computed(() => ('calibrationStatePending' in journey ? Boolean(toValue(journey.calibrationStatePending)) : false))
const calibrationStateError = computed(() => ('calibrationStateError' in journey ? toValue(journey.calibrationStateError) : null) ?? null)
const calibrationStateFailure = computed(() => ('calibrationStateFailure' in journey ? toValue(journey.calibrationStateFailure) : null) ?? null)

type AcceptedPlanConfirmation = {
  readonly voidId: string
  readonly blueprintId: string
  readonly attemptCount: number
}
const acceptedPlanConfirmation = ref<AcceptedPlanConfirmation | null>(null)
const acceptPlanError = ref<string | null>(null)
const displayError = computed(() => error.value || acceptPlanError.value)
const effectiveReadFailure = computed(() => calibrationFallbackActive.value ? calibrationStateFailure.value : readFailure.value)
const isPausedReadFailure = computed(() => Boolean(effectiveReadFailure.value && !effectiveReadFailure.value.retryable))
const hasAcceptedPlanConfirmation = computed(() => Boolean(
  acceptedPlanConfirmation.value
  && acceptedPlanConfirmation.value.voidId === id.value
  && allowed.value
  && !checkingAccess.value
  && !isPausedReadFailure.value,
))
const hasCalibrationRecord = computed(() => Boolean(mission.value || calibrationState.value || hasAcceptedPlanConfirmation.value))
const effectivePending = computed(() => calibrationFallbackActive.value ? calibrationStatePending.value : missionPending.value)
const effectiveError = computed(() => {
  if (calibrationFallbackActive.value) {
    if (calibrationStateFailure.value?.reason === 'unavailable') return null
    return calibrationStateError.value ?? (calibrationStateFailure.value?.retryable ? new Error('Could not load this study link.') : null)
  }
  if (readFailure.value?.reason === 'unavailable') return null
  return missionError.value ?? (readFailure.value?.retryable ? new Error('Could not load this study link.') : null)
})
const deepLinkState = computed(() => resolveLearnDeepLinkState({
  pending: effectivePending.value,
  hasRecord: hasCalibrationRecord.value,
  pauseDenied: isPausedReadFailure.value,
  error: effectiveError.value,
  invalidParam: isInvalidLearnDeepLinkParam(id.value),
}))
const retryingRead = ref(false)
async function retryMissionRead() {
  if (retryingRead.value) return
  retryingRead.value = true
  try { await journey.retryRead() }
  finally { retryingRead.value = false }
}
const attemptedIds = computed(() => {
  const attempts = mission.value?.calibration?.attempts ?? calibrationState.value?.calibration?.attempts ?? []
  return new Set(attempts.map((attempt: { objectiveId: unknown }) => String(attempt.objectiveId)))
})
const attemptCount = computed(() => {
  if (mission.value || calibrationState.value) return attemptedIds.value.size
  return hasAcceptedPlanConfirmation.value ? (acceptedPlanConfirmation.value?.attemptCount ?? 0) : 0
})
const calibratableObjectives = computed<Array<{ id: string, title: string, capability: string, coverage: string }>>(() => {
  if (mission.value) {
    return journey.objectives.value
      .filter(item => (
        item.coverage !== 'gap'
        && item.sourceLinks.some(link => link.coverage !== 'gap' && link.evidenceStatus !== 'evidence_unavailable')
      ))
      .map(item => ({
        id: item.id,
        title: item.title,
        capability: item.capability,
        coverage: item.coverage,
      }))
  }
  const items = (calibrationState.value?.objectives ?? []) as Array<{ _id: unknown, title: string, capability: string, coverage?: string, calibratable?: boolean }>
  return items
    .filter(item => item.calibratable === true && item.coverage !== 'gap')
    .map(item => ({
      id: String(item._id),
      title: item.title,
      capability: item.capability,
      coverage: item.coverage ?? 'strong',
    }))
})
const activeRecord = computed(() => mission.value ?? calibrationState.value)
const activeBlueprintId = computed(() => String(activeRecord.value?.currentBlueprint?._id ?? ''))
const activeLifecycleStatus = computed(() => String(activeRecord.value?.learningVoid?.status ?? ''))
const activeScopeKey = computed(() => `${id.value}:${activeBlueprintId.value}`)
const localCompletedScopeKey = ref<string | null>(null)
type PlanPreviewSummary = {
  _id: string
  status: string
  revision: number
  recordRevision: number
  feasibility?: string
  reasonCodes: string[]
}
const planPreviewReceipt = ref<PlanPreviewSummary | null>(null)
const serverPlanPreview = computed<PlanPreviewSummary | null>(() => {
  const preview = calibrationState.value?.planPreview as { _id?: unknown, status?: unknown, revision?: unknown, recordRevision?: unknown, feasibility?: unknown, reasonCodes?: unknown } | null | undefined
  if (!preview || !preview._id || preview.status !== 'draft') return null
  return {
    _id: String(preview._id),
    status: String(preview.status),
    revision: Number(preview.revision ?? 1),
    recordRevision: Number(preview.recordRevision ?? 1),
    feasibility: typeof preview.feasibility === 'string' ? preview.feasibility : undefined,
    reasonCodes: Array.isArray(preview.reasonCodes) ? preview.reasonCodes.filter((code): code is string => typeof code === 'string') : [],
  }
})
const effectivePlanPreview = computed<PlanPreviewSummary | null>(() => {
  const local = planPreviewReceipt.value
  const remote = serverPlanPreview.value
  if (!local) return remote
  if (!remote) return local
  if (remote.revision > local.revision) return remote
  if (remote.revision === local.revision && remote.recordRevision >= local.recordRevision) return remote
  return local
})
const editingFallbackPlan = ref(false)
const calibrationCompleted = computed(() => Boolean(
  activeRecord.value?.calibration?.completed
  || hasAcceptedPlanConfirmation.value
  || (localCompletedScopeKey.value && localCompletedScopeKey.value === activeScopeKey.value),
))
const canBuildFallbackPlan = computed(() => !mission.value && calibrationCompleted.value && (!activeLifecycleStatus.value || activeLifecycleStatus.value === 'plan_review'))
const planAlreadyScheduled = computed(() => hasAcceptedPlanConfirmation.value || ['scheduled', 'active', 'completed'].includes(activeLifecycleStatus.value))
const remainingCalibratableObjectives = computed(() => calibratableObjectives.value.filter(item => !attemptedIds.value.has(item.id)))
const achievableUniqueCount = computed(() => attemptCount.value + remainingCalibratableObjectives.value.length)
const objective = computed(() => {
  if (calibrationCompleted.value) return null
  if (!mission.value && achievableUniqueCount.value < 3) return null
  return remainingCalibratableObjectives.value[0] ?? null
})
const canFinish = computed(() => !calibrationCompleted.value && attemptCount.value >= 3 && attemptCount.value <= 7)

watch(
  () => objective.value?.id ?? '',
  (_nextObjectiveId, previousObjectiveId) => {
    response.value = ''
    confidence.value = 3
    if (!inFlightObjectiveId || inFlightObjectiveId !== previousObjectiveId) {
      submitGeneration += 1
    }
  },
  { flush: 'sync' },
)
watch(
  [isPausedReadFailure, checkingAccess],
  ([paused, checking]) => {
    if (paused || checking) {
      contextGeneration += 1
      submitGeneration += 1
      inFlightObjectiveId = null
      inFlightAcceptScope = null
      acceptedPlanConfirmation.value = null
      acceptPlanError.value = null
    }
  },
  { flush: 'sync' },
)
watch(
  [id, allowed],
  () => {
    contextGeneration += 1
    submitGeneration += 1
    inFlightObjectiveId = null
    inFlightAcceptScope = null
    response.value = ''
    confidence.value = 3
    localCompletedScopeKey.value = null
    planPreviewReceipt.value = null
    acceptedPlanConfirmation.value = null
    acceptPlanError.value = null
    editingFallbackPlan.value = false
  },
  { flush: 'sync' },
)
watch(
  activeBlueprintId,
  (nextBlueprintId, prevBlueprintId) => {
    // When treatment `acceptPlanPreview` transitions `plan_review -> scheduled` under
    // continued partial withdrawal, `learnV2Teaching.getMission` drops `recovery: 'calibration_state'`
    // and unsubscribes `getCalibrationState` (`activeBlueprintId` -> `''`). Preserve the
    // server-confirmed acceptance view for the same void/blueprint while still wiping
    // immediately on access loss, pause denial, route change, or blueprint switch.
    const preservesAcceptedConfirmation = nextBlueprintId === ''
      && Boolean(
        (acceptedPlanConfirmation.value
          && acceptedPlanConfirmation.value.voidId === id.value
          && acceptedPlanConfirmation.value.blueprintId === prevBlueprintId)
        || (inFlightAcceptScope
          && inFlightAcceptScope.voidId === id.value
          && inFlightAcceptScope.blueprintId === prevBlueprintId),
      )
    if (preservesAcceptedConfirmation) {
      inFlightObjectiveId = null
      response.value = ''
      confidence.value = 3
      return
    }
    contextGeneration += 1
    submitGeneration += 1
    inFlightObjectiveId = null
    inFlightAcceptScope = null
    response.value = ''
    confidence.value = 3
    localCompletedScopeKey.value = null
    planPreviewReceipt.value = null
    acceptedPlanConfirmation.value = null
    acceptPlanError.value = null
    editingFallbackPlan.value = false
  },
  { flush: 'sync' },
)

async function submit() {
  if (calibrationCompleted.value || !objective.value || !response.value.trim() || busy.value || checkingAccess.value || attemptCount.value >= 7) return
  const targetObjectiveId = objective.value.id
  const currentContext = contextGeneration
  const current = ++submitGeneration
  inFlightObjectiveId = targetObjectiveId
  try {
    await journey.submitCalibrationAttempt(targetObjectiveId, response.value, confidence.value)
  }
  finally {
    if (inFlightObjectiveId === targetObjectiveId) inFlightObjectiveId = null
  }
  if (disposed || currentContext !== contextGeneration || current !== submitGeneration) return
  response.value = ''
  confidence.value = 3
  await nextTick()
  if (disposed || currentContext !== contextGeneration || current !== submitGeneration) return
  if (objective.value) {
    responseInput.value?.focus()
  }
  else if (!calibrationCompleted.value) {
    const target = completeButton.value
    const element = target instanceof HTMLElement
      ? target
      : (target && '$el' in target && target.$el instanceof HTMLElement ? target.$el : null)
    element?.focus()
  }
}
async function finish() {
  if (calibrationCompleted.value || !canFinish.value || busy.value || checkingAccess.value) return
  const hadLiveMission = Boolean(mission.value)
  const currentScope = activeScopeKey.value
  const currentContext = contextGeneration
  await journey.completeCalibration()
  if (disposed || currentContext !== contextGeneration) return
  if (hadLiveMission && mission.value) {
    await router.push(`/app/learn/${id.value}?section=plan`)
    return
  }
  localCompletedScopeKey.value = currentScope
  editingFallbackPlan.value = false
}
async function saveFallbackPlan(input: LearnScheduleInput) {
  if (!canBuildFallbackPlan.value || busy.value || checkingAccess.value) return
  acceptPlanError.value = null
  const currentContext = contextGeneration
  const current = ++submitGeneration
  try {
    const existingPreview = effectivePlanPreview.value
    const receipt = existingPreview
      ? await journey.editPlanPreviewReceipt(existingPreview, input, 'availability_changed')
      : await journey.createPlanPreview(input)
    if (disposed || currentContext !== contextGeneration || current !== submitGeneration || !receipt || typeof receipt !== 'object' || !('_id' in receipt)) return
    const record = receipt as { _id: unknown, status?: unknown, revision?: unknown, recordRevision?: unknown, feasibility?: unknown, reasonCodes?: unknown }
    planPreviewReceipt.value = {
      _id: String(record._id),
      status: String(record.status ?? 'draft'),
      revision: Number(record.revision ?? 1),
      recordRevision: Number(record.recordRevision ?? 1),
      feasibility: typeof record.feasibility === 'string' ? record.feasibility : undefined,
      reasonCodes: Array.isArray(record.reasonCodes) ? record.reasonCodes.filter((code): code is string => typeof code === 'string') : [],
    }
    editingFallbackPlan.value = false
  }
  catch {
    // The journey composable retains the actionable error for the editor.
  }
}
async function acceptFallbackPlan() {
  const activePreview = effectivePlanPreview.value
  if (!activePreview || activePreview.feasibility !== 'feasible' || busy.value || checkingAccess.value) return
  const confirmedVoidId = id.value
  const confirmedBlueprintId = activeBlueprintId.value
  const confirmedAttemptCount = attemptCount.value
  const currentContext = contextGeneration
  const current = ++submitGeneration
  acceptPlanError.value = null
  inFlightAcceptScope = { voidId: confirmedVoidId, blueprintId: confirmedBlueprintId }
  try {
    const receipt = await journey.acceptPlanPreviewReceipt(activePreview)
    if (disposed || currentContext !== contextGeneration || current !== submitGeneration || !allowed.value || checkingAccess.value || isPausedReadFailure.value) return
    const accepted = receipt && typeof receipt === 'object' && '_id' in receipt ? (receipt as { _id: unknown, status?: unknown }) : null
    if (!accepted || String(accepted._id) !== activePreview._id || accepted.status !== 'accepted') {
      if (!error.value) acceptPlanError.value = 'Could not accept this study plan preview. Adjust the schedule and try again.'
      return
    }
    planPreviewReceipt.value = null
    acceptedPlanConfirmation.value = {
      voidId: confirmedVoidId,
      blueprintId: confirmedBlueprintId,
      attemptCount: confirmedAttemptCount,
    }
  }
  catch {
    // The journey composable retains the actionable error.
  }
  finally {
    if (
      inFlightAcceptScope?.voidId === confirmedVoidId
      && inFlightAcceptScope.blueprintId === confirmedBlueprintId
    ) {
      inFlightAcceptScope = null
    }
  }
}
function cancelFallbackPlan() {
  if (effectivePlanPreview.value) {
    editingFallbackPlan.value = false
    return
  }
  void router.push('/app/learn')
}
</script>

<template>
  <main data-testid="learn-v2-calibration">
    <section v-if="checkingAccess" class="mx-auto max-w-2xl px-4 py-8" aria-live="polite">Checking learning access…</section>
    <section v-else-if="!allowed" class="mx-auto max-w-2xl px-4 py-8">This learning experience is not available for this account.</section>
    <div v-else-if="deepLinkState === 'paused' && effectiveReadFailure" class="mx-auto max-w-2xl px-4 py-8">
      <NuxtLink :to="`/app/learn/${id}`" class="text-sm text-muted-foreground hover:text-foreground">← Back to workspace</NuxtLink>
      <section class="mt-6">
        <LearnOpenCheckNotice :failure="effectiveReadFailure" density="page" data-testid="learn-v2-calibration-read-paused" />
      </section>
    </div>
    <LearnDeepLinkRecovery
      v-else-if="deepLinkState === 'error'"
      mode="error"
      :retrying="retryingRead"
      data-testid="learn-v2-calibration-read-error"
      retry-test-id="learn-v2-calibration-read-retry"
      @retry="retryMissionRead"
    />
    <section v-else-if="deepLinkState === 'loading'" class="mx-auto max-w-2xl px-4 py-8" aria-live="polite">Preparing calibration…</section>
    <LearnDeepLinkRecovery
      v-else-if="deepLinkState === 'unavailable' || !hasCalibrationRecord"
      mode="unavailable"
      data-testid="learn-v2-calibration-unavailable"
    />
    <div v-else class="mx-auto max-w-2xl px-4 py-8">
      <NuxtLink :to="mission ? `/app/learn/${id}` : '/app/learn'" data-testid="learn-v2-calibration-back-link" class="text-sm text-muted-foreground hover:text-foreground">{{ mission ? '← Back to workspace' : '← Back to Learning Hub' }}</NuxtLink>
      <section class="mt-6">
        <p class="font-inter text-xs uppercase tracking-wide text-primary">Calibration</p>
        <h1 class="mt-1 font-dm-sans text-2xl font-bold">{{ calibrationCompleted ? 'Calibration complete' : 'Find your starting point' }}</h1>
        <p class="mt-2 text-sm text-muted-foreground">Cold attempts tailor the plan. They cannot award retained mastery.</p>
        <UiCard v-if="calibrationCompleted" class="mt-6 p-5" data-testid="learn-v2-calibration-completed">
          <template v-if="mission">
            <h2 class="font-dm-sans text-lg font-semibold">Ready for your study plan</h2>
            <p class="mt-2 text-sm text-muted-foreground">{{ attemptCount }} cold {{ attemptCount === 1 ? 'attempt' : 'attempts' }} recorded. Calibration is complete.</p>
            <NuxtLink :to="`/app/learn/${id}?section=plan`" data-testid="learn-v2-calibration-open-plan" class="mt-4 inline-flex items-center justify-center rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">Continue to study plan</NuxtLink>
          </template>
          <template v-else>
            <h2 class="font-dm-sans text-lg font-semibold">{{ planAlreadyScheduled ? 'Study plan scheduled' : 'Surviving calibration saved' }}</h2>
            <p class="mt-2 text-sm text-muted-foreground">{{ attemptCount }} surviving cold {{ attemptCount === 1 ? 'attempt' : 'attempts' }} recorded. Full source workspace views remain unavailable while a linked source is unavailable.</p>
            <div v-if="planAlreadyScheduled" class="mt-4 space-y-3" data-testid="learn-v2-calibration-plan-accepted">
              <p class="text-sm text-muted-foreground">Your study plan is accepted and ready from your Learning Hub.</p>
              <NuxtLink to="/app/learn" data-testid="learn-v2-calibration-back-to-hub" class="inline-flex items-center justify-center rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">Open Learning Hub</NuxtLink>
            </div>
            <div v-else-if="canBuildFallbackPlan" class="mt-4">
              <div v-if="effectivePlanPreview && !editingFallbackPlan" class="space-y-3" data-testid="learn-v2-calibration-plan-preview-ready">
                <p class="text-sm font-medium">{{ effectivePlanPreview.feasibility === 'feasible' ? 'Your study plan preview is feasible.' : 'Your study plan preview needs an adjustment.' }}</p>
                <p v-if="effectivePlanPreview.reasonCodes.length > 0" class="text-xs text-muted-foreground">{{ effectivePlanPreview.reasonCodes.join(', ') }}</p>
                <div class="flex flex-wrap items-center gap-3">
                  <UiButton v-if="effectivePlanPreview.feasibility === 'feasible'" data-testid="learn-v2-calibration-accept-plan" :disabled="busy || checkingAccess" @click="acceptFallbackPlan">Accept study plan</UiButton>
                  <UiButton variant="outline" data-testid="learn-v2-calibration-adjust-plan" :disabled="busy || checkingAccess" @click="editingFallbackPlan = true">Adjust schedule</UiButton>
                  <NuxtLink to="/app/learn" data-testid="learn-v2-calibration-back-to-hub" class="text-sm text-muted-foreground hover:text-foreground">Back to Learning Hub</NuxtLink>
                </div>
              </div>
              <div v-else data-testid="learn-v2-calibration-plan-editor">
                <LearnV2StudyPlanEditor :input="journey.planInput()" :busy="busy" :error="displayError" :submit-label="effectivePlanPreview ? 'Update plan preview' : 'Build plan preview'" @submit="saveFallbackPlan" @cancel="cancelFallbackPlan" />
              </div>
            </div>
            <div v-else class="mt-4">
              <NuxtLink to="/app/learn" data-testid="learn-v2-calibration-back-to-hub" class="inline-flex items-center justify-center rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">Back to Learning Hub</NuxtLink>
            </div>
          </template>
        </UiCard>
        <UiCard v-else-if="objective" class="mt-6 p-5">
          <p class="text-sm text-muted-foreground">{{ attemptCount }} of 3–7 unique capabilities completed</p>
          <h2 class="mt-2 font-dm-sans text-lg font-semibold">{{ objective.capability }}</h2>
          <textarea ref="responseInput" v-model="response" data-testid="learn-v2-calibration-response" rows="6" class="mt-4 w-full rounded-lg border border-input bg-background p-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" placeholder="Write your best answer before seeing any teaching…" />
          <label class="mt-4 block text-sm">How confident are you? <select v-model.number="confidence" class="ml-2 rounded border border-input bg-background px-2 py-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"><option v-for="value in 5" :key="value" :value="value">{{ value }} / 5</option></select></label>
          <div class="mt-5 flex flex-wrap gap-3">
            <UiButton data-testid="learn-v2-calibration-submit" :disabled="!response.trim() || busy || checkingAccess || attemptCount >= 7" @click="submit">Submit cold attempt</UiButton>
            <UiButton v-if="canFinish" variant="outline" data-testid="learn-v2-calibration-complete" :disabled="busy || checkingAccess" @click="finish">Build plan preview</UiButton>
          </div>
        </UiCard>
        <UiCard v-else class="mt-6 p-5">
          <h2 class="font-dm-sans text-lg font-semibold">Ready to build your plan?</h2>
          <p class="mt-2 text-sm text-muted-foreground">{{ canFinish ? 'Your calibration is ready to inform the plan.' : (calibratableObjectives.length < 3 && achievableUniqueCount < 3) ? 'Add and accept supporting sources for at least three capabilities before calibration can finish.' : 'Complete at least three unique calibration attempts before continuing.' }}</p>
          <UiButton ref="completeButton" class="mt-4" data-testid="learn-v2-calibration-complete" :disabled="busy || checkingAccess || !canFinish" @click="finish">Build plan preview</UiButton>
        </UiCard>
        <p v-if="displayError" role="alert" class="mt-4 text-sm text-destructive">{{ displayError }}</p>
      </section>
    </div>
  </main>
</template>
