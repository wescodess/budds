<script setup lang="ts">
import { nextTick, toValue } from 'vue'
import { useLearnV2Journey } from '~/composables/useLearnV2Journey'
import type { LearnScheduleInput, LearnWorkspaceSection } from '~/types/learn-v2-journey'
import { isInvalidLearnDeepLinkParam, resolveLearnDeepLinkState } from '~/utils/learn-deep-link-recovery'
import { selectWorkspaceStartSession } from '~/utils/learn-v2-workspace-session'
import {
  LEARN_M4_MULTIMODAL_STUDIO_ENTRY_ENABLED,
  MultimodalStudioQuietVoidFolioEntry,
} from '~/lib/learn-m4-multimodal-entry'
import {
  LEARN_M4_MICROLAB_ENTRY_ENABLED,
  MicroLabQuietVoidSheetEntry,
} from '~/lib/learn-m4-microlab-entry'
import {
  LEARN_M4_CODE_SANDBOX_ENTRY_ENABLED,
  CodeSandboxQuietVoidSheetEntry,
} from '~/lib/learn-m4-code-sandbox-entry'
import {
  createLearnM4VoidHostBridge,
  type LearnM4VoidSurfaceId,
} from '~/lib/learn-m4-void-host-bridge'

const route = useRoute()
const router = useRouter()
const id = computed(() => String(route.params.learningVoidId ?? ''))
const rawSection = computed(() => String(route.query.section ?? 'overview'))
const activeSection = computed<LearnWorkspaceSection>(() => ['overview', 'sources', 'map', 'plan', 'progress'].includes(rawSection.value) ? rawSection.value as LearnWorkspaceSection : 'overview')
const journey = useLearnV2Journey(id, { calibrationProjection: true })
const { allowed, checkingAccess, mission, readFailure, snapshot, sources, objectives, readiness, plan, busy, error, generation, generationIsActive, canResearch, researching, researchResults } = journey
const missionPending = computed(() => 'missionPending' in journey ? Boolean(toValue(journey.missionPending)) : (!mission.value && !readFailure.value))
const missionError = computed(() => ('missionError' in journey ? toValue(journey.missionError) : null) ?? null)
const calibrationState = computed(() => ('calibrationState' in journey ? toValue(journey.calibrationState) : null) ?? null)
const calibrationFallbackActive = computed(() => ('calibrationFallbackActive' in journey ? Boolean(toValue(journey.calibrationFallbackActive)) : false))
const calibrationStatePending = computed(() => ('calibrationStatePending' in journey ? Boolean(toValue(journey.calibrationStatePending)) : false))
const calibrationStateError = computed(() => ('calibrationStateError' in journey ? toValue(journey.calibrationStateError) : null) ?? null)
const calibrationStateFailure = computed(() => ('calibrationStateFailure' in journey ? toValue(journey.calibrationStateFailure) : null) ?? null)
const calibrationRecoveryStatus = computed<'calibration' | 'plan_review' | null>(() => {
  if (isInvalidLearnDeepLinkParam(id.value) || mission.value || !calibrationState.value || calibrationStateFailure.value) return null
  const status = calibrationState.value.learningVoid?.status
  if (status === 'calibration') return 'calibration'
  if (status === 'plan_review' && calibrationState.value.calibration?.completed === true) return 'plan_review'
  return null
})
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
  hasRecord: Boolean((mission.value && snapshot.value) || calibrationRecoveryStatus.value),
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
const editingPlan = ref(false)
const selectedSourceId = ref<string | null>(null)
function generationStatusLabel(status: string) { return ({ queued: 'Queued', leased: 'Preparing', running: 'Generating', awaiting_approval: 'Ready for review', completed: 'Completed', failed: 'Needs attention' } as Record<string, string>)[status] ?? status.replaceAll('_', ' ') }
async function savePlan(input: LearnScheduleInput) {
  try {
    if (plan.value) {
      await journey.editPlanPreview(input, 'availability_changed')
      editingPlan.value = false
    } else await journey.createPlanPreview(input)
  } catch {
    // The journey composable retains the actionable error for the editor.
  }
}
function navigate(section: LearnWorkspaceSection) { void router.replace({ query: { ...route.query, section } }) }
function nextAction() {
  const action = snapshot.value?.nextAction.kind
  if (action === 'calibrate') void router.push(`/app/learn/${id.value}/calibration`)
  else if (action === 'start_session' || action === 'resume_session') {
    const session = selectWorkspaceStartSession(mission.value?.plan?.sessions, action)
    if (session) void router.push(`/app/learn/${id.value}/sessions/${session._id}`)
  }
  else navigate(action === 'review_sources' || action === 'finish_setup' ? 'sources' : action === 'review_map' ? 'map' : action === 'review_plan' ? 'plan' : 'overview')
}

