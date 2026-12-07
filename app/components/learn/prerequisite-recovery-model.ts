import type { MasteryState } from '#shared/learn-v2-mastery'
import {
  LEARN_V2_PREREQUISITE_BLOCK_REASONS,
  LEARN_V2_PREREQUISITE_LIMITS,
  learnPrerequisiteAdmissionEnvelopeSchema,
  learnPrerequisiteReadinessReadySchema,
  learnSessionAdmissionBlockSchema,
  type LearnPrerequisiteBlockReason,
} from '#shared/learn-v2-prerequisites'

export type PrerequisiteRecoveryHost = 'today' | 'canvas'
export type PrerequisiteRecoveryHeadingTag = 'h1' | 'h2' | 'h3' | 'h4'
export type PrerequisiteRecoverySubHeadingTag = 'h2' | 'h3' | 'h4' | 'h5'

export interface PrerequisiteSkipAheadQuestion {
  objectiveId: string
  checkId: string
  prompt: string
  placeholder?: string | null
  maxLength?: number | null
}

export interface PrerequisiteSkipAheadCitation {
  order: number
  label: string
  href?: string | null
}

export type PrerequisiteSkipAheadSubmissionOutcome =
  | {
    status: 'pending'
    submissionId: string
    savedWhenLabel?: string | null
  }
  | {
    status: 'retryable_failure'
    submissionId: string
    savedWhenLabel?: string | null
  }
  | {
    status: 'unconfirmed' | 'reconciliation_required'
    submissionId: string
    savedWhenLabel?: string | null
    recheckAtLabel?: string | null
  }
  | {
    status: 'passed'
    submissionId: string
    feedback?: string | null
    sourceLine?: string | null
    citations?: readonly PrerequisiteSkipAheadCitation[]
    admissionReady?: boolean
    nextBlock?: unknown
    readySummary?: string | null
  }
  | {
    status: 'failed'
    submissionId: string
    feedback?: string | null
    sourceLine?: string | null
    citations?: readonly PrerequisiteSkipAheadCitation[]
    nextBlock?: unknown
  }
  | {
    status: 'stale_conflict'
  }
  | {
    status: 'evidence_unavailable'
  }

export interface PrerequisiteSkipAheadSubmitInput {
  objectiveId: string
  checkId: string
  answer: string
  confidence: 1 | 2 | 3 | 4 | 5
  idempotencyKey: string
}

export interface PrerequisiteSkipAheadController {
  authorized: true
  canCheckObjective?: (objectiveId: string) => boolean
  loadQuestion: (objectiveId: string) => Promise<PrerequisiteSkipAheadQuestion | null> | PrerequisiteSkipAheadQuestion | null
  submitCheck: (input: PrerequisiteSkipAheadSubmitInput) => Promise<PrerequisiteSkipAheadSubmissionOutcome>
  retryResult?: (input: { objectiveId: string, submissionId: string }) => Promise<PrerequisiteSkipAheadSubmissionOutcome>
}

export interface PrerequisiteRecoveryBlockerItem {
  objectiveId: string
  title: string
  state: MasteryState
  reason: LearnPrerequisiteBlockReason
  isSourceLoss: boolean
  stateLabel: string
  cardReason: string
  studyHref: string | null
  reviewSourcesHref: string | null
  canStudy: boolean
  canCheck: boolean
  canReviewSources: boolean
}

export interface PrerequisiteRecoveryHeaderInfo {
  eyebrow: string
  sessionTitle: string | null
  voidTitle: string | null
}

export interface PrerequisiteRecoveryPayloadMetadata {
  header: PrerequisiteRecoveryHeaderInfo
  estimatedMinutes: number | null
  hideTimeGuidance: boolean
  reviewSourcesHref: string | null
  resumeHref: string | null
  studyTargets: Record<string, string | null>
  objectiveTitles: Record<string, string>
  throughTitles: Record<string, string>
  skipAheadCheck: PrerequisiteSkipAheadController | null
  onStudyPrerequisite: ((blocker: PrerequisiteRecoveryBlockerItem) => void | Promise<void>) | null
  onReviewSources: ((blocker?: PrerequisiteRecoveryBlockerItem) => void | Promise<void>) | null
  onReload: (() => void | Promise<void>) | null
  onResumeSession: (() => void | Promise<void>) | null
  onStartSession: (() => void | Promise<void>) | null
}

export type PrerequisiteRecoveryViewModel =
  | {
    kind: 'blocked'
    host: PrerequisiteRecoveryHost
    header: PrerequisiteRecoveryHeaderInfo
    blockers: readonly PrerequisiteRecoveryBlockerItem[]
    lead: PrerequisiteRecoveryBlockerItem
    totalCount: number
    hasMultiple: boolean
    lockLine: string
    seeAllSummary: string | null
  }
  | {
    kind: 'source_loss'
    host: PrerequisiteRecoveryHost
    header: PrerequisiteRecoveryHeaderInfo
    title: string
    body: string
    lockLine: string
    reviewSourcesHref: string | null
    canReviewSources: boolean
  }
  | {
    kind: 'stale_conflict'
    host: PrerequisiteRecoveryHost
    header: PrerequisiteRecoveryHeaderInfo
    title: string
    body: string | null
  }
  | {
    kind: 'read_error'
    host: PrerequisiteRecoveryHost
    header: PrerequisiteRecoveryHeaderInfo
    title: string
    body: string
  }
  | {
    kind: 'already_admitted'
    host: PrerequisiteRecoveryHost
    header: PrerequisiteRecoveryHeaderInfo
    title: string
    body: string
    resumeHref: string | null
    canResume: boolean
  }
  | {
    kind: 'ready'
    host: PrerequisiteRecoveryHost
    header: PrerequisiteRecoveryHeaderInfo
    title: string
    summary: string
  }

