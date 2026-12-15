import {
  M2_TUTOR_LIMITS,
  SAFE_CONVEX_ID_RE,
  SAFE_STEP_KEY_RE,
  isLearnM2TutorEnabled,
  m2TutorApiRequestSchema,
  nextUnlockableHintTier,
  stripLearnStandard20ForbiddenFields,
  type M2CurrentHintTier,
  type M2DisclosedHintTier,
  type M2HintTierCode,
  type M2ProvenanceTier,
  type M2T2TeachingUse,
  type M2TutorAction,
  type M2TutorApiRequest,
  type M2TutorStepStateDto,
  type M2TutorTurnAllowlistDto,
} from '#shared/learn-m2-tutor'
import { T2_REQUIRED_LABEL } from '#shared/learn-phase-g-discovery'
import type { M2HintTier, M2ResumePhase, M2SessionPhase, M2TimerState } from '#shared/learn-m2-timetable'

export { isLearnM2TutorEnabled }

export const M2_WORKING_STATE_LIMITS = Object.freeze({
  maxDraftChars: 24_000,
  maxActiveStudySeconds: 86_400,
  maxSingleSaveDeltaSeconds: 14_400,
  autosaveDebounceMs: 650,
  maxCheckReasoningChars: 12_000,
} as const)

export type TutorExplanationMode = 'explain_simpler' | 'go_deeper' | 'show_diagram'

export interface M2TutorCheckMisconceptionFeedback {
  tag: string
  message: string
}

export interface M2TutorCheckResultDto {
  status: 'completed' | 'scoring_pending'
  scorePercent: number | null
  state: string | null
  nextReviewAt: number | null
  replayed: boolean
  misconceptionFeedback: M2TutorCheckMisconceptionFeedback[]
  summaryTitle: string
  summaryDetail: string
}

export interface M2TutorCheckErrorDto {
  kind: 'offline' | 'validation' | 'denied' | 'blocked' | 'request'
  title: string
  detail: string
  retryable: boolean
}

export interface M2TutorCheckReasoningRequest {
  draftText: string
  freshModeActive: boolean
  handoffToken: string | null
  confidence?: number
  workingPhase?: M2SessionPhase
}

export interface M2TutorIndependentPromptActivation {
  token: number
  promptText: string
  preserveDraft?: boolean
}

export interface M2TutorPinnedExcerptDto {
  excerptId: string
  locator: string
  excerpt: string
}

export interface M2TutorPinnedSourceDto {
  sourceSnapshotId: string
  title: string
  origin: string
  provenanceTier: 'T0' | 'T1'
  publicLocator: string | null
  verifiedExcerpts: M2TutorPinnedExcerptDto[]
}

export interface M2TutorLearnerBriefDto {
  briefSnapshotId: string
  purpose: string
  followUpReason: string
  workload: string
  effectiveScheduledMinutes: number
  retrievalStatus: string
  remediationRepairStrategy: string | null
  staleContext: boolean
  hasModelContext: boolean
}

export interface M2TutorContextDto {
  enabled: true
  policyVersion: string
  studySessionId: string
  learningVoidId: string
  subjectTitle: string
  stepKey: string
  objective: {
    objectiveId: string
    title: string
    capability: string
    depth: string
  }
  state: M2TutorStepStateDto
  sealedAssessmentLocked: boolean
  assistedAttemptContaminated: boolean
  freshProblemEligible: boolean
  pinnedSources: M2TutorPinnedSourceDto[]
  pinnedSourceSnapshotIds: string[]
  omittedWithdrawnSourceCount: number
  submissionEvidenceWithdrawn: boolean
  learnerBrief: M2TutorLearnerBriefDto | null
  safeLessonHighlights: string[]
  recentTurns: M2TutorTurnAllowlistDto[]
  truncated: boolean
}

export interface M2WorkingStateDto {
  studySessionId: string
  learningVoidId: string
  phase: M2SessionPhase
  resumePhase: M2ResumePhase | null
  draftText: string
  draftRevision: number
  activeStudySeconds: number
  activeStudyMinutes: number
  hintTierUsed: M2HintTier
  assistedHelpUsed: boolean
  timerState: M2TimerState
  lastSavedAt: number
  endedPartiallyAt: number | null
  updatedAt: number
}

export interface M2TutorApiResponseDto {
  enabled: true
  policyVersion: string
  action: M2TutorAction
  provenanceTier: M2ProvenanceTier
  provenanceLabel: string
  awardsMastery: false
  turn: M2TutorTurnAllowlistDto
  state: M2TutorStepStateDto
  revisionCheckpoints?: string[]
  handoffToken?: string
  previousAttemptCycle?: number
}

export interface M2FreshProblemResultDto {
  enabled: true
  policyVersion: string
  handoffToken: string
  previousAttemptCycle: number
  attemptCycle: number
  currentHintTier: 0
  assistedAttemptContaminated: false
  freshProblemEligible: false
  turn: M2TutorTurnAllowlistDto
  state: M2TutorStepStateDto
}

export type M2TutorErrorKind
  = | 'aborted'
    | 'disabled'
    | 'unauthenticated'
    | 'access_denied'
    | 'sealed_assessment'
    | 'policy_blocked'
    | 'source_withdrawn'
    | 'conflict'
    | 'validation'
    | 'transient_network'

export interface M2TutorErrorState {
  kind: M2TutorErrorKind
  title: string
  detail: string
  retryable: boolean
  shouldWipeSession: boolean
  shouldLockTutor: boolean
}

export interface HintLadderUiTier {
  tier: M2DisclosedHintTier
  code: M2HintTierCode
  heading: string
  shortLabel: string
}

export const TUTOR_HINT_LADDER_UI: readonly HintLadderUiTier[] = Object.freeze([
  { tier: 1, code: 'H1_question', heading: 'H1 · Question', shortLabel: 'H1 Question' },
  { tier: 2, code: 'H2_strategy', heading: 'H2 · Strategy', shortLabel: 'H2 Strategy' },
  { tier: 3, code: 'H3_partial_example', heading: 'H3 · Partial Example', shortLabel: 'H3 Partial Example' },
  { tier: 4, code: 'H4_worked_solution', heading: 'H4 · Worked Solution', shortLabel: 'H4 Worked Solution' },
])

export function getHintTierUi(tier: M2DisclosedHintTier): HintLadderUiTier {
  return TUTOR_HINT_LADDER_UI[tier - 1]!
}