const m4VoidBridge = (
  LEARN_M4_MULTIMODAL_STUDIO_ENTRY_ENABLED
  || LEARN_M4_MICROLAB_ENTRY_ENABLED
  || LEARN_M4_CODE_SANDBOX_ENTRY_ENABLED
)
  ? createLearnM4VoidHostBridge({
      learningVoidId: id,
      blueprintRevisionId: computed(() => mission.value?.currentBlueprint?._id ?? null),
      allowed,
      checkingAccess,
      readBlocked: computed(() => Boolean(readFailure.value)),
      sources,
      subjectTitle: computed(() => snapshot.value?.title ?? null),
      initialSurface: computed(() => (typeof route.query.m4 === 'string' ? route.query.m4 : null)),
    })
  : null

const m4FocusRingClass = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--learn-focus-ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-background'
const m4StudioLauncherRef = ref<HTMLButtonElement | null>(null)
const m4MicroLabLauncherRef = ref<HTMLButtonElement | null>(null)
const m4CodeSandboxLauncherRef = ref<HTMLButtonElement | null>(null)
let lastOpenedM4Surface: LearnM4VoidSurfaceId | null = null
let m4CloseFocusGeneration = 0

function openM4VoidSurface(surface: LearnM4VoidSurfaceId): void {
  if (!m4VoidBridge || checkingAccess.value || !allowed.value || readFailure.value) return
  if (surface === 'studio' && !m4VoidBridge.studioCheckingAccess.value && !m4VoidBridge.studioEnabled.value) return
  lastOpenedM4Surface = surface
  m4VoidBridge.openSurface(surface)
}

