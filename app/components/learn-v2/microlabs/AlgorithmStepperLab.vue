<script setup lang="ts">
import { computed, nextTick, ref, useId } from 'vue'
import { Pause, Play, RotateCcw, SkipBack, SkipForward, Table2 } from '@lucide/vue'
import type {
  AlgorithmStepperEvaluation,
  AlgorithmStepperSpec,
} from '#shared/learn-m4-microlabs'
import {
  buildAlgorithmGraphLayout,
  formatAlgorithmStateValue,
} from '~/utils/learn-m4-microlab-ui'

const props = defineProps<{
  spec: AlgorithmStepperSpec
  evaluation: AlgorithmStepperEvaluation
  controlsDisabled: boolean
  showAccessibleFallback: boolean
  isPlaying: boolean
}>()

const emit = defineEmits<{
  'step-back': []
  'step-forward': []
  'toggle-autoplay': []
  'reset-stepper': []
  'toggle-fallback': []
}>()

const instanceId = useId()
const arrowBaseId = `${instanceId}-arrow-base`
const arrowHighlightId = `${instanceId}-arrow-highlight`

const backButtonRef = ref<HTMLButtonElement | null>(null)
const nextButtonRef = ref<HTMLButtonElement | null>(null)
const playButtonRef = ref<HTMLButtonElement | null>(null)

const graphLayout = computed(() => buildAlgorithmGraphLayout(props.spec, props.evaluation, 640))

const changedKeysSet = computed(() => {
  const keys = new Set<string>()
  for (const entry of props.evaluation.diffFromPrevious.addedStateKeys) keys.add(entry.key)
  for (const entry of props.evaluation.diffFromPrevious.changedStateKeys) keys.add(entry.key)
  return keys
})

const focusRingClass = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--learn-focus-ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-background'

function nodeStatusLabel(status: 'active' | 'visited' | 'unvisited'): string {
  if (status === 'active') return 'Active'
  if (status === 'visited') return 'Visited'
  return 'Unvisited'
}

function nodeFillToken(status: 'active' | 'visited' | 'unvisited'): string {
  return status === 'active' ? 'var(--source-highlight)' : 'var(--card)'
}

function nodeStrokeToken(status: 'active' | 'visited' | 'unvisited'): string {
  if (status === 'active') return 'var(--learn-focus-ring)'
  if (status === 'visited') return 'var(--chart-2)'
  return 'var(--input)'
}

async function handleBackClick(): Promise<void> {
  if (props.controlsDisabled || !props.evaluation.canStepBack) return
  const wasFocused = typeof document !== 'undefined' && document.activeElement === backButtonRef.value
  emit('step-back')
  await nextTick()
  // Focus handoff (Learn Standard #17): if Back just became disabled at step 0, move focus cleanly to Next
  if (wasFocused && backButtonRef.value?.disabled) {
    if (nextButtonRef.value && !nextButtonRef.value.disabled) {
      nextButtonRef.value.focus()
    }
    else if (playButtonRef.value && !playButtonRef.value.disabled) {
      playButtonRef.value.focus()
    }
  }
}

async function handleNextClick(): Promise<void> {
  if (props.controlsDisabled || !props.evaluation.canStepForward) return
  const wasFocused = typeof document !== 'undefined' && document.activeElement === nextButtonRef.value
  emit('step-forward')
  await nextTick()
  // Focus handoff (Learn Standard #17): if Next just became disabled at final step, move focus cleanly to Back
  if (wasFocused && nextButtonRef.value?.disabled) {
    if (backButtonRef.value && !backButtonRef.value.disabled) {
      backButtonRef.value.focus()
    }
    else if (playButtonRef.value && !playButtonRef.value.disabled) {
      playButtonRef.value.focus()
    }
  }
}
</script>

