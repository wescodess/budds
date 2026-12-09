<script setup lang="ts">
import { computed } from 'vue'
import {
  DEFAULT_EMPTY_KB_DISCOVERY_LANES,
  DEFAULT_EMPTY_KB_EXPLORATORY_BRIDGE,
  DEFAULT_EMPTY_KB_PRACTICE,
  DEFAULT_EMPTY_KB_RECOVERY,
  createInitialEmptyKbIntent,
} from '~/utils/learn-empty-kb-defaults'
import EmptyKbProvenanceWorkspace from './EmptyKbProvenanceWorkspace.vue'

const props = defineProps<{
  initialOutcome?: string
}>()

const emit = defineEmits<{
  'link-folder': []
}>()

const initialEmptyKbIntent = computed(() => createInitialEmptyKbIntent(props.initialOutcome ?? ''))
</script>

<template>
  <EmptyKbProvenanceWorkspace
    initial-stage="empty"
    :initial-intent="initialEmptyKbIntent"
    :discovery-lanes="DEFAULT_EMPTY_KB_DISCOVERY_LANES"
    :exploratory-bridge="DEFAULT_EMPTY_KB_EXPLORATORY_BRIDGE"
    :sources="[]"
    :blocks="[]"
    :practice="DEFAULT_EMPTY_KB_PRACTICE"
    :recovery="DEFAULT_EMPTY_KB_RECOVERY"
    :allow-undo-preview="false"
    data-testid="learn-v2-folderless-empty-kb"
    @link-folder="emit('link-folder')"
  />
</template>
