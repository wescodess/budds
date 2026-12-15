<script setup lang="ts">
import { toValue } from 'vue'
import { useLearnV2Journey } from '~/composables/useLearnV2Journey'
import { isInvalidLearnDeepLinkParam, resolveLearnDeepLinkState } from '~/utils/learn-deep-link-recovery'

const route = useRoute()
const router = useRouter()
const id = computed(() => String(route.params.learningVoidId ?? ''))
const journey = useLearnV2Journey(id)
const response = ref('')
const confidence = ref(3)
const { allowed, checkingAccess, busy, error, mission, readFailure } = journey
const missionPending = computed(() => 'missionPending' in journey ? Boolean(toValue(journey.missionPending)) : (!mission.value && !readFailure.value))
const missionError = computed(() => ('missionError' in journey ? toValue(journey.missionError) : null) ?? null)
const deepLinkState = computed(() => resolveLearnDeepLinkState({
  pending: missionPending.value,
  hasRecord: Boolean(mission.value),
  pauseDenied: Boolean(readFailure.value && !readFailure.value.retryable),
  error: missionError.value ?? (readFailure.value?.retryable ? new Error('Could not load this study link.') : null),
  invalidParam: isInvalidLearnDeepLinkParam(id.value),
}))
const retryingRead = ref(false)
async function retryMissionRead() {
  if (retryingRead.value) return
  retryingRead.value = true
  try { await journey.retryRead() }
  finally { retryingRead.value = false }
}
const attemptedIds = computed(() => new Set((mission.value?.calibration?.attempts ?? []).map((attempt: { objectiveId: unknown }) => String(attempt.objectiveId))))
const attemptCount = computed(() => attemptedIds.value.size)
const calibratableObjectives = computed(() => journey.objectives.value.filter(item => (
  item.coverage !== 'gap'
  && item.sourceLinks.some(link => link.coverage !== 'gap' && link.evidenceStatus !== 'evidence_unavailable')
)))
const objective = computed(() => calibratableObjectives.value.find(item => !attemptedIds.value.has(item.id)) ?? null)
const canFinish = computed(() => attemptCount.value >= 3 && attemptCount.value <= 7)
async function submit() { if (!objective.value || !response.value.trim() || attemptCount.value >= 7) return; await journey.submitCalibrationAttempt(objective.value.id, response.value, confidence.value); response.value = '' }
async function finish() { if (!canFinish.value) return; await journey.completeCalibration(); await router.push(`/app/learn/${id.value}?section=plan`) }
</script>

<template>
  <main data-testid="learn-v2-calibration">
    <section v-if="checkingAccess" class="mx-auto max-w-2xl px-4 py-8" aria-live="polite">Checking learning access…</section>
    <section v-else-if="!allowed" class="mx-auto max-w-2xl px-4 py-8">This learning experience is not available for this account.</section>
    <div v-else-if="deepLinkState === 'paused' && readFailure" class="mx-auto max-w-2xl px-4 py-8">
      <NuxtLink :to="`/app/learn/${id}`" class="text-sm text-muted-foreground hover:text-foreground">← Back to workspace</NuxtLink>
      <section class="mt-6">
        <LearnOpenCheckNotice :failure="readFailure" density="page" data-testid="learn-v2-calibration-read-paused" />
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
      v-else-if="deepLinkState === 'unavailable' || !mission"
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
          <textarea v-model="response" data-testid="learn-v2-calibration-response" rows="6" class="mt-4 w-full rounded-lg border border-input bg-background p-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" placeholder="Write your best answer before seeing any teaching…" />
          <label class="mt-4 block text-sm">How confident are you? <select v-model.number="confidence" class="ml-2 rounded border border-input bg-background px-2 py-1"><option v-for="value in 5" :key="value" :value="value">{{ value }} / 5</option></select></label>
          <div class="mt-5 flex flex-wrap gap-3">
            <UiButton data-testid="learn-v2-calibration-submit" :disabled="!response.trim() || busy || attemptCount >= 7" @click="submit">Submit cold attempt</UiButton>
            <UiButton v-if="canFinish" variant="outline" data-testid="learn-v2-calibration-complete" :disabled="busy" @click="finish">Build plan preview</UiButton>
          </div>
        </UiCard>
        <UiCard v-else class="mt-6 p-5">
          <h2 class="font-dm-sans text-lg font-semibold">Ready to build your plan?</h2>
          <p class="mt-2 text-sm text-muted-foreground">{{ canFinish ? 'Your calibration is ready to inform the plan.' : calibratableObjectives.length < 3 ? 'Add and accept supporting sources for at least three capabilities before calibration can finish.' : 'Complete at least three unique calibration attempts before continuing.' }}</p>
          <UiButton class="mt-4" data-testid="learn-v2-calibration-complete" :disabled="busy || !canFinish" @click="finish">Build plan preview</UiButton>
        </UiCard>
        <p v-if="error" role="alert" class="mt-4 text-sm text-destructive">{{ error }}</p>
      </section>
    </div>
  </main>
</template>
