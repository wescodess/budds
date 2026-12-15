<script setup lang="ts">
import { computed, nextTick, readonly, ref, useId, watch } from 'vue'
import {
  AlertTriangle,
  ArrowLeft,
  ChevronDown,
  FileText,
  Info,
  LoaderCircle,
  ShieldAlert,
} from '@lucide/vue'
import {
  DEFAULT_WASM_SANDBOX_RESOURCE_LIMITS,
  WASM_SANDBOX_WITHDRAWN_SUPPRESSION_NOTICE,
  type SafeWasmLabTemplateProjection,
} from '#shared/learn-m4-wasm-sandbox'
import { useLearnM4WasmSandbox } from '~/composables/useLearnM4WasmSandbox'
import { isWasmSandboxAbortError } from '~/utils/learn-m4-wasm-drivers'
import type { WasmSandboxHost, WasmSandboxHostOptions } from '~/utils/learn-m4-wasm-host'
import {
  CODE_SANDBOX_FOOTER_EXPLORATION_NOTE,
  CODE_SANDBOX_NEUTRAL_HEADING,
  CODE_SANDBOX_PROVENANCE_BADGE_META,
  CODE_SANDBOX_RUNTIME_META,
  CODE_SANDBOX_UNGRADED_LABEL,
  DISABLED_CODE_SANDBOX_GATE,
  buildCodeSandboxAccessibleTranscript,
  evaluateCodeSandboxTemplateGate,
  formatMemoryLimitMiB,
  measureCodeUtf8Bytes,
  resolveCodeSandboxFaultPresentation,
  resolveDefaultCodeSandboxHostOptions,
  type CodeSandboxUiLifecycle,
} from '~/utils/learn-m4-code-sandbox-ui'
import CodeSandboxEditorPane from './CodeSandboxEditorPane.vue'
import CodeSandboxOutputConsole from './CodeSandboxOutputConsole.vue'

// All boolean props are strictly required (G-08: zero optional boolean props coercing undefined -> false).
const props = defineProps<{
  enabled: boolean
  checkingAccess: boolean
  showBackAction: boolean
  template: unknown
  withdrawnCanonicalUrls?: ReadonlySet<string> | ReadonlyArray<string> | null
  subjectTitle?: string | null
  hostOptions?: WasmSandboxHostOptions
  createHost?: (options: WasmSandboxHostOptions) => WasmSandboxHost
}>()

const emit = defineEmits<{
  'back-to-session': []
}>()

const sheetId = useId()
const suppressedHeadingId = `${sheetId}-suppressed-heading`
const emptyHeadingId = `${sheetId}-empty-heading`
const unavailableHeadingId = `${sheetId}-unavailable-heading`
const transcriptPanelId = `${sheetId}-transcript-panel`

const sheetRootRef = ref<HTMLElement | null>(null)
const mainHeadingRef = ref<HTMLHeadingElement | null>(null)
const suppressedHeadingRef = ref<HTMLHeadingElement | null>(null)
const unavailableHeadingRef = ref<HTMLHeadingElement | null>(null)
const consoleRef = ref<InstanceType<typeof CodeSandboxOutputConsole> | null>(null)

const focusRingClass = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--learn-focus-ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-background'

const uiEpoch = ref(0)
const showAccessibleTranscript = ref(false)
const liveAnnouncement = ref('')

const gateResult = computed(() => {
  if (props.enabled !== true) {
    return DISABLED_CODE_SANDBOX_GATE
  }
  return evaluateCodeSandboxTemplateGate(
    props.template,
    props.withdrawnCanonicalUrls,
    props.subjectTitle,
  )
})

const resolvedHostOptions = props.hostOptions ?? resolveDefaultCodeSandboxHostOptions()

const sandbox = useLearnM4WasmSandbox({
  enabled: () => props.enabled === true,
  checkingAccess: () => props.checkingAccess === true,
  template: () => gateResult.value.sandboxTemplate,
  withdrawnCanonicalUrls: () => props.withdrawnCanonicalUrls,
  hostOptions: resolvedHostOptions,
  createHost: props.createHost,
})

const combinedEpoch = computed(() => uiEpoch.value + sandbox.controllerEpoch.value)

