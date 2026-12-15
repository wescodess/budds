<script setup lang="ts">
import { nextTick, onScopeDispose, toValue } from 'vue'
import { useLearnV2Journey } from '~/composables/useLearnV2Journey'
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
let disposed = false
onScopeDispose(() => {
  disposed = true
  submitGeneration += 1
})

const { allowed, checkingAccess, busy, error, mission, readFailure } = journey
const missionPending = computed(() => 'missionPending' in journey ? Boolean(toValue(journey.missionPending)) : (!mission.value && !readFailure.value))
const missionError = computed(() => ('missionError' in journey ? toValue(journey.missionError) : null) ?? null)
const calibrationState = computed(() => ('calibrationState' in journey ? toValue(journey.calibrationState) : null) ?? null)
const calibrationFallbackActive = computed(() => ('calibrationFallbackActive' in journey ? Boolean(toValue(journey.calibrationFallbackActive)) : false))
const calibrationStatePending = computed(() => ('calibrationStatePending' in journey ? Boolean(toValue(journey.calibrationStatePending)) : false))
const calibrationStateError = computed(() => ('calibrationStateError' in journey ? toValue(journey.calibrationStateError) : null) ?? null)
const calibrationStateFailure = computed(() => ('calibrationStateFailure' in journey ? toValue(journey.calibrationStateFailure) : null) ?? null)

const hasCalibrationRecord = computed(() => Boolean(mission.value || calibrationState.value))
const effectiveReadFailure = computed(() => calibrationFallbackActive.value ? calibrationStateFailure.value : readFailure.value)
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
  pauseDenied: Boolean(effectiveReadFailure.value && !effectiveReadFailure.value.retryable),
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
const attemptCount = computed(() => attemptedIds.value.size)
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
const remainingCalibratableObjectives = computed(() => calibratableObjectives.value.filter(item => !attemptedIds.value.has(item.id)))
const achievableUniqueCount = computed(() => attemptCount.value + remainingCalibratableObjectives.value.length)
const objective = computed(() => {
  if (!mission.value && achievableUniqueCount.value < 3) return null
  return remainingCalibratableObjectives.value[0] ?? null
})
const canFinish = computed(() => attemptCount.value >= 3 && attemptCount.value <= 7)
async function submit() {
  if (!objective.value || !response.value.trim() || busy.value || checkingAccess.value || attemptCount.value >= 7) return
  const current = ++submitGeneration
  await journey.submitCalibrationAttempt(objective.value.id, response.value, confidence.value)
  if (disposed || current !== submitGeneration) return
  response.value = ''
  await nextTick()
  if (disposed || current !== submitGeneration) return
  if (objective.value) {
    responseInput.value?.focus()
  }
  else {
    const target = completeButton.value
    const element = target instanceof HTMLElement
      ? target
      : (target && '$el' in target && target.$el instanceof HTMLElement ? target.$el : null)
    element?.focus()
  }
}
async function finish() {
  if (!canFinish.value || busy.value || checkingAccess.value) return
  await journey.completeCalibration()
  if (!disposed) await router.push(`/app/learn/${id.value}?section=plan`)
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
      <NuxtLink :to="`/app/learn/${id}`" class="text-sm text-muted-foreground hover:text-foreground">← Back to workspace</NuxtLink>
      <section class="mt-6">
        <p class="font-inter text-xs uppercase tracking-wide text-primary">Calibration</p>
        <h1 class="mt-1 font-dm-sans text-2xl font-bold">Find your starting point</h1>
        <p class="mt-2 text-sm text-muted-foreground">Cold attempts tailor the plan. They cannot award retained mastery.</p>
        <UiCard v-if="objective" class="mt-6 p-5">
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
        <p v-if="error" role="alert" class="mt-4 text-sm text-destructive">{{ error }}</p>
      </section>
    </div>
  </main>
</template>
