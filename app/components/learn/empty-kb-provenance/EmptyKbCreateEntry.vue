<script setup lang="ts">
import { ref, watch } from 'vue'
import { CheckCircle2, CircleAlert, Upload } from '@lucide/vue'
import {
  useEmptyKbLiveWorkspace,
  type EmptyKbFileUploadedEvent,
  type EmptyKbWorkspaceHydrationPatch,
} from '~/composables/useEmptyKbLiveWorkspace'
import { EMPTY_KB_UPLOAD_ACCEPT } from '~/utils/learn-empty-kb-live-adapter'
import type { EmptyKbWorkspaceStage, RecoveryScenario } from '~/utils/learn-empty-kb-provenance'
import EmptyKbProvenanceWorkspace from './EmptyKbProvenanceWorkspace.vue'

const props = defineProps<{
  initialOutcome?: string
  selectedFolderId?: string
}>()

const emit = defineEmits<{
  'link-folder': []
  'file-uploaded': [payload: EmptyKbFileUploadedEvent]
}>()

type WorkspaceHandle = {
  stage: { value: EmptyKbWorkspaceStage } | EmptyKbWorkspaceStage
  setStage: (stage: EmptyKbWorkspaceStage, opts?: { enterFreshDiscovery?: boolean }) => void
  setRecoveryScenario: (scenario: RecoveryScenario) => void
  syncFromWorkspace: (patch: EmptyKbWorkspaceHydrationPatch) => void
}

const workspaceRef = ref<WorkspaceHandle | null>(null)
const fileInputRef = ref<HTMLInputElement | null>(null)
const pendingHydration = ref<EmptyKbWorkspaceHydrationPatch | null>(null)
const pendingStageTransition = ref<{ stage: EmptyKbWorkspaceStage, recoveryScenario?: RecoveryScenario } | null>(null)

function readCurrentStage(): EmptyKbWorkspaceStage {
  const handle = workspaceRef.value
  if (!handle) return 'empty'
  return typeof handle.stage === 'string' ? handle.stage : handle.stage.value
}

function applyHydration(patch: EmptyKbWorkspaceHydrationPatch) {
  const handle = workspaceRef.value
  if (patch.resetActionEpoch) {
    pendingStageTransition.value = null
  }
  if (!handle) {
    pendingHydration.value = patch
    return
  }
  handle.syncFromWorkspace(patch)
}

function applyStageTransition(stage: EmptyKbWorkspaceStage, recoveryScenario?: RecoveryScenario) {
  const handle = workspaceRef.value
  if (!handle) {
    pendingStageTransition.value = { stage, recoveryScenario }
    return
  }
  if (recoveryScenario) {
    handle.setRecoveryScenario(recoveryScenario)
  }
  handle.setStage(stage, stage === 'discovery' ? { enterFreshDiscovery: true } : undefined)
}

watch(workspaceRef, (handle) => {
  if (!handle) return
  if (pendingHydration.value) {
    handle.syncFromWorkspace(pendingHydration.value)
    pendingHydration.value = null
  }
  if (pendingStageTransition.value) {
    const { stage, recoveryScenario } = pendingStageTransition.value
    pendingStageTransition.value = null
    if (recoveryScenario) {
      handle.setRecoveryScenario(recoveryScenario)
    }
    handle.setStage(stage, stage === 'discovery' ? { enterFreshDiscovery: true } : undefined)
  }
})

const live = useEmptyKbLiveWorkspace({
  initialOutcome: () => props.initialOutcome,
  selectedFolderId: () => props.selectedFolderId,
  getCurrentStage: readCurrentStage,
  onWorkspaceHydrated: applyHydration,
  onStageTransition: applyStageTransition,
  onFileUploaded: payload => emit('file-uploaded', payload),
})

function handleTriggerUploadFile() {
  fileInputRef.value?.click()
}

async function handleFileSelected(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  try {
    if (file) {
      await live.uploadStudyFile(file)
    }
  }
  finally {
    if (fileInputRef.value) {
      fileInputRef.value.value = ''
    }
  }
}
</script>

