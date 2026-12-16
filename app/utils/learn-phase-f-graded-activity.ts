import {
  LEARN_V2_ASSESSMENT_DISCLOSURE_VERSION,
  LEARN_V2_POST_SEAL_TEACHING_REASONS,
  LEARN_V2_POST_SEAL_TEACHING_VERSION,
  LEARN_V2_PUBLIC_FEEDBACK_CODES,
  learnPostSealTeachingReferenceSchema,
  learnTeachingCitationSchema,
} from '#shared/learn-v2-assessment-disclosure'
import {
  LEARN_V2_ASSESSMENT_CAPABILITIES_VERSION,
  LEARN_V2_ASSESSMENT_PHASES,
  type LearnAssessmentPhase,
} from '#shared/learn-v2-delayed-check'
import {
  LEARN_DELIVERED_OPTIONS_MAX,
  LEARN_DELIVERED_OPTIONS_MIN,
  learnDeliveredOptionSchema,
  learnMeasurementResponseSpecSchema,
} from '#shared/learn-v2-measurement'
import {
  LEARN_V2_RESPONSE_CONTRACT_VERSION,
  type LEARN_V2_RESPONSE_REJECTION_CODES,
  learnAcceptResponseRequestSchema,
  learnIdSchema,
  learnResponseIdempotencyKeySchema,
  learnResponsePayloadSchema,
  learnResponseReceiptSchema,
  learnResponseTargetSchema,
  learnRevisionSchema,
  learnTextSchema,
  type LearnResponsePayload,
  type LearnResponseReceipt,
  type LearnResponseTarget,
} from '#shared/learn-v2-responses'

export const LEARN_PHASE_F_PUBLIC_API_VERSION = 'learn-v2.public-api.v1' as const
export const LEARN_PHASE_F_DISCLOSURE_VERSION = LEARN_V2_ASSESSMENT_DISCLOSURE_VERSION
export const LEARN_PHASE_F_POST_SEAL_VERSION = LEARN_V2_POST_SEAL_TEACHING_VERSION
export const LEARN_PHASE_F_RESPONSE_VERSION = LEARN_V2_RESPONSE_CONTRACT_VERSION
export const LEARN_PHASE_F_LOCAL_DRAFT_PREFIX = 'budds:learn-phase-f-draft:v1:' as const

export type PhaseFOpportunityMode = 'standard' | 'test_only'
export type PhaseFActivityFormat = 'keyed' | 'numeric'
export type PhaseFScoredOutcome = typeof LEARN_V2_PUBLIC_FEEDBACK_CODES[number]
export type PhaseFRejectionCode = typeof LEARN_V2_RESPONSE_REJECTION_CODES[number]
export type PhaseFPostSealReasonCode = typeof LEARN_V2_POST_SEAL_TEACHING_REASONS[number]

export type PhaseFGradedActivityViewState =
  | 'checking_access'
  | 'loading'
  | 'entry_fresh'
  | 'entry_resumed'
  | 'entry_invalid'
  | 'sealed_pending'
  | 'already_submitted'
  | 'scored_result'
  | 'retryable_error'
  | 'unavailable'
  | 'access_denied'

export interface PhaseFServerOptionInput {
  optionId: string
  text: string
}

export interface PhaseFDeliveredOptionDto {
  readonly optionId: string
  readonly displayPrefix: string
  readonly text: string
}

export interface PhaseFStimulusObservationDto {
  readonly label: string
  readonly value: string
}

export interface PhaseFStimulusTableDto {
  readonly headers: readonly string[]
  readonly rows: ReadonlyArray<readonly string[]>
}

export interface PhaseFStimulusViewDto {
  readonly title: string
  readonly prose: readonly string[]
  readonly observations: readonly PhaseFStimulusObservationDto[]
  readonly table: PhaseFStimulusTableDto | null
}

export interface PhaseFAssessmentIdentityDto {
  readonly kind: 'measurement' | 'session_application' | 'calibration'
  readonly promptDigest: string
}

interface PhaseFDeliveredActivityBaseDto {
  readonly assessmentOpportunityId: string
  readonly deliveryGrantId: string
  readonly identity: PhaseFAssessmentIdentityDto
  readonly phase: LearnAssessmentPhase
  readonly prompt: string
  readonly instructions: string
  readonly stimulus: PhaseFStimulusViewDto | null
}

export interface PhaseFDeliveredKeyedActivityDto extends PhaseFDeliveredActivityBaseDto {
  readonly format: 'keyed'
  readonly maxSelections: 1
  readonly options: readonly PhaseFDeliveredOptionDto[]
}

export interface PhaseFDeliveredNumericActivityDto extends PhaseFDeliveredActivityBaseDto {
  readonly format: 'numeric'
  readonly unit: string
}

export type PhaseFDeliveredActivityDto =
  | PhaseFDeliveredKeyedActivityDto
  | PhaseFDeliveredNumericActivityDto

export type PhaseFDeliveryProjectionResult =
  | { readonly status: 'delivered', readonly activity: PhaseFDeliveredActivityDto }
  | { readonly status: 'disabled', readonly reasonCode: 'disabled' }
  | { readonly status: 'unavailable', readonly reasonCode: string }

export interface PhaseFAssessmentCapabilitiesDto {
  readonly status: 'disabled' | 'unavailable' | 'available'
  readonly canDeliver: boolean
  readonly canSubmit: boolean
  readonly canRequestAssistance: boolean
  readonly canTeachSeparateCase: boolean
  readonly canReadFeedback: boolean
}

export type PhaseFAssessmentStateDto =
  | {
    readonly status: 'available'
    readonly assessmentOpportunityId: string
    readonly revision: number
    readonly phase: LearnAssessmentPhase
    readonly submissionId: string | null
    readonly capabilities: PhaseFAssessmentCapabilitiesDto
  }
  | { readonly status: 'disabled', readonly reasonCodes: readonly string[] }
  | { readonly status: 'unavailable', readonly reasonCodes: readonly string[] }

export type PhaseFSealedBodyDto =
  | { readonly bodyAvailability: 'available', readonly payload: LearnResponsePayload }
  | { readonly bodyAvailability: 'unavailable', readonly reasonCode: 'evidence_unavailable' }
  | { readonly bodyAvailability: 'purged', readonly reasonCode: 'evidence_unavailable', readonly purgedAt: number }

export interface PhaseFSafeOutcomeDto {
  readonly outcome: PhaseFScoredOutcome
  readonly feedbackCodes: readonly PhaseFScoredOutcome[]
  readonly scoreCommittedAt: number
}

export interface PhaseFResponseWorkDto {
  readonly submissionId: string
  readonly acceptedAt: number
  readonly currentEligibility: 'eligible' | 'excluded' | 'unknown'
  readonly validityStatus: 'valid' | 'excluded' | 'unknown'
  readonly excludedByEvidence: boolean
  readonly body: PhaseFSealedBodyDto
  readonly result: PhaseFSafeOutcomeDto | null
}

export type PhaseFResponseStateDto =
  | {
    readonly status: 'available'
    readonly revision: number
    readonly state: 'open' | 'accepted' | 'terminal'
    readonly work: PhaseFResponseWorkDto | null
  }
  | { readonly status: 'disabled', readonly reasonCodes: readonly string[] }
  | { readonly status: 'unavailable', readonly reasonCodes: readonly string[] }

export interface PhaseFPostSealCitationDto {
  readonly sourceRef: string
  readonly label: string
}

export interface PhaseFPostSealFeedbackDto {
  readonly text: string
  readonly isWebUnverified: boolean
  readonly citations: readonly PhaseFPostSealCitationDto[]
}

export interface PhaseFPostSealLessonDto {
  readonly paragraphs: readonly string[]
  readonly isWebUnverified: boolean
  readonly citations: readonly PhaseFPostSealCitationDto[]
}

export type PhaseFPostSealTeachingDto =
  | {
    readonly status: 'available'
    readonly assessmentOpportunityId: string
    readonly feedback: PhaseFPostSealFeedbackDto | null
    readonly lesson: PhaseFPostSealLessonDto | null
    readonly feedbackAvailability: 'scoring_pending' | 'feedback_publishing' | 'available' | 'unavailable'
    readonly hasLesson: boolean
    readonly hasPractice: boolean
  }
  | {
    readonly status: 'unavailable'
    readonly reasonCode: PhaseFPostSealReasonCode
  }

