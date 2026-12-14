import type {
  DiscoveryLaneState,
  EmptyKbFamiliarity,
  EmptyKbWorkspaceStage,
  ExploratoryPracticeModel,
  LessonSourceItem,
  LessonTeachingBlock,
  RecoveryContentModel,
  RecoveryScenario,
  T0TeachingBlock,
  T1TeachingBlock,
  T2TeachingBlock,
  VoidIntentState,
} from '~/utils/learn-empty-kb-provenance'
import {
  EMPTY_KB_FAMILIARITY_OPTIONS,
  sanitizeExternalSourceUrl,
} from '~/utils/learn-empty-kb-provenance'
import {
  DEFAULT_EMPTY_KB_EXPLORATORY_BRIDGE,
  DEFAULT_EMPTY_KB_PRACTICE,
  DEFAULT_EMPTY_KB_RECOVERY,
} from '~/utils/learn-empty-kb-defaults'
import {
  ALLOWED_T2_TEACHING_USES,
  validateT2TeachingBlock,
  type AllowedT2TeachingUse,
} from '~~/shared/learn-phase-g-discovery'

const OPAQUE_CANDIDATE_ID_PATTERN = /^cand:[a-f0-9]{16}$/u

export function isOpaqueCandidateId(value: unknown): value is string {
  return typeof value === 'string' && OPAQUE_CANDIDATE_ID_PATTERN.test(value.trim())
}

function isCommittedRevision(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1
}

/**
 * Learner-safe T2 orientation block as projected by `discoverSources` and
 * `getFolderlessVoidWorkspace` (mirrors `T2OrientationBlock` in
 * `shared/learn-phase-g-discovery.ts`).
 */
export type LiveClientT2OrientationBlock = {
  tier: 'T2'
  label: string
  useKind: AllowedT2TeachingUse
  awardsMastery: false
  countsAsEvidence: false
  topicLabel: string
  explanation: string
  exampleOrAnalogy: string
  boundaryNote: string
  policyVersion: string
}

export type LiveFolderlessSourceProjection = {
  id?: string
  publicSourceId: string
  tier: 'T0' | 'T1'
  originalTier: 'T0' | 'T1'
  canUndo: boolean
  title: string
  displayHost: string
  publicLocator: string
  attribution: string
  publisher?: string
  license?: string
  licenseUrl?: string
  rightsStatus: 'permitted' | 'unknown' | 'prohibited'
  rightsProvenance?: 'link_license' | 'html_license' | 'none'
  verifiedContentType: 'text/html' | 'text/plain' | 'application/pdf'
  verifiedExcerpt: string
  rightsWithdrawn?: true
  excerptRedactedForAssessment?: true
  hasEntailmentVerifiedT0Block: boolean
  promotedAt: number | null
  intentRevision: number
  revision: number
}

export type LiveFolderlessWorkspaceProjection = {
  voidId: string
  revision: number
  intentRevision: number
  lastDiscoveryIntentRevision: number | null
  stage: EmptyKbWorkspaceStage
  status: string
  intent: {
    title: string
    familiarity: EmptyKbFamiliarity
    focus: string
  }
  exploratoryReflection: string
  reflectionRedactedForAssessment?: true
  reflectionUpdatedAt: number | null
  sources: LiveFolderlessSourceProjection[]
  /** `undefined` when the payload did not carry the field. */
  allowLabelledT2Teaching?: boolean
  /** `undefined` when the payload did not carry the field; `null` when the server suppressed T2. */
  t2OrientationBlock?: LiveClientT2OrientationBlock | null
  provenance: {
    policyVersion: string
    acceptedT0Count: number
    candidateT1Count: number
    authoritativeT0SourceIds: string[]
    authoritativeT0PublicSourceIds: string[]
    hasEntailmentVerifiedT0Block: boolean
    masteryMeasurementAllowed: boolean
    canAwardMastery: boolean
    t2Label: string
  }
  createdAt: number
  updatedAt: number
}

export type LiveClientDiscoveryReason =
  | 'phase_g_disabled'
  | 'assessment_help_denied'
  | 'budget_exhausted'
  | 'deadline_exceeded'
  | 'waterfall_exhausted'
  | 'provider_unavailable'
  | 'discovery_unavailable'

export type LiveClientDiscoveryLane =
  | 'shared_packs'
  | 'open_oer'
  | 'citations'
  | 'web_search'