const uiLifecycle = computed<CodeSandboxUiLifecycle>(() => {
  if (props.enabled !== true) return 'disabled'
  const gate = gateResult.value
  if (gate.status === 'unavailable') return 'unavailable'
  if (gate.status === 'suppressed') return 'suppressed'
  if (gate.status === 'empty') {
    return props.checkingAccess ? 'pending_access' : 'empty'
  }
  if (sandbox.status.value === 'suppressed') {
    return 'suppressed'
  }
  if (props.checkingAccess) {
    return 'pending_access'
  }
  if (sandbox.status.value === 'booting') return 'booting'
  if (sandbox.status.value === 'running') return 'running'
  if (sandbox.status.value === 'faulted') return 'fault'
  if (sandbox.status.value === 'completed') return 'completed'
  if (sandbox.status.value === 'terminated') return 'terminated'
  return 'ready'
})

// Exposed projection is strictly null in disabled, unavailable, suppressed, and empty states
// so zero source-derived title, prompt, code, seedFixture, or attribution leaks into client state or DOM.
const activeProjection = computed<SafeWasmLabTemplateProjection | null>(() => {
  const state = uiLifecycle.value
  if (state === 'disabled' || state === 'unavailable' || state === 'suppressed' || state === 'empty') {
    return null
  }
  return gateResult.value.projection
})

const templateFingerprint = computed(() => {
  if (!activeProjection.value) return ''
  return gateResult.value.opaqueFingerprint
})

const safeSubjectTitle = computed(() => gateResult.value.safeSubjectTitle)

const isRunning = computed(() => uiLifecycle.value === 'booting' || uiLifecycle.value === 'running')

const controlsDisabled = computed(() =>
  uiLifecycle.value === 'disabled'
  || uiLifecycle.value === 'suppressed'
  || uiLifecycle.value === 'unavailable'
  || uiLifecycle.value === 'empty'
  || uiLifecycle.value === 'pending_access',
)

const activeResourceLimits = computed(() => ({
  ...(activeProjection.value?.resourceLimits ?? DEFAULT_WASM_SANDBOX_RESOURCE_LIMITS),
  ...(resolvedHostOptions.resourceLimits ?? {}),
}))

const safeStdout = computed(() => (activeProjection.value && sandbox.lastResult.value ? sandbox.stdout.value : ''))
const safeStderr = computed(() => (activeProjection.value && sandbox.lastResult.value ? sandbox.stderr.value : ''))
const safeTables = computed(() => (activeProjection.value && sandbox.lastResult.value ? sandbox.tables.value : []))
const safeTruncated = computed(() => (activeProjection.value && sandbox.lastResult.value ? sandbox.truncated.value : false))
const safeElapsedMs = computed(() => (activeProjection.value && sandbox.lastResult.value ? sandbox.elapsedMs.value : null))

const codeByteLength = computed(() => measureCodeUtf8Bytes(sandbox.code.value))
const isOverCodeByteLimit = computed(() => codeByteLength.value > activeResourceLimits.value.maxCodeInputBytes)

const canRun = computed(() =>
  !controlsDisabled.value
  && !isRunning.value
  && !isOverCodeByteLimit.value
  && sandbox.canRun.value,
)

const runtimeMeta = computed(() => {
  const runtime = activeProjection.value?.runtime ?? 'python_pyodide'
  return CODE_SANDBOX_RUNTIME_META[runtime]
})

const provenanceMeta = computed(() => {
  const tier = activeProjection.value?.provenanceTier ?? 'T2'
  return CODE_SANDBOX_PROVENANCE_BADGE_META[tier]
})

const faultPresentation = computed(() =>
  resolveCodeSandboxFaultPresentation({
    isFaulted: uiLifecycle.value === 'fault',
    lastFault: sandbox.lastFault.value,
    lastResult: sandbox.lastResult.value,
    errorMessage: sandbox.errorMessage.value,
    resourceLimits: activeResourceLimits.value,
  }),
)

const showInteractiveFrame = computed(() =>
  activeProjection.value !== null
  && uiLifecycle.value !== 'disabled'
  && uiLifecycle.value !== 'suppressed'
  && uiLifecycle.value !== 'unavailable'
  && uiLifecycle.value !== 'empty',
)

