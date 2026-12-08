<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useId, watch } from 'vue'
import { BookOpen, CircleAlert, Lightbulb, LoaderCircle, X } from '@lucide/vue'
import LearnRichContent from '~/components/learn/RichContent.vue'
import type { LearnRichContentBody } from '#shared/learn-rich-content'
import type { LearnRichCitationClaim, LearnRichCitationSelectPayload, LearnRichDeliveryReport } from '~/utils/render-learn-mermaid'

export type HelpDrawerMode = 'options' | 'worked_example' | 'hint'

const props = withDefaults(defineProps<{
  open: boolean
  mode: HelpDrawerMode
  postSealFreeReopen?: boolean
  loading?: boolean
  error?: string | null
  workedExampleAvailable: boolean
  workedExampleTitle: string
  workedExampleBody: LearnRichContentBody | null
  workedExampleClaims: readonly LearnRichCitationClaim[]
  workedExampleAllowedClaimOrders?: readonly number[]
  workedExampleSurfaceId?: string | null
  contentRevision?: number | null
  hintAvailable?: boolean
  hintBody?: LearnRichContentBody | null
  hintPlainText?: string | null
  hintClaims?: readonly LearnRichCitationClaim[]
  hintAllowedClaimOrders?: readonly number[]
  teachingEpochId?: string | null
  forbiddenLinkOrigins?: readonly string[]
  plainTextFallbackOnly?: boolean
}>(), {
  postSealFreeReopen: false,
  loading: false,
  error: null,
  workedExampleAllowedClaimOrders: undefined,
  workedExampleSurfaceId: null,
  contentRevision: null,
  hintAvailable: true,
  hintBody: null,
  hintPlainText: null,
  hintClaims: () => [],
  hintAllowedClaimOrders: undefined,
  teachingEpochId: null,
  forbiddenLinkOrigins: () => [],
  plainTextFallbackOnly: false,
})

const emit = defineEmits<{
  close: []
  selectExample: []
  selectHint: []
  citationSelect: [payload: LearnRichCitationSelectPayload]
  deliveryChange: [report: LearnRichDeliveryReport]
}>()

const drawerRef = ref<HTMLElement | null>(null)
const headingRef = ref<HTMLElement | null>(null)
const closeButtonRef = ref<HTMLButtonElement | null>(null)
const headingId = `${useId()}-help-heading`

const headingText = computed(() => {
  if (props.mode === 'worked_example') return 'Worked example'
  if (props.mode === 'hint') return 'Hint'
  return 'Help with this case'
})

const closeAriaLabel = computed(() => {
  if (props.mode === 'worked_example') return 'Close the example'
  if (props.mode === 'hint') return 'Close hint'
  return 'Close help'
})

function getFocusableElements(container: HTMLElement): HTMLElement[] {
  return Array.from(
    container.querySelectorAll<HTMLElement>(
      'a[href], button:not([disabled]), summary, textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])',
    ),
  ).filter((el) => {
    if (el.getAttribute('aria-hidden') === 'true') return false
    const closedDetails = el.closest('details:not([open])')
    if (!closedDetails) return true
    if (el.tagName !== 'SUMMARY' || el.parentElement !== closedDetails) return false
    return !closedDetails.parentElement?.closest('details:not([open])')
  })
}

function onKeydown(event: KeyboardEvent) {
  if (!props.open) return
  if (event.key === 'Escape') {
    event.preventDefault()
    emit('close')
    return
  }
  if (event.key === 'Tab' && drawerRef.value) {
    const focusables = getFocusableElements(drawerRef.value)
    if (focusables.length === 0) {
      event.preventDefault()
      headingRef.value?.focus()
      return
    }
    const first = focusables[0]!
    const last = focusables[focusables.length - 1]!
    const active = document.activeElement as HTMLElement | null
    if (event.shiftKey) {
      if (!active || active === first || !drawerRef.value.contains(active)) {
        event.preventDefault()
        last.focus()
      }
    }
    else if (!active || active === last || !drawerRef.value.contains(active)) {
      event.preventDefault()
      first.focus()
    }
  }
}

