export type RevisionReplacementKind = 'blueprint_replacement' | 'plan_reflow'

export type RevisionReplacementHostKind = 'today' | 'canvas' | 'draft'

export type RevisionReplacementBlockerKind =
  | 'open_session'
  | 'pending_result'
  | 'retryable_failure'
  | 'unconfirmed_outcome'
  | 'booked_check'

export type RevisionReplacementProtectedWorkKind =
  | 'admitted_session'
  | 'opened_assessment'
  | 'sealed_submission'
  | 'calibration_scoring'

export type RevisionReplacementEarnedObligationKind =
  | 'retained_check'
  | 'measurement_cold'
  | 'measurement_day7'
  | 'measurement_day30'

export type RevisionReplacementBlockerReference =
  | {
    kind: 'protected_work'
    linkId: string
    workKind: RevisionReplacementProtectedWorkKind
    studySessionId?: string
    assessmentOpportunityId?: string
    submissionId?: string
    scoringJobId?: string
  }
  | {
    kind: 'earned_obligation'
    obligationId: string
    obligationKind: RevisionReplacementEarnedObligationKind
    status: 'earned_unmaterialized' | 'materialized'
    blueprintRevisionId: string
    objectiveId: string
    assessmentOpportunityId?: string
    assignmentId?: string
  }
  | {
    kind: 'live_session'
    studySessionId: string
    studyPlanRevisionId: string
    status: string
  }
  | {
    kind: 'assessment_opportunity'
    assessmentOpportunityId: string
    blueprintRevisionId: string
    objectiveId: string
    phase: string
    purposeKind: string
    studySessionId?: string
    submissionId?: string
  }
  | {
    kind: 'scoring_job'
    scoringJobId: string
    jobType: 'mastery_scoring' | 'calibration_scoring' | 'sealed_response_scoring'
    status: string
    assessmentOpportunityId?: string
    submissionId?: string
  }
  | {
    kind: 'measurement_assignment'
    assignmentId: string
    blueprintRevisionId: string
    objectiveId: string
    horizon: 'cold' | 'day7' | 'day30'
  }
  | {
    kind: 'plan_work_pin'
    pinId: string
    studySessionId?: string
    assessmentOpportunityId?: string
  }
  | {
    kind: 'today_admission'
    assessmentOpportunityId: string
    studySessionId: string
  }

export interface RevisionReplacementDeferredDecision {
  status: 'blocked'
  code: 'revision_replacement_deferred'
  policyVersion?: string
  learningVoidId?: string
  replacementKind?: RevisionReplacementKind
  guardRevision?: number | null
  reasonCodes: readonly string[]
  blockingReferences: readonly RevisionReplacementBlockerReference[]
}

export interface RevisionReplacementAllowedDecision {
  status: 'allowed'
  policyVersion?: string
  learningVoidId?: string
  replacementKind?: RevisionReplacementKind
  guardRevision?: number | null
  reasonCodes?: readonly string[]
  blockingReferences?: readonly RevisionReplacementBlockerReference[]
}

export interface RevisionReplacementReflowDeferred {
  status: 'deferred' | 'feasible'
  code?: 'revision_replacement_deferred'
  reasonCodes?: readonly string[]
  blockingSessionIds?: readonly string[]
  activePlanPreserved?: boolean
}

/**
 * Optional learner-safe display metadata carried alongside D6's deferred decision.
 * Addresses decision.md open questions #3 (learner-safe blocker details) and #4 (server-supplied booked-check date)
 * without inventing or mutating backend contracts.
 */
export interface RevisionReplacementBlockerDisplay {
  referenceIndex?: number
  studySessionId?: string
  assessmentOpportunityId?: string
  submissionId?: string
  scoringJobId?: string
  obligationId?: string
  assignmentId?: string
  linkId?: string
  pinId?: string
  kind?: RevisionReplacementBlockerKind
  title?: string
  topicLabel?: string
  startedLabel?: string
  savedDateLabel?: string
  scheduledDateLabel?: string
  scheduledDateShortLabel?: string
  recheckLabel?: string
}

export interface RevisionReplacementRecoveryEnvelope {
  decision?: RevisionReplacementDeferredDecision | RevisionReplacementAllowedDecision | RevisionReplacementReflowDeferred | null
  status?: 'blocked' | 'allowed' | 'conflict' | 'error'
  replacementKind?: RevisionReplacementKind
  learningVoidId?: string | null
  guardRevision?: number | null
  blockers?: readonly RevisionReplacementBlockerDisplay[]
  displayByReference?: readonly RevisionReplacementBlockerDisplay[]
  recheckLabel?: string | null
  keepStudyingHref?: string | null
}

export interface RevisionReplacementBlockerIdentity {
  studySessionId: string | null
  assessmentOpportunityId: string | null
  submissionId: string | null
  scoringJobId: string | null
  obligationId: string | null
  assignmentId: string | null
  linkId: string | null
  pinId: string | null
}

export interface RevisionReplacementBlockerItem {
  key: string
  index: number
  kind: RevisionReplacementBlockerKind
  actionKind: 'resume' | 'retry' | null
  title: string | null
  topicLabel: string | null
  startedLabel: string | null
  scheduledDateLabel: string | null
  scheduledDateShortLabel: string | null
  recheckLabel: string | null
  reference: RevisionReplacementBlockerReference | null
  identity: RevisionReplacementBlockerIdentity
  cardHeading: string
  cardBody: string
  cardBodyOffline: string
  cardFollowUp: string | null
  listTitle: string
  listStatusLine: string
  cardActionLabel: string | null
  listActionLabel: string | null
}

export interface RevisionReplacementActionDetail {
  action: 'resume' | 'retry' | 'reload' | 'accept'
  host: RevisionReplacementHostKind
  replacementKind: RevisionReplacementKind
  learningVoidId: string | null
  guardRevision: number | null
  studySessionId: string | null
  sessionRevision: number | null
  contentRevision: number | null
  assessmentOpportunityId: string | null
  submissionId: string | null
  blocker: RevisionReplacementBlockerItem | null
}

export type RevisionReplacementIconKind =
  | RevisionReplacementBlockerKind
  | 'ready'
  | 'conflict'
  | 'error'

export interface RevisionReplacementViewModel {
  mode: 'blocked' | 'ready' | 'conflict' | 'error'
  replacementKind: RevisionReplacementKind
  subjectNoun: 'map' | 'plan'
  learningVoidId: string | null
  guardRevision: number | null
  eyebrow: string
  heading: string
  body: string
  bodyOffline: string
  followUp: string | null
  icon: RevisionReplacementIconKind
  blockers: readonly RevisionReplacementBlockerItem[]
  leadIndex: number
  leadBlocker: RevisionReplacementBlockerItem | null
  remainingCount: number
  remainingLine: string | null
  dialogHeading: string
  dialogDescription: string
  primaryAction: {
    kind: 'resume' | 'retry' | 'reload'
    label: string
    variant: 'primary' | 'outline'
  } | null
  barLockLine: string | null
  defaultAcceptLabel: string
  keepStudyingHref: string | null
}