export type LiveClientDiscoveryLaneStatus =
  | 'matched'
  | 'empty'
  | 'skipped'
  | 'budget_exhausted'
  | 'unavailable'
  | 'deadline_exceeded'

export type LiveClientExecutedLane = {
  lane: LiveClientDiscoveryLane
  status: LiveClientDiscoveryLaneStatus
  matchedCount: number
}

export type LiveClientDiscoveryCandidate = {
  id: string
  title: string
  url: string
  snippet: string
  provenanceTier: 'T0' | 'T1'
  rightsStatus: 'permitted' | 'unknown' | 'prohibited'
  license?: string
  licenseUrl?: string
  attribution: string
  publisher?: string
  doi?: string
  publisherFetchVerified?: boolean
  verifiedContentType?: 'text/html' | 'text/plain' | 'application/pdf'
  verifiedExcerpt?: string
  verifiedRightsProvenance?: 'link_license' | 'html_license' | 'none' | 'noarchive'
  /** Committed `phaseGFolderlessSources.revision`; present only for persisted handles. */
  sourceRevision?: number
}

export type LiveClientDiscoveryResult = {
  ok: boolean
  enabled: boolean
  policyVersion: string
  coverageMet: boolean
  coverageThreshold: number
  verifiedCoverageCount: number
  candidates: LiveClientDiscoveryCandidate[]
  executedLanes?: LiveClientExecutedLane[]
  allowLabelledT2Teaching: boolean
  t2FallbackNotice: {
    tier?: 'T2'
    label?: string
    reason: LiveClientDiscoveryReason
  } | null
  t2OrientationBlock?: LiveClientT2OrientationBlock | null
  reason?: LiveClientDiscoveryReason
}

export type ClassifiedDiscoveryOutcome = {
  nextStage: 'empty' | 'lesson' | 'not-measurable' | 'recovery'
  recoveryScenario: RecoveryScenario | null
  allowLabelledT2Teaching: boolean
  assessmentPaused: boolean
  /** Server withdrew Phase G / Learn access; the caller must wipe hydrated state. */
  accessWithdrawn: boolean
}

function collectErrorText(cause: unknown): string {
  if (typeof cause === 'string') return cause
  if (!cause || typeof cause !== 'object') return ''
  const parts: string[] = []
  const record = cause as { message?: unknown, code?: unknown, data?: unknown }
  if (typeof record.message === 'string') parts.push(record.message)
  if (typeof record.code === 'string') parts.push(record.code)
  if (typeof record.data === 'string') {
    parts.push(record.data)
  }
  else if (record.data && typeof record.data === 'object') {
    const data = record.data as { message?: unknown, code?: unknown }
    if (typeof data.message === 'string') parts.push(data.message)
    if (typeof data.code === 'string') parts.push(data.code)
  }
  return parts.join('\n').toLowerCase()
}

const ACCESS_WITHDRAWN_ERROR_MARKERS = [
  'pilot_space_generation_off',
  'phase_g_disabled',
  'learn v2 access denied',
  'adaptive learn access denied',
  'access denied',
  'unauthorized',
  'unauthenticated',
  'not authenticated',
  'account deletion',
] as const

/**
 * Server refusals that mean the learner can no longer see this workspace
 * (pilot-scope refusal, Learn V2 entitlement loss, sign-out, account deletion,
 * Phase G rollback). Distinct from transient transport failures and from
 * dead/invalid Void IDs.
 */
export function isEmptyKbAccessWithdrawnError(error: unknown): boolean {
  const text = collectErrorText(error)
  if (!text) return false
  return ACCESS_WITHDRAWN_ERROR_MARKERS.some(marker => text.includes(marker))
}

/**
 * Validates a server T2 orientation block against ADR-0009 before it can be
 * rendered. Returns `null` for anything missing, unlabelled, mastery-bearing,
 * or empty so the client never fabricates teaching content.
 */
