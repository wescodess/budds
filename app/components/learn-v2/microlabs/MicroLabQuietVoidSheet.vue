<script setup lang="ts">
import { computed, nextTick, ref, useId, watch } from 'vue'
import {
  AlertTriangle,
  ArrowLeft,
  ChevronDown,
  Info,
  LoaderCircle,
  RotateCcw,
  ShieldAlert,
} from '@lucide/vue'
import type {
  AlgorithmStepperEvaluation,
  AlgorithmStepperSpec,
  CurveSliderPlotterEvaluation,
  CurveSliderPlotterSpec,
  ProbabilityBayesSimulatorEvaluation,
  ProbabilityBayesSimulatorSpec,
} from '#shared/learn-m4-microlabs'
import { useLearnM4MicroLab } from '~/composables/useLearnM4MicroLab'
import {
  MICROLAB_FOOTER_EXPLORATION_NOTE,
  MICROLAB_PROVENANCE_BADGE_META,
  MICROLAB_UNGRADED_LABEL,
} from '~/utils/learn-m4-microlab-ui'
import AlgorithmStepperLab from './AlgorithmStepperLab.vue'
import CurveSliderPlotterLab from './CurveSliderPlotterLab.vue'
import ProbabilitySimulatorLab from './ProbabilitySimulatorLab.vue'

// All boolean props are strictly required (G-08: zero optional boolean props coercing undefined -> false).
const props = defineProps<{
  enabled: boolean
  checkingAccess: boolean
  showBackAction: boolean
  template: unknown
  withdrawnCanonicalUrls?: ReadonlySet<string> | ReadonlyArray<string> | null
  subjectTitle?: string | null
  autoplayIntervalMs?: number
}>()

const emit = defineEmits<{
  'back-to-session': []
}>()

const sheetId = useId()
const suppressedHeadingId = `${sheetId}-suppressed-heading`
const emptyHeadingId = `${sheetId}-empty-heading`
const unavailableHeadingId = `${sheetId}-unavailable-heading`

const sheetRootRef = ref<HTMLElement | null>(null)
const mainHeadingRef = ref<HTMLHeadingElement | null>(null)
const suppressedHeadingRef = ref<HTMLHeadingElement | null>(null)

const controller = useLearnM4MicroLab({
  enabled: () => props.enabled,
  checkingAccess: () => props.checkingAccess,
  template: () => props.template,
  withdrawnCanonicalUrls: () => props.withdrawnCanonicalUrls,
  subjectTitle: () => props.subjectTitle,
  autoplayIntervalMs: props.autoplayIntervalMs,
})

const focusRingClass = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--learn-focus-ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-background'

const provenanceMeta = computed(() => {
  const tier = controller.projectedTemplate.value?.provenanceTier ?? 'T2'
  return MICROLAB_PROVENANCE_BADGE_META[tier]
})

const curveSpec = computed<CurveSliderPlotterSpec | null>(() => {
  const spec = controller.hydratedSpec.value
  return spec && spec.engine === 'curve_slider_plotter' ? spec : null
})

const curveEvaluation = computed<CurveSliderPlotterEvaluation | null>(() => {
  const ev = controller.evaluation.value
  return ev && ev.engine === 'curve_slider_plotter' ? ev : null
})

const algorithmSpec = computed<AlgorithmStepperSpec | null>(() => {
  const spec = controller.hydratedSpec.value
  return spec && spec.engine === 'algorithm_stepper' ? spec : null
})

const algorithmEvaluation = computed<AlgorithmStepperEvaluation | null>(() => {
  const ev = controller.evaluation.value
  return ev && ev.engine === 'algorithm_stepper' ? ev : null
})

const probabilitySpec = computed<ProbabilityBayesSimulatorSpec | null>(() => {
  const spec = controller.hydratedSpec.value
  return spec && spec.engine === 'probability_bayes_simulator' ? spec : null
})

const probabilityEvaluation = computed<ProbabilityBayesSimulatorEvaluation | null>(() => {
  const ev = controller.evaluation.value
  return ev && ev.engine === 'probability_bayes_simulator' ? ev : null
})

