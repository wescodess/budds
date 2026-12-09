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

const OPAQUE_CANDIDATE_ID_PATTERN = /^cand:[a-f0-9]{16}$/u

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
  | 'discovery_unavailable'
  | 'discovery_exhausted'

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
}

export type LiveClientDiscoveryResult = {
  ok: boolean
  enabled: boolean
  policyVersion: string
  coverageMet: boolean
  coverageThreshold: number
  verifiedCoverageCount: number
  candidates: LiveClientDiscoveryCandidate[]
  allowLabelledT2Teaching: boolean
  t2FallbackNotice: {
    tier?: 'T2'
    label?: string
    reason: LiveClientDiscoveryReason
  } | null
  reason?: LiveClientDiscoveryReason
}

export type LiveDiscoveryLaneStep =
  | 'idle'
  | 'shared_packs'
  | 'open_oer'
  | 'citations'
  | 'web_search'
  | 'completed'
  | 'exhausted'
  | 'timeout'

export type ClassifiedDiscoveryOutcome = {
  nextStage: 'lesson' | 'not-measurable' | 'recovery'
  recoveryScenario: RecoveryScenario | null
  laneStep: LiveDiscoveryLaneStep
  allowLabelledT2Teaching: boolean
  assessmentPaused: boolean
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

export function buildLiveDiscoveryLanes(
  step: LiveDiscoveryLaneStep,
  verifiedCount = 0,
): DiscoveryLaneState[] {
  switch (step) {
    case 'idle':
    case 'shared_packs':
      return [
        { id: 'shared_packs', label: '1. Shared packs', status: 'active', detail: 'Checking shared packs…', searchingDetail: 'Checking shared packs…' },
        { id: 'open_oer', label: '2. Open OER', status: 'pending', detail: 'Next if needed' },
        { id: 'citations', label: '3. Citations', status: 'pending', detail: 'Next if needed' },
        { id: 'web_search', label: '4. Web search', status: 'held_back', detail: 'Held back' },
      ]
    case 'open_oer':
      return [
        { id: 'shared_packs', label: '1. Shared packs', status: 'completed', detail: 'Checked' },
        { id: 'open_oer', label: '2. Open OER', status: 'active', detail: 'Checking open libraries…', searchingDetail: 'Checking open libraries…' },
        { id: 'citations', label: '3. Citations', status: 'pending', detail: 'Next if needed' },
        { id: 'web_search', label: '4. Web search', status: 'held_back', detail: 'Held back' },
      ]
    case 'citations':
      return [
        { id: 'shared_packs', label: '1. Shared packs', status: 'completed', detail: 'Checked' },
        { id: 'open_oer', label: '2. Open OER', status: 'completed', detail: 'Checked' },
        { id: 'citations', label: '3. Citations', status: 'active', detail: 'Following citations…', searchingDetail: 'Following citations…' },
        { id: 'web_search', label: '4. Web search', status: 'held_back', detail: 'Held back' },
      ]
    case 'web_search':
      return [
        { id: 'shared_packs', label: '1. Shared packs', status: 'completed', detail: 'Checked' },
        { id: 'open_oer', label: '2. Open OER', status: 'completed', detail: 'Checked' },
        { id: 'citations', label: '3. Citations', status: 'completed', detail: 'Checked' },
        { id: 'web_search', label: '4. Web search', status: 'active', detail: 'Budgeted check…', searchingDetail: 'Checking public sources…' },
      ]
    case 'completed': {
      const summary = verifiedCount === 1 ? '1 source ready' : `${verifiedCount} sources ready`
      return [
        { id: 'shared_packs', label: '1. Shared packs', status: 'completed', detail: 'Checked' },
        { id: 'open_oer', label: '2. Open OER', status: 'completed', detail: verifiedCount > 0 ? summary : '0 matches' },
        { id: 'citations', label: '3. Citations', status: 'completed', detail: 'Checked' },
        { id: 'web_search', label: '4. Web search', status: 'completed', detail: verifiedCount > 0 ? 'Within budget' : '0 matches' },
      ]
    }
    case 'exhausted':
      return [
        { id: 'shared_packs', label: '1. Shared packs', status: 'completed', detail: 'Checked' },
        { id: 'open_oer', label: '2. Open OER', status: 'completed', detail: 'Checked' },
        { id: 'citations', label: '3. Citations', status: 'completed', detail: 'Checked' },
        { id: 'web_search', label: '4. Web search', status: 'exhausted', detail: 'Budget reached' },
      ]
    case 'timeout':
      return [
        { id: 'shared_packs', label: '1. Shared packs', status: 'completed', detail: 'Checked' },
        { id: 'open_oer', label: '2. Open OER', status: 'error', detail: 'Timed out' },
        { id: 'citations', label: '3. Citations', status: 'skipped', detail: 'Paused' },
        { id: 'web_search', label: '4. Web search', status: 'held_back', detail: 'Held back' },
      ]
  }
}

export function classifyDiscoveryOutcome(
  result: LiveClientDiscoveryResult | null,
  error?: unknown,
): ClassifiedDiscoveryOutcome {
  if (error) {
    const rawMessage = error instanceof Error ? error.message.toLowerCase() : ''
    if (rawMessage.includes('assessment') || rawMessage.includes('test_open')) {
      return {
        nextStage: 'not-measurable',
        recoveryScenario: null,
        laneStep: 'completed',
        allowLabelledT2Teaching: false,
        assessmentPaused: true,
      }
    }
    if (rawMessage.includes('rights') || rawMessage.includes('prohibited') || rawMessage.includes('withdrawn')) {
      return {
        nextStage: 'recovery',
        recoveryScenario: 'rights',
        laneStep: 'exhausted',
        allowLabelledT2Teaching: true,
        assessmentPaused: false,
      }
    }
    if (rawMessage.includes('budget') || rawMessage.includes('exhausted') || rawMessage.includes('cap')) {
      return {
        nextStage: 'recovery',
        recoveryScenario: 'budget',
        laneStep: 'exhausted',
        allowLabelledT2Teaching: true,
        assessmentPaused: false,
      }
    }
    return {
      nextStage: 'recovery',
      recoveryScenario: 'timeout',
      laneStep: 'timeout',
      allowLabelledT2Teaching: true,
      assessmentPaused: false,
    }
  }

  if (!result) {
    return {
      nextStage: 'recovery',
      recoveryScenario: 'timeout',
      laneStep: 'timeout',
      allowLabelledT2Teaching: true,
      assessmentPaused: false,
    }
  }

  if (result.reason === 'assessment_help_denied') {
    return {
      nextStage: 'not-measurable',
      recoveryScenario: null,
      laneStep: 'completed',
      allowLabelledT2Teaching: false,
      assessmentPaused: true,
    }
  }

  if (!result.enabled || result.reason === 'phase_g_disabled') {
    return {
      nextStage: 'recovery',
      recoveryScenario: 'budget',
      laneStep: 'exhausted',
      allowLabelledT2Teaching: result.allowLabelledT2Teaching,
      assessmentPaused: false,
    }
  }

  const activeCandidates = result.candidates.filter(candidate => candidate.rightsStatus !== 'prohibited')
  const hasProhibitedCandidate = result.candidates.some(candidate => candidate.rightsStatus === 'prohibited')

  if (result.ok && activeCandidates.length > 0) {
    return {
      nextStage: 'lesson',
      recoveryScenario: null,
      laneStep: 'completed',
      allowLabelledT2Teaching: result.allowLabelledT2Teaching,
      assessmentPaused: false,
    }
  }

  if (hasProhibitedCandidate && activeCandidates.length === 0) {
    return {
      nextStage: 'recovery',
      recoveryScenario: 'rights',
      laneStep: 'exhausted',
      allowLabelledT2Teaching: result.allowLabelledT2Teaching,
      assessmentPaused: false,
    }
  }

  const effectiveReason = result.reason ?? result.t2FallbackNotice?.reason
  if (effectiveReason === 'discovery_exhausted') {
    return {
      nextStage: 'recovery',
      recoveryScenario: 'budget',
      laneStep: 'exhausted',
      allowLabelledT2Teaching: result.allowLabelledT2Teaching,
      assessmentPaused: false,
    }
  }

  if (effectiveReason === 'discovery_unavailable' || !result.ok) {
    return {
      nextStage: 'recovery',
      recoveryScenario: 'timeout',
      laneStep: 'timeout',
      allowLabelledT2Teaching: result.allowLabelledT2Teaching,
      assessmentPaused: false,
    }
  }

  return {
    nextStage: 'not-measurable',
    recoveryScenario: null,
    laneStep: 'completed',
    allowLabelledT2Teaching: result.allowLabelledT2Teaching,
    assessmentPaused: false,
  }
}

export function projectDiscoveryCandidatesToLiveSources(
  candidates: readonly LiveClientDiscoveryCandidate[],
  intentRevision: number,
): LiveFolderlessSourceProjection[] {
  return candidates.map((candidate) => {
    const publicSourceId = ensureOpaqueCandidateId(candidate.id, candidate.url, candidate.title)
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
      revision: 1,
    }
  })
}

