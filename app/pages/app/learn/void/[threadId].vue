<script setup lang="ts">
import { useTeachingQuery } from '~/composables/useTeachingQuery'
import { useTreatmentTeachingQuery } from '~/composables/useTreatmentTeachingQuery'
import { useLearnDeepLinkQuery } from '~/composables/useLearnDeepLinkQuery'
import { isInvalidLearnDeepLinkParam, resolveLearnDeepLinkState } from '~/utils/learn-deep-link-recovery'
import { readTeachingContract, teachingQueryPayload } from '~/utils/learn-v2-teaching-router'

import { CircleAlert } from '@lucide/vue'
import { api } from '#convex/api'
import { LEARN_ADAPTIVE_SURFACE } from '~/utils/learn-adaptive-surface'
import { learnVoidRoute } from '~/utils/learn-void-routes'
import type { CanvasCheckCitationRequest } from '~/composables/useCanvasCheck'
import { canvasCheckBinding, canvasCheckEndpoints } from '~/utils/learn-canvas-check'
import { LEARN_MEASUREMENT_CAPABILITIES } from '#shared/learn-v2-measurement-storage-manifest'

const route = useRoute()
const router = useRouter()
const threadId = computed(() => String(route.params.threadId ?? ''))
const invalidThreadId = computed(() => isInvalidLearnDeepLinkParam(threadId.value))
const checkReference = computed(() => LEARN_MEASUREMENT_CAPABILITIES.responses && typeof route.query.check === 'string' && route.query.check ? route.query.check : null)
const { allowed, checkingAccess, fallbackRoute, treatmentContract } = useLearnAdaptiveAccess()
const treatment = computed(() => readTeachingContract(treatmentContract))
const ordinaryThreadAllowed = computed(() => allowed.value && !checkingAccess.value && !treatment.value && !invalidThreadId.value)
const treatmentThreadAllowed = computed(() => allowed.value && !checkingAccess.value && !!treatment.value && !invalidThreadId.value)
const ordinaryThreadQuery = import.meta.client
  ? useLearnDeepLinkQuery(api.learnAdaptive.getThread, computed(() => ({ threadId: threadId.value as never })), { enabled: ordinaryThreadAllowed })
  : { data: ref(null), pending: ref(false), error: ref<Error | null>(null), status: ref<'idle'>('idle'), refresh: async () => {} }
const treatmentThreadQuery = import.meta.client
  ? useTreatmentTeachingQuery(api.learnV2Teaching.getThread, computed(() => ({ contract: treatment.value ?? 'learn-v2.teaching.v1' as const, threadId: threadId.value })), { enabled: treatmentThreadAllowed })
  : { data: ref<unknown>(null), pending: ref(false), error: ref<Error | null>(null), status: ref<'idle'>('idle'), refresh: async () => {} }
const threadQuery = {
  data: computed(() => (treatment.value ? teachingQueryPayload(treatmentThreadQuery.data.value, 'thread') : ordinaryThreadQuery.data.value) as typeof ordinaryThreadQuery.data.value),
  pending: computed(() => Boolean((treatment.value ? treatmentThreadQuery : ordinaryThreadQuery).pending.value)),
  error: computed(() => (treatment.value ? treatmentThreadQuery : ordinaryThreadQuery).error.value ?? null),
  refresh: () => (treatment.value ? treatmentThreadQuery : ordinaryThreadQuery).refresh(),
}
const userQuery = import.meta.client
  ? useLearnDeepLinkQuery(api.users.getUser, {}, { enabled: allowed })
  : { data: ref(null), pending: ref(false), error: ref<Error | null>(null), status: ref<'idle'>('idle'), refresh: async () => {} }
const convex = import.meta.client ? useConvex() : null

const ownerId = computed(() => userQuery.data.value?._id)
const thread = computed(() => {
  const value = threadQuery.data.value
  return allowed.value && value?.thread.id === threadId.value && value.ownerId === ownerId.value ? value : null
})
const threadDetailEnabled = computed(() => allowed.value && !invalidThreadId.value && Boolean(thread.value))
const ordinaryDetailEnabled = computed(() => threadDetailEnabled.value && !treatment.value)
const ordinaryCanvasQuery = import.meta.client
  ? useTeachingQuery(api.learnAdaptiveCanvas.getCanvas, computed(() => checkReference.value ? { threadId: threadId.value as never, checkReference: checkReference.value } : { threadId: threadId.value as never }), { enabled: ordinaryDetailEnabled, deepLinkRecovery: true })
  : { data: ref(null), pending: ref(false), failure: computed(() => null), refresh: async () => {} }
const treatmentCanvasQuery = import.meta.client
  ? useTreatmentTeachingQuery(api.learnV2Teaching.getCanvas, computed(() => ({ contract: treatment.value ?? 'learn-v2.teaching.v1' as const, threadId: threadId.value as never })), { enabled: computed(() => threadDetailEnabled.value && !!treatment.value && thread.value?.thread.authorityKind === 'v2_mission') })
  : { data: ref<unknown>(null), pending: ref(false), failure: computed(() => null), refresh: async () => {} }
const canvasQuery = {
  data: computed(() => (treatment.value ? teachingQueryPayload(treatmentCanvasQuery.data.value, 'canvas') : ordinaryCanvasQuery.data.value) as typeof ordinaryCanvasQuery.data.value),
  pending: computed(() => Boolean((treatment.value ? treatmentCanvasQuery : ordinaryCanvasQuery).pending.value)),
  failure: computed(() => (treatment.value ? treatmentCanvasQuery : ordinaryCanvasQuery).failure.value),
  refresh: () => (treatment.value ? treatmentCanvasQuery : ordinaryCanvasQuery).refresh(),
}
const ordinaryDiagnosticQuery = import.meta.client
  ? useLearnDeepLinkQuery(api.learnAdaptiveRecovery.getDiagnosticCanvas, computed(() => ({ threadId: threadId.value as never })), { enabled: ordinaryDetailEnabled })
  : { data: ref(null), pending: ref(false), refresh: async () => {} }
const treatmentDiagnosticQuery = import.meta.client
  ? useTreatmentTeachingQuery(api.learnV2Teaching.getDiagnosticCanvas, computed(() => ({ contract: treatment.value ?? 'learn-v2.teaching.v1' as const, threadId: threadId.value as never })), { enabled: computed(() => threadDetailEnabled.value && !!treatment.value && thread.value?.thread.authorityKind === 'standalone') })
  : { data: ref<unknown>(null), pending: ref(false), failure: computed(() => null), refresh: async () => {} }
const diagnosticQuery = {
  data: computed(() => (treatment.value ? teachingQueryPayload(treatmentDiagnosticQuery.data.value, 'diagnostic') : ordinaryDiagnosticQuery.data.value) as typeof ordinaryDiagnosticQuery.data.value),
  pending: computed(() => Boolean((treatment.value ? treatmentDiagnosticQuery : ordinaryDiagnosticQuery).pending.value)),
  refresh: () => (treatment.value ? treatmentDiagnosticQuery : ordinaryDiagnosticQuery).refresh(),
}
const readySessionAccess = computed(() => ({
  checkingAccess: checkingAccess.value,
  treatmentContract: treatment.value,
}))
const artifactQuery = import.meta.client
  ? useTeachingQuery(api.learnAdaptive.getArtifactCanvas, computed(() => ({ threadId: threadId.value as never })), { enabled: ordinaryDetailEnabled, deepLinkRecovery: true })
  : { data: ref(null), pending: ref(false), failure: computed(() => null), refresh: async () => {} }
