<script setup lang="ts">
import { computed } from 'vue'
import {
  MC_CITE_PILL,
  buildCitedParagraphs,
  type M2TutorPinnedSourceDto,
} from '~/utils/learn-in-session-tutor'

const props = withDefaults(defineProps<{
  text: string
  pinnedSources: readonly M2TutorPinnedSourceDto[]
  citedSourceSnapshotIds?: readonly string[]
  sourcesOpen?: boolean
  textClass?: string
  testIdPrefix?: string
}>(), {
  citedSourceSnapshotIds: () => [],
  sourcesOpen: false,
  textClass: 'text-sm leading-[1.62] text-foreground [overflow-wrap:anywhere]',
  testIdPrefix: 'tutor-cite',
})

const emit = defineEmits<{
  'select-source': [payload: { sourceSnapshotId: string, displayNumber: number }]
}>()

const paragraphs = computed(() =>
  buildCitedParagraphs(props.text, props.pinnedSources, props.citedSourceSnapshotIds),
)
</script>

<template>
  <div class="flex min-w-0 flex-col gap-2">
    <p
      v-for="(paragraph, pIndex) in paragraphs"
      :key="pIndex"
      :class="textClass"
    >
      <template v-for="(segment, sIndex) in paragraph.segments" :key="sIndex">
        <template v-if="segment.kind === 'text'">{{ segment.text }}</template><span v-else class="whitespace-nowrap"><button
          type="button"
          :class="MC_CITE_PILL"
          :aria-expanded="sourcesOpen"
          :aria-label="`Inspect source ${segment.displayNumber} ${segment.sourceTitle}`"
          :data-testid="`${testIdPrefix}-${segment.displayNumber}`"
          :data-source-snapshot-id="segment.sourceSnapshotId"
          @click="emit('select-source', { sourceSnapshotId: segment.sourceSnapshotId, displayNumber: segment.displayNumber })"
        >[{{ segment.displayNumber }}]</button></span>
      </template>
    </p>
  </div>
</template>