const displayTitle = computed(() => {
  const state = uiLifecycle.value
  if (state === 'suppressed') {
    return CODE_SANDBOX_NEUTRAL_HEADING
  }
  if (state === 'unavailable') {
    return 'Code sandbox unavailable'
  }
  if (activeProjection.value?.title) {
    return activeProjection.value.title
  }
  return CODE_SANDBOX_NEUTRAL_HEADING
})

const accessibleTranscript = computed(() => {
  const proj = activeProjection.value
  if (!proj || !showAccessibleTranscript.value) return null
  return buildCodeSandboxAccessibleTranscript({
    runtime: proj.runtime,
    prompt: proj.prompt ?? '',
    code: sandbox.code.value,
    maxCodeInputBytes: activeResourceLimits.value.maxCodeInputBytes,
    seedFixture: sandbox.seedFixture.value,
    lifecycle: uiLifecycle.value,
    stdout: safeStdout.value,
    stderr: safeStderr.value,
    tables: safeTables.value,
    truncated: safeTruncated.value,
    elapsedMs: safeElapsedMs.value,
    fault: faultPresentation.value,
  })
})

const withdrawnSourceCount = computed(() =>
  uiLifecycle.value === 'suppressed'
    ? Math.max(1, gateResult.value.withdrawnSourceCount)
    : 0,
)

const suppressionNotice = computed(() =>
  uiLifecycle.value === 'suppressed'
    ? (gateResult.value.suppressionNotice ?? WASM_SANDBOX_WITHDRAWN_SUPPRESSION_NOTICE)
    : null,
)

const unavailableReason = computed(() =>
  uiLifecycle.value === 'unavailable' ? gateResult.value.unavailableReason : null,
)

const unavailableMessage = computed(() =>
  uiLifecycle.value === 'unavailable' ? gateResult.value.unavailableMessage : null,
)

// Synchronous authority & state hygiene watcher (G-01 / G-08):
// Immediately clears liveAnnouncement, closes transcripts, cancels in-flight runs when access
// re-enters pending_access, and bumps uiEpoch on gate transitions or template revisions.
watch(
  [
    () => props.enabled === true,
    () => props.checkingAccess === true,
    () => gateResult.value.status,
    () => gateResult.value.opaqueFingerprint,
  ],
  ([enabledNow, checkingNow, gateStatusNow, fpNow], prev) => {
    const prevChecking = prev?.[1] ?? false
    const prevGateStatus = prev?.[2] ?? 'disabled'
    const prevFp = prev?.[3] ?? ''

    if (!enabledNow || gateStatusNow === 'suppressed' || gateStatusNow === 'unavailable' || gateStatusNow === 'empty') {
      liveAnnouncement.value = ''
      showAccessibleTranscript.value = false
      if (gateStatusNow !== prevGateStatus || prevFp !== '') {
        uiEpoch.value += 1
      }
      return
    }

    if (fpNow !== prevFp) {
      liveAnnouncement.value = ''
      showAccessibleTranscript.value = false
      uiEpoch.value += 1
    }

    if (checkingNow && !prevChecking) {
      if (sandbox.status.value === 'running' || sandbox.status.value === 'booting') {
        sandbox.cancel('user_cancelled')
      }
      liveAnnouncement.value = ''
      showAccessibleTranscript.value = false
    }
  },
  { immediate: true, flush: 'sync' },
)

// Focus retention across lifecycle transitions (Learn Standard #17 / G-08):
// Runs before DOM update (flush: 'pre') to detect whether keyboard focus lived inside the
// sheet or on a transitioning button, then hands focus cleanly after nextTick with an epoch guard.
watch(
  () => uiLifecycle.value,
  async (nextState, prevState) => {
    if (typeof document === 'undefined' || nextState === prevState) return
    const root = sheetRootRef.value
    const active = document.activeElement
    const focusWasInside = Boolean(root && active && root.contains(active) && active !== document.body)
    if (!focusWasInside) return

    const wasOnRun = consoleRef.value?.isFocusOnRun() ?? false
    const wasOnCancel = consoleRef.value?.isFocusOnCancel() ?? false
    const capturedEpoch = combinedEpoch.value

    await nextTick()
    if (combinedEpoch.value !== capturedEpoch) return

    const currentState = uiLifecycle.value
    if (currentState === 'suppressed') {
      suppressedHeadingRef.value?.focus()
    }
    else if (currentState === 'unavailable') {
      unavailableHeadingRef.value?.focus()
    }
    else if (currentState === 'pending_access' || currentState === 'empty') {
      mainHeadingRef.value?.focus()
    }
    else if ((currentState === 'booting' || currentState === 'running') && wasOnRun) {
      consoleRef.value?.focusCancelButton()
    }
    else if ((wasOnCancel || wasOnRun) && (currentState === 'completed' || currentState === 'terminated' || currentState === 'ready')) {
      consoleRef.value?.focusRunButton()
    }
    else if ((wasOnCancel || wasOnRun) && currentState === 'fault') {
      consoleRef.value?.focusRecoverButton()
    }
  },
)