export interface SessionPhaseUiStep {
  phase: M2ResumePhase
  label: string
  stepNumber: 1 | 2 | 3
}

export const SESSION_PHASE_STEPS: readonly SessionPhaseUiStep[] = Object.freeze([
  { phase: 'orient', label: 'Orient', stepNumber: 1 },
  { phase: 'guided_practice', label: 'Guided Practice', stepNumber: 2 },
  { phase: 'independent_check', label: 'Independent Check', stepNumber: 3 },
])

export function formatPhaseReceiptLabel(phase: M2ResumePhase): string {
  const step = SESSION_PHASE_STEPS.find(item => item.phase === phase) ?? SESSION_PHASE_STEPS[1]!
  return `${step.label} (step ${step.stepNumber} of ${SESSION_PHASE_STEPS.length})`
}

export function resolveActiveResumePhase(phase: M2SessionPhase, resumePhase: M2ResumePhase | null | undefined): M2ResumePhase {
  if (phase === 'paused_partial') {
    return resumePhase ?? 'guided_practice'
  }
  return phase
}

export function formatActiveMinutes(activeStudySeconds: number): number {
  if (!Number.isFinite(activeStudySeconds) || activeStudySeconds <= 0) return 0
  return Math.floor(activeStudySeconds / 60)
}

export function formatMinutesLabel(minutes: number): string {
  return `${minutes} active ${minutes === 1 ? 'minute' : 'minutes'}`
}

export function formatLearnerBriefSummary(brief: M2TutorLearnerBriefDto | null | undefined, capability?: string): string {
  if (!brief) {
    return capability && capability.trim().length > 0
      ? `Learner Brief · ${capability.trim()}`
      : 'Learner Brief · Step-by-step grounded study'
  }
  const parts: string[] = ['Learner Brief']
  if (brief.purpose) {
    parts.push(brief.purpose.replaceAll('_', ' '))
  }
  if (brief.remediationRepairStrategy) {
    parts.push(brief.remediationRepairStrategy.replaceAll('_', ' '))
  }
  else if (brief.followUpReason && brief.followUpReason !== 'none') {
    parts.push(brief.followUpReason.replaceAll('_', ' '))
  }
  else if (capability && capability.trim().length > 0) {
    parts.push(capability.trim())
  }
  return parts.join(' · ')
}

export function formatTutorProvenanceBanner(turn: Pick<M2TutorTurnAllowlistDto, 'provenanceTier' | 'provenanceLabel' | 't2TeachingUse'>): string | null {
  if (turn.provenanceTier !== 'T2') return null
  const label = turn.provenanceLabel && turn.provenanceLabel.trim().length > 0
    ? turn.provenanceLabel.trim()
    : T2_REQUIRED_LABEL
  const useSuffix = turn.t2TeachingUse ? ` (${turn.t2TeachingUse.replaceAll('_', ' ')})` : ''
  return `Provenance: T2 — ${label}${useSuffix}`
}

export function getTutorResponseHeading(turn: Pick<M2TutorTurnAllowlistDto, 'action' | 'hintTierDisclosed' | 'sourceWithdrawnRedacted'>): string {
  if (turn.sourceWithdrawnRedacted) return 'Source withdrawn'
  switch (turn.action) {
    case 'explain_simpler':
      return 'Plain-language walkthrough'
    case 'go_deeper':
      return 'Mechanism and deeper reasoning'
    case 'show_diagram':
      return 'Grounded visual flow'
    case 'revise_before_answer':
      return 'Revision checkpoints for your draft'
    case 'fresh_independent_problem':
      return 'Fresh independent problem active'
    case 'progressive_hint':
      return turn.hintTierDisclosed ? getHintTierUi(turn.hintTierDisclosed).heading : 'Progressive hint'
  }
}

export function createTutorCommandKey(prefix: string): string {
  const suffix = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
  return `${prefix}:${suffix}`.slice(0, 128)
}

export function createAbortError(): DOMException {
  return new DOMException('Aborted', 'AbortError')
}

export function isAbortDomException(error: unknown): boolean {
  return (
    (typeof DOMException !== 'undefined' && error instanceof DOMException && error.name === 'AbortError')
    || (error instanceof Error && error.name === 'AbortError')
  )
}

// ============================================================================
// Learn Standard #20 Client Defense-in-Depth Allowlist Projectors (G-03)
// ============================================================================

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  return value as Record<string, unknown>
}

function asString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback
}

