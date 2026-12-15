<script setup lang="ts">
import { computed, ref, useId } from 'vue'
import type {
  PhaseFDeliveredActivityDto,
  PhaseFOpportunityMode,
} from '~/utils/learn-phase-f-graded-activity'

const props = defineProps<{
  activity: PhaseFDeliveredActivityDto
  activityTitle: string
  opportunityMode: PhaseFOpportunityMode
  isEntryPhase: boolean
}>()

const uid = useId()
const sheetTitleId = `${uid}-sheet-h1`
const promptHeadingRef = ref<HTMLHeadingElement | null>(null)

const formatLabel = computed(() =>
  props.activity.format === 'keyed' ? 'Single choice' : 'Numeric',
)

const eyebrowLabel = computed(() =>
  props.opportunityMode === 'test_only'
    ? `Test-only check · ${formatLabel.value}`
    : `Graded activity · ${formatLabel.value}`,
)

function focusPromptHeading(): void {
  promptHeadingRef.value?.focus()
}

defineExpose({ focusPromptHeading })
</script>

<template>
  <section
    data-testid="phase-f-reading-sheet"
    :aria-labelledby="sheetTitleId"
    class="flex min-w-0 flex-col gap-4 px-3 pb-6 pt-5 sm:px-4 min-[880px]:gap-[22px] min-[880px]:pb-16 min-[880px]:pl-6 min-[880px]:pr-9 min-[880px]:pt-8"
  >
    <div>
      <p
        data-testid="phase-f-sheet-eyebrow"
        class="font-inter text-xs font-medium leading-[1.45] text-muted-foreground"
      >
        {{ eyebrowLabel }}
      </p>
      <h1
        :id="sheetTitleId"
        data-testid="phase-f-sheet-title"
        class="mt-1.5 break-words font-dm-sans text-[22px] font-bold leading-[1.32] tracking-[-0.015em] text-foreground"
      >
        {{ props.activityTitle }}
      </h1>
    </div>

    <div
      v-if="props.activity.stimulus"
      data-testid="phase-f-stimulus-ledger"
      :aria-label="props.activity.stimulus.title"
      class="overflow-hidden rounded-xl border border-border bg-card"
    >
      <div class="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-2.5">
        <span class="font-inter text-xs font-medium text-foreground">
          {{ props.activity.stimulus.title }}
        </span>
        <span
          data-testid="phase-f-stimulus-meta"
          class="font-inter text-xs font-medium text-muted-foreground tabular-nums"
        >
          {{ props.activity.format === 'numeric' ? `Unit: ${props.activity.unit}` : 'Reference data' }}
        </span>
      </div>

      <div class="flex flex-col gap-3 px-4 py-3.5">
        <p
          v-for="(paragraph, index) in props.activity.stimulus.prose"
          :key="`prose-${index}`"
          data-testid="phase-f-stimulus-prose"
          class="break-words text-sm leading-[1.65] text-foreground"
        >
          {{ paragraph }}
        </p>

        <dl
          v-if="props.activity.stimulus.observations.length > 0"
          data-testid="phase-f-stimulus-observations"
          class="flex flex-col border-t border-border"
        >
          <div
            v-for="(obs, index) in props.activity.stimulus.observations"
            :key="`obs-${index}`"
            class="flex flex-col gap-0.5 border-b border-border py-2 last:border-b-0 last:pb-0 sm:flex-row sm:items-baseline sm:justify-between sm:gap-x-3.5"
          >
            <dt class="font-inter text-xs font-medium text-muted-foreground">
              {{ obs.label }}
            </dt>
            <dd class="break-words text-[13px] font-semibold text-foreground tabular-nums">
              {{ obs.value }}
            </dd>
          </div>
        </dl>

        <div
          v-if="props.activity.stimulus.table"
          data-testid="phase-f-stimulus-table-wrap"
          class="overflow-x-auto border-t border-border pt-2"
        >
          <table class="w-full border-collapse text-left text-[13px]">
            <thead>
              <tr class="border-b border-border">
                <th
                  v-for="(header, hIndex) in props.activity.stimulus.table.headers"
                  :key="`th-${hIndex}`"
                  scope="col"
                  class="py-2 pr-3 font-inter text-xs font-medium text-muted-foreground last:pr-0"
                >
                  {{ header }}
                </th>
              </tr>
            </thead>
            <tbody>
              <tr
                v-for="(row, rIndex) in props.activity.stimulus.table.rows"
                :key="`tr-${rIndex}`"
                class="border-b border-border last:border-b-0"
              >
                <td
                  v-for="(cell, cIndex) in row"
                  :key="`td-${rIndex}-${cIndex}`"
                  :class="[
                    'py-2 pr-3 break-words tabular-nums last:pr-0',
                    cIndex === 0 ? 'font-medium text-foreground' : 'text-foreground',
                  ]"
                >
                  {{ cell }}
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    </div>

    <div class="flex flex-col gap-2 pt-1.5">
      <p class="font-inter text-xs font-medium leading-[1.45] text-muted-foreground">
        Question
      </p>
      <h2
        ref="promptHeadingRef"
        data-testid="phase-f-delivered-prompt"
        tabindex="-1"
        class="break-words rounded-sm font-dm-sans text-[19px] font-semibold leading-[1.45] text-foreground focus:outline-none"
      >
        {{ props.activity.prompt }}
      </h2>
    </div>

    <p
      data-testid="phase-f-reading-note"
      class="border-t border-border pt-3.5 font-inter text-xs font-medium leading-[1.45] text-muted-foreground"
    >
      {{
        props.isEntryPhase
          ? 'Your unfinished answer stays on this device until you submit. There’s no time limit.'
          : 'This delivered question stays visible beside your sealed response so you can compare while reading feedback.'
      }}
    </p>
  </section>
</template>
