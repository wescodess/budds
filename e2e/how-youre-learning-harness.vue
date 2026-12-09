<script setup lang="ts">
import { computed, nextTick, onMounted, ref } from 'vue'
import type { Id } from '~~/convex/_generated/dataModel'
import type { LearnExplicitPreferenceKey } from '~~/shared/learn-v2-learner-model'
import {
  LEARN_V2_PROOF_OF_LEARNING_VERSION,
  type ConceptMappingControlSummaryV1,
  type ConceptProofDetailV1,
  type FreshConceptCheckResultV1,
  type HowYoureLearningIndexItemV1,
  type PreferencesAndControlsViewV1,
  type SupportObservationsViewV1,
} from '~~/shared/learn-v2-proof-of-learning'
import PreferencesControlsPane from '~/components/learn/how-youre-learning/PreferencesControlsPane.vue'
import SplitNotebookShell from '~/components/learn/how-youre-learning/SplitNotebookShell.vue'
import SupportObservationsPane from '~/components/learn/how-youre-learning/SupportObservationsPane.vue'
import type {
  ConceptMappingControlResult,
  HowYoureLearningActionKind,
  HowYoureLearningActionState,
  HowYoureLearningSelectedTarget,
  OpenConceptDisputeInput,
  PreferenceActionResult,
  PreferenceActionStatesMap,
  SetPreferenceActionInput,
} from '~/composables/useHowYoureLearning'
import type { HowYoureLearningSection } from '~/utils/learn-how-youre-learning'
import {
  buildHowYoureLearningDataset,
  HYL_FIXTURE_NOW,
  HYL_HARNESS_STATES,
  HYL_IDS,
  type HowYoureLearningHarnessState,
} from '~~/tests/fixtures/learn-v2-how-youre-learning'

definePageMeta({ layout: 'default', navActive: 'how-youre-learning' })
useHead({ title: 'How you\'re learning fixture', htmlAttrs: { lang: 'en' } })

const route = useRoute()
const state: HowYoureLearningHarnessState = HYL_HARNESS_STATES.find(value => value === route.query.state) ?? 'populated'
const initial = buildHowYoureLearningDataset(state)

const ready = ref(false)
const failed = ref<string | null>(null)

const indexItems = ref<HowYoureLearningIndexItemV1[]>(structuredClone(initial.dataset.index.items))
const detailsByKey = ref<Record<string, ConceptProofDetailV1>>(structuredClone(initial.dataset.detailsByKey))
const supportView = ref<SupportObservationsViewV1>(structuredClone(initial.dataset.support))
const preferencesView = ref<PreferencesAndControlsViewV1>(structuredClone(initial.dataset.preferences))

const activeSection = ref<HowYoureLearningSection>(initial.initialSection)
const selectedTargetKey = ref<string | null>(initial.initialTargetKey)
const modelEnabled = computed(() => preferencesView.value.modelControlState.enabled)

const conceptDetail = computed<ConceptProofDetailV1 | null>(() => {
  const key = selectedTargetKey.value
  return key ? (detailsByKey.value[key] ?? null) : null
})

function emptyActionState<T>(): HowYoureLearningActionState<T> {
  return { pending: false, error: null, result: null }
}

function createEmptyPreferenceStates(): PreferenceActionStatesMap {
  return {
    representation: emptyActionState<PreferenceActionResult>(),
    practice_style: emptyActionState<PreferenceActionResult>(),
    pace: emptyActionState<PreferenceActionResult>(),
    example_interests: emptyActionState<PreferenceActionResult>(),
  }
}