export function normalizeT2OrientationBlock(raw: unknown): LiveClientT2OrientationBlock | null {
  if (!raw || typeof raw !== 'object') return null
  const record = raw as Record<string, unknown>
  if (record.tier !== 'T2') return null
  if (record.awardsMastery !== false || record.countsAsEvidence !== false) return null
  const useKind = record.useKind
  if (typeof useKind !== 'string' || !(ALLOWED_T2_TEACHING_USES as readonly string[]).includes(useKind)) return null
  const label = typeof record.label === 'string' ? record.label : ''
  const validation = validateT2TeachingBlock({
    tier: 'T2',
    useKind,
    label,
    awardsMastery: false,
    countsAsEvidence: false,
  })
  if (!validation.ok) return null
  const explanation = typeof record.explanation === 'string' ? record.explanation.trim() : ''
  const exampleOrAnalogy = typeof record.exampleOrAnalogy === 'string' ? record.exampleOrAnalogy.trim() : ''
  if (!explanation || !exampleOrAnalogy) return null
  return {
    tier: 'T2',
    label,
    useKind: useKind as AllowedT2TeachingUse,
    awardsMastery: false,
    countsAsEvidence: false,
    topicLabel: typeof record.topicLabel === 'string' ? record.topicLabel.trim() : '',
    explanation,
    exampleOrAnalogy,
    boundaryNote: typeof record.boundaryNote === 'string' ? record.boundaryNote.trim() : '',
    policyVersion: typeof record.policyVersion === 'string' ? record.policyVersion : '',
  }
}

function fnv1aHex64(input: string): string {
  let h1 = 0x811c9dc5
  let h2 = 0x9e3779b9
  for (let i = 0; i < input.length; i += 1) {
    const ch = input.charCodeAt(i)
    h1 ^= ch
    h1 = Math.imul(h1, 0x01000193)
    h2 ^= (ch + i) & 0xff
    h2 = Math.imul(h2, 0x85ebca6b)
  }
  const left = (h1 >>> 0).toString(16).padStart(8, '0')
  const right = (h2 >>> 0).toString(16).padStart(8, '0')
  return `${left}${right}`
}

/**
 * Ensures every client-visible candidate ID uses the opaque `cand:<16 hex>`
 * format and never leaks raw provider request IDs, source keys, or URLs.
 */
export function ensureOpaqueCandidateId(
  rawId: string | undefined,
  fallbackUrl = '',
  fallbackTitle = '',
): string {
  const trimmed = typeof rawId === 'string' ? rawId.trim() : ''
  if (OPAQUE_CANDIDATE_ID_PATTERN.test(trimmed)) {
    return trimmed
  }
  return `cand:${fnv1aHex64(`${trimmed}|${fallbackUrl}|${fallbackTitle}`)}`
}

export function normalizeFamiliarity(value: string | undefined): EmptyKbFamiliarity {
  if (value && (EMPTY_KB_FAMILIARITY_OPTIONS as readonly string[]).includes(value)) {
    return value as EmptyKbFamiliarity
  }
  return 'Heard the terms'
}

function extractDisplayHost(rawUrl: string): string {
  const safeUrl = sanitizeExternalSourceUrl(rawUrl)
  if (!safeUrl) return ''
  try {
    return new URL(safeUrl).hostname
  }
  catch {
    return ''
  }
}

function truncateShortTitle(title: string, fallback: string): string {
  const cleaned = title.trim() || fallback.trim() || 'Study source'
  if (cleaned.length <= 56) return cleaned
  return `${cleaned.slice(0, 53).trimEnd()}…`
}

const DISCOVERY_LANE_LABELS: Readonly<Record<LiveClientDiscoveryLane, string>> = Object.freeze({
  shared_packs: '1. Shared packs',
  open_oer: '2. Open OER',
  citations: '3. Citations',
  web_search: '4. Web search',
})

const DISCOVERY_LANE_ORDER: readonly LiveClientDiscoveryLane[] = Object.freeze([
  'shared_packs',
  'open_oer',
  'citations',
  'web_search',
])

/**
 * Truthful in-flight waterfall state while `discoverSources` is pending. The
 * client has no server evidence about later lanes yet, so it never claims that
 * open libraries, citations, or paid web search ran.
 */
export function buildInFlightDiscoveryLanes(): DiscoveryLaneState[] {
  return [
    { id: 'shared_packs', label: DISCOVERY_LANE_LABELS.shared_packs, status: 'active', detail: 'Checking in order…', searchingDetail: 'Checking in order…' },
    { id: 'open_oer', label: DISCOVERY_LANE_LABELS.open_oer, status: 'pending', detail: 'Next if needed' },
    { id: 'citations', label: DISCOVERY_LANE_LABELS.citations, status: 'pending', detail: 'Next if needed' },
    { id: 'web_search', label: DISCOVERY_LANE_LABELS.web_search, status: 'held_back', detail: 'Held back' },
  ]
}