export interface ParsePrerequisiteRecoveryOptions {
  host: PrerequisiteRecoveryHost
  payload: unknown
  hasStudyCallback?: boolean
  hasReviewSourcesCallback?: boolean
  hasResumeCallback?: boolean
  hasRetryCallback?: boolean
  hasReloadCallback?: boolean
  skipAheadCheck?: PrerequisiteSkipAheadController | null
  reviewSourcesHref?: string | null
  resumeHref?: string | null
  studyTargets?: Readonly<Record<string, string | null | undefined>> | null
  objectiveTitles?: Readonly<Record<string, string | null | undefined>> | null
  throughTitles?: Readonly<Record<string, string | null | undefined>> | null
  sessionTitle?: string | null
  voidTitle?: string | null
  estimatedMinutes?: number | null
  hideTimeGuidance?: boolean
}

const ORIGIN = 'https://budds.invalid'
const ENCODED_SEPARATOR = /%(?:2f|5c)/i
const MAX_TITLE_LENGTH = 240
const MAX_BODY_LENGTH = 600
const MAX_BLOCKERS = LEARN_V2_PREREQUISITE_LIMITS.maximumAncestors
const VALID_REASONS = new Set<string>(LEARN_V2_PREREQUISITE_BLOCK_REASONS)
const VALID_MASTERY_STATES = new Set<MasteryState>([
  'unseen',
  'learning',
  'guided',
  'independent',
  'retained',
  'needs_review',
  'blocked',
  'provisionally_known',
])

const INTERNAL_CODE_TOKENS = new Set<string>([
  'prerequisites_not_ready',
  'prerequisite_graph_invalid',
  'compact_workload_invalid',
  'stale_brief_input',
  'admission_authority_invalid',
  'state_insufficient',
  'proof_unavailable',
  'evidence_unavailable',
  'own_evidence_unavailable',
  'folder_unavailable',
  'blueprint_inactive',
  'plan_inactive',
  'void_inactive',
  'content_unpinned',
  'rubric_invalid',
  'teaching_epoch_mismatch',
  'unseen',
  'learning',
  'guided',
  'independent',
  'retained',
  'needs_review',
  'blocked',
  'provisionally_known',
])

const STALE_CONFLICT_CODES = new Set<string>([
  'stale_brief_input',
  'stale_plan',
  'stale_revision',
  'revision_conflict',
  'blueprint_inactive',
  'plan_inactive',
])

const SOURCE_LOSS_AUTHORITY_CODES = new Set<string>([
  'own_evidence_unavailable',
  'folder_unavailable',
])

const STALE_AUTHORITY_CODES = new Set<string>([
  'blueprint_inactive',
  'plan_inactive',
])

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function hasControlOrBackslash(value: string): boolean {
  for (const character of value) {
    const code = character.charCodeAt(0)
    if (code <= 0x1F || code === 0x7F || character === '\\') return true
  }
  return false
}

/**
 * Strictly validates a host/server-supplied relative path.
 * Accepts only paths starting with "/" (never "//"), with no control characters,
 * backslashes, dot segments, or encoded path separators.
 * Rejects javascript:, data:, vbscript:, external http(s):, and protocol-relative URLs to null.
 */