const freshCheckState = ref<HowYoureLearningActionState<FreshConceptCheckResultV1>>(emptyActionState())
const disputeState = ref<HowYoureLearningActionState<{ disputeEventId: Id<'learnLearnerModelEvents'> }>>(emptyActionState())
const withdrawDisputeState = ref<HowYoureLearningActionState<{ withdrawnDisputeEventId: Id<'learnLearnerModelEvents'> }>>(emptyActionState())
const flagMappingState = ref<HowYoureLearningActionState<{ mappingId: Id<'learnConceptMappings'> }>>(emptyActionState())
const clearSupportState = ref<HowYoureLearningActionState<{ supportResetEpoch: number }>>(emptyActionState())
const supportWithdrawDisputeState = ref<HowYoureLearningActionState<{ withdrawnDisputeEventId: Id<'learnLearnerModelEvents'> }>>(emptyActionState())
const clearKnowledgeState = ref<HowYoureLearningActionState<{ knowledgeResetEpoch: number }>>(emptyActionState())
const personalizationState = ref<HowYoureLearningActionState<{ enabled: boolean, useEpoch: number }>>(emptyActionState())
const preferenceStates = ref<PreferenceActionStatesMap>(createEmptyPreferenceStates())
const mappingControlState = ref<HowYoureLearningActionState<ConceptMappingControlResult>>(emptyActionState())

let nextDisputeOrdinal = 10

function clearActionState(kind: HowYoureLearningActionKind) {
  switch (kind) {
    case 'fresh-check':
      freshCheckState.value = emptyActionState()
      return
    case 'dispute':
      disputeState.value = emptyActionState()
      return
    case 'withdraw-dispute':
      withdrawDisputeState.value = emptyActionState()
      return
    case 'flag-mapping':
      flagMappingState.value = emptyActionState()
      return
    case 'clear-support':
      clearSupportState.value = emptyActionState()
      return
    case 'support-withdraw-dispute':
      supportWithdrawDisputeState.value = emptyActionState()
      return
    case 'clear-knowledge':
      clearKnowledgeState.value = emptyActionState()
      return
    case 'personalization':
      personalizationState.value = emptyActionState()
      return
    case 'mapping-control':
      mappingControlState.value = emptyActionState()
      return
  }
}

function clearPreferenceActionState(key: LearnExplicitPreferenceKey) {
  preferenceStates.value = {
    ...preferenceStates.value,
    [key]: emptyActionState<PreferenceActionResult>(),
  }
}

function selectConcept(target: HowYoureLearningSelectedTarget) {
  selectedTargetKey.value = target.targetKey
  activeSection.value = 'knowledge'
  freshCheckState.value = emptyActionState()
  disputeState.value = emptyActionState()
  withdrawDisputeState.value = emptyActionState()
  flagMappingState.value = emptyActionState()
}

function selectSection(section: HowYoureLearningSection) {
  activeSection.value = section
}

function handleRequestFreshCheck() {
  const detail = conceptDetail.value
  if (!detail) return
  if (detail.openCheck.isOpen) {
    freshCheckState.value = {
      pending: false,
      error: null,
      result: {
        version: LEARN_V2_PROOF_OF_LEARNING_VERSION,
        status: 'unavailable',
        conceptId: detail.concept.conceptId,
        capabilityId: detail.capability.capabilityId,
        reasonCode: 'open_check_exists',
        earliestEligibleAtUtcMs: null,
        earliestEligibleUtcDate: null,
        openCheck: detail.openCheck,
        asOfUtcMs: HYL_FIXTURE_NOW,
      },
    }
    return
  }
  if (detail.sourceLineage.sourceRemoved) {
    freshCheckState.value = {
      pending: false,
      error: null,
      result: {
        version: LEARN_V2_PROOF_OF_LEARNING_VERSION,
        status: 'unavailable',
        conceptId: detail.concept.conceptId,
        capabilityId: detail.capability.capabilityId,
        reasonCode: 'source_removed',
        earliestEligibleAtUtcMs: null,
        earliestEligibleUtcDate: null,
        openCheck: null,
        asOfUtcMs: HYL_FIXTURE_NOW,
      },
    }
    return
  }
  if (!detail.sourceLineage.hasT0Source) {
    freshCheckState.value = {
      pending: false,
      error: null,
      result: {
        version: LEARN_V2_PROOF_OF_LEARNING_VERSION,
        status: 'unavailable',
        conceptId: detail.concept.conceptId,
        capabilityId: detail.capability.capabilityId,
        reasonCode: 'no_t0_source',
        earliestEligibleAtUtcMs: null,
        earliestEligibleUtcDate: null,
        openCheck: null,
        asOfUtcMs: HYL_FIXTURE_NOW,
      },
    }
    return
  }
  freshCheckState.value = {
    pending: false,
    error: null,
    result: {
      version: LEARN_V2_PROOF_OF_LEARNING_VERSION,
      status: 'eligible',
      conceptId: detail.concept.conceptId,
      capabilityId: detail.capability.capabilityId,
      handoff: {
        learningVoidId: detail.mapping.learningVoidId ?? HYL_IDS.voidBio,
        blueprintRevisionId: HYL_IDS.blueprintBio,
        objectiveId: detail.mapping.objectiveId ?? HYL_IDS.objectiveEnzyme,
        ladderRung: detail.masteryLadder.rung,
        nextCheckKind: detail.masteryLadder.rung === 'independent' || detail.masteryLadder.rung === 'retained'
          ? 'retained_transfer'
          : 'independent_application',
      },
      asOfUtcMs: HYL_FIXTURE_NOW,
    },
  }
}