export interface PhaseFCitationClaimDto {
  readonly claimId: string
  readonly claimText: string
  readonly locator: string | null
  readonly origin: 'folder_document' | 'user_url' | 'open_database' | 'general_web_search'
}

export type PhaseFCitationSourceDto =
  | {
    readonly status: 'available'
    readonly claims: readonly PhaseFCitationClaimDto[]
  }
  | {
    readonly status: 'unavailable'
    readonly reasonCode: 'disabled' | 'unavailable' | 'evidence_unavailable' | 'verification_incomplete'
  }

export interface PhaseFLocalDraft {
  readonly format: PhaseFActivityFormat
  readonly selectedOptionId: string | null
  readonly numericText: string
  readonly savedAt: number
}

export interface PhaseFSubmitFailureState {
  readonly kind: 'offline' | 'stale_revision' | 'retryable' | 'rejected' | 'network'
  readonly title: string
  readonly detail: string
  readonly retryable: boolean
  readonly needsRefresh: boolean
}

export interface PhaseFRetryableScoringState {
  readonly kind: 'retryable_failure' | 'reconciliation_required' | 'polling_exhausted' | 'network'
  readonly title: string
  readonly detail: string
  readonly ctaLabel?: string
}

export interface PhaseFNextStepCopy {
  readonly caption: string
  readonly title: string
  readonly description: string
  readonly ctaLabel: string
  readonly actionKind: 'continue_teaching' | 'open_review' | 'return_today'
}

export const PHASE_F_FORBIDDEN_STANDARD_20_KEYS = Object.freeze([
  'answerKey',
  'answer_key',
  'acceptedSets',
  'accepted_sets',
  'expected',
  'expectedAnswer',
  'absoluteTolerance',
  'relativeTolerance',
  'tolerance',
  'toleranceRule',
  'rubric',
  'rubricSnapshot',
  'criteria',
  'criterionResults',
  'criterion_results',
  'weightPercent',
  'weight_percent',
  'weights',
  'scorePercent',
  'score_percent',
  'thresholdPercent',
  'threshold_percent',
  'privateScoring',
  'referenceSolution',
  'derivation',
  'isCorrect',
  'correctOptionId',
  'correctKey',
  'masteryState',
  'masteryCalculation',
  'mastery_calculation',
  'tier',
  'provenanceTier',
  'generatorVersion',
  'providerModel',
  'scoringBinding',
  'misconceptionTags',
] as const)

const FORBIDDEN_STANDARD_20_KEY_SET = new Set<string>(PHASE_F_FORBIDDEN_STANDARD_20_KEYS)

const FORBIDDEN_STANDARD_20_TEXT_PATTERNS: readonly RegExp[] = [
  /\b(?:answer\s+key|acceptedSets|privateScoring|criterionResults|rubricSnapshot|weightPercent|absoluteTolerance|relativeTolerance|thresholdPercent|scorePercent)\b/i,
  /\b(?:grading\s+criteria|scoring\s+rubric|numeric\s+tolerance|mastery\s+calculation|passing\s+threshold)\b/i,
  /\bT[0-2]\b/,
]

const PERCENTAGE_TEXT_PATTERN = /\b\d+(?:\.\d+)?\s*%/

const ASSESSMENT_PHASE_SET = new Set<string>(LEARN_V2_ASSESSMENT_PHASES)
const PUBLIC_FEEDBACK_CODE_SET = new Set<string>(LEARN_V2_PUBLIC_FEEDBACK_CODES)
const POST_SEAL_REASON_SET = new Set<string>(LEARN_V2_POST_SEAL_TEACHING_REASONS)
const CITATION_ORIGINS = new Set(['folder_document', 'user_url', 'open_database', 'general_web_search'])

const SAFE_ID_SCHEMA = learnIdSchema<'learnAssessmentOpportunities'>()
const SAFE_SUBMISSION_ID_SCHEMA = learnIdSchema<'learnResponses'>()
const SAFE_OPTION_ID_SCHEMA = learnDeliveredOptionSchema.shape.optionId
const SAFE_OPTION_TEXT_SCHEMA = learnDeliveredOptionSchema.shape.text
const SAFE_SOURCE_REF_SCHEMA = learnTextSchema(200)

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value))
}

function readSafeString(value: unknown, maxLength: number): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (trimmed.length === 0 || trimmed.length > maxLength) return null
  return trimmed
}

function readSafeReasonCodes(value: unknown): readonly string[] {
  if (!Array.isArray(value)) return []
  const out: string[] = []
  for (const item of value) {
    if (typeof item === 'string' && item.trim().length > 0 && item.length <= 96) {
      out.push(item.trim())
    }
    if (out.length >= 32) break
  }
  return Object.freeze(out)
}

export function createPhaseFAbortError(message = 'Aborted'): DOMException {
  return new DOMException(message, 'AbortError')
}

export function isPhaseFAbortError(cause: unknown): boolean {
  return cause instanceof DOMException && cause.name === 'AbortError'
}

