<script setup lang="ts">
import { nextTick, onMounted, ref } from 'vue'
import EmptyKbProvenanceWorkspace from '~/components/learn/empty-kb-provenance/EmptyKbProvenanceWorkspace.vue'
import {
  EMPTY_KB_HARNESS_STATES,
  buildEmptyKbProvenanceDataset,
  type EmptyKbHarnessState,
} from '~~/tests/fixtures/learn-empty-kb-provenance'

definePageMeta({ layout: 'default', navActive: 'learn' })
useHead({ title: 'Empty-KB Provenance Evidence Strip fixture', htmlAttrs: { lang: 'en' } })

const route = useRoute()
const state: EmptyKbHarnessState = EMPTY_KB_HARNESS_STATES.find(value => value === route.query.state) ?? 'lesson'
const dataset = buildEmptyKbProvenanceDataset(state)

const ready = ref(false)
const failed = ref<string | null>(null)
const uploadClicks = ref(0)
const linkFolderClicks = ref(0)

async function until(selector: string) {
  for (let attempt = 0; attempt < 200; attempt++) {
    if (document.querySelector(selector)) return
    await new Promise(resolve => setTimeout(resolve, 25))
  }
  throw new Error(`Empty-KB provenance fixture state ${state} never rendered ${selector}`)
}

onMounted(async () => {
  try {
    await nextTick()
    await until('[data-testid=empty-kb-provenance-workspace]')
    ready.value = true
  }
  catch (error) {
    failed.value = error instanceof Error ? error.message : String(error)
  }
})
</script>

<template>
  <div
    data-testid="empty-kb-provenance-harness"
    :data-state="state"
    :data-ready="ready"
    :data-error="failed ?? undefined"
    :data-upload-clicks="uploadClicks"
    :data-link-folder-clicks="linkFolderClicks"
    class="flex min-h-full flex-1 flex-col bg-background text-foreground"
  >
    <ClientOnly>
      <div data-testid="empty-kb-provenance-frame" class="flex min-h-full flex-1 flex-col">
        <EmptyKbProvenanceWorkspace
          :initial-stage="dataset.initialStage"
          :initial-entry-mode="dataset.initialEntryMode"
          :initial-intent="dataset.initialIntent"
          :initial-discovery-phase="dataset.initialDiscoveryPhase"
          :initial-auto-open-paused="dataset.initialAutoOpenPaused"
          :discovery-lanes="dataset.discoveryLanes"
          :exploratory-bridge="dataset.exploratoryBridge"
          :sources="dataset.sources"
          :blocks="dataset.blocks"
          :initial-promoted-source-ids="dataset.initialPromotedSourceIds"
          :initial-source-tray-open="dataset.initialSourceTrayOpen"
          :initial-intent-editor-open="dataset.initialIntentEditorOpen"
          :practice="dataset.practice"
          :recovery="dataset.recovery"
          :initial-recovery-scenario="dataset.initialRecoveryScenario"
          :show-discovery-phase-toggle="dataset.showDiscoveryPhaseToggle"
          :show-recovery-scenario-toggle="dataset.showRecoveryScenarioToggle"
          :allow-undo-preview="true"
          @upload-file="uploadClicks += 1"
          @link-folder="linkFolderClicks += 1"
        />
      </div>
    </ClientOnly>
  </div>
</template>