function handleOpenDispute(input: OpenConceptDisputeInput) {
  const detail = conceptDetail.value
  if (!detail) return
  nextDisputeOrdinal += 1
  const disputeEventId = `evt_dispute_live_${nextDisputeOrdinal}` as Id<'learnLearnerModelEvents'>
  const nextDetail: ConceptProofDetailV1 = {
    ...detail,
    modelStateRevision: detail.modelStateRevision + 1,
    knowledgeEstimate: {
      ...detail.knowledgeEstimate,
      uncertainty: 'unavailable',
      direction: 'none',
      withheldByOpenDispute: true,
    },
    proofComparison: {
      ...detail.proofComparison,
      availability: 'unavailable',
      unavailableReason: 'open_dispute',
      coldWork: null,
      laterWork: null,
      verdictIntactSummary: null,
    },
    openDisputes: [
      ...detail.openDisputes,
      {
        disputeEventId,
        targetKey: detail.targetKey,
        conceptTitle: detail.concept.title,
        disputeLayer: input.disputeLayer ?? 'both',
        reasonCode: input.reasonCode ?? 'owner_dispute_result',
        disputedSubmissionId: input.disputedSubmissionId ?? null,
        createdAtUtcMs: HYL_FIXTURE_NOW,
        utcDate: '2026-11-20',
      },
    ],
  }
  detailsByKey.value = {
    ...detailsByKey.value,
    [detail.targetKey]: nextDetail,
  }
  indexItems.value = indexItems.value.map(item =>
    item.targetKey === detail.targetKey
      ? {
          ...item,
          knowledgeUncertainty: 'unavailable',
          badges: {
            ...item.badges,
            hasOpenDispute: true,
            proofUnavailableReason: 'open_dispute',
          },
        }
      : item,
  )
  disputeState.value = { pending: false, error: null, result: { disputeEventId } }
}

function handleWithdrawDispute(disputeEventId: Id<'learnLearnerModelEvents'>) {
  const detail = conceptDetail.value
  if (!detail) return
  const remaining = detail.openDisputes.filter(item => item.disputeEventId !== disputeEventId)
  const nextDetail: ConceptProofDetailV1 = {
    ...detail,
    modelStateRevision: detail.modelStateRevision + 1,
    openDisputes: remaining,
    knowledgeEstimate: remaining.length === 0
      ? {
          ...detail.knowledgeEstimate,
          uncertainty: 'ready',
          direction: 'more_passes',
          withheldByOpenDispute: false,
        }
      : detail.knowledgeEstimate,
    proofComparison: remaining.length === 0
      ? {
          ...detail.proofComparison,
          availability: 'unavailable',
          unavailableReason: 'sparse_unpaired',
        }
      : detail.proofComparison,
  }
  detailsByKey.value = {
    ...detailsByKey.value,
    [detail.targetKey]: nextDetail,
  }
  indexItems.value = indexItems.value.map(item =>
    item.targetKey === detail.targetKey
      ? {
          ...item,
          knowledgeUncertainty: remaining.length === 0 ? 'ready' : item.knowledgeUncertainty,
          badges: {
            ...item.badges,
            hasOpenDispute: remaining.length > 0,
            proofUnavailableReason: remaining.length === 0 ? null : 'open_dispute',
          },
        }
      : item,
  )
  withdrawDisputeState.value = {
    pending: false,
    error: null,
    result: { withdrawnDisputeEventId: disputeEventId },
  }
}

