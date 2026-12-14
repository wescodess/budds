<script setup lang="ts">
import { computed, nextTick, ref } from 'vue'
import { CircleAlert } from '@lucide/vue'
import { useEmptyKbProvenance } from '~/composables/useEmptyKbProvenance'
import type {
  DiscoveryLaneState,
  DiscoveryPhase,
  EmptyKbEntryMode,
  EmptyKbWorkspaceStage,
  ExploratoryPracticeModel,
  LessonSourceItem,
  LessonTeachingBlock,
  RecoveryContentModel,
  RecoveryScenario,
  T2TeachingBlock,
  VoidIntentState,
} from '~/utils/learn-empty-kb-provenance'
import DiscoveryRecoveryView from './DiscoveryRecoveryView.vue'
import DiscoveryWaterfallView from './DiscoveryWaterfallView.vue'
import EmptyColdStartView from './EmptyColdStartView.vue'
import NotMeasurableView from './NotMeasurableView.vue'
import ProvenanceLessonView from './ProvenanceLessonView.vue'

const props = withDefaults(defineProps<{
  initialStage?: EmptyKbWorkspaceStage
  initialEntryMode?: EmptyKbEntryMode
  initialIntent: VoidIntentState
  initialDiscoveryPhase?: DiscoveryPhase
  initialAutoOpenPaused?: boolean
  discoveryLanes: readonly DiscoveryLaneState[]
  exploratoryBridge: T2TeachingBlock | null
  sources: readonly LessonSourceItem[]
  blocks: readonly LessonTeachingBlock[]
  initialPromotedSourceIds?: readonly string[]
  initialSourceTrayOpen?: boolean
  initialIntentEditorOpen?: boolean
  practice: ExploratoryPracticeModel
  recovery: RecoveryContentModel
  initialRecoveryScenario?: RecoveryScenario
  showDiscoveryPhaseToggle?: boolean
  showRecoveryScenarioToggle?: boolean
  allowUndoPreview?: boolean
  excerptsRedacted?: boolean
  reflectionRedacted?: boolean
  serverMasteryMeasurementAllowed?: boolean
  autoOpenDelayMs?: number
  reducedMotion?: boolean
  startDiscoveryHandler?: (intent: VoidIntentState) => void | Promise<void>
  saveIntentHandler?: (intent: VoidIntentState) => void | Promise<void>
  promoteSourceHandler?: (sourceId: string) => void | Promise<void>
  undoPromoteSourceHandler?: (sourceId: string) => void | Promise<void>
  saveReflectionHandler?: (reflection: string) => void | Promise<void>
  retryDiscoveryHandler?: () => void | Promise<void>
}>(), {
  initialStage: 'lesson',
  initialEntryMode: 'scope',
  initialDiscoveryPhase: 'auto-opened',
  initialAutoOpenPaused: false,
  initialPromotedSourceIds: () => [],
  initialSourceTrayOpen: false,
  initialIntentEditorOpen: false,
  initialRecoveryScenario: 'budget',
  showDiscoveryPhaseToggle: false,
  showRecoveryScenarioToggle: false,
  allowUndoPreview: true,
  excerptsRedacted: false,
  reflectionRedacted: false,
  serverMasteryMeasurementAllowed: undefined,
  reducedMotion: undefined,
})

const emit = defineEmits<{
  'start-discovery': [intent: VoidIntentState]
  'save-intent': [intent: VoidIntentState]
  'promote-source': [sourceId: string]
  'undo-promote-source': [sourceId: string]
  'save-reflection': [reflection: string]
  'upload-file': []
  'link-folder': []
  'retry-discovery': []
  'stage-change': [stage: EmptyKbWorkspaceStage]
}>()

const controller = useEmptyKbProvenance({
  initialStage: props.initialStage,
  initialEntryMode: props.initialEntryMode,
  initialIntent: props.initialIntent,
  initialDiscoveryPhase: props.initialDiscoveryPhase,
  initialAutoOpenPaused: props.initialAutoOpenPaused,
  initialSources: () => props.sources,
  blocks: () => props.blocks,
  initialPromotedSourceIds: props.initialPromotedSourceIds,
  initialSourceTrayOpen: props.initialSourceTrayOpen,
  initialIntentEditorOpen: props.initialIntentEditorOpen,
  initialRecoveryScenario: props.initialRecoveryScenario,
  autoOpenDelayMs: props.autoOpenDelayMs,
  reducedMotion: props.reducedMotion,
  hasLiveUndoHandler: Boolean(props.undoPromoteSourceHandler),
  serverMasteryMeasurementAllowed: () => props.serverMasteryMeasurementAllowed,
  onStartDiscovery: async (intent) => {
    emit('start-discovery', intent)
    await props.startDiscoveryHandler?.(intent)
  },
  onSaveIntent: async (intent) => {
    emit('save-intent', intent)
    await props.saveIntentHandler?.(intent)
  },
  onPromoteSource: async (sourceId) => {
    emit('promote-source', sourceId)
    await props.promoteSourceHandler?.(sourceId)
  },
  onUndoPromoteSource: async (sourceId) => {
    emit('undo-promote-source', sourceId)
    await props.undoPromoteSourceHandler?.(sourceId)
  },
  onSaveReflection: async (reflection) => {
    emit('save-reflection', reflection)
    await props.saveReflectionHandler?.(reflection)
  },
  onRetryDiscovery: async () => {
    emit('retry-discovery')
    await props.retryDiscoveryHandler?.()
  },
  onUploadFile: () => emit('upload-file'),
  onLinkFolder: () => emit('link-folder'),
  onStageSynced: (nextStage) => {
    emit('stage-change', nextStage)
    focusStageHeadingIfOrphaned()
  },
})

