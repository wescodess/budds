import { computed, ref, toValue, watch, type ComputedRef, type MaybeRefOrGetter, type Ref } from 'vue'
import { api } from '#convex/api'
import type { Id } from '~~/convex/_generated/dataModel'
import type {
  ConceptProofDetailV1,
  FreshConceptCheckResultV1,
  HowYoureLearningIndexItemV1,
  HowYoureLearningIndexResponseV1,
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

export type OpenConceptDisputeInput = {
  disputeKind?: 'result' | 'assistance' | 'concept_target'
  disputeLayer?: 'knowledge' | 'support' | 'both'
  disputedSubmissionId?: Id<'learnResponses'>
  reasonCode?: string
}

export type HowYoureLearningActionState<TResult = unknown> = {
  pending: boolean
  error: string | null
  result: TResult | null
}

export type UseHowYoureLearningOptions = {
  learningVoidId?: MaybeRefOrGetter<Id<'learningVoids'> | undefined>
  limit?: MaybeRefOrGetter<number | undefined>
  initialSection?: HowYoureLearningSection
}

export type UseHowYoureLearningReturn = {
  enabled: ComputedRef<boolean>
  allowed: ComputedRef<boolean>
  checkingAccess: ComputedRef<boolean>
  learningVoidId: ComputedRef<Id<'learningVoids'> | undefined>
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
  modelEnabled: ComputedRef<boolean>
  hasOpenDisputes: ComputedRef<boolean>
  asOfUtcMs: ComputedRef<number | null>
  freshCheckState: Ref<HowYoureLearningActionState<FreshConceptCheckResultV1>>
  disputeState: Ref<HowYoureLearningActionState<{ disputeEventId: Id<'learnLearnerModelEvents'> }>>
  withdrawDisputeState: Ref<HowYoureLearningActionState<{ withdrawnDisputeEventId: Id<'learnLearnerModelEvents'> }>>
  flagMappingState: Ref<HowYoureLearningActionState<{ mappingId: Id<'learnConceptMappings'> }>>
  resetActionStates: () => void
  requestFreshCheck: () => Promise<FreshConceptCheckResultV1 | null>
  openDispute: (input?: OpenConceptDisputeInput) => Promise<boolean>
  withdrawDispute: (disputeEventId: Id<'learnLearnerModelEvents'>) => Promise<boolean>
  flagConceptMapping: (reasonCode?: string) => Promise<boolean>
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
  const activeSection = ref<HowYoureLearningSection>(options.initialSection ?? 'knowledge')
  const selectedTarget = ref<HowYoureLearningSelectedTarget | null>(null)

  const freshCheckState = ref<HowYoureLearningActionState<FreshConceptCheckResultV1>>({
    pending: false,
    error: null,
    result: null,
  })
  const disputeState = ref<HowYoureLearningActionState<{ disputeEventId: Id<'learnLearnerModelEvents'> }>>({
    pending: false,
    error: null,
    result: null,
  })
  const withdrawDisputeState = ref<HowYoureLearningActionState<{ withdrawnDisputeEventId: Id<'learnLearnerModelEvents'> }>>({
    pending: false,
    error: null,
    result: null,
  })
  const flagMappingState = ref<HowYoureLearningActionState<{ mappingId: Id<'learnConceptMappings'> }>>({
    pending: false,
    error: null,
    result: null,
  })

  function resetActionStates() {
    freshCheckState.value = { pending: false, error: null, result: null }
    disputeState.value = { pending: false, error: null, result: null }
    withdrawDisputeState.value = { pending: false, error: null, result: null }
    flagMappingState.value = { pending: false, error: null, result: null }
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
      modelEnabled: computed(() => true),
      hasOpenDisputes: computed(() => false),
      asOfUtcMs: computed(() => null),
      freshCheckState,
      disputeState,
      withdrawDisputeState,
      flagMappingState,
      resetActionStates,
      requestFreshCheck: async () => null,
      openDispute: async () => false,
      withdrawDispute: async () => false,
      flagConceptMapping: async () => false,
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
    return value && value.status === 'ok' ? value : null
  })
  const detailLoading = computed(() =>
    Boolean(
      import.meta.client
      && allowed.value
      && activeSection.value === 'knowledge'
      && selectedTarget.value !== null
      && rawDetail.value === null,
    ),
  )

  // Clear per-concept inline feedback & pending idempotency keys when switching concepts.
  const openDisputeKey = ref<string | null>(null)
  const withdrawDisputeKeys = new Map<string, string>()
  const flagMappingKey = ref<string | null>(null)

  watch(selectedTargetKey, (next, previous) => {
    if (next !== previous) {
      resetActionStates()
      openDisputeKey.value = null
      withdrawDisputeKeys.clear()
      flagMappingKey.value = null
    }
  })

  watch(
    () => conceptDetail.value?.modelStateRevision ?? null,
    (next, previous) => {
      if (next !== previous) {
        openDisputeKey.value = null
        withdrawDisputeKeys.clear()
      }
    },
  )

  watch(
    () => `${conceptDetail.value?.mapping.primaryMappingId ?? ''}:${conceptDetail.value?.mapping.primaryMappingRevision ?? ''}`,
    (next, previous) => {
      if (next !== previous) {
        flagMappingKey.value = null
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

  async function requestFreshCheck(): Promise<FreshConceptCheckResultV1 | null> {
    const detail = conceptDetail.value
    if (!detail || freshCheckState.value.pending) return null
    freshCheckState.value = { pending: true, error: null, result: null }
    try {
      const response = await requestFreshCheckMutation.mutate({
        conceptId: detail.concept.conceptId,
        capabilityId: detail.capability.capabilityId,
        ...(learningVoidId.value ? { learningVoidId: learningVoidId.value } : {}),
      })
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

    const fallbackSubmissionId = input.disputedSubmissionId
      ?? detail.proofComparison.laterWork?.submissionId
      ?? detail.proofComparison.coldWork?.submissionId
    const requestedKind = input.disputeKind ?? (fallbackSubmissionId ? 'result' : 'concept_target')
    const disputeKind = (requestedKind === 'result' || requestedKind === 'assistance') && !fallbackSubmissionId
      ? 'concept_target'
      : requestedKind
    const disputeLayer = input.disputeLayer ?? 'both'
    const idempotencyKey = openDisputeKey.value ?? makeIdempotencyKey(`hyl-open-dispute-${detail.concept.conceptId}`)
    openDisputeKey.value = idempotencyKey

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
        reasonCode: input.reasonCode ?? `owner_dispute_${disputeKind}`,
        idempotencyKey,
      })
      if (!response || response.status !== 'ok') {
        disputeState.value = {
          pending: false,
          error: 'Evidence disputes are currently unavailable.',
          result: null,
        }
        return false
      }
      openDisputeKey.value = null
      disputeState.value = {
        pending: false,
        error: null,
        result: { disputeEventId: response.receipt.disputeEventId },
      }
      return true
    }
    catch (cause) {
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

    const keySlot = String(disputeEventId)
    const idempotencyKey = withdrawDisputeKeys.get(keySlot)
      ?? makeIdempotencyKey(`hyl-withdraw-dispute-${keySlot}`)
    withdrawDisputeKeys.set(keySlot, idempotencyKey)

    withdrawDisputeState.value = { pending: true, error: null, result: null }
    try {
      const response = await withdrawDisputeMutation.mutate({
        disputeEventId,
        expectedStateRevision: detail.modelStateRevision,
        reasonCode: 'owner_dispute_withdrawn',
        idempotencyKey,
      })
      if (!response || response.status !== 'ok') {
        withdrawDisputeState.value = {
          pending: false,
          error: 'Withdrawing disputes is currently unavailable.',
          result: null,
        }
        return false
      }
      withdrawDisputeKeys.delete(keySlot)
      withdrawDisputeState.value = {
        pending: false,
        error: null,
        result: { withdrawnDisputeEventId: response.receipt.withdrawnDisputeEventId },
      }
      return true
    }
    catch (cause) {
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

    const idempotencyKey = flagMappingKey.value ?? makeIdempotencyKey(`hyl-flag-mapping-${mappingId}`)
    flagMappingKey.value = idempotencyKey

    flagMappingState.value = { pending: true, error: null, result: null }
    try {
      const response = await disputeMappingMutation.mutate({
        mappingId,
        expectedMappingRevision,
        reasonCode,
        idempotencyKey,
      })
      if (!response || response.status !== 'ok') {
        flagMappingState.value = {
          pending: false,
          error: 'Concept mapping controls are currently unavailable.',
          result: null,
        }
        return false
      }
      flagMappingKey.value = null
      flagMappingState.value = {
        pending: false,
        error: null,
        result: { mappingId: response.receipt.mappingId },
      }
      return true
    }
    catch (cause) {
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

  return {
    enabled,
    allowed,
    checkingAccess,
    learningVoidId,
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
    modelEnabled: computed(() => index.value?.modelEnabled ?? true),
    hasOpenDisputes: computed(() => index.value?.hasOpenDisputes ?? false),
    asOfUtcMs: computed(() => conceptDetail.value?.asOfUtcMs ?? index.value?.asOfUtcMs ?? null),
    freshCheckState,
    disputeState,
    withdrawDisputeState,
    flagMappingState,
    resetActionStates,
    requestFreshCheck,
    openDispute,
    withdrawDispute,
    flagConceptMapping,
  }
}
