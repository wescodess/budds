<script setup lang="ts">
import { computed, useId } from 'vue'
import { AlertTriangle, ChevronDown, Database } from '@lucide/vue'
import type { WasmSandboxRuntime, WasmSeedFixture } from '#shared/learn-m4-wasm-sandbox'
import {
  CODE_SANDBOX_RUNTIME_META,
  countCodeLines,
  formatSandboxTableCell,
  measureCodeUtf8Bytes,
} from '~/utils/learn-m4-code-sandbox-ui'

// All boolean props are strictly required (G-08: zero optional boolean props coercing undefined -> false).
const props = defineProps<{
  runtime: WasmSandboxRuntime
  code: string
  maxCodeInputBytes: number
  seedFixture: WasmSeedFixture | null
  controlsDisabled: boolean
  isRunning: boolean
  canRun: boolean
  showSeedPreview: boolean
}>()

const emit = defineEmits<{
  'update:code': [value: string]
  'run-requested': []
}>()

const paneId = useId()
const editorId = `${paneId}-editor`
const shortcutHintId = `${paneId}-shortcut-hint`
const byteLimitAlertId = `${paneId}-byte-limit-alert`

const focusRingClass = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--learn-focus-ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-card'

const runtimeMeta = computed(() => CODE_SANDBOX_RUNTIME_META[props.runtime])
const lineCount = computed(() => countCodeLines(props.code))
const byteCount = computed(() => measureCodeUtf8Bytes(props.code))
const isOverByteLimit = computed(() => byteCount.value > props.maxCodeInputBytes)

const hasSeedTables = computed(() => (props.seedFixture?.tables?.length ?? 0) > 0)
const hasSeedFiles = computed(() => (props.seedFixture?.files?.length ?? 0) > 0)
const hasSeedData = computed(() => props.showSeedPreview && (hasSeedTables.value || hasSeedFiles.value))

const seedSummaryLabel = computed(() => {
  const parts: string[] = []
  const tables = props.seedFixture?.tables ?? []
  const files = props.seedFixture?.files ?? []
  if (tables.length === 1) {
    const only = tables[0]!
    parts.push(`table ${only.name} (${only.rows.length} ${only.rows.length === 1 ? 'row' : 'rows'})`)
  }
  else if (tables.length > 1) {
    parts.push(`${tables.length} tables`)
  }
  if (files.length === 1) {
    parts.push(`file ${files[0]!.filename}`)
  }
  else if (files.length > 1) {
    parts.push(`${files.length} files`)
  }
  return parts.length > 0 ? `Read-only seed data · ${parts.join(', ')}` : 'Read-only seed data'
})

function handleInput(event: Event): void {
  if (props.controlsDisabled || props.isRunning) return
  const target = event.target as HTMLTextAreaElement | null
  if (!target) return
  emit('update:code', target.value)
}

function handleKeydown(event: KeyboardEvent): void {
  if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
    event.preventDefault()
    if (!props.controlsDisabled && !props.isRunning && props.canRun) {
      emit('run-requested')
    }
  }
}
</script>