const reflectionQuery = import.meta.client
  ? useTeachingQuery(api.learnAdaptive.getReflectionCanvas, computed(() => ({ threadId: threadId.value as never })), { enabled: ordinaryDetailEnabled, deepLinkRecovery: true })
  : { data: ref(null), pending: ref(false), failure: computed(() => null), refresh: async () => {} }
const CONTRIBUTION_FEATURE_LABELS: Record<string, string> = { chat: 'Chat', quiz: 'Quiz', flashcards: 'Flashcards', podcast: 'Audio Overview', documents: 'Document' }
function contributionOrigin(feature: string, classification: string, sourceStatus: string) {
  const kind = classification === 'non_factual' ? 'non-factual context'
    : classification === 'inference' ? 'inference' : classification === 'synthesis' ? 'synthesis'
      : classification === 'unknown' ? 'unverified context' : 'accepted evidence'
  return `From ${CONTRIBUTION_FEATURE_LABELS[feature] ?? 'another feature'} · ${kind}${sourceStatus === 'available' ? '' : sourceStatus === 'source_revision_changed' ? ' · source changed' : ' · source unavailable'}`
}
const memoryQuery = import.meta.client
  ? useLearnDeepLinkQuery(api.learnAdaptive.getMemory, computed(() => ({ threadId: threadId.value as never })), { enabled: ordinaryDetailEnabled })
  : { data: ref(null), pending: ref(false) }
const memory = computed(() => {
  const value = memoryQuery.data.value
  const current = thread.value
  return current && value && value.ownerId === ownerId.value && value.threadId === current.thread.id
    && value.threadRevision >= current.thread.revision ? value : null
})
type ContributionRow = { _id: string, threadId: string, sourceFeature: string, contributionKind: string, classification: string, sourceStatus: string, evidenceIntegrity: 'not_required' | 'accepted' | 'conflict' | 'unavailable', createdAt: number }
type ContributionPage = { page: ContributionRow[], isDone: boolean, continueCursor: string }
const contributionsQuery = import.meta.client
  ? useLearnDeepLinkQuery(api.learnAdaptive.listThreadContributions,
    computed(() => ({ threadId: threadId.value as never, paginationOpts: { numItems: 20, cursor: null } })),
    { enabled: ordinaryDetailEnabled })
  : { data: ref<ContributionPage | null>(null), pending: ref(false) }
const contributions = computed(() => {
  const current = thread.value
  const value = contributionsQuery.data.value as ContributionPage | null
  return current && value ? value.page.filter(row => row.threadId === current.thread.id) : []
})
type ThreadDocument = { _id: string, folderId: string, filename: string, status: string }
const sourceScopeKey = computed(() => {
  const scope = thread.value?.thread.sourceScope
  return scope?.kind === 'folder' || scope?.kind === 'document' ? `${scope.kind}:${scope.sourceId}` : ''
})
const folderSourceId = computed(() => thread.value?.thread.sourceScope?.kind === 'folder' ? thread.value.thread.sourceScope.sourceId : '')
const documentRows = ref<ThreadDocument[]>([])
const documentsPending = ref(false)
watch([allowed, folderSourceId], ([hasAccess, selectedFolder], _previous, onCleanup) => {
  documentRows.value = []
  documentsPending.value = false
  if (!convex || !hasAccess || !selectedFolder) return
  documentsPending.value = true
  const unsubscribe = convex.onUpdate(api.documents.listDocumentsByFolder, { folderId: selectedFolder as never }, (rows: ThreadDocument[]) => {
    documentRows.value = rows
    documentsPending.value = false
  })
  onCleanup(unsubscribe)
}, { immediate: true })
const folderDocuments = computed(() => documentRows.value
  .filter(document => document.folderId === folderSourceId.value && document.status === 'success'))
const selectedDocumentId = ref('')
const recordSourceId = computed(() => {
  const scope = thread.value?.thread.sourceScope
  if (scope?.kind === 'document') return scope.sourceId
  if (scope?.kind === 'folder' && folderDocuments.value.some(document => document._id === selectedDocumentId.value)) return selectedDocumentId.value
  return ''
})
const canRecordDocument = computed(() => Boolean(recordSourceId.value && thread.value
  && !['ended', 'rollback'].includes(thread.value.thread.lifecycle)))