async function closeM4VoidSurface(): Promise<void> {
  if (!m4VoidBridge) return
  const targetSurface = m4VoidBridge.activeSurface.value ?? lastOpenedM4Surface
  m4VoidBridge.closeSurface()
  if (route.query.m4 !== undefined) {
    const nextQuery = { ...route.query }
    delete nextQuery.m4
    void Promise.resolve(router.replace({ query: nextQuery })).catch(() => {})
  }
  const captured = ++m4CloseFocusGeneration
  await nextTick()
  if (captured !== m4CloseFocusGeneration) return
  if (targetSurface === 'studio') m4StudioLauncherRef.value?.focus()
  else if (targetSurface === 'microlab') m4MicroLabLauncherRef.value?.focus()
  else if (targetSurface === 'code_sandbox') m4CodeSandboxLauncherRef.value?.focus()
}
</script>
<template>
  <main>
    <section v-if="checkingAccess" class="mx-auto max-w-2xl p-6" aria-live="polite">Checking learning access…</section>
    <section v-else-if="!allowed" class="mx-auto max-w-2xl p-6">This learning experience is not available for this account.</section>
    <section v-else-if="deepLinkState === 'paused' && effectiveReadFailure" class="mx-auto max-w-2xl p-6"><LearnOpenCheckNotice :failure="effectiveReadFailure" density="page" data-testid="learn-v2-workspace-read-paused" /></section>
    <LearnDeepLinkRecovery v-else-if="deepLinkState === 'error'" mode="error" :retrying="retryingRead" data-testid="learn-v2-workspace-read-error" retry-test-id="learn-v2-workspace-read-retry" @retry="retryMissionRead" />
    <section v-else-if="deepLinkState === 'loading'" class="mx-auto max-w-2xl p-6" aria-live="polite">Loading learning workspace…</section>
    <section v-else-if="deepLinkState === 'ready' && calibrationRecoveryStatus" aria-labelledby="learn-v2-workspace-calibration-recovery-title" class="mx-auto w-full max-w-2xl px-4 py-8 sm:px-6" data-testid="learn-v2-workspace-calibration-recovery">
      <UiCard class="gap-3 p-5 shadow-none sm:p-6">
        <p class="font-inter text-xs font-medium text-muted-foreground">{{ calibrationRecoveryStatus === 'plan_review' ? 'Study plan' : 'Calibration' }}</p>
        <h1 id="learn-v2-workspace-calibration-recovery-title" class="font-dm-sans text-xl font-bold text-balance text-foreground">{{ calibrationRecoveryStatus === 'plan_review' ? 'Continue to study plan preview' : 'Continue calibration' }}</h1>
        <p class="text-sm leading-relaxed text-pretty text-muted-foreground">{{ calibrationRecoveryStatus === 'plan_review' ? 'Full source workspace views are unavailable while a linked source is unavailable. Your surviving calibration is saved, and you can build or review your study plan preview directly.' : 'Full source workspace views are unavailable while a linked source is unavailable. You can still calibrate your remaining capabilities directly.' }}</p>
        <div class="mt-2 flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center">
          <NuxtLink :to="`/app/learn/${encodeURIComponent(id)}/calibration`" data-testid="learn-v2-workspace-open-calibration-recovery" class="inline-flex min-h-11 items-center justify-center rounded-xl bg-primary px-5 py-2.5 text-sm font-semibold text-primary-foreground transition-opacity hover:opacity-90 motion-reduce:transition-none focus-visible:outline-2 focus-visible:outline-transparent focus-visible:outline-offset-2 focus-visible:ring-2 focus-visible:ring-[var(--learn-focus-ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-background">{{ calibrationRecoveryStatus === 'plan_review' ? 'Continue to study plan preview' : 'Continue calibration' }}</NuxtLink>
          <NuxtLink to="/app/learn" data-testid="learn-v2-workspace-back-to-hub" class="inline-flex min-h-11 items-center justify-center rounded-xl border border-input bg-background px-4 py-2.5 text-sm font-medium text-foreground transition-colors hover:bg-secondary motion-reduce:transition-none focus-visible:outline-2 focus-visible:outline-transparent focus-visible:outline-offset-2 focus-visible:ring-2 focus-visible:ring-[var(--learn-focus-ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-background">Back to Learning Hub</NuxtLink>
        </div>
      </UiCard>
    </section>
    <LearnDeepLinkRecovery v-else-if="deepLinkState === 'unavailable' || !snapshot" mode="unavailable" data-testid="learn-v2-workspace-unavailable" />
    <LearnV2MissionWorkspaceShell v-else :mission="snapshot" :active-section="activeSection" :readiness="readiness" @navigate="navigate" @act="nextAction">
      <template v-if="readFailure"><LearnOpenCheckNotice v-if="!readFailure.retryable" :failure="readFailure" density="page" class="mb-4" data-testid="learn-v2-workspace-sources-read-paused" /><div v-else role="alert" data-testid="learn-v2-workspace-sources-read-error" class="rounded-lg border border-destructive/40 p-3 text-sm text-destructive mb-4"><p>Could not load the sources for this workspace.</p><button type="button" data-testid="learn-v2-workspace-sources-read-retry" class="mt-2 font-medium text-primary underline underline-offset-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" @click="journey.retryRead">Try again</button></div></template>
      <p v-if="error" role="alert" class="mb-4 rounded-lg border border-destructive/40 p-3 text-sm text-destructive">{{ error }} Refresh this workspace before retrying if another change was made.</p>
      <section v-if="activeSection === 'overview'" class="space-y-6">
        <template v-if="(LEARN_M4_MULTIMODAL_STUDIO_ENTRY_ENABLED || LEARN_M4_MICROLAB_ENTRY_ENABLED || LEARN_M4_CODE_SANDBOX_ENTRY_ENABLED) && m4VoidBridge && !readFailure && m4VoidBridge.activeSurface.value">
          <div
            v-if="LEARN_M4_MULTIMODAL_STUDIO_ENTRY_ENABLED && m4VoidBridge.activeSurface.value === 'studio'"
            data-testid="learn-v2-void-m4-studio-host"
          >
            <section
              v-if="m4VoidBridge.studioModuleLoading.value || !m4VoidBridge.studioController.value"
              role="status"
              aria-live="polite"
              data-testid="learn-v2-void-m4-studio-loading"
              class="rounded-xl border border-border bg-card p-5 text-sm text-foreground"
            >
              Checking Multimodal Studio access…
            </section>
            <component
              :is="MultimodalStudioQuietVoidFolioEntry"
              v-else-if="MultimodalStudioQuietVoidFolioEntry"
              :enabled="m4VoidBridge.studioEnabled.value"
              :checking-access="m4VoidBridge.studioCheckingAccess.value"
              :show-back-action="true"
              :studio-controller="m4VoidBridge.studioController.value"
              @back-to-session="closeM4VoidSurface"
            />
          </div>

          <div
            v-else-if="LEARN_M4_MICROLAB_ENTRY_ENABLED && m4VoidBridge.activeSurface.value === 'microlab'"
            data-testid="learn-v2-void-m4-microlab-host"
            class="space-y-4"
          >
            <div
              v-if="m4VoidBridge.microLabOptions.value.length > 1"
              class="flex flex-wrap items-center gap-2"
              data-testid="learn-v2-void-m4-microlab-selector"
            >
              <button
                v-for="lab in m4VoidBridge.microLabOptions.value"
                :key="lab.id"
                type="button"
                :data-testid="`learn-v2-void-m4-microlab-option-${lab.id}`"
                :aria-pressed="(m4VoidBridge.selectedMicroLabId.value ?? m4VoidBridge.microLabOptions.value[0]?.id) === lab.id"
                :disabled="checkingAccess"
                :class="`inline-flex min-h-11 items-center rounded-xl border px-3 py-2 text-xs font-medium transition-colors disabled:pointer-events-none disabled:opacity-50 ${
                  (m4VoidBridge.selectedMicroLabId.value ?? m4VoidBridge.microLabOptions.value[0]?.id) === lab.id
                    ? 'border-primary bg-card text-foreground'
                    : 'border-border bg-background text-muted-foreground hover:text-foreground'
                } ${m4FocusRingClass}`"
                @click="m4VoidBridge.selectMicroLab(lab.id)"
              >
                {{ lab.title }}
              </button>
            </div>
            <component
              :is="MicroLabQuietVoidSheetEntry"
              v-if="MicroLabQuietVoidSheetEntry"
              :enabled="allowed && !readFailure"
              :checking-access="checkingAccess || m4VoidBridge.microLabLoading.value"
              :show-back-action="true"
              :template="m4VoidBridge.activeMicroLabTemplate.value"
              :withdrawn-canonical-urls="m4VoidBridge.withdrawnCanonicalUrls.value"
              :subject-title="snapshot.title"
              @back-to-session="closeM4VoidSurface"
            />
          </div>

          <div
            v-else-if="LEARN_M4_CODE_SANDBOX_ENTRY_ENABLED && m4VoidBridge.activeSurface.value === 'code_sandbox'"
            data-testid="learn-v2-void-m4-code-sandbox-host"
            class="space-y-4"
          >
            <div
              v-if="m4VoidBridge.codeSandboxOptions.value.length > 1"
              class="flex flex-wrap items-center gap-2"
              data-testid="learn-v2-void-m4-code-sandbox-selector"
            >
              <button
                v-for="lab in m4VoidBridge.codeSandboxOptions.value"
                :key="lab.id"
                type="button"
                :data-testid="`learn-v2-void-m4-code-sandbox-option-${lab.id}`"
                :aria-pressed="(m4VoidBridge.selectedCodeSandboxId.value ?? m4VoidBridge.codeSandboxOptions.value[0]?.id) === lab.id"
                :disabled="checkingAccess"
                :class="`inline-flex min-h-11 items-center rounded-xl border px-3 py-2 text-xs font-medium transition-colors disabled:pointer-events-none disabled:opacity-50 ${
                  (m4VoidBridge.selectedCodeSandboxId.value ?? m4VoidBridge.codeSandboxOptions.value[0]?.id) === lab.id
                    ? 'border-primary bg-card text-foreground'
                    : 'border-border bg-background text-muted-foreground hover:text-foreground'
                } ${m4FocusRingClass}`"
                @click="m4VoidBridge.selectCodeSandbox(lab.id)"
              >
                {{ lab.title }}
              </button>
            </div>
            <component
              :is="CodeSandboxQuietVoidSheetEntry"
              v-if="CodeSandboxQuietVoidSheetEntry"
              :enabled="allowed && !readFailure"
              :checking-access="checkingAccess || m4VoidBridge.codeSandboxLoading.value"
              :show-back-action="true"
              :template="m4VoidBridge.activeCodeSandboxTemplate.value"
              :withdrawn-canonical-urls="m4VoidBridge.withdrawnCanonicalUrls.value"
              :subject-title="snapshot.title"
              @back-to-session="closeM4VoidSurface"
            />
          </div>
        </template>
        <template v-else>
          <UiCard class="p-5"><h2 class="font-dm-sans text-xl font-bold">{{ snapshot.nextAction.label }}</h2><p class="mt-2 text-sm text-muted-foreground">{{ snapshot.nextAction.detail }}</p><UiButton class="mt-4" data-testid="learn-v2-workspace-continue" @click="nextAction">Continue</UiButton></UiCard>
          <UiCard
            v-if="(LEARN_M4_MULTIMODAL_STUDIO_ENTRY_ENABLED || LEARN_M4_MICROLAB_ENTRY_ENABLED || LEARN_M4_CODE_SANDBOX_ENTRY_ENABLED) && m4VoidBridge && !readFailure"
            data-testid="learn-v2-m4-void-shelf"
            class="gap-3 p-5 shadow-none"
          >
            <div>
              <h2 class="font-dm-sans text-lg font-semibold text-foreground">
                Study studio &amp; interactive labs
              </h2>
              <p class="mt-1 text-sm text-muted-foreground">
                Ungraded exploration surfaces for this subject. They do not alter mastery grades.
              </p>
            </div>
            <div class="flex flex-wrap items-center gap-3">
              <button
                v-if="LEARN_M4_MULTIMODAL_STUDIO_ENTRY_ENABLED && MultimodalStudioQuietVoidFolioEntry"
                ref="m4StudioLauncherRef"
                type="button"
                data-testid="learn-v2-open-multimodal-studio"
                :disabled="checkingAccess || m4VoidBridge.studioCheckingAccess.value || !m4VoidBridge.studioEnabled.value"
                :aria-disabled="checkingAccess || m4VoidBridge.studioCheckingAccess.value || !m4VoidBridge.studioEnabled.value ? 'true' : undefined"
                :class="`inline-flex min-h-11 items-center justify-center rounded-xl border border-input bg-background px-4 py-2 text-sm font-medium text-foreground transition-colors hover:border-primary hover:bg-secondary disabled:pointer-events-none disabled:opacity-50 ${m4FocusRingClass}`"
                @click="openM4VoidSurface('studio')"
              >
                Multimodal Studio
              </button>
              <button
                v-if="LEARN_M4_MICROLAB_ENTRY_ENABLED && MicroLabQuietVoidSheetEntry"
                ref="m4MicroLabLauncherRef"
                type="button"
                data-testid="learn-v2-open-microlab"
                :disabled="checkingAccess"
                :aria-disabled="checkingAccess ? 'true' : undefined"
                :class="`inline-flex min-h-11 items-center justify-center rounded-xl border border-input bg-background px-4 py-2 text-sm font-medium text-foreground transition-colors hover:border-primary hover:bg-secondary disabled:pointer-events-none disabled:opacity-50 ${m4FocusRingClass}`"
                @click="openM4VoidSurface('microlab')"
              >
                Interactive Micro-Lab
              </button>
              <button
                v-if="LEARN_M4_CODE_SANDBOX_ENTRY_ENABLED && CodeSandboxQuietVoidSheetEntry"
                ref="m4CodeSandboxLauncherRef"
                type="button"
                data-testid="learn-v2-open-code-sandbox"
                :disabled="checkingAccess"
                :aria-disabled="checkingAccess ? 'true' : undefined"
                :class="`inline-flex min-h-11 items-center justify-center rounded-xl border border-input bg-background px-4 py-2 text-sm font-medium text-foreground transition-colors hover:border-primary hover:bg-secondary disabled:pointer-events-none disabled:opacity-50 ${m4FocusRingClass}`"
                @click="openM4VoidSurface('code_sandbox')"
              >
                Code Sandbox
              </button>
            </div>
          </UiCard>
          <LearnV2CapabilityShelf :objectives="objectives" @open-objective="navigate('progress')" @start-review="nextAction" />
        </template>
      </section>
      <section v-else-if="activeSection === 'sources'" class="space-y-5">
        <LearnV2EvidenceDesk :sources="sources" :selected-source-id="selectedSourceId" :can-research="canResearch" :research-busy="researching" :research-results="researchResults" @select-source="selectedSourceId = $event" @research="journey.researchPublicSources" @accept-source="sourceId => { const source = sources.find(item => item.id === sourceId); if (source) journey.acceptSource(source) }" @prepare-source="sourceId => { const source = sources.find(item => item.id === sourceId); if (source) journey.prepareSource(source) }" @reject-source="sourceId => { const source = sources.find(item => item.id === sourceId); if (source) journey.rejectSource(source) }" @add-url="journey.addUrlSource" />
        <UiCard v-if="mission?.currentBlueprint" class="p-4"><p class="text-sm text-muted-foreground">When the accepted evidence is ready, generate an editable capability map.</p><p v-if="generation" class="mt-2 text-sm text-muted-foreground" data-testid="learn-v2-map-generation-status">Map generation: {{ generationStatusLabel(generation.status) }}<template v-if="generation.terminalReason"> · {{ generation.terminalReason.replaceAll('_', ' ') }}</template></p><UiButton class="mt-3" data-testid="learn-v2-generate-map" :disabled="busy || generationIsActive || !mission.sources.counts.accepted" @click="journey.startMapGeneration">{{ generationIsActive ? 'Generating learning map…' : 'Generate learning map' }}</UiButton></UiCard>
      </section>
      <section v-else-if="activeSection === 'map'" class="space-y-5">
        <LearnV2LearningTrail :objectives="objectives" :sources="sources" :busy="busy" :loading="generationIsActive" :can-accept="snapshot.lifecycle === 'map_review'" :save="journey.editLearningMap" @accept="journey.acceptLearningMap" @manage-sources="navigate('sources')" />
      </section>
      <section v-else-if="activeSection === 'plan'" class="space-y-5">
        <LearnV2StudyPlanEditor v-if="!plan || editingPlan" :input="journey.planInput()" :busy="busy" :error="error" :submit-label="plan ? 'Update plan preview' : 'Build plan preview'" @submit="savePlan" @cancel="editingPlan = false" />
        <LearnV2StudyRhythm v-else :plan="plan" @accept-plan="journey.acceptPlan" @edit-plan="editingPlan = true" @resolve-constraint="editingPlan = true" />
      </section>
      <LearnV2CapabilityShelf v-else-if="activeSection === 'progress'" :objectives="objectives" @start-review="nextAction" />
    </LearnV2MissionWorkspaceShell>
  </main>
</template>