function handleUpdateCode(nextCode: string): void {
  if (controlsDisabled.value || isRunning.value) return
  sandbox.setCode(nextCode)
}

function toggleAccessibleTranscript(): void {
  if (controlsDisabled.value || isRunning.value || !activeProjection.value) return
  showAccessibleTranscript.value = !showAccessibleTranscript.value
  liveAnnouncement.value = showAccessibleTranscript.value
    ? 'Showing accessible text and output transcript.'
    : 'Hidden accessible text and output transcript.'
}

async function handleRun(): Promise<void> {
  if (!canRun.value) return
  const startEpoch = combinedEpoch.value
  try {
    const outcome = await sandbox.run()
    if (
      uiLifecycle.value === 'suppressed'
      || uiLifecycle.value === 'disabled'
      || uiLifecycle.value === 'unavailable'
      || uiLifecycle.value === 'pending_access'
    ) {
      return
    }
    if (outcome?.kind === 'result') {
      const result = outcome.result
      if (result.status === 'completed') {
        const tableInfo = result.tables.length > 0
          ? ` with ${result.tables.length} structured ${result.tables.length === 1 ? 'table' : 'tables'}`
          : ''
        liveAnnouncement.value = `Code completed in ${result.elapsedMs} ms${tableInfo}.`
      }
      else if (result.status === 'output_truncated') {
        liveAnnouncement.value = `Code completed in ${result.elapsedMs} ms with truncated output.`
      }
      else {
        liveAnnouncement.value = faultPresentation.value?.title ?? 'Code execution stopped with a recoverable error.'
      }
    }
    else if (outcome?.kind === 'fault') {
      liveAnnouncement.value = faultPresentation.value?.title ?? 'Code execution stopped with a recoverable sandbox fault.'
    }
  }
  catch (error) {
    if (
      uiLifecycle.value === 'suppressed'
      || uiLifecycle.value === 'disabled'
      || uiLifecycle.value === 'unavailable'
    ) {
      liveAnnouncement.value = ''
      return
    }
    if (isWasmSandboxAbortError(error)) {
      if (uiLifecycle.value === 'terminated' && combinedEpoch.value >= startEpoch) {
        liveAnnouncement.value = 'Execution cancelled. Local sandbox worker terminated cleanly.'
      }
      return
    }
    if (uiLifecycle.value === 'fault') {
      liveAnnouncement.value = faultPresentation.value?.title ?? 'Code execution stopped with a recoverable sandbox fault.'
    }
  }
}

function handleCancel(): void {
  if (props.checkingAccess || !isRunning.value) return
  sandbox.cancel('user_cancelled')
  if (uiLifecycle.value === 'terminated') {
    liveAnnouncement.value = 'Execution cancelled. Local sandbox worker terminated cleanly.'
  }
}

function handleReset(): void {
  if (controlsDisabled.value || isRunning.value) return
  sandbox.reset()
  if (uiLifecycle.value === 'ready') {
    liveAnnouncement.value = 'Starter code restored and console cleared.'
  }
}

async function handleRecoverFault(): Promise<void> {
  if (controlsDisabled.value || isRunning.value) return
  sandbox.reset()
  if (canRun.value) {
    await handleRun()
  }
}

function handleBackToSession(): void {
  if (props.checkingAccess || uiLifecycle.value === 'suppressed') return
  emit('back-to-session')
}