const sourceInspector = import.meta.client ? useConvex() : null
const recordMutation = import.meta.client ? useConvexMutation(api.learnAdaptive.recordContribution) : { mutate: async (_: unknown) => ({ kind: 'rejected' }) }
type RecordDocumentCommand = { threadId: string, ownerId: string, sourceId: string, sourceRevision: string, expectedRevision: number, idempotencyKey: string }
const pendingRecord = ref<RecordDocumentCommand | null>(null)
const recordBusy = ref(false)
const recordError = ref('')
const recordNotice = ref('')
let recordScopeEpoch = 0
watch([ownerId, threadId, allowed, sourceScopeKey], () => {
  recordScopeEpoch += 1
  selectedDocumentId.value = ''
  pendingRecord.value = null
  recordBusy.value = false
  recordError.value = ''
  recordNotice.value = ''
})
function recordDocumentKey() { return `document-contribution:${crypto.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`}` }
async function runDocumentRecord(command: RecordDocumentCommand) {
  if (recordBusy.value) return
  if (!thread.value || thread.value.thread.id !== command.threadId || ownerId.value !== command.ownerId
    || !allowed.value || recordSourceId.value !== command.sourceId) {
    pendingRecord.value = null
    recordError.value = 'This document is no longer selected for your Void. Review the source before trying again.'
    return
  }
  const scopeEpoch = recordScopeEpoch
  recordBusy.value = true
  recordError.value = ''
  recordNotice.value = ''
  try {
    const result = await recordMutation.mutate({ threadId: command.threadId as never,
      source: { feature: 'documents', id: command.sourceId, revision: command.sourceRevision },
      contributionKind: 'source', classification: 'non_factual', metadata: { role: 'background' },
      expectedRevision: command.expectedRevision, idempotencyKey: command.idempotencyKey }) as { kind: string, code?: string }
    if (scopeEpoch !== recordScopeEpoch) return
    pendingRecord.value = null
    if (result.kind === 'recorded') recordNotice.value = 'Document context recorded. Choose it below for an unscored planning activity; no facts were verified or mastery awarded.'
    else if (result.kind === 'conflict') recordError.value = 'The Void changed in another tab. Review the refreshed Void and select the document again.'
    else recordError.value = result.code === 'source_revision_changed' || result.code === 'source_unavailable'
      ? 'The document changed or is unavailable. Review the source before trying again.'
      : 'This document could not be recorded. Review the Void and source before trying again.'
  }
  catch {
    if (scopeEpoch === recordScopeEpoch) recordError.value = 'The outcome could not be confirmed. Retry the same record to check its result.'
  }
  finally { if (scopeEpoch === recordScopeEpoch) recordBusy.value = false }
}
async function requestDocumentRecord() {
  const current = thread.value
  const sourceId = recordSourceId.value
  if (!sourceInspector || !current || !ownerId.value || !canRecordDocument.value || !allowed.value || recordBusy.value) return
  if (pendingRecord.value) {
    recordError.value = 'A previous record is unconfirmed. Retry it before starting another.'
    return
  }
  const scopeEpoch = recordScopeEpoch
  recordBusy.value = true
  recordError.value = ''
  recordNotice.value = ''
  try {
    const inspected = await sourceInspector.query(api.learnAdaptive.inspectContributionSource,
      { source: { feature: 'documents', id: sourceId as never } })
    if (scopeEpoch !== recordScopeEpoch) return
    if (inspected.status !== 'available' || !inspected.revision) {
      recordError.value = 'This document is unavailable. Review the source before trying again.'
      return
    }
    const command = { threadId: current.thread.id, ownerId: String(ownerId.value), sourceId,
      sourceRevision: inspected.revision, expectedRevision: current.thread.revision, idempotencyKey: recordDocumentKey() }
    pendingRecord.value = command
  }
  catch {
    if (scopeEpoch === recordScopeEpoch) recordError.value = 'Could not check the document. Try again when it is available.'
    return
  }
  finally { if (scopeEpoch === recordScopeEpoch) recordBusy.value = false }
  if (pendingRecord.value) void runDocumentRecord(pendingRecord.value)
}
function retryDocumentRecord() { if (pendingRecord.value) void runDocumentRecord(pendingRecord.value) }
const convertedContributionIds = computed(() => new Set([
  thread.value?.currentActivity?.attribution?.contributionId,
  ...(thread.value?.history ?? []).map((item: { attribution?: { contributionId: string } | null }) => item.attribution?.contributionId),
  ...locallyConvertedContributionIds.value,
].filter((id): id is string => typeof id === 'string')))
const conversionMutation = import.meta.client ? useConvexMutation(api.learnAdaptive.convertContributionToActivity) : { mutate: async (_: unknown) => ({ kind: 'blocked' }) }
type ContributionConversionCommand = { threadId: string, ownerId: string, contributionId: string, expectedRevision: number, idempotencyKey: string }
const pendingContributionConversion = ref<ContributionConversionCommand | null>(null)
const locallyConvertedContributionIds = ref(new Set<string>())
const locallyRejectedSources = ref(new Map<string, 'source_revision_changed' | 'source_unavailable'>())
const contributionConversionBusy = ref(false)
const contributionConversionError = ref('')
const contributionConversionNotice = ref('')
let contributionScopeEpoch = 0
watch([ownerId, threadId, allowed], () => {
  contributionScopeEpoch += 1
  pendingContributionConversion.value = null
  locallyConvertedContributionIds.value = new Set()
  locallyRejectedSources.value = new Map()
  contributionConversionBusy.value = false
  contributionConversionError.value = ''
  contributionConversionNotice.value = ''
})
function canConvertContribution(row: ContributionRow) {
  const current = thread.value
  const currentStatus = current?.currentActivity?.status
  return Boolean(current && row.classification !== 'accepted_evidence' && row.classification !== 'factual'
    && row.sourceStatus === 'available' && !locallyRejectedSources.value.has(row._id) && !convertedContributionIds.value.has(row._id)
    && !['draft', 'paused', 'ended', 'rollback'].includes(current.thread.lifecycle)
    && !(currentStatus && ['started', 'submitted', 'scoring', 'feedback', 'reconciling'].includes(currentStatus)))
}
function contributionFeatureLabel(feature: string) {
  return CONTRIBUTION_FEATURE_LABELS[feature] ?? 'Another feature'
}
function contributionClassificationLabel(classification: string) {
  return ({ non_factual: 'non-factual context', inference: 'inference', synthesis: 'synthesis', unknown: 'unverified context', accepted_evidence: 'accepted evidence' } as Record<string, string>)[classification] ?? 'unclassified context'
}
function contributionStatusLabel(row: ContributionRow) {
  if (row.evidenceIntegrity === 'conflict') return 'Linked evidence has an unresolved conflict. Review the source before using it.'
  if (row.evidenceIntegrity === 'unavailable') return 'Linked evidence is no longer available or accepted. Review the source before using it.'
  if (row.classification === 'accepted_evidence' || row.classification === 'factual') return 'Factual activity unavailable until independent factual authority is available.'
  if (locallyRejectedSources.value.get(row._id) === 'source_revision_changed') return 'Source changed; review it before using this contribution.'
  if (locallyRejectedSources.value.get(row._id) === 'source_unavailable') return 'Source unavailable; this contribution cannot be used.'
  if (row.sourceStatus === 'source_revision_changed') return 'Source changed; review it before using this contribution.'
  if (row.sourceStatus !== 'available') return 'Source unavailable; this contribution cannot be used.'
  if (convertedContributionIds.value.has(row._id)) return 'Already used in an activity.'
  const lifecycle = thread.value?.thread.lifecycle
  if (lifecycle === 'paused' || lifecycle === 'ended' || lifecycle === 'rollback' || lifecycle === 'draft') return 'This Void cannot accept a contribution activity right now.'
  const currentStatus = thread.value?.currentActivity?.status
  if (currentStatus && ['started', 'submitted', 'scoring', 'feedback', 'reconciling'].includes(currentStatus)) return 'Finish the current activity before choosing another next move.'
  return 'Recorded as available. Its source will be checked when selected; the activity is unscored.'
}
function conversionErrorMessage(code: string) {
  if (code === 'contribution_already_converted') return 'This contribution is already represented by an activity in this Void. Review that activity before choosing another source.'
  if (code === 'evidence_conflict') return 'Linked evidence has an unresolved conflict. Review the source before choosing another next move.'
  if (code === 'evidence_unavailable') return 'Linked evidence is no longer available or accepted. Review the source before choosing another next move.'
  if (code === 'source_revision_changed' || code === 'source_unavailable' || code === 'contribution_unavailable') return 'This source changed or is unavailable. Review the contribution list before trying again.'
  if (code === 'factual_authority_unavailable') return 'This contribution cannot create a factual activity until independent factual authority is available.'
  if (['thread_not_active', 'thread_not_ready', 'thread_deleting', 'clarification_pending', 'activity_boundary_unavailable'].includes(code)) return 'The Void or current activity changed. Review the current state before choosing another next move.'
  return 'This contribution could not be used. Review the current Void and try again if it is still available.'
}
function contributionConversionKey() { return `contribution-conversion:${crypto.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`}` }
async function runContributionConversion(command: ContributionConversionCommand) {
  if (contributionConversionBusy.value) return
  if (!thread.value || thread.value.thread.id !== command.threadId || ownerId.value !== command.ownerId || !allowed.value) {
    pendingContributionConversion.value = null
    contributionConversionError.value = 'This contribution belongs to another Void or account. Open your own Void to continue.'
    return
  }
  contributionConversionBusy.value = true
  const scopeEpoch = contributionScopeEpoch
  contributionConversionError.value = ''
  contributionConversionNotice.value = ''
  try {
    const result = await conversionMutation.mutate({ threadId: command.threadId as never, contributionId: command.contributionId as never,
      expectedRevision: command.expectedRevision, idempotencyKey: command.idempotencyKey }) as { kind: string, code?: string }
    if (scopeEpoch !== contributionScopeEpoch) return
    if (result.kind === 'ok') {
      pendingContributionConversion.value = null
      locallyConvertedContributionIds.value = new Set([...locallyConvertedContributionIds.value, command.contributionId])
      contributionConversionNotice.value = 'Your next planning activity is ready. It is unscored and does not award mastery.'
    }
    else if (result.kind === 'conflict') {
      pendingContributionConversion.value = null
      contributionConversionError.value = 'The Void changed in another tab. Review the refreshed Void, then choose the contribution again.'
    }
    else {
      pendingContributionConversion.value = null
      if (result.code === 'source_revision_changed' || result.code === 'source_unavailable' || result.code === 'contribution_unavailable') {
        locallyRejectedSources.value = new Map(locallyRejectedSources.value).set(command.contributionId,
          result.code === 'source_revision_changed' ? 'source_revision_changed' : 'source_unavailable')
      }
      contributionConversionError.value = conversionErrorMessage(result.code ?? '')
    }
  }
  catch {
    if (scopeEpoch !== contributionScopeEpoch) return
    contributionConversionError.value = 'The outcome could not be confirmed. Retry the same conversion to check its result.'
  }
  finally { if (scopeEpoch === contributionScopeEpoch) contributionConversionBusy.value = false }
}
function requestContributionConversion(row: ContributionRow) {
  const current = thread.value
  if (!current || !ownerId.value || !canConvertContribution(row)) return
  if (pendingContributionConversion.value) {
    contributionConversionError.value = 'A previous conversion is unconfirmed. Retry that same conversion before starting another.'
    return
  }
  const command = { threadId: current.thread.id, ownerId: String(ownerId.value), contributionId: row._id,
    expectedRevision: current.thread.revision, idempotencyKey: contributionConversionKey() }
  pendingContributionConversion.value = command
  void runContributionConversion(command)
}
function retryContributionConversion() {
  if (pendingContributionConversion.value) void runContributionConversion(pendingContributionConversion.value)
}
const setMemoryPreferenceMutation = import.meta.client
  ? useConvexMutation(api.learnAdaptive.setMemoryPreference)
  : { mutate: async (_: unknown) => ({ kind: 'blocked' }) }