const showInteractiveFrame = computed(() =>
  (controller.lifecycle.value === 'ready' || controller.lifecycle.value === 'pending_access')
  && controller.hydratedSpec.value !== null
  && controller.evaluation.value !== null,
)

const displayTitle = computed(() => {
  if (controller.projectedTemplate.value?.title) {
    return controller.projectedTemplate.value.title
  }
  if (controller.lifecycle.value === 'pending_access') {
    return 'Interactive micro-lab'
  }
  if (controller.lifecycle.value === 'unavailable') {
    return 'Interactive micro-lab unavailable'
  }
  return 'Interactive micro-lab'
})

// Focus retention across lifecycle transitions (Learn Standard #17 / G-08):
// if keyboard focus was inside the sheet when transitioning to suppressed or pending_access,
// hand focus cleanly to the relevant heading instead of letting it drop to document.body.
watch(
  () => controller.lifecycle.value,
  async (nextState, prevState) => {
    if (typeof document === 'undefined' || nextState === prevState) return
    const root = sheetRootRef.value
    const active = document.activeElement
    const focusWasInside = Boolean(root && active && root.contains(active) && active !== document.body)
    if (!focusWasInside) return

    const capturedEpoch = controller.controllerEpoch.value
    await nextTick()
    if (controller.controllerEpoch.value !== capturedEpoch) return

    if (nextState === 'suppressed') {
      suppressedHeadingRef.value?.focus()
    }
    else if (nextState === 'pending_access' || nextState === 'unavailable' || nextState === 'empty') {
      mainHeadingRef.value?.focus()
    }
  },
)

function handleBackToSession(): void {
  if (props.checkingAccess || controller.lifecycle.value === 'suppressed') return
  emit('back-to-session')
}

defineExpose({
  controller,
})
</script>