function formatMatchedCount(count: number): string {
  return count === 1 ? '1 source ready' : `${count} sources ready`
}

function projectExecutedLane(
  lane: LiveClientDiscoveryLane,
  executed: LiveClientExecutedLane | undefined,
  hasServerEvidence: boolean,
): DiscoveryLaneState {
  const label = DISCOVERY_LANE_LABELS[lane]
  if (!executed) {
    if (lane === 'web_search') {
      return { id: lane, label, status: 'held_back', detail: hasServerEvidence ? 'Not run' : 'Not confirmed' }
    }
    return { id: lane, label, status: 'skipped', detail: hasServerEvidence ? 'Not run' : 'Not confirmed' }
  }
  switch (executed.status) {
    case 'matched':
      return { id: lane, label, status: 'completed', detail: formatMatchedCount(Math.max(0, executed.matchedCount)) }
    case 'empty':
      return { id: lane, label, status: 'completed', detail: '0 matches' }
    case 'skipped':
      return { id: lane, label, status: 'skipped', detail: 'Skipped' }
    case 'budget_exhausted':
      return { id: lane, label, status: 'exhausted', detail: 'Budget reached' }
    case 'deadline_exceeded':
      return { id: lane, label, status: 'error', detail: 'Timed out' }
    case 'unavailable':
      return { id: lane, label, status: 'error', detail: 'Unavailable' }
  }
}

function isExecutedLane(value: unknown): value is LiveClientExecutedLane {
  if (!value || typeof value !== 'object') return false
  const record = value as Record<string, unknown>
  return (DISCOVERY_LANE_ORDER as readonly unknown[]).includes(record.lane)
    && (
      record.status === 'matched'
      || record.status === 'empty'
      || record.status === 'skipped'
      || record.status === 'budget_exhausted'
      || record.status === 'unavailable'
      || record.status === 'deadline_exceeded'
    )
    && typeof record.matchedCount === 'number'
}

/**
 * Final waterfall state built strictly from server-confirmed `executedLanes`.
 * Lanes the server did not report are shown as "Not run" (or "Not confirmed"
 * when the server returned no lane evidence at all) and never as completed.
 */
export function buildExecutedDiscoveryLanes(
  executedLanes: readonly unknown[] | null | undefined,
): DiscoveryLaneState[] {
  const confirmed = Array.isArray(executedLanes) ? executedLanes.filter(isExecutedLane) : []
  const byLane = new Map<LiveClientDiscoveryLane, LiveClientExecutedLane>()
  for (const entry of confirmed) {
    if (!byLane.has(entry.lane)) byLane.set(entry.lane, entry)
  }
  const hasServerEvidence = byLane.size > 0
  return DISCOVERY_LANE_ORDER.map(lane => projectExecutedLane(lane, byLane.get(lane), hasServerEvidence))
}

const ACCESS_WITHDRAWN_OUTCOME: ClassifiedDiscoveryOutcome = Object.freeze({
  nextStage: 'empty',
  recoveryScenario: null,
  allowLabelledT2Teaching: false,
  assessmentPaused: false,
  accessWithdrawn: true,
})

const ASSESSMENT_PAUSED_OUTCOME: ClassifiedDiscoveryOutcome = Object.freeze({
  nextStage: 'not-measurable',
  recoveryScenario: null,
  allowLabelledT2Teaching: false,
  assessmentPaused: true,
  accessWithdrawn: false,
})

function recoveryOutcome(scenario: RecoveryScenario, allowLabelledT2Teaching: boolean): ClassifiedDiscoveryOutcome {
  return {
    nextStage: 'recovery',
    recoveryScenario: scenario,
    allowLabelledT2Teaching,
    assessmentPaused: false,
    accessWithdrawn: false,
  }
}

/**
 * Maps the learner-safe `discoverSources` contract onto workspace stages.
 * Only `budget_exhausted` is ever presented as a budget stop; deadlines and
 * provider outages are timeout/unavailable recovery, and an ordinary exhausted
 * waterfall is an honest zero-source "not yet measurable" state.
 */
