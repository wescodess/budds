import { computed, ref, toValue, watch, type ComputedRef, type MaybeRefOrGetter, type Ref } from 'vue'
import { api } from '#convex/api'
import type { Id } from '~~/convex/_generated/dataModel'
import type { LearnConceptMappingState } from '~~/shared/learn-concept-identity'
import type {
  LearnExplicitPace,
  LearnExplicitPreferenceKey,
} from '~~/shared/learn-v2-learner-model'
import type {
  ConceptMappingControlSummaryV1,
  ConceptProofDetailV1,
  FreshConceptCheckResultV1,
  HowYoureLearningIndexItemV1,
  HowYoureLearningIndexResponseV1,
  PreferencesAndControlsViewV1,
  SupportObservationsViewV1,
} from '~~/shared/learn-v2-proof-of-learning'
import { useLearnV2Access } from '~/composables/useLearnV2Access'
import { useSkippableConvexQuery } from '~/composables/useSkippableConvexQuery'
import {
  formatHowYoureLearningActionError,
  isHowYoureLearningEnabled,
  type HowYoureLearningSection,
} from '~/utils/learn-how-youre-learning'

export type HowYoureLearningSelectedTarget = {
  targetKey: string
  conceptId: Id<'learnConcepts'>
  capabilityId: Id<'learnConceptCapabilities'>
}

export type HowYoureLearningActionKind =
  | 'fresh-check'
  | 'dispute'
  | 'withdraw-dispute'
  | 'flag-mapping'
  | 'clear-support'
  | 'support-withdraw-dispute'
  | 'clear-knowledge'
  | 'personalization'
  | 'mapping-control'

export type OpenConceptDisputeInput = {
  disputeKind?: 'result' | 'assistance' | 'concept_target'
  disputeLayer?: 'knowledge' | 'support' | 'both'
  disputedSubmissionId?: Id<'learnResponses'>
  reasonCode?: string
}

export type SetPreferenceActionInput =
  | {
    key: 'representation' | 'practice_style'
    cataloguePreferenceId: string
    reasonCode?: string
  }
  | {
    key: 'pace'
    paceValue: LearnExplicitPace
    reasonCode?: string
  }
  | {
    key: 'example_interests'
    exampleInterests: readonly string[]
    reasonCode?: string
  }

export type PreferenceActionResult = {
  key: LearnExplicitPreferenceKey
  operation: 'set' | 'disable' | 'clear'
  state: 'active' | 'disabled' | 'cleared'
  preferenceRevision: number
  summaryValue?: string
}

export type ConceptMappingControlResult = {
  mappingId: Id<'learnConceptMappings'>
  action: 'approve' | 'dispute' | 'revoke'
  nextState: LearnConceptMappingState
}

export type HowYoureLearningActionState<TResult = unknown> = {
  pending: boolean
  error: string | null
  result: TResult | null
}

export type PreferenceActionStatesMap = Record<
  LearnExplicitPreferenceKey,
  HowYoureLearningActionState<PreferenceActionResult>
>

export type UseHowYoureLearningOptions = {
  learningVoidId?: MaybeRefOrGetter<Id<'learningVoids'> | undefined>
  threadId?: MaybeRefOrGetter<Id<'learningThreads'> | undefined>
  limit?: MaybeRefOrGetter<number | undefined>
  initialSection?: HowYoureLearningSection
}

export type UseHowYoureLearningReturn = {
  enabled: ComputedRef<boolean>
  allowed: ComputedRef<boolean>
  checkingAccess: ComputedRef<boolean>
  learningVoidId: ComputedRef<Id<'learningVoids'> | undefined>
  threadId: ComputedRef<Id<'learningThreads'> | undefined>
  activeSection: Ref<HowYoureLearningSection>
  selectSection: (section: HowYoureLearningSection) => void
  selectedTarget: Ref<HowYoureLearningSelectedTarget | null>
  selectedTargetKey: ComputedRef<string | null>
  selectedIndexItem: ComputedRef<HowYoureLearningIndexItemV1 | null>
  selectConcept: (target: HowYoureLearningSelectedTarget) => void
  index: ComputedRef<HowYoureLearningIndexResponseV1 | null>
  indexDisabledByServer: ComputedRef<boolean>
  indexLoading: ComputedRef<boolean>
  conceptDetail: ComputedRef<ConceptProofDetailV1 | null>
  detailDisabledByServer: ComputedRef<boolean>
  detailLoading: ComputedRef<boolean>
  supportView: ComputedRef<SupportObservationsViewV1 | null>
  supportDisabledByServer: ComputedRef<boolean>
  supportLoading: ComputedRef<boolean>
  preferencesView: ComputedRef<PreferencesAndControlsViewV1 | null>
  preferencesDisabledByServer: ComputedRef<boolean>
  preferencesLoading: ComputedRef<boolean>
  modelEnabled: ComputedRef<boolean>
  hasOpenDisputes: ComputedRef<boolean>
  asOfUtcMs: ComputedRef<number | null>
  freshCheckState: Ref<HowYoureLearningActionState<FreshConceptCheckResultV1>>
  disputeState: Ref<HowYoureLearningActionState<{ disputeEventId: Id<'learnLearnerModelEvents'> }>>
  withdrawDisputeState: Ref<HowYoureLearningActionState<{ withdrawnDisputeEventId: Id<'learnLearnerModelEvents'> }>>
  flagMappingState: Ref<HowYoureLearningActionState<{ mappingId: Id<'learnConceptMappings'> }>>
  clearSupportState: Ref<HowYoureLearningActionState<{ supportResetEpoch: number }>>
  supportWithdrawDisputeState: Ref<HowYoureLearningActionState<{ withdrawnDisputeEventId: Id<'learnLearnerModelEvents'> }>>
  clearKnowledgeState: Ref<HowYoureLearningActionState<{ knowledgeResetEpoch: number }>>
  personalizationState: Ref<HowYoureLearningActionState<{ enabled: boolean, useEpoch: number }>>
  preferenceStates: Ref<PreferenceActionStatesMap>
  mappingControlState: Ref<HowYoureLearningActionState<ConceptMappingControlResult>>
  clearActionState: (kind: HowYoureLearningActionKind) => void
  clearPreferenceActionState: (key: LearnExplicitPreferenceKey) => void
  resetActionStates: () => void
  requestFreshCheck: () => Promise<FreshConceptCheckResultV1 | null>
  openDispute: (input?: OpenConceptDisputeInput) => Promise<boolean>
  withdrawDispute: (disputeEventId: Id<'learnLearnerModelEvents'>) => Promise<boolean>
  flagConceptMapping: (reasonCode?: string) => Promise<boolean>
  setPreference: (input: SetPreferenceActionInput) => Promise<boolean>
  disablePreference: (key: LearnExplicitPreferenceKey, reasonCode?: string) => Promise<boolean>
  clearPreference: (key: LearnExplicitPreferenceKey, reasonCode?: string) => Promise<boolean>
  clearKnowledgeEstimates: (reasonCode?: string) => Promise<boolean>
  clearSupportObservations: (reasonCode?: string) => Promise<boolean>
  setPersonalizationEnabled: (enabled: boolean, reasonCode?: string) => Promise<boolean>
  withdrawSupportDispute: (disputeEventId: Id<'learnLearnerModelEvents'>) => Promise<boolean>
  approveConceptMapping: (mapping: ConceptMappingControlSummaryV1, options?: { equivalenceBasis?: string, reasonCode?: string }) => Promise<boolean>
  disputeConceptMappingById: (mapping: ConceptMappingControlSummaryV1, reasonCode?: string) => Promise<boolean>
  revokeConceptMappingById: (mapping: ConceptMappingControlSummaryV1, reasonCode?: string) => Promise<boolean>
}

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

