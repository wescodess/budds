<script setup lang="ts">
import { computed, ref, useId } from 'vue'
import { AlertCircle, ChevronRight, Lock, RotateCw, WifiOff, X } from '@lucide/vue'
import type {
  PhaseFDeliveredActivityDto,
  PhaseFOpportunityMode,
  PhaseFSubmitFailureState,
} from '~/utils/learn-phase-f-graded-activity'

const props = defineProps<{
  activity: PhaseFDeliveredActivityDto
  opportunityMode: PhaseFOpportunityMode
  selectedOptionId: string | null
  selectedChoiceSummary: string | null
  numericInput: string
  numericLiveEcho: { readonly valid: boolean, readonly text: string, readonly hasInput: boolean } | null
  resumedFromDraft: boolean
  validationError: string | null
  submitFailure: PhaseFSubmitFailureState | null
  submitting: boolean
  controlsDisabled: boolean
  isOnline: boolean
}>()

const emit = defineEmits<{
  'select-option': [optionId: string]
  'clear-selection': []
  'update-numeric': [value: string]
  'submit': []
  'refresh': []
}>()

const uid = useId()
const radioGroupName = `${uid}-choice`
const choiceErrorId = `${uid}-choice-err`
const numericInputId = `${uid}-numeric-input`
const numericHintId = `${uid}-numeric-hint`
const numericErrorId = `${uid}-numeric-err`

const numericInputRef = ref<HTMLInputElement | null>(null)
const radioInputRefs = ref<HTMLInputElement[]>([])

const numericDescribedBy = computed(() =>
  props.validationError ? `${numericHintId} ${numericErrorId}` : numericHintId,
)

const isTestOnly = computed(() => props.opportunityMode === 'test_only')

function setRadioRef(el: unknown, index: number): void {
  if (el instanceof HTMLInputElement) {
    radioInputRefs.value[index] = el
  }
}

function focusPrimaryInput(): void {
  if (props.activity.format === 'numeric') {
    numericInputRef.value?.focus()
    return
  }
  const selectedIndex = props.selectedOptionId
    ? props.activity.options.findIndex(opt => opt.optionId === props.selectedOptionId)
    : 0
  const target = radioInputRefs.value[selectedIndex >= 0 ? selectedIndex : 0] ?? radioInputRefs.value[0]
  target?.focus()
}

function handleClearClick(): void {
  emit('clear-selection')
  focusPrimaryInput()
}

function handleNumericInput(event: Event): void {
  const target = event.target as HTMLInputElement | null
  emit('update-numeric', target?.value ?? '')
}

function handleNumericKeydown(event: KeyboardEvent): void {
  if (event.key === 'Enter') {
    event.preventDefault()
    emit('submit')
  }
}

defineExpose({ focusPrimaryInput })
</script>