export function classifyDiscoveryOutcome(
  result: LiveClientDiscoveryResult | null,
  error?: unknown,
): ClassifiedDiscoveryOutcome {
  if (error) {
    if (isEmptyKbAccessWithdrawnError(error)) {
      return { ...ACCESS_WITHDRAWN_OUTCOME }
    }
    const rawMessage = collectErrorText(error)
    if (rawMessage.includes('assessment') || rawMessage.includes('test_open')) {
      return { ...ASSESSMENT_PAUSED_OUTCOME }
    }
    if (rawMessage.includes('rights') || rawMessage.includes('prohibited') || rawMessage.includes('withdrawn')) {
      return recoveryOutcome('rights', true)
    }
    if (rawMessage.includes('budget')) {
      return recoveryOutcome('budget', true)
    }
    return recoveryOutcome('timeout', true)
  }

  if (!result) {
    return recoveryOutcome('timeout', true)
  }

  if (result.enabled === false || result.reason === 'phase_g_disabled') {
    return { ...ACCESS_WITHDRAWN_OUTCOME }
  }

  if (result.reason === 'assessment_help_denied' || result.t2FallbackNotice?.reason === 'assessment_help_denied') {
    return { ...ASSESSMENT_PAUSED_OUTCOME }
  }

  const allowT2 = result.allowLabelledT2Teaching === true
  const candidates = Array.isArray(result.candidates) ? result.candidates : []
  const activeCandidates = candidates.filter(candidate => candidate.rightsStatus !== 'prohibited')
  const hasProhibitedCandidate = candidates.some(candidate => candidate.rightsStatus === 'prohibited')

  if (result.ok && activeCandidates.length > 0) {
    return {
      nextStage: 'lesson',
      recoveryScenario: null,
      allowLabelledT2Teaching: allowT2,
      assessmentPaused: false,
      accessWithdrawn: false,
    }
  }

  if (hasProhibitedCandidate && activeCandidates.length === 0) {
    return recoveryOutcome('rights', allowT2)
  }

  const effectiveReason = result.reason ?? result.t2FallbackNotice?.reason
  switch (effectiveReason) {
    case 'budget_exhausted':
      return recoveryOutcome('budget', allowT2)
    case 'deadline_exceeded':
    case 'provider_unavailable':
    case 'discovery_unavailable':
      return recoveryOutcome('timeout', allowT2)
    case 'waterfall_exhausted':
      return {
        nextStage: 'not-measurable',
        recoveryScenario: null,
        allowLabelledT2Teaching: allowT2,
        assessmentPaused: false,
        accessWithdrawn: false,
      }
    default:
      break
  }

  if (!result.ok) {
    return recoveryOutcome('timeout', allowT2)
  }

  return {
    nextStage: 'not-measurable',
    recoveryScenario: null,
    allowLabelledT2Teaching: allowT2,
    assessmentPaused: false,
    accessWithdrawn: false,
  }
}

/**
 * A discovery candidate is selectable only when the server returned it as a
 * committed folderless source handle: an opaque `cand:` id plus the committed
 * `sourceRevision` that `promoteDiscoveredSourceToT0` will check.
 */
export function isCommittedDiscoveryCandidate(candidate: LiveClientDiscoveryCandidate): boolean {
  return isOpaqueCandidateId(candidate.id) && isCommittedRevision(candidate.sourceRevision)
}

export function projectDiscoveryCandidatesToLiveSources(
  candidates: readonly LiveClientDiscoveryCandidate[],
  intentRevision: number,
): LiveFolderlessSourceProjection[] {
  return candidates.filter(isCommittedDiscoveryCandidate).map((candidate) => {
    const publicSourceId = candidate.id.trim()
    const displayHost = extractDisplayHost(candidate.url) || candidate.publisher || 'public-source'
    const withdrawn = candidate.rightsStatus === 'prohibited'
    const tier: 'T0' | 'T1' = withdrawn ? 'T1' : candidate.provenanceTier
    return {
      publicSourceId,
      tier,
      originalTier: candidate.provenanceTier,
      canUndo: false,
      title: candidate.title.trim() || displayHost,
      displayHost,
      publicLocator: sanitizeExternalSourceUrl(candidate.url) ?? '',
      attribution: candidate.attribution.trim() || displayHost,
      ...(candidate.publisher ? { publisher: candidate.publisher } : {}),
      ...(candidate.license ? { license: candidate.license } : {}),
      ...(candidate.licenseUrl ? { licenseUrl: candidate.licenseUrl } : {}),
      rightsStatus: candidate.rightsStatus,
      ...(candidate.verifiedRightsProvenance && candidate.verifiedRightsProvenance !== 'noarchive'
        ? { rightsProvenance: candidate.verifiedRightsProvenance }
        : {}),
      verifiedContentType: candidate.verifiedContentType ?? 'text/html',
      verifiedExcerpt: withdrawn ? '' : (candidate.verifiedExcerpt ?? candidate.snippet ?? ''),
      ...(withdrawn ? { rightsWithdrawn: true as const } : {}),
      hasEntailmentVerifiedT0Block: false,
      promotedAt: null,
      intentRevision,
      revision: candidate.sourceRevision as number,
    }
  })
}