<template>
  <div class="flex flex-col gap-3.5">
    <details
      v-if="hasSeedData && seedFixture"
      data-testid="code-sandbox-seed-fixture"
      class="overflow-hidden rounded-md border border-border bg-background"
    >
      <summary
        :class="`flex min-h-11 cursor-pointer list-none items-center justify-between gap-2.5 px-3.5 py-2.5 font-inter text-xs font-medium text-foreground transition-colors hover:bg-secondary [&::-webkit-details-marker]:hidden ${focusRingClass}`"
      >
        <span class="inline-flex min-w-0 items-center gap-2 break-words">
          <Database class="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
          <span>{{ seedSummaryLabel }}</span>
        </span>
        <ChevronDown class="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
      </summary>

      <div class="flex flex-col gap-3 border-t border-border p-3">
        <div
          v-for="table in (seedFixture.tables ?? [])"
          :key="table.name"
          tabindex="0"
          role="region"
          :aria-label="`Read-only seed table ${table.name}`"
          class="w-full max-w-full overflow-x-auto rounded-md border border-border bg-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--learn-focus-ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-background"
        >
          <table
            data-testid="code-sandbox-seed-table"
            class="w-full border-collapse text-left text-xs"
          >
            <caption class="border-b border-border bg-card px-3 py-2 text-left font-inter text-xs font-medium text-muted-foreground">
              Read-only table: {{ table.name }} ({{ table.rows.length }} {{ table.rows.length === 1 ? 'row' : 'rows' }})
            </caption>
            <thead>
              <tr>
                <th
                  v-for="(col, colIdx) in table.columns"
                  :key="`${table.name}-${colIdx}-${col}`"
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
                  No seed rows.
                </td>
              </tr>
              <tr
                v-for="(row, rowIdx) in table.rows"
                :key="`${table.name}-row-${rowIdx}`"
                class="border-b border-border last:border-b-0"
              >
                <td
                  v-for="(cell, cellIdx) in row"
                  :key="`${table.name}-cell-${rowIdx}-${cellIdx}`"
                  class="px-2 py-2 align-top font-mono text-xs tabular-nums text-foreground sm:px-3"
                >
                  {{ formatSandboxTableCell(cell) }}
                </td>
              </tr>
            </tbody>
          </table>
        </div>

        <div
          v-for="file in (seedFixture.files ?? [])"
          :key="file.filename"
          class="flex flex-col gap-1.5"
        >
          <div class="flex flex-wrap items-center justify-between gap-2 font-inter text-xs font-medium text-muted-foreground">
            <span class="font-mono text-foreground">{{ file.filename }}</span>
            <span>Read-only · {{ measureCodeUtf8Bytes(file.content).toLocaleString('en-US') }} bytes</span>
          </div>
          <pre
            data-testid="code-sandbox-seed-file"
            class="max-w-full overflow-x-auto whitespace-pre-wrap break-words rounded-md border border-border bg-card px-3 py-2.5 font-mono text-xs leading-relaxed text-foreground"
          >{{ file.content }}</pre>
        </div>
      </div>
    </details>

    <div class="flex flex-col gap-2">
      <div class="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <label
          :for="editorId"
          class="font-inter text-xs font-semibold text-foreground"
        >
          {{ runtimeMeta.editorLabel }}
        </label>
        <span
          data-testid="code-sandbox-byte-counter"
          class="font-inter text-xs font-medium tabular-nums text-muted-foreground"
        >
          {{ lineCount }} {{ lineCount === 1 ? 'line' : 'lines' }} · {{ byteCount.toLocaleString('en-US') }} / {{ maxCodeInputBytes.toLocaleString('en-US') }} bytes
        </span>
      </div>

      <textarea
        :id="editorId"
        data-testid="code-sandbox-editor"
        :value="code"
        :readonly="controlsDisabled || isRunning"
        :aria-invalid="isOverByteLimit ? 'true' : undefined"
        :aria-describedby="isOverByteLimit ? `${shortcutHintId} ${byteLimitAlertId}` : shortcutHintId"
        :placeholder="runtimeMeta.editorPlaceholder"
        rows="9"
        spellcheck="false"
        autocapitalize="off"
        autocomplete="off"
        autocorrect="off"
        :class="[
          'block min-h-[216px] w-full resize-y rounded-lg border bg-background px-3.5 py-3 font-mono text-[13px] leading-relaxed text-foreground placeholder:text-muted-foreground transition-colors read-only:opacity-75 sm:min-h-[196px]',
          isOverByteLimit ? 'border-destructive' : 'border-input',
          focusRingClass,
        ]"
        @input="handleInput"
        @keydown="handleKeydown"
      />

      <div
        v-if="isOverByteLimit"
        :id="byteLimitAlertId"
        role="alert"
        data-testid="code-sandbox-byte-limit-alert"
        class="flex items-start gap-2 rounded-md border border-border border-l-[3px] border-l-destructive bg-background px-3 py-2.5 text-foreground"
      >
        <AlertTriangle
          class="mt-0.5 size-4 shrink-0 text-destructive"
          aria-hidden="true"
        />
        <p class="font-inter text-xs font-medium leading-relaxed text-foreground">
          Code exceeds the {{ maxCodeInputBytes.toLocaleString('en-US') }}-byte sandbox input limit. Shorten the code before running.
        </p>
      </div>

      <p
        :id="shortcutHintId"
        class="font-inter text-xs font-medium text-muted-foreground"
      >
        Press Cmd/Ctrl + Enter to run locally · Runs in an isolated opaque sandbox with zero network access
      </p>
    </div>
  </div>
</template>