function handleFlagMapping() {
  const detail = conceptDetail.value
  if (!detail || !detail.mapping.primaryMappingId) return
  const mappingId = detail.mapping.primaryMappingId
  detailsByKey.value = {
    ...detailsByKey.value,
    [detail.targetKey]: {
      ...detail,
      mapping: {
        ...detail.mapping,
        status: 'disputed',
        approvedMappingCount: Math.max(0, detail.mapping.approvedMappingCount - 1),
        disputedMappingCount: detail.mapping.disputedMappingCount + 1,
        primaryMappingRevision: (detail.mapping.primaryMappingRevision ?? 1) + 1,
      },
    },
  }
  flagMappingState.value = { pending: false, error: null, result: { mappingId } }
}

function handleClearSupport() {
  const nextEpoch = supportView.value.supportResetEpoch + 1
  supportView.value = {
    ...supportView.value,
    supportResetEpoch: nextEpoch,
    stateRevision: supportView.value.stateRevision + 1,
    availability: 'unknown',
    unavailableReason: null,
    items: [],
  }
  preferencesView.value = {
    ...preferencesView.value,
    modelControlState: {
      ...preferencesView.value.modelControlState,
      supportResetEpoch: nextEpoch,
      stateRevision: preferencesView.value.modelControlState.stateRevision + 1,
    },
  }
  clearSupportState.value = {
    pending: false,
    error: null,
    result: { supportResetEpoch: nextEpoch },
  }
}

function handleWithdrawSupportDispute(disputeEventId: Id<'learnLearnerModelEvents'>) {
  supportView.value = {
    ...supportView.value,
    stateRevision: supportView.value.stateRevision + 1,
    openDisputes: supportView.value.openDisputes.filter(item => item.disputeEventId !== disputeEventId),
  }
  supportWithdrawDisputeState.value = {
    pending: false,
    error: null,
    result: { withdrawnDisputeEventId: disputeEventId },
  }
}

function handleSetPreference(input: SetPreferenceActionInput) {
  let nextRevision = 1
  let summaryValue: string | undefined
  preferencesView.value = {
    ...preferencesView.value,
    preferences: preferencesView.value.preferences.map((entry) => {
      if (entry.key !== input.key) return entry
      nextRevision = entry.ownerRevision + 1
      if (input.key === 'representation' || input.key === 'practice_style') {
        summaryValue = input.cataloguePreferenceId
        return {
          ...entry,
          ownerState: 'active' as const,
          ownerRevision: nextRevision,
          effectiveSource: 'owner_profile' as const,
          cataloguePreferenceId: input.cataloguePreferenceId,
          canDisable: true,
          canClear: true,
          updatedAtUtcMs: HYL_FIXTURE_NOW,
        }
      }
      if (input.key === 'pace') {
        summaryValue = input.paceValue
        return {
          ...entry,
          ownerState: 'active' as const,
          ownerRevision: nextRevision,
          effectiveSource: 'owner_profile' as const,
          paceValue: input.paceValue,
          canDisable: true,
          canClear: true,
          updatedAtUtcMs: HYL_FIXTURE_NOW,
        }
      }
      const nextInterests = [...input.exampleInterests]
      summaryValue = nextInterests.join(', ')
      return {
        ...entry,
        ownerState: 'active' as const,
        ownerRevision: nextRevision,
        effectiveSource: 'owner_profile' as const,
        exampleInterests: nextInterests,
        canDisable: true,
        canClear: true,
        updatedAtUtcMs: HYL_FIXTURE_NOW,
      }
    }),
  }
  preferenceStates.value = {
    ...preferenceStates.value,
    [input.key]: {
      pending: false,
      error: null,
      result: {
        key: input.key,
        operation: 'set',
        state: 'active',
        preferenceRevision: nextRevision,
        summaryValue,
      },
    },
  }
}