/**
 * Rebuilds the selectable source list after a discovery run: committed
 * candidates from this run plus previously accepted T0 sources. Non-T0
 * candidates from earlier runs are dropped, so an empty run (for example all
 * candidates suppressed) never leaves stale selectable sources behind.
 */
export function reconcileCommittedDiscoverySources(
  existing: readonly LiveFolderlessSourceProjection[],
  candidates: readonly LiveClientDiscoveryCandidate[],
  intentRevision: number,
): LiveFolderlessSourceProjection[] {
  const projected = projectDiscoveryCandidatesToLiveSources(candidates, intentRevision)
  const existingByPublicId = new Map(existing.map(source => [source.publicSourceId, source]))
  const merged: LiveFolderlessSourceProjection[] = []
  const seen = new Set<string>()
  for (const candidate of projected) {
    if (seen.has(candidate.publicSourceId)) continue
    seen.add(candidate.publicSourceId)
    const prior = existingByPublicId.get(candidate.publicSourceId)
    if (prior && prior.revision >= candidate.revision) {
      merged.push(prior)
    }
    else {
      merged.push(prior?.id ? { ...candidate, id: prior.id } : candidate)
    }
  }
  for (const prior of existing) {
    if (!seen.has(prior.publicSourceId) && prior.tier === 'T0') {
      merged.push(prior)
    }
  }
  return merged
}

/**
 * Authoritative workspace sources are selectable only when they carry a
 * committed revision and a server handle (`id` or opaque `publicSourceId`).
 */
export function isCommittedWorkspaceSource(raw: Record<string, unknown>): boolean {
  if (!isCommittedRevision(raw.revision)) return false
  return (typeof raw.id === 'string' && raw.id.trim().length > 0) || isOpaqueCandidateId(raw.publicSourceId)
}