const CONFLICT_REASON_CODES = new Set([
  'stale_guard_revision',
  'guard_revision_mismatch',
  'blueprint_revision_mismatch',
  'study_plan_identity_ambiguous',
  'active_plan_pointer_invalid',
  'unverified_guard_tracking',
  'direct_supersession_forbidden',
  'idempotency_conflict',
  'unopened_check_reflow_authority_unavailable',
  'protected_work_tracking_overflow',
  'earned_obligation_tracking_overflow',
  'carried_session_tracking_overflow',
  'session_inventory_overflow',
  'dedicated_session_inventory_overflow',
  'assessment_opportunity_tracking_overflow',
  'scoring_job_tracking_overflow',
  'measurement_assignment_tracking_overflow',
  'plan_work_pin_tracking_overflow',
  'today_admission_tracking_overflow',
  'generation_job_fencing_overflow',
])

const UNCONFIRMED_REASON_CODES = new Set([
  'active_ambiguous_scoring_outcome',
  'active_ambiguous_calibration_scoring',
  'active_unresolved_provider_reservation',
  'provider_outcome_requires_reconciliation',
  'reconciliation_required',
])

const RETRYABLE_REASON_CODES = new Set([
  'active_retryable_scoring_failure',
  'active_failed_unsettled_scoring_job',
  'active_failed_unsettled_calibration_job',
  'retryable_failure',
])

const PENDING_REASON_CODES = new Set([
  'active_sealed_submission',
  'active_scoring_pending',
  'active_mastery_scoring',
  'active_calibration_scoring',
  'active_sealed_response_scoring',
  'sealed_submission_scoring_unresolved',
  'unresolved_submission_without_attempt',
  'scored_opportunity_missing_attempt',
  'unfenced_scoring_job',
  'scoring_pending',
  'protected_work_unresolved',
])

const OPEN_SESSION_REASON_CODES = new Set([
  'active_in_progress_session',
  'in_progress_session_active',
  'active_admitted_session',
  'active_opened_assessment',
  'opened_assessment_active',
  'active_assessment_open',
  'active_assessment_delivered',
  'active_today_admission',
  'active_plan_work_pin',
])

const BOOKED_CHECK_REASON_CODES = new Set([
  'outstanding_retained_check',
  'unmaterialized_retained_check',
  'outstanding_retained_transfer',
  'outstanding_measurement_cold',
  'unmaterialized_measurement_cold',
  'outstanding_measurement_day7',
  'unmaterialized_measurement_day7',
  'outstanding_measurement_day30',
  'unmaterialized_measurement_day30',
  'outstanding_measurement_delayed',
  'obligation_window_violation',
  'obligation_remapping_unavailable',
])

const VALID_BLOCKER_KINDS = new Set<RevisionReplacementBlockerKind>([
  'open_session',
  'pending_result',
  'retryable_failure',
  'unconfirmed_outcome',
  'booked_check',
])

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

const SAFE_HREF_ORIGIN = 'https://budds.invalid'

function hasControlOrBackslash(value: string): boolean {
  for (const character of value) {
    const code = character.charCodeAt(0)
    if (code <= 0x1F || code === 0x7F || character === '\\') return true
  }
  return false
}

function cleanSafeRelativeHref(value: unknown): string | null {
  if (typeof value !== 'string' || hasControlOrBackslash(value)) return null
  const trimmed = value.trim()
  if (!trimmed.startsWith('/') || trimmed.startsWith('//')) return null
  try {
    const url = new URL(trimmed, SAFE_HREF_ORIGIN)
    if (url.origin !== SAFE_HREF_ORIGIN || url.username || url.password) return null
    return `${url.pathname}${url.search}${url.hash}`
  }
  catch {
    return null
  }
}

function cleanText(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : null
}

function cleanStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
}

function cleanReplacementKind(value: unknown): RevisionReplacementKind | null {
  if (value === 'blueprint_replacement' || value === 'plan_reflow') return value
  return null
}