const controller = {
  lifecycle: readonly(uiLifecycle),
  sandboxStatus: computed(() => (uiLifecycle.value === 'suppressed' ? 'suppressed' : sandbox.status.value)),
  controllerEpoch: combinedEpoch,
  templateFingerprint,
  projectedTemplate: activeProjection,
  safeSubjectTitle,
  code: sandbox.code,
  seedFixture: computed(() => (activeProjection.value ? sandbox.seedFixture.value : null)),
  stdout: safeStdout,
  stderr: safeStderr,
  tables: safeTables,
  truncated: safeTruncated,
  elapsedMs: safeElapsedMs,
  lastResult: computed(() => (activeProjection.value ? sandbox.lastResult.value : null)),
  lastFault: computed(() => (activeProjection.value ? sandbox.lastFault.value : null)),
  faultPresentation,
  suppressionNotice,
  withdrawnSourceCount,
  unavailableReason,
  unavailableMessage,
  isEnabled: computed(() => uiLifecycle.value !== 'disabled'),
  isSuppressed: computed(() => uiLifecycle.value === 'suppressed'),
  isRunning,
  canRun,
  showAccessibleTranscript: readonly(showAccessibleTranscript),
  liveAnnouncement: readonly(liveAnnouncement),
  workerRecycledCount: sandbox.workerRecycledCount,
  setCode: handleUpdateCode,
  run: handleRun,
  cancel: handleCancel,
  reset: handleReset,
  recoverFault: handleRecoverFault,
  toggleAccessibleTranscript,
  dispose: sandbox.dispose,
  getHostDiagnostics: sandbox.getHostDiagnostics,
}

defineExpose({
  controller,
})
</script>

