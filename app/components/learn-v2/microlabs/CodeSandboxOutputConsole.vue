<script setup lang="ts">
import { computed, ref } from 'vue'
import {
  AlertTriangle,
  LoaderCircle,
  Play,
  RotateCcw,
  Square,
} from '@lucide/vue'
import type {
  WasmSandboxResourceLimits,
  WasmSandboxRuntime,
  WasmStructuredTable,
} from '#shared/learn-m4-wasm-sandbox'
import {
  CODE_SANDBOX_RUNTIME_META,
  formatMemoryLimitMiB,
  formatSandboxTableCell,
  type CodeSandboxFaultPresentation,
  type CodeSandboxUiLifecycle,
} from '~/utils/learn-m4-code-sandbox-ui'

// All boolean props are strictly required (G-08: zero optional boolean props coercing undefined -> false).
const props = defineProps<{
  runtime: WasmSandboxRuntime
  lifecycle: CodeSandboxUiLifecycle
  isRunning: boolean
  canRun: boolean
  controlsDisabled: boolean
  checkingAccess: boolean
  stdout: string
  stderr: string
  tables: readonly WasmStructuredTable[]
  truncated: boolean
  elapsedMs: number | null
  resourceLimits: WasmSandboxResourceLimits
  fault: CodeSandboxFaultPresentation | null
}>()

const emit = defineEmits<{
  run: []
  cancel: []
  reset: []
  'recover-fault': []
}>()

const runButtonRef = ref<HTMLButtonElement | null>(null)
const cancelButtonRef = ref<HTMLButtonElement | null>(null)
const recoverButtonRef = ref<HTMLButtonElement | null>(null)

const focusRingClass = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--learn-focus-ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-background'

const runtimeMeta = computed(() => CODE_SANDBOX_RUNTIME_META[props.runtime])

const runMetaLabel = computed(() => {
  if (props.isRunning) {
    return `Running locally · ${props.resourceLimits.timeoutMs.toLocaleString('en-US')} ms budget`
  }
  if (props.fault) {
    return 'Worker recycled · ready to retry'
  }
  if (props.lifecycle === 'terminated') {
    return 'Cancelled · local worker terminated'
  }
  if (props.lifecycle === 'completed' && props.elapsedMs !== null) {
    return props.truncated
      ? `Truncated · ${props.elapsedMs} ms · 0 network calls`
      : `Completed in ${props.elapsedMs} ms · 0 network calls`
  }
  return `Ready · ${props.resourceLimits.timeoutMs.toLocaleString('en-US')} ms timeout · ${formatMemoryLimitMiB(props.resourceLimits.memoryLimitBytes)}`
})

const hasVisibleOutput = computed(() =>
  props.stdout.length > 0 || props.stderr.length > 0 || props.tables.length > 0,
)

const idlePlaceholderCopy = computed(() => {
  if (props.lifecycle === 'terminated') {
    return 'Execution cancelled. The disposable local worker was terminated cleanly — adjust code or select Run to try again.'
  }
  if (props.lifecycle === 'completed') {
    return props.elapsedMs !== null
      ? `Run completed in ${props.elapsedMs} ms with no console output.`
      : 'Run completed with no console output.'
  }
  return 'Select Run (or press Cmd/Ctrl + Enter) to execute locally in your browser.'
})

function isFocusOnRun(): boolean {
  return typeof document !== 'undefined' && document.activeElement === runButtonRef.value
}

function isFocusOnCancel(): boolean {
  return typeof document !== 'undefined' && document.activeElement === cancelButtonRef.value
}

function focusRunButton(): void {
  runButtonRef.value?.focus()
}

function focusCancelButton(): void {
  cancelButtonRef.value?.focus()
}

function focusRecoverButton(): void {
  recoverButtonRef.value?.focus()
}

defineExpose({
  isFocusOnRun,
  isFocusOnCancel,
  focusRunButton,
  focusCancelButton,
  focusRecoverButton,
})
</script>