function asNumber(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

function asHintTier(value: unknown): M2CurrentHintTier {
  if (value === 0 || value === 1 || value === 2 || value === 3 || value === 4) return value
  return 0
}

function asDisclosedHintTier(value: unknown): M2DisclosedHintTier | null {
  if (value === 1 || value === 2 || value === 3 || value === 4) return value
  return null
}

function asProvenanceTier(value: unknown): M2ProvenanceTier {
  if (value === 'T0' || value === 'T1' || value === 'T2') return value
  return 'T2'
}

const VALID_ACTIONS = new Set<string>([
  'explain_simpler',
  'go_deeper',
  'show_diagram',
  'progressive_hint',
  'revise_before_answer',
  'fresh_independent_problem',
])

const VALID_HINT_CODES = new Set<string>([
  'H1_question',
  'H2_strategy',
  'H3_partial_example',
  'H4_worked_solution',
])

const VALID_T2_USES = new Set<string>([
  'analogy',
  'example',
  'prerequisite_bridge',
  'practice_prompt',
  'simulation',
])

export function projectClientTutorTurn(raw: unknown): M2TutorTurnAllowlistDto | null {
  const cleaned = asRecord(stripLearnStandard20ForbiddenFields(raw))
  if (!cleaned) return null
  const turnId = asString(cleaned.turnId)
  const action = asString(cleaned.action)
  if (!turnId || !VALID_ACTIONS.has(action)) return null

  const sourceWithdrawnRedacted = cleaned.sourceWithdrawnRedacted === true
  const rawHintCode = asString(cleaned.hintTierCode)
  const rawT2Use = asString(cleaned.t2TeachingUse)
  const provenanceTier = asProvenanceTier(cleaned.provenanceTier)
  const rawCited = Array.isArray(cleaned.citedSourceSnapshotIds)
    ? cleaned.citedSourceSnapshotIds.filter((item): item is string => typeof item === 'string' && item.length > 0)
    : []

  return {
    turnId,
    studySessionId: asString(cleaned.studySessionId),
    learningVoidId: asString(cleaned.learningVoidId),
    objectiveId: asString(cleaned.objectiveId),
    stepKey: asString(cleaned.stepKey, M2_TUTOR_LIMITS.defaultStepKey),
    attemptCycle: Math.max(1, Math.floor(asNumber(cleaned.attemptCycle, 1))),
    turnSequence: Math.max(0, Math.floor(asNumber(cleaned.turnSequence, 0))),
    action: action as M2TutorAction,
    hintTierDisclosed: asDisclosedHintTier(cleaned.hintTierDisclosed),
    hintTierCode: VALID_HINT_CODES.has(rawHintCode) ? rawHintCode as M2HintTierCode : null,
    currentHintTierAfter: asHintTier(cleaned.currentHintTierAfter),
    assistedAttemptContaminated: cleaned.assistedAttemptContaminated === true,
    provenanceTier,
    provenanceLabel: asString(cleaned.provenanceLabel, provenanceTier === 'T2' ? T2_REQUIRED_LABEL : provenanceTier),
    t2TeachingUse: VALID_T2_USES.has(rawT2Use) ? rawT2Use as M2T2TeachingUse : null,
    awardsMastery: false,
    learnerPrompt: typeof cleaned.learnerPrompt === 'string' ? cleaned.learnerPrompt : null,
    tutorResponse: sourceWithdrawnRedacted ? '[Redacted: source withdrawn]' : asString(cleaned.tutorResponse),
    mermaidSource: sourceWithdrawnRedacted || typeof cleaned.mermaidSource !== 'string' ? null : cleaned.mermaidSource,
    mermaidDescription: sourceWithdrawnRedacted || typeof cleaned.mermaidDescription !== 'string' ? null : cleaned.mermaidDescription,
    citedSourceSnapshotIds: sourceWithdrawnRedacted ? [] : rawCited,
    freshProblemHandoffToken: typeof cleaned.freshProblemHandoffToken === 'string' ? cleaned.freshProblemHandoffToken : null,
    sourceWithdrawnRedacted,
    createdAt: asNumber(cleaned.createdAt, 0),
  }
}

export function projectClientStepState(raw: unknown, fallbackStepKey: string = M2_TUTOR_LIMITS.defaultStepKey): M2TutorStepStateDto | null {
  const cleaned = asRecord(stripLearnStandard20ForbiddenFields(raw))
  if (!cleaned) return null
  const currentHintTier = asHintTier(cleaned.currentHintTier)
  const nextTier = nextUnlockableHintTier(currentHintTier)
  const rawNextCode = asString(cleaned.nextHintTierCode)
  return {
    stepKey: asString(cleaned.stepKey, fallbackStepKey),
    attemptCycle: Math.max(1, Math.floor(asNumber(cleaned.attemptCycle, 1))),
    currentHintTier,
    nextHintTier: asDisclosedHintTier(cleaned.nextHintTier) ?? nextTier,
    nextHintTierCode: VALID_HINT_CODES.has(rawNextCode)
      ? rawNextCode as M2HintTierCode
      : (nextTier ? getHintTierUi(nextTier).code : null),
    assistedAttemptContaminated: cleaned.assistedAttemptContaminated === true,
    freshProblemEligible: cleaned.freshProblemEligible === true,
    sealedAssessmentLocked: cleaned.sealedAssessmentLocked === true,
    lastTurnSequence: Math.max(0, Math.floor(asNumber(cleaned.lastTurnSequence, 0))),
  }
}

export function projectClientTutorContext(raw: unknown): M2TutorContextDto | { enabled: false, reason: string } | null {
  const record = asRecord(stripLearnStandard20ForbiddenFields(raw))
  if (!record) return null
  if (record.enabled === false) {
    return {
      enabled: false,
      reason: asString(record.reason, 'm2_in_session_tutor_disabled'),
    }
  }
  if (record.enabled !== true) return null

  const rawObjective = asRecord(record.objective)
  const state = projectClientStepState(record.state, asString(record.stepKey, M2_TUTOR_LIMITS.defaultStepKey))
  if (!rawObjective || !state) return null

  const rawSources = Array.isArray(record.pinnedSources) ? record.pinnedSources : []
  const pinnedSources: M2TutorPinnedSourceDto[] = []
  for (const item of rawSources) {
    const src = asRecord(item)
    if (!src) continue
    const sourceSnapshotId = asString(src.sourceSnapshotId)
    if (!sourceSnapshotId) continue
    const rawExcerpts = Array.isArray(src.verifiedExcerpts) ? src.verifiedExcerpts : []
    const verifiedExcerpts: M2TutorPinnedExcerptDto[] = []
    for (const ex of rawExcerpts) {
      const exRec = asRecord(ex)
      if (!exRec) continue
      const excerpt = asString(exRec.excerpt).trim()
      if (!excerpt) continue
      verifiedExcerpts.push({
        excerptId: asString(exRec.excerptId, `${sourceSnapshotId}:${verifiedExcerpts.length}`),
        locator: asString(exRec.locator, 'Pinned excerpt'),
        excerpt,
      })
    }
    pinnedSources.push({
      sourceSnapshotId,
      title: asString(src.title, 'Verified Source'),
      origin: asString(src.origin, 'folder_document'),
      provenanceTier: src.provenanceTier === 'T0' ? 'T0' : 'T1',
      publicLocator: typeof src.publicLocator === 'string' ? src.publicLocator : null,
      verifiedExcerpts,
    })
  }

  const rawBrief = asRecord(record.learnerBrief)
  const learnerBrief: M2TutorLearnerBriefDto | null = rawBrief
    ? {
        briefSnapshotId: asString(rawBrief.briefSnapshotId),
        purpose: asString(rawBrief.purpose),
        followUpReason: asString(rawBrief.followUpReason),
        workload: asString(rawBrief.workload),
        effectiveScheduledMinutes: asNumber(rawBrief.effectiveScheduledMinutes, 0),
        retrievalStatus: asString(rawBrief.retrievalStatus),
        remediationRepairStrategy: typeof rawBrief.remediationRepairStrategy === 'string' ? rawBrief.remediationRepairStrategy : null,
        staleContext: rawBrief.staleContext === true,
        hasModelContext: rawBrief.hasModelContext === true,
      }
    : null

  const rawTurns = Array.isArray(record.recentTurns) ? record.recentTurns : []
  const recentTurns = rawTurns
    .map(projectClientTutorTurn)
    .filter((turn): turn is M2TutorTurnAllowlistDto => turn !== null)

  const safeLessonHighlights = Array.isArray(record.safeLessonHighlights)
    ? record.safeLessonHighlights.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
    : []

  return {
    enabled: true,
    policyVersion: asString(record.policyVersion),
    studySessionId: asString(record.studySessionId),
    learningVoidId: asString(record.learningVoidId),
    subjectTitle: asString(record.subjectTitle, 'Study session'),
    stepKey: asString(record.stepKey, M2_TUTOR_LIMITS.defaultStepKey),
    objective: {
      objectiveId: asString(rawObjective.objectiveId),
      title: asString(rawObjective.title, 'Focused study session'),
      capability: asString(rawObjective.capability),
      depth: asString(rawObjective.depth, 'working'),
    },
    state,
    sealedAssessmentLocked: record.sealedAssessmentLocked === true || state.sealedAssessmentLocked,
    assistedAttemptContaminated: state.assistedAttemptContaminated,
    freshProblemEligible: state.freshProblemEligible,
    pinnedSources,
    pinnedSourceSnapshotIds: pinnedSources.map(src => src.sourceSnapshotId),
    omittedWithdrawnSourceCount: Math.max(0, Math.floor(asNumber(record.omittedWithdrawnSourceCount, 0))),
    submissionEvidenceWithdrawn: record.submissionEvidenceWithdrawn === true,
    learnerBrief,
    safeLessonHighlights,
    recentTurns,
    truncated: record.truncated === true,
  }
}

export function projectClientWorkingState(raw: unknown): M2WorkingStateDto | null {
  const record = asRecord(stripLearnStandard20ForbiddenFields(raw))
  if (!record) return null
  const studySessionId = asString(record.studySessionId)
  if (!studySessionId) return null
  const phaseRaw = asString(record.phase)
  const phase: M2SessionPhase = phaseRaw === 'orient'
    || phaseRaw === 'guided_practice'
    || phaseRaw === 'independent_check'
    || phaseRaw === 'paused_partial'
    ? phaseRaw
    : 'guided_practice'
  const resumeRaw = asString(record.resumePhase)
  const resumePhase: M2ResumePhase | null = resumeRaw === 'orient'
    || resumeRaw === 'guided_practice'
    || resumeRaw === 'independent_check'
    ? resumeRaw
    : null
  const timerState: M2TimerState = record.timerState === 'paused' ? 'paused' : 'running'
  const activeStudySeconds = Math.max(0, Math.min(M2_WORKING_STATE_LIMITS.maxActiveStudySeconds, Math.floor(asNumber(record.activeStudySeconds, 0))))
  return {
    studySessionId,
    learningVoidId: asString(record.learningVoidId),
    phase,
    resumePhase,
    draftText: asString(record.draftText),
    draftRevision: Math.max(1, Math.floor(asNumber(record.draftRevision, 1))),
    activeStudySeconds,
    activeStudyMinutes: formatActiveMinutes(activeStudySeconds),
    hintTierUsed: asHintTier(record.hintTierUsed),
    assistedHelpUsed: record.assistedHelpUsed === true,
    timerState,
    lastSavedAt: asNumber(record.lastSavedAt, 0),
    endedPartiallyAt: typeof record.endedPartiallyAt === 'number' ? record.endedPartiallyAt : null,
    updatedAt: asNumber(record.updatedAt, 0),
  }
}

export function projectClientTutorApiResponse(raw: unknown): M2TutorApiResponseDto | { enabled: false, reason: string } | null {
  const record = asRecord(stripLearnStandard20ForbiddenFields(raw))
  if (!record) return null
  if (record.enabled === false) {
    return {
      enabled: false,
      reason: asString(record.reason, 'm2_in_session_tutor_disabled'),
    }
  }
  if (record.enabled !== true) return null
  const turn = projectClientTutorTurn(record.turn)
  const state = projectClientStepState(record.state)
  if (!turn || !state) return null

  const revisionCheckpoints = Array.isArray(record.revisionCheckpoints)
    ? record.revisionCheckpoints
        .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
        .slice(0, M2_TUTOR_LIMITS.maxRevisionCheckpoints)
    : undefined

  return {
    enabled: true,
    policyVersion: asString(record.policyVersion),
    action: turn.action,
    provenanceTier: turn.provenanceTier,
    provenanceLabel: turn.provenanceLabel,
    awardsMastery: false,
    turn,
    state,
    ...(revisionCheckpoints && revisionCheckpoints.length > 0 ? { revisionCheckpoints } : {}),
    ...(typeof record.handoffToken === 'string' && record.handoffToken.length > 0 ? { handoffToken: record.handoffToken } : {}),
    ...(typeof record.previousAttemptCycle === 'number' ? { previousAttemptCycle: record.previousAttemptCycle } : {}),
  }
}

/**
 * Strict Learn Standard #20 allowlist projector for server-confirmed check
 * outcomes rendered in MarginCompanionWorkspace. Never passes through rubric
 * criteria, `criterionResults`, answer keys, or provider metadata.
 */
export function projectClientCheckReasoningResult(raw: unknown): M2TutorCheckResultDto | null {
  const record = asRecord(stripLearnStandard20ForbiddenFields(raw))
  if (!record) return null
  const status = asString(record.status)
  if (status !== 'completed' && status !== 'scoring_pending') return null

  const feedbackRec = asRecord(record.feedback)
  const rawMisconceptions = Array.isArray(record.misconceptionFeedback)
    ? record.misconceptionFeedback
    : (Array.isArray(feedbackRec?.misconceptionFeedback) ? feedbackRec.misconceptionFeedback : [])
  const misconceptionFeedback: M2TutorCheckMisconceptionFeedback[] = []
  for (const item of rawMisconceptions) {
    const rec = asRecord(item)
    if (!rec) continue
    const tag = asString(rec.tag).trim()
    const message = asString(rec.message).trim()
    if (!tag || !message) continue
    misconceptionFeedback.push({ tag, message })
  }

  const scorePercent = typeof record.scorePercent === 'number' && Number.isFinite(record.scorePercent)
    ? Math.max(0, Math.min(100, Math.round(record.scorePercent)))
    : null
  const stateRaw = asString(record.state).trim()
  const state = stateRaw.length > 0 ? stateRaw : null
  const nextReviewAt = typeof record.nextReviewAt === 'number' && Number.isFinite(record.nextReviewAt)
    ? record.nextReviewAt
    : null

  const defaultTitle = status === 'scoring_pending'
    ? 'Response saved · scoring still in progress'
    : (scorePercent !== null ? `Reasoning checked · ${scorePercent}%` : 'Reasoning checked by the server')
  const defaultDetail = status === 'scoring_pending'
    ? 'Your reasoning was received by the server, and scoring is still running. Keep this page open or retry safely.'
    : (misconceptionFeedback.length > 0
        ? 'Review the targeted feedback below before moving on or trying a fresh independent problem.'
        : 'Your response was checked and recorded on the server.')

  const customTitle = asString(record.summaryTitle).trim()
  const customDetail = asString(record.summaryDetail).trim()

  return {
    status,
    scorePercent,
    state,
    nextReviewAt,
    replayed: record.replayed === true,
    misconceptionFeedback,
    summaryTitle: customTitle.length > 0 ? customTitle : defaultTitle,
    summaryDetail: customDetail.length > 0 ? customDetail : defaultDetail,
  }
}

export type ValidateCheckReasoningInputResult
  = | { ok: true, response: string, confidence: number }
    | { ok: false, message: string }

/**
 * Validates check-reasoning input against `convex/learnV2Mastery.ts`
 * `validateAttemptRequest` bounds (`1 <= response.length <= 12_000`, integer
 * `confidence` in `1..5`) pre-network (G-02).
 */
export function validateCheckReasoningInput(input: {
  draftText: string
  confidence?: number
}): ValidateCheckReasoningInputResult {
  const response = input.draftText.trim()
  if (response.length === 0) {
    return { ok: false, message: 'Enter your working response before checking it with the server.' }
  }
  if (response.length > M2_WORKING_STATE_LIMITS.maxCheckReasoningChars) {
    return { ok: false, message: `Shorten your reasoning to ${M2_WORKING_STATE_LIMITS.maxCheckReasoningChars.toLocaleString()} characters or fewer and try again.` }
  }
  const confidence = input.confidence === undefined ? 3 : input.confidence
  if (!Number.isInteger(confidence) || confidence < 1 || confidence > 5) {
    return { ok: false, message: 'Confidence must be an integer between 1 and 5.' }
  }
  return { ok: true, response, confidence }
}

// ============================================================================
// Client-to-Server Strict Validator Payload Builders (G-02)
// ============================================================================

export type BuildTutorApiRequestResult
  = | { ok: true, payload: M2TutorApiRequest }
    | { ok: false, message: string }

export function buildTutorApiRequestPayload(input: {
  studySessionId: string
  action: M2TutorAction
  stepKey?: string
  learnerMessage?: string
  learnerDraft?: string
  requestedHintTier?: M2DisclosedHintTier | M2HintTierCode
  submissionId?: string
}): BuildTutorApiRequestResult {
  const studySessionId = input.studySessionId.trim()
  if (!SAFE_CONVEX_ID_RE.test(studySessionId)) {
    return { ok: false, message: 'Study session identifier is not ready yet.' }
  }

  const candidate: Record<string, unknown> = {
    studySessionId,
    action: input.action,
  }

  if (input.stepKey !== undefined && input.stepKey.trim().length > 0) {
    const trimmedStep = input.stepKey.trim()
    if (!SAFE_STEP_KEY_RE.test(trimmedStep)) {
      return { ok: false, message: 'Session step identifier is invalid.' }
    }
    candidate.stepKey = trimmedStep
  }

  if (input.submissionId !== undefined && input.submissionId.trim().length > 0) {
    const trimmedSubmission = input.submissionId.trim()
    if (!SAFE_CONVEX_ID_RE.test(trimmedSubmission)) {
      return { ok: false, message: 'Submission identifier is invalid.' }
    }
    candidate.submissionId = trimmedSubmission
  }

  if (input.action === 'progressive_hint') {
    if (input.requestedHintTier === undefined) {
      return { ok: false, message: 'Select the next progressive hint tier.' }
    }
    candidate.requestedHintTier = input.requestedHintTier
  }

  if (input.action === 'revise_before_answer') {
    const trimmedDraft = (input.learnerDraft ?? '').trim()
    if (trimmedDraft.length === 0) {
      return { ok: false, message: 'Write a quick working draft before requesting revision feedback.' }
    }
    candidate.learnerDraft = trimmedDraft.slice(0, M2_TUTOR_LIMITS.maxLearnerDraftChars)
  }
  else if (input.learnerMessage !== undefined && input.learnerMessage.trim().length > 0) {
    candidate.learnerMessage = input.learnerMessage.trim().slice(0, M2_TUTOR_LIMITS.maxLearnerPromptChars)
  }

  const parsed = m2TutorApiRequestSchema.safeParse(candidate)
  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0]
    return {
      ok: false,
      message: firstIssue?.message ?? 'Invalid tutor request payload',
    }
  }

  return { ok: true, payload: parsed.data }
}