const deleteMemoryArtifactMutation = import.meta.client
  ? useConvexMutation(api.learnAdaptive.deleteArtifact)
  : { mutate: async (_: unknown) => ({ kind: 'blocked' }) }
const requestPromotionMutation = import.meta.client
  ? useConvexMutation(api.learnAdaptive.requestPromotion)
  : { mutate: async (_: unknown) => ({ kind: 'blocked' }) }
type MemoryPreferenceChange = { key: 'representation' | 'pace' | 'practice_style', operation: 'set' | 'disable' | 'clear', value?: string }
type PromotionChange = { kind: 'review' | 'mastery', basis: 'useful_artifact' | 'representative_performance', sourceId: string }
type MemoryCommand = { kind: 'preference', payload: MemoryPreferenceChange, threadId: string, ownerId: string, expectedRevision: number, idempotencyKey: string }
  | { kind: 'delete_artifact', artifactId: string, threadId: string, ownerId: string, expectedRevision: number, idempotencyKey: string }
  | { kind: 'promotion', payload: PromotionChange, threadId: string, ownerId: string, expectedRevision: number, idempotencyKey: string }
const pendingMemoryCommand = ref<MemoryCommand | null>(null)
const memoryBusy = ref(false)
const memoryError = ref('')
const memoryNotice = ref('')
let memoryScopeEpoch = 0
watch([ownerId, threadId, allowed], () => {
  memoryScopeEpoch += 1
  pendingMemoryCommand.value = null
  memoryBusy.value = false
  memoryError.value = ''
  memoryNotice.value = ''
})
function memoryCommandKey() { return `memory:${crypto.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`}` }
async function runMemoryCommand(command: MemoryCommand) {
  if (memoryBusy.value) return
  if (!thread.value || thread.value.thread.id !== command.threadId || ownerId.value !== command.ownerId) {
    pendingMemoryCommand.value = null
    memoryError.value = 'This memory belongs to another Void or account. Open your own Void to continue.'
    return
  }
  memoryBusy.value = true
  const scopeEpoch = memoryScopeEpoch
  memoryError.value = ''
  memoryNotice.value = ''
  try {
    const result = (command.kind === 'preference'
      ? await setMemoryPreferenceMutation.mutate({ threadId: command.threadId as never,
          ...command.payload, expectedRevision: command.expectedRevision, idempotencyKey: command.idempotencyKey })
      : command.kind === 'delete_artifact'
        ? await deleteMemoryArtifactMutation.mutate({ threadId: command.threadId as never, artifactId: command.artifactId as never,
            expectedRevision: command.expectedRevision, idempotencyKey: command.idempotencyKey })
        : await requestPromotionMutation.mutate({ threadId: command.threadId as never, kind: command.payload.kind,
            ...(command.payload.basis === 'useful_artifact'
              ? { artifactId: command.payload.sourceId as never }
              : { activityId: command.payload.sourceId as never }),
            expectedRevision: command.expectedRevision, idempotencyKey: command.idempotencyKey })) as { kind: string, value?: { cleanupPending?: boolean } }
    if (scopeEpoch !== memoryScopeEpoch) return
    if (result.kind === 'ok') {
      pendingMemoryCommand.value = null
      memoryNotice.value = command.kind === 'preference' ? 'Preference change saved.'
        : command.kind === 'promotion' ? 'Your proposal was saved. No check was scheduled and no mastery was awarded.'
          : result.value?.cleanupPending ? 'Artifact is hidden. Storage cleanup is pending.' : 'Artifact deletion recorded.'
    }
    else if (result.kind === 'conflict') {
      pendingMemoryCommand.value = null
      memoryError.value = 'Memory changed in another tab. Review current memory and retry your edit.'
    }
    else {
      pendingMemoryCommand.value = null
      memoryError.value = 'This memory change could not be saved. Review current memory and try again.'
    }
  }
  catch {
    if (scopeEpoch !== memoryScopeEpoch) return
    memoryError.value = 'The result could not be confirmed. Retry the same change to check its outcome.'
  }
  finally { if (scopeEpoch === memoryScopeEpoch) memoryBusy.value = false }
}
function requestMemoryCommand(input: MemoryPreferenceChange | { artifactId: string } | { promotion: PromotionChange }) {
  const current = memory.value
  if (!current || !thread.value || !ownerId.value) {
    memoryError.value = 'Memory is unavailable for this Void. Review current memory before changing it.'
    return
  }
  if (pendingMemoryCommand.value) {
    memoryError.value = 'A previous change is not confirmed. Retry that same change before starting another.'
    return
  }
  const base = { threadId: current.threadId, ownerId: String(ownerId.value),
    expectedRevision: current.threadRevision, idempotencyKey: memoryCommandKey() }
  const command: MemoryCommand = 'artifactId' in input
    ? { ...base, kind: 'delete_artifact', artifactId: input.artifactId }
    : 'promotion' in input
      ? { ...base, kind: 'promotion', payload: input.promotion }
      : { ...base, kind: 'preference', payload: input }
  pendingMemoryCommand.value = command
  void runMemoryCommand(command)
}
function requestMemoryArtifactDeletion(artifactId: string) { requestMemoryCommand({ artifactId }) }
function requestMemoryPromotion(promotion: PromotionChange) { requestMemoryCommand({ promotion }) }
function reviewCurrentMemory() {
  if (pendingMemoryCommand.value) {
    memoryError.value = 'The previous change is still unconfirmed. Retry the same change to check its outcome.'
    return
  }
  memoryError.value = ''
  memoryNotice.value = 'Current memory is shown. Review it before trying another change.'
}
function retryMemoryCommand() { if (pendingMemoryCommand.value) void runMemoryCommand(pendingMemoryCommand.value) }
const canvas = computed(() => {
  const value = canvasQuery.data.value
  const current = thread.value
  const addressed = Boolean(checkReference.value) && (value as { checkReceipt?: { reference?: unknown } } | null)?.checkReceipt?.reference === checkReference.value
  return current?.thread.authorityKind === 'v2_mission' && value?.thread.id === current.thread.id
    && value.ownerId === ownerId.value && (addressed || value.activity.id === current.currentActivity?.id) ? value : null
})
const diagnostic = computed(() => {
  const value = diagnosticQuery.data.value
  const current = thread.value
  return current?.thread.authorityKind === 'standalone' && value?.thread.id === current.thread.id
    && value.ownerId === ownerId.value && (value.activity?.id ?? null) === (current.currentActivity?.id ?? null) ? value : null
})
const artifact = computed(() => {
  const value = artifactQuery.data.value
  const current = thread.value
  return current && value?.thread.id === current.thread.id && value.ownerId === ownerId.value
    && value.activity.id === current.currentActivity?.id ? value : null
})
const reflection = computed(() => {
  const value = reflectionQuery.data.value
  const current = thread.value
  return current && value?.thread.id === current.thread.id && value.ownerId === ownerId.value
    && value.activity.id === current.currentActivity?.id ? value : null
})
const projectionPending = computed(() => Boolean(threadQuery.pending.value || userQuery.pending.value))
const detailPending = computed(() => thread.value?.thread.authorityKind === 'v2_mission'
  ? canvasQuery.pending.value || artifactQuery.pending.value || reflectionQuery.pending.value
  : thread.value?.thread.authorityKind === 'standalone' ? diagnosticQuery.pending.value || artifactQuery.pending.value || reflectionQuery.pending.value : false)
const shellReady = computed(() => Boolean(thread.value))
const threadRouteError = computed(() => threadQuery.error.value ?? userQuery.error.value ?? null)
const threadDeepLinkState = computed(() => resolveLearnDeepLinkState({
  pending: projectionPending.value,
  hasRecord: shellReady.value,
  error: threadRouteError.value,
  invalidParam: invalidThreadId.value,
}))
const retryingThread = ref(false)
async function retryThread() {
  if (retryingThread.value) return
  retryingThread.value = true
  try {
    const refreshes: Promise<unknown>[] = []
    if (threadQuery.error.value) refreshes.push(threadQuery.refresh())
    if (userQuery.error.value) refreshes.push(userQuery.refresh())
    if (refreshes.length === 0) refreshes.push(threadQuery.refresh())
    await Promise.all(refreshes)
  }
  finally { retryingThread.value = false }
}
const detailQueries = computed(() => thread.value?.thread.authorityKind === 'v2_mission' ? [canvasQuery, artifactQuery, reflectionQuery] : thread.value?.thread.authorityKind === 'standalone' ? [artifactQuery, reflectionQuery] : [])
const detailFailure = computed(() => detailQueries.value.map(query => query.failure.value).find(Boolean) ?? null)
function retryDetail() { for (const query of detailQueries.value) if (query.failure.value) void query.refresh() }
const rollback = computed(() => thread.value?.thread.lifecycle === 'rollback')
const endedReadOnly = computed(() => thread.value?.thread.lifecycle === 'ended' && reflection.value?.status !== 'completed')
const checkBinding = computed(() => canvasCheckBinding(canvas.value as never))
const checkBound = computed(() => Boolean(checkBinding.value))
const { locked: checkLocked, open: checkPhaseOpen } = useCanvasCheckLock(() => checkBinding.value)
const toolsHiddenForCheck = computed(() => checkBound.value || (LEARN_MEASUREMENT_CAPABILITIES.responses && thread.value?.thread.authorityKind === 'v2_mission' && Boolean(canvasQuery.pending.value)))
const selectedActivityId = computed(() => typeof route.query.activity === 'string' ? route.query.activity : null)
const selectedHistory = computed(() => checkBound.value ? null : thread.value?.history.find((item: { id: string }) => item.id === selectedActivityId.value) ?? null)
const showCurrent = computed(() => toolsHiddenForCheck.value || !selectedActivityId.value || selectedActivityId.value === thread.value?.currentActivity?.id)
const canvasUnsafe = computed(() => Boolean(canvas.value && !checkBound.value && canvas.value.status !== 'blocked' && thread.value?.thread.evidenceState !== 'ready'))
const savedReceiptBound = computed(() => Boolean(checkBinding.value?.receipt))
const lifecycleHidesCanvas = computed(() => (rollback.value || endedReadOnly.value) && !savedReceiptBound.value)
const currentCanvasVisible = computed(() => showCurrent.value && !canvasUnsafe.value && !lifecycleHidesCanvas.value)
const checkPresented = computed(() => checkBound.value && currentCanvasVisible.value)
const checkOpen = computed(() => checkPresented.value && checkPhaseOpen.value)
const currentActivityRoute = computed(() => {
  const { activity: _activity, ...query } = route.query
  return learnVoidRoute(threadId.value, query, route.hash)
})
function activityRoute(activityId: string) {
  return learnVoidRoute(threadId.value, { ...route.query, activity: activityId }, route.hash)
}
const evidenceActivityId = computed(() => checkBound.value ? null : selectedHistory.value?.id ?? (showCurrent.value ? thread.value?.currentActivity?.id : null))
const evidenceQuery = import.meta.client
  ? useTeachingQuery(api.learnAdaptiveEvidence.getThreadActivityEvidence, computed(() => ({ threadId: threadId.value as never, activityId: evidenceActivityId.value ?? '' })), { enabled: computed(() => ordinaryDetailEnabled.value && Boolean(evidenceActivityId.value)), deepLinkRecovery: true })
  : { data: ref(null), pending: ref(false), failure: computed(() => null), refresh: async () => {} }
const evidence = computed(() => {
  const value = evidenceQuery.data.value
  return value && value.ownerId === ownerId.value && value.threadId === thread.value?.thread.id
    && value.activityId === evidenceActivityId.value ? value : null
})
const safeDestination = computed(() => {
  const value = thread.value?.thread
  return value?.authorityKind === 'v2_mission' && value.learningVoidId
    ? `/app/learn/${encodeURIComponent(value.learningVoidId)}`
    : '/app/learn'
})
const safeDestinationLabel = computed(() => safeDestination.value === '/app/learn' ? 'Back to Learn' : 'Open your Void')
const evidenceOpenRequest = ref(0)
const evidenceReturnFocus = ref<HTMLButtonElement | null>(null)
function inspectEvidence(origin: HTMLButtonElement) {
  evidenceReturnFocus.value = origin
  evidenceOpenRequest.value += 1
}
const citationRequest = shallowRef<CanvasCheckCitationRequest | null>(null)
const citationOpenRequest = ref(0)
const citationReturnFocus = ref<HTMLButtonElement | null>(null)
const citationQuery = useSkippableConvexQuery(canvasCheckEndpoints.citationSource,
  () => import.meta.client && checkBound.value && citationRequest.value ? citationRequest.value as never : 'skip')
function inspectCitation(origin: HTMLButtonElement, request: CanvasCheckCitationRequest) {
  citationRequest.value = request
  citationReturnFocus.value = origin
  citationOpenRequest.value += 1
}
const citationDrawerProps = computed(() => {
  const result = citationQuery.data.value
  const resolved = result?.status === 'available' ? result.evidence : null
  return {
    evidence: resolved as never,
    pending: Boolean(citationRequest.value) && !result,
    sourceState: resolved ? 'ready' : 'unavailable',
    safeDestination: safeDestination.value,
    safeDestinationLabel: safeDestinationLabel.value,
    openRequest: citationOpenRequest.value,
    returnFocusTo: citationReturnFocus.value,
  }
})
const evidenceDrawerProps = computed(() => ({
  evidence: evidence.value as never,
  pending: evidenceQuery.pending.value,
  sourceState: (selectedHistory.value ? evidence.value?.integrityState : thread.value?.thread.evidenceState) ?? 'unavailable',
  safeDestination: safeDestination.value,
  safeDestinationLabel: safeDestinationLabel.value,
  openRequest: evidenceOpenRequest.value,
  returnFocusTo: evidenceReturnFocus.value,
}))

function leave() { void router.push(safeDestination.value) }
function leaveCanvas() { void router.push(checkBound.value ? '/app/learn' : safeDestination.value) }
function goToday() { void router.push('/app/learn/today') }
</script>

<template>
  <section aria-label="Void" data-testid="learn-adaptive-thread-route" :class="[LEARN_ADAPTIVE_SURFACE, 'min-h-full bg-[var(--learn-thread-surface)]']">
    <section v-if="checkingAccess" class="mx-auto max-w-3xl p-6" aria-live="polite">Checking learning access…</section>
    <section v-else-if="!allowed" class="mx-auto max-w-3xl p-6" data-testid="learn-adaptive-thread-denied">
      <p role="status">This Void is not available for this account.</p>
      <NuxtLink v-if="fallbackRoute" :to="{ name: fallbackRoute.name, query: fallbackRoute.name === 'app-learn' ? { legacy: 'v2' } : {} }" data-testid="learn-adaptive-safe-destination" class="mt-4 inline-flex min-h-11 items-center text-primary underline">{{ fallbackRoute.label }}</NuxtLink>
      <NuxtLink v-else :to="{ name: 'index' }" data-testid="learn-adaptive-safe-destination" class="mt-4 inline-flex min-h-11 items-center text-primary underline">Open your folders for classic Voids</NuxtLink>
    </section>
    <section v-else-if="threadDeepLinkState === 'loading'" class="mx-auto max-w-3xl p-6" aria-live="polite">Loading your Void…</section>
    <LearnDeepLinkRecovery
      v-else-if="threadDeepLinkState === 'error'"
      mode="error"
      :retrying="retryingThread"
      data-testid="learn-adaptive-thread-error"
      learn-link-test-id="learn-adaptive-safe-destination"
      retry-test-id="learn-adaptive-thread-retry"
      @retry="retryThread"
    />
    <LearnDeepLinkRecovery
      v-else-if="threadDeepLinkState === 'unavailable'"
      mode="unavailable"
      data-testid="learn-adaptive-thread-unavailable"
      learn-link-test-id="learn-adaptive-safe-destination"
    />
    <div v-else-if="thread" :class="checkBound ? 'mx-auto w-full max-w-3xl px-4 py-6 sm:px-6 sm:py-8' : 'mx-auto w-full max-w-3xl px-4 py-8 sm:px-6'" data-testid="learn-adaptive-thread-shell">
      <header>
        <p :class="checkBound ? 'font-inter text-xs font-medium text-muted-foreground' : 'text-xs font-medium uppercase tracking-wide text-primary'">{{ checkOpen ? 'Check' : 'Void' }} · {{ thread.thread.intent }}</p>
        <h1 :class="checkBound ? 'mt-2 font-dm-sans text-2xl font-bold text-foreground sm:text-3xl' : 'mt-2 font-dm-sans text-3xl font-bold'">{{ thread.thread.outcome }}</h1>
        <p v-if="!toolsHiddenForCheck && thread.thread.goal && thread.thread.goal !== thread.thread.outcome" class="mt-2 text-sm text-muted-foreground" data-testid="learn-thread-goal">Goal: {{ thread.thread.goal }}</p>
        <p v-if="!toolsHiddenForCheck && thread.unresolvedPoint" class="mt-2 text-sm" data-testid="learn-thread-unresolved">Still open: {{ thread.unresolvedPoint }}</p>
        <p v-if="!toolsHiddenForCheck" class="mt-3 rounded-lg bg-[var(--learn-evidence)] px-3 py-2 text-sm text-muted-foreground" role="status" aria-live="polite">{{ thread.thread.lifecycle }} · Evidence {{ thread.thread.evidenceState }}</p>
        <div v-if="!toolsHiddenForCheck" class="mt-3 flex items-center gap-3">
          <LearnAdaptiveEvidenceDrawer v-bind="evidenceDrawerProps" />
          <LearnAdaptiveMemoryDrawer :key="`${ownerId}:${threadId}`" :memory="memory as never" :pending="memoryQuery.pending.value" :busy="memoryBusy" :error="memoryError" :notice="memoryNotice" :retry-available="Boolean(pendingMemoryCommand)" @set-preference="requestMemoryCommand" @delete-artifact="requestMemoryArtifactDeletion" @request-promotion="requestMemoryPromotion" @refresh="reviewCurrentMemory" @retry="retryMemoryCommand" />
        </div>
      </header>

      <section v-if="!toolsHiddenForCheck && (thread.currentActivity || thread.artifact)" class="mt-6 rounded-xl border border-border bg-card p-5" aria-label="Saved learning context" data-testid="learn-thread-resume-context">
        <p v-if="thread.currentActivity" class="text-sm">Current activity: {{ thread.currentActivity.purpose }} · {{ thread.currentActivity.status }}</p>
        <p v-if="thread.currentActivity?.attribution" class="mt-2 text-sm text-muted-foreground" data-testid="learn-current-contribution-origin">{{ contributionOrigin(thread.currentActivity.attribution.sourceFeature, thread.currentActivity.attribution.classification, thread.currentActivity.attribution.sourceStatus) }}</p>
        <p v-if="thread.attemptContext?.priorOutcome" class="mt-2 text-sm">Previous attempt: {{ thread.attemptContext.priorOutcome }}</p>
        <p v-if="thread.attemptContext?.assistance && thread.attemptContext.assistance !== 'none'" class="mt-2 text-sm">Earlier work used {{ thread.attemptContext.assistance === 'hint' ? 'a hint' : 'a revealed example' }}.</p>
        <p v-if="thread.artifact" class="mt-2 text-sm">{{ thread.artifact.historical ? 'Historical artifact' : thread.artifact.status === 'saved' ? 'Saved artifact' : 'Draft artifact' }}: {{ thread.artifact.title }}</p>
      </section>

      <section v-if="!toolsHiddenForCheck" class="mt-6 rounded-xl border border-border bg-[var(--learn-context-surface)] p-5" aria-labelledby="learn-thread-next-title">
        <h2 id="learn-thread-next-title" class="font-dm-sans text-lg font-semibold">Your next move</h2>
        <p v-if="thread.completion" class="mt-2 text-sm" data-testid="learn-representative-outcome" role="status">{{ thread.completion.status === 'passed' ? 'Representative task passed.' : 'Representative task needs more practice.' }} This result describes the scored task, not mastery.</p>
        <p class="mt-2 text-sm">{{ rollback ? 'Back to Learn' : thread.currentActivity || ['draft', 'ready'].includes(thread.thread.lifecycle) ? thread.nextAction.label : 'Review this Void from your learning home.' }}</p>
        <NuxtLink v-if="thread.completion && thread.thread.authorityKind === 'v2_mission'" :to="safeDestination" data-testid="learn-representative-next-move" class="mt-2 inline-flex min-h-11 items-center text-sm text-[var(--learn-action)] underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--learn-focus-ring)]">{{ safeDestinationLabel }}</NuxtLink>
        <NuxtLink v-if="thread.nextAction.kind === 'clarify' && (canvas || diagnostic)" :to="safeDestination" class="mt-2 inline-flex min-h-11 items-center text-sm text-[var(--learn-action)] underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--learn-focus-ring)]">{{ safeDestinationLabel }}</NuxtLink>
      </section>

      <section v-if="!toolsHiddenForCheck" class="mt-6 rounded-xl border border-border bg-card p-5" aria-labelledby="learn-thread-contributions-title" data-testid="learn-thread-contributions">
        <h2 id="learn-thread-contributions-title" class="font-dm-sans text-lg font-semibold">Recent contributions</h2>
        <p class="mt-2 text-sm text-muted-foreground">Choose a recorded contribution to make an attributed, unscored planning activity. Its source will be checked first. This does not verify facts or award mastery.</p>
        <div v-if="thread.thread.sourceScope?.kind === 'document' || thread.thread.sourceScope?.kind === 'folder'" class="mt-4 rounded-lg border border-border p-3" data-testid="learn-thread-document-producer">
          <p class="text-sm font-medium">Add document context</p>
          <p class="mt-1 text-sm text-muted-foreground">Record a document already selected for this Void as context only. This does not verify its claims.</p>
          <p v-if="thread.thread.sourceScope.kind === 'document'" class="mt-2 text-sm">Selected Void document</p>
          <template v-else>
            <label for="learn-document-select" class="mt-2 block text-sm">Document in this Void’s folder</label>
            <select
              id="learn-document-select" v-model="selectedDocumentId" data-testid="learn-document-select" :disabled="recordBusy || Boolean(pendingRecord)"
              class="mt-1 min-h-11 w-full rounded-lg border border-border bg-background px-3 text-sm">
              <option value="">Choose a ready document</option>
              <option v-for="document in folderDocuments" :key="document._id" :value="document._id">{{ document.filename }}</option>
            </select>
            <p v-if="documentsPending" class="mt-1 text-xs" role="status">Loading documents…</p>
            <p v-else-if="folderDocuments.length === 0" class="mt-1 text-xs text-muted-foreground">No ready documents are available in this folder.</p>
          </template>
          <button
            type="button" data-testid="learn-record-document" :disabled="!canRecordDocument || recordBusy || Boolean(pendingRecord)"
            class="mt-2 inline-flex min-h-11 items-center rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground disabled:opacity-50"
            @click="requestDocumentRecord">{{ recordBusy ? 'Checking document…' : 'Record document context' }}</button>
          <p v-if="recordError" data-testid="learn-thread-record-error" class="mt-2 text-sm text-destructive" role="alert">{{ recordError }}</p>
          <button
            v-if="pendingRecord && recordError" type="button" data-testid="learn-thread-record-retry" :disabled="recordBusy"
            class="mt-2 inline-flex min-h-11 items-center rounded-lg border border-border px-4 text-sm underline" @click="retryDocumentRecord">Retry same record</button>
          <p v-if="recordNotice" data-testid="learn-thread-record-notice" class="mt-2 text-sm" role="status">{{ recordNotice }}</p>
        </div>
        <LearnAdaptiveQuizContributionPicker
          v-if="thread.thread.sourceScope?.kind === 'folder'"
          :key="`${ownerId}:${thread.thread.id}:${thread.thread.sourceScope.sourceId}`"
          :thread-id="thread.thread.id" :owner-id="String(ownerId)" :folder-id="thread.thread.sourceScope.sourceId"
          :expected-revision="thread.thread.revision" :lifecycle="thread.thread.lifecycle" />
        <p v-if="contributionsQuery.pending.value" class="mt-3 text-sm" role="status">Loading recent contributions…</p>
        <p v-else-if="contributions.length === 0" class="mt-3 text-sm text-muted-foreground">No contributions are available for this Void yet.</p>
        <ol v-else class="mt-3 space-y-3">
          <li v-for="item in contributions" :key="item._id" data-testid="learn-thread-contribution-row" class="rounded-lg border border-border p-3">
            <p class="text-sm font-medium">{{ contributionFeatureLabel(item.sourceFeature) }} · {{ item.contributionKind }}</p>
            <p class="mt-1 text-sm text-muted-foreground">{{ contributionClassificationLabel(item.classification) }}</p>
            <p v-if="item.classification === 'accepted_evidence'" class="mt-1 text-xs text-muted-foreground" data-testid="learn-contribution-evidence-integrity">Evidence integrity: {{ item.evidenceIntegrity === 'accepted' ? 'accepted' : item.evidenceIntegrity === 'conflict' ? 'conflict unresolved' : 'unavailable' }}</p>
            <p class="mt-1 text-xs text-muted-foreground">{{ contributionStatusLabel(item) }}</p>
            <button
              v-if="canConvertContribution(item)" type="button" data-testid="learn-convert-contribution"
              :disabled="contributionConversionBusy || Boolean(pendingContributionConversion)"
              class="mt-2 inline-flex min-h-11 items-center rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--learn-focus-ring)]"
              @click="requestContributionConversion(item)">{{ contributionConversionBusy ? 'Preparing next activity…' : 'Use for my next move' }}</button>
          </li>
        </ol>
        <p v-if="!contributionsQuery.pending.value && contributions.length > 0" class="mt-3 text-xs text-muted-foreground">Showing up to 20 recent contributions.</p>
        <p v-if="contributionConversionError" class="mt-3 text-sm text-destructive" role="alert" data-testid="learn-thread-conversion-error">{{ contributionConversionError }}</p>
        <button
          v-if="pendingContributionConversion && contributionConversionError" type="button" data-testid="learn-thread-conversion-retry"
          class="mt-2 inline-flex min-h-11 items-center rounded-lg border border-border px-4 py-2 text-sm font-medium underline disabled:opacity-50"
          :disabled="contributionConversionBusy" @click="retryContributionConversion">Retry same conversion</button>
        <p v-if="contributionConversionNotice" class="mt-3 text-sm" role="status" data-testid="learn-thread-conversion-notice">{{ contributionConversionNotice }}</p>
      </section>

      <section :class="checkPresented ? undefined : 'mt-6 rounded-xl bg-[var(--learn-activity-surface)] p-4'" data-testid="learn-adaptive-canvas-frame" aria-label="Current learning activity">
        <div v-if="selectedActivityId && !showCurrent" data-testid="learn-selected-history" class="rounded-lg border border-border p-5">
          <template v-if="selectedHistory">
            <p class="text-xs font-medium uppercase tracking-wide text-muted-foreground">Past activity · {{ selectedHistory.status }}</p>
            <h2 class="mt-2 font-dm-sans text-lg font-semibold">{{ selectedHistory.purpose }}</h2>
            <p v-if="selectedHistory.attribution" class="mt-2 text-sm text-muted-foreground">{{ contributionOrigin(selectedHistory.attribution.sourceFeature, selectedHistory.attribution.classification, selectedHistory.attribution.sourceStatus) }}</p>
            <p class="mt-2 text-sm text-muted-foreground">This past activity is read-only. Your current response remains in place.</p>
          </template>
          <p v-else role="status">This selected activity is unavailable.</p>
          <NuxtLink :to="currentActivityRoute" data-testid="learn-current-activity-link" class="mt-3 inline-flex min-h-11 items-center text-sm text-[var(--learn-action)] underline">Return to current activity</NuxtLink>
        </div>
        <div v-if="showCurrent && canvasUnsafe" data-testid="learn-current-source-recovery" class="rounded-lg border border-border p-5" role="alert">
          <h2 class="font-dm-sans text-lg font-semibold">Evidence {{ thread.thread.evidenceState }}</h2>
          <p class="mt-2 text-sm text-muted-foreground">This factual activity cannot continue until its source is reviewed. Your response draft remains in place.</p>
          <NuxtLink :to="safeDestination" class="mt-3 inline-flex min-h-11 items-center text-sm text-[var(--learn-action)] underline">{{ safeDestinationLabel }}</NuxtLink>
        </div>
        <div v-if="showCurrent && rollback && !savedReceiptBound" data-testid="learn-thread-rollback-recovery" class="rounded-lg border border-border p-5" role="status">
          <h2 class="font-dm-sans text-lg font-semibold">This activity is unavailable</h2>
          <p class="mt-2 text-sm text-muted-foreground">Your goal and past activity remain available for review. Open Learn to choose a safe next step.</p>
          <NuxtLink :to="safeDestination" class="mt-3 inline-flex min-h-11 items-center text-sm text-[var(--learn-action)] underline">{{ safeDestinationLabel }}</NuxtLink>
        </div>
        <div v-if="showCurrent && endedReadOnly && !savedReceiptBound" data-testid="learn-thread-ended-history" class="rounded-lg border border-border p-5" role="status">
          <h2 class="font-dm-sans text-lg font-semibold">This Void has ended</h2>
          <p class="mt-2 text-sm text-muted-foreground">Your learning memory and past activity remain available for review.</p>
          <NuxtLink :to="safeDestination" class="mt-3 inline-flex min-h-11 items-center text-sm text-[var(--learn-action)] underline">{{ safeDestinationLabel }}</NuxtLink>
        </div>
        <div v-show="currentCanvasVisible">
          <LearnAdaptiveReadySessionCanvas v-if="canvas" :key="checkBound ? `${ownerId}:${canvas.thread.id}:check` : `${ownerId}:${canvas.thread.id}:${canvas.activity.id}`" :canvas="canvas as never" :authoritative-revision="Math.max(thread.thread.revision, canvas.thread.revision)" :show-header="false" :active="currentCanvasVisible" :access-override="readySessionAccess" :flow-commands="{ refreshProjection: () => canvasQuery.refresh() }" @leave="leaveCanvas" @today="goToday" @inspect-evidence="inspectEvidence" @inspect-citation="inspectCitation" />
          <LearnAdaptiveArtifactWorkspace v-else-if="artifact" :key="`${ownerId}:${artifact.thread.id}:${artifact.activity.id}`" :canvas="artifact as never" :authoritative-revision="Math.max(thread.thread.revision, artifact.thread.revision)" :active="currentCanvasVisible" @leave="leave" />
          <LearnAdaptiveReflectionNextMove v-else-if="reflection" :key="`${ownerId}:${reflection.thread.id}:${reflection.activity.id}`" :canvas="reflection as never" :authoritative-revision="Math.max(thread.thread.revision, reflection.thread.revision)" :active="currentCanvasVisible" @leave="leave" />
          <LearnAdaptiveDiagnosticCanvas v-else-if="diagnostic" :key="`${ownerId}:${diagnostic.thread.id}:${diagnostic.activity?.id ?? 'draft'}`" :canvas="diagnostic as never" :authoritative-revision="Math.max(thread.thread.revision, diagnostic.thread.revision)" :show-header="false" :active="currentCanvasVisible" :treatment-contract="treatment" @leave="leave" />
          <div v-else-if="detailPending" data-testid="learn-adaptive-canvas-loading" class="rounded-lg border border-border p-5" role="status" aria-live="polite">
            <h2 class="font-dm-sans text-lg font-semibold">Loading current activity…</h2>
            <p class="mt-2 text-sm text-muted-foreground">Your Void and history are available while the activity loads.</p>
          </div>
          <LearnOpenCheckNotice v-else-if="detailFailure && !detailFailure.retryable" :failure="detailFailure" density="page" data-testid="learn-adaptive-canvas-read-paused" />
          <div v-else-if="detailFailure" data-testid="learn-adaptive-canvas-read-error" class="rounded-lg border border-border p-5" role="alert">
            <h2 class="flex items-center gap-2 font-dm-sans text-lg font-semibold"><CircleAlert class="size-4 shrink-0 text-[var(--learn-error)]" aria-hidden="true" />Could not load the current activity</h2>
            <p class="mt-2 text-sm text-muted-foreground">Your Void and activity history are saved.</p>
            <button type="button" data-testid="learn-adaptive-canvas-read-retry" class="mt-3 inline-flex min-h-11 items-center text-sm text-[var(--learn-action)] underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--learn-focus-ring)]" @click="retryDetail">Try again</button>
          </div>
          <div v-else data-testid="learn-adaptive-canvas-fallback" class="rounded-lg border border-border p-5" role="status">
            <h2 class="font-dm-sans text-lg font-semibold">Current activity unavailable</h2>
            <p class="mt-2 text-sm text-muted-foreground">Your Void and activity history are saved. Open the learning destination to continue safely.</p>
            <NuxtLink :to="safeDestination" data-testid="learn-adaptive-canvas-fallback-action" class="mt-3 inline-flex min-h-11 items-center text-sm text-[var(--learn-action)] underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--learn-focus-ring)]">{{ safeDestinationLabel }}</NuxtLink>
          </div>
        </div>
      </section>

      <LearnAdaptiveEvidenceDrawer v-if="checkBound && !checkLocked" v-bind="citationDrawerProps" hide-trigger />

      <section v-if="!toolsHiddenForCheck" class="mt-6" aria-labelledby="learn-thread-history-title">
        <h2 id="learn-thread-history-title" class="font-dm-sans text-lg font-semibold">Recent activity</h2>
        <p v-if="thread.history.length === 0" class="mt-2 text-sm text-muted-foreground">Your activity history will appear here.</p>
        <ol v-else class="mt-3 space-y-2">
          <li v-for="item in thread.history" :key="item.id" class="rounded-lg border border-border px-4 py-3 text-sm">
            <NuxtLink :to="activityRoute(item.id)" class="inline-flex min-h-11 items-center font-medium text-[var(--learn-action)] underline">{{ item.purpose }}</NuxtLink>
            <p class="mt-1 text-xs text-muted-foreground">{{ item.status }}</p>
            <p v-if="item.attribution" class="mt-1 text-xs text-muted-foreground">{{ contributionOrigin(item.attribution.sourceFeature, item.attribution.classification, item.attribution.sourceStatus) }}</p>
          </li>
        </ol>
      </section>
      <NuxtLink v-if="(canvas || diagnostic || artifact || reflection) && (!checkBound || checkPresented)" :to="safeDestination" data-testid="learn-adaptive-safe-destination" class="mt-6 inline-flex min-h-11 items-center text-sm text-muted-foreground underline">{{ safeDestinationLabel }}</NuxtLink>
    </div>
  </section>
</template>
