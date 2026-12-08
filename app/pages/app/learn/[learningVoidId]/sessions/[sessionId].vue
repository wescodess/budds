<script setup lang="ts">
import { useNow } from '@vueuse/core'
import { api } from '#convex/api'
import type { LearnTodayTeachingProjection } from '#shared/learn-v2-teaching-api'
import { useLearnDeepLinkQuery } from '~/composables/useLearnDeepLinkQuery'
import { isInvalidLearnDeepLinkParam, resolveLearnDeepLinkState } from '~/utils/learn-deep-link-recovery'

const route = useRoute()
const router = useRouter()
const id = computed(() => String(route.params.sessionId ?? ''))
const voidId = computed(() => String(route.params.learningVoidId ?? ''))
const { allowed, checkingAccess } = useLearnV2Access()
const invalidParams = computed(() => isInvalidLearnDeepLinkParam(voidId.value) || isInvalidLearnDeepLinkParam(id.value))
const candidateArgs = computed(() => ({ learningVoidId: voidId.value as never, studySessionId: id.value as never }))
const candidateQuery = import.meta.client
  ? useLearnDeepLinkQuery(api.learnV2Journey.getSessionCandidate, candidateArgs, { enabled: computed(() => allowed.value && !invalidParams.value) })
  : { data: ref(null), pending: ref(false), error: ref<Error | null>(null), status: ref<'idle'>('idle'), refresh: async () => {} }
const candidate = computed(() => candidateQuery.data.value as { status: string, studySessionId: string, assessmentOpportunityId?: string, sessionRevision: number, scheduledStartAt: number, scheduledEndAt: number, timezone: string, objective: { title: string, capability: string, estimatedMinutes: number | null }, plan: { recordRevision: number }, blueprint: { recordRevision: number }, content: { revision: number } | null, teachingProjection?: LearnTodayTeachingProjection | null } | null)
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
      :candidate="{ studySessionId: candidate.studySessionId, status: candidate.status, assessmentOpportunityId: candidate.assessmentOpportunityId, sessionRevision: candidate.sessionRevision, contentRevision: candidate.content.revision, planRecordRevision: candidate.plan.recordRevision, blueprintRecordRevision: candidate.blueprint.recordRevision, objectiveTitle: candidate.objective.title, capability: candidate.objective.capability, estimatedMinutes: candidate.objective.estimatedMinutes ?? 25, scheduledStartAt: candidate.scheduledStartAt, scheduledEndAt: candidate.scheduledEndAt, timezone: candidate.timezone, reason: 'workspace', progress: { retained: 0, independent: 0, total: 0 } }"
      :teaching-projection="candidate.teachingProjection ?? null"
      @leave="router.back()"
    />
  </main>
</template>