export interface SaveWorkingStatePayload {
  studySessionId: string
  phase: M2SessionPhase
  draftText: string
  draftRevision: number
  activeStudySeconds: number
  hintTierUsed: M2HintTier
  assistedHelpUsed: boolean
  timerState: M2TimerState
}

/**
 * Builds a strictly monotonic `saveSessionWorkingState` payload obeying every
 * `convex/learnM2DailyLoop.ts` invariant (positive revision, non-decreasing
 * activeStudySeconds capped to max single-save delta, high-water hint tier &
 * ever-assisted marker).
 */
export function buildSaveWorkingStateArgs(input: {
  studySessionId: string
  phase: M2SessionPhase
  draftText: string
  nextDraftRevision: number
  desiredActiveStudySeconds: number
  confirmedActiveStudySeconds: number
  highWaterHintTier: M2HintTier
  everAssistedHelpUsed: boolean
  timerState: M2TimerState
}): SaveWorkingStatePayload {
  const safeConfirmedSeconds = Math.max(0, Math.min(M2_WORKING_STATE_LIMITS.maxActiveStudySeconds, Math.floor(input.confirmedActiveStudySeconds)))
  const rawDesired = Math.max(safeConfirmedSeconds, Math.floor(input.desiredActiveStudySeconds))
  const clampedDelta = Math.min(rawDesired, safeConfirmedSeconds + M2_WORKING_STATE_LIMITS.maxSingleSaveDeltaSeconds)
  const activeStudySeconds = Math.min(M2_WORKING_STATE_LIMITS.maxActiveStudySeconds, clampedDelta)
  return {
    studySessionId: input.studySessionId,
    phase: input.phase,
    draftText: input.draftText.slice(0, M2_WORKING_STATE_LIMITS.maxDraftChars),
    draftRevision: Math.max(1, Math.floor(input.nextDraftRevision)),
    activeStudySeconds,
    hintTierUsed: input.highWaterHintTier,
    assistedHelpUsed: input.everAssistedHelpUsed,
    timerState: input.timerState,
  }
}