function handleDisablePreference(key: LearnExplicitPreferenceKey) {
  let nextRevision = 1
  preferencesView.value = {
    ...preferencesView.value,
    preferences: preferencesView.value.preferences.map((entry) => {
      if (entry.key !== key) return entry
      nextRevision = entry.ownerRevision + 1
      return {
        ...entry,
        ownerState: 'disabled' as const,
        ownerRevision: nextRevision,
        effectiveSource: 'none' as const,
        canDisable: false,
        canClear: true,
        updatedAtUtcMs: HYL_FIXTURE_NOW,
      }
    }),
  }
  preferenceStates.value = {
    ...preferenceStates.value,
    [key]: {
      pending: false,
      error: null,
      result: {
        key,
        operation: 'disable',
        state: 'disabled',
        preferenceRevision: nextRevision,
      },
    },
  }
}

function handleClearPreference(key: LearnExplicitPreferenceKey) {
  let nextRevision = 1
  preferencesView.value = {
    ...preferencesView.value,
    preferences: preferencesView.value.preferences.map((entry) => {
      if (entry.key !== key) return entry
      nextRevision = entry.ownerRevision + 1
      return {
        ...entry,
        ownerState: 'cleared' as const,
        ownerRevision: nextRevision,
        effectiveSource: 'none' as const,
        cataloguePreferenceId: null,
        paceValue: null,
        exampleInterests: [],
        canDisable: false,
        canClear: false,
        updatedAtUtcMs: HYL_FIXTURE_NOW,
      }
    }),
  }
  preferenceStates.value = {
    ...preferenceStates.value,
    [key]: {
      pending: false,
      error: null,
      result: {
        key,
        operation: 'clear',
        state: 'cleared',
        preferenceRevision: nextRevision,
      },
    },
  }
}

function handleClearKnowledge() {
  const nextEpoch = preferencesView.value.modelControlState.knowledgeResetEpoch + 1
  preferencesView.value = {
    ...preferencesView.value,
    modelControlState: {
      ...preferencesView.value.modelControlState,
      knowledgeResetEpoch: nextEpoch,
      stateRevision: preferencesView.value.modelControlState.stateRevision + 1,
    },
  }
  clearKnowledgeState.value = {
    pending: false,
    error: null,
    result: { knowledgeResetEpoch: nextEpoch },
  }
}

function handleSetPersonalization(enabled: boolean) {
  const nextEpoch = preferencesView.value.modelControlState.useEpoch + 1
  preferencesView.value = {
    ...preferencesView.value,
    modelControlState: {
      ...preferencesView.value.modelControlState,
      enabled,
      useEpoch: nextEpoch,
      stateRevision: preferencesView.value.modelControlState.stateRevision + 1,
      disabledAtUtcMs: enabled ? preferencesView.value.modelControlState.disabledAtUtcMs : HYL_FIXTURE_NOW,
      disabledUtcDate: enabled ? preferencesView.value.modelControlState.disabledUtcDate : '2026-11-20',
      reenabledAtUtcMs: enabled ? HYL_FIXTURE_NOW : preferencesView.value.modelControlState.reenabledAtUtcMs,
      reenabledUtcDate: enabled ? '2026-11-20' : preferencesView.value.modelControlState.reenabledUtcDate,
    },
  }
  supportView.value = {
    ...supportView.value,
    modelEnabled: enabled,
    availability: enabled ? (supportView.value.items.length > 0 ? 'ready' : 'unknown') : 'unavailable',
    unavailableReason: enabled ? null : 'model_paused',
  }
  personalizationState.value = {
    pending: false,
    error: null,
    result: { enabled, useEpoch: nextEpoch },
  }
}