const workspaceRootRef = ref<HTMLElement | null>(null)

const pendingCandidateSource = computed<LessonSourceItem | null>(() => {
  const unacceptedT1 = controller.effectiveSources.value.find(item => item.tier === 'T1')
  if (unacceptedT1) return unacceptedT1
  if (props.allowUndoPreview) {
    const promotedPreview = controller.effectiveSources.value.find(
      item => item.tier === 'T0' && item.canUndo && (controller.isSourcePromoted(item.id) || Boolean(props.undoPromoteSourceHandler)),
    )
    if (promotedPreview) return promotedPreview
  }
  return null
})

const isPendingCandidatePromoted = computed(() =>
  pendingCandidateSource.value
    ? (controller.isSourcePromoted(pendingCandidateSource.value.id) || pendingCandidateSource.value.tier === 'T0')
    : false,
)

function focusStageHeadingIfOrphaned() {
  const capturedResetEpoch = controller.workspaceResetEpoch.value
  void nextTick(() => {
    if (controller.workspaceResetEpoch.value !== capturedResetEpoch) return
    if (typeof document === 'undefined') return
    const active = document.activeElement
    if (active && active !== document.body && workspaceRootRef.value?.contains(active)) {
      return
    }
    const heading = workspaceRootRef.value?.querySelector<HTMLElement>('h1, [data-testid="empty-kb-void-title"]')
    if (heading) {
      if (!heading.hasAttribute('tabindex')) heading.setAttribute('tabindex', '-1')
      heading.focus()
    }
  })
}

function goToStage(nextStage: EmptyKbWorkspaceStage, opts?: { enterFreshDiscovery?: boolean }) {
  controller.setStage(nextStage, opts)
  emit('stage-change', nextStage)
  focusStageHeadingIfOrphaned()
}

function handleStartDiscovery() {
  void controller.startDiscovery().then((transitioned) => {
    if (transitioned) {
      emit('stage-change', 'discovery')
      focusStageHeadingIfOrphaned()
    }
  })
}

function handleRetryDiscovery() {
  void controller.retryDiscovery().then((transitioned) => {
    if (transitioned) {
      emit('stage-change', 'discovery')
      focusStageHeadingIfOrphaned()
    }
  })
}

defineExpose({
  stage: controller.stage,
  voidIntent: controller.voidIntent,
  discoveryPhase: controller.discoveryPhase,
  autoOpenPaused: controller.autoOpenPaused,
  acceptedSourceCount: controller.acceptedSourceCount,
  candidateSourceCount: controller.candidateSourceCount,
  masteryMeasurementAllowed: controller.masteryMeasurementAllowed,
  setStage: goToStage,
  setRecoveryScenario: (scenario: RecoveryScenario) => {
    controller.recoveryScenario.value = scenario
  },
  syncFromWorkspace: controller.syncFromWorkspace,
  focusStageHeadingIfOrphaned,
  promoteSourceToT0: controller.promoteSourceToT0,
  undoPromoteSource: controller.undoPromoteSource,
})
</script>