<template>
  <div class="flex min-w-0 flex-col gap-3" data-testid="learn-v2-folderless-empty-kb">
    <input
      ref="fileInputRef"
      type="file"
      tabindex="-1"
      aria-label="Upload a study file"
      :accept="EMPTY_KB_UPLOAD_ACCEPT"
      data-testid="empty-kb-file-upload-input"
      class="sr-only"
      @change="handleFileSelected"
    >

    <div
      v-if="live.liveNotice.value"
      role="status"
      data-testid="empty-kb-live-notice"
      class="mx-auto flex w-full max-w-[820px] min-w-0 items-start gap-2 rounded-xl border border-border border-l-[3px] border-l-[var(--learn-attention)] bg-card px-3.5 py-2.5 text-sm font-medium text-foreground"
    >
      <CircleAlert class="mt-0.5 size-4 shrink-0 text-[var(--learn-attention)]" aria-hidden="true" />
      <span class="min-w-0 [overflow-wrap:anywhere]">{{ live.liveNotice.value }}</span>
    </div>

    <div
      v-if="live.uploadBusy.value"
      role="status"
      aria-live="polite"
      data-testid="empty-kb-upload-busy"
      class="mx-auto flex w-full max-w-[820px] min-w-0 items-center gap-2 rounded-xl border border-border bg-card px-3.5 py-2.5 text-sm font-medium text-foreground"
    >
      <Upload class="size-4 shrink-0 text-[var(--learn-attention)]" aria-hidden="true" />
      <span>Uploading your study file…</span>
    </div>

    <div
      v-else-if="live.uploadNotice.value"
      role="status"
      data-testid="empty-kb-upload-status"
      class="mx-auto flex w-full max-w-[820px] min-w-0 items-start gap-2 rounded-xl border border-border border-l-[3px] border-l-[var(--learn-success)] bg-card px-3.5 py-2.5 text-sm font-medium text-foreground"
    >
      <CheckCircle2 class="mt-0.5 size-4 shrink-0 text-green-700 dark:text-green-400" aria-hidden="true" />
      <span class="min-w-0 [overflow-wrap:anywhere]">{{ live.uploadNotice.value }}</span>
    </div>

    <div
      v-if="live.uploadError.value"
      role="alert"
      data-testid="empty-kb-upload-error"
      class="mx-auto flex w-full max-w-[820px] min-w-0 items-start gap-2 rounded-xl border border-border border-l-[3px] border-l-[var(--learn-error)] bg-card px-3.5 py-2.5 text-sm font-medium text-foreground"
    >
      <CircleAlert class="mt-0.5 size-4 shrink-0 text-[var(--learn-error)]" aria-hidden="true" />
      <span class="min-w-0 [overflow-wrap:anywhere]">{{ live.uploadError.value }}</span>
    </div>

    <EmptyKbProvenanceWorkspace
      ref="workspaceRef"
      initial-stage="empty"
      :initial-intent="live.currentIntent.value"
      :discovery-lanes="live.discoveryLanes.value"
      :exploratory-bridge="live.exploratoryBridge.value"
      :sources="live.uiSources.value"
      :blocks="live.uiBlocks.value"
      :practice="live.practice.value"
      :recovery="live.recovery.value"
      :excerpts-redacted="live.excerptsRedacted.value"
      :reflection-redacted="live.reflectionRedacted.value"
      :server-mastery-measurement-allowed="live.serverMasteryMeasurementAllowed.value"
      :allow-undo-preview="true"
      :start-discovery-handler="live.startDiscoveryHandler"
      :save-intent-handler="live.saveIntentHandler"
      :promote-source-handler="live.promoteSourceHandler"
      :undo-promote-source-handler="live.undoPromoteSourceHandler"
      :save-reflection-handler="live.saveReflectionHandler"
      :retry-discovery-handler="live.retryDiscoveryHandler"
      @upload-file="handleTriggerUploadFile"
      @link-folder="emit('link-folder')"
    />
  </div>
</template>