<template>
  <div
    v-if="controller.isEnabled.value"
    ref="sheetRootRef"
    data-testid="microlab-quiet-void-sheet"
    :data-lifecycle="controller.lifecycle.value"
    :data-epoch="controller.controllerEpoch.value"
    class="w-full"
  >
    <div
      role="status"
      aria-live="polite"
      aria-atomic="true"
      data-tone="neutral"
      data-testid="microlab-live-region"
      class="sr-only"
    >
      {{ controller.liveAnnouncement.value }}
    </div>

    <header class="mx-auto flex w-full max-w-[800px] flex-wrap items-center justify-between gap-x-4 gap-y-2 px-3.5 pb-2 pt-4 sm:px-6">
      <div class="inline-flex items-center gap-2 font-inter text-xs font-medium text-muted-foreground">
        <span
          class="size-[7px] shrink-0 rounded-full bg-primary"
          aria-hidden="true"
        />
        <span>Today · {{ controller.safeSubjectTitle.value }}</span>
      </div>

      <button
        v-if="showBackAction && controller.lifecycle.value !== 'suppressed'"
        type="button"
        data-testid="microlab-back-button"
        :disabled="checkingAccess"
        :class="`inline-flex min-h-11 shrink-0 items-center justify-center gap-1.5 rounded-lg border border-border bg-transparent px-3 py-2 text-[13px] font-medium text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground disabled:pointer-events-none disabled:opacity-50 ${focusRingClass}`"
        @click="handleBackToSession"
      >
        <ArrowLeft class="size-4 shrink-0" aria-hidden="true" />
        <span>Back to session</span>
      </button>
    </header>

    <div class="mx-auto flex w-full max-w-[800px] flex-col gap-5 px-3.5 pb-12 pt-3 sm:px-6">
      <div class="flex flex-col gap-2.5">
        <h1
          ref="mainHeadingRef"
          tabindex="-1"
          data-testid="microlab-title"
          class="font-dm-sans text-2xl font-bold leading-tight tracking-tight text-foreground break-words focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--learn-focus-ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-background"
        >
          {{ displayTitle }}
        </h1>

        <div class="flex flex-wrap items-center gap-2">
          <span
            data-testid="microlab-ungraded-pill"
            class="inline-flex max-w-full items-center gap-1.5 rounded-sm border border-input bg-source-highlight px-2.5 py-1 font-inter text-xs font-medium text-foreground"
          >
            {{ MICROLAB_UNGRADED_LABEL }}
          </span>

          <span
            v-if="controller.lifecycle.value === 'suppressed'"
            data-testid="microlab-provenance-pill"
            class="inline-flex max-w-full items-center gap-1.5 rounded-sm border border-border bg-card px-2.5 py-1 font-inter text-xs font-medium text-foreground"
          >
            <span
              class="size-[7px] shrink-0 rounded-full bg-[var(--learn-attention)]"
              aria-hidden="true"
            />
            <span>Rights-dependent source · Under review</span>
          </span>

          <span
            v-else-if="controller.projectedTemplate.value"
            data-testid="microlab-provenance-pill"
            class="inline-flex max-w-full items-center gap-1.5 rounded-sm border border-border bg-card px-2.5 py-1 font-inter text-xs font-medium text-foreground"
          >
            <span
              :class="`size-[7px] shrink-0 rounded-full ${provenanceMeta.dotClass}`"
              aria-hidden="true"
            />
            <span>{{ provenanceMeta.shortLabel }}</span>
          </span>
        </div>

        <p
          v-if="controller.lifecycle.value !== 'suppressed' && controller.projectedTemplate.value?.summary"
          data-testid="microlab-summary"
          class="text-sm leading-relaxed text-muted-foreground break-words"
        >
          {{ controller.projectedTemplate.value.summary }}
        </p>
      </div>

      <!-- Fail-closed Rights-Withdrawn Suppressed state: ZERO interactive controls, ZERO plot/step/sim data, ZERO fallback transcripts -->
      <section
        v-if="controller.lifecycle.value === 'suppressed'"
        role="alert"
        :aria-labelledby="suppressedHeadingId"
        data-testid="microlab-suppressed-panel"
        class="flex max-w-[680px] flex-col gap-3.5 rounded-lg border border-border border-l-[3px] border-l-destructive bg-card p-5 sm:p-6"
      >
        <div class="flex items-start gap-3">
          <ShieldAlert
            class="mt-0.5 size-5 shrink-0 text-destructive"
            aria-hidden="true"
          />
          <h2
            :id="suppressedHeadingId"
            ref="suppressedHeadingRef"
            tabindex="-1"
            class="font-dm-sans text-lg font-semibold leading-snug text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--learn-focus-ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-card"
          >
            Temporarily unavailable pending rights review
          </h2>
        </div>

        <p
          data-testid="microlab-suppression-notice"
          class="text-sm leading-relaxed text-foreground break-words"
        >
          {{ controller.suppressionNotice.value }}
        </p>

        <p class="border-t border-border pt-3 font-inter text-xs font-medium text-muted-foreground">
          Fail-closed policy active · Cache-Control: no-store · Offline cache excluded · {{ controller.withdrawnSourceCount.value }} backing {{ controller.withdrawnSourceCount.value === 1 ? 'source' : 'sources' }} under review
        </p>
      </section>

      <!-- Empty state -->
      <section
        v-else-if="controller.lifecycle.value === 'empty'"
        role="status"
        :aria-labelledby="emptyHeadingId"
        data-testid="microlab-empty-panel"
        class="flex max-w-[680px] flex-col gap-3.5 rounded-lg border border-border bg-card p-5 sm:p-6"
      >
        <div class="flex items-start gap-3">
          <Info
            class="mt-0.5 size-5 shrink-0 text-[var(--learn-attention)]"
            aria-hidden="true"
          />
          <h2
            :id="emptyHeadingId"
            class="font-dm-sans text-lg font-semibold leading-snug text-foreground"
          >
            No interactive lab attached to this step yet
          </h2>
        </div>
        <p class="text-sm leading-relaxed text-foreground break-words">
          Interactive micro-labs are optional, ungraded exploration tools. Continue with your reading step or check again when a lab is linked.
        </p>
        <div
          v-if="showBackAction"
          class="flex flex-wrap gap-2.5 pt-1"
        >
          <button
            type="button"
            data-testid="microlab-empty-continue"
            :disabled="checkingAccess"
            :class="`inline-flex min-h-11 shrink-0 items-center justify-center gap-2 rounded-xl bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground transition-colors hover:bg-primary/90 disabled:pointer-events-none disabled:opacity-50 ${focusRingClass}`"
            @click="handleBackToSession"
          >
            <span>Continue Today session</span>
          </button>
        </div>
      </section>

      <!-- Fail-closed Unavailable / Rejected (#20 or malformed schema) state -->
      <section
        v-else-if="controller.lifecycle.value === 'unavailable'"
        role="alert"
        :aria-labelledby="unavailableHeadingId"
        data-testid="microlab-unavailable-panel"
        :data-reason="controller.unavailableReason.value ?? 'invalid_envelope'"
        class="flex max-w-[680px] flex-col gap-3.5 rounded-lg border border-border border-l-[3px] border-l-destructive bg-card p-5 sm:p-6"
      >
        <div class="flex items-start gap-3">
          <AlertTriangle
            class="mt-0.5 size-5 shrink-0 text-destructive"
            aria-hidden="true"
          />
          <h2
            :id="unavailableHeadingId"
            class="font-dm-sans text-lg font-semibold leading-snug text-foreground"
          >
            Interactive micro-lab unavailable
          </h2>
        </div>
        <p class="text-sm leading-relaxed text-foreground break-words">
          {{ controller.unavailableMessage.value ?? 'This interactive lab could not be verified for safe display and has been withheld.' }}
        </p>
        <div
          v-if="showBackAction"
          class="flex flex-wrap gap-2.5 pt-1"
        >
          <button
            type="button"
            data-testid="microlab-unavailable-continue"
            :disabled="checkingAccess"
            :class="`inline-flex min-h-11 shrink-0 items-center justify-center gap-2 rounded-xl bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground transition-colors hover:bg-primary/90 disabled:pointer-events-none disabled:opacity-50 ${focusRingClass}`"
            @click="handleBackToSession"
          >
            <span>Return to Today session</span>
          </button>
        </div>
      </section>

      <!-- Active Ready or Pending Access states -->
      <template v-else>
        <div
          v-if="controller.lifecycle.value === 'pending_access'"
          role="status"
          data-testid="microlab-pending-access-banner"
          class="flex items-start gap-2.5 rounded-md border border-border border-l-[3px] border-l-[var(--learn-attention)] bg-card px-3.5 py-3 text-foreground"
        >
          <LoaderCircle
            class="mt-0.5 size-4 shrink-0 text-[var(--learn-attention)] motion-safe:animate-spin"
            aria-hidden="true"
          />
          <div>
            <div class="text-[13.5px] font-semibold leading-snug text-foreground">
              Confirming workspace access…
            </div>
            <p class="mt-0.5 text-[13px] leading-relaxed text-muted-foreground">
              Interactive controls stay disabled until access is confirmed.
            </p>
          </div>
        </div>

        <div
          v-if="controller.unavailableReason.value === 'evaluation_error'"
          role="alert"
          data-testid="microlab-evaluation-error-banner"
          class="flex items-start gap-2.5 rounded-xl border border-border border-l-[3px] border-l-destructive bg-card px-3.5 py-3 text-foreground"
        >
          <AlertTriangle
            class="mt-0.5 size-4 shrink-0 text-destructive"
            aria-hidden="true"
          />
          <div>
            <div class="text-[13.5px] font-semibold leading-snug text-foreground">
              Model update paused — numeric boundary limit reached
            </div>
            <p class="mt-0.5 text-[13px] leading-relaxed text-muted-foreground">
              {{ controller.unavailableMessage.value }}
            </p>
            <div class="mt-3">
              <button
                type="button"
                data-testid="microlab-recover-evaluation"
                :disabled="controller.controlsDisabled.value"
                :class="`inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-input bg-background px-3.5 py-2 text-[13px] font-medium text-foreground transition-colors hover:border-primary hover:bg-secondary disabled:pointer-events-none disabled:opacity-50 ${focusRingClass}`"
                @click="controller.recoverEvaluationError()"
              >
                <RotateCcw class="size-4 shrink-0" aria-hidden="true" />
                <span>Reset to defaults</span>
              </button>
            </div>
          </div>
        </div>

        <CurveSliderPlotterLab
          v-if="showInteractiveFrame && curveSpec && curveEvaluation"
          :spec="curveSpec"
          :evaluation="curveEvaluation"
          :controls-disabled="controller.controlsDisabled.value"
          :show-accessible-fallback="controller.showAccessibleFallback.value"
          @update-parameter="controller.setCurveParameter($event.paramId, $event.value)"
          @reset-parameters="controller.resetCurveParameters()"
          @toggle-fallback="controller.toggleAccessibleFallback()"
        />

        <AlgorithmStepperLab
          v-else-if="showInteractiveFrame && algorithmSpec && algorithmEvaluation"
          :spec="algorithmSpec"
          :evaluation="algorithmEvaluation"
          :controls-disabled="controller.controlsDisabled.value"
          :show-accessible-fallback="controller.showAccessibleFallback.value"
          :is-playing="controller.isPlaying.value"
          @step-back="controller.stepBack()"
          @step-forward="controller.stepForward()"
          @toggle-autoplay="controller.toggleAutoplay()"
          @reset-stepper="controller.resetStepper()"
          @toggle-fallback="controller.toggleAccessibleFallback()"
        />

        <ProbabilitySimulatorLab
          v-else-if="showInteractiveFrame && probabilitySpec && probabilityEvaluation"
          :spec="probabilitySpec"
          :evaluation="probabilityEvaluation"
          :controls-disabled="controller.controlsDisabled.value"
          :show-accessible-fallback="controller.showAccessibleFallback.value"
          @update-mc-probability="controller.setMonteCarloProbability($event)"
          @update-mc-trials="controller.setMonteCarloTrials($event)"
          @update-mc-seed="controller.setMonteCarloSeed($event)"
          @reseed-mc="controller.reseedMonteCarlo()"
          @rerun-mc="controller.rerunMonteCarlo()"
          @update-bayes-prior="controller.setDiscreteBayesPrior($event.hypothesisId, $event.value)"
          @update-bayes-likelihood="controller.setDiscreteBayesLikelihood($event.hypothesisId, $event.value)"
          @reset-probability="controller.resetProbability()"
          @toggle-fallback="controller.toggleAccessibleFallback()"
        />

        <div
          v-if="controller.projectedTemplate.value"
          class="flex flex-col gap-3 border-t border-border pt-3"
        >
          <details
            v-if="controller.lifecycle.value === 'ready' && controller.projectedTemplate.value.sourceDependencies.length > 0"
            data-testid="microlab-source-attribution"
            class="overflow-hidden rounded-md border border-border bg-background"
          >
            <summary
              :class="`flex min-h-11 cursor-pointer list-none items-center justify-between gap-2.5 px-3.5 py-2.5 font-inter text-xs font-medium text-foreground hover:bg-secondary [&::-webkit-details-marker]:hidden ${focusRingClass}`"
            >
              <span>Provenance &amp; source attribution ({{ provenanceMeta.tier }})</span>
              <ChevronDown class="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
            </summary>
            <div class="flex flex-col gap-2.5 border-t border-border px-3.5 py-3">
              <p class="font-inter text-xs font-medium leading-relaxed text-muted-foreground">
                {{ provenanceMeta.note }}
              </p>
              <div class="flex flex-col border-t border-border">
                <div
                  v-for="dep in controller.projectedTemplate.value.sourceDependencies"
                  :key="dep.canonicalUrl"
                  class="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 border-b border-border py-2 last:border-b-0"
                >
                  <span class="font-inter text-xs font-medium text-muted-foreground break-words">
                    {{ dep.attribution }}
                  </span>
                  <span class="font-mono text-xs font-semibold text-foreground">
                    {{ dep.license }}
                  </span>
                </div>
              </div>
            </div>
          </details>

          <p
            v-else
            class="font-inter text-xs font-medium leading-relaxed text-muted-foreground"
          >
            {{ provenanceMeta.note }}
          </p>

          <p class="font-inter text-xs font-medium leading-relaxed text-muted-foreground">
            {{ MICROLAB_FOOTER_EXPLORATION_NOTE }}
          </p>
        </div>
      </template>
    </div>
  </div>
</template>
