import type { Ref } from 'vue'
import type { LearnV2PracticeAssistanceAuthorization, LearnV2ResponseState } from '~~/convex/lib/learnV2PublicContract'
import { LEARN_V2_RESPONSE_CONTRACT_VERSION } from '~~/shared/learn-v2-responses'
import { LEARN_V2_POST_SEAL_TEACHING_VERSION } from '~~/shared/learn-v2-assessment-disclosure'
import type { LearnCanvasCheckReceipt } from '~~/shared/learn-v2-today-check'
import { useAdaptiveResponseDraft } from '~/composables/useAdaptiveResponseDraft'
import { isVerificationIncomplete, useVerificationRetry } from '~/composables/useVerificationRetry'
import {
  LEARN_CANVAS_CHECK_API_VERSION, canvasCheckEndpoints as endpoints, canvasCheckLocked, canvasCheckPostSealId, canvasCheckResponseTarget, canvasCheckScoreArgs,
  canvasCheckStage, canvasCheckStartArgs, canvasCheckSubmitArgs, canvasCheckTeachingReference,
  type CanvasCheckBinding, type CanvasCheckReceiptKind,
} from '~/utils/learn-canvas-check'

const MAX_ANSWER_LENGTH = 12_000

function checkAliases(binding: CanvasCheckBinding) {
  const postSeal = binding.receipt?.postSealReference?.assessmentOpportunityId
  return [
    binding.assessmentOpportunityId && `check:${binding.assessmentOpportunityId}`,
    postSeal && `check:${postSeal}`,
    binding.receipt && `reference:${binding.receipt.reference}`,
    binding.submissionId && `submission:${binding.submissionId}`,
  ].filter((alias): alias is string => Boolean(alias))
}

export function useStableCheckIdentity(binding: () => CanvasCheckBinding | null | undefined) {
  let current: { key: string, aliases: Set<string> } | null = null
  return computed(() => {
    const value = binding()
    if (!value) {
      current = null
      return null
    }
    const aliases = checkAliases(value)
    if (current && aliases.some(alias => current!.aliases.has(alias))) {
      for (const alias of aliases) current.aliases.add(alias)
      return current.key
    }
    current = { key: aliases[0] ?? 'check', aliases: new Set(aliases) }
    return current.key
  })
}
export type CanvasCheckHelpKind = 'hint' | 'worked_example'
export type CanvasCheckCitationRequest = { postSealReference: { version: typeof LEARN_V2_POST_SEAL_TEACHING_VERSION, assessmentOpportunityId: string }, sourceRef: string }
export type CanvasCheckView =
  | { kind: 'loading' }
  | { kind: 'unavailable' }
  | { kind: 'entry' }
  | { kind: 'open', question: string | null }
  | { kind: 'receipt', receipt: CanvasCheckReceiptKind, answer: string | null, acceptedAt: number | null }

type AvailableWork = NonNullable<Extract<LearnV2ResponseState, { status: 'available' }>['work']>
type LocalReceipt = { submissionId: string, acceptedAt: number, answer: string }
type SubmitFailure = 'offline' | 'request' | null
type PracticeHelpContent = Extract<LearnV2PracticeAssistanceAuthorization, { status: 'authorized' }>['content']