function cleanGuardRevision(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function isValidBlockerKind(value: unknown): value is RevisionReplacementBlockerKind {
  return typeof value === 'string' && VALID_BLOCKER_KINDS.has(value as RevisionReplacementBlockerKind)
}

function parseBlockerReference(raw: unknown): RevisionReplacementBlockerReference | null {
  if (!isRecord(raw) || typeof raw.kind !== 'string') return null
  switch (raw.kind) {
    case 'protected_work': {
      const linkId = cleanText(raw.linkId)
      const workKind = raw.workKind
      if (!linkId || (workKind !== 'admitted_session' && workKind !== 'opened_assessment' && workKind !== 'sealed_submission' && workKind !== 'calibration_scoring')) {
        return null
      }
      return {
        kind: 'protected_work',
        linkId,
        workKind,
        ...(cleanText(raw.studySessionId) ? { studySessionId: cleanText(raw.studySessionId)! } : {}),
        ...(cleanText(raw.assessmentOpportunityId) ? { assessmentOpportunityId: cleanText(raw.assessmentOpportunityId)! } : {}),
        ...(cleanText(raw.submissionId) ? { submissionId: cleanText(raw.submissionId)! } : {}),
        ...(cleanText(raw.scoringJobId) ? { scoringJobId: cleanText(raw.scoringJobId)! } : {}),
      }
    }
    case 'earned_obligation': {
      const obligationId = cleanText(raw.obligationId)
      const obligationKind = raw.obligationKind
      const status = raw.status
      const blueprintRevisionId = cleanText(raw.blueprintRevisionId)
      const objectiveId = cleanText(raw.objectiveId)
      if (
        !obligationId
        || !blueprintRevisionId
        || !objectiveId
        || (obligationKind !== 'retained_check' && obligationKind !== 'measurement_cold' && obligationKind !== 'measurement_day7' && obligationKind !== 'measurement_day30')
        || (status !== 'earned_unmaterialized' && status !== 'materialized')
      ) {
        return null
      }
      return {
        kind: 'earned_obligation',
        obligationId,
        obligationKind,
        status,
        blueprintRevisionId,
        objectiveId,
        ...(cleanText(raw.assessmentOpportunityId) ? { assessmentOpportunityId: cleanText(raw.assessmentOpportunityId)! } : {}),
        ...(cleanText(raw.assignmentId) ? { assignmentId: cleanText(raw.assignmentId)! } : {}),
      }
    }
    case 'live_session': {
      const studySessionId = cleanText(raw.studySessionId)
      const studyPlanRevisionId = cleanText(raw.studyPlanRevisionId)
      const status = cleanText(raw.status)
      if (!studySessionId || !studyPlanRevisionId || !status) return null
      return { kind: 'live_session', studySessionId, studyPlanRevisionId, status }
    }
    case 'assessment_opportunity': {
      const assessmentOpportunityId = cleanText(raw.assessmentOpportunityId)
      const blueprintRevisionId = cleanText(raw.blueprintRevisionId)
      const objectiveId = cleanText(raw.objectiveId)
      const phase = cleanText(raw.phase)
      const purposeKind = cleanText(raw.purposeKind)
      if (!assessmentOpportunityId || !blueprintRevisionId || !objectiveId || !phase || !purposeKind) return null
      return {
        kind: 'assessment_opportunity',
        assessmentOpportunityId,
        blueprintRevisionId,
        objectiveId,
        phase,
        purposeKind,
        ...(cleanText(raw.studySessionId) ? { studySessionId: cleanText(raw.studySessionId)! } : {}),
        ...(cleanText(raw.submissionId) ? { submissionId: cleanText(raw.submissionId)! } : {}),
      }
    }
    case 'scoring_job': {
      const scoringJobId = cleanText(raw.scoringJobId)
      const jobType = raw.jobType
      const status = cleanText(raw.status)
      if (
        !scoringJobId
        || !status
        || (jobType !== 'mastery_scoring' && jobType !== 'calibration_scoring' && jobType !== 'sealed_response_scoring')
      ) {
        return null
      }
      return {
        kind: 'scoring_job',
        scoringJobId,
        jobType,
        status,
        ...(cleanText(raw.assessmentOpportunityId) ? { assessmentOpportunityId: cleanText(raw.assessmentOpportunityId)! } : {}),
        ...(cleanText(raw.submissionId) ? { submissionId: cleanText(raw.submissionId)! } : {}),
      }
    }
    case 'measurement_assignment': {
      const assignmentId = cleanText(raw.assignmentId)
      const blueprintRevisionId = cleanText(raw.blueprintRevisionId)
      const objectiveId = cleanText(raw.objectiveId)
      const horizon = raw.horizon
      if (!assignmentId || !blueprintRevisionId || !objectiveId || (horizon !== 'cold' && horizon !== 'day7' && horizon !== 'day30')) {
        return null
      }
      return { kind: 'measurement_assignment', assignmentId, blueprintRevisionId, objectiveId, horizon }
    }
    case 'plan_work_pin': {
      const pinId = cleanText(raw.pinId)
      if (!pinId) return null
      return {
        kind: 'plan_work_pin',
        pinId,
        ...(cleanText(raw.studySessionId) ? { studySessionId: cleanText(raw.studySessionId)! } : {}),
        ...(cleanText(raw.assessmentOpportunityId) ? { assessmentOpportunityId: cleanText(raw.assessmentOpportunityId)! } : {}),
      }
    }
    case 'today_admission': {
      const assessmentOpportunityId = cleanText(raw.assessmentOpportunityId)
      const studySessionId = cleanText(raw.studySessionId)
      if (!assessmentOpportunityId || !studySessionId) return null
      return { kind: 'today_admission', assessmentOpportunityId, studySessionId }
    }
    default:
      return null
  }
}

function parseBlockerDisplay(raw: unknown): RevisionReplacementBlockerDisplay | null {
  if (!isRecord(raw)) return null
  const display: RevisionReplacementBlockerDisplay = {}
  if (typeof raw.referenceIndex === 'number' && Number.isInteger(raw.referenceIndex) && raw.referenceIndex >= 0) {
    display.referenceIndex = raw.referenceIndex
  }
  const idFields = [
    'studySessionId',
    'assessmentOpportunityId',
    'submissionId',
    'scoringJobId',
    'obligationId',
    'assignmentId',
    'linkId',
    'pinId',
  ] as const
  for (const field of idFields) {
    const val = cleanText(raw[field])
    if (val) display[field] = val
  }
  if (isValidBlockerKind(raw.kind)) display.kind = raw.kind
  const textFields = [
    'title',
    'topicLabel',
    'startedLabel',
    'savedDateLabel',
    'scheduledDateLabel',
    'scheduledDateShortLabel',
    'recheckLabel',
  ] as const
  for (const field of textFields) {
    const val = cleanText(raw[field])
    if (val) display[field] = val
  }
  return Object.keys(display).length > 0 ? display : null
}

function extractIdentityFromReference(ref: RevisionReplacementBlockerReference): RevisionReplacementBlockerIdentity {
  return {
    studySessionId: 'studySessionId' in ref && ref.studySessionId ? ref.studySessionId : null,
    assessmentOpportunityId: 'assessmentOpportunityId' in ref && ref.assessmentOpportunityId ? ref.assessmentOpportunityId : null,
    submissionId: 'submissionId' in ref && ref.submissionId ? ref.submissionId : null,
    scoringJobId: 'scoringJobId' in ref && ref.scoringJobId ? ref.scoringJobId : null,
    obligationId: ref.kind === 'earned_obligation' ? ref.obligationId : null,
    assignmentId: 'assignmentId' in ref && ref.assignmentId ? ref.assignmentId : null,
    linkId: ref.kind === 'protected_work' ? ref.linkId : null,
    pinId: ref.kind === 'plan_work_pin' ? ref.pinId : null,
  }
}

function extractIdentityFromDisplay(display: RevisionReplacementBlockerDisplay | null): RevisionReplacementBlockerIdentity {
  return {
    studySessionId: display?.studySessionId ?? null,
    assessmentOpportunityId: display?.assessmentOpportunityId ?? null,
    submissionId: display?.submissionId ?? null,
    scoringJobId: display?.scoringJobId ?? null,
    obligationId: display?.obligationId ?? null,
    assignmentId: display?.assignmentId ?? null,
    linkId: display?.linkId ?? null,
    pinId: display?.pinId ?? null,
  }
}

function mergeIdentity(
  primary: RevisionReplacementBlockerIdentity,
  fallback: RevisionReplacementBlockerIdentity,
): RevisionReplacementBlockerIdentity {
  return {
    studySessionId: primary.studySessionId ?? fallback.studySessionId,
    assessmentOpportunityId: primary.assessmentOpportunityId ?? fallback.assessmentOpportunityId,
    submissionId: primary.submissionId ?? fallback.submissionId,
    scoringJobId: primary.scoringJobId ?? fallback.scoringJobId,
    obligationId: primary.obligationId ?? fallback.obligationId,
    assignmentId: primary.assignmentId ?? fallback.assignmentId,
    linkId: primary.linkId ?? fallback.linkId,
    pinId: primary.pinId ?? fallback.pinId,
  }
}

function referenceKey(ref: RevisionReplacementBlockerReference, index: number): string {
  switch (ref.kind) {
    case 'protected_work':
      return `protected_work:${ref.linkId}:${index}`
    case 'earned_obligation':
      return `earned_obligation:${ref.obligationId}:${index}`
    case 'live_session':
      return `live_session:${ref.studySessionId}:${index}`
    case 'assessment_opportunity':
      return `assessment_opportunity:${ref.assessmentOpportunityId}:${index}`
    case 'scoring_job':
      return `scoring_job:${ref.scoringJobId}:${index}`
    case 'measurement_assignment':
      return `measurement_assignment:${ref.assignmentId}:${index}`
    case 'plan_work_pin':
      return `plan_work_pin:${ref.pinId}:${index}`
    case 'today_admission':
      return `today_admission:${ref.assessmentOpportunityId}:${ref.studySessionId}:${index}`
  }
}

export function hasAnyEntityId(identity: RevisionReplacementBlockerIdentity): boolean {
  return Boolean(
    identity.studySessionId
    || identity.assessmentOpportunityId
    || identity.submissionId
    || identity.scoringJobId
    || identity.obligationId
    || identity.assignmentId
    || identity.linkId
    || identity.pinId,
  )
}

function emptyIdentity(): RevisionReplacementBlockerIdentity {
  return {
    studySessionId: null,
    assessmentOpportunityId: null,
    submissionId: null,
    scoringJobId: null,
    obligationId: null,
    assignmentId: null,
    linkId: null,
    pinId: null,
  }
}

function withHostFallbackIdentity(
  identity: RevisionReplacementBlockerIdentity,
  hostFallback: RevisionReplacementBlockerIdentity,
): RevisionReplacementBlockerIdentity {
  return hasAnyEntityId(identity) ? identity : hostFallback
}

const DISPLAY_ID_SPECIFICITY_ORDER = [
  'linkId',
  'obligationId',
  'scoringJobId',
  'assignmentId',
  'pinId',
  'submissionId',
  'assessmentOpportunityId',
  'studySessionId',
] as const

function isDisplayCompatibleForField(
  identity: RevisionReplacementBlockerIdentity,
  item: RevisionReplacementBlockerDisplay,
  fieldIndex: number,
  referenceIndex: number,
): boolean {
  if (item.referenceIndex !== undefined && item.referenceIndex !== referenceIndex) {
    return false
  }
  for (let idx = 0; idx < DISPLAY_ID_SPECIFICITY_ORDER.length; idx++) {
    const otherField = DISPLAY_ID_SPECIFICITY_ORDER[idx]!
    const identityVal = identity[otherField]
    const itemVal = item[otherField]
    if (identityVal && itemVal && identityVal !== itemVal) {
      return false
    }
    if (idx < fieldIndex && itemVal && identityVal !== itemVal) {
      return false
    }
  }
  return true
}

function matchDisplayForReference(
  ref: RevisionReplacementBlockerReference,
  index: number,
  displays: readonly RevisionReplacementBlockerDisplay[],
): RevisionReplacementBlockerDisplay | null {
  const indexMatch = displays.find(item => item.referenceIndex === index)
  if (indexMatch) return indexMatch

  const identity = extractIdentityFromReference(ref)
  for (let fieldIndex = 0; fieldIndex < DISPLAY_ID_SPECIFICITY_ORDER.length; fieldIndex++) {
    const field = DISPLAY_ID_SPECIFICITY_ORDER[fieldIndex]!
    const refVal = identity[field]
    if (!refVal) continue
    const match = displays.find(
      item => item[field] === refVal && isDisplayCompatibleForField(identity, item, fieldIndex, index),
    )
    if (match) return match
  }

  const positional = displays[index]
  if (positional && positional.referenceIndex === undefined && !hasAnyDisplayId(positional)) {
    return positional
  }
  return null
}

function matchDisplayForSessionId(
  sessionId: string,
  index: number,
  displays: readonly RevisionReplacementBlockerDisplay[],
): RevisionReplacementBlockerDisplay | null {
  const indexMatch = displays.find(item => item.referenceIndex === index)
  if (indexMatch) return indexMatch
  const identity: RevisionReplacementBlockerIdentity = {
    ...emptyIdentity(),
    studySessionId: sessionId,
  }
  const sessionFieldIndex = DISPLAY_ID_SPECIFICITY_ORDER.indexOf('studySessionId')
  const idMatch = displays.find(
    item =>
      item.studySessionId === sessionId
      && isDisplayCompatibleForField(identity, item, sessionFieldIndex, index),
  )
  if (idMatch) return idMatch
  const positional = displays[index]
  if (positional && positional.referenceIndex === undefined && !hasAnyDisplayId(positional)) {
    return positional
  }
  return null
}

function hasAnyDisplayId(display: RevisionReplacementBlockerDisplay): boolean {
  return Boolean(
    display.studySessionId
    || display.assessmentOpportunityId
    || display.submissionId
    || display.scoringJobId
    || display.obligationId
    || display.assignmentId
    || display.linkId
    || display.pinId,
  )
}

function classifyAssessmentOpportunityRef(
  ref: Extract<RevisionReplacementBlockerReference, { kind: 'assessment_opportunity' }>,
): RevisionReplacementBlockerKind {
  if (ref.phase === 'test_open') return 'open_session'
  if (ref.phase === 'retryable_failure') return 'retryable_failure'
  if (ref.phase === 'reconciliation_required') return 'unconfirmed_outcome'
  if (
    ref.phase === 'submitted_sealed'
    || ref.phase === 'scoring_pending'
    || ref.phase === 'scored_pass'
    || ref.phase === 'scored_fail'
    || Boolean(ref.submissionId)
  ) {
    return 'pending_result'
  }
  if (ref.purposeKind === 'retained_transfer' || ref.purposeKind === 'measurement_cold' || ref.purposeKind === 'measurement_delayed') {
    return 'booked_check'
  }
  return 'open_session'
}

function findCorrelatedOpportunity(
  allReferences: readonly RevisionReplacementBlockerReference[],
  ids: { assessmentOpportunityId?: string, submissionId?: string },
): Extract<RevisionReplacementBlockerReference, { kind: 'assessment_opportunity' }> | null {
  if (ids.assessmentOpportunityId) {
    const byOpp = allReferences.find(
      (item): item is Extract<RevisionReplacementBlockerReference, { kind: 'assessment_opportunity' }> =>
        item.kind === 'assessment_opportunity' && item.assessmentOpportunityId === ids.assessmentOpportunityId,
    )
    if (byOpp) return byOpp
  }
  if (ids.submissionId) {
    const bySub = allReferences.find(
      (item): item is Extract<RevisionReplacementBlockerReference, { kind: 'assessment_opportunity' }> =>
        item.kind === 'assessment_opportunity' && item.submissionId === ids.submissionId,
    )
    if (bySub) return bySub
  }
  return null
}

function findCorrelatedScoringJob(
  allReferences: readonly RevisionReplacementBlockerReference[],
  ids: { scoringJobId?: string, submissionId?: string, assessmentOpportunityId?: string },
): Extract<RevisionReplacementBlockerReference, { kind: 'scoring_job' }> | null {
  if (ids.scoringJobId) {
    const byJob = allReferences.find(
      (item): item is Extract<RevisionReplacementBlockerReference, { kind: 'scoring_job' }> =>
        item.kind === 'scoring_job' && item.scoringJobId === ids.scoringJobId,
    )
    if (byJob) return byJob
  }
  if (ids.submissionId) {
    const bySub = allReferences.find(
      (item): item is Extract<RevisionReplacementBlockerReference, { kind: 'scoring_job' }> =>
        item.kind === 'scoring_job' && item.submissionId === ids.submissionId,
    )
    if (bySub) return bySub
  }
  if (ids.assessmentOpportunityId) {
    const byOpp = allReferences.find(
      (item): item is Extract<RevisionReplacementBlockerReference, { kind: 'scoring_job' }> =>
        item.kind === 'scoring_job' && item.assessmentOpportunityId === ids.assessmentOpportunityId,
    )
    if (byOpp) return byOpp
  }
  return null
}

function classifyScoringJobRef(
  ref: Extract<RevisionReplacementBlockerReference, { kind: 'scoring_job' }>,
  allReferences: readonly RevisionReplacementBlockerReference[],
  reasonCodes: readonly string[],
): RevisionReplacementBlockerKind {
  if (ref.status === 'blocked' || ref.status === 'cancelled') {
    return 'unconfirmed_outcome'
  }
  const correlatedOpp = findCorrelatedOpportunity(allReferences, {
    assessmentOpportunityId: ref.assessmentOpportunityId,
    submissionId: ref.submissionId,
  })
  if (correlatedOpp) {
    return classifyAssessmentOpportunityRef(correlatedOpp)
  }
  if (ref.status === 'failed') {
    if (reasonCodes.includes('active_unresolved_provider_reservation')) {
      return 'unconfirmed_outcome'
    }
    return 'retryable_failure'
  }
  return 'pending_result'
}

function getExplainedSiblingCategories(
  allReferences: readonly RevisionReplacementBlockerReference[],
  reasonCodes: readonly string[],
): Set<RevisionReplacementBlockerKind> {
  const explained = new Set<RevisionReplacementBlockerKind>()
  for (const item of allReferences) {
    if (item.kind === 'assessment_opportunity') {
      explained.add(classifyAssessmentOpportunityRef(item))
    }
    else if (item.kind === 'scoring_job') {
      explained.add(classifyScoringJobRef(item, allReferences, reasonCodes))
    }
  }
  return explained
}

function classifyReferenceKind(
  ref: RevisionReplacementBlockerReference,
  allReferences: readonly RevisionReplacementBlockerReference[],
  reasonCodes: readonly string[],
  display: RevisionReplacementBlockerDisplay | null,
): RevisionReplacementBlockerKind {
  if (display?.kind) return display.kind
  switch (ref.kind) {
    case 'live_session':
    case 'today_admission':
      return 'open_session'
    case 'earned_obligation':
    case 'measurement_assignment':
      return 'booked_check'
    case 'assessment_opportunity':
      return classifyAssessmentOpportunityRef(ref)
    case 'scoring_job':
      return classifyScoringJobRef(ref, allReferences, reasonCodes)
    case 'protected_work': {
      if (ref.workKind === 'admitted_session' || ref.workKind === 'opened_assessment') {
        return 'open_session'
      }
      const correlatedOpp = findCorrelatedOpportunity(allReferences, {
        assessmentOpportunityId: ref.assessmentOpportunityId,
        submissionId: ref.submissionId,
      })
      if (correlatedOpp) return classifyAssessmentOpportunityRef(correlatedOpp)

      const correlatedJob = findCorrelatedScoringJob(allReferences, {
        scoringJobId: ref.scoringJobId,
        submissionId: ref.submissionId,
        assessmentOpportunityId: ref.assessmentOpportunityId,
      })
      if (correlatedJob) return classifyScoringJobRef(correlatedJob, allReferences, reasonCodes)

      const explainedBySiblings = getExplainedSiblingCategories(allReferences, reasonCodes)
      if (!explainedBySiblings.has('unconfirmed_outcome') && reasonCodes.some(code => UNCONFIRMED_REASON_CODES.has(code))) {
        return 'unconfirmed_outcome'
      }
      if (!explainedBySiblings.has('retryable_failure') && reasonCodes.some(code => RETRYABLE_REASON_CODES.has(code))) {
        return 'retryable_failure'
      }
      return 'pending_result'
    }
    case 'plan_work_pin': {
      const correlatedOpp = findCorrelatedOpportunity(allReferences, {
        assessmentOpportunityId: ref.assessmentOpportunityId,
      })
      if (correlatedOpp) return classifyAssessmentOpportunityRef(correlatedOpp)

      const correlatedJob = findCorrelatedScoringJob(allReferences, {
        assessmentOpportunityId: ref.assessmentOpportunityId,
      })
      if (correlatedJob) return classifyScoringJobRef(correlatedJob, allReferences, reasonCodes)

      const correlatedLiveSession = ref.studySessionId
        ? allReferences.find(item =>
            (item.kind === 'live_session' || item.kind === 'today_admission') && item.studySessionId === ref.studySessionId,
          )
        : undefined
      if (correlatedLiveSession) return 'open_session'

      if (ref.studySessionId && !ref.assessmentOpportunityId) {
        return 'open_session'
      }

      const explainedBySiblings = getExplainedSiblingCategories(allReferences, reasonCodes)
      if (!explainedBySiblings.has('unconfirmed_outcome') && reasonCodes.some(code => UNCONFIRMED_REASON_CODES.has(code))) {
        return 'unconfirmed_outcome'
      }
      if (!explainedBySiblings.has('retryable_failure') && reasonCodes.some(code => RETRYABLE_REASON_CODES.has(code))) {
        return 'retryable_failure'
      }
      if (!explainedBySiblings.has('pending_result') && reasonCodes.some(code => PENDING_REASON_CODES.has(code))) {
        return 'pending_result'
      }
      return 'open_session'
    }
  }
}

function classifyReasonCodesOnly(reasonCodes: readonly string[]): RevisionReplacementBlockerKind[] {
  const kinds: RevisionReplacementBlockerKind[] = []
  const pushUnique = (kind: RevisionReplacementBlockerKind) => {
    if (!kinds.includes(kind)) kinds.push(kind)
  }
  for (const code of reasonCodes) {
    if (OPEN_SESSION_REASON_CODES.has(code)) pushUnique('open_session')
    else if (RETRYABLE_REASON_CODES.has(code)) pushUnique('retryable_failure')
    else if (PENDING_REASON_CODES.has(code)) pushUnique('pending_result')
    else if (UNCONFIRMED_REASON_CODES.has(code)) pushUnique('unconfirmed_outcome')
    else if (BOOKED_CHECK_REASON_CODES.has(code)) pushUnique('booked_check')
  }
  return kinds
}

function buildBlockerItem(input: {
  key: string
  index: number
  kind: RevisionReplacementBlockerKind
  subjectNoun: 'map' | 'plan'
  title: string | null
  topicLabel: string | null
  startedLabel: string | null
  scheduledDateLabel: string | null
  scheduledDateShortLabel: string | null
  recheckLabel: string | null
  reference: RevisionReplacementBlockerReference | null
  identity: RevisionReplacementBlockerIdentity
}): RevisionReplacementBlockerItem {
  const {
    key,
    index,
    kind,
    subjectNoun,
    title,
    topicLabel,
    startedLabel,
    scheduledDateLabel,
    scheduledDateShortLabel,
    recheckLabel,
    reference,
    identity,
  } = input

  switch (kind) {
    case 'open_session': {
      const cardHeading = 'Finish the session you started'
      const intro = title && startedLabel
        ? `You started “${title}” on ${startedLabel}.`
        : title
          ? `You started “${title}”.`
          : startedLabel
            ? `You started a session on ${startedLabel}.`
            : 'You have an unfinished session.'
      const cardBody = `${intro} It belongs to your current ${subjectNoun}, so the new one can’t take over until it’s done. Your changes are kept as a draft.`
      return {
        key,
        index,
        kind,
        actionKind: 'resume',
        title,
        topicLabel,
        startedLabel,
        scheduledDateLabel: null,
        scheduledDateShortLabel: null,
        recheckLabel: null,
        reference,
        identity,
        cardHeading,
        cardBody,
        cardBodyOffline: `${intro} It belongs to your current ${subjectNoun}, so the new one can’t take over until it’s done. Reconnect to resume it.`,
        cardFollowUp: null,
        listTitle: title ?? 'Unfinished session',
        listStatusLine: startedLabel ? `Started ${startedLabel}, not finished.` : 'Started, not finished.',
        cardActionLabel: 'Resume session',
        listActionLabel: 'Resume',
      }
    }
    case 'pending_result': {
      const cardHeading = startedLabel
        ? `Your answer from ${startedLabel} is saved`
        : 'Your answer is saved'
      const cardBody = title
        ? `It’s from “${title}”. Its result isn’t in yet. Once it is, accept your ${subjectNoun} again.`
        : `Its result isn’t in yet. Once it is, accept your ${subjectNoun} again.`
      const listStatusLine = startedLabel
        ? `Your answer from ${startedLabel} is saved. Its result isn’t in yet. Nothing to do.`
        : 'Your answer is saved. Its result isn’t in yet. Nothing to do.'
      return {
        key,
        index,
        kind,
        actionKind: null,
        title,
        topicLabel,
        startedLabel,
        scheduledDateLabel: null,
        scheduledDateShortLabel: null,
        recheckLabel: null,
        reference,
        identity,
        cardHeading,
        cardBody,
        cardBodyOffline: cardBody,
        cardFollowUp: null,
        listTitle: title ?? 'Saved answer',
        listStatusLine,
        cardActionLabel: null,
        listActionLabel: null,
      }
    }
    case 'retryable_failure': {
      const cardHeading = 'The result is taking longer than usual'
      const savedIntro = startedLabel && title
        ? `Your answer from ${startedLabel} for “${title}” is saved.`
        : startedLabel
          ? `Your answer from ${startedLabel} is saved.`
          : title
            ? `Your answer for “${title}” is saved.`
            : 'Your answer is saved.'
      return {
        key,
        index,
        kind,
        actionKind: 'retry',
        title,
        topicLabel,
        startedLabel,
        scheduledDateLabel: null,
        scheduledDateShortLabel: null,
        recheckLabel: null,
        reference,
        identity,
        cardHeading,
        cardBody: `${savedIntro} Try again to fetch its result.`,
        cardBodyOffline: `${savedIntro} Reconnect to check for its result.`,
        cardFollowUp: null,
        listTitle: title ?? 'Saved answer',
        listStatusLine: `The result is taking longer than usual. ${savedIntro}`,
        cardActionLabel: 'Try again',
        listActionLabel: 'Try again',
      }
    }
    case 'unconfirmed_outcome': {
      const when = recheckLabel ?? 'tomorrow'
      const cardHeading = 'Budds couldn’t confirm your result'
      const cardBody = `Your answer is saved and Budds won’t guess. Your current ${subjectNoun} stays in use until it’s settled. You don’t need to do anything.`
      const cardFollowUp = `Look again ${when}. Nothing is lost while you wait.`
      return {
        key,
        index,
        kind,
        actionKind: null,
        title,
        topicLabel,
        startedLabel,
        scheduledDateLabel: null,
        scheduledDateShortLabel: null,
        recheckLabel: when,
        reference,
        identity,
        cardHeading,
        cardBody,
        cardBodyOffline: cardBody,
        cardFollowUp,
        listTitle: title ?? 'Saved answer',
        listStatusLine: `Couldn’t confirm your result. Look again ${when}. Nothing is lost while you wait.`,
        cardActionLabel: null,
        listActionLabel: null,
      }
    }
    case 'booked_check': {
      const subject = topicLabel ?? title
      const cardHeading = subject && scheduledDateLabel
        ? `A check on ${subject} is booked for ${scheduledDateLabel}`
        : subject
          ? `A check on ${subject} is booked`
          : scheduledDateLabel
            ? `A follow-up check is booked for ${scheduledDateLabel}`
            : 'A follow-up check is booked'
      const cardBody = `It’s part of your current ${subjectNoun}, so your new ${subjectNoun} can start after it. Keep studying as planned until then.`
      const listStatusLine = scheduledDateLabel
        ? `Booked for ${scheduledDateLabel}. Nothing to do.`
        : `Booked on your current ${subjectNoun}. Nothing to do.`
      return {
        key,
        index,
        kind,
        actionKind: null,
        title,
        topicLabel: subject,
        startedLabel: null,
        scheduledDateLabel,
        scheduledDateShortLabel: scheduledDateShortLabel ?? scheduledDateLabel,
        recheckLabel: null,
        reference,
        identity,
        cardHeading,
        cardBody,
        cardBodyOffline: cardBody,
        cardFollowUp: null,
        listTitle: subject ? `Check on ${subject}` : 'Booked follow-up check',
        listStatusLine,
        cardActionLabel: null,
        listActionLabel: null,
      }
    }
  }
}

function buildBarLockLine(
  blockers: readonly RevisionReplacementBlockerItem[],
  leadBlocker: RevisionReplacementBlockerItem | null,
): string {
  if (blockers.length > 1) {
    return `Can’t accept yet: waiting on ${blockers.length} things`
  }
  const single = leadBlocker ?? blockers[0]
  if (!single) return 'Can’t accept yet: waiting on unfinished work'
  switch (single.kind) {
    case 'open_session':
      return 'Can’t accept yet: waiting on 1 session'
    case 'pending_result':
    case 'retryable_failure':
    case 'unconfirmed_outcome':
      return 'Can’t accept yet: waiting on a result'
    case 'booked_check':
      return single.scheduledDateShortLabel
        ? `Can’t accept yet: waiting until ${single.scheduledDateShortLabel}`
        : 'Can’t accept yet: waiting on a booked check'
  }
}

function isKnownDecisionRecord(value: Record<string, unknown>): boolean {
  return value.code === 'revision_replacement_deferred'
    || value.status === 'allowed'
    || value.status === 'feasible'
    || value.status === 'blocked'
    || value.status === 'deferred'
}

function unwrapDecisionRecord(raw: unknown): {
  envelope: Record<string, unknown> | null
  decision: Record<string, unknown> | null
} {
  if (!isRecord(raw)) return { envelope: null, decision: null }

  // ConvexError-style `{ data: decision }`
  if (isRecord(raw.data) && isKnownDecisionRecord(raw.data)) {
    return { envelope: raw, decision: raw.data }
  }

  // Envelope `{ decision, blockers, displayByReference, ... }`
  if (isRecord(raw.decision)) {
    return { envelope: raw, decision: raw.decision }
  }

  // Direct D6 decision or reflow result
  if (isKnownDecisionRecord(raw)) {
    return { envelope: raw, decision: raw }
  }

  return { envelope: raw, decision: null }
}

export function resolveRevisionReplacementViewModel(input: {
  payload: unknown
  replacementKind?: RevisionReplacementKind | null
  keepStudyingHref?: string | null
  hostIdentity?: {
    studySessionId?: string | null
    assessmentOpportunityId?: string | null
    submissionId?: string | null
  }
}): RevisionReplacementViewModel {
  const { envelope, decision } = unwrapDecisionRecord(input.payload)

  const replacementKind: RevisionReplacementKind =
    cleanReplacementKind(input.replacementKind)
    ?? cleanReplacementKind(decision?.replacementKind)
    ?? cleanReplacementKind(envelope?.replacementKind)
    ?? (decision?.status === 'deferred' || decision?.status === 'feasible' ? 'plan_reflow' : 'blueprint_replacement')

  const subjectNoun: 'map' | 'plan' = replacementKind === 'plan_reflow' ? 'plan' : 'map'
  const defaultAcceptLabel = replacementKind === 'plan_reflow' ? 'Accept study plan' : 'Accept learning map'
  const learningVoidId = cleanText(decision?.learningVoidId) ?? cleanText(envelope?.learningVoidId)
  const guardRevision = cleanGuardRevision(decision?.guardRevision) ?? cleanGuardRevision(envelope?.guardRevision)
  const topRecheckLabel = cleanText(envelope?.recheckLabel)
  const keepStudyingHref = cleanSafeRelativeHref(input.keepStudyingHref) ?? cleanSafeRelativeHref(envelope?.keepStudyingHref)
  const dialogHeading = `What’s holding your new ${subjectNoun}`
  const dialogDescription = 'Your changes are kept as a draft. Accept again once these are settled.'

  const explicitStatus = envelope?.status

  // Explicit error or unreadable payload
  if (explicitStatus === 'error' || (!decision && !envelope)) {
    return {
      mode: 'error',
      replacementKind,
      subjectNoun,
      learningVoidId,
      guardRevision,
      eyebrow: `Your new ${subjectNoun} isn’t in use yet`,
      heading: `Couldn’t check what’s holding your new ${subjectNoun}`,
      body: 'Your draft is still saved. Try again to check if anything is still in the way.',
      bodyOffline: 'Your draft is still saved. Reconnect to check if anything is still in the way.',
      followUp: null,
      icon: 'error',
      blockers: [],
      leadIndex: -1,
      leadBlocker: null,
      remainingCount: 0,
      remainingLine: null,
      dialogHeading,
      dialogDescription,
      primaryAction: { kind: 'retry', label: 'Try again', variant: 'outline' },
      barLockLine: 'Can’t accept yet: try again to check status',
      defaultAcceptLabel,
      keepStudyingHref: null,
    }
  }

  // Explicit conflict state
  if (explicitStatus === 'conflict') {
    return {
      mode: 'conflict',
      replacementKind,
      subjectNoun,
      learningVoidId,
      guardRevision,
      eyebrow: `Your new ${subjectNoun} isn’t in use yet`,
      heading: `Your ${subjectNoun} changed while this page was open`,
      body: 'Reload to see what’s next.',
      bodyOffline: 'Reconnect, then reload to see what’s next.',
      followUp: null,
      icon: 'conflict',
      blockers: [],
      leadIndex: -1,
      leadBlocker: null,
      remainingCount: 0,
      remainingLine: null,
      dialogHeading,
      dialogDescription,
      primaryAction: { kind: 'reload', label: 'Reload', variant: 'outline' },
      barLockLine: 'Can’t accept yet: reload to check your latest changes',
      defaultAcceptLabel,
      keepStudyingHref: null,
    }
  }

  // Ready / settled state (`status === 'allowed'` or StudySessionReflowResultV2 `status === 'feasible'`)
  if (
    decision?.status === 'allowed'
    || explicitStatus === 'allowed'
    || decision?.status === 'feasible'
    || explicitStatus === 'feasible'
  ) {
    return {
      mode: 'ready',
      replacementKind,
      subjectNoun,
      learningVoidId,
      guardRevision,
      eyebrow: 'Ready',
      heading: `Nothing is holding your new ${subjectNoun} now`,
      body: 'Accept it to start using it.',
      bodyOffline: 'Reconnect to accept it and start using it.',
      followUp: null,
      icon: 'ready',
      blockers: [],
      leadIndex: -1,
      leadBlocker: null,
      remainingCount: 0,
      remainingLine: null,
      dialogHeading,
      dialogDescription,
      primaryAction: null,
      barLockLine: null,
      defaultAcceptLabel,
      keepStudyingHref: null,
    }
  }

  // Collect optional learner-safe display metadata
  const rawDisplays = Array.isArray(envelope?.displayByReference)
    ? envelope.displayByReference
    : Array.isArray(envelope?.blockers)
      ? envelope.blockers
      : []
  const displays = rawDisplays
    .map(parseBlockerDisplay)
    .filter((item): item is RevisionReplacementBlockerDisplay => item !== null)

  const reasonCodes = cleanStringArray(decision?.reasonCodes ?? envelope?.reasonCodes)
  const rawReferences = Array.isArray(decision?.blockingReferences)
    ? decision.blockingReferences
    : Array.isArray(envelope?.blockingReferences)
      ? envelope.blockingReferences
      : []
  const parsedReferences = rawReferences
    .map(parseBlockerReference)
    .filter((item): item is RevisionReplacementBlockerReference => item !== null)

  const hostFallbackIdentity: RevisionReplacementBlockerIdentity = {
    studySessionId: cleanText(input.hostIdentity?.studySessionId),
    assessmentOpportunityId: cleanText(input.hostIdentity?.assessmentOpportunityId),
    submissionId: cleanText(input.hostIdentity?.submissionId),
    scoringJobId: null,
    obligationId: null,
    assignmentId: null,
    linkId: null,
    pinId: null,
  }

  const blockers: RevisionReplacementBlockerItem[] = []
  const blockingSessionIds = cleanStringArray(decision?.blockingSessionIds ?? envelope?.blockingSessionIds)

  if (parsedReferences.length > 0) {
    // Preserve exact server order from D6 blockingReferences
    parsedReferences.forEach((ref, index) => {
      const display = matchDisplayForReference(ref, index, displays)
      const kind = classifyReferenceKind(ref, parsedReferences, reasonCodes, display)
      const ownIdentity = mergeIdentity(extractIdentityFromReference(ref), extractIdentityFromDisplay(display))
      const identity = withHostFallbackIdentity(ownIdentity, hostFallbackIdentity)
      blockers.push(buildBlockerItem({
        key: referenceKey(ref, index),
        index,
        kind,
        subjectNoun,
        title: display?.title ?? null,
        topicLabel: display?.topicLabel ?? null,
        startedLabel: display?.startedLabel ?? display?.savedDateLabel ?? null,
        scheduledDateLabel: display?.scheduledDateLabel ?? null,
        scheduledDateShortLabel: display?.scheduledDateShortLabel ?? null,
        recheckLabel: display?.recheckLabel ?? topRecheckLabel,
        reference: ref,
        identity,
      }))
    })
  }
  else if (blockingSessionIds.length > 0) {
    // Handle StudySessionReflowResultV2 (`blockingSessionIds`) before displays-only fallback so partial displayByReference never drops sessions
    const inferredKinds = classifyReasonCodesOnly(reasonCodes)
    const defaultSessionKind = inferredKinds[0] ?? 'open_session'
    blockingSessionIds.forEach((sessionId, index) => {
      const display = matchDisplayForSessionId(sessionId, index, displays)
      const kind = display?.kind ?? defaultSessionKind
      const ownIdentity = mergeIdentity(
        { ...emptyIdentity(), studySessionId: sessionId },
        extractIdentityFromDisplay(display),
      )
      blockers.push(buildBlockerItem({
        key: `session:${sessionId}:${index}`,
        index,
        kind,
        subjectNoun,
        title: display?.title ?? null,
        topicLabel: display?.topicLabel ?? null,
        startedLabel: display?.startedLabel ?? display?.savedDateLabel ?? null,
        scheduledDateLabel: display?.scheduledDateLabel ?? null,
        scheduledDateShortLabel: display?.scheduledDateShortLabel ?? null,
        recheckLabel: display?.recheckLabel ?? topRecheckLabel,
        reference: null,
        identity: ownIdentity,
      }))
    })
  }
  else if (displays.length > 0) {
    // Optional learner-safe blocker descriptors supplied directly without raw D6 references
    const fallbackKind = classifyReasonCodesOnly(reasonCodes)[0] ?? 'open_session'
    displays.forEach((display, index) => {
      const kind = display.kind ?? fallbackKind
      const identity = withHostFallbackIdentity(extractIdentityFromDisplay(display), hostFallbackIdentity)
      blockers.push(buildBlockerItem({
        key: `display:${index}:${identity.studySessionId ?? identity.assessmentOpportunityId ?? identity.submissionId ?? kind}`,
        index,
        kind,
        subjectNoun,
        title: display.title ?? null,
        topicLabel: display.topicLabel ?? null,
        startedLabel: display.startedLabel ?? display.savedDateLabel ?? null,
        scheduledDateLabel: display.scheduledDateLabel ?? null,
        scheduledDateShortLabel: display.scheduledDateShortLabel ?? null,
        recheckLabel: display.recheckLabel ?? topRecheckLabel,
        reference: null,
        identity,
      }))
    })
  }
  else {
    // Handle reasonCodes-only deferral or conflict
    const inferredKinds = classifyReasonCodesOnly(reasonCodes)
    const hasConflictOnly = inferredKinds.length === 0 && reasonCodes.some(code => CONFLICT_REASON_CODES.has(code))

    if (hasConflictOnly) {
      return {
        mode: 'conflict',
        replacementKind,
        subjectNoun,
        learningVoidId,
        guardRevision,
        eyebrow: `Your new ${subjectNoun} isn’t in use yet`,
        heading: `Your ${subjectNoun} changed while this page was open`,
        body: 'Reload to see what’s next.',
        bodyOffline: 'Reconnect, then reload to see what’s next.',
        followUp: null,
        icon: 'conflict',
        blockers: [],
        leadIndex: -1,
        leadBlocker: null,
        remainingCount: 0,
        remainingLine: null,
        dialogHeading,
        dialogDescription,
        primaryAction: { kind: 'reload', label: 'Reload', variant: 'outline' },
        barLockLine: 'Can’t accept yet: reload to check your latest changes',
        defaultAcceptLabel,
        keepStudyingHref: null,
      }
    }

    if (inferredKinds.length > 0) {
      inferredKinds.forEach((kind, index) => {
        blockers.push(buildBlockerItem({
          key: `reason:${kind}:${index}`,
          index,
          kind,
          subjectNoun,
          title: null,
          topicLabel: null,
          startedLabel: null,
          scheduledDateLabel: null,
          scheduledDateShortLabel: null,
          recheckLabel: topRecheckLabel,
          reference: null,
          identity: hostFallbackIdentity,
        }))
      })
    }
    else if (decision?.code === 'revision_replacement_deferred' || decision?.status === 'blocked' || decision?.status === 'deferred') {
      // Deferred decision with unrecognized codes: default calmly to pending/waiting without fabricating actions
      blockers.push(buildBlockerItem({
        key: 'deferred:unknown:0',
        index: 0,
        kind: 'pending_result',
        subjectNoun,
        title: null,
        topicLabel: null,
        startedLabel: null,
        scheduledDateLabel: null,
        scheduledDateShortLabel: null,
        recheckLabel: topRecheckLabel,
        reference: null,
        identity: hostFallbackIdentity,
      }))
    }
    else {
      // Completely unrecognized non-deferred payload
      return {
        mode: 'error',
        replacementKind,
        subjectNoun,
        learningVoidId,
        guardRevision,
        eyebrow: `Your new ${subjectNoun} isn’t in use yet`,
        heading: `Couldn’t check what’s holding your new ${subjectNoun}`,
        body: 'Your draft is still saved. Try again to check if anything is still in the way.',
        bodyOffline: 'Your draft is still saved. Reconnect to check if anything is still in the way.',
        followUp: null,
        icon: 'error',
        blockers: [],
        leadIndex: -1,
        leadBlocker: null,
        remainingCount: 0,
        remainingLine: null,
        dialogHeading,
        dialogDescription,
        primaryAction: { kind: 'retry', label: 'Try again', variant: 'outline' },
        barLockLine: 'Can’t accept yet: try again to check status',
        defaultAcceptLabel,
        keepStudyingHref: null,
      }
    }
  }

  // Lead item: first actionable blocker in server order, or index 0 if none are actionable.
  // The See all list itself ALWAYS remains in exact server order.
  const firstActionableIndex = blockers.findIndex(item => item.actionKind !== null)
  const leadIndex = firstActionableIndex >= 0 ? firstActionableIndex : 0
  const leadBlocker = blockers[leadIndex]!
  const remainingCount = Math.max(0, blockers.length - 1)
  const eyebrow = blockers.length > 1
    ? `Your new ${subjectNoun} isn’t in use yet · 1 of ${blockers.length}`
    : `Your new ${subjectNoun} isn’t in use yet`
  const remainingLine = remainingCount === 0
    ? null
    : remainingCount === 1
      ? '1 more thing is holding it.'
      : `${remainingCount} more things are holding it.`

  const primaryAction = leadBlocker.actionKind && leadBlocker.cardActionLabel
    ? {
        kind: leadBlocker.actionKind,
        label: leadBlocker.cardActionLabel,
        variant: 'primary' as const,
      }
    : null

  return {
    mode: 'blocked',
    replacementKind,
    subjectNoun,
    learningVoidId,
    guardRevision,
    eyebrow,
    heading: leadBlocker.cardHeading,
    body: leadBlocker.cardBody,
    bodyOffline: leadBlocker.cardBodyOffline,
    followUp: leadBlocker.cardFollowUp,
    icon: leadBlocker.kind,
    blockers,
    leadIndex,
    leadBlocker,
    remainingCount,
    remainingLine,
    dialogHeading,
    dialogDescription,
    primaryAction,
    barLockLine: buildBarLockLine(blockers, leadBlocker),
    defaultAcceptLabel,
    keepStudyingHref: (leadBlocker.kind === 'booked_check' || leadBlocker.kind === 'unconfirmed_outcome') ? keepStudyingHref : null,
  }
}