<template>
  <div
    v-if="uiLifecycle !== 'disabled'"
    ref="sheetRootRef"
    data-testid="code-sandbox-quiet-void-sheet"
    :data-lifecycle="uiLifecycle"
    :data-epoch="combinedEpoch"
    class="w-full"
  >
    <div
      role="status"
      aria-live="polite"
      aria-atomic="true"
      data-tone="neutral"
      data-testid="code-sandbox-live-region"
      class="sr-only"
    >
      {{ liveAnnouncement }}
    </div>

    <header class="mx-auto flex w-full max-w-[800px] flex-wrap items-center justify-between gap-x-4 gap-y-2 px-3.5 pb-2 pt-4 sm:px-6">
      <div class="inline-flex items-center gap-2 font-inter text-xs font-medium text-muted-foreground">
        <span
          class="size-[7px] shrink-0 rounded-full bg-primary"
          aria-hidden="true"
        />
        <span>Today · {{ safeSubjectTitle }}</span>
      </div>

      <button
        v-if="showBackAction && uiLifecycle !== 'suppressed'"
        type="button"
        data-testid="code-sandbox-back-button"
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
          data-testid="code-sandbox-title"
          class="font-dm-sans text-2xl font-bold leading-tight tracking-tight text-foreground break-words focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--learn-focus-ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-background"
        >
          {{ displayTitle }}
        </h1>

        <div class="flex flex-wrap items-center gap-2">
          <span
            data-testid="code-sandbox-ungraded-pill"
            class="inline-flex max-w-full items-center gap-1.5 rounded-sm border border-input bg-source-highlight px-2.5 py-1 font-inter text-xs font-medium text-foreground"
          >
            {{ CODE_SANDBOX_UNGRADED_LABEL }}
          </span>

          <span
            v-if="uiLifecycle === 'suppressed'"
            data-testid="code-sandbox-provenance-pill"
            class="inline-flex max-w-full items-center gap-1.5 rounded-sm border border-border bg-card px-2.5 py-1 font-inter text-xs font-medium text-foreground"
          >
            <span
              class="size-[7px] shrink-0 rounded-full bg-[var(--learn-attention)]"
              aria-hidden="true"
            />
            <span>Rights-dependent source · Under review</span>
          </span>

          <template v-else-if="activeProjection">
            <span
              data-testid="code-sandbox-provenance-pill"
              class="inline-flex max-w-full items-center gap-1.5 rounded-sm border border-border bg-card px-2.5 py-1 font-inter text-xs font-medium text-foreground"
            >
              <span
                :class="`size-[7px] shrink-0 rounded-full ${provenanceMeta.dotClass}`"
                aria-hidden="true"
              />
              <span>{{ provenanceMeta.shortLabel }}</span>
            </span>

            <span
              data-testid="code-sandbox-runtime-pill"
              class="inline-flex max-w-full items-center gap-1.5 rounded-sm border border-border bg-card px-2.5 py-1 font-inter text-xs font-medium text-foreground"
            >
              <span
                class="size-[7px] shrink-0 rounded-full bg-green-700 dark:bg-green-400"
                aria-hidden="true"
              />
              <span>{{ runtimeMeta.pillLabel }}</span>
            </span>
          </template>
        </div>

        <p
          v-if="uiLifecycle !== 'suppressed' && activeProjection?.prompt"
          data-testid="code-sandbox-prompt"
          class="text-sm leading-relaxed text-muted-foreground break-words"
        >
          {{ activeProjection.prompt }}
        </p>
      </div>

      <!-- Fail-closed Rights-Withdrawn Suppressed state: ZERO source-derived title, prompt, code, seedFixture, output, or controls -->
      <section
        v-if="uiLifecycle === 'suppressed'"
        role="alert"
        :aria-labelledby="suppressedHeadingId"
        data-testid="code-sandbox-suppressed-panel"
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
          data-testid="code-sandbox-suppression-notice"
          class="text-sm leading-relaxed text-foreground break-words"
        >
          {{ suppressionNotice }}
        </p>

        <p class="border-t border-border pt-3 font-inter text-xs font-medium text-muted-foreground">
          Fail-closed policy active · Cache-Control: no-store · Offline cache excluded · {{ withdrawnSourceCount }} backing {{ withdrawnSourceCount === 1 ? 'source' : 'sources' }} under review
        </p>
      </section>

      <!-- Empty state -->
      <section
        v-else-if="uiLifecycle === 'empty'"
        role="status"
        :aria-labelledby="emptyHeadingId"
        data-testid="code-sandbox-empty-panel"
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
            No code sandbox attached to this step yet
          </h2>
        </div>
        <p class="text-sm leading-relaxed text-foreground break-words">
          Local browser code sandboxes are optional, ungraded exploration tools. Continue with your study step or return when a sandbox is linked.
        </p>
        <div
          v-if="showBackAction"
          class="flex flex-wrap gap-2.5 pt-1"
        >
          <button
            type="button"
            data-testid="code-sandbox-empty-continue"
            :disabled="checkingAccess"
            :class="`inline-flex min-h-11 shrink-0 items-center justify-center gap-2 rounded-xl bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground transition-colors hover:bg-primary/90 disabled:pointer-events-none disabled:opacity-50 ${focusRingClass}`"
            @click="handleBackToSession"
          >
            <span>Continue Today session</span>
          </button>
        </div>
      </section>

      <!-- Fail-closed Unavailable / Rejected (#20 or malformed envelope) state -->
      <section
        v-else-if="uiLifecycle === 'unavailable'"
        role="alert"
        :aria-labelledby="unavailableHeadingId"
        data-testid="code-sandbox-unavailable-panel"
        :data-reason="unavailableReason ?? 'invalid_envelope'"
        class="flex max-w-[680px] flex-col gap-3.5 rounded-lg border border-border border-l-[3px] border-l-destructive bg-card p-5 sm:p-6"
      >
        <div class="flex items-start gap-3">
          <AlertTriangle
            class="mt-0.5 size-5 shrink-0 text-destructive"
            aria-hidden="true"
          />
          <h2
            :id="unavailableHeadingId"
            ref="unavailableHeadingRef"
            tabindex="-1"
            class="font-dm-sans text-lg font-semibold leading-snug text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--learn-focus-ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-card"
          >
            Code sandbox unavailable
          </h2>
        </div>
        <p class="text-sm leading-relaxed text-foreground break-words">
          {{ unavailableMessage ?? 'This code sandbox could not be verified for safe display and has been withheld.' }}
        </p>
        <div
          v-if="showBackAction"
          class="flex flex-wrap gap-2.5 pt-1"
        >
          <button
            type="button"
            data-testid="code-sandbox-unavailable-continue"
            :disabled="checkingAccess"
            :class="`inline-flex min-h-11 shrink-0 items-center justify-center gap-2 rounded-xl bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground transition-colors hover:bg-primary/90 disabled:pointer-events-none disabled:opacity-50 ${focusRingClass}`"
            @click="handleBackToSession"
          >
            <span>Return to Today session</span>
          </button>
        </div>
      </section>

      <!-- Active / Pending Access Quiet Void Sheet Frame -->
      <template v-else>
        <div
          v-if="uiLifecycle === 'pending_access'"
          role="status"
          data-testid="code-sandbox-pending-access-banner"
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
              Execution and editing controls stay disabled until access is confirmed.
            </p>
          </div>
        </div>

        <section
          v-if="showInteractiveFrame && activeProjection"
          aria-label="Credential-free local code sandbox"
          data-testid="code-sandbox-frame"
          class="flex flex-col overflow-hidden rounded-xl border border-border bg-card"
        >
          <!-- Frame Header Bar with inline Accessible text & output transcript toggle -->
          <div class="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 border-b border-border px-3 py-2.5 sm:px-[18px]">
            <div class="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1">
              <span
                data-testid="code-sandbox-frame-title"
                class="font-inter text-xs font-semibold text-foreground break-words"
              >
                {{ runtimeMeta.displayName }}
              </span>
              <span
                data-testid="code-sandbox-isolation-pill"
                class="font-mono text-xs text-muted-foreground"
              >
                Local WASM · connect-src &apos;none&apos;
              </span>
            </div>

            <button
              type="button"
              data-testid="code-sandbox-transcript-toggle"
              :aria-expanded="showAccessibleTranscript"
              :aria-controls="transcriptPanelId"
              :disabled="controlsDisabled || isRunning"
              :class="[
                'inline-flex min-h-11 shrink-0 items-center justify-center gap-1.5 rounded-lg border px-3 py-2 text-[13px] font-medium transition-colors disabled:pointer-events-none disabled:opacity-50',
                showAccessibleTranscript
                  ? 'border-primary bg-source-highlight text-foreground'
                  : 'border-border bg-transparent text-muted-foreground hover:bg-secondary hover:text-foreground',
                focusRingClass,
              ]"
              @click="toggleAccessibleTranscript"
            >
              <FileText class="size-4 shrink-0" aria-hidden="true" />
              <span>{{ showAccessibleTranscript ? 'Hide text transcript' : 'Accessible transcript' }}</span>
            </button>
          </div>

          <!-- Stage: Optional Inline Accessible Text & Output Transcript + Calm Code Editor Pane -->
          <div class="flex flex-col gap-3.5 p-3 sm:p-[18px]">
            <section
              v-if="showAccessibleTranscript && accessibleTranscript"
              :id="transcriptPanelId"
              aria-live="polite"
              aria-atomic="false"
              data-tone="neutral"
              data-testid="code-sandbox-transcript-panel"
              class="flex flex-col gap-2.5 rounded-md border border-border bg-background p-3.5 text-foreground"
            >
              <h2 class="font-dm-sans text-sm font-semibold text-foreground">
                Accessible text &amp; output transcript
              </h2>
              <p class="text-xs leading-relaxed text-muted-foreground break-words">
                Runtime: {{ accessibleTranscript.runtimeDisplayName }} · Code size: {{ accessibleTranscript.codeLineCount }} {{ accessibleTranscript.codeLineCount === 1 ? 'line' : 'lines' }}, {{ accessibleTranscript.codeByteLength.toLocaleString('en-US') }} / {{ accessibleTranscript.maxCodeInputBytes.toLocaleString('en-US') }} bytes.
              </p>
              <p class="text-xs leading-relaxed text-foreground break-words">
                {{ accessibleTranscript.executionSummary }}
              </p>
              <ul
                v-if="accessibleTranscript.seedSummaryLines.length > 0"
                class="flex flex-col gap-1 border-t border-border pt-2 font-inter text-xs font-medium text-muted-foreground"
              >
                <li
                  v-for="(line, idx) in accessibleTranscript.seedSummaryLines"
                  :key="`seed-summary-${idx}`"
                  class="break-words"
                >
                  {{ line }}
                </li>
              </ul>
              <pre
                v-if="accessibleTranscript.outputExcerpt.length > 0"
                data-testid="code-sandbox-transcript-output"
                class="max-w-full overflow-x-auto whitespace-pre-wrap break-words rounded-md border border-border bg-card px-3 py-2.5 font-mono text-xs leading-relaxed text-foreground"
              >{{ accessibleTranscript.outputExcerpt }}</pre>
            </section>

            <CodeSandboxEditorPane
              :runtime="activeProjection.runtime"
              :code="sandbox.code.value"
              :max-code-input-bytes="activeResourceLimits.maxCodeInputBytes"
              :seed-fixture="sandbox.seedFixture.value"
              :controls-disabled="controlsDisabled"
              :is-running="isRunning"
              :can-run="canRun"
              :show-seed-preview="uiLifecycle !== 'pending_access'"
              @update:code="handleUpdateCode"
              @run-requested="handleRun"
            />
          </div>

          <!-- Docked Bottom Instrument & Console Strip -->
          <CodeSandboxOutputConsole
            ref="consoleRef"
            :runtime="activeProjection.runtime"
            :lifecycle="uiLifecycle"
            :is-running="isRunning"
            :can-run="canRun"
            :controls-disabled="controlsDisabled"
            :checking-access="checkingAccess"
            :stdout="safeStdout"
            :stderr="safeStderr"
            :tables="safeTables"
            :truncated="safeTruncated"
            :elapsed-ms="safeElapsedMs"
            :resource-limits="activeResourceLimits"
            :fault="faultPresentation"
            @run="handleRun"
            @cancel="handleCancel"
            @reset="handleReset"
            @recover-fault="handleRecoverFault"
          />
        </section>

        <!-- Quiet Footer Disclosures & Exploration Boundary -->
        <div
          v-if="activeProjection"
          class="flex flex-col gap-3 border-t border-border pt-3"
        >
          <details
            v-if="uiLifecycle !== 'pending_access'"
            data-testid="code-sandbox-isolation-details"
            class="overflow-hidden rounded-md border border-border bg-background"
          >
            <summary
              :class="`flex min-h-11 cursor-pointer list-none items-center justify-between gap-2.5 px-3.5 py-2.5 font-inter text-xs font-medium text-foreground hover:bg-secondary [&::-webkit-details-marker]:hidden ${focusRingClass}`"
            >
              <span>Isolation details · Zero network, zero credentials</span>
              <ChevronDown class="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
            </summary>
            <div class="flex flex-col border-t border-border px-3.5 py-2">
              <div class="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 border-b border-border py-2">
                <span class="font-inter text-xs font-medium text-muted-foreground">Execution boundary</span>
                <span class="font-mono text-xs font-semibold text-foreground">Dedicated cross-origin iframe · sandbox=&quot;allow-scripts&quot;</span>
              </div>
              <div class="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 border-b border-border py-2">
                <span class="font-inter text-xs font-medium text-muted-foreground">Network policy</span>
                <span class="font-mono text-xs font-semibold text-foreground">connect-src &apos;none&apos; · 0 outbound requests</span>
              </div>
              <div class="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 border-b border-border py-2">
                <span class="font-inter text-xs font-medium text-muted-foreground">Worker lifecycle</span>
                <span class="font-mono text-xs font-semibold text-foreground">
                  {{ activeResourceLimits.workerLifetime === 'single_run' ? 'Disposable single-run worker' : 'Recycle on fault worker' }}
                </span>
              </div>
              <div class="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 py-2">
                <span class="font-inter text-xs font-medium text-muted-foreground">Resource caps</span>
                <span class="font-mono text-xs font-semibold tabular-nums text-foreground">
                  {{ activeResourceLimits.timeoutMs.toLocaleString('en-US') }} ms · {{ formatMemoryLimitMiB(activeResourceLimits.memoryLimitBytes) }} · {{ activeResourceLimits.maxOutputBytes.toLocaleString('en-US') }} B output
                </span>
              </div>
            </div>
          </details>

          <details
            v-if="uiLifecycle !== 'pending_access' && activeProjection.sourceDependencies.length > 0"
            data-testid="code-sandbox-source-attribution"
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
                  v-for="dep in activeProjection.sourceDependencies"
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
            {{ CODE_SANDBOX_FOOTER_EXPLORATION_NOTE }}
          </p>
        </div>
      </template>
    </div>
  </div>
</template>
