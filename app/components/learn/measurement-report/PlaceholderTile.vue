<script setup lang="ts">
import type { StatusKey } from './model'

defineProps<{ status: StatusKey, note: string }>()
</script>

<template>
  <div class="flex h-full min-h-28 flex-col gap-2 rounded-xl border border-dashed border-border p-4" data-testid="baseline-placeholder-tile">
    <LearnMeasurementReportStatusChip :status="status" />
    <p class="text-sm text-muted-foreground">{{ note }}</p>
  </div>
</template>
