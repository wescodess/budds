<script setup lang="ts">
import { computed, ref } from 'vue'
import { CheckCircle2, CircleDot } from '@lucide/vue'
import {
  HARNESS_BTN_OUTLINE,
  HARNESS_BTN_PRIMARY,
  HARNESS_FOCUS_RING,
  statusToneIconClass,
  type HarnessPreferencesDto,
} from '~/utils/learn-m3-harness-settings'

const props = defineProps<{
  preferences: HarnessPreferencesDto
  harnessPreferencesAvailable: boolean
  isCapabilityOffPreview: boolean
  actionsDisabled: boolean
  busyAction: string | null
  demotePrimaryCta: boolean
}>()

const emit = defineEmits<{
  'set-default-lane': []
  'toggle-fallback': [nextValue: boolean]
  'open-byok': []
}>()

const headingRef = ref<HTMLElement | null>(null)

const isActiveDefault = computed(() =>
  props.isCapabilityOffPreview || props.preferences.activeLane === 'web_open_weight',
)

const pillLabel = computed(() =>
  isActiveDefault.value ? 'Active default · Included' : 'Ready · Included',
)

const pillTone = computed(() => (isActiveDefault.value ? 'primary' as const : 'success' as const))

defineExpose({
  focusHeading() {
    headingRef.value?.focus()
  },
})
</script>

<template>
  <article
    data-testid="harness-pane-web_open_weight"
    class="flex min-w-0 flex-col gap-5"
  >
    <header class="flex flex-col items-start gap-2.5 border-b border-border pb-4 sm:flex-row sm:items-start sm:justify-between">
      <div class="min-w-0 w-full sm:flex-1">
        <span class="font-inter text-xs font-medium text-muted-foreground">
          Lane 1 · web_open_weight
        </span>
        <h2
          ref="headingRef"
          tabindex="-1"
          class="mt-0.5 break-words font-dm-sans text-[22px] font-bold leading-[1.32] tracking-[-0.015em] text-foreground focus:outline-none"
        >
          Budds Open-Weight Default
        </h2>
      </div>
      <span
        data-testid="harness-open-weight-status-pill"
        class="inline-flex max-w-full shrink-0 items-center gap-1.5 rounded-lg border border-border bg-background px-2.5 py-1 font-inter text-xs font-medium text-foreground"
      >
        <CircleDot
          v-if="isActiveDefault"
          :class="['size-3.5 shrink-0', statusToneIconClass(pillTone)]"
          aria-hidden="true"
        />
        <CheckCircle2
          v-else
          :class="['size-3.5 shrink-0', statusToneIconClass(pillTone)]"
          aria-hidden="true"
        />
        <span>{{ pillLabel }}</span>
      </span>
    </header>

    <div class="grid grid-cols-1 gap-3 rounded-xl border border-border bg-card p-4 sm:grid-cols-3">
      <div class="flex min-w-0 flex-col gap-0.5">
        <span class="font-inter text-xs font-medium text-muted-foreground">Study routing</span>
        <span class="break-words text-sm font-medium text-foreground">Open-weight tutor cascade</span>
      </div>
      <div class="flex min-w-0 flex-col gap-0.5">
        <span class="font-inter text-xs font-medium text-muted-foreground">Mastery authority</span>
        <span class="break-words text-sm font-medium text-foreground">Convex T0 &amp; FSRS-7</span>
      </div>
      <div class="flex min-w-0 flex-col gap-0.5">
        <span class="font-inter text-xs font-medium text-muted-foreground">Setup required</span>
        <span class="break-words text-sm font-medium text-foreground">None · Works everywhere</span>
      </div>
    </div>

    <div class="flex flex-col gap-4 rounded-xl border border-border bg-card p-5">
      <div class="min-w-0">
        <h3 class="font-dm-sans text-[15px] font-semibold leading-[1.45] text-foreground">
          Zero-setup study baseline &amp; automatic safety net
        </h3>
        <p class="mt-1 text-sm leading-[1.6] text-muted-foreground">
          Budds routes Personal University study sessions through an open-weight cascade while keeping Convex authoritative for mastery rungs, FSRS-7 scheduling, and rights-withdrawal checks. Whenever a connected external lane is offline, revoked, or unavailable, Budds falls back here without interrupting your session.
        </p>
      </div>

      <div class="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-background px-3.5 py-3">
        <div class="min-w-0 flex-1">
          <p class="text-sm font-medium text-foreground">
            Auto-fallback when external lanes fail
          </p>
          <p class="font-inter text-xs font-medium text-muted-foreground">
            Recommended so offline machines or revoked keys never block a study session.
          </p>
        </div>
        <button
          type="button"
          role="switch"
          data-testid="harness-open-weight-fallback-switch"
          :aria-checked="preferences.fallbackToOpenWeight ? 'true' : 'false'"
          aria-label="Auto-fallback when external lanes fail"
          :disabled="actionsDisabled || !harnessPreferencesAvailable"
          :class="['inline-flex min-h-11 shrink-0 items-center gap-2 rounded-xl px-1.5 py-1 disabled:cursor-not-allowed disabled:opacity-50', HARNESS_FOCUS_RING]"
          @click="emit('toggle-fallback', !preferences.fallbackToOpenWeight)"
        >
          <span
            :class="[
              'relative inline-block h-[22px] w-10 shrink-0 rounded-full border transition-colors motion-reduce:transition-none',
              preferences.fallbackToOpenWeight
                ? 'border-primary bg-primary'
                : 'border-input bg-secondary',
            ]"
          >
            <span
              :class="[
                'absolute top-[2px] size-4 rounded-full transition-all motion-reduce:transition-none',
                preferences.fallbackToOpenWeight
                  ? 'left-[20px] bg-primary-foreground'
                  : 'left-[2px] bg-foreground',
              ]"
            />
          </span>
          <span class="font-inter text-xs font-medium text-foreground">
            {{ preferences.fallbackToOpenWeight ? 'On' : 'Off' }}
          </span>
        </button>
      </div>

      <div class="flex flex-wrap gap-2">
        <button
          v-if="!isActiveDefault"
          type="button"
          data-testid="harness-set-default-web_open_weight"
          :disabled="actionsDisabled || !harnessPreferencesAvailable"
          :class="['w-full sm:w-auto', (demotePrimaryCta || !harnessPreferencesAvailable || actionsDisabled) ? HARNESS_BTN_OUTLINE : HARNESS_BTN_PRIMARY]"
          @click="emit('set-default-lane')"
        >
          {{ busyAction === 'set-lane:web_open_weight' ? 'Saving default…' : 'Set as default lane' }}
        </button>
        <button
          type="button"
          data-testid="harness-open-external-lane-cta"
          :disabled="actionsDisabled"
          :class="['w-full sm:w-auto', (isActiveDefault && !isCapabilityOffPreview && !demotePrimaryCta && !actionsDisabled) ? HARNESS_BTN_PRIMARY : HARNESS_BTN_OUTLINE]"
          @click="emit('open-byok')"
        >
          {{ isCapabilityOffPreview ? 'Inspect BYOK & OpenRouter' : 'Configure BYOK & OpenRouter' }}
        </button>
      </div>
    </div>
  </article>
</template>