<template>
  <div
    ref="workspaceRootRef"
    role="region"
    aria-label="Evidence Strip study workspace"
    data-concept="evidence-strip-r2"
    :data-stage="controller.stage.value"
    data-testid="empty-kb-provenance-workspace"
    class="mx-auto flex w-full max-w-[820px] min-w-0 flex-col gap-5 px-4 pt-[18px] pb-11 min-[561px]:px-7 min-[561px]:pt-[26px] min-[561px]:pb-[60px]"
  >
    <div
      v-if="controller.actionError.value"
      role="alert"
      data-testid="empty-kb-action-error"
      class="flex min-w-0 items-center gap-2 rounded-xl border border-border border-l-[3px] border-l-[var(--learn-error)] bg-card px-3.5 py-2.5 text-sm font-medium text-foreground"
    >
      <CircleAlert class="size-4 shrink-0 text-[var(--learn-error)]" aria-hidden="true" />
      <span>{{ controller.actionError.value }}</span>
    </div>

    <EmptyColdStartView
      v-if="controller.stage.value === 'empty'"
      :entry-mode="controller.entryMode.value"
      :intent="controller.voidIntent.value"
      :upload-drawer-open="controller.uploadDrawerOpen.value"
      :busy="controller.actionBusy.value"
      @update:entry-mode="controller.entryMode.value = $event"
      @update:intent="controller.voidIntent.value = $event"
      @update:upload-drawer-open="controller.uploadDrawerOpen.value = $event"
      @start-discovery="handleStartDiscovery"
      @upload-file="controller.triggerUploadFile"
      @link-folder="controller.triggerLinkFolder"
    />

    <DiscoveryWaterfallView
      v-else-if="controller.stage.value === 'discovery'"
      :intent="controller.voidIntent.value"
      :intent-editor-open="controller.intentEditorOpen.value"
      :intent-saved-notice="controller.intentSavedNotice.value"
      :discovery-phase="controller.discoveryPhase.value"
      :auto-open-paused="controller.autoOpenPaused.value"
      :reduced-motion="controller.reducedMotion"
      :lanes="discoveryLanes"
      :exploratory-bridge="exploratoryBridge"
      :show-phase-toggle="showDiscoveryPhaseToggle"
      :busy="controller.actionBusy.value"
      @update:intent-editor-open="controller.setIntentEditorOpen($event)"
      @save-intent="controller.saveIntent($event)"
      @select-phase="controller.setDiscoveryPhase($event)"
      @toggle-pause-auto-open="controller.togglePauseAutoOpen"
      @pause-and-hide="controller.pauseAndHideAutoOpen"
      @open-overview-now="controller.setDiscoveryPhase('auto-opened')"
      @continue-to-lesson="goToStage('lesson')"
    />

    <ProvenanceLessonView
      v-else-if="controller.stage.value === 'lesson'"
      :intent="controller.voidIntent.value"
      :intent-editor-open="controller.intentEditorOpen.value"
      :intent-saved-notice="controller.intentSavedNotice.value"
      :sources="controller.effectiveSources.value"
      :authoritative-t0-source-ids="controller.authoritativeT0SourceIds.value"
      :blocks="blocks"
      :promoted-source-ids="controller.promotedSourceIds.value"
      :source-tray-open="controller.sourceTrayOpen.value"
      :mastery-measurement-allowed="controller.masteryMeasurementAllowed.value"
      :excerpts-redacted="excerptsRedacted"
      :allow-undo-preview="allowUndoPreview"
      :busy="controller.actionBusy.value"
      :reset-epoch="controller.workspaceResetEpoch.value"
      @update:intent-editor-open="controller.setIntentEditorOpen($event)"
      @update:source-tray-open="controller.sourceTrayOpen.value = $event"
      @save-intent="controller.saveIntent($event)"
      @promote-source="controller.promoteSourceToT0($event)"
      @undo-promote-source="controller.undoPromoteSource($event)"
      @upload-file="controller.triggerUploadFile"
    />

    <NotMeasurableView
      v-else-if="controller.stage.value === 'not-measurable'"
      :intent="controller.voidIntent.value"
      :intent-editor-open="controller.intentEditorOpen.value"
      :intent-saved-notice="controller.intentSavedNotice.value"
      :candidate-source="pendingCandidateSource"
      :candidate-promoted="isPendingCandidatePromoted"
      :accepted-source-count="controller.acceptedSourceCount.value"
      :mastery-measurement-allowed="controller.masteryMeasurementAllowed.value"
      :source-tray-open="controller.sourceTrayOpen.value"
      :practice="practice"
      :reflection="controller.exploratoryReflection.value"
      :reflection-saved="controller.reflectionSaved.value"
      :reflection-redacted="reflectionRedacted"
      :allow-undo-preview="allowUndoPreview"
      :busy="controller.actionBusy.value"
      :reset-epoch="controller.workspaceResetEpoch.value"
      @update:intent-editor-open="controller.setIntentEditorOpen($event)"
      @update:source-tray-open="controller.sourceTrayOpen.value = $event"
      @update:reflection="controller.exploratoryReflection.value = $event"
      @save-intent="controller.saveIntent($event)"
      @promote-source="controller.promoteSourceToT0($event)"
      @undo-promote-source="controller.undoPromoteSource($event)"
      @save-reflection="controller.saveExploratoryReflection"
      @upload-file="controller.triggerUploadFile"
    />

    <DiscoveryRecoveryView
      v-else
      :intent="controller.voidIntent.value"
      :intent-editor-open="controller.intentEditorOpen.value"
      :intent-saved-notice="controller.intentSavedNotice.value"
      :scenario="controller.recoveryScenario.value"
      :recovery="recovery"
      :show-scenario-toggle="showRecoveryScenarioToggle"
      :busy="controller.actionBusy.value"
      @update:intent-editor-open="controller.setIntentEditorOpen($event)"
      @update:scenario="controller.recoveryScenario.value = $event"
      @save-intent="controller.saveIntent($event)"
      @upload-file="controller.triggerUploadFile"
      @continue-exploratory="goToStage('not-measurable')"
      @retry-discovery="handleRetryDiscovery"
    />
  </div>
</template>
