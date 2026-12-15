<script setup lang="ts">
defineProps<{
  caption: string
  columns: readonly string[]
  rows: readonly (readonly string[])[]
  emptyMessage?: string
}>()
</script>

<template>
  <div
    tabindex="0"
    role="region"
    :aria-label="caption"
    data-testid="microlab-accessible-table-region"
    class="w-full max-w-full overflow-x-auto rounded-md border border-border bg-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--learn-focus-ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-background"
  >
    <table
      data-testid="microlab-accessible-table"
      class="w-full border-collapse text-left text-xs"
    >
      <caption class="border-b border-border bg-card px-3 py-2 text-left font-inter text-xs font-medium text-muted-foreground">
        {{ caption }}
      </caption>
      <thead>
        <tr>
          <th
            v-for="(col, colIdx) in columns"
            :key="`${colIdx}-${col}`"
            scope="col"
            class="border-b border-border bg-card px-3 py-2 font-inter text-xs font-semibold text-foreground"
          >
            {{ col }}
          </th>
        </tr>
      </thead>
      <tbody>
        <tr v-if="rows.length === 0">
          <td
            :colspan="Math.max(1, columns.length)"
            class="px-3 py-2.5 font-mono text-xs text-muted-foreground"
          >
            {{ emptyMessage ?? 'No sampled rows available.' }}
          </td>
        </tr>
        <tr
          v-for="(row, rowIdx) in rows"
          :key="rowIdx"
          class="border-b border-border last:border-b-0"
        >
          <td
            v-for="(cell, cellIdx) in row"
            :key="`${rowIdx}-${cellIdx}`"
            class="px-3 py-2 align-top font-mono text-xs tabular-nums text-foreground"
          >
            {{ cell }}
          </td>
        </tr>
      </tbody>
    </table>
  </div>
</template>