export interface EndSessionPartiallyPayload {
  studySessionId: string
  draftText: string
  draftRevision: number
  activeStudySeconds: number
  hintTierUsed: M2HintTier
  assistedHelpUsed: boolean
  resumePhase: M2ResumePhase
}

export function buildEndSessionPartiallyArgs(input: {
  studySessionId: string
  draftText: string
  nextDraftRevision: number
  desiredActiveStudySeconds: number
  confirmedActiveStudySeconds: number
  highWaterHintTier: M2HintTier
  everAssistedHelpUsed: boolean
  resumePhase: M2ResumePhase
}): EndSessionPartiallyPayload {
  const base = buildSaveWorkingStateArgs({
    ...input,
    phase: 'paused_partial',
    timerState: 'paused',
  })
  return {
    studySessionId: base.studySessionId,
    draftText: base.draftText,
    draftRevision: base.draftRevision,
    activeStudySeconds: base.activeStudySeconds,
    hintTierUsed: base.hintTierUsed,
    assistedHelpUsed: base.assistedHelpUsed,
    resumePhase: input.resumePhase,
  }
}

// ============================================================================
// Citation Tokenization (Zero v-html)
// ============================================================================

export type TutorCitationSegment
  = | { kind: 'text', text: string }
    | { kind: 'citation', displayNumber: number, sourceSnapshotId: string, sourceTitle: string, provenanceTier: 'T0' | 'T1' }