export function projectLiveWorkspaceToUi(
  sources: readonly LiveFolderlessSourceProjection[],
  intent: VoidIntentState,
  options: {
    allowLabelledT2Teaching?: boolean
    allowVerifiedT0Blocks?: boolean
    assessmentPaused?: boolean
    t2OrientationBlock?: LiveClientT2OrientationBlock | null
  } = {},
): {
  uiSources: LessonSourceItem[]
  blocks: LessonTeachingBlock[]
  withdrawnSources: LiveFolderlessSourceProjection[]
  excerptsRedacted: boolean
  exploratoryBridge: T2TeachingBlock | null
  practice: ExploratoryPracticeModel
  recovery: RecoveryContentModel
} {
  const withdrawnSources: LiveFolderlessSourceProjection[] = []
  const activeSources: LiveFolderlessSourceProjection[] = []

  for (const source of sources) {
    if (source.rightsWithdrawn || source.rightsStatus === 'prohibited') {
      withdrawnSources.push(source)
    }
    else {
      activeSources.push(source)
    }
  }

  const excerptsRedacted = activeSources.some(source => source.excerptRedactedForAssessment === true)
  const allowVerifiedT0Blocks = options.allowVerifiedT0Blocks === true

  let t0Ordinal = 0
  let t1Ordinal = 0
  const baseT0Count = activeSources.filter(source => source.tier === 'T0').length

  const uiSources: LessonSourceItem[] = activeSources.map((source) => {
    const publicId = ensureOpaqueCandidateId(source.publicSourceId, source.publicLocator, source.title)
    const safeUrl = sanitizeExternalSourceUrl(source.publicLocator) ?? ''
    const host = source.displayHost.trim() || extractDisplayHost(safeUrl)
    const shortTitle = truncateShortTitle(source.title, source.publisher || host)
    const licenseSuffix = source.license ? ` · ${source.license}` : ''

    if (source.tier === 'T0') {
      t0Ordinal += 1
      const statusNote = source.hasEntailmentVerifiedT0Block && allowVerifiedT0Blocks
        ? `Accepted study source${licenseSuffix} · counts toward checks`
        : `${host || shortTitle} · accepted study source · verifying passage`
      return {
        id: publicId,
        tier: 'T0',
        citationLabel: `[${t0Ordinal}]`,
        title: source.title,
        shortTitle,
        displayHost: host,
        url: safeUrl,
        ...(source.license ? { license: source.license } : {}),
        statusNote,
        canUndo: source.canUndo,
        hasEntailmentVerifiedT0Block: source.hasEntailmentVerifiedT0Block && allowVerifiedT0Blocks,
        excerptRedacted: source.excerptRedactedForAssessment === true,
      }
    }

    t1Ordinal += 1
    return {
      id: publicId,
      tier: 'T1',
      citationLabel: `[Web ${t1Ordinal}]`,
      promotedCitationLabel: `[${baseT0Count + t1Ordinal}]`,
      title: source.title,
      shortTitle,
      displayHost: host,
      url: safeUrl,
      ...(source.license ? { license: source.license } : {}),
      statusNote: `${host || shortTitle} · web candidate, not yet accepted`,
      promotedStatusNote: `${host || shortTitle} · accepted study source`,
      canUndo: false,
      hasEntailmentVerifiedT0Block: false,
      excerptRedacted: source.excerptRedactedForAssessment === true,
    }
  })

  const blocks: LessonTeachingBlock[] = activeSources.map((source): T0TeachingBlock | T1TeachingBlock => {
    const publicId = ensureOpaqueCandidateId(source.publicSourceId, source.publicLocator, source.title)
    const passage = source.excerptRedactedForAssessment ? '' : source.verifiedExcerpt.trim()
    const attributionText = source.attribution.trim() || source.publisher?.trim() || source.displayHost.trim() || 'this study source'

    // ADR-0009: Only project an authoritative T0 block when the server confirms
    // both T0 acceptance AND `hasEntailmentVerifiedT0Block === true`.
    if (source.tier === 'T0' && source.hasEntailmentVerifiedT0Block && allowVerifiedT0Blocks) {
      return {
        id: `block-t0-${publicId}`,
        tier: 'T0',
        sourceId: publicId,
        heading: source.title,
        bodyBeforeCitation: `Grounded in your accepted study source (${attributionText}). Review the verified passage below to anchor checks in this`,
        citedAnchorWord: 'source.',
        passage: passage || 'Verified study passage attached to this accepted source.',
        verifiedLabel: 'Verified passage',
      }
    }

    return {
      id: `block-t1-${publicId}`,
      tier: 'T1',
      sourceId: publicId,
      heading: source.title,
      bodyBeforeCitation: source.tier === 'T0'
        ? `Accepted from ${attributionText}. This fetched excerpt stays unverified for mastery until server-verified evidence loads from your`
        : `Fetched from ${attributionText}. Review this excerpt before accepting it into your study`,
      citedAnchorWord: 'sources.',
      passage: passage || 'Fetched excerpt available in this source.',
      fetchedLabel: 'Fetched web excerpt (not yet accepted)',
      acceptedLabel: 'Accepted study source · verifying passage',
      inlineAcceptCopy: 'Add this page to your study sources for source-checked practice (also in Inspect sources above).',
    }
  })

  // ADR-0009: T2 teaching renders only the server's validated, topic-specific
  // orientation block, and is fully suppressed when the server disallows T2,
  // returns no block, or an assessment is open.
  const orientation = options.allowLabelledT2Teaching !== false
    && options.assessmentPaused !== true
    && !excerptsRedacted
    ? normalizeT2OrientationBlock(options.t2OrientationBlock)
    : null

  const topicLabel = orientation?.topicLabel || intent.title.trim()
  const orientationLabel = 'Not source-checked · model bridge'

  const exploratoryBridge: T2TeachingBlock | null = orientation
    ? {
        ...DEFAULT_EMPTY_KB_EXPLORATORY_BRIDGE,
        id: 'live-exploratory-bridge',
        useKind: orientation.useKind,
        label: orientationLabel,
        heading: topicLabel
          ? `Exploratory overview: ${topicLabel}`
          : DEFAULT_EMPTY_KB_EXPLORATORY_BRIDGE.heading,
        paragraphs: [orientation.explanation, orientation.exampleOrAnalogy],
        footerLeft: orientation.boundaryNote || DEFAULT_EMPTY_KB_EXPLORATORY_BRIDGE.footerLeft,
      }
    : null

  if (orientation) {
    blocks.push({
      id: 'block-t2-exploratory-bridge',
      tier: 'T2',
      useKind: orientation.useKind,
      label: orientationLabel,
      boundaryNote: orientation.boundaryNote || 'Exploratory orientation · never awards mastery',
      paragraphs: [orientation.explanation, orientation.exampleOrAnalogy],
    })
  }

  const practice: ExploratoryPracticeModel = {
    ...DEFAULT_EMPTY_KB_PRACTICE,
    prompt: intent.focus.trim()
      ? `In your own words, explain your current answer to: ${intent.focus.trim()}`
      : intent.title.trim()
        ? `Summarize the core idea of ${intent.title.trim()} in your own words.`
        : DEFAULT_EMPTY_KB_PRACTICE.prompt,
  }

  const recovery: RecoveryContentModel = {
    removedSourceName: withdrawnSources[0]?.title ?? DEFAULT_EMPTY_KB_RECOVERY.removedSourceName,
  }

  return {
    uiSources,
    blocks,
    withdrawnSources,
    excerptsRedacted,
    exploratoryBridge,
    practice,
    recovery,
  }
}