function updateMappingState(
  mapping: ConceptMappingControlSummaryV1,
  action: 'approve' | 'dispute' | 'revoke',
  nextState: 'approved' | 'disputed' | 'revoked',
) {
  const nextItems = preferencesView.value.conceptMappings.items.map(item =>
    item.mappingId === mapping.mappingId
      ? {
          ...item,
          state: nextState,
          mappingRevision: item.mappingRevision + 1,
          updatedAtUtcMs: HYL_FIXTURE_NOW,
          utcDate: '2026-11-20',
        }
      : item,
  )
  preferencesView.value = {
    ...preferencesView.value,
    conceptMappings: {
      ...preferencesView.value.conceptMappings,
      approvedCount: nextItems.filter(item => item.state === 'approved').length,
      suggestedCount: nextItems.filter(item => item.state === 'suggested').length,
      disputedCount: nextItems.filter(item => item.state === 'disputed').length,
      items: nextItems,
    },
  }
  mappingControlState.value = {
    pending: false,
    error: null,
    result: {
      mappingId: mapping.mappingId,
      action,
      nextState,
    },
  }
}

async function until(selector: string) {
  for (let attempt = 0; attempt < 200; attempt++) {
    if (document.querySelector(selector)) return
    await new Promise(resolve => setTimeout(resolve, 25))
  }
  throw new Error(`How you're learning fixture state ${state} never rendered ${selector}`)
}

onMounted(async () => {
  try {
    await nextTick()
    const readyTarget = state === 'support'
      ? '[data-testid=support-observations-pane]'
      : state === 'preferences' || state === 'preferences-paused'
        ? '[data-testid=preferences-controls-pane]'
        : state === 'empty'
          ? '[data-testid=concept-detail-empty]'
          : '[data-testid=concept-detail-pane]'
    await until(readyTarget)
    ready.value = true
  }
  catch (error) {
    failed.value = error instanceof Error ? error.message : String(error)
  }
})
</script>

<template>
  <div
    data-testid="how-youre-learning-harness"
    :data-state="state"
    :data-ready="ready"
    :data-error="failed ?? undefined"
    class="flex min-h-full flex-1 flex-col bg-background text-foreground"
  >
    <ClientOnly>
      <div data-testid="how-youre-learning-frame" class="flex min-h-full flex-1 flex-col">
        <SplitNotebookShell
          :items="indexItems"
          :selected-target-key="selectedTargetKey"
          :active-section="activeSection"
          :index-loading="false"
          :detail-loading="false"
          :model-enabled="modelEnabled"
          :has-more="false"
          :detail="conceptDetail"
          :fresh-check-state="freshCheckState"
          :dispute-state="disputeState"
          :withdraw-dispute-state="withdrawDisputeState"
          :flag-mapping-state="flagMappingState"
          @select-concept="selectConcept"
          @select-section="selectSection"
          @request-fresh-check="handleRequestFreshCheck"
          @open-dispute="handleOpenDispute"
          @withdraw-dispute="handleWithdrawDispute"
          @flag-mapping="handleFlagMapping"
          @clear-action-state="clearActionState"
        >
          <template #support>
            <SupportObservationsPane
              :view="supportView"
              :loading="false"
              :clear-support-state="clearSupportState"
              :withdraw-dispute-state="supportWithdrawDisputeState"
              @clear-support="handleClearSupport"
              @withdraw-dispute="handleWithdrawSupportDispute"
              @clear-action-state="clearActionState"
            />
          </template>

          <template #preferences>
            <PreferencesControlsPane
              :view="preferencesView"
              :loading="false"
              :clear-knowledge-state="clearKnowledgeState"
              :personalization-state="personalizationState"
              :preference-states="preferenceStates"
              :mapping-control-state="mappingControlState"
              @set-preference="handleSetPreference"
              @disable-preference="handleDisablePreference"
              @clear-preference="handleClearPreference"
              @clear-knowledge="handleClearKnowledge"
              @set-personalization="handleSetPersonalization"
              @approve-mapping="updateMappingState($event, 'approve', 'approved')"
              @dispute-mapping="updateMappingState($event, 'dispute', 'disputed')"
              @revoke-mapping="updateMappingState($event, 'revoke', 'revoked')"
              @clear-action-state="clearActionState"
              @clear-preference-action-state="clearPreferenceActionState"
            />
          </template>
        </SplitNotebookShell>
      </div>
    </ClientOnly>
  </div>
</template>