watch(
  () => [props.open, props.mode] as const,
  async ([isOpen]) => {
    if (!isOpen) return
    await nextTick()
    if (headingRef.value) {
      headingRef.value.focus()
    }
    else {
      closeButtonRef.value?.focus()
    }
  },
)

onMounted(() => {
  if (typeof window !== 'undefined') {
    window.addEventListener('keydown', onKeydown)
  }
})

onBeforeUnmount(() => {
  if (typeof window !== 'undefined') {
    window.removeEventListener('keydown', onKeydown)
  }
})
</script>

<template>
  <template v-if="open">
    <div
      data-testid="learn-session-help-backdrop"
      class="fixed inset-0 z-40 bg-background/70"
      aria-hidden="true"
      @click="emit('close')"
    />
    <div
      ref="drawerRef"
      role="dialog"
      aria-modal="true"
      :aria-labelledby="headingId"
      data-testid="learn-session-help-drawer"
      :data-help-mode="mode"
      class="fixed inset-x-0 bottom-0 z-50 max-h-[75dvh] overflow-y-auto rounded-t-2xl border-t border-border bg-card p-5 shadow-lg sm:inset-x-auto sm:inset-y-0 sm:right-0 sm:max-h-none sm:w-96 sm:rounded-none sm:border-l sm:border-t-0"
    >
      <div class="flex items-start justify-between gap-3">
        <h2
          :id="headingId"
          ref="headingRef"
          tabindex="-1"
          data-testid="learn-session-help-heading"
          class="font-dm-sans text-lg font-semibold text-foreground focus:outline-none"
        >
          {{ headingText }}
        </h2>
        <button
          ref="closeButtonRef"
          type="button"
          data-testid="learn-session-help-close"
          :aria-label="closeAriaLabel"
          class="-mr-2 -mt-2 inline-flex size-11 shrink-0 items-center justify-center rounded-xl text-muted-foreground hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--learn-focus-ring)]"
          @click="emit('close')"
        >
          <X class="h-4 w-4 shrink-0" aria-hidden="true" />
        </button>
      </div>

      <div v-if="loading" role="status" data-testid="learn-session-help-loading" class="mt-4 flex items-start gap-2 text-sm leading-6 text-foreground">
        <LoaderCircle class="mt-1 h-4 w-4 shrink-0 animate-spin text-[var(--learn-attention)] motion-reduce:animate-none" aria-hidden="true" />
        <span>Loading support…</span>
      </div>

      <div v-if="error" role="alert" data-testid="learn-session-help-error" class="mt-4 flex items-start gap-2 text-sm font-medium leading-6 text-foreground">
        <CircleAlert class="mt-1 h-4 w-4 shrink-0 text-destructive" aria-hidden="true" />
        <span>{{ error }}</span>
      </div>

      <template v-if="mode === 'options'">
        <p class="mt-1 text-sm leading-6 text-foreground">
          Help is fine. Opening this sheet records nothing. If you pick one of these, Budds will note that you had help with this case.
        </p>
        <ul class="mt-4 space-y-1">
          <li v-if="workedExampleAvailable">
            <button
              type="button"
              data-testid="learn-session-help-pick-example"
              :disabled="loading"
              class="group flex min-h-11 w-full items-start gap-3 rounded-lg px-3 py-3 text-left hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--learn-focus-ring)] disabled:cursor-not-allowed disabled:opacity-50"
              @click="emit('selectExample')"
            >
              <BookOpen class="mt-1 h-4 w-4 shrink-0 text-muted-foreground group-hover:text-accent-foreground" aria-hidden="true" />
              <span class="min-w-0">
                <span class="block text-sm font-medium text-foreground group-hover:text-accent-foreground">See the worked example again</span>
                <span class="block text-sm leading-6 text-muted-foreground group-hover:text-accent-foreground">{{ workedExampleTitle }}</span>
              </span>
            </button>
          </li>
          <li v-if="hintAvailable">
            <button
              type="button"
              data-testid="learn-session-help-pick-hint"
              :disabled="loading"
              class="group flex min-h-11 w-full items-start gap-3 rounded-lg px-3 py-3 text-left hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--learn-focus-ring)] disabled:cursor-not-allowed disabled:opacity-50"
              @click="emit('selectHint')"
            >
              <Lightbulb class="mt-1 h-4 w-4 shrink-0 text-muted-foreground group-hover:text-accent-foreground" aria-hidden="true" />
              <span class="min-w-0">
                <span class="block text-sm font-medium text-foreground group-hover:text-accent-foreground">Get a hint</span>
                <span class="block text-sm leading-6 text-muted-foreground group-hover:text-accent-foreground">A nudge for this case</span>
              </span>
            </button>
          </li>
        </ul>
      </template>

      <template v-else-if="mode === 'worked_example'">
        <div class="mt-2">
          <p class="font-inter text-xs font-medium text-muted-foreground">
            {{ postSealFreeReopen ? 'Your answer is sealed · reopening freely' : 'Opened during this case' }}
          </p>
          <div class="mt-3" data-testid="learn-session-help-example-content">
            <LearnRichContent
              v-if="workedExampleBody"
              :body="workedExampleBody"
              :claims="workedExampleClaims"
              :allowed-claim-orders="workedExampleAllowedClaimOrders"
              :surface-id="workedExampleSurfaceId"
              :content-revision="contentRevision"
              :teaching-epoch-id="teachingEpochId"
              :forbidden-link-origins="forbiddenLinkOrigins"
              :plain-text-fallback-only="plainTextFallbackOnly"
              @citation-select="emit('citationSelect', $event)"
              @delivery-change="emit('deliveryChange', $event)"
            />
            <p v-else class="text-sm leading-6 text-muted-foreground">
              The worked example isn’t available right now.
            </p>
          </div>
        </div>
        <div v-if="!postSealFreeReopen && hintAvailable" class="mt-4 border-t border-border pt-3">
          <button
            type="button"
            data-testid="learn-session-help-switch-hint"
            :disabled="loading"
            class="-ml-3 inline-flex min-h-11 items-center justify-center gap-2 rounded-xl px-3 py-2 text-sm font-medium text-foreground hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--learn-focus-ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-background disabled:cursor-not-allowed disabled:opacity-50"
            @click="emit('selectHint')"
          >
            <Lightbulb class="h-4 w-4 shrink-0" aria-hidden="true" />
            Get a hint instead
          </button>
        </div>
      </template>

      <template v-else-if="mode === 'hint'">
        <div class="mt-2">
          <p class="font-inter text-xs font-medium text-muted-foreground">Opened during this case</p>
          <div class="mt-3" data-testid="learn-session-help-hint-content">
            <LearnRichContent
              v-if="hintBody"
              :body="hintBody"
              :claims="hintClaims"
              :allowed-claim-orders="hintAllowedClaimOrders"
              :content-revision="contentRevision"
              :teaching-epoch-id="teachingEpochId"
              :forbidden-link-origins="forbiddenLinkOrigins"
              :plain-text-fallback-only="plainTextFallbackOnly"
              @citation-select="emit('citationSelect', $event)"
              @delivery-change="emit('deliveryChange', $event)"
            />
            <p v-else-if="hintPlainText" class="whitespace-pre-wrap text-[15px] leading-7 text-foreground">
              {{ hintPlainText }}
            </p>
            <p v-else class="text-sm leading-6 text-muted-foreground">
              No hint is available for this case right now.
            </p>
          </div>
        </div>
        <div v-if="workedExampleAvailable" class="mt-4 border-t border-border pt-3">
          <button
            type="button"
            data-testid="learn-session-help-switch-example"
            :disabled="loading"
            class="-ml-3 inline-flex min-h-11 items-center justify-center gap-2 rounded-xl px-3 py-2 text-sm font-medium text-foreground hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--learn-focus-ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-background disabled:cursor-not-allowed disabled:opacity-50"
            @click="emit('selectExample')"
          >
            <BookOpen class="h-4 w-4 shrink-0" aria-hidden="true" />
            See the worked example instead
          </button>
        </div>
      </template>
    </div>
  </template>
</template>