export interface TutorCitedParagraph {
  segments: TutorCitationSegment[]
}

const INLINE_CITATION_RE = /\[(\d{1,2})\]/g

export function buildCitedParagraphs(
  rawText: string,
  pinnedSources: readonly M2TutorPinnedSourceDto[],
  citedSourceSnapshotIds: readonly string[],
): TutorCitedParagraph[] {
  const normalized = rawText.replace(/\r\n?/g, '\n').trim()
  if (!normalized) return []

  const indexBySnapshotId = new Map<string, number>()
  pinnedSources.forEach((src, idx) => {
    indexBySnapshotId.set(src.sourceSnapshotId, idx + 1)
  })

  const allowedCitedNumbers = new Set<number>()
  for (const id of citedSourceSnapshotIds) {
    const num = indexBySnapshotId.get(id)
    if (num !== undefined) allowedCitedNumbers.add(num)
  }

  const usedNumbers = new Set<number>()
  const paragraphs = normalized
    .split(/\n{2,}/)
    .map(p => p.trim())
    .filter(Boolean)

  const parsed: TutorCitedParagraph[] = paragraphs.map((paragraph) => {
    const segments: TutorCitationSegment[] = []
    let lastIndex = 0
    INLINE_CITATION_RE.lastIndex = 0
    for (let match = INLINE_CITATION_RE.exec(paragraph); match; match = INLINE_CITATION_RE.exec(paragraph)) {
      const num = Number.parseInt(match[1] ?? '', 10)
      const source = Number.isSafeInteger(num) && num >= 1 && num <= pinnedSources.length
        ? pinnedSources[num - 1]
        : undefined
      if (!source) continue
      if (match.index > lastIndex) {
        segments.push({ kind: 'text', text: paragraph.slice(lastIndex, match.index) })
      }
      segments.push({
        kind: 'citation',
        displayNumber: num,
        sourceSnapshotId: source.sourceSnapshotId,
        sourceTitle: source.title,
        provenanceTier: source.provenanceTier,
      })
      usedNumbers.add(num)
      lastIndex = match.index + match[0].length
    }
    if (lastIndex < paragraph.length) {
      segments.push({ kind: 'text', text: paragraph.slice(lastIndex) })
    }
    if (segments.length === 0) {
      segments.push({ kind: 'text', text: paragraph })
    }
    return { segments }
  })

  // Append any verified cited sourceSnapshotIds not already rendered inline onto the final paragraph.
  const remaining = [...allowedCitedNumbers]
    .filter(num => !usedNumbers.has(num))
    .sort((a, b) => a - b)

  if (remaining.length > 0 && parsed.length > 0) {
    const last = parsed[parsed.length - 1]!
    for (const num of remaining) {
      const source = pinnedSources[num - 1]
      if (!source) continue
      last.segments.push({
        kind: 'citation',
        displayNumber: num,
        sourceSnapshotId: source.sourceSnapshotId,
        sourceTitle: source.title,
        provenanceTier: source.provenanceTier,
      })
    }
  }

  return parsed
}

// ============================================================================
// Distinct Truthful Error Classification (G-06 / G-08)
// ============================================================================

function extractStatusCode(error: unknown): number | null {
  if (!error || typeof error !== 'object') return null
  const record = error as { statusCode?: unknown, status?: unknown, response?: { status?: unknown }, data?: { statusCode?: unknown } }
  const candidate = record.statusCode ?? record.status ?? record.response?.status ?? record.data?.statusCode
  return typeof candidate === 'number' && Number.isFinite(candidate) ? candidate : null
}

function extractErrorMessage(error: unknown): string {
  if (!error) return ''
  if (typeof error === 'string') return error
  if (error instanceof Error) {
    const withData = error as Error & { data?: { message?: unknown, statusMessage?: unknown } }
    if (typeof withData.data?.message === 'string' && withData.data.message.trim()) {
      return withData.data.message.trim()
    }
    if (typeof withData.data?.statusMessage === 'string' && withData.data.statusMessage.trim()) {
      return withData.data.statusMessage.trim()
    }
    return error.message
  }
  const rec = asRecord(error)
  if (rec) {
    if (typeof rec.message === 'string') return rec.message
    const data = asRecord(rec.data)
    if (data && typeof data.message === 'string') return data.message
  }
  return ''
}