const ALLOWED_UPLOAD_MIME_TYPES = new Set([
  'application/pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'text/plain',
  'text/markdown',
  'text/csv',
  'text/html',
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
])

const EXTENSION_TO_CANONICAL_MIME: Readonly<Record<string, string>> = Object.freeze({
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  txt: 'text/plain',
  md: 'text/markdown',
  csv: 'text/csv',
  html: 'text/html',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
})

const NON_CANONICAL_MIME_ALIASES: Readonly<Record<string, string>> = Object.freeze({
  'text/x-markdown': 'text/markdown',
  'application/x-markdown': 'text/markdown',
  'image/jpg': 'image/jpeg',
})

export const EMPTY_KB_UPLOAD_ACCEPT = [
  'application/pdf', '.pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document', '.docx',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', '.xlsx',
  'text/plain', '.txt',
  'text/markdown', '.md',
  'text/csv', '.csv',
  'text/html', '.html',
  'image/png', '.png',
  'image/jpeg', '.jpg', '.jpeg',
  'image/webp', '.webp',
  'image/gif', '.gif',
].join(',')

export const EMPTY_KB_MAX_UPLOAD_BYTES = 52_428_800

export function resolveCanonicalEmptyKbUploadMimeType(file: Pick<File, 'name' | 'type'>): string | null {
  const dotIndex = file.name.lastIndexOf('.')
  const ext = dotIndex > 0 ? file.name.slice(dotIndex + 1).trim().toLowerCase() : ''
  const mimeFromExt = ext ? EXTENSION_TO_CANONICAL_MIME[ext] : undefined
  if (mimeFromExt) {
    return mimeFromExt
  }
  const rawMime = (file.type ?? '').split(';')[0]?.trim().toLowerCase() ?? ''
  if (rawMime && ALLOWED_UPLOAD_MIME_TYPES.has(rawMime)) {
    return rawMime
  }
  if (rawMime && NON_CANONICAL_MIME_ALIASES[rawMime]) {
    return NON_CANONICAL_MIME_ALIASES[rawMime]
  }
  return null
}

export function validateEmptyKbUploadFile(
  file: File,
): { ok: true, contentType: string } | { ok: false, message: string } {
  const contentType = resolveCanonicalEmptyKbUploadMimeType(file)
  if (!contentType) {
    return { ok: false, message: 'Unsupported file type. Upload a PDF, document, text note, or image.' }
  }
  if (file.size > EMPTY_KB_MAX_UPLOAD_BYTES) {
    return { ok: false, message: 'File exceeds the 50 MB upload limit.' }
  }
  return { ok: true, contentType }
}