function makeIdempotencyKey(prefix: string): string {
  const suffix = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
  return `${prefix}:${suffix}`
}

export function useHowYoureLearning(
  options: UseHowYoureLearningOptions = {},
): UseHowYoureLearningReturn {
  const featureEnabled = isHowYoureLearningEnabled()
  const enabled = computed(() => featureEnabled)
  const learningVoidId = computed(() => toValue(options.learningVoidId))
  const threadId = computed(() => toValue(options.threadId))
  const activeSection = ref<HowYoureLearningSection>(options.initialSection ?? 'knowledge')
  const selectedTarget = ref<HowYoureLearningSelectedTarget | null>(null)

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

  let actionEpoch = 0
  let controlActionEpoch = 0

  function setPreferenceState(
    key: LearnExplicitPreferenceKey,
    next: HowYoureLearningActionState<PreferenceActionResult>,
  ) {
    preferenceStates.value = {
      ...preferenceStates.value,
      [key]: next,
    }
  }

  function clearPreferenceActionState(key: LearnExplicitPreferenceKey) {
    if (!preferenceStates.value[key].pending) {
      setPreferenceState(key, emptyActionState<PreferenceActionResult>())
    }
  }

  function clearActionState(kind: HowYoureLearningActionKind) {
    switch (kind) {
      case 'fresh-check':
        if (!freshCheckState.value.pending) freshCheckState.value = emptyActionState()
        return
      case 'dispute':
        if (!disputeState.value.pending) disputeState.value = emptyActionState()
        return
      case 'withdraw-dispute':
        if (!withdrawDisputeState.value.pending) withdrawDisputeState.value = emptyActionState()
        return
      case 'flag-mapping':
        if (!flagMappingState.value.pending) flagMappingState.value = emptyActionState()
        return
      case 'clear-support':
        if (!clearSupportState.value.pending) clearSupportState.value = emptyActionState()
        return
      case 'support-withdraw-dispute':
        if (!supportWithdrawDisputeState.value.pending) supportWithdrawDisputeState.value = emptyActionState()
        return
      case 'clear-knowledge':
        if (!clearKnowledgeState.value.pending) clearKnowledgeState.value = emptyActionState()
        return
      case 'personalization':
        if (!personalizationState.value.pending) personalizationState.value = emptyActionState()
        return
      case 'mapping-control':
        if (!mappingControlState.value.pending) mappingControlState.value = emptyActionState()
        return
    }
  }

  function resetConceptActionStates() {
    actionEpoch += 1
    freshCheckState.value = emptyActionState()
    disputeState.value = emptyActionState()
    withdrawDisputeState.value = emptyActionState()
    flagMappingState.value = emptyActionState()
  }

  function resetControlActionStates() {
    controlActionEpoch += 1
    clearSupportState.value = emptyActionState()
    supportWithdrawDisputeState.value = emptyActionState()
    clearKnowledgeState.value = emptyActionState()
    personalizationState.value = emptyActionState()
    preferenceStates.value = createEmptyPreferenceStates()
    mappingControlState.value = emptyActionState()
  }

  function resetActionStates() {
    resetConceptActionStates()
    resetControlActionStates()
  }

  function selectSection(section: HowYoureLearningSection) {
    activeSection.value = section
  }

  function selectConcept(target: HowYoureLearningSelectedTarget) {
    selectedTarget.value = target
    activeSection.value = 'knowledge'
  }

  // Strictly dark-gated (#642 off-state parity): execute ZERO Convex queries or mutations when off.
  if (!featureEnabled) {
    return {
      enabled,
      allowed: computed(() => false),
      checkingAccess: computed(() => false),
      learningVoidId,
      threadId,
      activeSection,
      selectSection,
      selectedTarget,
      selectedTargetKey: computed(() => null),
      selectedIndexItem: computed(() => null),
      selectConcept,
      index: computed(() => null),
      indexDisabledByServer: computed(() => true),
      indexLoading: computed(() => false),
      conceptDetail: computed(() => null),
      detailDisabledByServer: computed(() => true),
      detailLoading: computed(() => false),
      supportView: computed(() => null),
      supportDisabledByServer: computed(() => true),
      supportLoading: computed(() => false),
      preferencesView: computed(() => null),
      preferencesDisabledByServer: computed(() => true),
      preferencesLoading: computed(() => false),
      modelEnabled: computed(() => true),
      hasOpenDisputes: computed(() => false),
      asOfUtcMs: computed(() => null),
      freshCheckState,
      disputeState,
      withdrawDisputeState,
      flagMappingState,
      clearSupportState,
      supportWithdrawDisputeState,
      clearKnowledgeState,
      personalizationState,
      preferenceStates,
      mappingControlState,
      clearActionState,
      clearPreferenceActionState,
      resetActionStates,
      requestFreshCheck: async () => null,
      openDispute: async () => false,
      withdrawDispute: async () => false,
      flagConceptMapping: async () => false,
      setPreference: async () => false,
      disablePreference: async () => false,
      clearPreference: async () => false,
      clearKnowledgeEstimates: async () => false,
      clearSupportObservations: async () => false,
      setPersonalizationEnabled: async () => false,
      withdrawSupportDispute: async () => false,
      approveConceptMapping: async () => false,
      disputeConceptMappingById: async () => false,
      revokeConceptMappingById: async () => false,
    }
  }

  const { allowed, checkingAccess } = useLearnV2Access()

  const indexArgs = computed(() => {
    if (!import.meta.client || !allowed.value) return 'skip' as const
    const scopedVoidId = learningVoidId.value
    const limit = toValue(options.limit)
    return {
      ...(scopedVoidId ? { learningVoidId: scopedVoidId } : {}),
      ...(limit !== undefined ? { limit } : {}),
    }
  })

  const indexQuery = import.meta.client
    ? useSkippableConvexQuery(api.learnV2HowYoureLearning.getHowYoureLearningIndex, indexArgs)
    : { data: computed(() => null) }

  const rawIndex = computed(() => indexQuery.data.value)
  const indexDisabledByServer = computed(() => rawIndex.value?.status === 'disabled')
  const index = computed<HowYoureLearningIndexResponseV1 | null>(() => {
    const value = rawIndex.value
    return value && value.status === 'ok' ? value : null
  })
  const indexLoading = computed(() =>
    Boolean(import.meta.client && allowed.value && rawIndex.value === null),
  )

  // Keep a deterministic concept selection aligned with the reactive index.
  watch(
    () => index.value?.items ?? null,
    (items) => {
      if (!items || items.length === 0) {
        selectedTarget.value = null
        return
      }
      const currentKey = selectedTarget.value?.targetKey
      if (currentKey && items.some(item => item.targetKey === currentKey)) {
        return
      }
      const first = items[0]!
      selectedTarget.value = {
        targetKey: first.targetKey,
        conceptId: first.conceptId,
        capabilityId: first.capabilityId,
      }
    },
    { immediate: true },
  )

  const selectedTargetKey = computed(() => selectedTarget.value?.targetKey ?? null)
  const selectedIndexItem = computed(() => {
    const key = selectedTargetKey.value
    if (!key || !index.value) return null
    return index.value.items.find(item => item.targetKey === key) ?? null
  })

  const detailArgs = computed(() => {
    if (!import.meta.client || !allowed.value || activeSection.value !== 'knowledge') {
      return 'skip' as const
    }
    const target = selectedTarget.value
    if (!target) return 'skip' as const
    const scopedVoidId = learningVoidId.value
    return {
      conceptId: target.conceptId,
      capabilityId: target.capabilityId,
      ...(scopedVoidId ? { learningVoidId: scopedVoidId } : {}),
    }
  })

  const detailQuery = import.meta.client
    ? useSkippableConvexQuery(api.learnV2HowYoureLearning.getConceptProofDetail, detailArgs)
    : { data: computed(() => null) }

  const rawDetail = computed(() => detailQuery.data.value)
  const detailDisabledByServer = computed(() => rawDetail.value?.status === 'disabled')
  const conceptDetail = computed<ConceptProofDetailV1 | null>(() => {
    const value = rawDetail.value
    if (!value || value.status !== 'ok') return null
    return value.targetKey === selectedTargetKey.value ? value : null
  })
  const detailLoading = computed(() =>
    Boolean(
      import.meta.client
      && allowed.value
      && activeSection.value === 'knowledge'
      && selectedTarget.value !== null
      && (rawDetail.value === null
        || (rawDetail.value.status === 'ok' && rawDetail.value.targetKey !== selectedTargetKey.value)),
    ),
  )

  const supportArgs = computed(() => {
    if (!import.meta.client || !allowed.value || activeSection.value !== 'support') {
      return 'skip' as const
    }
    const limit = toValue(options.limit)
    return {
      ...(limit !== undefined ? { limit } : {}),
    }
  })

  const supportQuery = import.meta.client
    ? useSkippableConvexQuery(api.learnV2HowYoureLearning.getSupportObservationsView, supportArgs)
    : { data: computed(() => null) }

  const rawSupport = computed(() => supportQuery.data.value)
  const supportDisabledByServer = computed(() => rawSupport.value?.status === 'disabled')
  const supportView = computed<SupportObservationsViewV1 | null>(() => {
    const value = rawSupport.value
    return value && value.status === 'ok' ? value : null
  })
  const supportLoading = computed(() =>
    Boolean(
      import.meta.client
      && allowed.value
      && activeSection.value === 'support'
      && rawSupport.value === null,
    ),
  )

  const preferencesArgs = computed(() => {
    if (!import.meta.client || !allowed.value || activeSection.value !== 'preferences') {
      return 'skip' as const
    }
    const scopedVoidId = learningVoidId.value
    const scopedThreadId = threadId.value
    return {
      ...(scopedVoidId ? { learningVoidId: scopedVoidId } : {}),
      ...(scopedThreadId ? { threadId: scopedThreadId } : {}),
    }
  })

  const preferencesQuery = import.meta.client
    ? useSkippableConvexQuery(api.learnV2HowYoureLearning.getPreferencesAndControlsView, preferencesArgs)
    : { data: computed(() => null) }

  const rawPreferences = computed(() => preferencesQuery.data.value)
  const preferencesDisabledByServer = computed(() => rawPreferences.value?.status === 'disabled')
  const preferencesView = computed<PreferencesAndControlsViewV1 | null>(() => {
    const value = rawPreferences.value
    return value && value.status === 'ok' ? value : null
  })
  const preferencesLoading = computed(() =>
    Boolean(
      import.meta.client
      && allowed.value
      && activeSection.value === 'preferences'
      && rawPreferences.value === null,
    ),
  )

  // Payload-fingerprinted idempotency keys cleared on commit, revision change, or scope switch.
  const openDisputeKeys = new Map<string, string>()
  const withdrawDisputeKeys = new Map<string, string>()
  const flagMappingKeys = new Map<string, string>()
  const preferenceKeys = new Map<string, string>()
  const clearKnowledgeKeys = new Map<string, string>()
  const clearSupportKeys = new Map<string, string>()
  const personalizationKeys = new Map<string, string>()
  const supportWithdrawDisputeKeys = new Map<string, string>()
  const mappingControlKeys = new Map<string, string>()

  function clearControlIdempotencyKeys() {
    preferenceKeys.clear()
    clearKnowledgeKeys.clear()
    clearSupportKeys.clear()
    personalizationKeys.clear()
    supportWithdrawDisputeKeys.clear()
    mappingControlKeys.clear()
  }

  watch(selectedTargetKey, (next, previous) => {
    if (next !== previous) {
      resetConceptActionStates()
      openDisputeKeys.clear()
      withdrawDisputeKeys.clear()
      flagMappingKeys.clear()
    }
  })

  watch(activeSection, (next, previous) => {
    if (next !== previous) {
      resetActionStates()
      openDisputeKeys.clear()
      withdrawDisputeKeys.clear()
      flagMappingKeys.clear()
      clearControlIdempotencyKeys()
    }
  })

  watch([learningVoidId, threadId], ([nextVoid, nextThread], [prevVoid, prevThread]) => {
    if (nextVoid !== prevVoid || nextThread !== prevThread) {
      resetActionStates()
      openDisputeKeys.clear()
      withdrawDisputeKeys.clear()
      flagMappingKeys.clear()
      clearControlIdempotencyKeys()
    }
  })

  watch(
    () => conceptDetail.value?.modelStateRevision ?? null,
    (next, previous) => {
      if (next !== previous) {
        openDisputeKeys.clear()
        withdrawDisputeKeys.clear()
      }
    },
  )

  watch(
    () => `${conceptDetail.value?.mapping.primaryMappingId ?? ''}:${conceptDetail.value?.mapping.primaryMappingRevision ?? ''}`,
    (next, previous) => {
      if (next !== previous) {
        flagMappingKeys.clear()
      }
    },
  )

  watch(
    () => supportView.value?.stateRevision ?? null,
    (next, previous) => {
      if (next !== previous) {
        clearSupportKeys.clear()
        supportWithdrawDisputeKeys.clear()
      }
    },
  )

  watch(
    () => preferencesView.value?.modelControlState.stateRevision ?? null,
    (next, previous) => {
      if (next !== previous) {
        clearKnowledgeKeys.clear()
        clearSupportKeys.clear()
        personalizationKeys.clear()
      }
    },
  )

  watch(
    () => (preferencesView.value?.preferences ?? []).map(p => `${p.key}:${p.ownerRevision}:${p.ownerState}`).join('|'),
    (next, previous) => {
      if (next !== previous) {
        preferenceKeys.clear()
      }
    },
  )

  watch(
    () => (preferencesView.value?.conceptMappings.items ?? []).map(m => `${m.mappingId}:${m.mappingRevision}:${m.state}`).join('|'),
    (next, previous) => {
      if (next !== previous) {
        mappingControlKeys.clear()
      }
    },
  )

  const requestFreshCheckMutation = import.meta.client
    ? useConvexMutation(api.learnV2HowYoureLearning.requestFreshConceptCheck)
    : { mutate: async () => null }
  const openDisputeMutation = import.meta.client
    ? useConvexMutation(api.learnV2LearnerModelControls.openEvidenceDispute)
    : { mutate: async () => null }
  const withdrawDisputeMutation = import.meta.client
    ? useConvexMutation(api.learnV2LearnerModelControls.withdrawEvidenceDispute)
    : { mutate: async () => null }
  const disputeMappingMutation = import.meta.client
    ? useConvexMutation(api.learnConcepts.disputeConceptMapping)
    : { mutate: async () => null }
  const approveMappingMutation = import.meta.client
    ? useConvexMutation(api.learnConcepts.approveConceptMapping)
    : { mutate: async () => null }
  const revokeMappingMutation = import.meta.client
    ? useConvexMutation(api.learnConcepts.revokeConceptMapping)
    : { mutate: async () => null }
  const setPreferenceMutation = import.meta.client
    ? useConvexMutation(api.learnV2LearnerModelControls.setPreference)
    : { mutate: async () => null }
  const disablePreferenceMutation = import.meta.client
    ? useConvexMutation(api.learnV2LearnerModelControls.disablePreference)
    : { mutate: async () => null }
  const clearPreferenceMutation = import.meta.client
    ? useConvexMutation(api.learnV2LearnerModelControls.clearPreference)
    : { mutate: async () => null }
  const clearKnowledgeMutation = import.meta.client
    ? useConvexMutation(api.learnV2LearnerModelControls.clearKnowledgeEstimates)
    : { mutate: async () => null }
  const clearSupportMutation = import.meta.client
    ? useConvexMutation(api.learnV2LearnerModelControls.clearSupportObservations)
    : { mutate: async () => null }
  const setPersonalizationMutation = import.meta.client
    ? useConvexMutation(api.learnV2LearnerModelControls.setPersonalizationEnabled)
    : { mutate: async () => null }

  async function requestFreshCheck(): Promise<FreshConceptCheckResultV1 | null> {
    const detail = conceptDetail.value
    if (!detail || freshCheckState.value.pending) return null
    const requestTargetKey = detail.targetKey
    const epoch = actionEpoch
    const isCurrent = () => selectedTargetKey.value === requestTargetKey && actionEpoch === epoch

    freshCheckState.value = { pending: true, error: null, result: null }
    try {
      const response = await requestFreshCheckMutation.mutate({
        conceptId: detail.concept.conceptId,
        capabilityId: detail.capability.capabilityId,
        ...(learningVoidId.value ? { learningVoidId: learningVoidId.value } : {}),
      })
      if (!isCurrent()) return null
      if (!response || response.status === 'disabled') {
        freshCheckState.value = {
          pending: false,
          error: 'Fresh concept checks are currently unavailable.',
          result: null,
        }
        return null
      }
      freshCheckState.value = { pending: false, error: null, result: response }
      return response
    }
    catch (cause) {
      if (!isCurrent()) return null
      freshCheckState.value = {
        pending: false,
        error: formatHowYoureLearningActionError(
          cause,
          'Could not check eligibility for a fresh check right now. Your mastery ladder is unchanged.',
        ),
        result: null,
      }
      return null
    }
  }

  async function openDispute(input: OpenConceptDisputeInput = {}): Promise<boolean> {
    const detail = conceptDetail.value
    if (!detail || disputeState.value.pending) return false

    const requestTargetKey = detail.targetKey
    const epoch = actionEpoch
    const isCurrent = () => selectedTargetKey.value === requestTargetKey && actionEpoch === epoch

    const fallbackSubmissionId = input.disputedSubmissionId
      ?? detail.proofComparison.laterWork?.submissionId
      ?? detail.proofComparison.coldWork?.submissionId
    const requestedKind = input.disputeKind ?? (fallbackSubmissionId ? 'result' : 'concept_target')
    const disputeKind = (requestedKind === 'result' || requestedKind === 'assistance') && !fallbackSubmissionId
      ? 'concept_target'
      : requestedKind
    const disputeLayer = input.disputeLayer ?? 'both'
    const reasonCode = input.reasonCode ?? `owner_dispute_${disputeKind}`
    const payloadFingerprint = JSON.stringify([
      requestTargetKey,
      disputeKind,
      disputeLayer,
      disputeKind !== 'concept_target' ? (fallbackSubmissionId ?? null) : null,
      reasonCode,
      detail.modelStateRevision,
    ])
    const idempotencyKey = openDisputeKeys.get(payloadFingerprint)
      ?? makeIdempotencyKey(`hyl-open-dispute-${detail.concept.conceptId}`)
    openDisputeKeys.set(payloadFingerprint, idempotencyKey)

    disputeState.value = { pending: true, error: null, result: null }
    try {
      const response = await openDisputeMutation.mutate({
        disputeKind,
        disputeLayer,
        conceptId: detail.concept.conceptId,
        capabilityId: detail.capability.capabilityId,
        ...(disputeKind !== 'concept_target' && fallbackSubmissionId
          ? { disputedSubmissionId: fallbackSubmissionId }
          : {}),
        expectedStateRevision: detail.modelStateRevision,
        reasonCode,
        idempotencyKey,
      })
      if (response && response.status === 'ok' && openDisputeKeys.get(payloadFingerprint) === idempotencyKey) {
        openDisputeKeys.delete(payloadFingerprint)
      }
      if (!isCurrent()) return false
      if (!response || response.status !== 'ok') {
        disputeState.value = {
          pending: false,
          error: 'Evidence disputes are currently unavailable.',
          result: null,
        }
        return false
      }
      disputeState.value = {
        pending: false,
        error: null,
        result: { disputeEventId: response.receipt.disputeEventId },
      }
      return true
    }
    catch (cause) {
      if (!isCurrent()) return false
      disputeState.value = {
        pending: false,
        error: formatHowYoureLearningActionError(
          cause,
          'Could not record this dispute right now. Please try again.',
        ),
        result: null,
      }
      return false
    }
  }

  async function withdrawDispute(
    disputeEventId: Id<'learnLearnerModelEvents'>,
  ): Promise<boolean> {
    const detail = conceptDetail.value
    if (!detail || withdrawDisputeState.value.pending) return false

    const requestTargetKey = detail.targetKey
    const epoch = actionEpoch
    const isCurrent = () => selectedTargetKey.value === requestTargetKey && actionEpoch === epoch

    const keySlot = JSON.stringify([String(disputeEventId), detail.modelStateRevision])
    const idempotencyKey = withdrawDisputeKeys.get(keySlot)
      ?? makeIdempotencyKey(`hyl-withdraw-dispute-${String(disputeEventId)}`)
    withdrawDisputeKeys.set(keySlot, idempotencyKey)

    withdrawDisputeState.value = { pending: true, error: null, result: null }
    try {
      const response = await withdrawDisputeMutation.mutate({
        disputeEventId,
        expectedStateRevision: detail.modelStateRevision,
        reasonCode: 'owner_dispute_withdrawn',
        idempotencyKey,
      })
      if (response && response.status === 'ok' && withdrawDisputeKeys.get(keySlot) === idempotencyKey) {
        withdrawDisputeKeys.delete(keySlot)
      }
      if (!isCurrent()) return false
      if (!response || response.status !== 'ok') {
        withdrawDisputeState.value = {
          pending: false,
          error: 'Withdrawing disputes is currently unavailable.',
          result: null,
        }
        return false
      }
      withdrawDisputeState.value = {
        pending: false,
        error: null,
        result: { withdrawnDisputeEventId: response.receipt.withdrawnDisputeEventId },
      }
      return true
    }
    catch (cause) {
      if (!isCurrent()) return false
      withdrawDisputeState.value = {
        pending: false,
        error: formatHowYoureLearningActionError(
          cause,
          'Could not withdraw this dispute right now. Please try again.',
        ),
        result: null,
      }
      return false
    }
  }

  async function flagConceptMapping(reasonCode = 'owner_mapping_review_requested'): Promise<boolean> {
    const detail = conceptDetail.value
    if (!detail || flagMappingState.value.pending) return false
    const mappingId = detail.mapping.primaryMappingId
    const expectedMappingRevision = detail.mapping.primaryMappingRevision
    if (!mappingId || expectedMappingRevision === null) {
      flagMappingState.value = {
        pending: false,
        error: 'There is no active concept mapping link to flag for this concept.',
        result: null,
      }
      return false
    }

    const requestTargetKey = detail.targetKey
    const epoch = actionEpoch
    const isCurrent = () => selectedTargetKey.value === requestTargetKey && actionEpoch === epoch

    const payloadFingerprint = JSON.stringify([mappingId, expectedMappingRevision, reasonCode])
    const idempotencyKey = flagMappingKeys.get(payloadFingerprint)
      ?? makeIdempotencyKey(`hyl-flag-mapping-${mappingId}`)
    flagMappingKeys.set(payloadFingerprint, idempotencyKey)

    flagMappingState.value = { pending: true, error: null, result: null }
    try {
      const response = await disputeMappingMutation.mutate({
        mappingId,
        expectedMappingRevision,
        reasonCode,
        idempotencyKey,
      })
      if (response && response.status === 'ok' && flagMappingKeys.get(payloadFingerprint) === idempotencyKey) {
        flagMappingKeys.delete(payloadFingerprint)
      }
      if (!isCurrent()) return false
      if (!response || response.status !== 'ok') {
        flagMappingState.value = {
          pending: false,
          error: 'Concept mapping controls are currently unavailable.',
          result: null,
        }
        return false
      }
      flagMappingState.value = {
        pending: false,
        error: null,
        result: { mappingId: response.receipt.mappingId },
      }
      return true
    }
    catch (cause) {
      if (!isCurrent()) return false
      flagMappingState.value = {
        pending: false,
        error: formatHowYoureLearningActionError(
          cause,
          'Could not flag this concept mapping right now. Please try again.',
        ),
        result: null,
      }
      return false
    }
  }

  async function setPreference(input: SetPreferenceActionInput): Promise<boolean> {
    const view = preferencesView.value
    if (!view || preferenceStates.value[input.key].pending) return false

    const entry = view.preferences.find(item => item.key === input.key)
    const expectedRevision = entry?.ownerRevision ?? 0
    const reasonCode = input.reasonCode ?? 'owner_preference_set'
    const epoch = controlActionEpoch
    const isCurrent = () => controlActionEpoch === epoch

    const valuePayload = input.key === 'pace'
      ? { paceValue: input.paceValue }
      : input.key === 'example_interests'
        ? { exampleInterests: [...input.exampleInterests] }
        : { cataloguePreferenceId: input.cataloguePreferenceId }

    const fingerprint = JSON.stringify(['set', input.key, valuePayload, expectedRevision, reasonCode])
    const idempotencyKey = preferenceKeys.get(fingerprint)
      ?? makeIdempotencyKey(`hyl-pref-set-${input.key}`)
    preferenceKeys.set(fingerprint, idempotencyKey)

    setPreferenceState(input.key, { pending: true, error: null, result: null })
    try {
      const response = await setPreferenceMutation.mutate({
        key: input.key,
        ...valuePayload,
        expectedRevision,
        reasonCode,
        idempotencyKey,
      })
      if (response && response.status === 'ok' && preferenceKeys.get(fingerprint) === idempotencyKey) {
        preferenceKeys.delete(fingerprint)
      }
      if (!isCurrent()) return false
      if (!response || response.status !== 'ok') {
        setPreferenceState(input.key, {
          pending: false,
          error: 'Preference controls are currently unavailable.',
          result: null,
        })
        return false
      }
      setPreferenceState(input.key, {
        pending: false,
        error: null,
        result: {
          key: input.key,
          operation: 'set',
          state: 'active',
          preferenceRevision: response.receipt.preferenceRevision,
          summaryValue: input.key === 'pace'
            ? input.paceValue
            : input.key === 'example_interests'
              ? input.exampleInterests.join(', ')
              : input.cataloguePreferenceId,
        },
      })
      return true
    }
    catch (cause) {
      if (!isCurrent()) return false
      setPreferenceState(input.key, {
        pending: false,
        error: formatHowYoureLearningActionError(
          cause,
          'Could not save this preference right now. Please try again.',
        ),
        result: null,
      })
      return false
    }
  }

  async function disablePreference(
    key: LearnExplicitPreferenceKey,
    reasonCode = 'owner_preference_disabled',
  ): Promise<boolean> {
    const view = preferencesView.value
    if (!view || preferenceStates.value[key].pending) return false

    const entry = view.preferences.find(item => item.key === key)
    if (!entry || entry.ownerRevision < 1) {
      setPreferenceState(key, {
        pending: false,
        error: 'There is no saved preference value to disable.',
        result: null,
      })
      return false
    }

    const expectedRevision = entry.ownerRevision
    const epoch = controlActionEpoch
    const isCurrent = () => controlActionEpoch === epoch

    const fingerprint = JSON.stringify(['disable', key, expectedRevision, reasonCode])
    const idempotencyKey = preferenceKeys.get(fingerprint)
      ?? makeIdempotencyKey(`hyl-pref-disable-${key}`)
    preferenceKeys.set(fingerprint, idempotencyKey)

    setPreferenceState(key, { pending: true, error: null, result: null })
    try {
      const response = await disablePreferenceMutation.mutate({
        key,
        expectedRevision,
        reasonCode,
        idempotencyKey,
      })
      if (response && response.status === 'ok' && preferenceKeys.get(fingerprint) === idempotencyKey) {
        preferenceKeys.delete(fingerprint)
      }
      if (!isCurrent()) return false
      if (!response || response.status !== 'ok') {
        setPreferenceState(key, {
          pending: false,
          error: 'Preference controls are currently unavailable.',
          result: null,
        })
        return false
      }
      setPreferenceState(key, {
        pending: false,
        error: null,
        result: {
          key,
          operation: 'disable',
          state: 'disabled',
          preferenceRevision: response.receipt.preferenceRevision,
        },
      })
      return true
    }
    catch (cause) {
      if (!isCurrent()) return false
      setPreferenceState(key, {
        pending: false,
        error: formatHowYoureLearningActionError(
          cause,
          'Could not disable this preference right now. Please try again.',
        ),
        result: null,
      })
      return false
    }
  }

  async function clearPreference(
    key: LearnExplicitPreferenceKey,
    reasonCode = 'owner_preference_cleared',
  ): Promise<boolean> {
    const view = preferencesView.value
    if (!view || preferenceStates.value[key].pending) return false

    const entry = view.preferences.find(item => item.key === key)
    if (!entry || entry.ownerRevision < 1) {
      setPreferenceState(key, {
        pending: false,
        error: 'There is no saved preference value to clear.',
        result: null,
      })
      return false
    }

    const expectedRevision = entry.ownerRevision
    const epoch = controlActionEpoch
    const isCurrent = () => controlActionEpoch === epoch

    const fingerprint = JSON.stringify(['clear', key, expectedRevision, reasonCode])
    const idempotencyKey = preferenceKeys.get(fingerprint)
      ?? makeIdempotencyKey(`hyl-pref-clear-${key}`)
    preferenceKeys.set(fingerprint, idempotencyKey)

    setPreferenceState(key, { pending: true, error: null, result: null })
    try {
      const response = await clearPreferenceMutation.mutate({
        key,
        expectedRevision,
        reasonCode,
        idempotencyKey,
      })
      if (response && response.status === 'ok' && preferenceKeys.get(fingerprint) === idempotencyKey) {
        preferenceKeys.delete(fingerprint)
      }
      if (!isCurrent()) return false
      if (!response || response.status !== 'ok') {
        setPreferenceState(key, {
          pending: false,
          error: 'Preference controls are currently unavailable.',
          result: null,
        })
        return false
      }
      setPreferenceState(key, {
        pending: false,
        error: null,
        result: {
          key,
          operation: 'clear',
          state: 'cleared',
          preferenceRevision: response.receipt.preferenceRevision,
        },
      })
      return true
    }
    catch (cause) {
      if (!isCurrent()) return false
      setPreferenceState(key, {
        pending: false,
        error: formatHowYoureLearningActionError(
          cause,
          'Could not clear this preference right now. Please try again.',
        ),
        result: null,
      })
      return false
    }
  }

  async function clearKnowledgeEstimates(reasonCode = 'owner_knowledge_reset'): Promise<boolean> {
    const view = preferencesView.value
    if (!view || clearKnowledgeState.value.pending) return false

    const expectedStateRevision = view.modelControlState.stateRevision
    const epoch = controlActionEpoch
    const isCurrent = () => controlActionEpoch === epoch

    const fingerprint = JSON.stringify([expectedStateRevision, reasonCode])
    const idempotencyKey = clearKnowledgeKeys.get(fingerprint)
      ?? makeIdempotencyKey('hyl-clear-knowledge')
    clearKnowledgeKeys.set(fingerprint, idempotencyKey)

    clearKnowledgeState.value = { pending: true, error: null, result: null }
    try {
      const response = await clearKnowledgeMutation.mutate({
        expectedStateRevision,
        reasonCode,
        idempotencyKey,
      })
      if (response && response.status === 'ok' && clearKnowledgeKeys.get(fingerprint) === idempotencyKey) {
        clearKnowledgeKeys.delete(fingerprint)
      }
      if (!isCurrent()) return false
      if (!response || response.status !== 'ok') {
        clearKnowledgeState.value = {
          pending: false,
          error: 'Clearing Knowledge estimates is currently unavailable.',
          result: null,
        }
        return false
      }
      clearKnowledgeState.value = {
        pending: false,
        error: null,
        result: { knowledgeResetEpoch: response.receipt.knowledgeResetEpoch },
      }
      return true
    }
    catch (cause) {
      if (!isCurrent()) return false
      clearKnowledgeState.value = {
        pending: false,
        error: formatHowYoureLearningActionError(
          cause,
          'Could not clear Knowledge estimates right now. Please try again.',
        ),
        result: null,
      }
      return false
    }
  }

  async function clearSupportObservations(reasonCode = 'owner_support_reset'): Promise<boolean> {
    const expectedStateRevision = supportView.value?.stateRevision
      ?? preferencesView.value?.modelControlState.stateRevision
    if (expectedStateRevision === undefined || clearSupportState.value.pending) return false

    const epoch = controlActionEpoch
    const isCurrent = () => controlActionEpoch === epoch

    const fingerprint = JSON.stringify([expectedStateRevision, reasonCode])
    const idempotencyKey = clearSupportKeys.get(fingerprint)
      ?? makeIdempotencyKey('hyl-clear-support')
    clearSupportKeys.set(fingerprint, idempotencyKey)

    clearSupportState.value = { pending: true, error: null, result: null }
    try {
      const response = await clearSupportMutation.mutate({
        expectedStateRevision,
        reasonCode,
        idempotencyKey,
      })
      if (response && response.status === 'ok' && clearSupportKeys.get(fingerprint) === idempotencyKey) {
        clearSupportKeys.delete(fingerprint)
      }
      if (!isCurrent()) return false
      if (!response || response.status !== 'ok') {
        clearSupportState.value = {
          pending: false,
          error: 'Clearing Support observations is currently unavailable.',
          result: null,
        }
        return false
      }
      clearSupportState.value = {
        pending: false,
        error: null,
        result: { supportResetEpoch: response.receipt.supportResetEpoch },
      }
      return true
    }
    catch (cause) {
      if (!isCurrent()) return false
      clearSupportState.value = {
        pending: false,
        error: formatHowYoureLearningActionError(
          cause,
          'Could not clear Support observations right now. Please try again.',
        ),
        result: null,
      }
      return false
    }
  }

  async function setPersonalizationEnabled(
    nextEnabled: boolean,
    reasonCode?: string,
  ): Promise<boolean> {
    const view = preferencesView.value
    if (!view || personalizationState.value.pending) return false

    const expectedStateRevision = view.modelControlState.stateRevision
    const resolvedReason = reasonCode ?? (nextEnabled ? 'owner_model_reenabled' : 'owner_model_disabled')
    const epoch = controlActionEpoch
    const isCurrent = () => controlActionEpoch === epoch

    const fingerprint = JSON.stringify([nextEnabled, expectedStateRevision, resolvedReason])
    const idempotencyKey = personalizationKeys.get(fingerprint)
      ?? makeIdempotencyKey(`hyl-personalization-${nextEnabled ? 'on' : 'off'}`)
    personalizationKeys.set(fingerprint, idempotencyKey)

    personalizationState.value = { pending: true, error: null, result: null }
    try {
      const response = await setPersonalizationMutation.mutate({
        enabled: nextEnabled,
        expectedStateRevision,
        reasonCode: resolvedReason,
        idempotencyKey,
      })
      if (response && response.status === 'ok' && personalizationKeys.get(fingerprint) === idempotencyKey) {
        personalizationKeys.delete(fingerprint)
      }
      if (!isCurrent()) return false
      if (!response || response.status !== 'ok') {
        personalizationState.value = {
          pending: false,
          error: 'Personalization controls are currently unavailable.',
          result: null,
        }
        return false
      }
      personalizationState.value = {
        pending: false,
        error: null,
        result: {
          enabled: response.receipt.enabled,
          useEpoch: response.receipt.useEpoch,
        },
      }
      return true
    }
    catch (cause) {
      if (!isCurrent()) return false
      personalizationState.value = {
        pending: false,
        error: formatHowYoureLearningActionError(
          cause,
          nextEnabled
            ? 'Could not resume personalization right now. Please try again.'
            : 'Could not pause personalization right now. Please try again.',
        ),
        result: null,
      }
      return false
    }
  }

  async function withdrawSupportDispute(
    disputeEventId: Id<'learnLearnerModelEvents'>,
  ): Promise<boolean> {
    const view = supportView.value
    if (!view || supportWithdrawDisputeState.value.pending) return false

    const epoch = controlActionEpoch
    const isCurrent = () => controlActionEpoch === epoch

    const keySlot = JSON.stringify([String(disputeEventId), view.stateRevision])
    const idempotencyKey = supportWithdrawDisputeKeys.get(keySlot)
      ?? makeIdempotencyKey(`hyl-support-withdraw-${String(disputeEventId)}`)
    supportWithdrawDisputeKeys.set(keySlot, idempotencyKey)

    supportWithdrawDisputeState.value = { pending: true, error: null, result: null }
    try {
      const response = await withdrawDisputeMutation.mutate({
        disputeEventId,
        expectedStateRevision: view.stateRevision,
        reasonCode: 'owner_dispute_withdrawn',
        idempotencyKey,
      })
      if (response && response.status === 'ok' && supportWithdrawDisputeKeys.get(keySlot) === idempotencyKey) {
        supportWithdrawDisputeKeys.delete(keySlot)
      }
      if (!isCurrent()) return false
      if (!response || response.status !== 'ok') {
        supportWithdrawDisputeState.value = {
          pending: false,
          error: 'Withdrawing disputes is currently unavailable.',
          result: null,
        }
        return false
      }
      supportWithdrawDisputeState.value = {
        pending: false,
        error: null,
        result: { withdrawnDisputeEventId: response.receipt.withdrawnDisputeEventId },
      }
      return true
    }
    catch (cause) {
      if (!isCurrent()) return false
      supportWithdrawDisputeState.value = {
        pending: false,
        error: formatHowYoureLearningActionError(
          cause,
          'Could not withdraw this dispute right now. Please try again.',
        ),
        result: null,
      }
      return false
    }
  }

  async function approveConceptMapping(
    mapping: ConceptMappingControlSummaryV1,
    approveOptions: { equivalenceBasis?: string, reasonCode?: string } = {},
  ): Promise<boolean> {
    if (mappingControlState.value.pending) return false

    const epoch = controlActionEpoch
    const isCurrent = () => controlActionEpoch === epoch
    const reasonCode = approveOptions.reasonCode ?? 'learner_approved'
    const equivalenceBasis = approveOptions.equivalenceBasis
      ?? (mapping.relation === 'exact'
        ? 'Learner confirmed exact concept-to-objective association in How you\'re learning'
        : undefined)

    const fingerprint = JSON.stringify([
      'approve',
      mapping.mappingId,
      mapping.mappingRevision,
      equivalenceBasis ?? null,
      reasonCode,
    ])
    const idempotencyKey = mappingControlKeys.get(fingerprint)
      ?? makeIdempotencyKey(`hyl-approve-mapping-${mapping.mappingId}`)
    mappingControlKeys.set(fingerprint, idempotencyKey)

    mappingControlState.value = { pending: true, error: null, result: null }
    try {
      const response = await approveMappingMutation.mutate({
        mappingId: mapping.mappingId,
        expectedMappingRevision: mapping.mappingRevision,
        ...(equivalenceBasis !== undefined ? { equivalenceBasis } : {}),
        reasonCode,
        idempotencyKey,
      })
      if (response && response.status === 'ok' && mappingControlKeys.get(fingerprint) === idempotencyKey) {
        mappingControlKeys.delete(fingerprint)
      }
      if (!isCurrent()) return false
      if (!response || response.status !== 'ok') {
        mappingControlState.value = {
          pending: false,
          error: 'Concept mapping controls are currently unavailable.',
          result: null,
        }
        return false
      }
      mappingControlState.value = {
        pending: false,
        error: null,
        result: {
          mappingId: response.receipt.mappingId,
          action: 'approve',
          nextState: response.receipt.state,
        },
      }
      return true
    }
    catch (cause) {
      if (!isCurrent()) return false
      mappingControlState.value = {
        pending: false,
        error: formatHowYoureLearningActionError(
          cause,
          'Could not confirm this concept association right now. Please try again.',
        ),
        result: null,
      }
      return false
    }
  }

  async function disputeConceptMappingById(
    mapping: ConceptMappingControlSummaryV1,
    reasonCode = 'owner_mapping_review_requested',
  ): Promise<boolean> {
    if (mappingControlState.value.pending) return false

    const epoch = controlActionEpoch
    const isCurrent = () => controlActionEpoch === epoch

    const fingerprint = JSON.stringify(['dispute', mapping.mappingId, mapping.mappingRevision, reasonCode])
    const idempotencyKey = mappingControlKeys.get(fingerprint)
      ?? makeIdempotencyKey(`hyl-dispute-mapping-${mapping.mappingId}`)
    mappingControlKeys.set(fingerprint, idempotencyKey)

    mappingControlState.value = { pending: true, error: null, result: null }
    try {
      const response = await disputeMappingMutation.mutate({
        mappingId: mapping.mappingId,
        expectedMappingRevision: mapping.mappingRevision,
        reasonCode,
        idempotencyKey,
      })
      if (response && response.status === 'ok' && mappingControlKeys.get(fingerprint) === idempotencyKey) {
        mappingControlKeys.delete(fingerprint)
      }
      if (!isCurrent()) return false
      if (!response || response.status !== 'ok') {
        mappingControlState.value = {
          pending: false,
          error: 'Concept mapping controls are currently unavailable.',
          result: null,
        }
        return false
      }
      mappingControlState.value = {
        pending: false,
        error: null,
        result: {
          mappingId: response.receipt.mappingId,
          action: 'dispute',
          nextState: response.receipt.state,
        },
      }
      return true
    }
    catch (cause) {
      if (!isCurrent()) return false
      mappingControlState.value = {
        pending: false,
        error: formatHowYoureLearningActionError(
          cause,
          'Could not flag this concept association right now. Please try again.',
        ),
        result: null,
      }
      return false
    }
  }

  async function revokeConceptMappingById(
    mapping: ConceptMappingControlSummaryV1,
    reasonCode = 'learner_revoked',
  ): Promise<boolean> {
    if (mappingControlState.value.pending) return false

    const epoch = controlActionEpoch
    const isCurrent = () => controlActionEpoch === epoch

    const fingerprint = JSON.stringify(['revoke', mapping.mappingId, mapping.mappingRevision, reasonCode])
    const idempotencyKey = mappingControlKeys.get(fingerprint)
      ?? makeIdempotencyKey(`hyl-revoke-mapping-${mapping.mappingId}`)
    mappingControlKeys.set(fingerprint, idempotencyKey)

    mappingControlState.value = { pending: true, error: null, result: null }
    try {
      const response = await revokeMappingMutation.mutate({
        mappingId: mapping.mappingId,
        expectedMappingRevision: mapping.mappingRevision,
        reasonCode,
        idempotencyKey,
      })
      if (response && response.status === 'ok' && mappingControlKeys.get(fingerprint) === idempotencyKey) {
        mappingControlKeys.delete(fingerprint)
      }
      if (!isCurrent()) return false
      if (!response || response.status !== 'ok') {
        mappingControlState.value = {
          pending: false,
          error: 'Concept mapping controls are currently unavailable.',
          result: null,
        }
        return false
      }
      mappingControlState.value = {
        pending: false,
        error: null,
        result: {
          mappingId: response.receipt.mappingId,
          action: 'revoke',
          nextState: response.receipt.state,
        },
      }
      return true
    }
    catch (cause) {
      if (!isCurrent()) return false
      mappingControlState.value = {
        pending: false,
        error: formatHowYoureLearningActionError(
          cause,
          'Could not revoke this concept association right now. Please try again.',
        ),
        result: null,
      }
      return false
    }
  }

  return {
    enabled,
    allowed,
    checkingAccess,
    learningVoidId,
    threadId,
    activeSection,
    selectSection,
    selectedTarget,
    selectedTargetKey,
    selectedIndexItem,
    selectConcept,
    index,
    indexDisabledByServer,
    indexLoading,
    conceptDetail,
    detailDisabledByServer,
    detailLoading,
    supportView,
    supportDisabledByServer,
    supportLoading,
    preferencesView,
    preferencesDisabledByServer,
    preferencesLoading,
    modelEnabled: computed(() =>
      preferencesView.value?.modelControlState.enabled
      ?? supportView.value?.modelEnabled
      ?? index.value?.modelEnabled
      ?? true,
    ),
    hasOpenDisputes: computed(() => index.value?.hasOpenDisputes ?? false),
    asOfUtcMs: computed(() =>
      conceptDetail.value?.asOfUtcMs
      ?? supportView.value?.asOfUtcMs
      ?? preferencesView.value?.asOfUtcMs
      ?? index.value?.asOfUtcMs
      ?? null,
    ),
    freshCheckState,
    disputeState,
    withdrawDisputeState,
    flagMappingState,
    clearSupportState,
    supportWithdrawDisputeState,
    clearKnowledgeState,
    personalizationState,
    preferenceStates,
    mappingControlState,
    clearActionState,
    clearPreferenceActionState,
    resetActionStates,
    requestFreshCheck,
    openDispute,
    withdrawDispute,
    flagConceptMapping,
    setPreference,
    disablePreference,
    clearPreference,
    clearKnowledgeEstimates,
    clearSupportObservations,
    setPersonalizationEnabled,
    withdrawSupportDispute,
    approveConceptMapping,
    disputeConceptMappingById,
    revokeConceptMappingById,
  }
}