<template>
  <aside
    data-testid="phase-f-entry-bench"
    :data-mode="props.opportunityMode"
    aria-label="Response workbench"
    :class="[
      'flex min-w-0 flex-col gap-[18px] bg-card px-3 pb-12 pt-5 sm:px-4 min-[880px]:px-6 min-[880px]:pb-14 min-[880px]:pt-7',
      isTestOnly
        ? 'border-t-2 border-input min-[880px]:border-l-2 min-[880px]:border-t-0'
        : 'border-t border-border min-[880px]:border-l min-[880px]:border-t-0',
    ]"
  >
    <div class="flex items-center justify-between gap-2 border-b border-border pb-3.5">
      <h2 class="font-dm-sans text-base font-semibold text-foreground">
        Your response
      </h2>
      <span class="font-inter text-xs font-medium text-muted-foreground">
        {{ isTestOnly ? 'On your own' : 'Graded' }}
      </span>
    </div>

    <div
      v-if="isTestOnly"
      data-testid="phase-f-test-lock-band"
      role="status"
      data-tone="neutral"
      class="flex items-start gap-2.5 rounded-[10px] border border-border bg-background px-3 py-2.5 text-[13px] leading-[1.5] text-foreground"
    >
      <Lock class="mt-0.5 size-3.5 shrink-0 text-foreground" aria-hidden="true" />
      <span>Test-only opportunity. Hints, worked examples, sources, and chat stay closed until you submit.</span>
    </div>

    <div
      v-if="props.resumedFromDraft"
      data-testid="phase-f-draft-restored-band"
      role="status"
      data-tone="neutral"
      class="flex items-start gap-2.5 border-b border-border pb-3.5"
    >
      <RotateCw class="mt-0.5 size-4 shrink-0 text-foreground" aria-hidden="true" />
      <div class="min-w-0">
        <p class="text-[13px] font-semibold text-foreground">
          Draft restored from this device
        </p>
        <p class="mt-0.5 text-[13px] leading-[1.5] text-muted-foreground">
          Same activity, nothing was sent yet. Edit freely before submitting.
        </p>
      </div>
    </div>

    <fieldset
      v-if="props.activity.format === 'keyed'"
      data-testid="phase-f-keyed-fieldset"
      :aria-describedby="props.validationError ? choiceErrorId : undefined"
      class="m-0 flex min-w-0 flex-col gap-2 border-0 p-0"
    >
      <legend class="mb-2 block w-full p-0 text-[13px] font-semibold text-foreground">
        Select one option
      </legend>

      <div
        v-if="props.selectedOptionId"
        class="flex items-center justify-end"
      >
        <button
          type="button"
          data-testid="phase-f-clear-choice"
          :disabled="props.controlsDisabled"
          class="inline-flex min-h-11 items-center gap-1 rounded-lg px-2 py-1 font-inter text-xs font-medium text-muted-foreground underline decoration-border underline-offset-4 hover:text-foreground hover:decoration-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--learn-focus-ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-card disabled:cursor-not-allowed disabled:opacity-50"
          @click="handleClearClick"
        >
          <X class="size-3.5 shrink-0" aria-hidden="true" />
          <span>Clear</span>
        </button>
      </div>

      <div
        role="radiogroup"
        aria-label="Single choice options"
        class="flex flex-col gap-2"
      >
        <label
          v-for="(option, index) in props.activity.options"
          :key="option.optionId"
          :data-testid="`phase-f-choice-option-${option.displayPrefix}`"
          :data-option-id="option.optionId"
          :data-selected="props.selectedOptionId === option.optionId ? 'true' : 'false'"
          :class="[
            'flex min-h-12 cursor-pointer items-start gap-2.5 rounded-[10px] border px-3 py-2.5 transition-colors motion-reduce:transition-none has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-[var(--learn-focus-ring)] has-[:focus-visible]:ring-offset-2 has-[:focus-visible]:ring-offset-card',
            props.controlsDisabled ? 'cursor-not-allowed opacity-60' : '',
            props.selectedOptionId === option.optionId
              ? 'border-primary bg-source-highlight'
              : props.validationError
                ? 'border-destructive bg-background hover:border-primary'
                : 'border-input bg-background hover:border-primary',
          ]"
        >
          <input
            :ref="el => setRadioRef(el, index)"
            type="radio"
            class="sr-only"
            :name="radioGroupName"
            :value="option.optionId"
            :checked="props.selectedOptionId === option.optionId"
            :disabled="props.controlsDisabled"
            :aria-describedby="props.validationError ? choiceErrorId : undefined"
            @change="emit('select-option', option.optionId)"
          >
          <span
            aria-hidden="true"
            :class="[
              'mt-0.5 inline-flex size-[18px] shrink-0 items-center justify-center rounded-full border-2',
              props.selectedOptionId === option.optionId ? 'border-primary' : 'border-input',
            ]"
          >
            <span
              v-if="props.selectedOptionId === option.optionId"
              class="size-2 rounded-full bg-primary"
            />
          </span>
          <span class="min-w-0 flex-1 break-words text-[13px] leading-[1.5] text-foreground">
            <span
              :class="[
                'mr-1.5 font-inter text-xs font-semibold',
                props.selectedOptionId === option.optionId ? 'text-foreground' : 'text-muted-foreground',
              ]"
            >{{ option.displayPrefix }}.</span>{{ option.text }}
          </span>
        </label>
      </div>

      <p
        v-if="props.validationError"
        :id="choiceErrorId"
        data-testid="phase-f-validation-error"
        role="alert"
        class="mt-1 flex items-start gap-2 text-[13px] font-medium leading-[1.5] text-foreground"
      >
        <AlertCircle class="mt-0.5 size-[18px] shrink-0 text-destructive" aria-hidden="true" />
        <span>{{ props.validationError }}</span>
      </p>
    </fieldset>

    <div
      v-else
      data-testid="phase-f-numeric-panel"
      class="flex flex-col gap-2.5"
    >
      <div
        data-testid="phase-f-declared-unit"
        class="flex items-center justify-between gap-2 rounded-[10px] border border-border bg-background px-3 py-2.5"
      >
        <span class="font-inter text-xs font-medium text-muted-foreground">Declared unit</span>
        <span class="font-inter text-[13px] font-semibold text-foreground">{{ props.activity.unit }}</span>
      </div>

      <label
        :for="numericInputId"
        class="text-[13px] font-semibold text-foreground"
      >
        Enter numeric value
      </label>

      <p
        :id="numericHintId"
        class="font-inter text-xs font-medium leading-[1.45] text-muted-foreground"
      >
        Type numbers only — do not include the unit. Decimals and minus signs are accepted.
      </p>

      <div
        :class="[
          'flex items-center gap-1.5 rounded-xl border bg-background pr-1.5 transition-colors motion-reduce:transition-none',
          props.validationError
            ? 'border-destructive focus-within:ring-2 focus-within:ring-destructive focus-within:ring-offset-0'
            : 'border-input focus-within:border-[var(--learn-focus-ring)] focus-within:ring-2 focus-within:ring-[var(--learn-focus-ring)] focus-within:ring-offset-0',
        ]"
      >
        <input
          :id="numericInputId"
          ref="numericInputRef"
          data-testid="phase-f-numeric-input"
          type="text"
          inputmode="decimal"
          autocomplete="off"
          placeholder="Type number (e.g. 4.0)"
          :value="props.numericInput"
          :disabled="props.controlsDisabled"
          :aria-describedby="numericDescribedBy"
          :aria-invalid="props.validationError ? 'true' : 'false'"
          class="min-h-12 min-w-0 flex-1 bg-transparent px-3.5 py-2.5 text-lg font-semibold text-foreground tabular-nums placeholder:text-sm placeholder:font-normal placeholder:text-muted-foreground focus:outline-none disabled:cursor-not-allowed disabled:opacity-50"
          @input="handleNumericInput"
          @keydown="handleNumericKeydown"
        >
        <button
          v-if="props.numericInput.length > 0"
          type="button"
          data-testid="phase-f-clear-numeric"
          aria-label="Clear number"
          :disabled="props.controlsDisabled"
          class="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-lg text-muted-foreground hover:bg-secondary hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--learn-focus-ring)] disabled:cursor-not-allowed disabled:opacity-50"
          @click="handleClearClick"
        >
          <X class="size-4 shrink-0" aria-hidden="true" />
        </button>
      </div>

      <p
        v-if="props.validationError"
        :id="numericErrorId"
        data-testid="phase-f-validation-error"
        role="alert"
        class="flex items-start gap-2 text-[13px] font-medium leading-[1.5] text-foreground"
      >
        <AlertCircle class="mt-0.5 size-[18px] shrink-0 text-destructive" aria-hidden="true" />
        <span>{{ props.validationError }}</span>
      </p>
    </div>

    <div
      v-if="props.submitFailure"
      data-testid="phase-f-submit-failure"
      role="alert"
      class="flex flex-col gap-2.5 rounded-[10px] border border-destructive/50 bg-background px-3 py-3"
    >
      <div class="flex items-start gap-2.5">
        <WifiOff
          v-if="props.submitFailure.kind === 'offline'"
          class="mt-0.5 size-[18px] shrink-0 text-destructive"
          aria-hidden="true"
        />
        <AlertCircle
          v-else
          class="mt-0.5 size-[18px] shrink-0 text-destructive"
          aria-hidden="true"
        />
        <div class="min-w-0">
          <p class="text-[13px] font-semibold text-foreground">
            {{ props.submitFailure.title }}
          </p>
          <p class="mt-0.5 text-[13px] leading-[1.5] text-muted-foreground">
            {{ props.submitFailure.detail }}
          </p>
        </div>
      </div>

      <button
        v-if="props.submitFailure.needsRefresh"
        type="button"
        data-testid="phase-f-refresh-activity"
        :disabled="props.controlsDisabled || !props.isOnline"
        class="inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-2xl border border-input bg-card px-4 py-2 text-sm font-medium text-foreground hover:bg-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--learn-focus-ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-card disabled:cursor-not-allowed disabled:opacity-50"
        @click="emit('refresh')"
      >
        <RotateCw class="size-4 shrink-0" aria-hidden="true" />
        <span>Refresh activity</span>
      </button>
    </div>

    <div class="flex flex-col gap-1.5 border-t border-border pt-3.5">
      <div
        v-if="props.activity.format === 'keyed'"
        data-testid="phase-f-commitment-echo"
        class="flex flex-wrap items-baseline justify-between gap-1.5"
      >
        <span class="font-inter text-xs font-medium text-muted-foreground">
          {{ props.selectedChoiceSummary ? 'Ready to seal' : 'Status' }}
        </span>
        <span
          :class="props.selectedChoiceSummary ? 'break-words text-sm font-semibold text-foreground tabular-nums' : 'text-[13px] text-muted-foreground'"
        >
          {{ props.selectedChoiceSummary ?? 'No option selected yet' }}
        </span>
      </div>

      <div
        v-else-if="props.numericLiveEcho"
        data-testid="phase-f-commitment-echo"
        class="flex flex-wrap items-baseline justify-between gap-1.5"
      >
        <span class="font-inter text-xs font-medium text-muted-foreground">Will record as</span>
        <span
          :class="props.numericLiveEcho.valid ? 'break-words text-sm font-semibold text-foreground tabular-nums' : 'text-[13px] text-muted-foreground'"
        >
          {{ props.numericLiveEcho.text }}
        </span>
      </div>

      <p class="font-inter text-xs font-medium leading-[1.45] text-muted-foreground">
        One answer. Once submitted, your response is sealed and can’t be edited.
      </p>

      <button
        type="button"
        data-testid="phase-f-submit-button"
        :disabled="props.controlsDisabled || props.submitting"
        class="mt-1.5 inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-2xl bg-primary px-4 py-2.5 text-sm font-semibold text-primary-foreground hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--learn-focus-ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-card disabled:cursor-not-allowed disabled:opacity-50"
        @click="emit('submit')"
      >
        <span>{{ props.submitting ? 'Submitting…' : 'Submit answer' }}</span>
        <ChevronRight v-if="!props.submitting" class="size-4 shrink-0" aria-hidden="true" />
      </button>
    </div>
  </aside>
</template>