export function projectLiveWorkspaceToUi(
  sources: readonly LiveFolderlessSourceProjection[],
  intent: VoidIntentState,
  options: {
    allowLabelledT2Teaching?: boolean
    allowVerifiedT0Blocks?: boolean
    assessmentPaused?: boolean
  } = {},
): {
  uiSources: LessonSourceItem[]
  blocks: LessonTeachingBlock[]
  withdrawnSources: LiveFolderlessSourceProjection[]
  excerptsRedacted: boolean
  exploratoryBridge: T2TeachingBlock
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

  const topicLabel = intent.title.trim() || 'this topic'
  const focusClause = intent.focus.trim()
    ? ` Focusing on: ${intent.focus.trim()}.`
    : ''

  const exploratoryBridge: T2TeachingBlock = {
    ...DEFAULT_EMPTY_KB_EXPLORATORY_BRIDGE,
    heading: intent.title.trim()
      ? `Exploratory overview: ${intent.title.trim()}`
      : DEFAULT_EMPTY_KB_EXPLORATORY_BRIDGE.heading,
    paragraphs: [
      `While Budds checks open libraries for ${topicLabel}, this unverified overview helps orient you around your stated Void intent.${focusClause}`,
      'Model bridges never count as source-checked evidence or award mastery. Accept a verified source or upload your own file to unlock grounded checks.',
    ],
  }

  if (options.allowLabelledT2Teaching !== false && !options.assessmentPaused) {
    blocks.push({
      id: 'block-t2-exploratory-bridge',
      tier: 'T2',
      useKind: 'prerequisite_bridge',
      label: 'Not source-checked · model bridge',
      boundaryNote: 'Exploratory orientation · never awards mastery',
      paragraphs: [
        `Orientation for ${topicLabel} (${intent.familiarity}).${focusClause} Use this bridge only to frame questions while accepting study sources.`,
      ],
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