export function safePrerequisiteRecoveryHref(href: unknown): string | null {
  if (typeof href !== 'string' || href.length === 0 || href !== href.trim()) {
    return null
  }
  if (!href.startsWith('/') || href.startsWith('//') || hasControlOrBackslash(href)) {
    return null
  }
  const rawPath = href.split(/[?#]/, 1)[0] ?? ''
  if (rawPath.split('/').some(segment => segment === '.' || segment === '..')) {
    return null
  }
  if (ENCODED_SEPARATOR.test(rawPath)) {
    return null
  }
  try {
    const parsed = new URL(href, ORIGIN)
    if (parsed.origin !== ORIGIN || parsed.username || parsed.password) {
      return null
    }
    if (!parsed.pathname.startsWith('/') || parsed.pathname.startsWith('//') || ENCODED_SEPARATOR.test(parsed.pathname)) {
      return null
    }
    return `${parsed.pathname}${parsed.search}${parsed.hash}`
  }
  catch {
    return null
  }
}

export function sanitizePrerequisiteLearnerText(value: unknown, maxLength = MAX_TITLE_LENGTH): string | null {
  if (typeof value !== 'string') return null
  let cleaned = ''
  for (const character of value) {
    const code = character.charCodeAt(0)
    cleaned += code <= 0x1F || code === 0x7F ? ' ' : character
  }
  const normalized = cleaned.replace(/\s+/g, ' ').trim()
  if (!normalized) return null
  if (normalized.length <= maxLength) return normalized
  return `${normalized.slice(0, maxLength - 1).trimEnd()}…`
}

export function sanitizeObjectiveTitle(
  title: unknown,
  objectiveId: string,
  fallbackIndex?: number,
): string {
  const cleaned = sanitizePrerequisiteLearnerText(title, MAX_TITLE_LENGTH)
  if (cleaned && cleaned !== objectiveId && !INTERNAL_CODE_TOKENS.has(cleaned)) {
    return cleaned
  }
  return fallbackIndex !== undefined ? `Earlier topic ${fallbackIndex + 1}` : 'Earlier topic'
}

export function subHeadingTagFor(tag: PrerequisiteRecoveryHeadingTag): PrerequisiteRecoverySubHeadingTag {
  switch (tag) {
    case 'h1': return 'h2'
    case 'h2': return 'h3'
    case 'h3': return 'h4'
    case 'h4': return 'h5'
  }
}

export function isAuthorizedSkipAheadController(
  controller: unknown,
): controller is PrerequisiteSkipAheadController {
  if (!isPlainRecord(controller)) return false
  return controller.authorized === true
    && typeof controller.loadQuestion === 'function'
    && typeof controller.submitCheck === 'function'
}

export function canCheckBlockerWithController(
  controller: PrerequisiteSkipAheadController | null | undefined,
  objectiveId: string,
  reason: LearnPrerequisiteBlockReason,
): boolean {
  if (reason === 'evidence_unavailable') return false
  if (!isAuthorizedSkipAheadController(controller)) return false
  if (typeof controller.canCheckObjective === 'function') {
    try {
      return controller.canCheckObjective(objectiveId) === true
    }
    catch {
      return false
    }
  }
  return true
}

export function mapPrerequisiteStateToLabel(
  state: MasteryState,
  reason: LearnPrerequisiteBlockReason,
): string {
  if (reason === 'evidence_unavailable') {
    return 'A source this was taught from was removed.'
  }
  if (reason === 'proof_unavailable') {
    return 'Not shown on your own yet.'
  }
  switch (state) {
    case 'needs_review':
      return 'Slipped in your last check.'
    case 'unseen':
      return 'Not shown on your own yet.'
    case 'blocked':
      return 'Needs an earlier topic first.'
    case 'learning':
    case 'guided':
    case 'provisionally_known':
    case 'independent':
    case 'retained':
      return 'Not shown on your own yet.'
  }
}

export function formatPrerequisiteCardReason(options: {
  host: PrerequisiteRecoveryHost
  state: MasteryState
  reason: LearnPrerequisiteBlockReason
  throughTitle?: string | null
}): string {
  if (options.reason === 'evidence_unavailable') {
    return 'A source this was taught from was removed from your Void, so Budds can’t teach or check it right now.'
  }
  const subject = options.host === 'canvas' ? 'This session' : 'Today’s session'
  const bridge = options.throughTitle ? ` through ${options.throughTitle}` : ''
  if (options.reason === 'proof_unavailable') {
    return `${subject} builds on this${bridge}, and you haven’t shown it on your own yet.`
  }
  switch (options.state) {
    case 'needs_review':
      return `${subject} builds on this${bridge}, and it slipped in your last check.`
    case 'blocked':
      return `${subject} builds on this${bridge}, and an earlier topic needs review first.`
    case 'unseen':
    case 'learning':
    case 'guided':
    case 'provisionally_known':
    case 'independent':
    case 'retained':
      return `${subject} builds on this${bridge}, and you haven’t shown it on your own yet.`
  }
}

export function formatSeeAllSummary(remainingCount: number): string | null {
  if (remainingCount <= 1) return null
  const otherCount = remainingCount - 1
  if (otherCount === 1) {
    return 'Start with this one, or do the other one first.'
  }
  return `Start with this one. You can do the other ${otherCount} in any order.`
}

export function formatSessionLockLine(
  host: PrerequisiteRecoveryHost,
  options: { plural: boolean, sourceLoss: boolean },
): string {
  const subject = host === 'canvas' ? 'This session' : 'Today’s session'
  if (options.sourceLoss) {
    return `${subject} opens once this has a source again.`
  }
  return options.plural
    ? `${subject} opens after these.`
    : `${subject} opens after this.`
}

export function formatHeaderInfo(options: {
  host: PrerequisiteRecoveryHost
  sessionTitle: string | null
  voidTitle: string | null
  estimatedMinutes: number | null
  hideTimeGuidance: boolean
}): PrerequisiteRecoveryHeaderInfo {
  if (options.host === 'canvas') {
    const eyebrow = options.voidTitle ? `Void · ${options.voidTitle}` : 'Void'
    return {
      eyebrow,
      sessionTitle: options.sessionTitle,
      voidTitle: options.voidTitle,
    }
  }
  const minutes = options.estimatedMinutes !== null && Number.isFinite(options.estimatedMinutes) && options.estimatedMinutes > 0
    ? Math.round(options.estimatedMinutes)
    : null
  const eyebrow = !options.hideTimeGuidance && minutes !== null
    ? `Today · about ${minutes} minutes`
    : 'Today'
  return {
    eyebrow,
    sessionTitle: options.sessionTitle,
    voidTitle: options.voidTitle,
  }
}

function ownLookup<T>(map: Record<string, T>, key: string): T | undefined {
  return Object.hasOwn(map, key) ? map[key] : undefined
}

function createNullRecord<T>(): Record<string, T> {
  return Object.create(null) as Record<string, T>
}

function readStringMap(raw: unknown): Record<string, string> {
  const result = createNullRecord<string>()
  if (!isPlainRecord(raw)) return result
  for (const key of Object.keys(raw)) {
    const cleaned = sanitizePrerequisiteLearnerText(raw[key], MAX_TITLE_LENGTH)
    if (cleaned) result[key] = cleaned
  }
  return result
}

function readHrefMap(raw: unknown): Record<string, string | null> {
  const result = createNullRecord<string | null>()
  if (!isPlainRecord(raw)) return result
  for (const key of Object.keys(raw)) {
    const value = raw[key]
    if (typeof value === 'string') {
      result[key] = safePrerequisiteRecoveryHref(value)
    }
    else if (isPlainRecord(value)) {
      result[key] = safePrerequisiteRecoveryHref(value.href ?? value.studyHref)
    }
    else {
      result[key] = null
    }
  }
  return result
}

function mergeNullRecords<T>(...sources: Array<Record<string, T>>): Record<string, T> {
  const merged = createNullRecord<T>()
  for (const source of sources) {
    for (const key of Object.keys(source)) {
      merged[key] = source[key]!
    }
  }
  return merged
}

export function extractPayloadMetadata(
  payload: unknown,
  host: PrerequisiteRecoveryHost,
  overrides?: {
    sessionTitle?: string | null
    voidTitle?: string | null
    estimatedMinutes?: number | null
    hideTimeGuidance?: boolean
    reviewSourcesHref?: string | null
    resumeHref?: string | null
    studyTargets?: Readonly<Record<string, string | null | undefined>> | null
    objectiveTitles?: Readonly<Record<string, string | null | undefined>> | null
    throughTitles?: Readonly<Record<string, string | null | undefined>> | null
    skipAheadCheck?: PrerequisiteSkipAheadController | null
  },
): PrerequisiteRecoveryPayloadMetadata {
  const record = isPlainRecord(payload) ? payload : null
  const objectiveRecord = record && isPlainRecord(record.objective) ? record.objective : null
  const threadRecord = record && isPlainRecord(record.thread) ? record.thread : null

  const sessionTitle = sanitizePrerequisiteLearnerText(
    overrides?.sessionTitle
    ?? record?.sessionTitle
    ?? record?.objectiveTitle
    ?? objectiveRecord?.title
    ?? threadRecord?.outcome,
    MAX_TITLE_LENGTH,
  )
  const voidTitle = sanitizePrerequisiteLearnerText(
    overrides?.voidTitle ?? record?.voidTitle ?? record?.workspaceTitle,
    MAX_TITLE_LENGTH,
  )
  const rawMinutes = overrides?.estimatedMinutes ?? record?.estimatedMinutes ?? objectiveRecord?.estimatedMinutes
  const estimatedMinutes = typeof rawMinutes === 'number' && Number.isFinite(rawMinutes) && rawMinutes > 0
    ? Math.round(rawMinutes)
    : null
  const hideTimeGuidance = overrides?.hideTimeGuidance ?? (record?.hideTimeGuidance === true)

  const reviewSourcesHref = safePrerequisiteRecoveryHref(
    overrides?.reviewSourcesHref ?? record?.reviewSourcesHref ?? record?.sourcesHref,
  )
  const resumeHref = safePrerequisiteRecoveryHref(
    overrides?.resumeHref ?? record?.resumeHref,
  )

  const studyTargets = mergeNullRecords(
    readHrefMap(record?.studyTargets),
    readHrefMap(overrides?.studyTargets),
  )
  const objectiveTitles = mergeNullRecords(
    readStringMap(record?.objectiveTitles),
    readStringMap(overrides?.objectiveTitles),
  )
  const throughTitles = mergeNullRecords(
    readStringMap(record?.throughTitles),
    readStringMap(overrides?.throughTitles),
  )

  const candidateController = overrides?.skipAheadCheck ?? record?.skipAheadCheck
  const skipAheadCheck = isAuthorizedSkipAheadController(candidateController)
    ? candidateController
    : null

  const onStudyPrerequisite = typeof record?.onStudyPrerequisite === 'function'
    ? (record.onStudyPrerequisite as (blocker: PrerequisiteRecoveryBlockerItem) => void | Promise<void>)
    : null
  const onReviewSources = typeof record?.onReviewSources === 'function'
    ? (record.onReviewSources as (blocker?: PrerequisiteRecoveryBlockerItem) => void | Promise<void>)
    : null
  const onReload = typeof record?.onReload === 'function'
    ? (record.onReload as () => void | Promise<void>)
    : null
  const onResumeSession = typeof record?.onResumeSession === 'function'
    ? (record.onResumeSession as () => void | Promise<void>)
    : null
  const onStartSession = typeof record?.onStartSession === 'function'
    ? (record.onStartSession as () => void | Promise<void>)
    : null

  return {
    header: formatHeaderInfo({
      host,
      sessionTitle,
      voidTitle,
      estimatedMinutes,
      hideTimeGuidance,
    }),
    estimatedMinutes,
    hideTimeGuidance,
    reviewSourcesHref,
    resumeHref,
    studyTargets,
    objectiveTitles,
    throughTitles,
    skipAheadCheck,
    onStudyPrerequisite,
    onReviewSources,
    onReload,
    onResumeSession,
    onStartSession,
  }
}

type RawBlockerInput = {
  objectiveId: string
  state: MasteryState
  reason: LearnPrerequisiteBlockReason
  title?: unknown
  throughTitle?: unknown
  studyHref?: unknown
  reviewSourcesHref?: unknown
}

function normalizeBlockerList(
  rawList: readonly RawBlockerInput[],
  options: {
    host: PrerequisiteRecoveryHost
    metadata: PrerequisiteRecoveryPayloadMetadata
    hasStudyCallback: boolean
    hasReviewSourcesCallback: boolean
    skipAheadCheck: PrerequisiteSkipAheadController | null
  },
): PrerequisiteRecoveryBlockerItem[] {
  // Preserve exact server order, deduplicate by objectiveId, and enforce D5 bound; never re-sort client-side.
  const seen = new Set<string>()
  const deduped: RawBlockerInput[] = []
  for (const entry of rawList) {
    if (seen.has(entry.objectiveId)) continue
    seen.add(entry.objectiveId)
    deduped.push(entry)
    if (deduped.length >= MAX_BLOCKERS) break
  }
  const needsIndexedFallback = deduped.length > 1

  return deduped.map((entry, index) => {
    const title = sanitizeObjectiveTitle(
      entry.title ?? ownLookup(options.metadata.objectiveTitles, entry.objectiveId),
      entry.objectiveId,
      needsIndexedFallback ? index : undefined,
    )
    const throughTitle = sanitizePrerequisiteLearnerText(
      entry.throughTitle ?? ownLookup(options.metadata.throughTitles, entry.objectiveId),
      MAX_TITLE_LENGTH,
    )
    const isSourceLoss = entry.reason === 'evidence_unavailable'
    const studyHref = isSourceLoss
      ? null
      : (safePrerequisiteRecoveryHref(entry.studyHref)
        ?? ownLookup(options.metadata.studyTargets, entry.objectiveId)
        ?? null)
    const reviewSourcesHref = isSourceLoss
      ? (safePrerequisiteRecoveryHref(entry.reviewSourcesHref) ?? options.metadata.reviewSourcesHref)
      : null

    const canStudy = !isSourceLoss && Boolean(studyHref || options.hasStudyCallback)
    const canCheck = !isSourceLoss && canCheckBlockerWithController(options.skipAheadCheck, entry.objectiveId, entry.reason)
    const canReviewSources = isSourceLoss && Boolean(reviewSourcesHref || options.hasReviewSourcesCallback)

    return {
      objectiveId: entry.objectiveId,
      title,
      state: entry.state,
      reason: entry.reason,
      isSourceLoss,
      stateLabel: mapPrerequisiteStateToLabel(entry.state, entry.reason),
      cardReason: formatPrerequisiteCardReason({
        host: options.host,
        state: entry.state,
        reason: entry.reason,
        throughTitle,
      }),
      studyHref,
      reviewSourcesHref,
      canStudy,
      canCheck,
      canReviewSources,
    }
  })
}

function extractRawBlockersArray(value: unknown): RawBlockerInput[] | null {
  if (!Array.isArray(value) || value.length === 0) return null
  const seen = new Set<string>()
  const items: RawBlockerInput[] = []
  for (const entry of value) {
    if (!isPlainRecord(entry)) return null
    const objectiveId = typeof entry.objectiveId === 'string' && entry.objectiveId.trim().length > 0
      ? entry.objectiveId.trim()
      : null
    const state = typeof entry.state === 'string' && VALID_MASTERY_STATES.has(entry.state as MasteryState)
      ? (entry.state as MasteryState)
      : null
    const reason = typeof entry.reason === 'string' && VALID_REASONS.has(entry.reason)
      ? (entry.reason as LearnPrerequisiteBlockReason)
      : null
    if (!objectiveId || !state || !reason) return null
    if (seen.has(objectiveId)) continue
    seen.add(objectiveId)
    items.push({
      objectiveId,
      state,
      reason,
      title: entry.title,
      throughTitle: entry.throughTitle,
      studyHref: entry.studyHref ?? entry.href,
      reviewSourcesHref: entry.reviewSourcesHref ?? entry.sourcesHref,
    })
    if (items.length >= MAX_BLOCKERS) break
  }
  return items.length > 0 ? items : null
}

const D5_BLOCK_CODES = new Set([
  'prerequisites_not_ready',
  'prerequisite_graph_invalid',
  'compact_workload_invalid',
  'stale_brief_input',
  'admission_authority_invalid',
  'evidence_unavailable',
])

function hasDenialSignal(record: Record<string, unknown>): boolean {
  if (
    record.status === 'blocked'
    || record.status === 'unavailable'
    || record.status === 'error'
    || record.status === 'read_error'
    || record.status === 'stale_conflict'
  ) {
    return true
  }
  if (record.kind === 'blocked' || record.kind === 'not_admitted') {
    return true
  }
  if (record.readinessReady === false) {
    return true
  }
  if (Array.isArray(record.blockingPrerequisites) && record.blockingPrerequisites.length > 0) {
    return true
  }
  if (
    typeof record.code === 'string'
    && (D5_BLOCK_CODES.has(record.code) || STALE_CONFLICT_CODES.has(record.code))
  ) {
    return true
  }
  return false
}

function isOwnD5OrTerminalBlock(record: Record<string, unknown>): boolean {
  if (record.status === 'blocked' && (typeof record.code === 'string' || typeof record.reason === 'string')) {
    return true
  }
  if (record.kind === 'blocked' && (typeof record.code === 'string' || typeof record.reason === 'string')) {
    return true
  }
  if (record.kind === 'not_admitted' && typeof record.reasonCode === 'string') {
    return true
  }
  return false
}

function unwrapCandidateBlock(payload: Record<string, unknown>): {
  candidate: unknown
  hadOuterDenial: boolean
} {
  let current: unknown = payload
  let hadOuterDenial = false
  for (let depth = 0; depth < 3; depth++) {
    if (!isPlainRecord(current)) return { candidate: current, hadOuterDenial }
    if (isOwnD5OrTerminalBlock(current)) {
      return { candidate: current, hadOuterDenial }
    }
    const next = isPlainRecord(current.data)
      ? current.data
      : isPlainRecord(current.readiness)
        ? current.readiness
        : isPlainRecord(current.admission)
          ? current.admission
          : isPlainRecord(current.block)
            ? current.block
            : isPlainRecord(current.result)
              ? current.result
              : null
    if (!next) break
    if (hasDenialSignal(current)) {
      hadOuterDenial = true
    }
    current = next
  }
  return { candidate: current, hadOuterDenial }
}

function pickD5AdmissionBlockFields(candidate: Record<string, unknown>): Record<string, unknown> | null {
  if (candidate.status !== 'blocked' || typeof candidate.code !== 'string') return null
  const base = {
    status: candidate.status,
    code: candidate.code,
    predicateVersion: candidate.predicateVersion,
    studySessionId: candidate.studySessionId,
    blueprintRevisionId: candidate.blueprintRevisionId,
    blockingPrerequisites: candidate.blockingPrerequisites,
    canRetryGeneration: candidate.canRetryGeneration,
  }
  switch (candidate.code) {
    case 'prerequisites_not_ready':
      return base
    case 'prerequisite_graph_invalid':
      return { ...base, graphReasonCodes: candidate.graphReasonCodes }
    case 'compact_workload_invalid':
      return { ...base, reasonCodes: candidate.reasonCodes }
    case 'stale_brief_input':
      return { ...base, staleReasonCodes: candidate.staleReasonCodes }
    case 'admission_authority_invalid':
      return { ...base, authorityReasonCodes: candidate.authorityReasonCodes }
    default:
      return null
  }
}

function pickD5ReadyFields(candidate: Record<string, unknown>): Record<string, unknown> | null {
  if (candidate.status !== 'ready') return null
  return {
    status: candidate.status,
    predicateVersion: candidate.predicateVersion,
    studySessionId: candidate.studySessionId,
    blueprintRevisionId: candidate.blueprintRevisionId,
    primaryObjectiveId: candidate.primaryObjectiveId,
    ancestorObjectiveIds: candidate.ancestorObjectiveIds,
    observedAncestors: candidate.observedAncestors,
    sourceSnapshotIds: candidate.sourceSnapshotIds,
  }
}

const EXPLICIT_READY_ALLOWED_KEYS = new Set(['status', 'readySummary', 'readinessReady'])

function isExplicitMinimalReadyEnvelope(candidate: Record<string, unknown>): boolean {
  if (candidate.status !== 'ready') return false
  if (candidate.readinessReady !== undefined && candidate.readinessReady !== true) return false
  if (candidate.readySummary !== undefined && typeof candidate.readySummary !== 'string') return false
  const keys = Object.keys(candidate)
  if (keys.length === 0) return false
  return keys.every(key => EXPLICIT_READY_ALLOWED_KEYS.has(key))
}

export function parsePrerequisiteRecoveryModel(
  options: ParsePrerequisiteRecoveryOptions,
): PrerequisiteRecoveryViewModel {
  const { host, payload } = options
  const metadata = extractPayloadMetadata(payload, host, {
    sessionTitle: options.sessionTitle,
    voidTitle: options.voidTitle,
    estimatedMinutes: options.estimatedMinutes,
    hideTimeGuidance: options.hideTimeGuidance,
    reviewSourcesHref: options.reviewSourcesHref,
    resumeHref: options.resumeHref,
    studyTargets: options.studyTargets,
    objectiveTitles: options.objectiveTitles,
    throughTitles: options.throughTitles,
    skipAheadCheck: options.skipAheadCheck,
  })
  const hasStudyCallback = Boolean(options.hasStudyCallback || metadata.onStudyPrerequisite)
  const hasReviewSourcesCallback = Boolean(options.hasReviewSourcesCallback || metadata.onReviewSources)
  const hasResumeCallback = Boolean(options.hasResumeCallback || metadata.onResumeSession)
  const hasRetryCallback = Boolean(options.hasRetryCallback)
  const hasReloadCallback = Boolean(options.hasReloadCallback || metadata.onReload)
  const effectiveSkipAhead = metadata.skipAheadCheck

  const buildReadError = (): PrerequisiteRecoveryViewModel => ({
    kind: 'read_error',
    host,
    header: metadata.header,
    title: 'Couldn’t check what this session builds on',
    body: hasRetryCallback
      ? 'Nothing was started. Try again in a moment.'
      : 'Nothing was started.',
  })

  const buildStaleConflict = (): PrerequisiteRecoveryViewModel => ({
    kind: 'stale_conflict',
    host,
    header: metadata.header,
    title: 'Your plan changed while this page was open',
    body: hasReloadCallback ? 'Reload to see what’s next.' : null,
  })

  const buildSourceLoss = (title?: string | null): PrerequisiteRecoveryViewModel => ({
    kind: 'source_loss',
    host,
    header: metadata.header,
    title: sanitizePrerequisiteLearnerText(title, MAX_TITLE_LENGTH) ?? metadata.header.sessionTitle ?? 'A source is missing',
    body: 'A source this was taught from was removed from your Void, so Budds can’t teach or check it right now.',
    lockLine: formatSessionLockLine(host, { plural: false, sourceLoss: true }),
    reviewSourcesHref: metadata.reviewSourcesHref,
    canReviewSources: Boolean(metadata.reviewSourcesHref || hasReviewSourcesCallback),
  })

  if (!isPlainRecord(payload)) {
    return buildReadError()
  }

  // Already-admitted pinned work MUST remain resumable and is never blocked or discarded.
  if (
    payload.alreadyAdmitted === true
    || payload.status === 'admitted'
    || payload.status === 'resumable'
    || (isPlainRecord(payload.pinnedSession) && payload.pinnedSession.resumable !== false)
  ) {
    const pinnedTitle = isPlainRecord(payload.pinnedSession)
      ? sanitizePrerequisiteLearnerText(payload.pinnedSession.title, MAX_TITLE_LENGTH)
      : null
    const pinnedHref = isPlainRecord(payload.pinnedSession)
      ? safePrerequisiteRecoveryHref(payload.pinnedSession.resumeHref ?? payload.pinnedSession.href)
      : null
    const resumeHref = pinnedHref ?? metadata.resumeHref
    return {
      kind: 'already_admitted',
      host,
      header: metadata.header,
      title: pinnedTitle ?? metadata.header.sessionTitle ?? 'Resume your session',
      body: 'This session was already started. Your work stays saved and open to finish.',
      resumeHref,
      canResume: Boolean(resumeHref || hasResumeCallback),
    }
  }

  // Unwrap host, live query, and ConvexError envelopes (data, readiness, admission, block, result).
  const { candidate: candidateBlock, hadOuterDenial } = unwrapCandidateBlock(payload)
  const canResolveReady = !hadOuterDenial && !(isPlainRecord(candidateBlock) && hasDenialSignal(candidateBlock))

  // Explicit stale conflict / source loss / read error markers on wrapper or unwrapped payload.
  const topCode = typeof payload.code === 'string' ? payload.code : null
  const innerCode = isPlainRecord(candidateBlock) && typeof candidateBlock.code === 'string'
    ? candidateBlock.code
    : null
  const topReason = typeof payload.reason === 'string' ? payload.reason : null
  const innerReason = isPlainRecord(candidateBlock) && typeof candidateBlock.reason === 'string'
    ? candidateBlock.reason
    : null
  const topReasonCode = typeof payload.reasonCode === 'string' ? payload.reasonCode : null
  const innerReasonCode = isPlainRecord(candidateBlock) && typeof candidateBlock.reasonCode === 'string'
    ? candidateBlock.reasonCode
    : null
  const topStatus = typeof payload.status === 'string' ? payload.status : null
  const innerStatus = isPlainRecord(candidateBlock) && typeof candidateBlock.status === 'string'
    ? candidateBlock.status
    : null
  const topKind = typeof payload.kind === 'string' ? payload.kind : null
  const innerKind = isPlainRecord(candidateBlock) && typeof candidateBlock.kind === 'string'
    ? candidateBlock.kind
    : null

  if (
    topStatus === 'stale_conflict'
    || innerStatus === 'stale_conflict'
    || (topCode && STALE_CONFLICT_CODES.has(topCode))
    || (innerCode && STALE_CONFLICT_CODES.has(innerCode))
  ) {
    return buildStaleConflict()
  }

  if (topStatus === 'error' || topStatus === 'read_error' || innerStatus === 'error' || innerStatus === 'read_error') {
    return buildReadError()
  }

  // Try strict D5 union schemas (both exact objects and live Convex spread envelopes carrying extra metadata).
  const strictCandidate = isPlainRecord(candidateBlock)
    ? (pickD5AdmissionBlockFields(candidateBlock) ?? candidateBlock)
    : candidateBlock
  const strictBlock = learnSessionAdmissionBlockSchema.safeParse(strictCandidate)
  if (strictBlock.success) {
    const block = strictBlock.data
    switch (block.code) {
      case 'prerequisites_not_ready': {
        const blockers = normalizeBlockerList(block.blockingPrerequisites, {
          host,
          metadata,
          hasStudyCallback,
          hasReviewSourcesCallback,
          skipAheadCheck: effectiveSkipAhead,
        })
        const lead = blockers[0]!
        return {
          kind: 'blocked',
          host,
          header: metadata.header,
          blockers,
          lead,
          totalCount: blockers.length,
          hasMultiple: blockers.length > 1,
          lockLine: formatSessionLockLine(host, {
            plural: blockers.length > 1,
            sourceLoss: lead.isSourceLoss && blockers.length === 1,
          }),
          seeAllSummary: formatSeeAllSummary(blockers.length),
        }
      }
      case 'stale_brief_input':
        return buildStaleConflict()
      case 'admission_authority_invalid': {
        if (block.authorityReasonCodes.some(code => SOURCE_LOSS_AUTHORITY_CODES.has(code))) {
          return buildSourceLoss()
        }
        if (block.authorityReasonCodes.some(code => STALE_AUTHORITY_CODES.has(code))) {
          return buildStaleConflict()
        }
        return buildReadError()
      }
      case 'prerequisite_graph_invalid':
      case 'compact_workload_invalid':
        return buildReadError()
    }
  }

  // Try strict D5 admission envelope / ready schema (including spread ready envelopes).
  // Never resolve to ready when any outer wrapper or candidate carries a denial signal.
  const strictEnvelope = learnPrerequisiteAdmissionEnvelopeSchema.safeParse(candidateBlock)
  if (strictEnvelope.success) {
    if (strictEnvelope.data.status === 'ready' && canResolveReady) {
      const readySummary = sanitizePrerequisiteLearnerText(payload.readySummary, MAX_BODY_LENGTH)
        ?? 'Everything this session builds on holds.'
      return {
        kind: 'ready',
        host,
        header: metadata.header,
        title: host === 'canvas' ? 'This session is ready' : 'Today’s session is ready',
        summary: readySummary,
      }
    }
    return buildReadError()
  }

  if (canResolveReady && isPlainRecord(candidateBlock)) {
    const pickedReady = pickD5ReadyFields(candidateBlock)
    if (pickedReady && learnPrerequisiteReadinessReadySchema.safeParse(pickedReady).success) {
      const readySummary = sanitizePrerequisiteLearnerText(
        candidateBlock.readySummary ?? payload.readySummary,
        MAX_BODY_LENGTH,
      ) ?? 'Everything this session builds on holds.'
      return {
        kind: 'ready',
        host,
        header: metadata.header,
        title: host === 'canvas' ? 'This session is ready' : 'Today’s session is ready',
        summary: readySummary,
      }
    }
  }

  // Fallback for live Convex spread admission_authority_invalid blocks (extra fields fail z.strictObject).
  if (
    isPlainRecord(candidateBlock)
    && candidateBlock.status === 'blocked'
    && candidateBlock.code === 'admission_authority_invalid'
    && Array.isArray(candidateBlock.authorityReasonCodes)
  ) {
    const codes = candidateBlock.authorityReasonCodes.filter((code): code is string => typeof code === 'string')
    if (codes.some(code => SOURCE_LOSS_AUTHORITY_CODES.has(code))) {
      return buildSourceLoss()
    }
    if (codes.some(code => STALE_AUTHORITY_CODES.has(code))) {
      return buildStaleConflict()
    }
    return buildReadError()
  }

  // Live Convex evidence-unavailable envelopes across Today and Canvas:
  // - { status: 'blocked', reason: 'content_evidence_unavailable' | 'evidence_unavailable' }
  // - { status: 'blocked', code: 'evidence_unavailable' }
  // - { kind: 'blocked', code: 'evidence_unavailable' | reason: 'evidence_unavailable' | 'content_evidence_unavailable' }
  // - { kind: 'not_admitted', reasonCode: 'evidence_unavailable' }
  if (
    (innerStatus === 'blocked' && (innerReason === 'content_evidence_unavailable' || innerReason === 'evidence_unavailable' || innerCode === 'evidence_unavailable'))
    || (topStatus === 'blocked' && (topReason === 'content_evidence_unavailable' || topReason === 'evidence_unavailable' || topCode === 'evidence_unavailable'))
    || (innerKind === 'blocked' && (innerCode === 'evidence_unavailable' || innerReason === 'evidence_unavailable' || innerReason === 'content_evidence_unavailable'))
    || (topKind === 'blocked' && (topCode === 'evidence_unavailable' || topReason === 'evidence_unavailable' || topReason === 'content_evidence_unavailable'))
    || (innerKind === 'not_admitted' && innerReasonCode === 'evidence_unavailable')
    || (topKind === 'not_admitted' && topReasonCode === 'evidence_unavailable')
  ) {
    return buildSourceLoss()
  }

  // Support host-enriched blocked payloads where each blocker may carry title / studyHref alongside D5 fields.
  if (
    isPlainRecord(candidateBlock)
    && candidateBlock.status === 'blocked'
    && candidateBlock.code === 'prerequisites_not_ready'
  ) {
    const rawBlockers = extractRawBlockersArray(candidateBlock.blockingPrerequisites)
    if (rawBlockers) {
      const blockers = normalizeBlockerList(rawBlockers, {
        host,
        metadata,
        hasStudyCallback,
        hasReviewSourcesCallback,
        skipAheadCheck: effectiveSkipAhead,
      })
      const lead = blockers[0]!
      return {
        kind: 'blocked',
        host,
        header: metadata.header,
        blockers,
        lead,
        totalCount: blockers.length,
        hasMultiple: blockers.length > 1,
        lockLine: formatSessionLockLine(host, {
          plural: blockers.length > 1,
          sourceLoss: lead.isSourceLoss && blockers.length === 1,
        }),
        seeAllSummary: formatSeeAllSummary(blockers.length),
      }
    }
  }

  // Only allow explicit minimal ready envelopes with no block/session-status fields or outer denial signals.
  if (canResolveReady && isPlainRecord(candidateBlock) && isExplicitMinimalReadyEnvelope(candidateBlock)) {
    const readySummary = sanitizePrerequisiteLearnerText(
      candidateBlock.readySummary ?? payload.readySummary,
      MAX_BODY_LENGTH,
    ) ?? 'Everything this session builds on holds.'
    return {
      kind: 'ready',
      host,
      header: metadata.header,
      title: host === 'canvas' ? 'This session is ready' : 'Today’s session is ready',
      summary: readySummary,
    }
  }

  // Fail closed to read error for unknown/malformed payloads; never treat denial as generation failure.
  return buildReadError()
}

export function createRecoveryIdempotencyKey(prefix: string): string {
  const raw = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`
  const sanitized = `${prefix}_${raw}`.replace(/[^A-Za-z0-9._~-]/g, '_')
  return sanitized.length >= 16 ? sanitized.slice(0, 128) : sanitized.padEnd(16, '0')
}