export function createPhaseFIdempotencyKey(prefix: string): string {
  const cleanPrefix = prefix.replace(/[^A-Za-z0-9._~-]/g, '-').slice(0, 48) || 'phase-f'
  const randomPart = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2, 12)}-${Math.random().toString(36).slice(2, 10)}`
  const candidate = `${cleanPrefix}-${randomPart}`.slice(0, 128)
  const padded = candidate.length >= 16 ? candidate : `${candidate}-${'0'.repeat(16 - candidate.length)}`
  return learnResponseIdempotencyKeySchema.parse(padded)
}

/**
 * Deterministic stable idempotency key per sealed submissionId so reloads and
 * pending-score polls reconcile idempotently against `scoreMasterySubmission`.
 */
export function createDeterministicPhaseFScoreKey(submissionId: string): string {
  const cleanSub = submissionId.replace(/[^A-Za-z0-9._~-]/g, '-').slice(0, 110)
  const candidate = `phase-f-score-${cleanSub}`.slice(0, 128)
  const padded = candidate.length >= 16 ? candidate : `${candidate}-${'0'.repeat(16 - candidate.length)}`
  return learnResponseIdempotencyKeySchema.parse(padded)
}

export function isValidPhaseFId(value: unknown): value is string {
  return SAFE_ID_SCHEMA.safeParse(value).success
}

export function isAccessDeniedOrDisabledError(cause: unknown): boolean {
  if (!cause) return false
  if (typeof cause === 'object' && cause !== null) {
    const rec = cause as { statusCode?: unknown, status?: unknown, code?: unknown, data?: unknown, message?: unknown }
    if (rec.statusCode === 401 || rec.statusCode === 403 || rec.status === 401 || rec.status === 403) return true
    if (rec.code === 'disabled' || rec.code === 'unauthorized' || rec.data === 'disabled' || rec.data === 'unauthorized') return true
  }
  const message = cause instanceof Error ? cause.message : typeof cause === 'string' ? cause : ''
  return /(?:learn\s*v2\s*access\s*denied|authentication\s+required|unauthorized|access\s+denied|pilot\s+access\s+revoked|capability\s+disabled)/i.test(message)
}

export function containsLearnStandard20Leak(
  text: string,
  options: { readonly allowPercentages?: boolean } = {},
): boolean {
  if (!text) return false
  for (const pattern of FORBIDDEN_STANDARD_20_TEXT_PATTERNS) {
    if (pattern.test(text)) return true
  }
  if (!options.allowPercentages && PERCENTAGE_TEXT_PATTERN.test(text)) {
    return true
  }
  return false
}

export function scanClientStateForStandard20Leaks(
  value: unknown,
  options: { readonly allowPercentagesInContent?: boolean } = {},
): readonly string[] {
  const findings: string[] = []
  const seen = new Set<object>()

  const visit = (node: unknown, path: string) => {
    if (node === null || node === undefined) return
    if (typeof node === 'string') {
      if (containsLearnStandard20Leak(node, { allowPercentages: options.allowPercentagesInContent === true })) {
        findings.push(`forbidden_text:${path}`)
      }
      return
    }
    if (typeof node !== 'object') return
    if (seen.has(node)) return
    seen.add(node)

    if (Array.isArray(node)) {
      node.forEach((item, index) => visit(item, `${path}[${index}]`))
      return
    }
    for (const [key, entry] of Object.entries(node as Record<string, unknown>)) {
      const nextPath = path ? `${path}.${key}` : key
      if (FORBIDDEN_STANDARD_20_KEY_SET.has(key)) {
        findings.push(`forbidden_key:${nextPath}`)
      }
      visit(entry, nextPath)
    }
  }

  visit(value, '')
  return Object.freeze(findings)
}

export type PhaseFNumericValidationResult =
  | {
    readonly valid: true
    readonly normalized: string
    readonly numericValue: number
    readonly payload: Extract<LearnResponsePayload, { kind: 'numeric' }>
  }
  | {
    readonly valid: false
    readonly reason: 'empty' | 'unit_included' | 'non_finite' | 'invalid_format' | 'invalid_unit'
    readonly message: string
  }

export function validatePhaseFNumericInput(raw: string, declaredUnit: string): PhaseFNumericValidationResult {
  const unit = readSafeString(declaredUnit, 100)
  if (!unit) {
    return {
      valid: false,
      reason: 'invalid_unit',
      message: 'This numeric activity does not have a valid unit configured.',
    }
  }
  const trimmed = String(raw ?? '').trim()
  if (trimmed.length === 0) {
    return {
      valid: false,
      reason: 'empty',
      message: 'Enter a number before you submit.',
    }
  }
  if (/^[+-]?(?:nan|inf(?:inity)?)$/i.test(trimmed)) {
    return {
      valid: false,
      reason: 'non_finite',
      message: 'Enter a finite number before you submit.',
    }
  }
  if (/[a-zA-Z/%°]/.test(trimmed)) {
    return {
      valid: false,
      reason: 'unit_included',
      message: `Enter only the number. The unit (${unit}) is already set.`,
    }
  }
  if (!/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(trimmed)) {
    return {
      valid: false,
      reason: 'invalid_format',
      message: 'Enter a valid number using digits and at most one decimal point (for example, 4 or 4.5).',
    }
  }
  const parsedNumber = Number(trimmed)
  if (!Number.isFinite(parsedNumber)) {
    return {
      valid: false,
      reason: 'non_finite',
      message: 'Enter a finite number before you submit.',
    }
  }
  const numericValue = Object.is(parsedNumber, -0) ? 0 : parsedNumber
  const normalized = Object.is(parsedNumber, -0) ? '0' : trimmed
  const payloadCandidate = { kind: 'numeric' as const, value: numericValue, unit }
  const contractCheck = learnResponsePayloadSchema.safeParse(payloadCandidate)
  if (!contractCheck.success || contractCheck.data.kind !== 'numeric') {
    return {
      valid: false,
      reason: 'non_finite',
      message: 'Enter a finite number before you submit.',
    }
  }
  return {
    valid: true,
    normalized,
    numericValue,
    payload: contractCheck.data,
  }
}

export type PhaseFKeyedValidationResult =
  | {
    readonly valid: true
    readonly option: PhaseFDeliveredOptionDto
    readonly payload: Extract<LearnResponsePayload, { kind: 'keyed' }>
  }
  | {
    readonly valid: false
    readonly reason: 'empty' | 'unknown_option'
    readonly message: string
  }

export function validatePhaseFKeyedSelection(
  selectedOptionId: string | null,
  deliveredOptions: readonly PhaseFDeliveredOptionDto[],
): PhaseFKeyedValidationResult {
  if (!selectedOptionId || selectedOptionId.trim().length === 0) {
    return {
      valid: false,
      reason: 'empty',
      message: 'Choose an option before you submit.',
    }
  }
  const matched = deliveredOptions.find(opt => opt.optionId === selectedOptionId)
  if (!matched) {
    return {
      valid: false,
      reason: 'unknown_option',
      message: 'Choose one of the delivered options before you submit.',
    }
  }
  const payloadCandidate = { kind: 'keyed' as const, keys: [matched.optionId] }
  const contractCheck = learnResponsePayloadSchema.safeParse(payloadCandidate)
  if (!contractCheck.success || contractCheck.data.kind !== 'keyed') {
    return {
      valid: false,
      reason: 'unknown_option',
      message: 'Choose one of the delivered options before you submit.',
    }
  }
  return {
    valid: true,
    option: matched,
    payload: contractCheck.data,
  }
}

export type PhaseFBuiltRequest<T> =
  | { readonly ok: true, readonly request: T }
  | { readonly ok: false, readonly reason: string }

export function buildAssessmentReferenceRequest(assessmentOpportunityId: string): PhaseFBuiltRequest<{
  readonly version: typeof LEARN_PHASE_F_PUBLIC_API_VERSION
  readonly assessmentOpportunityId: string
}> {
  if (!SAFE_ID_SCHEMA.safeParse(assessmentOpportunityId).success) {
    return { ok: false, reason: 'invalid_opportunity_id' }
  }
  return {
    ok: true,
    request: {
      version: LEARN_PHASE_F_PUBLIC_API_VERSION,
      assessmentOpportunityId,
    },
  }
}

export function buildGrantAssessmentDeliveryRequest(input: {
  readonly assessmentOpportunityId: string
  readonly expectedRevision: number
  readonly idempotencyKey: string
}): PhaseFBuiltRequest<{
  readonly version: typeof LEARN_PHASE_F_PUBLIC_API_VERSION
  readonly assessmentOpportunityId: string
  readonly expectedRevision: number
  readonly idempotencyKey: string
}> {
  if (!SAFE_ID_SCHEMA.safeParse(input.assessmentOpportunityId).success) {
    return { ok: false, reason: 'invalid_opportunity_id' }
  }
  if (!learnRevisionSchema.safeParse(input.expectedRevision).success) {
    return { ok: false, reason: 'invalid_revision' }
  }
  if (!learnResponseIdempotencyKeySchema.safeParse(input.idempotencyKey).success) {
    return { ok: false, reason: 'invalid_idempotency_key' }
  }
  return {
    ok: true,
    request: {
      version: LEARN_PHASE_F_PUBLIC_API_VERSION,
      assessmentOpportunityId: input.assessmentOpportunityId,
      expectedRevision: input.expectedRevision,
      idempotencyKey: input.idempotencyKey,
    },
  }
}

export function buildResponseStateRequest(target: LearnResponseTarget): PhaseFBuiltRequest<{
  readonly version: typeof LEARN_PHASE_F_PUBLIC_API_VERSION
  readonly target: LearnResponseTarget
}> {
  const parsedTarget = learnResponseTargetSchema.safeParse(target)
  if (!parsedTarget.success) {
    return { ok: false, reason: 'invalid_target' }
  }
  return {
    ok: true,
    request: {
      version: LEARN_PHASE_F_PUBLIC_API_VERSION,
      target: parsedTarget.data,
    },
  }
}

export function buildAcceptResponseRequest(input: {
  readonly target: LearnResponseTarget
  readonly expectedRevision: number
  readonly idempotencyKey: string
  readonly payload: LearnResponsePayload
}): PhaseFBuiltRequest<{
  readonly version: typeof LEARN_PHASE_F_RESPONSE_VERSION
  readonly idempotencyKey: string
  readonly response: {
    readonly target: LearnResponseTarget
    readonly expectedRevision: number
    readonly payload: LearnResponsePayload
  }
}> {
  const candidate = {
    version: LEARN_PHASE_F_RESPONSE_VERSION,
    idempotencyKey: input.idempotencyKey,
    response: {
      target: input.target,
      expectedRevision: input.expectedRevision,
      payload: input.payload,
    },
  }
  const parsed = learnAcceptResponseRequestSchema.safeParse(candidate)
  if (!parsed.success) {
    return { ok: false, reason: 'invalid_accept_response_request' }
  }
  return {
    ok: true,
    request: {
      version: parsed.data.version,
      idempotencyKey: parsed.data.idempotencyKey,
      response: {
        target: parsed.data.response.target,
        expectedRevision: parsed.data.response.expectedRevision,
        payload: parsed.data.response.payload,
      },
    },
  }
}

export function buildScoreSubmissionRequest(input: {
  readonly submissionId: string
  readonly idempotencyKey: string
}): PhaseFBuiltRequest<{
  readonly version: typeof LEARN_PHASE_F_PUBLIC_API_VERSION
  readonly submissionId: string
  readonly idempotencyKey: string
}> {
  if (!SAFE_SUBMISSION_ID_SCHEMA.safeParse(input.submissionId).success) {
    return { ok: false, reason: 'invalid_submission_id' }
  }
  if (!learnResponseIdempotencyKeySchema.safeParse(input.idempotencyKey).success) {
    return { ok: false, reason: 'invalid_idempotency_key' }
  }
  return {
    ok: true,
    request: {
      version: LEARN_PHASE_F_PUBLIC_API_VERSION,
      submissionId: input.submissionId,
      idempotencyKey: input.idempotencyKey,
    },
  }
}

export function buildPostSealTeachingRequest(assessmentOpportunityId: string): PhaseFBuiltRequest<{
  readonly version: typeof LEARN_PHASE_F_POST_SEAL_VERSION
  readonly assessmentOpportunityId: string
}> {
  const parsed = learnPostSealTeachingReferenceSchema.safeParse({
    version: LEARN_PHASE_F_POST_SEAL_VERSION,
    assessmentOpportunityId,
  })
  if (!parsed.success) {
    return { ok: false, reason: 'invalid_post_seal_reference' }
  }
  return {
    ok: true,
    request: {
      version: parsed.data.version,
      assessmentOpportunityId: parsed.data.assessmentOpportunityId,
    },
  }
}

export function buildPostSealCitationRequest(input: {
  readonly assessmentOpportunityId: string
  readonly sourceRef: string
}): PhaseFBuiltRequest<{
  readonly postSealReference: {
    readonly version: typeof LEARN_PHASE_F_POST_SEAL_VERSION
    readonly assessmentOpportunityId: string
  }
  readonly sourceRef: string
}> {
  const refBuilt = buildPostSealTeachingRequest(input.assessmentOpportunityId)
  if (!refBuilt.ok) return refBuilt
  const parsedRef = SAFE_SOURCE_REF_SCHEMA.safeParse(input.sourceRef)
  if (!parsedRef.success) {
    return { ok: false, reason: 'invalid_source_ref' }
  }
  return {
    ok: true,
    request: {
      postSealReference: refBuilt.request,
      sourceRef: parsedRef.data.trim(),
    },
  }
}

function formatOptionDisplayPrefix(index: number): string {
  if (index >= 0 && index < 26) {
    return String.fromCharCode(65 + index)
  }
  return String(index + 1)
}

export function projectDeliveredKeyedOptions(
  rawOptions: unknown,
): readonly PhaseFDeliveredOptionDto[] | null {
  if (!Array.isArray(rawOptions)) return null
  if (rawOptions.length < LEARN_DELIVERED_OPTIONS_MIN || rawOptions.length > LEARN_DELIVERED_OPTIONS_MAX) return null

  const seenIds = new Set<string>()
  const projected: PhaseFDeliveredOptionDto[] = []

  for (let index = 0; index < rawOptions.length; index++) {
    const item = rawOptions[index]
    if (!isPlainRecord(item)) return null
    const rawId = item.optionId ?? item.id
    const rawText = item.text ?? item.label
    const parsedId = SAFE_OPTION_ID_SCHEMA.safeParse(rawId)
    const parsedText = SAFE_OPTION_TEXT_SCHEMA.safeParse(rawText)
    if (!parsedId.success || !parsedText.success) return null

    const optionId = parsedId.data
    const text = parsedText.data.trim()
    if (seenIds.has(optionId)) return null
    if (
      containsLearnStandard20Leak(optionId, { allowPercentages: true })
      || containsLearnStandard20Leak(text, { allowPercentages: true })
    ) {
      return null
    }

    seenIds.add(optionId)
    projected.push(Object.freeze({
      optionId,
      displayPrefix: formatOptionDisplayPrefix(index),
      text,
    }))
  }

  return Object.freeze(projected)
}

function parseMarkdownPipeRow(line: string): string[] | null {
  const trimmed = line.trim()
  if (!trimmed.includes('|')) return null
  const stripped = trimmed.replace(/^\|/, '').replace(/\|$/, '')
  const cells = stripped.split('|').map(cell => cell.trim())
  return cells.length >= 2 ? cells : null
}

function isMarkdownTableSeparator(line: string, expectedColumns: number): boolean {
  const cells = parseMarkdownPipeRow(line)
  if (!cells || cells.length !== expectedColumns) return false
  return cells.every(cell => /^:?-{3,}:?$/.test(cell))
}

function parseObservationLine(line: string): PhaseFStimulusObservationDto | null {
  const trimmed = line.trim().replace(/^[-*•]\s+/, '')
  const colonIndex = trimmed.indexOf(':')
  if (colonIndex < 2 || colonIndex > 64) return null
  const label = trimmed.slice(0, colonIndex).trim()
  const value = trimmed.slice(colonIndex + 1).trim()
  if (!label || !value) return null
  if (label.endsWith('.') || label.includes('?')) return null
  return Object.freeze({ label, value })
}

export function parseDeclaredStimulus(
  rawStimulus: string | null,
  defaultTitle = 'Reference observation',
): PhaseFStimulusViewDto | null {
  if (rawStimulus === null) return null
  const trimmed = rawStimulus.trim()
  if (trimmed.length === 0) return null

  const lines = trimmed.split(/\r?\n/)
  const prose: string[] = []
  const observations: PhaseFStimulusObservationDto[] = []
  let table: PhaseFStimulusTableDto | null = null

  let index = 0
  while (index < lines.length) {
    const line = lines[index]!.trim()
    if (!line) {
      index += 1
      continue
    }

    // Detect markdown pipe table
    if (!table && index + 1 < lines.length) {
      const headerCells = parseMarkdownPipeRow(line)
      if (headerCells && isMarkdownTableSeparator(lines[index + 1]!, headerCells.length)) {
        const rows: string[][] = []
        index += 2
        while (index < lines.length) {
          const rowLine = lines[index]!.trim()
          if (!rowLine) break
          const parsedRow = parseMarkdownPipeRow(rowLine)
          if (!parsedRow || parsedRow.length !== headerCells.length) break
          rows.push(parsedRow)
          index += 1
        }
        if (rows.length > 0) {
          if (headerCells.length === 2 && observations.length === 0) {
            for (const row of rows) {
              observations.push(Object.freeze({ label: row[0]!, value: row[1]! }))
            }
          }
          else {
            table = Object.freeze({
              headers: Object.freeze(headerCells),
              rows: Object.freeze(rows.map(row => Object.freeze(row))),
            })
          }
          continue
        }
      }
    }

    // Detect run of 2+ structured key: value observation lines
    const firstObs = parseObservationLine(line)
    if (firstObs && index + 1 < lines.length && parseObservationLine(lines[index + 1]!) !== null) {
      while (index < lines.length) {
        const nextLine = lines[index]!.trim()
        if (!nextLine) break
        const parsedObs = parseObservationLine(nextLine)
        if (!parsedObs) break
        observations.push(parsedObs)
        index += 1
      }
      continue
    }

    prose.push(line)
    index += 1
  }

  return Object.freeze({
    title: defaultTitle,
    prose: Object.freeze(prose),
    observations: Object.freeze(observations),
    table,
  })
}

export function projectAssessmentStateDto(raw: unknown): PhaseFAssessmentStateDto {
  if (!isPlainRecord(raw)) {
    return { status: 'unavailable', reasonCodes: Object.freeze(['unavailable']) }
  }
  if (raw.status === 'disabled') {
    return { status: 'disabled', reasonCodes: readSafeReasonCodes(raw.reasonCodes) }
  }
  if (raw.status !== 'available') {
    const reasonCodes = readSafeReasonCodes(raw.reasonCodes)
    return {
      status: 'unavailable',
      reasonCodes: reasonCodes.length > 0 ? reasonCodes : Object.freeze(['unavailable']),
    }
  }
  const opportunityId = SAFE_ID_SCHEMA.safeParse(raw.assessmentOpportunityId)
  const revision = learnRevisionSchema.safeParse(raw.revision)
  const phase = typeof raw.phase === 'string' && ASSESSMENT_PHASE_SET.has(raw.phase)
    ? raw.phase as LearnAssessmentPhase
    : null
  const submissionId = raw.submissionId === null
    ? null
    : SAFE_SUBMISSION_ID_SCHEMA.safeParse(raw.submissionId).success
      ? String(raw.submissionId)
      : undefined
  const caps = isPlainRecord(raw.capabilities) ? raw.capabilities : null

  if (
    !opportunityId.success
    || !revision.success
    || !phase
    || submissionId === undefined
    || !caps
    || (caps.version !== undefined && caps.version !== LEARN_V2_ASSESSMENT_CAPABILITIES_VERSION)
    || (caps.status !== 'disabled' && caps.status !== 'unavailable' && caps.status !== 'available')
    || typeof caps.canDeliver !== 'boolean'
    || typeof caps.canSubmit !== 'boolean'
    || typeof caps.canRequestAssistance !== 'boolean'
    || typeof caps.canTeachSeparateCase !== 'boolean'
    || typeof caps.canReadFeedback !== 'boolean'
  ) {
    return { status: 'unavailable', reasonCodes: Object.freeze(['unavailable']) }
  }

  if (caps.status === 'disabled') {
    return { status: 'disabled', reasonCodes: Object.freeze(['disabled']) }
  }

  return Object.freeze({
    status: 'available',
    assessmentOpportunityId: opportunityId.data,
    revision: revision.data,
    phase,
    submissionId,
    capabilities: Object.freeze({
      status: caps.status,
      canDeliver: caps.canDeliver,
      canSubmit: caps.canSubmit,
      canRequestAssistance: caps.canRequestAssistance,
      canTeachSeparateCase: caps.canTeachSeparateCase,
      canReadFeedback: caps.canReadFeedback,
    }),
  })
}

/**
 * Projects a server `getAssessment` (or `getAssessmentDelivery` envelope) payload into
 * the strict Phase F allowlisted DTO.
 *
 * Fail-closed admission rules:
 * - Rejects `responseSpec.kind === 'bounded_rubric'` (and any non-`keyed`/non-`numeric`
 *   spec) with `status: 'unavailable'` so ordinary bounded-rubric applications and
 *   formative slots stay on the existing TodaySession path.
 * - For `responseSpec.kind === 'keyed'`, requires `maxSelections === 1` and frozen
 *   server-delivered options (`deliveredOptions`, 2..12 unique valid entries); consumes
 *   server-returned `deliveredOptions` authoritatively when present and fails closed
 *   with `status: 'unavailable'` when options are absent or malformed.
 */
export function projectDeliveredAssessmentDto(
  rawInput: unknown,
  explicitDeliveredOptions?: readonly PhaseFServerOptionInput[] | null,
  stimulusDefaultTitle = 'Assay observation',
): PhaseFDeliveryProjectionResult {
  let raw: unknown = rawInput
  if (isPlainRecord(raw) && isPlainRecord(raw.admission) && 'value' in raw) {
    if (raw.admission.status !== 'ordinary' || raw.value === null) {
      const admissionReason = readSafeString(raw.admission.reasonCode, 96)
      return { status: 'unavailable', reasonCode: admissionReason ?? 'unavailable' }
    }
    raw = raw.value
  }
  if (!isPlainRecord(raw)) {
    return { status: 'unavailable', reasonCode: 'unavailable' }
  }
  if (raw.status === 'disabled') {
    return { status: 'disabled', reasonCode: 'disabled' }
  }
  if (raw.status !== 'delivered') {
    const singleReason = readSafeString(raw.reasonCode, 96)
    const listReason = readSafeReasonCodes(raw.reasonCodes)[0]
    return { status: 'unavailable', reasonCode: singleReason ?? listReason ?? 'unavailable' }
  }

  if (raw.version !== LEARN_V2_ASSESSMENT_DISCLOSURE_VERSION) {
    return { status: 'unavailable', reasonCode: 'disclosure_unknown' }
  }
  const opportunityId = SAFE_ID_SCHEMA.safeParse(raw.assessmentOpportunityId)
  const grantId = SAFE_ID_SCHEMA.safeParse(raw.deliveryGrantId)
  const phase = typeof raw.phase === 'string' && ASSESSMENT_PHASE_SET.has(raw.phase)
    ? raw.phase as LearnAssessmentPhase
    : null
  const prompt = readSafeString(raw.prompt, 12_000)
  const instructions = readSafeString(raw.instructions, 1000)
  const rawIdentity = isPlainRecord(raw.identity) ? raw.identity : null
  const identityKind = rawIdentity && (rawIdentity.kind === 'measurement' || rawIdentity.kind === 'session_application' || rawIdentity.kind === 'calibration')
    ? rawIdentity.kind
    : null
  const promptDigest = rawIdentity ? readSafeString(rawIdentity.promptDigest, 100) : null
  const rawStimulus = raw.declaredStimulus === null
    ? null
    : readSafeString(raw.declaredStimulus, 12_000)

  if (
    !opportunityId.success
    || !grantId.success
    || !phase
    || !prompt
    || !instructions
    || !identityKind
    || !promptDigest
    || (raw.declaredStimulus !== null && rawStimulus === null)
  ) {
    return { status: 'unavailable', reasonCode: 'disclosure_unknown' }
  }

  // Learn Standard #20 isolation check on primary and secondary text fields
  if (
    containsLearnStandard20Leak(prompt, { allowPercentages: true })
    || containsLearnStandard20Leak(instructions, { allowPercentages: false })
    || (rawStimulus !== null && containsLearnStandard20Leak(rawStimulus, { allowPercentages: true }))
  ) {
    return { status: 'unavailable', reasonCode: 'disclosure_unknown' }
  }

  const rawSpec = isPlainRecord(raw.responseSpec) ? raw.responseSpec : null
  if (!rawSpec) {
    return { status: 'unavailable', reasonCode: 'unavailable' }
  }

  // Strip any extra properties when validating base responseSpec against shared validator
  const specKind = rawSpec.kind
  if (specKind === 'keyed') {
    const parsedSpec = learnMeasurementResponseSpecSchema.safeParse({
      kind: 'keyed',
      version: rawSpec.version,
      maxSelections: rawSpec.maxSelections,
    })
    if (!parsedSpec.success || parsedSpec.data.kind !== 'keyed' || parsedSpec.data.maxSelections !== 1) {
      return { status: 'unavailable', reasonCode: 'unavailable' }
    }
    // Prefer authoritative server-projected `deliveredOptions` whenever present so a
    // stale client prop can never override or mask malformed server options (G-06).
    const rawOptionsSource = raw.deliveredOptions !== undefined
      ? raw.deliveredOptions
      : (explicitDeliveredOptions ?? raw.options ?? rawSpec.options)
    const options = projectDeliveredKeyedOptions(rawOptionsSource)
    if (!options) {
      return { status: 'unavailable', reasonCode: 'unavailable' }
    }
    const combinedText = [prompt, rawStimulus ?? '', ...options.map(option => option.text)].filter(Boolean).join('\n')
    if (containsLearnStandard20Leak(combinedText, { allowPercentages: true })) {
      return { status: 'unavailable', reasonCode: 'disclosure_unknown' }
    }
    const stimulus = parseDeclaredStimulus(rawStimulus, stimulusDefaultTitle)
    return {
      status: 'delivered',
      activity: Object.freeze({
        format: 'keyed',
        assessmentOpportunityId: opportunityId.data,
        deliveryGrantId: grantId.data,
        identity: Object.freeze({ kind: identityKind, promptDigest }),
        phase,
        prompt,
        instructions,
        stimulus,
        maxSelections: 1,
        options,
      }),
    }
  }

  if (specKind === 'numeric') {
    const parsedSpec = learnMeasurementResponseSpecSchema.safeParse({
      kind: 'numeric',
      version: rawSpec.version,
      unit: rawSpec.unit,
    })
    if (!parsedSpec.success || parsedSpec.data.kind !== 'numeric') {
      return { status: 'unavailable', reasonCode: 'unavailable' }
    }
    if (containsLearnStandard20Leak(parsedSpec.data.unit, { allowPercentages: true })) {
      return { status: 'unavailable', reasonCode: 'disclosure_unknown' }
    }
    const stimulus = parseDeclaredStimulus(rawStimulus, stimulusDefaultTitle)
    return {
      status: 'delivered',
      activity: Object.freeze({
        format: 'numeric',
        assessmentOpportunityId: opportunityId.data,
        deliveryGrantId: grantId.data,
        identity: Object.freeze({ kind: identityKind, promptDigest }),
        phase,
        prompt,
        instructions,
        stimulus,
        unit: parsedSpec.data.unit,
      }),
    }
  }

  return { status: 'unavailable', reasonCode: 'unavailable' }
}

export function resolvePhaseFScoredOutcome(
  feedbackCodes: readonly PhaseFScoredOutcome[],
  context: {
    readonly phase?: LearnAssessmentPhase | null
    readonly currentEligibility?: 'eligible' | 'excluded' | 'unknown'
    readonly validityStatus?: 'valid' | 'excluded' | 'unknown'
  } = {},
): PhaseFScoredOutcome {
  if (
    feedbackCodes.includes('excluded_result')
    || context.currentEligibility === 'excluded'
    || context.validityStatus === 'excluded'
    || context.phase === 'invalid'
  ) {
    return 'excluded_result'
  }
  if (feedbackCodes.includes('assisted_result')) {
    return 'assisted_result'
  }
  if (feedbackCodes.includes('needs_review') || context.phase === 'scored_fail') {
    return 'needs_review'
  }
  if (feedbackCodes.includes('pass')) {
    return 'pass'
  }
  return 'needs_review'
}

export function projectSafeOutcomeDto(
  rawResult: unknown,
  context: {
    readonly phase?: LearnAssessmentPhase | null
    readonly currentEligibility?: 'eligible' | 'excluded' | 'unknown'
    readonly validityStatus?: 'valid' | 'excluded' | 'unknown'
  } = {},
): PhaseFSafeOutcomeDto | null {
  if (!isPlainRecord(rawResult)) return null
  if (!Array.isArray(rawResult.feedbackCodes)) return null
  const scoreCommittedAt = typeof rawResult.scoreCommittedAt === 'number' && Number.isSafeInteger(rawResult.scoreCommittedAt) && rawResult.scoreCommittedAt >= 0
    ? rawResult.scoreCommittedAt
    : null
  if (scoreCommittedAt === null) return null

  const seen = new Set<PhaseFScoredOutcome>()
  const codes: PhaseFScoredOutcome[] = []
  for (const item of rawResult.feedbackCodes) {
    if (typeof item === 'string' && PUBLIC_FEEDBACK_CODE_SET.has(item)) {
      const code = item as PhaseFScoredOutcome
      if (!seen.has(code)) {
        seen.add(code)
        codes.push(code)
      }
    }
  }
  if (codes.length === 0) return null

  // Strict Learn Standard #20 projection: NEVER keep scorePercent, thresholdPercent,
  // attemptId, criterionResults, rubrics, weights, tolerances, or mastery calculations.
  const outcome = resolvePhaseFScoredOutcome(codes, context)
  return Object.freeze({
    outcome,
    feedbackCodes: Object.freeze(codes),
    scoreCommittedAt,
  })
}

export function projectResponseStateDto(raw: unknown): PhaseFResponseStateDto {
  if (!isPlainRecord(raw)) {
    return { status: 'unavailable', reasonCodes: Object.freeze(['unavailable']) }
  }
  if (raw.status === 'disabled') {
    return { status: 'disabled', reasonCodes: readSafeReasonCodes(raw.reasonCodes) }
  }
  if (raw.status !== 'available') {
    const reasonCodes = readSafeReasonCodes(raw.reasonCodes)
    return {
      status: 'unavailable',
      reasonCodes: reasonCodes.length > 0 ? reasonCodes : Object.freeze(['unavailable']),
    }
  }
  const revision = learnRevisionSchema.safeParse(raw.revision)
  const state = raw.state === 'open' || raw.state === 'accepted' || raw.state === 'terminal'
    ? raw.state
    : null
  if (!revision.success || !state) {
    return { status: 'unavailable', reasonCodes: Object.freeze(['unavailable']) }
  }

  if (raw.work === null || raw.work === undefined) {
    return Object.freeze({ status: 'available', revision: revision.data, state, work: null })
  }
  if (!isPlainRecord(raw.work)) {
    return { status: 'unavailable', reasonCodes: Object.freeze(['unavailable']) }
  }

  const rawWork = raw.work
  const submissionId = SAFE_SUBMISSION_ID_SCHEMA.safeParse(rawWork.submissionId)
  const acceptedAt = typeof rawWork.acceptedAt === 'number' && Number.isSafeInteger(rawWork.acceptedAt) && rawWork.acceptedAt >= 0
    ? rawWork.acceptedAt
    : null
  const currentEligibility = rawWork.currentEligibility === 'eligible' || rawWork.currentEligibility === 'excluded' || rawWork.currentEligibility === 'unknown'
    ? rawWork.currentEligibility
    : null
  const rawValidity = isPlainRecord(rawWork.validitySnapshot) ? rawWork.validitySnapshot : null
  const validityStatus = rawValidity && (rawValidity.status === 'valid' || rawValidity.status === 'excluded' || rawValidity.status === 'unknown')
    ? rawValidity.status
    : null
  const exclusionReasons = rawValidity ? readSafeReasonCodes(rawValidity.exclusionReasons) : []

  if (!submissionId.success || acceptedAt === null || !currentEligibility || !validityStatus) {
    return { status: 'unavailable', reasonCodes: Object.freeze(['unavailable']) }
  }

  const rawBody = isPlainRecord(rawWork.body) ? rawWork.body : null
  let body: PhaseFSealedBodyDto | null = null
  if (rawBody?.bodyAvailability === 'available') {
    const parsedPayload = learnResponsePayloadSchema.safeParse(rawBody.payload)
    if (parsedPayload.success) {
      body = Object.freeze({ bodyAvailability: 'available', payload: parsedPayload.data })
    }
  }
  else if (rawBody?.bodyAvailability === 'unavailable' && rawBody.reasonCode === 'evidence_unavailable') {
    body = Object.freeze({ bodyAvailability: 'unavailable', reasonCode: 'evidence_unavailable' })
  }
  else if (
    rawBody?.bodyAvailability === 'purged'
    && rawBody.reasonCode === 'evidence_unavailable'
    && typeof rawBody.purgedAt === 'number'
    && Number.isSafeInteger(rawBody.purgedAt)
    && rawBody.purgedAt >= 0
  ) {
    body = Object.freeze({ bodyAvailability: 'purged', reasonCode: 'evidence_unavailable', purgedAt: rawBody.purgedAt })
  }

  if (!body) {
    return { status: 'unavailable', reasonCodes: Object.freeze(['unavailable']) }
  }

  const excludedByEvidence = body.bodyAvailability !== 'available'
    || exclusionReasons.some(reason => reason === 'evidence_unavailable' || reason === 'pins_mismatch')
  const safeResult = rawWork.result === null || rawWork.result === undefined
    ? null
    : projectSafeOutcomeDto(rawWork.result, { currentEligibility, validityStatus })

  return Object.freeze({
    status: 'available',
    revision: revision.data,
    state,
    work: Object.freeze({
      submissionId: submissionId.data,
      acceptedAt,
      currentEligibility,
      validityStatus,
      excludedByEvidence,
      body,
      result: safeResult,
    }),
  })
}

export function projectResponseReceiptDto(raw: unknown): LearnResponseReceipt | null {
  const parsed = learnResponseReceiptSchema.safeParse(raw)
  return parsed.success ? parsed.data : null
}

export function projectPostSealTeachingDto(raw: unknown): PhaseFPostSealTeachingDto {
  if (!isPlainRecord(raw)) {
    return { status: 'unavailable', reasonCode: 'unavailable' }
  }
  if (raw.version !== LEARN_V2_POST_SEAL_TEACHING_VERSION) {
    return { status: 'unavailable', reasonCode: 'disclosure_unknown' }
  }
  if (raw.status === 'unavailable') {
    const code = typeof raw.reasonCode === 'string' && POST_SEAL_REASON_SET.has(raw.reasonCode)
      ? raw.reasonCode as PhaseFPostSealReasonCode
      : 'unavailable'
    return { status: 'unavailable', reasonCode: code }
  }
  if (raw.status !== 'available') {
    return { status: 'unavailable', reasonCode: 'unavailable' }
  }

  const opportunityId = SAFE_ID_SCHEMA.safeParse(raw.assessmentOpportunityId)
  const rawAvailability = isPlainRecord(raw.availability) ? raw.availability : null
  const feedbackAvailability = rawAvailability && (
    rawAvailability.feedback === 'scoring_pending'
    || rawAvailability.feedback === 'feedback_publishing'
    || rawAvailability.feedback === 'available'
    || rawAvailability.feedback === 'unavailable'
  )
    ? rawAvailability.feedback
    : null

  if (!opportunityId.success || !feedbackAvailability) {
    return { status: 'unavailable', reasonCode: 'disclosure_unknown' }
  }

  let feedback: PhaseFPostSealFeedbackDto | null = null
  if (raw.feedback !== null && raw.feedback !== undefined) {
    if (!isPlainRecord(raw.feedback)) {
      return { status: 'unavailable', reasonCode: 'disclosure_unknown' }
    }
    const rawTier = raw.feedback.tier
    const text = readSafeString(raw.feedback.text, 12_000)
    if ((rawTier !== 'T0' && rawTier !== 'T1') || !text || !Array.isArray(raw.feedback.citations)) {
      return { status: 'unavailable', reasonCode: 'disclosure_unknown' }
    }
    if (containsLearnStandard20Leak(text, { allowPercentages: false })) {
      return { status: 'unavailable', reasonCode: 'disclosure_unknown' }
    }

    const citations: PhaseFPostSealCitationDto[] = []
    for (const rawCite of raw.feedback.citations.slice(0, 16)) {
      const parsedCite = learnTeachingCitationSchema.safeParse(rawCite)
      if (!parsedCite.success) {
        return { status: 'unavailable', reasonCode: 'disclosure_unknown' }
      }
      if (containsLearnStandard20Leak(parsedCite.data.label, { allowPercentages: false })) {
        return { status: 'unavailable', reasonCode: 'disclosure_unknown' }
      }
      citations.push(Object.freeze({
        sourceRef: parsedCite.data.sourceRef.trim(),
        label: parsedCite.data.label.trim(),
      }))
    }
    if (citations.length === 0) {
      return { status: 'unavailable', reasonCode: 'disclosure_unknown' }
    }

    // Never store raw 'T0'/'T1' tier strings in client state (Learn Standard #20)
    feedback = Object.freeze({
      text,
      isWebUnverified: rawTier === 'T1',
      citations: Object.freeze(citations),
    })
  }

  let lesson: PhaseFPostSealLessonDto | null = null
  if (raw.lesson !== null && raw.lesson !== undefined) {
    if (!isPlainRecord(raw.lesson)) {
      return { status: 'unavailable', reasonCode: 'disclosure_unknown' }
    }
    const rawTier = raw.lesson.tier
    if (
      (rawTier !== 'T0' && rawTier !== 'T1')
      || !Array.isArray(raw.lesson.paragraphs)
      || raw.lesson.paragraphs.length < 1
      || raw.lesson.paragraphs.length > 8
      || !Array.isArray(raw.lesson.citations)
    ) {
      return { status: 'unavailable', reasonCode: 'disclosure_unknown' }
    }

    const paragraphs: string[] = []
    for (const rawParagraph of raw.lesson.paragraphs) {
      const paragraph = readSafeString(rawParagraph, 12_000)
      if (!paragraph || containsLearnStandard20Leak(paragraph, { allowPercentages: false })) {
        return { status: 'unavailable', reasonCode: 'disclosure_unknown' }
      }
      paragraphs.push(paragraph)
    }
    if (containsLearnStandard20Leak(paragraphs.join(' '), { allowPercentages: false })) {
      return { status: 'unavailable', reasonCode: 'disclosure_unknown' }
    }

    const citations: PhaseFPostSealCitationDto[] = []
    for (const rawCite of raw.lesson.citations.slice(0, 16)) {
      const parsedCite = learnTeachingCitationSchema.safeParse(rawCite)
      if (!parsedCite.success) {
        return { status: 'unavailable', reasonCode: 'disclosure_unknown' }
      }
      if (containsLearnStandard20Leak(parsedCite.data.label, { allowPercentages: false })) {
        return { status: 'unavailable', reasonCode: 'disclosure_unknown' }
      }
      citations.push(Object.freeze({
        sourceRef: parsedCite.data.sourceRef.trim(),
        label: parsedCite.data.label.trim(),
      }))
    }
    if (citations.length === 0) {
      return { status: 'unavailable', reasonCode: 'disclosure_unknown' }
    }

    // Never store raw 'T0'/'T1' tier strings in client state (Learn Standard #20)
    lesson = Object.freeze({
      paragraphs: Object.freeze(paragraphs),
      isWebUnverified: rawTier === 'T1',
      citations: Object.freeze(citations),
    })
  }

  return Object.freeze({
    status: 'available',
    assessmentOpportunityId: opportunityId.data,
    feedback,
    lesson,
    feedbackAvailability,
    hasLesson: lesson !== null,
    hasPractice: raw.practice !== null && raw.practice !== undefined,
  })
}

export function projectPostSealCitationSourceDto(raw: unknown): PhaseFCitationSourceDto {
  if (!isPlainRecord(raw) || raw.version !== LEARN_V2_POST_SEAL_TEACHING_VERSION) {
    return { status: 'unavailable', reasonCode: 'unavailable' }
  }
  if (raw.status === 'unavailable') {
    const reasonCode = raw.reasonCode === 'disabled'
      || raw.reasonCode === 'verification_incomplete'
      || raw.reasonCode === 'evidence_unavailable'
      ? raw.reasonCode
      : 'unavailable'
    return { status: 'unavailable', reasonCode }
  }
  if (raw.status !== 'available' || !isPlainRecord(raw.evidence) || !Array.isArray(raw.evidence.claims)) {
    return { status: 'unavailable', reasonCode: 'unavailable' }
  }

  const claims: PhaseFCitationClaimDto[] = []
  for (const rawClaim of raw.evidence.claims.slice(0, 16)) {
    if (!isPlainRecord(rawClaim) || !isPlainRecord(rawClaim.source)) {
      return { status: 'unavailable', reasonCode: 'unavailable' }
    }
    const claimId = readSafeString(rawClaim.claimId, 200)
    const claimText = readSafeString(rawClaim.claimText, 4000)
    const origin = typeof rawClaim.source.origin === 'string' && CITATION_ORIGINS.has(rawClaim.source.origin)
      ? rawClaim.source.origin as PhaseFCitationClaimDto['origin']
      : null
    const locator = rawClaim.source.locator === null || rawClaim.source.locator === undefined
      ? null
      : readSafeString(rawClaim.source.locator, 500)
    if (!claimId || !claimText || !origin) {
      return { status: 'unavailable', reasonCode: 'unavailable' }
    }
    if (
      containsLearnStandard20Leak(claimText, { allowPercentages: true })
      || (locator !== null && containsLearnStandard20Leak(locator, { allowPercentages: true }))
    ) {
      return { status: 'unavailable', reasonCode: 'unavailable' }
    }
    claims.push(Object.freeze({ claimId, claimText, locator, origin }))
  }

  if (claims.length === 0) {
    return { status: 'unavailable', reasonCode: 'unavailable' }
  }

  return Object.freeze({
    status: 'available',
    claims: Object.freeze(claims),
  })
}

export function formatSealedAnswerDisplay(
  body: PhaseFSealedBodyDto | null,
  activity: PhaseFDeliveredActivityDto | null,
): { readonly primary: string, readonly detail: string, readonly evidenceWithdrawn: boolean } {
  if (!body) {
    return { primary: 'Sealed response recorded', detail: '', evidenceWithdrawn: false }
  }
  if (body.bodyAvailability !== 'available') {
    return {
      primary: 'Saved response text is unavailable',
      detail: 'Your sealed response remains recorded on the server, though its linked source material changed.',
      evidenceWithdrawn: true,
    }
  }
  if (body.payload.kind === 'keyed') {
    const key = body.payload.keys[0] ?? ''
    if (activity?.format === 'keyed') {
      const matched = activity.options.find(opt => opt.optionId === key)
      if (matched) {
        return {
          primary: `Option ${matched.displayPrefix}`,
          detail: matched.text,
          evidenceWithdrawn: false,
        }
      }
    }
    return {
      primary: 'Selected option recorded',
      detail: '',
      evidenceWithdrawn: false,
    }
  }
  if (body.payload.kind === 'numeric') {
    return {
      primary: `${body.payload.value} ${body.payload.unit}`,
      detail: '',
      evidenceWithdrawn: false,
    }
  }
  return { primary: 'Sealed response recorded', detail: '', evidenceWithdrawn: false }
}

export function formatSealedTimestamp(epochMs: number | null): string {
  if (epochMs === null || !Number.isFinite(epochMs)) return ''
  try {
    return new Intl.DateTimeFormat('en-US', {
      weekday: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
      timeZone: 'UTC',
    }).format(new Date(epochMs))
  }
  catch {
    return ''
  }
}

export function buildLocalDraftStorageKey(
  assessmentOpportunityId: string,
  deliveryGrantId: string,
  promptDigest: string,
): string {
  return `${LEARN_PHASE_F_LOCAL_DRAFT_PREFIX}${assessmentOpportunityId}:${deliveryGrantId}:${promptDigest}`
}

function getSafePhaseFSessionStorage(): Storage | null {
  if (typeof window === 'undefined') return null
  try {
    return window.sessionStorage ?? null
  }
  catch {
    return null
  }
}

export function readPhaseFLocalDraft(storageKey: string): PhaseFLocalDraft | null {
  const storage = getSafePhaseFSessionStorage()
  if (!storage) return null
  try {
    const raw = storage.getItem(storageKey)
    if (!raw) return null
    const parsed = JSON.parse(raw) as unknown
    if (!isPlainRecord(parsed)) return null
    const format = parsed.format === 'keyed' || parsed.format === 'numeric' ? parsed.format : null
    const selectedOptionId = parsed.selectedOptionId === null
      ? null
      : typeof parsed.selectedOptionId === 'string' && parsed.selectedOptionId.length <= 200
        ? parsed.selectedOptionId
        : undefined
    const numericText = typeof parsed.numericText === 'string' && parsed.numericText.length <= 128
      ? parsed.numericText
      : null
    const savedAt = typeof parsed.savedAt === 'number' && Number.isFinite(parsed.savedAt)
      ? parsed.savedAt
      : null
    if (!format || selectedOptionId === undefined || numericText === null || savedAt === null) {
      return null
    }
    return Object.freeze({ format, selectedOptionId, numericText, savedAt })
  }
  catch {
    return null
  }
}

export function writePhaseFLocalDraft(storageKey: string, draft: PhaseFLocalDraft): void {
  const storage = getSafePhaseFSessionStorage()
  if (!storage) return
  try {
    storage.setItem(storageKey, JSON.stringify({
      format: draft.format,
      selectedOptionId: draft.selectedOptionId,
      numericText: draft.numericText.slice(0, 128),
      savedAt: draft.savedAt,
    }))
  }
  catch {
    // Ignore storage quota or privacy-mode exceptions.
  }
}

export function clearPhaseFLocalDraft(storageKey: string | null): void {
  if (!storageKey) return
  const storage = getSafePhaseFSessionStorage()
  if (!storage) return
  try {
    storage.removeItem(storageKey)
  }
  catch {
    // Ignore storage exceptions.
  }
}

export function clearPhaseFLocalDraftsForOpportunity(assessmentOpportunityId: string | null | undefined): void {
  if (!assessmentOpportunityId) return
  const storage = getSafePhaseFSessionStorage()
  if (!storage) return
  const prefix = `${LEARN_PHASE_F_LOCAL_DRAFT_PREFIX}${assessmentOpportunityId}:`
  try {
    const keysToRemove: string[] = []
    for (let index = 0; index < storage.length; index += 1) {
      const key = storage.key(index)
      if (key && key.startsWith(prefix)) {
        keysToRemove.push(key)
      }
    }
    for (const key of keysToRemove) {
      storage.removeItem(key)
    }
  }
  catch {
    // Ignore storage exceptions.
  }
}

export function clearAllPhaseFLocalDrafts(): void {
  const storage = getSafePhaseFSessionStorage()
  if (!storage) return
  try {
    const keysToRemove: string[] = []
    for (let index = 0; index < storage.length; index += 1) {
      const key = storage.key(index)
      if (key && key.startsWith(LEARN_PHASE_F_LOCAL_DRAFT_PREFIX)) {
        keysToRemove.push(key)
      }
    }
    for (const key of keysToRemove) {
      storage.removeItem(key)
    }
  }
  catch {
    // Ignore storage exceptions.
  }
}

export function splitTrailingCitationAnchor(text: string): { readonly lead: string, readonly tail: string } {
  const trimmed = text.trimEnd()
  const at = trimmed.search(/\S+$/u)
  if (at < 0) return { lead: '', tail: trimmed }
  return {
    lead: trimmed.slice(0, at),
    tail: trimmed.slice(at),
  }
}

export function resolvePhaseFNextStepCopy(input: {
  readonly mode: PhaseFOpportunityMode
  readonly outcome: PhaseFScoredOutcome
  readonly subjectTitle: string
  readonly nextTeachingTitle?: string | null
  readonly nextTeachingDescription?: string | null
}): PhaseFNextStepCopy {
  // Test-only mode strictly strips teaching scaffolds and later-teaching transitions.
  if (input.mode === 'test_only') {
    const title = input.outcome === 'pass'
      ? 'Test-only check complete'
      : input.outcome === 'excluded_result'
        ? 'Check closed without counting'
        : 'Test-only check recorded'
    return Object.freeze({
      caption: 'Next step',
      title,
      description: 'Return to Today for your next planned study block.',
      ctaLabel: 'Return to Today',
      actionKind: 'return_today',
    })
  }

  if (input.outcome === 'excluded_result') {
    return Object.freeze({
      caption: 'Next step',
      title: 'Return to Today',
      description: 'Your other progress is untouched. A new check will be scheduled when ready.',
      ctaLabel: 'Return to Today',
      actionKind: 'return_today',
    })
  }

  const customTitle = readSafeString(input.nextTeachingTitle, 240)
  const customDesc = readSafeString(input.nextTeachingDescription, 400)
  const safeCustomTitle = customTitle && !containsLearnStandard20Leak(customTitle, { allowPercentages: false }) ? customTitle : null
  const safeCustomDesc = customDesc && !containsLearnStandard20Leak(customDesc, { allowPercentages: false }) ? customDesc : null

  if (input.outcome === 'pass') {
    return Object.freeze({
      caption: 'Up next in today’s session',
      title: safeCustomTitle ?? 'Continue today’s session',
      description: safeCustomDesc ?? `Move on to the next part of your ${input.subjectTitle} study plan.`,
      ctaLabel: 'Continue to next part',
      actionKind: 'continue_teaching',
    })
  }

  return Object.freeze({
    caption: 'Up next in today’s session',
    title: safeCustomTitle ?? 'Short guided review before another check',
    description: safeCustomDesc ?? `Walk through the core concept with cited steps from your ${input.subjectTitle} sources.`,
    ctaLabel: 'Open guided review',
    actionKind: 'open_review',
  })
}

export function resolveUnavailableCopy(reasonCode: string | null): {
  readonly title: string
  readonly description: string
} {
  if (reasonCode === 'outside_window' || reasonCode === 'expired') {
    return {
      title: 'This activity isn’t available right now',
      description: 'The window for this activity has closed or expired. Your other progress is untouched.',
    }
  }
  if (reasonCode === 'evidence_unavailable') {
    return {
      title: 'This activity isn’t available right now',
      description: 'A source this activity relied on changed or was withdrawn. Your other progress is untouched.',
    }
  }
  return {
    title: 'This activity isn’t available right now',
    description: 'This activity may have expired or changed since your session opened. Your other progress is untouched.',
  }
}

export function classifyPhaseFSubmitRejection(
  reasonCode: PhaseFRejectionCode,
): PhaseFSubmitFailureState {
  if (reasonCode === 'stale_revision') {
    return {
      kind: 'stale_revision',
      title: 'Activity updated before your answer was sent',
      detail: 'Your draft is still here on this device. Refresh this activity to check the latest state before submitting.',
      retryable: true,
      needsRefresh: true,
    }
  }
  if (reasonCode === 'verification_incomplete') {
    return {
      kind: 'retryable',
      title: 'Couldn’t confirm your answer yet',
      detail: 'The server couldn’t finish verifying your submission. Your draft is still here — try submitting again.',
      retryable: true,
      needsRefresh: false,
    }
  }
  if (reasonCode === 'outside_window') {
    return {
      kind: 'rejected',
      title: 'This activity window closed',
      detail: 'This activity can no longer accept a response. Your other progress is untouched.',
      retryable: false,
      needsRefresh: false,
    }
  }
  if (reasonCode === 'evidence_unavailable' || reasonCode === 'pins_mismatch') {
    return {
      kind: 'rejected',
      title: 'Source material changed',
      detail: 'A source linked to this activity changed before your answer was sealed.',
      retryable: false,
      needsRefresh: false,
    }
  }
  return {
    kind: 'rejected',
    title: 'Your answer wasn’t accepted',
    detail: 'Your draft is still here on this device. Refresh this activity or return to Today.',
    retryable: true,
    needsRefresh: true,
  }
}