<template>
  <div class="flex flex-col gap-3.5 border-t border-border bg-background p-3 sm:px-[18px] sm:py-4">
    <div class="flex flex-wrap items-center justify-between gap-x-4 gap-y-2.5">
      <div class="flex flex-wrap items-center gap-2">
        <button
          ref="runButtonRef"
          type="button"
          data-testid="code-sandbox-run-button"
          :disabled="!canRun"
          :class="`inline-flex min-h-11 shrink-0 items-center justify-center gap-2 rounded-xl bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground transition-colors hover:bg-primary/90 disabled:pointer-events-none disabled:opacity-50 ${focusRingClass}`"
          @click="emit('run')"
        >
          <LoaderCircle
            v-if="isRunning"
            class="size-4 shrink-0 motion-safe:animate-spin"
            aria-hidden="true"
          />
          <Play
            v-else
            class="size-4 shrink-0"
            aria-hidden="true"
          />
          <span>{{ isRunning ? 'Running…' : 'Run' }}</span>
        </button>

        <button
          v-if="isRunning"
          ref="cancelButtonRef"
          type="button"
          data-testid="code-sandbox-cancel-button"
          :disabled="checkingAccess"
          :class="`inline-flex min-h-11 shrink-0 items-center justify-center gap-2 rounded-lg border border-input bg-background px-3.5 py-2 text-[13px] font-medium text-foreground transition-colors hover:border-primary hover:bg-secondary disabled:pointer-events-none disabled:opacity-50 ${focusRingClass}`"
          @click="emit('cancel')"
        >
          <Square class="size-3.5 shrink-0" aria-hidden="true" />
          <span>Cancel</span>
        </button>

        <button
          type="button"
          data-testid="code-sandbox-reset-button"
          :disabled="controlsDisabled || isRunning"
          :class="`inline-flex min-h-11 shrink-0 items-center justify-center gap-1.5 rounded-lg border border-border bg-transparent px-3 py-2 text-[13px] font-medium text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground disabled:pointer-events-none disabled:opacity-50 ${focusRingClass}`"
          @click="emit('reset')"
        >
          <RotateCcw class="size-4 shrink-0" aria-hidden="true" />
          <span>Reset starter code</span>
        </button>
      </div>

      <span
        data-testid="code-sandbox-run-meta"
        class="font-inter text-xs font-medium tabular-nums text-muted-foreground"
      >
        <template v-if="lifecycle === 'completed' && elapsedMs !== null">
          {{ truncated ? 'Truncated · ' : 'Completed in ' }}<span data-testid="code-sandbox-elapsed-ms">{{ elapsedMs }} ms</span> · 0 network calls
        </template>
        <template v-else>
          {{ runMetaLabel }}
        </template>
      </span>
    </div>

    <div
      v-if="isRunning"
      role="status"
      data-testid="code-sandbox-running-banner"
      class="flex items-start gap-2.5 rounded-md border border-border border-l-[3px] border-l-[var(--learn-attention)] bg-card px-3.5 py-3 text-foreground"
    >
      <LoaderCircle
        class="mt-0.5 size-4 shrink-0 text-[var(--learn-attention)] motion-safe:animate-spin"
        aria-hidden="true"
      />
      <div class="min-w-0">
        <div class="text-[13.5px] font-semibold leading-snug text-foreground">
          {{ lifecycle === 'booting' ? `Booting isolated ${runtimeMeta.displayName} worker…` : `Running locally in ${runtimeMeta.displayName}…` }}
        </div>
        <p class="mt-0.5 text-[13px] leading-relaxed text-muted-foreground">
          Opaque sandbox (&quot;allow-scripts&quot;, connect-src &apos;none&apos;) · {{ resourceLimits.timeoutMs.toLocaleString('en-US') }} ms timeout active.
        </p>
      </div>
    </div>

    <div
      v-if="fault"
      role="alert"
      data-testid="code-sandbox-fault-banner"
      :data-fault-code="fault.code"
      class="flex items-start gap-2.5 rounded-md border border-border border-l-[3px] border-l-destructive bg-card px-3.5 py-3 text-foreground"
    >
      <AlertTriangle
        class="mt-0.5 size-4 shrink-0 text-destructive"
        aria-hidden="true"
      />
      <div class="min-w-0 flex-1">
        <div class="text-[13.5px] font-semibold leading-snug text-foreground break-words">
          {{ fault.title }}
        </div>
        <p class="mt-0.5 text-[13px] leading-relaxed text-muted-foreground break-words">
          {{ fault.detail }}
        </p>
        <div class="mt-3 flex flex-wrap gap-2">
          <button
            ref="recoverButtonRef"
            type="button"
            data-testid="code-sandbox-recover-button"
            :disabled="controlsDisabled || isRunning"
            :class="`inline-flex min-h-11 items-center justify-center gap-2 rounded-lg border border-input bg-background px-3.5 py-2 text-[13px] font-medium text-foreground transition-colors hover:border-primary hover:bg-secondary disabled:pointer-events-none disabled:opacity-50 ${focusRingClass}`"
            @click="emit('recover-fault')"
          >
            <RotateCcw class="size-4 shrink-0" aria-hidden="true" />
            <span>Reset &amp; retry</span>
          </button>
        </div>
      </div>
    </div>

    <div
      v-if="truncated"
      role="status"
      data-testid="code-sandbox-truncation-banner"
      class="flex items-start gap-2.5 rounded-md border border-border border-l-[3px] border-l-[var(--learn-attention)] bg-card px-3.5 py-3 text-foreground"
    >
      <AlertTriangle
        class="mt-0.5 size-4 shrink-0 text-[var(--learn-attention)]"
        aria-hidden="true"
      />
      <div class="min-w-0">
        <div class="text-[13.5px] font-semibold leading-snug text-foreground">
          Output truncated at {{ resourceLimits.maxOutputBytes.toLocaleString('en-US') }} bytes
        </div>
        <p class="mt-0.5 text-[13px] leading-relaxed text-muted-foreground">
          Partial UTF-8 safe output is preserved below so your browser tab stays responsive.
        </p>
      </div>
    </div>

    <div
      data-testid="code-sandbox-output-console"
      class="flex flex-col gap-3"
    >
      <div
        v-for="(table, tableIdx) in tables"
        :key="`result-table-${tableIdx}-${table.name}`"
        tabindex="0"
        role="region"
        :aria-label="`Query result table: ${table.name}`"
        class="w-full max-w-full overflow-x-auto rounded-md border border-border bg-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--learn-focus-ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-background"
      >
        <table
          data-testid="code-sandbox-result-table"
          class="w-full border-collapse text-left text-xs"
        >
          <caption class="border-b border-border bg-card px-3 py-2 text-left font-inter text-xs font-medium text-muted-foreground">
            {{ table.name }} ({{ table.rows.length }} {{ table.rows.length === 1 ? 'row' : 'rows' }})
          </caption>
          <thead>
            <tr>
              <th
                v-for="(col, colIdx) in table.columns"
                :key="`col-${tableIdx}-${colIdx}-${col}`"
                scope="col"
                class="border-b border-border bg-card px-2 py-2 font-inter text-xs font-semibold text-foreground sm:px-3"
              >
                {{ col }}
              </th>
            </tr>
          </thead>
          <tbody>
            <tr v-if="table.rows.length === 0">
              <td
                :colspan="Math.max(1, table.columns.length)"
                class="px-2 py-2.5 font-mono text-xs text-muted-foreground sm:px-3"
              >
                No rows matched this query.
              </td>
            </tr>
            <tr
              v-for="(row, rowIdx) in table.rows"
              :key="`row-${tableIdx}-${rowIdx}`"
              class="border-b border-border last:border-b-0"
            >
              <td
                v-for="(cell, cellIdx) in row"
                :key="`cell-${tableIdx}-${rowIdx}-${cellIdx}`"
                class="px-2 py-2 align-top font-mono text-xs tabular-nums text-foreground sm:px-3"
              >
                {{ formatSandboxTableCell(cell) }}
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      <div
        v-if="stdout.length > 0"
        class="flex flex-col gap-1.5"
      >
        <span class="font-inter text-xs font-medium text-muted-foreground">
          Output (stdout)
        </span>
        <pre
          data-testid="code-sandbox-stdout"
          class="max-w-full overflow-x-auto whitespace-pre-wrap break-words rounded-md border border-border bg-card px-3.5 py-3 font-mono text-[12.5px] leading-relaxed text-foreground"
        >{{ stdout }}</pre>
      </div>

      <div
        v-if="stderr.length > 0"
        class="flex flex-col gap-1.5"
      >
        <span class="font-inter text-xs font-medium text-muted-foreground">
          Error output (stderr)
        </span>
        <pre
          data-testid="code-sandbox-stderr"
          class="max-w-full overflow-x-auto whitespace-pre-wrap break-words rounded-md border border-border border-l-[3px] border-l-destructive bg-card px-3.5 py-3 font-mono text-[12.5px] leading-relaxed text-foreground"
        >{{ stderr }}</pre>
      </div>

      <p
        v-if="!isRunning && !fault && !hasVisibleOutput"
        data-testid="code-sandbox-empty-output"
        class="rounded-md border border-border bg-card px-3.5 py-3 font-inter text-xs font-medium leading-relaxed text-muted-foreground"
      >
        {{ idlePlaceholderCopy }}
      </p>
    </div>
  </div>
</template>