function commandKey(prefix: string) {
  return `${prefix}-${crypto.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`}`
}

function bodyText(work: { body: AvailableWork['body'] | LearnCanvasCheckReceipt['body'] } | null) {
  return work?.body.bodyAvailability === 'available' && work.body.payload.kind === 'text' ? work.body.payload.text : null
}

export function useCanvasCheckLock(binding: () => CanvasCheckBinding | null | undefined) {
  const locked = computed(() => canvasCheckLocked(binding()))
  const open = computed(() => {
    const value = binding()
    return Boolean(value && !value.receipt && value.phase === 'test_open' && value.question && value.submit)
  })
  return { locked, open }
}

export function useCanvasCheck(options: {
  ownerId: string
  threadId: string
  binding: () => CanvasCheckBinding
  isOnline: Readonly<Ref<boolean>>
}) {
  const postSealId = computed(() => canvasCheckPostSealId(options.binding()))
  const draftIdentity = postSealId.value
  const serverReceipt = computed(() => options.binding().receipt)

  const local = shallowRef<LocalReceipt | null>(null)
  const submissionId = computed(() => options.binding().submissionId ?? local.value?.submissionId ?? null)
  const workQuery = useSkippableConvexQuery(endpoints.responseState, () => {
    const id = options.binding().assessmentOpportunityId
    return import.meta.client && id && submissionId.value ? canvasCheckResponseTarget(id) : 'skip'
  })
  const canonicalWork = computed(() => {
    const value = workQuery.data.value
    return value?.status === 'available' ? value.work : null
  })
  const work = computed(() => canonicalWork.value?.submissionId === submissionId.value ? canonicalWork.value : null)
  const canonicalAnswer = computed(() => {
    if (workQuery.data.value) return { text: bodyText(work.value) }
    if (serverReceipt.value) return { text: bodyText(serverReceipt.value) }
    return null
  })

  const attachMutation = import.meta.client ? useConvexMutation(endpoints.start) : { mutate: async () => undefined }
  const submitMutation = import.meta.client ? useConvexMutation(endpoints.submit) : { mutate: async () => undefined }
  const acceptPracticeMutation = import.meta.client ? useConvexMutation(endpoints.submitPractice) : { mutate: async () => undefined }
  const scoreAction = import.meta.client ? useConvexAction(endpoints.score) : { mutate: async () => undefined }
  const authorizePracticeMutation = import.meta.client ? useConvexMutation(endpoints.authorizeHelp) : { mutate: async () => undefined }
  const openPracticeMutation = import.meta.client ? useConvexMutation(endpoints.openPractice) : { mutate: async () => undefined }
  const publishFeedbackMutation = import.meta.client ? useConvexMutation(endpoints.publishFeedback) : { mutate: async () => undefined }

  const answer = ref('')
  const confidence = ref<number | null>(null)
  const answerMissing = ref(false)
  const confidenceMissing = ref(false)
  const submitFailure = ref<SubmitFailure>(null)
  const startFailed = ref(false)
  const startRefused = ref(false)
  const scoreFailed = ref(false)
  const busy = ref(false)

  let submitKey: string | null = null
  let submitPayload: string | null = null
  const submitRetry = useVerificationRetry(options.isOnline)
  let startKey: string | null = null
  let scoreRequestedFor: string | null = null

  const view = computed<CanvasCheckView>(() => {
    const stage = canvasCheckStage(options.binding(), { work: canonicalWork.value, localSubmissionId: local.value?.submissionId ?? null, scoreFailed: scoreFailed.value })
    if (stage.kind !== 'receipt') return stage
    return {
      kind: 'receipt', receipt: stage.receipt,
      answer: canonicalAnswer.value ? canonicalAnswer.value.text : local.value?.answer ?? null,
      acceptedAt: work.value?.acceptedAt ?? serverReceipt.value?.acceptedAt ?? local.value?.acceptedAt ?? null,
    }
  })

  const sealed = computed(() => view.value.kind === 'receipt')
  const draftKey = draftIdentity ? `learn-response:${options.ownerId}:${options.threadId}:check:${draftIdentity}` : null
  const { restored } = useAdaptiveResponseDraft(draftKey, answer, sealed, confidence)
  const convex = import.meta.client ? useConvex() : null

  function storedDraft(key: string) {
    try { return sessionStorage.getItem(key) !== null }
    catch { return false }
  }
  function dropDraft(key: string) {
    try { sessionStorage.removeItem(key) }
    catch { return }
  }

  onScopeDispose(() => {
    if (!draftKey || !draftIdentity || !convex || !storedDraft(draftKey)) return
    const key = draftKey
    if (submissionId.value || serverReceipt.value) return dropDraft(key)
    void Promise.resolve(convex.query(endpoints.responseState, canvasCheckResponseTarget(draftIdentity)))
      .then((state) => { if (state?.status === 'available' && state.state === 'accepted') dropDraft(key) })
      .catch(() => undefined)
  })

  const hasSealedReceipt = computed(() => Boolean(postSealId.value) && view.value.kind === 'receipt' && submissionId.value !== null)
  const teachingReference = computed(() => canvasCheckTeachingReference(postSealId.value ?? ''))
  const teachingQuery = useSkippableConvexQuery(endpoints.teaching, () => import.meta.client && hasSealedReceipt.value ? teachingReference.value : 'skip')
  const teaching = computed(() => {
    const value = teachingQuery.data.value
    return hasSealedReceipt.value && value?.status === 'available' ? value : null
  })
  const canTeachSeparateCase = computed(() => Boolean(teaching.value))
  const invalidBySource = computed(() => {
    const current = work.value
    if (!current) return serverReceipt.value?.body.bodyAvailability === 'unavailable' && serverReceipt.value.body.reasonCode === 'evidence_unavailable'
    return current.body.bodyAvailability !== 'available'
      || current.validitySnapshot.exclusionReasons.some(reason => reason === 'evidence_unavailable' || reason === 'pins_mismatch')
  })
  const availability = computed(() => teaching.value?.availability ?? null)
  const feedbackPublishing = computed(() => availability.value?.feedback === 'feedback_publishing')
  const MAX_PUBLISH_ATTEMPTS = 3
  const feedbackPublishBusy = ref(false)
  const publishAttempts = ref(0)
  const publishFor = ref<string | null>(null)
  const feedbackStalled = computed(() => feedbackPublishing.value && !feedbackPublishBusy.value
    && publishFor.value === submissionId.value && publishAttempts.value >= MAX_PUBLISH_ATTEMPTS)
  const teachingSettled = computed(() => hasSealedReceipt.value && (teachingQuery.data.value?.status === 'unavailable'
    || availability.value?.feedback === 'available' || availability.value?.feedback === 'unavailable' || feedbackStalled.value))
  const feedback = computed(() => {
    const current = view.value
    return current.kind === 'receipt' && (current.receipt === 'passed' || current.receipt === 'not_yet') ? teaching.value?.feedback ?? null : null
  })
  const lesson = computed(() => {
    const current = view.value
    return current.kind === 'receipt' && current.receipt === 'not_yet' ? teaching.value?.lesson ?? null : null
  })
  const lessonUnavailable = computed(() => {
    const current = view.value
    return current.kind === 'receipt' && current.receipt === 'not_yet' && teachingSettled.value && !lesson.value
  })
  const practice = computed(() => canTeachSeparateCase.value && availability.value?.practice.status === 'available' ? teaching.value?.practice ?? null : null)
  const practiceOffered = computed(() => canTeachSeparateCase.value
    && (availability.value?.practice.status === 'available' || availability.value?.practice.status === 'not_opened'))
  const help = computed(() => practice.value ? availability.value?.help ?? null : null)

  async function start() {
    const binding = options.binding()
    const attach = binding.start
    if (view.value.kind !== 'entry' || busy.value || startRefused.value || !options.isOnline.value) return
    startFailed.value = false
    const args = canvasCheckStartArgs(binding, startKey ??= commandKey('adaptive-canvas-check-start'))
    if (!attach || !args) {
      startFailed.value = true
      startRefused.value = true
      return
    }
    busy.value = true
    const stillCurrent = () => {
      const latest = options.binding().start
      return latest?.studySessionId === attach.studySessionId && latest.expectedSessionRevision === attach.expectedSessionRevision
    }
    try {
      const result = await attachMutation.mutate(args)
      if (result?.kind !== 'attached') {
        startKey = null
        if (stillCurrent()) {
          startFailed.value = true
          startRefused.value = true
        }
      }
    }
    catch { if (stillCurrent()) startFailed.value = true }
    finally { busy.value = false }
  }

  function validate() {
    const text = answer.value.trim()
    answerMissing.value = text.length === 0
    confidenceMissing.value = confidence.value === null
    return !answerMissing.value && !confidenceMissing.value && text.length <= MAX_ANSWER_LENGTH
  }

  async function score(id: string) {
    if (!options.isOnline.value || busy.value) return
    busy.value = true
    scoreFailed.value = false
    scoreRequestedFor = id
    const binding = options.binding()
    const requestedPhase = binding.phase
    const stillCurrent = () => options.binding().phase === requestedPhase && submissionId.value === id
    try {
      const result = await scoreAction.mutate(canvasCheckScoreArgs(binding, id))
      if (result?.kind !== 'accepted' && stillCurrent()) scoreFailed.value = true
    }
    catch { if (stillCurrent()) scoreFailed.value = true }
    finally { busy.value = false }
  }

  async function submit() {
    if (view.value.kind !== 'open' || busy.value) return { sealed: false }
    if (!validate()) return { sealed: false }
    const text = answer.value.trim()
    submitFailure.value = null
    if (!options.isOnline.value) {
      submitFailure.value = 'offline'
      return { sealed: false }
    }
    const fingerprint = JSON.stringify([text, confidence.value])
    if (fingerprint !== submitPayload) {
      submitKey = commandKey('adaptive-canvas-check-submit')
      submitPayload = fingerprint
    }
    busy.value = true
    let id: string | null = null
    const opportunityId = options.binding().assessmentOpportunityId
    try {
      const args = canvasCheckSubmitArgs(options.binding(), { response: text, confidence: confidence.value!, idempotencyKey: submitKey! })
      const receipt = args ? await submitRetry.run(() => submitMutation.mutate(args)) : undefined
      if (submitRetry.disposed() || options.binding().assessmentOpportunityId !== opportunityId) return { sealed: false }
      if (isVerificationIncomplete(receipt)) {
        if (view.value.kind === 'open' && !options.binding().submissionId) submitFailure.value = options.isOnline.value ? 'request' : 'offline'
      }
      else if (receipt?.kind === 'accepted' && 'phase' in receipt && receipt.phase === 'submitted_sealed' && receipt.version === LEARN_V2_RESPONSE_CONTRACT_VERSION) {
        local.value = { submissionId: receipt.submissionId, acceptedAt: receipt.acceptedAt, answer: text }
        id = receipt.submissionId
      }
      else {
        submitKey = null
        submitPayload = null
        if (options.binding().submissionId) return { sealed: false }
        if (receipt?.kind === 'rejected' && receipt.reasonCode === 'empty_response') answerMissing.value = true
        else if (receipt?.kind === 'rejected' && receipt.reasonCode === 'confidence_required') confidenceMissing.value = true
        else if (receipt?.kind !== 'rejected' || (receipt.reasonCode !== 'already_accepted' && receipt.reasonCode !== 'idempotency_conflict')) submitFailure.value = 'request'
      }
    }
    catch {
      if (!submitRetry.disposed() && options.binding().assessmentOpportunityId === opportunityId && !options.binding().submissionId) submitFailure.value = 'request'
    }
    finally { busy.value = false }
    if (id && !submitRetry.disposed()) void score(id)
    return { sealed: id !== null }
  }

  watch(() => [view.value.kind === 'open', options.binding().assessmentOpportunityId, options.binding().submissionId].join(':'), () => submitRetry.cancel())

  function retryScore() {
    const id = submissionId.value
    if (id) void score(id)
  }

  watch([() => options.binding().phase, submissionId, options.isOnline, busy], ([phase, id, online, working]) => {
    if (phase === 'submitted_sealed' && id && online && !working && scoreRequestedFor !== id) void score(id)
  }, { flush: 'post', immediate: true })

  const PUBLISH_RETRY_MS = 2000
  let publishRecoveryPending = false
  let publishDisposed = false
  let publishRetry: ReturnType<typeof setTimeout> | null = null

  function clearPublishRetry() {
    if (publishRetry) clearTimeout(publishRetry)
    publishRetry = null
  }

  async function publishFeedback(id: string) {
    clearPublishRetry()
    if (publishFor.value !== id) {
      publishFor.value = id
      publishAttempts.value = 0
    }
    if (publishAttempts.value >= MAX_PUBLISH_ATTEMPTS) return
    publishAttempts.value += 1
    feedbackPublishBusy.value = true
    try { await Promise.resolve().then(() => publishFeedbackMutation.mutate(teachingReference.value)).catch(() => undefined) }
    finally {
      feedbackPublishBusy.value = false
      if (publishDisposed) clearPublishRetry()
      else if (publishRecoveryPending) requestPublication()
      else if (feedbackPublishing.value && submissionId.value === id && options.isOnline.value && publishAttempts.value < MAX_PUBLISH_ATTEMPTS) {
        publishRetry = setTimeout(() => {
          publishRetry = null
          requestPublication()
        }, PUBLISH_RETRY_MS * publishAttempts.value)
      }
    }
  }

  function requestPublication() {
    if (publishDisposed) return
    const id = submissionId.value
    if (!feedbackPublishing.value || !id || !options.isOnline.value) {
      publishRecoveryPending = false
      clearPublishRetry()
      return
    }
    if (feedbackPublishBusy.value) {
      publishRecoveryPending = true
      return
    }
    publishRecoveryPending = false
    void publishFeedback(id)
  }

  watch([feedbackPublishing, submissionId, options.isOnline], requestPublication, { flush: 'post', immediate: true })
  onScopeDispose(() => {
    publishDisposed = true
    publishRecoveryPending = false
    clearPublishRetry()
  })

  const practiceAnswer = ref('')
  const practiceMissing = ref(false)
  const practiceBusy = ref(false)
  const practiceFailed = ref(false)
  const practiceAcceptedHere = ref(false)
  const practiceStateQuery = useSkippableConvexQuery(endpoints.responseState, () => import.meta.client && practice.value
    ? { version: LEARN_CANVAS_CHECK_API_VERSION, target: { responseSlotId: practice.value.responseSlotId as never } }
    : 'skip')
  const practiceAcceptedOnServer = computed(() => {
    const value = practiceStateQuery.data.value
    return Boolean(practice.value) && value?.status === 'available' && value.state === 'accepted'
  })
  const practiceSaved = computed(() => practiceAcceptedHere.value || practiceAcceptedOnServer.value)
  watch(practiceAcceptedOnServer, accepted => { if (accepted) practiceFailed.value = false })
  useAdaptiveResponseDraft(draftIdentity ? `learn-response:${options.ownerId}:${options.threadId}:practice:${draftIdentity}` : null, practiceAnswer, practiceSaved)
  const cachedAssistance = shallowRef<{ content: PracticeHelpContent, responseSlotId: string, revision: number } | null>(null)
  const assistance = computed(() => {
    const cached = cachedAssistance.value
    const current = practice.value
    if (!cached || !current || cached.responseSlotId !== current.responseSlotId || cached.revision !== current.revision) return null
    const state = help.value?.[cached.content.kind]
    return state?.status === 'unavailable' && state.reasonCode !== 'help_limit_reached' ? null : cached.content
  })
  const assistanceDenied = ref(false)
  const assistanceLimit = ref(false)
  const practiceOpening = ref(false)
  const practiceOpenFailed = ref(false)
  let autoOpenedFor: string | null = null
  const helpKeys = new Map<string, string>()
  let practiceKey: string | null = null
  let practicePayload: string | null = null
  const practiceRetry = useVerificationRetry(options.isOnline)
  watch(() => practice.value ? `${practice.value.responseSlotId}:${practice.value.revision}` : null, () => {
    practiceRetry.cancel()
    practiceKey = null
    practicePayload = null
  })

  async function openPractice() {
    if (practice.value) return true
    if (!practiceOffered.value || practiceOpening.value || !options.isOnline.value) return false
    practiceOpening.value = true
    practiceOpenFailed.value = false
    try {
      const result = await openPracticeMutation.mutate(teachingReference.value)
      const opened = result?.status === 'available' && result.availability.practice.status === 'available' && result.practice !== null
      if (!opened && !practice.value) practiceOpenFailed.value = true
      return opened || Boolean(practice.value)
    }
    catch {
      if (!practice.value) practiceOpenFailed.value = true
      return Boolean(practice.value)
    }
    finally { practiceOpening.value = false }
  }

  watch(practice, (current) => { if (current) practiceOpenFailed.value = false })

  watch([() => view.value.kind === 'receipt' ? view.value.receipt : null, () => availability.value?.practice.status, submissionId, options.isOnline, practiceOpening], ([receipt, status, id, online, opening]) => {
    if (receipt === 'saved' && status === 'not_opened' && id && online && !opening && canTeachSeparateCase.value && autoOpenedFor !== id) {
      autoOpenedFor = id
      void openPractice()
    }
  }, { flush: 'post', immediate: true })

  async function submitPractice() {
    const current = practice.value
    const text = practiceAnswer.value.trim()
    practiceMissing.value = text.length === 0
    if (!current || !text || practiceBusy.value || practiceSaved.value || !options.isOnline.value) return
    if (text !== practicePayload) {
      practiceKey = commandKey('adaptive-canvas-check-practice')
      practicePayload = text
    }
    practiceBusy.value = true
    practiceFailed.value = false
    const stale = () => practiceRetry.disposed() || practice.value?.responseSlotId !== current.responseSlotId || practice.value.revision !== current.revision
    const args = {
      version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
      idempotencyKey: practiceKey!,
      response: { target: { responseSlotId: current.responseSlotId }, expectedRevision: current.revision, payload: { kind: 'text' as const, text } },
    }
    try {
      const receipt = await practiceRetry.run(() => acceptPracticeMutation.mutate(args))
      if (stale()) return
      if (receipt?.kind === 'accepted' || (receipt?.kind === 'rejected' && receipt.reasonCode === 'already_accepted')) practiceAcceptedHere.value = true
      else if (isVerificationIncomplete(receipt)) practiceFailed.value = true
      else {
        practiceKey = null
        practicePayload = null
        practiceFailed.value = true
      }
    }
    catch { if (!stale()) practiceFailed.value = true }
    finally { practiceBusy.value = false }
  }

  async function requestAssistance(kind: CanvasCheckHelpKind) {
    const current = practice.value
    if (!current || practiceBusy.value || !options.isOnline.value) return
    const helpKey = `${kind}:${current.revision}`
    const idempotencyKey = helpKeys.get(helpKey) ?? commandKey('adaptive-canvas-check-help')
    helpKeys.set(helpKey, idempotencyKey)
    practiceBusy.value = true
    assistanceDenied.value = false
    assistanceLimit.value = false
    try {
      const result = await authorizePracticeMutation.mutate({
        ...teachingReference.value,
        target: { responseSlotId: current.responseSlotId }, expectedRevision: current.revision, kind, idempotencyKey,
      })
      if (result?.status === 'authorized' && result.content.kind === kind) {
        cachedAssistance.value = { content: result.content, responseSlotId: current.responseSlotId, revision: current.revision }
      }
      else {
        helpKeys.delete(helpKey)
        if (result?.status === 'denied' && result.reasonCode === 'help_limit_reached') assistanceLimit.value = true
        else {
          if (result?.status === 'denied') cachedAssistance.value = null
          assistanceDenied.value = true
        }
      }
    }
    catch { assistanceDenied.value = true }
    finally { practiceBusy.value = false }
  }

  function citationRequest(sourceRef: string): CanvasCheckCitationRequest | null {
    const id = postSealId.value
    return id ? { postSealReference: { version: LEARN_V2_POST_SEAL_TEACHING_VERSION, assessmentOpportunityId: id }, sourceRef } : null
  }

  return {
    view, answer, confidence, answerMissing, confidenceMissing, submitFailure, startFailed, startRefused, busy, restored,
    canTeachSeparateCase, invalidBySource, feedback, feedbackPublishing, feedbackStalled, lesson, lessonUnavailable, practice, practiceOffered, help,
    practiceAnswer, practiceMissing, practiceBusy, practiceFailed, practiceSaved, practiceOpening, practiceOpenFailed,
    assistance, assistanceDenied, assistanceLimit, citationRequest,
    start, submit, retryScore, openPractice, submitPractice, requestAssistance,
  }
}
