<script setup lang="ts">
import { useNow } from '@vueuse/core'
import { api } from '#convex/api'
import type { LearnTodayTeachingProjection } from '#shared/learn-v2-teaching-api'
import { useLearnDeepLinkQuery } from '~/composables/useLearnDeepLinkQuery'
import { useTreatmentTeachingQuery } from '~/composables/useTreatmentTeachingQuery'
import { isInvalidLearnDeepLinkParam, resolveLearnDeepLinkState } from '~/utils/learn-deep-link-recovery'
import { readTeachingContract, teachingQueryPayload } from '~/utils/learn-v2-teaching-router'

const route = useRoute()
const router = useRouter()
const id = computed(() => String(route.params.sessionId ?? ''))
const voidId = computed(() => String(route.params.learningVoidId ?? ''))
const { allowed, checkingAccess, treatmentContract } = useLearnV2Access()
// Treatment accounts read the session handoff through the versioned registration.
const treatment = computed(() => readTeachingContract(treatmentContract))
const invalidParams = computed(() => isInvalidLearnDeepLinkParam(voidId.value) || isInvalidLearnDeepLinkParam(id.value))
const candidateArgs = computed(() => ({ learningVoidId: voidId.value as never, studySessionId: id.value as never }))
const ordinaryCandidateQuery = import.meta.client
  ? useLearnDeepLinkQuery(api.learnV2Journey.getSessionCandidate, candidateArgs, { enabled: computed(() => allowed.value && !treatment.value && !invalidParams.value) })
  : { data: ref(null), pending: ref(false), error: ref<Error | null>(null), status: ref<'idle'>('idle'), refresh: async () => {} }
const treatmentCandidateArgs = computed(() => ({ contract: treatment.value ?? 'learn-v2.teaching.v1' as const, learningVoidId: voidId.value, studySessionId: id.value }))
const treatmentCandidateQuery = import.meta.client
  ? useTreatmentTeachingQuery(api.learnV2Teaching.getSessionCandidate, treatmentCandidateArgs, { enabled: computed(() => allowed.value && !!treatment.value && !invalidParams.value) })
  : { data: ref(null), pending: ref(false), error: ref<Error | null>(null), status: ref<'idle'>('idle'), refresh: async () => {} }
const candidateQuery = {
  data: computed(() => treatment.value ? teachingQueryPayload(treatmentCandidateQuery.data.value, 'candidate') : ordinaryCandidateQuery.data.value),
  pending: computed(() => Boolean((treatment.value ? treatmentCandidateQuery : ordinaryCandidateQuery).pending.value)),
  error: computed(() => (treatment.value ? treatmentCandidateQuery : ordinaryCandidateQuery).error.value ?? null),
  refresh: () => (treatment.value ? treatmentCandidateQuery : ordinaryCandidateQuery).refresh(),
}
const candidate = computed(() => candidateQuery.data.value as { status: string, studySessionId: string, assessmentPurpose?: string, assessmentOpportunityId?: string, sessionRevision: number, scheduledStartAt: number, scheduledEndAt: number, timezone: string, objective: { title: string, capability: string, estimatedMinutes: number | null }, plan: { recordRevision: number }, blueprint: { recordRevision: number }, content: { revision: number } | null, teachingProjection?: LearnTodayTeachingProjection | null } | null)
const candidatePending = computed(() => Boolean(candidateQuery.pending.value))
const candidateError = computed(() => candidateQuery.error.value ?? null)
const deepLinkState = computed(() => resolveLearnDeepLinkState({
  pending: candidatePending.value,
  hasRecord: Boolean(candidate.value),
  error: candidateError.value,
  invalidParam: invalidParams.value,
}))
const retryingCandidate = ref(false)
async function retryCandidate() {
  if (retryingCandidate.value) return
  retryingCandidate.value = true
  try { await candidateQuery.refresh() }
  finally { retryingCandidate.value = false }
}
const now = useNow({ interval: 1_000 })
const isFuture = computed(() => Boolean(candidate.value && candidate.value.scheduledStartAt > now.value.getTime()))
</script>

<template>
  <main class="min-h-full" data-testid="learn-v2-session">
    <section v-if="checkingAccess" class="mx-auto max-w-2xl p-6" aria-live="polite">Checking learning access…</section>
    <section v-else-if="!allowed" class="mx-auto max-w-2xl p-6">This learning experience is not available for this account.</section>
    <LearnDeepLinkRecovery
      v-else-if="deepLinkState === 'error'"
      mode="error"
      :retrying="retryingCandidate"
      data-testid="learn-v2-session-read-error"
      retry-test-id="learn-v2-session-read-retry"
      @retry="retryCandidate"
    />
    <section v-else-if="deepLinkState === 'loading'" class="mx-auto max-w-2xl p-6" aria-live="polite">Preparing your focused session…</section>
    <LearnDeepLinkRecovery
      v-else-if="deepLinkState === 'unavailable' || !candidate"
      mode="unavailable"
      data-testid="learn-v2-session-unavailable"
    />
    <section v-else-if="candidate.status === 'planned' || !candidate.content" class="mx-auto max-w-2xl p-6" aria-live="polite">This session is scheduled and its study material is still being prepared.</section>
    <section v-else-if="isFuture" data-testid="learn-v2-session-scheduled" class="mx-auto max-w-2xl p-6" aria-live="polite">This session is scheduled for a future time. It will become available at its planned start.</section>
    <LearnV2TodaySession
      v-else
      :candidate="{ studySessionId: candidate.studySessionId, status: candidate.status, ...(candidate.assessmentPurpose ? { assessmentPurpose: candidate.assessmentPurpose } : {}), assessmentOpportunityId: candidate.assessmentOpportunityId, sessionRevision: candidate.sessionRevision, contentRevision: candidate.content.revision, planRecordRevision: candidate.plan.recordRevision, blueprintRecordRevision: candidate.blueprint.recordRevision, objectiveTitle: candidate.objective.title, capability: candidate.objective.capability, estimatedMinutes: candidate.objective.estimatedMinutes ?? 25, scheduledStartAt: candidate.scheduledStartAt, scheduledEndAt: candidate.scheduledEndAt, timezone: candidate.timezone, reason: 'workspace', progress: { retained: 0, independent: 0, total: 0 } }"
      :teaching-projection="candidate.teachingProjection ?? null"
      @leave="router.back()"
    />
  </main>
</template>