<template>
  <section
    :aria-label="`${spec.algorithmName} stepper`"
    data-testid="microlab-algorithm-frame"
    class="flex flex-col overflow-hidden rounded-xl border border-border bg-card"
  >
    <div class="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 border-b border-border px-3 py-2.5 sm:px-[18px]">
      <span
        data-testid="microlab-algorithm-step-heading"
        class="font-inter text-xs font-semibold text-foreground break-words"
      >
        Step {{ evaluation.currentStepIndex + 1 }} of {{ evaluation.totalSteps }} · {{ evaluation.currentStep.label }}
      </span>
      <button
        type="button"
        data-testid="microlab-fallback-toggle"
        :aria-pressed="showAccessibleFallback"
        :disabled="controlsDisabled"
        :class="`inline-flex min-h-11 shrink-0 items-center justify-center gap-1.5 rounded-lg border border-border bg-transparent px-3 py-2 text-[13px] font-medium text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground disabled:pointer-events-none disabled:opacity-50 ${focusRingClass}`"
        @click="emit('toggle-fallback')"
      >
        <Table2 class="size-4 shrink-0" aria-hidden="true" />
        <span>{{ showAccessibleFallback ? (spec.nodes.length > 0 ? 'Show graph' : 'Show step state') : 'Linear transcript' }}</span>
      </button>
    </div>

    <div class="flex flex-col gap-3.5 p-3 sm:p-[18px]">
      <template v-if="showAccessibleFallback">
        <p class="font-inter text-xs font-medium leading-relaxed text-muted-foreground break-words">
          {{ evaluation.accessibleFallback.summary }}
        </p>
        <ol
          data-testid="microlab-algorithm-transcript"
          class="flex flex-col gap-1.5"
        >
          <li
            v-for="(line, idx) in evaluation.accessibleFallback.transcriptLines"
            :key="idx"
            :aria-current="idx === evaluation.currentStepIndex ? 'step' : undefined"
            :class="[
              'rounded-lg border px-3 py-2 text-xs leading-relaxed break-words',
              idx === evaluation.currentStepIndex
                ? 'border-primary bg-source-highlight font-medium text-foreground'
                : 'border-border bg-background text-foreground',
            ]"
          >
            {{ line }}
          </li>
        </ol>
      </template>

      <template v-else>
        <svg
          v-if="graphLayout.nodes.length > 0"
          data-testid="microlab-algorithm-svg"
          class="block h-auto w-full max-w-full"
          :viewBox="`0 0 ${graphLayout.width} ${graphLayout.height}`"
          role="img"
          :aria-label="`${spec.algorithmName} at step ${evaluation.currentStepIndex + 1} of ${evaluation.totalSteps}: ${evaluation.currentStep.label}`"
        >
          <defs>
            <marker
              :id="arrowBaseId"
              viewBox="0 0 10 10"
              refX="8"
              refY="5"
              markerWidth="6"
              markerHeight="6"
              orient="auto-start-reverse"
            >
              <path d="M 0 1 L 10 5 L 0 9 z" fill="var(--input)" />
            </marker>
            <marker
              :id="arrowHighlightId"
              viewBox="0 0 10 10"
              refX="8"
              refY="5"
              markerWidth="6"
              markerHeight="6"
              orient="auto-start-reverse"
            >
              <path d="M 0 1 L 10 5 L 0 9 z" fill="var(--learn-focus-ring)" />
            </marker>
          </defs>

          <rect
            x="1"
            y="1"
            :width="graphLayout.width - 2"
            :height="graphLayout.height - 2"
            rx="8"
            fill="var(--background)"
            stroke="var(--border)"
            stroke-width="1"
          />

          <g aria-hidden="true">
            <template
              v-for="edge in graphLayout.edges"
              :key="edge.id"
            >
              <line
                :x1="edge.x1.toFixed(1)"
                :y1="edge.y1.toFixed(1)"
                :x2="edge.x2.toFixed(1)"
                :y2="edge.y2.toFixed(1)"
                :stroke="edge.highlighted ? 'var(--learn-focus-ring)' : 'var(--input)'"
                :stroke-width="edge.highlighted ? '2.4' : '1.4'"
                :marker-end="edge.directed ? `url(#${edge.highlighted ? arrowHighlightId : arrowBaseId})` : undefined"
              />
              <g v-if="edge.label">
                <rect
                  :x="(edge.midX - 12).toFixed(1)"
                  :y="(edge.midY - 10).toFixed(1)"
                  width="24"
                  height="17"
                  rx="4"
                  fill="var(--card)"
                  stroke="var(--border)"
                  stroke-width="1"
                />
                <text
                  :x="edge.midX.toFixed(1)"
                  :y="(edge.midY + 2).toFixed(1)"
                  text-anchor="middle"
                  fill="var(--muted-foreground)"
                  class="font-mono text-[10.5px]"
                >
                  {{ edge.label }}
                </text>
              </g>
            </template>

            <g
              v-for="node in graphLayout.nodes"
              :key="node.id"
              :data-node-id="node.id"
              :data-node-status="node.status"
            >
              <rect
                :x="(node.cx - node.width / 2).toFixed(1)"
                :y="(node.cy - node.height / 2).toFixed(1)"
                :width="node.width"
                :height="node.height"
                rx="10"
                :fill="nodeFillToken(node.status)"
                :stroke="nodeStrokeToken(node.status)"
                :stroke-width="node.status === 'active' ? '2.4' : '1.4'"
              />
              <text
                :x="node.cx.toFixed(1)"
                :y="(node.cy - 6).toFixed(1)"
                text-anchor="middle"
                fill="var(--foreground)"
                class="font-dm-sans text-xs font-semibold"
              >
                {{ node.label }}
              </text>
              <text
                :x="node.cx.toFixed(1)"
                :y="(node.cy + 12).toFixed(1)"
                text-anchor="middle"
                fill="var(--muted-foreground)"
                class="font-inter text-[10.5px] font-medium"
              >
                {{ nodeStatusLabel(node.status) }}{{ node.group ? ` · ${node.group}` : '' }}
              </text>
            </g>
          </g>
        </svg>

        <div
          v-else
          data-testid="microlab-algorithm-state-board"
          class="flex flex-col gap-3 rounded-xl border border-border bg-background p-4"
        >
          <div
            v-for="entry in evaluation.currentStep.stateSnapshot"
            :key="`board-${entry.key}`"
            class="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-2.5 last:border-b-0 last:pb-0"
          >
            <span class="font-inter text-xs font-medium text-muted-foreground">{{ entry.key }}</span>
            <div
              v-if="Array.isArray(entry.value)"
              class="flex flex-wrap gap-1.5"
            >
              <span
                v-for="(item, itemIdx) in entry.value"
                :key="`${entry.key}-${itemIdx}`"
                class="inline-flex min-w-8 items-center justify-center rounded-md border border-border bg-card px-2 py-1 font-mono text-xs font-semibold text-foreground"
              >
                {{ item === null ? 'null' : String(item) }}
              </span>
              <span
                v-if="entry.value.length === 0"
                class="font-mono text-xs text-muted-foreground"
              >
                []
              </span>
            </div>
            <span
              v-else
              class="font-mono text-xs font-semibold text-foreground"
            >
              {{ formatAlgorithmStateValue(entry.value) }}
            </span>
          </div>
        </div>

        <p
          data-testid="microlab-algorithm-caption"
          class="text-sm leading-relaxed text-foreground break-words"
        >
          {{ evaluation.currentStep.caption }}
        </p>
      </template>
    </div>

    <div class="flex flex-col gap-3.5 border-t border-border bg-background p-3 sm:px-[18px] sm:py-4">
      <div class="flex flex-wrap items-center justify-between gap-2.5">
        <div class="flex flex-wrap items-center gap-2">
          <button
            ref="playButtonRef"
            type="button"
            data-testid="microlab-stepper-play"
            :aria-pressed="isPlaying"
            :disabled="controlsDisabled"
            :class="`inline-flex min-h-11 shrink-0 items-center justify-center gap-2 rounded-xl bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground transition-colors hover:bg-primary/90 disabled:pointer-events-none disabled:opacity-50 ${focusRingClass}`"
            @click="emit('toggle-autoplay')"
          >
            <Pause v-if="isPlaying" class="size-4 shrink-0" aria-hidden="true" />
            <Play v-else class="size-4 shrink-0" aria-hidden="true" />
            <span>{{ isPlaying ? 'Pause' : 'Play' }}</span>
          </button>

          <button
            ref="backButtonRef"
            type="button"
            data-testid="microlab-stepper-back"
            :disabled="controlsDisabled || !evaluation.canStepBack"
            :class="`inline-flex min-h-11 shrink-0 items-center justify-center gap-1.5 rounded-lg border border-input bg-background px-3.5 py-2 text-[13px] font-medium text-foreground transition-colors hover:border-primary hover:bg-secondary disabled:pointer-events-none disabled:opacity-50 ${focusRingClass}`"
            @click="handleBackClick"
          >
            <SkipBack class="size-4 shrink-0" aria-hidden="true" />
            <span>Back</span>
          </button>

          <button
            ref="nextButtonRef"
            type="button"
            data-testid="microlab-stepper-next"
            :disabled="controlsDisabled || !evaluation.canStepForward"
            :class="`inline-flex min-h-11 shrink-0 items-center justify-center gap-1.5 rounded-lg border border-input bg-background px-3.5 py-2 text-[13px] font-medium text-foreground transition-colors hover:border-primary hover:bg-secondary disabled:pointer-events-none disabled:opacity-50 ${focusRingClass}`"
            @click="handleNextClick"
          >
            <SkipForward class="size-4 shrink-0" aria-hidden="true" />
            <span>Next</span>
          </button>

          <button
            type="button"
            data-testid="microlab-stepper-reset"
            :disabled="controlsDisabled"
            :class="`inline-flex min-h-11 shrink-0 items-center justify-center gap-1.5 rounded-lg border border-border bg-transparent px-3 py-2 text-[13px] font-medium text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground disabled:pointer-events-none disabled:opacity-50 ${focusRingClass}`"
            @click="emit('reset-stepper')"
          >
            <RotateCcw class="size-4 shrink-0" aria-hidden="true" />
            <span>Reset</span>
          </button>
        </div>

        <span
          data-testid="microlab-stepper-progress"
          class="font-inter text-xs font-medium tabular-nums text-muted-foreground"
        >
          Step {{ evaluation.currentStepIndex + 1 }} / {{ evaluation.totalSteps }}
        </span>
      </div>

      <div
        v-if="evaluation.currentStep.stateSnapshot.length > 0"
        data-testid="microlab-algorithm-state-tokens"
        class="flex flex-wrap gap-2 border-t border-border pt-3"
      >
        <span
          v-for="entry in evaluation.currentStep.stateSnapshot"
          :key="`token-${entry.key}`"
          :data-testid="`microlab-state-token-${entry.key}`"
          :data-changed="changedKeysSet.has(entry.key) ? 'true' : 'false'"
          :class="[
            'inline-flex max-w-full items-center gap-1.5 rounded-sm border px-2.5 py-1.5 text-xs',
            changedKeysSet.has(entry.key)
              ? 'border-primary bg-source-highlight text-foreground'
              : 'border-border bg-card text-foreground',
          ]"
        >
          <span class="font-inter font-medium text-muted-foreground">{{ entry.key }}</span>
          <span class="font-mono font-semibold break-all text-foreground">{{ formatAlgorithmStateValue(entry.value) }}</span>
          <span
            v-if="changedKeysSet.has(entry.key)"
            class="sr-only"
          >
            (updated)
          </span>
        </span>
      </div>
    </div>
  </section>
</template>