export function classifyTutorError(error: unknown, activeMinutes: number): M2TutorErrorState {
  if (isAbortDomException(error)) {
    return {
      kind: 'aborted',
      title: '',
      detail: '',
      retryable: false,
      shouldWipeSession: false,
      shouldLockTutor: false,
    }
  }

  const statusCode = extractStatusCode(error)
  const message = extractErrorMessage(error)
  const lower = message.toLowerCase()
  const minutesText = formatMinutesLabel(activeMinutes)

  if (statusCode === 404 || lower.includes('m2_in_session_tutor_disabled') || lower === 'not found') {
    return {
      kind: 'disabled',
      title: 'Grounded tutor unavailable',
      detail: 'In-session tutor access is currently turned off for this session.',
      retryable: false,
      shouldWipeSession: true,
      shouldLockTutor: true,
    }
  }

  if (statusCode === 401 || lower.includes('authentication required')) {
    return {
      kind: 'unauthenticated',
      title: 'Sign in to continue with the tutor',
      detail: `Your draft and ${minutesText} remain saved locally while you reconnect your account.`,
      retryable: false,
      shouldWipeSession: false,
      shouldLockTutor: false,
    }
  }

  if (lower.includes('locked or held-out assessment') || lower.includes('sealed_assessment_locked')) {
    return {
      kind: 'sealed_assessment',
      title: 'Tutor paused during independent check',
      detail: 'Tutor assistance is unavailable while a locked or held-out assessment is active.',
      retryable: false,
      shouldWipeSession: false,
      shouldLockTutor: true,
    }
  }

  if (lower.includes('learn standard #20') || lower.includes('isolation policy')) {
    return {
      kind: 'policy_blocked',
      title: 'Response withheld to protect your assessment',
      detail: 'That tutor response could not be shown safely. Try another explanation mode or review your pinned T0 sources.',
      retryable: true,
      shouldWipeSession: false,
      shouldLockTutor: false,
    }
  }

  if (
    statusCode === 403
    || lower.includes('learn v2 access denied')
    || lower.includes('owner user record is required')
  ) {
    return {
      kind: 'access_denied',
      title: 'Grounded tutor is not available for this account',
      detail: 'Tutor history and excerpts are hidden until learning access is confirmed.',
      retryable: false,
      shouldWipeSession: true,
      shouldLockTutor: true,
    }
  }

  if (lower.includes('withdrawn') || lower.includes('evidence has been withdrawn')) {
    return {
      kind: 'source_withdrawn',
      title: 'Pinned source evidence was withdrawn',
      detail: 'One or more linked sources are no longer available. Review your workspace sources before asking the tutor again.',
      retryable: false,
      shouldWipeSession: false,
      shouldLockTutor: true,
    }
  }

  if (lower.includes('teaching_not_closed') || lower.includes('complete required formative practice')) {
    return {
      kind: 'validation',
      title: 'Finish the required practice step first',
      detail: 'Complete your prediction and faded practice responses before opening a fresh independent problem.',
      retryable: false,
      shouldWipeSession: false,
      shouldLockTutor: false,
    }
  }

  if (lower.includes('application_already_open') || lower.includes('must be replaced or closed')) {
    return {
      kind: 'conflict',
      title: 'Current application is still open',
      detail: 'Complete or replace your open independent application before starting a fresh unassisted cycle.',
      retryable: false,
      shouldWipeSession: false,
      shouldLockTutor: false,
    }
  }

  if (lower.includes('application_already_sealed')) {
    return {
      kind: 'sealed_assessment',
      title: 'Application already submitted',
      detail: 'This session’s independent application is already sealed.',
      retryable: false,
      shouldWipeSession: false,
      shouldLockTutor: true,
    }
  }

  if (
    statusCode === 409
    || lower.includes('cannot skip')
    || lower.includes('stale tutor attempt cycle')
    || lower.includes('prior assisted help')
    || lower.includes('attempt cycle limit')
  ) {
    return {
      kind: 'conflict',
      title: 'Session step updated',
      detail: message || 'The tutor state changed. Refreshing your current step before retrying.',
      retryable: true,
      shouldWipeSession: false,
      shouldLockTutor: false,
    }
  }

  if (statusCode === 400) {
    return {
      kind: 'validation',
      title: 'Check your input before asking again',
      detail: message || 'Please adjust your draft or selection and try again.',
      retryable: false,
      shouldWipeSession: false,
      shouldLockTutor: false,
    }
  }

  // 502 / 503 / 504 / offline / network errors -> calm Warm Focus retry banner matching approved.html
  return {
    kind: 'transient_network',
    title: 'Tutor connection interrupted · Retrying',
    detail: `Your draft and ${minutesText} stay saved locally. Pinned T0 excerpts remain readable offline.`,
    retryable: true,
    shouldWipeSession: false,
    shouldLockTutor: false,
  }
}

// ============================================================================
// Local Offline Resilience Storage (wiped immediately on disable / refusal)
// Strictly stores learner draft/timer/phase + unsynced revision metadata ONLY —
// NEVER tutor prose, excerpts, Mermaid source, or revision checkpoints.
// ============================================================================

export interface LocalDraftBackup {
  draftText: string
  activeStudySeconds: number
  phase: M2SessionPhase
  savedAt: number
  dirty: boolean
  baseDraftRevision: number
  /** Distinguishes backups carrying explicit `dirty` metadata from legacy backups without it. */
  hasDirtyFlag?: boolean
}

const LOCAL_BACKUP_PREFIX = 'budds:m2-tutor-draft:'

export function readLocalDraftBackup(studySessionId: string): LocalDraftBackup | null {
  if (typeof window === 'undefined' || !studySessionId) return null
  try {
    const raw = window.sessionStorage.getItem(`${LOCAL_BACKUP_PREFIX}${studySessionId}`)
    if (!raw) return null
    const parsed = asRecord(JSON.parse(raw))
    if (!parsed || typeof parsed.draftText !== 'string') return null
    const phaseRaw = asString(parsed.phase)
    const phase: M2SessionPhase = phaseRaw === 'orient'
      || phaseRaw === 'guided_practice'
      || phaseRaw === 'independent_check'
      || phaseRaw === 'paused_partial'
      ? phaseRaw
      : 'guided_practice'
    const hasDirtyFlag = typeof parsed.dirty === 'boolean'
    const dirty = hasDirtyFlag ? (parsed.dirty as boolean) : false
    const baseDraftRevision = typeof parsed.baseDraftRevision === 'number'
      && Number.isFinite(parsed.baseDraftRevision)
      && parsed.baseDraftRevision >= 0
      ? Math.floor(parsed.baseDraftRevision)
      : 0
    return {
      draftText: parsed.draftText.slice(0, M2_WORKING_STATE_LIMITS.maxDraftChars),
      activeStudySeconds: Math.max(0, Math.min(M2_WORKING_STATE_LIMITS.maxActiveStudySeconds, Math.floor(asNumber(parsed.activeStudySeconds, 0)))),
      phase,
      savedAt: Math.max(0, asNumber(parsed.savedAt, 0)),
      dirty,
      baseDraftRevision,
      hasDirtyFlag,
    }
  }
  catch {
    return null
  }
}

export function writeLocalDraftBackup(
  studySessionId: string,
  backup: Omit<LocalDraftBackup, 'hasDirtyFlag'>,
): void {
  if (typeof window === 'undefined' || !studySessionId) return
  try {
    // Explicit allowlist serialization: strictly learner working-draft metadata only.
    const safePayload = {
      draftText: backup.draftText.slice(0, M2_WORKING_STATE_LIMITS.maxDraftChars),
      activeStudySeconds: Math.max(0, Math.min(M2_WORKING_STATE_LIMITS.maxActiveStudySeconds, Math.floor(asNumber(backup.activeStudySeconds, 0)))),
      phase: backup.phase,
      savedAt: Math.max(0, asNumber(backup.savedAt, Date.now())),
      dirty: backup.dirty === true,
      baseDraftRevision: Math.max(0, Math.floor(asNumber(backup.baseDraftRevision, 0))),
    }
    window.sessionStorage.setItem(`${LOCAL_BACKUP_PREFIX}${studySessionId}`, JSON.stringify(safePayload))
  }
  catch {
    // Ignore private-browsing quota failures.
  }
}

/**
 * Determines whether a local `sessionStorage` draft backup holds newer unsynced
 * learner edits that must be preserved during initial reload hydration instead
 * of being overwritten by an existing server working-state row.
 */
export function shouldPreferLocalDraftBackup(
  backup: LocalDraftBackup | null,
  server: Pick<M2WorkingStateDto, 'draftText' | 'draftRevision' | 'activeStudySeconds' | 'phase' | 'lastSavedAt'>,
): boolean {
  if (!backup) return false
  const hasUnsyncedDiff = backup.draftText !== server.draftText
    || backup.activeStudySeconds > server.activeStudySeconds
    || backup.phase !== server.phase
  if (!hasUnsyncedDiff) return false

  if (backup.hasDirtyFlag !== false) {
    if (!backup.dirty) return false
    return backup.baseDraftRevision >= server.draftRevision || backup.savedAt > server.lastSavedAt
  }

  // Legacy backup format without explicit `dirty` flag: preserve only if strictly newer timestamp.
  return backup.savedAt > server.lastSavedAt
}

export function clearLocalDraftBackup(studySessionId: string): void {
  if (typeof window === 'undefined' || !studySessionId) return
  try {
    window.sessionStorage.removeItem(`${LOCAL_BACKUP_PREFIX}${studySessionId}`)
  }
  catch {
    // Ignore storage access errors.
  }
}

// ============================================================================
// Warm Focus Semantic Tailwind Classes (zero raw hex, raw amber, or style blocks)
// ============================================================================

export const MC_FOCUS_RING
  = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--learn-focus-ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-background forced-colors:focus-visible:outline-2 forced-colors:focus-visible:outline-offset-2 forced-colors:focus-visible:outline-[Highlight] forced-colors:focus-visible:ring-0'

export const MC_BTN_PRIMARY
  = `inline-flex min-h-11 max-w-full items-center justify-center gap-2 rounded-xl bg-primary px-[18px] py-2 text-center text-sm font-semibold leading-[1.3] text-primary-foreground transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50 motion-reduce:transition-none ${MC_FOCUS_RING}`

export const MC_BTN_OUTLINE
  = `inline-flex min-h-11 max-w-full items-center justify-center gap-[7px] rounded-xl border border-input bg-transparent px-3.5 py-2 text-center text-[13px] font-medium leading-[1.3] text-foreground transition-colors hover:bg-secondary disabled:cursor-not-allowed disabled:opacity-50 motion-reduce:transition-none aria-pressed:border-primary aria-pressed:bg-[var(--source-highlight)] aria-pressed:font-semibold ${MC_FOCUS_RING}`

export const MC_BTN_OUTLINE_SM
  = `inline-flex min-h-11 max-w-full items-center justify-center gap-1.5 rounded-[10px] border border-input bg-transparent px-3 py-1.5 text-center font-inter text-xs font-medium leading-[1.3] text-foreground transition-colors hover:bg-secondary disabled:cursor-not-allowed disabled:opacity-50 motion-reduce:transition-none aria-expanded:border-primary aria-expanded:bg-[var(--source-highlight)] aria-expanded:font-semibold ${MC_FOCUS_RING}`

export const MC_BTN_GHOST_SM
  = `inline-flex min-h-11 max-w-full items-center justify-center gap-1.5 rounded-[10px] px-2.5 py-1.5 text-center font-inter text-xs font-medium leading-[1.3] text-foreground transition-colors hover:bg-secondary disabled:cursor-not-allowed disabled:opacity-50 motion-reduce:transition-none ${MC_FOCUS_RING}`

export const MC_MODE_BTN
  = `inline-flex min-h-11 max-w-full items-center justify-center gap-1.5 rounded-[10px] border border-input bg-background px-3 py-1.5 text-center font-inter text-xs font-medium leading-[1.3] text-foreground transition-colors hover:bg-secondary disabled:cursor-not-allowed disabled:opacity-50 motion-reduce:transition-none aria-pressed:border-primary aria-pressed:bg-[var(--source-highlight)] aria-pressed:font-semibold ${MC_FOCUS_RING}`

export const MC_CITE_PILL
  = `ml-0.5 inline-flex min-h-[26px] min-w-[28px] items-center justify-center rounded-md bg-primary px-[7px] align-baseline font-inter text-xs font-semibold leading-none text-primary-foreground transition-opacity hover:opacity-90 motion-reduce:transition-none ${MC_FOCUS_RING}`
