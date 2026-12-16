import { z } from 'zod'
import {
  AUDIO_MILESTONE_LECTURE_LIMITS,
  LEARN_M4_MULTIMODAL_CONTRACT_VERSION,
  MAINTENANCE_DRILL_LIMITS,
  MULTIMODAL_PROVENANCE_LABELS,
  MULTIMODAL_WITHDRAWN_SUPPRESSED_TITLES,
  MULTIMODAL_WITHDRAWN_SUPPRESSION_NOTICES,
  ORAL_TEACH_BACK_LIMITS,
  assertMultimodalStandard20Clean,
  computeMaintenanceDrillNextReview,
  countWithdrawnSourceDependencies,
  detectMultimodalForbiddenDisclosureKeys,
  evaluateAudioMilestoneQuota,
  isConceptEligibleForMaintenanceDrill,
  isMasteryRungEligibleForMaintenanceDrill,
  isSafeMicroLabText,
  isValidMicroLabHttpsUrl,
  microLabSourceDependencySchema,
  normalizeCanonicalSourceUrl,
  projectPublicActiveViewingLesson,
  projectPublicMaintenanceDrillCard,
  projectPublicMilestoneLecture,
  projectPublicOralTeachBackFeedback,
  projectPublicOralTeachBackPrompt,
  selectMaintenanceDrillQueue,
  validateActiveViewingTransition,
  type AudioLectureTranscriptSegment,
  type AudioMilestoneQuotaInput,
  type AudioMilestoneQuotaResult,
  type AudioMilestoneSpeakerRole,
  type MaintenanceDrillEligibleRung,
  type MaintenanceDrillExclusion,
  type MaintenanceDrillSm2Result,
  type MicroLabSourceDependency,
  type MultimodalAvailability,
  type MultimodalProvenanceTier,
  type PublicActiveViewingLesson,
  type PublicMaintenanceDrillCard,
  type PublicMilestoneLecture,
  type PublicOralTeachBackFeedback,
  type PublicOralTeachBackPrompt,
} from '#shared/learn-m4-multimodal-voids'
import { LearnInputValidationError } from '#shared/learn-v2-errors'

export const MULTIMODAL_STUDIO_MODES = Object.freeze([
  'audio',
  'slides',
  'drill',
] as const)
export type MultimodalStudioMode = typeof MULTIMODAL_STUDIO_MODES[number]

export const MULTIMODAL_PLAYBACK_RATES = Object.freeze([
  0.75,
  1,
  1.25,
  1.5,
  1.75,
] as const)
export type MultimodalPlaybackRate = typeof MULTIMODAL_PLAYBACK_RATES[number]

export const MULTIMODAL_SM2_RATING_IDS = Object.freeze([
  'again',
  'good',
  'easy',
] as const)
export type MultimodalSm2RatingId = typeof MULTIMODAL_SM2_RATING_IDS[number]

export const MULTIMODAL_UNGRADED_LABEL = 'Ungraded · does not affect mastery' as const
export const MULTIMODAL_FOOTER_NOTE = 'Ungraded study studio · Does not award mastery or alter Phase E assessment grades.' as const
export const MULTIMODAL_DEFAULT_SUBJECT_TITLE = 'Study studio' as const
export const MULTIMODAL_DEFAULT_MILESTONE_TITLE = 'Multimodal Studio' as const
export const MULTIMODAL_DRILL_SUPPRESSED_TITLE = 'Maintenance drill unavailable' as const

export const MULTIMODAL_WITHDRAWN_META_COPY = Object.freeze({
  audio: 'Fail-closed canonical rights withdrawal · Zero source-derived audio, summary, or transcript content retained in view.',
  slides: 'Fail-closed canonical rights withdrawal · Zero source-derived slides, diagrams, speaker notes, or citations retained in view.',
  drill: 'Fail-closed canonical rights withdrawal · Zero source-derived prompt, explanation, or citation content retained in view.',
} as const)

export type MultimodalStudioLifecycle =
  | 'disabled'
  | 'suppressed'
  | 'empty'
  | 'unavailable'
  | 'pending_access'
  | 'ready'

export type MultimodalUnavailableReason =
  | 'disclosure_rejected'
  | 'invalid_envelope'

export interface MultimodalProvenanceBadgeMeta {
  readonly tier: MultimodalProvenanceTier
  readonly shortLabel: string
  readonly dotClass: string
  readonly note: string
}

export const MULTIMODAL_PROVENANCE_BADGE_META: Readonly<Record<MultimodalProvenanceTier, MultimodalProvenanceBadgeMeta>> = Object.freeze({
  T0: Object.freeze({
    tier: 'T0',
    shortLabel: 'T0 · Source-checked',
    dotClass: 'bg-green-700 dark:bg-green-400',
    note: 'Grounded in pinned T0 study materials from your subject library.',
  }),
  T1: Object.freeze({
    tier: 'T1',
    shortLabel: 'T1 · Attributed web',
    dotClass: 'bg-[var(--learn-attention)]',
    note: 'Attributed external web references (not yet promoted to T0).',
  }),
  T2: Object.freeze({
    tier: 'T2',
    shortLabel: 'T2 · Not source-checked',
    dotClass: 'bg-muted-foreground',
    note: 'Built-in study synthesis (not source-checked). Compare against your pinned folder materials.',
  }),
})

export interface MultimodalAudioChapterInput {
  readonly id: string
  readonly title: string
  readonly startSeconds: number
  readonly endSeconds: number
}

export interface MultimodalAudioChapter {
  readonly id: string
  readonly index: number
  readonly title: string
  readonly startSeconds: number
  readonly endSeconds: number
}

export interface MultimodalSlideDiagramItem {
  readonly id: string
  readonly label: string
  readonly value: string
  readonly detail?: string
  readonly emphasis?: 'primary' | 'secondary' | 'neutral'
}

export interface MultimodalSlideItem {
  readonly slideId: string
  readonly shortTitle: string
  readonly title: string
  readonly focalHeading: string
  readonly focalExpression?: string
  readonly diagramItems: readonly MultimodalSlideDiagramItem[]
  readonly takeaways: readonly string[]
  readonly speakerNotes: string
  readonly fallbackText: string
  readonly citedSourceUrls?: readonly string[]
}

export interface MultimodalSlideGuideEnvelope {
  readonly contractVersion: typeof LEARN_M4_MULTIMODAL_CONTRACT_VERSION
  readonly guideId: string
  readonly title: string
  readonly summary: string
  readonly provenanceTier: MultimodalProvenanceTier
  readonly provenanceLabel?: string
  readonly rightsDependent: boolean
  readonly sourceDependencies: readonly MicroLabSourceDependency[]
  readonly awardsMastery: false
  readonly slides: readonly MultimodalSlideItem[]
}

export interface PublicMultimodalSlideGuide {
  readonly contractVersion: typeof LEARN_M4_MULTIMODAL_CONTRACT_VERSION
  readonly guideId: string
  readonly title: string
  readonly summary: string | null
  readonly provenanceTier: MultimodalProvenanceTier
  readonly provenanceLabel: string
  readonly rightsDependent: boolean
  readonly awardsMastery: false
  readonly availability: MultimodalAvailability
  readonly withdrawnSourceCount: number
  readonly suppressionNotice: string | null
  readonly sourceDependencies: readonly MicroLabSourceDependency[]
  readonly slides: readonly MultimodalSlideItem[]
}

export interface MultimodalDrillCardInputRecord {
  readonly card: unknown
  readonly conceptLabel?: string
  readonly explanation?: string
}

export interface MultimodalDrillDeckItem {
  readonly card: PublicMaintenanceDrillCard
  readonly conceptLabel: string
  readonly explanation: string | null
}

export interface PublicMultimodalDrillDeck {
  readonly contractVersion: typeof LEARN_M4_MULTIMODAL_CONTRACT_VERSION
  readonly awardsMastery: false
  readonly evaluatedAtMs: number
  readonly totalEstimatedSeconds: number
  readonly cards: readonly MultimodalDrillDeckItem[]
  readonly excludedCount: number
  readonly excludedReasons: readonly MaintenanceDrillExclusion[]
  readonly withdrawnExcludedCount: number
  readonly ineligibleRungExcludedCount: number
}

export interface MultimodalSm2RatingOption {
  readonly id: MultimodalSm2RatingId
  readonly label: string
  readonly quality: 1 | 4 | 5
  readonly nextIntervalDays: number
  readonly subtitle: string
  readonly preview: MaintenanceDrillSm2Result
}

export interface MultimodalDrillRatedEvent {
  readonly cardId: string
  readonly conceptId: string
  readonly conceptLabel: string
  readonly masteryRung: MaintenanceDrillEligibleRung
  readonly rating: MultimodalSm2RatingId
  readonly result: MaintenanceDrillSm2Result
  readonly summaryNote: string
}

export interface MultimodalAudioQuotaView {
  readonly status: 'pending_access' | 'allowed' | 'quota_exceeded'
  readonly canPlayAudio: boolean
  readonly quotaExceeded: boolean
  readonly pillText: string
  readonly dotClass: string
  readonly ctaLabel: string
  readonly bannerTone: 'attention' | null
  readonly bannerTitle: string | null
  readonly bannerCopy: string | null
  readonly result: AudioMilestoneQuotaResult | null
}

export interface MultimodalAudioMediaAdapter {
  readonly play: () => Promise<void> | void
  readonly pause: () => void
  readonly load: () => void
  readonly setSrc: (src: string | null) => void
  readonly getSrc: () => string | null
  readonly setCurrentTime: (seconds: number) => void
  readonly getCurrentTime: () => number
  readonly setPlaybackRate: (rate: number) => void
  readonly getPlaybackRate: () => number
}

export interface SafeProjectionResult<T> {
  readonly status: 'empty' | 'suppressed' | 'ready' | 'rejected'
  readonly data: T | null
  readonly withdrawnSourceCount: number
  readonly suppressionTitle: string | null
  readonly suppressionNotice: string | null
  readonly unavailableReason: MultimodalUnavailableReason | null
  readonly message: string | null
}

const STABLE_ID_RE = /^[a-z0-9][a-z0-9._:-]{0,63}$/u
const PROVENANCE_TIER_SET: ReadonlySet<string> = new Set<MultimodalProvenanceTier>(['T0', 'T1', 'T2'])

const PUBLIC_LECTURE_ALLOWED_KEYS: ReadonlySet<string> = new Set([
  'contractVersion',
  'mode',
  'lectureId',
  'subjectId',
  'milestoneId',
  'title',
  'summary',
  'conceptIds',
  'provenanceTier',
  'provenanceLabel',
  'rightsDependent',
  'targetDurationMinutes',
  'hostFormat',
  'awardsMastery',
  'availability',
  'withdrawnSourceCount',
  'suppressionNotice',
  'audioUrl',
  'sourceDependencies',
  'transcriptSegments',
  'accessibleTranscriptText',
])

const PUBLIC_ACTIVE_VIEWING_ALLOWED_KEYS: ReadonlySet<string> = new Set([
  'contractVersion',
  'mode',
  'lessonId',
  'title',
  'conceptIds',
  'durationSeconds',
  'videoUrl',
  'captionTrack',
  'accessibleTranscript',
  'preWatchPredictionPrompt',
  'takeawaysPrompt',
  'uncertaintyPrompt',
  'freshTransferPrompt',
  'textOnlyFallbackSummary',
  'provenanceTier',
  'provenanceLabel',
  'rightsDependent',
  'awardsMastery',
  'availability',
  'withdrawnSourceCount',
  'suppressionNotice',
  'sourceDependencies',
])

const PUBLIC_ORAL_PROMPT_ALLOWED_KEYS: ReadonlySet<string> = new Set([
  'contractVersion',
  'mode',
  'protocolCode',
  'promptId',
  'conceptId',
  'title',
  'prompt',
  'targetDurationSeconds',
  'supportsTranscriptFallback',
  'awardsMastery',
  'provenanceTier',
  'provenanceLabel',
  'rightsDependent',
  'availability',
  'withdrawnSourceCount',
  'suppressionNotice',
  'sourceDependencies',
])

const PUBLIC_ORAL_FEEDBACK_ALLOWED_KEYS: ReadonlySet<string> = new Set([
  'contractVersion',
  'mode',
  'protocolCode',
  'feedbackId',
  'promptId',
  'conceptId',
  'intelligibilityBand',
  'organizationBand',
  'conceptCoverageNotes',
  'followUpPrompt',
  'transcriptExcerpt',
  'awardsMastery',
  'provenanceTier',
  'provenanceLabel',
  'rightsDependent',
  'availability',
  'withdrawnSourceCount',
  'suppressionNotice',
  'sourceDependencies',
])

const PUBLIC_SLIDE_GUIDE_ALLOWED_KEYS: ReadonlySet<string> = new Set([
  'contractVersion',
  'guideId',
  'title',
  'summary',
  'provenanceTier',
  'provenanceLabel',
  'rightsDependent',
  'awardsMastery',
  'availability',
  'withdrawnSourceCount',
  'suppressionNotice',
  'sourceDependencies',
  'slides',
])

const SM2_RATING_META: ReadonlyArray<{
  readonly id: MultimodalSm2RatingId
  readonly label: string
  readonly quality: 1 | 4 | 5
}> = Object.freeze([
  { id: 'again', label: 'Again', quality: 1 },
  { id: 'good', label: 'Good', quality: 4 },
  { id: 'easy', label: 'Easy', quality: 5 },
])

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function normalizeZero(value: number): number {
  return Object.is(value, -0) ? 0 : value
}

function safeTextSchema(min: number, max: number) {
  return z
    .string()
    .refine(isSafeMicroLabText, 'Text contains prohibited control, format, HTML, unsafe URI, or executable JavaScript constructs')
    .refine(value => value === value.trim(), 'Text must not have leading or trailing whitespace')
    .refine(value => value.length >= min, `Text must contain at least ${min} characters`)
    .refine(value => value.length <= max, `Text must not exceed ${max} characters`)
}

const stableIdSchema = z
  .string()
  .regex(STABLE_ID_RE, 'Identifier must match lowercase stable ID format')
  .refine(isSafeMicroLabText, 'Identifier contains prohibited content')

const httpsUrlSchema = z
  .string()
  .refine(isValidMicroLabHttpsUrl, 'URL must be a valid public HTTPS URL without credentials, fragments, or loopback/private hosts')

const slideDiagramItemSchema = z.object({
  id: stableIdSchema,
  label: safeTextSchema(1, 100),
  value: safeTextSchema(1, 120),
  detail: safeTextSchema(1, 220).optional(),
  emphasis: z.enum(['primary', 'secondary', 'neutral']).optional(),
}).strict()

const slideItemSchema = z.object({
  slideId: stableIdSchema,
  shortTitle: safeTextSchema(2, 80),
  title: safeTextSchema(3, 180),
  focalHeading: safeTextSchema(2, 160),
  focalExpression: safeTextSchema(2, 240).optional(),
  diagramItems: z.array(slideDiagramItemSchema).min(1).max(6),
  takeaways: z.array(safeTextSchema(4, 320)).min(1).max(6),
  speakerNotes: safeTextSchema(8, 1_500),
  fallbackText: safeTextSchema(8, 1_500),
  citedSourceUrls: z.array(httpsUrlSchema).max(4).optional(),
}).strict()

export const multimodalSlideGuideEnvelopeSchema = z.object({
  contractVersion: z.literal(LEARN_M4_MULTIMODAL_CONTRACT_VERSION),
  guideId: stableIdSchema,
  title: safeTextSchema(3, 180),
  summary: safeTextSchema(8, 500),
  provenanceTier: z.enum(['T0', 'T1', 'T2']),
  provenanceLabel: safeTextSchema(4, 120).optional(),
  rightsDependent: z.boolean(),
  sourceDependencies: z.array(microLabSourceDependencySchema).max(16),
  awardsMastery: z.literal(false),
  slides: z.array(slideItemSchema).min(1).max(24),
}).strict().superRefine((guide, ctx) => {
  const expectedLabel = MULTIMODAL_PROVENANCE_LABELS[guide.provenanceTier]
  if (guide.provenanceLabel !== undefined && guide.provenanceLabel !== expectedLabel) {
    ctx.addIssue({
      code: 'custom',
      path: ['provenanceLabel'],
      message: `provenanceLabel for ${guide.provenanceTier} must be "${expectedLabel}"`,
    })
  }
  if ((guide.provenanceTier === 'T0' || guide.provenanceTier === 'T1') && !guide.rightsDependent) {
    ctx.addIssue({
      code: 'custom',
      path: ['rightsDependent'],
      message: `${guide.provenanceTier} slide guides must declare rightsDependent: true`,
    })
  }
  if (guide.rightsDependent && guide.sourceDependencies.length === 0) {
    ctx.addIssue({
      code: 'custom',
      path: ['sourceDependencies'],
      message: 'rightsDependent slide guides must declare at least one sourceDependency',
    })
  }
  if (!guide.rightsDependent && guide.sourceDependencies.length > 0) {
    ctx.addIssue({
      code: 'custom',
      path: ['rightsDependent'],
      message: 'Slide guides with sourceDependencies must declare rightsDependent: true',
    })
  }

  const declaredUrls = new Set(
    guide.sourceDependencies.map(dep => normalizeCanonicalSourceUrl(dep.canonicalUrl)),
  )
  const seenSlideIds = new Set<string>()
  for (let i = 0; i < guide.slides.length; i++) {
    const slide = guide.slides[i]!
    if (seenSlideIds.has(slide.slideId)) {
      ctx.addIssue({
        code: 'custom',
        path: ['slides', i, 'slideId'],
        message: `Duplicate slideId "${slide.slideId}"`,
      })
    }
    seenSlideIds.add(slide.slideId)
    if (slide.citedSourceUrls) {
      for (let j = 0; j < slide.citedSourceUrls.length; j++) {
        const normalized = normalizeCanonicalSourceUrl(slide.citedSourceUrls[j]!)
        if (!declaredUrls.has(normalized)) {
          ctx.addIssue({
            code: 'custom',
            path: ['slides', i, 'citedSourceUrls', j],
            message: 'Cited slide source URL must be declared in sourceDependencies',
          })
        }
      }
    }
  }
})

const audioChapterInputSchema = z.object({
  id: stableIdSchema,
  title: safeTextSchema(2, 120),
  startSeconds: z.number().int().min(0).max(AUDIO_MILESTONE_LECTURE_LIMITS.maxDurationMinutes * 60),
  endSeconds: z.number().int().min(1).max(AUDIO_MILESTONE_LECTURE_LIMITS.maxDurationMinutes * 60),
}).strict().superRefine((chapter, ctx) => {
  if (!(chapter.endSeconds > chapter.startSeconds)) {
    ctx.addIssue({
      code: 'custom',
      path: ['endSeconds'],
      message: 'Chapter endSeconds must be strictly greater than startSeconds',
    })
  }
})

// ============================================================================
// Formatting Helpers (Pure & Deterministic)
// ============================================================================

export function formatStudioSeconds(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '00:00'
  const rounded = Math.max(0, Math.round(seconds))
  const mins = Math.floor(rounded / 60)
  const secs = rounded % 60
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`
}

export function formatSpeakerRole(speaker: AudioMilestoneSpeakerRole): string {
  return speaker === 'host_a' ? 'Host A' : 'Host B'
}

export function formatConceptIdAsLabel(conceptId: string): string {
  const cleaned = conceptId
    .replace(/^concept[.:_-]+/iu, '')
    .replace(/[-_.:]+/gu, ' ')
    .trim()
  if (!cleaned) return 'Retained concept'
  return cleaned.charAt(0).toUpperCase() + cleaned.slice(1)
}

export function formatPlaybackRateLabel(rate: MultimodalPlaybackRate): string {
  return rate === 1 ? '1.0x' : `${rate}x`
}

export function formatMultimodalMasteryRungLabel(rung: MaintenanceDrillEligibleRung): string {
  return rung === 'retained' ? 'Retained' : 'Independent'
}

export function formatEstimatedRemainingMinutes(totalSeconds: number): string {
  if (!Number.isFinite(totalSeconds) || totalSeconds <= 0) return '< 1 min left'
  const mins = Math.max(1, Math.ceil(totalSeconds / 60))
  return `~${mins} min left`
}

// ============================================================================
// Fixed 128-bit Opaque Fingerprint (`msfp_*`) — Zero Raw Input Retained
// ============================================================================

function computeOpaqueMultimodalDigestHex(canonical: string): string {
  let h1 = 0x811C9DC5
  let h2 = 0x9E3779B9
  let h3 = 0x243F6A88
  let h4 = 0xB7E15162
  for (let i = 0; i < canonical.length; i++) {
    const code = canonical.charCodeAt(i)
    h1 = Math.imul(h1 ^ code, 0x01000193)
    h2 = Math.imul(h2 ^ (code + ((i & 0xFF) << 1)), 0x85EBCA6B)
    h3 = Math.imul((h3 + code) ^ (h1 >>> 13), 0xC2B2AE35)
    h4 = Math.imul(h4 ^ ((code << 7) ^ (h2 >>> 11) ^ i), 0x27D4EB2D)
  }
  const len = canonical.length
  h1 = Math.imul(h1 ^ len, 0x85EBCA6B) >>> 0
  h2 = Math.imul(h2 ^ (len << 3), 0xC2B2AE35) >>> 0
  h3 = Math.imul(h3 ^ (h1 >>> 16), 0x01000193) >>> 0
  h4 = Math.imul(h4 ^ (h2 >>> 15), 0x27D4EB2D) >>> 0
  return `msfp_${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}${h3.toString(16).padStart(8, '0')}${h4.toString(16).padStart(8, '0')}`
}

/**
 * Produces a deterministic, fixed-width 128-bit opaque fingerprint (`msfp_*`)
 * over canonicalized studio inputs so watcher caches and reactive refs never
 * retain raw canonical JSON, transcripts, URLs, or withdrawn source text.
 */
export function computeMultimodalStudioFingerprint(input: unknown): string {
  const activeAncestors = new WeakSet<object>()

  function canonicalize(value: unknown, depth: number): string {
    if (depth > 28) return '"[depth-limit]"'
    if (value === null) return 'null'
    if (value === undefined) return 'undefined'
    if (typeof value === 'boolean') return value ? 'true' : 'false'
    if (typeof value === 'number') {
      if (!Number.isFinite(value)) return `"num:${String(value)}"`
      return String(normalizeZero(value))
    }
    if (typeof value === 'string') return JSON.stringify(value)
    if (typeof value !== 'object') return JSON.stringify(String(value))

    if (activeAncestors.has(value)) return '"[circular]"'
    activeAncestors.add(value)
    try {
      if (value instanceof Set) {
        const items = [...value].map(item => canonicalize(item, depth + 1)).sort()
        return `Set[${items.join(',')}]`
      }
      if (Array.isArray(value)) {
        return `[${value.map(item => canonicalize(item, depth + 1)).join(',')}]`
      }
      const record = value as Record<string, unknown>
      const keys = Object.keys(record).sort()
      const entries = keys.map(key => `${JSON.stringify(key)}:${canonicalize(record[key], depth + 1)}`)
      return `{${entries.join(',')}}`
    }
    finally {
      activeAncestors.delete(value)
    }
  }

  return computeOpaqueMultimodalDigestHex(canonicalize(input, 0))
}

export function normalizeStudioWithdrawnUrlList(
  withdrawnCanonicalUrls?: ReadonlySet<string> | ReadonlyArray<string> | null,
): readonly string[] {
  if (!withdrawnCanonicalUrls) return []
  const normalized = new Set<string>()
  for (const raw of withdrawnCanonicalUrls) {
    if (typeof raw !== 'string') continue
    const trimmed = raw.trim()
    if (!trimmed) continue
    normalized.add(normalizeCanonicalSourceUrl(trimmed))
  }
  return [...normalized].sort()
}

// ============================================================================
// Learn Standard #20 Combined Boundary Scanner (`G-03`)
// ============================================================================

const COMBINED_SCAN_SKIP_METADATA_KEYS: ReadonlySet<string> = new Set([
  'contractVersion',
  'mode',
  'protocolCode',
  'hostFormat',
  'speaker',
  'provenanceTier',
  'provenanceLabel',
  'availability',
  'emphasis',
  'language',
  'lectureId',
  'subjectId',
  'milestoneId',
  'guideId',
  'slideId',
  'lessonId',
  'promptId',
  'feedbackId',
  'cardId',
  'id',
  'audioUrl',
  'videoUrl',
  'canonicalUrl',
  'citedSourceUrls',
  'license',
  'masteryRung',
  'evidenceAvailability',
  'intelligibilityBand',
  'organizationBand',
])

function collectVisibleTextSegments(
  value: unknown,
  bucket: string[],
  seen = new WeakSet<object>(),
  depth = 0,
): void {
  if (depth > 24 || value === null || value === undefined) return
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (trimmed.length > 0) bucket.push(trimmed)
    return
  }
  if (typeof value !== 'object') return
  if (seen.has(value)) return
  seen.add(value)
  if (Array.isArray(value)) {
    for (const item of value) {
      collectVisibleTextSegments(item, bucket, seen, depth + 1)
    }
    return
  }
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (COMBINED_SCAN_SKIP_METADATA_KEYS.has(key)) {
      continue
    }
    collectVisibleTextSegments(entry, bucket, seen, depth + 1)
  }
}

const COMBINED_SCAN_BATCH_SEPARATOR = '§§'
const COMBINED_SCAN_BATCH_CHAR_LIMIT = 12_000
const COMBINED_SCAN_BOUNDARY_SLICE = 68
const COMBINED_SCAN_TRIPLE_MIDDLE_MAX = 64
const COMBINED_SCAN_FULL_STRING_LIMIT = 16
const COMBINED_SCAN_EXHAUSTIVE_TRIPLE_LIMIT = 48
const COMBINED_SCAN_LARGE_WINDOW = 20

function hasEmbeddedContainerChars(text: string): boolean {
  return text.includes('{') || text.includes('}') || text.includes('[') || text.includes(']')
}

function pushCombinedCandidate(
  candidate: string,
  hasContainer: boolean,
  batch: string[],
  batchChars: { count: number },
  label: string,
): void {
  if (hasContainer) {
    assertMultimodalStandard20Clean(candidate, label)
    return
  }
  batch.push(candidate)
  batchChars.count += candidate.length + COMBINED_SCAN_BATCH_SEPARATOR.length
  if (batchChars.count >= COMBINED_SCAN_BATCH_CHAR_LIMIT) {
    assertMultimodalStandard20Clean(batch.join(COMBINED_SCAN_BATCH_SEPARATOR), label)
    batch.length = 0
    batchChars.count = 0
  }
}

export function assertCombinedMultimodalStandard20Clean(payload: unknown, label: string): void {
  // Structural scan covers every individual string, key, embedded JSON, and narrative join.
  assertMultimodalStandard20Clean(payload, label)
  const rawVisibleStrings: string[] = []
  collectVisibleTextSegments(payload, rawVisibleStrings)
  const visibleStrings = rawVisibleStrings
    .map(segment => segment.replace(/\p{Cf}/gu, '').trim())
    .filter(segment => segment.length > 0)

  if (visibleStrings.length <= 1) return

  assertMultimodalStandard20Clean(visibleStrings.join(' '), `${label} (combined visible text)`)
  assertMultimodalStandard20Clean(visibleStrings.join(''), `${label} (compact visible text)`)

  const count = visibleStrings.length
  const useFullStrings = count <= COMBINED_SCAN_FULL_STRING_LIMIT
  const containerFlags = visibleStrings.map(hasEmbeddedContainerChars)
  const tailSlices = visibleStrings.map((text, idx) =>
    useFullStrings || containerFlags[idx] || text.length <= COMBINED_SCAN_BOUNDARY_SLICE
      ? text
      : text.slice(-COMBINED_SCAN_BOUNDARY_SLICE),
  )
  const headSlices = visibleStrings.map((text, idx) =>
    useFullStrings || containerFlags[idx] || text.length <= COMBINED_SCAN_BOUNDARY_SLICE
      ? text
      : text.slice(0, COMBINED_SCAN_BOUNDARY_SLICE),
  )

  const pairBatch: string[] = []
  const pairBatchChars = { count: 0 }
  const pairLabel = `${label} (ordered 2-field boundary)`
  for (let i = 0; i < count - 1; i++) {
    const left = tailSlices[i]!
    const leftHasContainer = containerFlags[i]!
    for (let j = i + 1; j < count; j++) {
      const right = headSlices[j]!
      const hasContainer = leftHasContainer || containerFlags[j]!
      pushCombinedCandidate(`${left} ${right}`, hasContainer, pairBatch, pairBatchChars, pairLabel)
      pushCombinedCandidate(`${left}${right}`, hasContainer, pairBatch, pairBatchChars, pairLabel)
    }
  }
  if (pairBatch.length > 0) {
    assertMultimodalStandard20Clean(pairBatch.join(COMBINED_SCAN_BATCH_SEPARATOR), pairLabel)
  }

  if (count < 3) return

  const tripleBatch: string[] = []
  const tripleBatchChars = { count: 0 }
  const tripleLabel = `${label} (ordered 3-field boundary)`
  const exhaustiveTriples = count <= COMBINED_SCAN_EXHAUSTIVE_TRIPLE_LIMIT
  for (let i = 0; i < count - 2; i++) {
    const leftFull = tailSlices[i]!
    const leftHasContainer = containerFlags[i]!
    const maxK = exhaustiveTriples || i < COMBINED_SCAN_FULL_STRING_LIMIT
      ? count
      : Math.min(count, i + COMBINED_SCAN_LARGE_WINDOW + 1)
    for (let j = i + 1; j < maxK - 1; j++) {
      const middle = visibleStrings[j]!
      const middleHasContainer = containerFlags[j]!
      // After all 1-field and 2-field boundaries pass, a 3-field regex match must span all of `middle`.
      if (!useFullStrings && !middleHasContainer && middle.length > COMBINED_SCAN_TRIPLE_MIDDLE_MAX) {
        continue
      }
      const edgeBudget = Math.max(16, COMBINED_SCAN_BOUNDARY_SLICE - middle.length)
      const left = useFullStrings || leftHasContainer || leftFull.length <= edgeBudget
        ? leftFull
        : leftFull.slice(-edgeBudget)
      for (let k = j + 1; k < maxK; k++) {
        const rightFull = headSlices[k]!
        const rightHasContainer = containerFlags[k]!
        const right = useFullStrings || rightHasContainer || rightFull.length <= edgeBudget
          ? rightFull
          : rightFull.slice(0, edgeBudget)
        const hasContainer = leftHasContainer || middleHasContainer || rightHasContainer
        pushCombinedCandidate(`${left} ${middle} ${right}`, hasContainer, tripleBatch, tripleBatchChars, tripleLabel)
        pushCombinedCandidate(`${left}${middle}${right}`, hasContainer, tripleBatch, tripleBatchChars, tripleLabel)
      }
    }
  }
  if (tripleBatch.length > 0) {
    assertMultimodalStandard20Clean(tripleBatch.join(COMBINED_SCAN_BATCH_SEPARATOR), tripleLabel)
  }
}

export function validateSecondaryStudioText(
  value: string | null | undefined,
  fallback: string,
): { readonly ok: boolean, readonly text: string } {
  if (value === null || value === undefined) {
    return { ok: true, text: fallback }
  }
  const trimmed = value.trim()
  if (trimmed.length === 0) {
    return { ok: true, text: fallback }
  }
  if (!isSafeMicroLabText(trimmed) || detectMultimodalForbiddenDisclosureKeys(trimmed).length > 0) {
    return { ok: false, text: fallback }
  }
  return { ok: true, text: trimmed }
}

function pushTrimmedStringField(bucket: string[], value: unknown): void {
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (trimmed.length > 0) bucket.push(trimmed)
  }
}

const SLIDE_ORDERED_VISITED_KEYS: ReadonlySet<string> = new Set([
  'shortTitle',
  'title',
  'focalHeading',
  'focalExpression',
  'diagramItems',
  'diagram',
  'takeaways',
  'speakerNotes',
  'fallbackText',
])

const SLIDE_DIAGRAM_ITEM_ORDERED_KEYS: ReadonlySet<string> = new Set([
  'label',
  'value',
  'detail',
  'caption',
])

function extractOrderedSlideVisibleText(slide: Record<string, unknown>): string[] {
  const ordered: string[] = []
  pushTrimmedStringField(ordered, slide.shortTitle)
  pushTrimmedStringField(ordered, slide.title)
  pushTrimmedStringField(ordered, slide.focalHeading)
  pushTrimmedStringField(ordered, slide.focalExpression)

  if (Array.isArray(slide.diagramItems)) {
    for (const item of slide.diagramItems) {
      if (isPlainRecord(item)) {
        pushTrimmedStringField(ordered, item.label)
        pushTrimmedStringField(ordered, item.value)
        pushTrimmedStringField(ordered, item.detail)
        pushTrimmedStringField(ordered, item.caption)
        for (const [key, entry] of Object.entries(item)) {
          if (SLIDE_DIAGRAM_ITEM_ORDERED_KEYS.has(key) || COMBINED_SCAN_SKIP_METADATA_KEYS.has(key)) {
            continue
          }
          collectVisibleTextSegments(entry, ordered)
        }
      }
      else {
        collectVisibleTextSegments(item, ordered)
      }
    }
  }

  if (slide.diagram !== undefined) {
    collectVisibleTextSegments(slide.diagram, ordered)
  }

  if (Array.isArray(slide.takeaways)) {
    for (const takeaway of slide.takeaways) {
      collectVisibleTextSegments(takeaway, ordered)
    }
  }

  pushTrimmedStringField(ordered, slide.speakerNotes)
  pushTrimmedStringField(ordered, slide.fallbackText)

  for (const [key, entry] of Object.entries(slide)) {
    if (SLIDE_ORDERED_VISITED_KEYS.has(key) || COMBINED_SCAN_SKIP_METADATA_KEYS.has(key)) {
      continue
    }
    collectVisibleTextSegments(entry, ordered)
  }

  return ordered
}

interface ExtractedArtifactHeadingStructure {
  readonly anchor: readonly string[]
  readonly primary: readonly string[]
  readonly subGroups: readonly (readonly string[])[]
}

function extractRawArtifactHeadingStructure(rawArtifact: unknown): ExtractedArtifactHeadingStructure {
  if (!isPlainRecord(rawArtifact)) {
    return { anchor: [], primary: [], subGroups: [] }
  }
  const anchor: string[] = []
  const primary: string[] = []
  const subGroups: string[][] = []

  pushTrimmedStringField(anchor, rawArtifact.title)
  pushTrimmedStringField(anchor, rawArtifact.summary)
  pushTrimmedStringField(anchor, rawArtifact.textOnlyFallbackSummary)

  pushTrimmedStringField(primary, rawArtifact.title)
  pushTrimmedStringField(primary, rawArtifact.summary)
  pushTrimmedStringField(primary, rawArtifact.textOnlyFallbackSummary)
  pushTrimmedStringField(primary, rawArtifact.prompt)
  pushTrimmedStringField(primary, rawArtifact.conceptLabel)
  if (isPlainRecord(rawArtifact.card)) {
    pushTrimmedStringField(primary, rawArtifact.card.prompt)
  }
  pushTrimmedStringField(primary, rawArtifact.explanation)
  pushTrimmedStringField(primary, rawArtifact.followUpPrompt)
  pushTrimmedStringField(primary, rawArtifact.transcriptExcerpt)

  const activeViewingGroup: string[] = []
  for (const field of [
    rawArtifact.preWatchPredictionPrompt,
    rawArtifact.takeawaysPrompt,
    rawArtifact.uncertaintyPrompt,
    rawArtifact.freshTransferPrompt,
    rawArtifact.accessibleTranscript,
  ]) {
    if (typeof field === 'string' && field.trim().length > 0) {
      activeViewingGroup.push(field.trim())
    }
  }
  if (activeViewingGroup.length > 0) {
    subGroups.push(activeViewingGroup)
  }

  if (Array.isArray(rawArtifact.slides)) {
    for (const slide of rawArtifact.slides) {
      if (!isPlainRecord(slide)) continue
      const slideVisibleText = extractOrderedSlideVisibleText(slide)
      if (slideVisibleText.length > 0) {
        subGroups.push(slideVisibleText)
      }
    }
  }

  if (Array.isArray(rawArtifact.transcriptSegments)) {
    for (const seg of rawArtifact.transcriptSegments) {
      if (isPlainRecord(seg) && typeof seg.text === 'string' && seg.text.trim().length > 0) {
        subGroups.push([seg.text.trim()])
      }
    }
  }

  if (isPlainRecord(rawArtifact.captionTrack) && Array.isArray(rawArtifact.captionTrack.cues)) {
    for (const cue of rawArtifact.captionTrack.cues) {
      if (isPlainRecord(cue) && typeof cue.text === 'string' && cue.text.trim().length > 0) {
        subGroups.push([cue.text.trim()])
      }
    }
  }

  if (Array.isArray(rawArtifact.conceptCoverageNotes)) {
    for (const note of rawArtifact.conceptCoverageNotes) {
      if (typeof note === 'string' && note.trim().length > 0) {
        subGroups.push([note.trim()])
      }
    }
  }

  return { anchor, primary, subGroups }
}

/**
 * Extracts raw heading/summary/copy fields from an incoming studio artifact BEFORE
 * any rights-withdrawal suppression runs, so the combined Learn Standard `#20`
 * heading boundary (`subjectTitle -> milestoneTitle -> artifact title/summary/copy`)
 * ALWAYS fires before suppression can swap in fixed fallback strings.
 */
export function extractRawArtifactHeadingPairs(rawArtifact: unknown): readonly string[] {
  const { primary, subGroups } = extractRawArtifactHeadingStructure(rawArtifact)
  const parts: string[] = [...primary]
  for (const group of subGroups) {
    for (const item of group) {
      if (!parts.includes(item)) {
        parts.push(item)
      }
    }
  }
  return parts
}

export function assertMultimodalHeadingBoundaryClean(
  subjectTitle: string,
  milestoneTitle: string,
  rawArtifacts: readonly unknown[],
): void {
  // Check subject -> milestone heading pair directly
  assertCombinedMultimodalStandard20Clean(
    [subjectTitle, milestoneTitle],
    'Multimodal studio subject/milestone heading boundary',
  )

  for (const rawArtifact of rawArtifacts) {
    if (rawArtifact === null || rawArtifact === undefined) continue
    const { anchor, primary, subGroups } = extractRawArtifactHeadingStructure(rawArtifact)
    if (primary.length > 0) {
      // Single bounded check covers all 2-field and 3-field combinations across
      // subjectTitle, milestoneTitle, and primary artifact heading/summary/copy fields.
      assertCombinedMultimodalStandard20Clean(
        [subjectTitle, milestoneTitle, ...primary],
        'Multimodal studio full heading boundary',
      )
    }
    for (const group of subGroups) {
      assertCombinedMultimodalStandard20Clean(
        [subjectTitle, milestoneTitle, ...anchor, ...group],
        'Multimodal studio artifact sub-heading boundary',
      )
    }
  }
}

// ============================================================================
// Fail-Closed Projections Connecting `shared/learn-m4-multimodal-voids.ts`
// ============================================================================

function buildCleanSuppressedLecture(raw: Record<string, unknown>): PublicMilestoneLecture | null {
  for (const key of Object.keys(raw)) {
    if (!PUBLIC_LECTURE_ALLOWED_KEYS.has(key)) return null
  }
  if (raw.contractVersion !== LEARN_M4_MULTIMODAL_CONTRACT_VERSION) return null
  if (raw.mode !== 'audio_milestone_lecture') return null
  if (raw.awardsMastery !== false) return null
  if (raw.hostFormat !== 'two_host_grounded') return null
  if (typeof raw.lectureId !== 'string' || !STABLE_ID_RE.test(raw.lectureId)) return null
  if (typeof raw.subjectId !== 'string' || !STABLE_ID_RE.test(raw.subjectId)) return null
  if (typeof raw.milestoneId !== 'string' || !STABLE_ID_RE.test(raw.milestoneId)) return null
  if (typeof raw.provenanceTier !== 'string' || !PROVENANCE_TIER_SET.has(raw.provenanceTier)) return null
  if (typeof raw.rightsDependent !== 'boolean') return null
  if (
    typeof raw.targetDurationMinutes !== 'number'
    || !Number.isInteger(raw.targetDurationMinutes)
    || raw.targetDurationMinutes < AUDIO_MILESTONE_LECTURE_LIMITS.minDurationMinutes
    || raw.targetDurationMinutes > AUDIO_MILESTONE_LECTURE_LIMITS.maxDurationMinutes
  ) {
    return null
  }
  const tier = raw.provenanceTier as MultimodalProvenanceTier
  const expectedLabel = MULTIMODAL_PROVENANCE_LABELS[tier]
  if (raw.provenanceLabel !== undefined && raw.provenanceLabel !== expectedLabel) return null
  const conceptIds = Array.isArray(raw.conceptIds)
    ? raw.conceptIds.filter((id): id is string => typeof id === 'string' && STABLE_ID_RE.test(id))
    : []
  if (conceptIds.length === 0) return null
  const rawCount = typeof raw.withdrawnSourceCount === 'number' && Number.isInteger(raw.withdrawnSourceCount) && raw.withdrawnSourceCount > 0
    ? raw.withdrawnSourceCount
    : 1

  const clean: PublicMilestoneLecture = {
    contractVersion: LEARN_M4_MULTIMODAL_CONTRACT_VERSION,
    mode: 'audio_milestone_lecture',
    lectureId: raw.lectureId,
    subjectId: raw.subjectId,
    milestoneId: raw.milestoneId,
    title: MULTIMODAL_WITHDRAWN_SUPPRESSED_TITLES.audio_milestone_lecture,
    summary: null,
    conceptIds,
    provenanceTier: tier,
    provenanceLabel: expectedLabel,
    rightsDependent: raw.rightsDependent,
    targetDurationMinutes: raw.targetDurationMinutes,
    hostFormat: 'two_host_grounded',
    awardsMastery: false,
    availability: 'source_withdrawn_suppressed',
    withdrawnSourceCount: rawCount,
    suppressionNotice: MULTIMODAL_WITHDRAWN_SUPPRESSION_NOTICES.audio_milestone_lecture,
    audioUrl: null,
    sourceDependencies: [],
    transcriptSegments: [],
    accessibleTranscriptText: null,
  }
  assertCombinedMultimodalStandard20Clean(clean, 'Suppressed milestone lecture projection')
  return clean
}

export function projectSafeMilestoneLecture(
  input: unknown,
  withdrawnCanonicalUrls?: ReadonlySet<string> | ReadonlyArray<string> | null,
): SafeProjectionResult<PublicMilestoneLecture> {
  if (input === null || input === undefined) {
    return {
      status: 'empty',
      data: null,
      withdrawnSourceCount: 0,
      suppressionTitle: null,
      suppressionNotice: null,
      unavailableReason: null,
      message: null,
    }
  }

  try {
    assertCombinedMultimodalStandard20Clean(input, 'Audio milestone lecture input')
  }
  catch {
    return {
      status: 'rejected',
      data: null,
      withdrawnSourceCount: 0,
      suppressionTitle: null,
      suppressionNotice: null,
      unavailableReason: 'disclosure_rejected',
      message: 'This audio brief could not be verified for safe display and has been withheld.',
    }
  }

  if (!isPlainRecord(input)) {
    return {
      status: 'rejected',
      data: null,
      withdrawnSourceCount: 0,
      suppressionTitle: null,
      suppressionNotice: null,
      unavailableReason: 'invalid_envelope',
      message: 'This audio brief definition is malformed and cannot be opened.',
    }
  }

  const withdrawnList = withdrawnCanonicalUrls ?? undefined

  try {
    if (Object.hasOwn(input, 'availability')) {
      for (const key of Object.keys(input)) {
        if (!PUBLIC_LECTURE_ALLOWED_KEYS.has(key)) {
          throw new LearnInputValidationError(`Unexpected key "${key}" on public milestone lecture projection`)
        }
      }
      if (input.availability === 'source_withdrawn_suppressed') {
        const clean = buildCleanSuppressedLecture(input)
        if (!clean) {
          return {
            status: 'rejected',
            data: null,
            withdrawnSourceCount: 0,
            suppressionTitle: null,
            suppressionNotice: null,
            unavailableReason: 'invalid_envelope',
            message: 'This audio brief definition is malformed and cannot be opened.',
          }
        }
        return {
          status: 'suppressed',
          data: clean,
          withdrawnSourceCount: clean.withdrawnSourceCount,
          suppressionTitle: MULTIMODAL_WITHDRAWN_SUPPRESSED_TITLES.audio_milestone_lecture,
          suppressionNotice: MULTIMODAL_WITHDRAWN_SUPPRESSION_NOTICES.audio_milestone_lecture,
          unavailableReason: null,
          message: null,
        }
      }
      if (input.availability !== 'available') {
        return {
          status: 'rejected',
          data: null,
          withdrawnSourceCount: 0,
          suppressionTitle: null,
          suppressionNotice: null,
          unavailableReason: 'invalid_envelope',
          message: 'This audio brief has an unsupported availability state.',
        }
      }
      const reconstructed = {
        contractVersion: input.contractVersion,
        mode: input.mode,
        lectureId: input.lectureId,
        subjectId: input.subjectId,
        milestoneId: input.milestoneId,
        title: input.title,
        summary: input.summary,
        conceptIds: input.conceptIds,
        provenanceTier: input.provenanceTier,
        provenanceLabel: input.provenanceLabel,
        rightsDependent: input.rightsDependent,
        sourceDependencies: input.sourceDependencies,
        targetDurationMinutes: input.targetDurationMinutes,
        hostFormat: input.hostFormat,
        awardsMastery: input.awardsMastery,
        audioUrl: input.audioUrl,
        transcriptSegments: input.transcriptSegments,
      }
      const projected = projectPublicMilestoneLecture(reconstructed, withdrawnList)
      assertCombinedMultimodalStandard20Clean(projected, 'Projected public milestone lecture')
      if (projected.availability === 'source_withdrawn_suppressed') {
        return {
          status: 'suppressed',
          data: projected,
          withdrawnSourceCount: Math.max(1, projected.withdrawnSourceCount),
          suppressionTitle: MULTIMODAL_WITHDRAWN_SUPPRESSED_TITLES.audio_milestone_lecture,
          suppressionNotice: MULTIMODAL_WITHDRAWN_SUPPRESSION_NOTICES.audio_milestone_lecture,
          unavailableReason: null,
          message: null,
        }
      }
      return {
        status: 'ready',
        data: projected,
        withdrawnSourceCount: 0,
        suppressionTitle: null,
        suppressionNotice: null,
        unavailableReason: null,
        message: null,
      }
    }

    const projected = projectPublicMilestoneLecture(input, withdrawnList)
    assertCombinedMultimodalStandard20Clean(projected, 'Projected public milestone lecture')
    if (projected.availability === 'source_withdrawn_suppressed') {
      return {
        status: 'suppressed',
        data: projected,
        withdrawnSourceCount: Math.max(1, projected.withdrawnSourceCount),
        suppressionTitle: MULTIMODAL_WITHDRAWN_SUPPRESSED_TITLES.audio_milestone_lecture,
        suppressionNotice: MULTIMODAL_WITHDRAWN_SUPPRESSION_NOTICES.audio_milestone_lecture,
        unavailableReason: null,
        message: null,
      }
    }
    return {
      status: 'ready',
      data: projected,
      withdrawnSourceCount: 0,
      suppressionTitle: null,
      suppressionNotice: null,
      unavailableReason: null,
      message: null,
    }
  }
  catch (error) {
    const isStandard20 = error instanceof Error && error.message.includes('Learn Standard #20')
    return {
      status: 'rejected',
      data: null,
      withdrawnSourceCount: 0,
      suppressionTitle: null,
      suppressionNotice: null,
      unavailableReason: isStandard20 ? 'disclosure_rejected' : 'invalid_envelope',
      message: isStandard20
        ? 'This audio brief could not be verified for safe display and has been withheld.'
        : 'This audio brief definition could not be validated and has been withheld.',
    }
  }
}

function buildCleanSuppressedActiveViewing(raw: Record<string, unknown>): PublicActiveViewingLesson | null {
  for (const key of Object.keys(raw)) {
    if (!PUBLIC_ACTIVE_VIEWING_ALLOWED_KEYS.has(key)) return null
  }
  if (raw.contractVersion !== LEARN_M4_MULTIMODAL_CONTRACT_VERSION) return null
  if (raw.mode !== 'active_viewing_video') return null
  if (raw.awardsMastery !== false) return null
  if (typeof raw.lessonId !== 'string' || !STABLE_ID_RE.test(raw.lessonId)) return null
  if (typeof raw.provenanceTier !== 'string' || !PROVENANCE_TIER_SET.has(raw.provenanceTier)) return null
  if (typeof raw.rightsDependent !== 'boolean') return null
  if (typeof raw.durationSeconds !== 'number' || !Number.isInteger(raw.durationSeconds) || raw.durationSeconds < 10) return null
  const tier = raw.provenanceTier as MultimodalProvenanceTier
  const expectedLabel = MULTIMODAL_PROVENANCE_LABELS[tier]
  if (raw.provenanceLabel !== undefined && raw.provenanceLabel !== expectedLabel) return null
  const conceptIds = Array.isArray(raw.conceptIds)
    ? raw.conceptIds.filter((id): id is string => typeof id === 'string' && STABLE_ID_RE.test(id))
    : []
  if (conceptIds.length === 0) return null
  const rawCount = typeof raw.withdrawnSourceCount === 'number' && Number.isInteger(raw.withdrawnSourceCount) && raw.withdrawnSourceCount > 0
    ? raw.withdrawnSourceCount
    : 1

  const clean: PublicActiveViewingLesson = {
    contractVersion: LEARN_M4_MULTIMODAL_CONTRACT_VERSION,
    mode: 'active_viewing_video',
    lessonId: raw.lessonId,
    title: MULTIMODAL_WITHDRAWN_SUPPRESSED_TITLES.active_viewing_video,
    conceptIds,
    durationSeconds: raw.durationSeconds,
    videoUrl: null,
    captionTrack: null,
    accessibleTranscript: null,
    preWatchPredictionPrompt: null,
    takeawaysPrompt: null,
    uncertaintyPrompt: null,
    freshTransferPrompt: null,
    textOnlyFallbackSummary: null,
    provenanceTier: tier,
    provenanceLabel: expectedLabel,
    rightsDependent: raw.rightsDependent,
    awardsMastery: false,
    availability: 'source_withdrawn_suppressed',
    withdrawnSourceCount: rawCount,
    suppressionNotice: MULTIMODAL_WITHDRAWN_SUPPRESSION_NOTICES.active_viewing_video,
    sourceDependencies: [],
  }
  assertCombinedMultimodalStandard20Clean(clean, 'Suppressed active-viewing lesson projection')
  return clean
}

export function projectSafeActiveViewingLesson(
  input: unknown,
  withdrawnCanonicalUrls?: ReadonlySet<string> | ReadonlyArray<string> | null,
): SafeProjectionResult<PublicActiveViewingLesson> {
  if (input === null || input === undefined) {
    return {
      status: 'empty',
      data: null,
      withdrawnSourceCount: 0,
      suppressionTitle: null,
      suppressionNotice: null,
      unavailableReason: null,
      message: null,
    }
  }

  try {
    assertCombinedMultimodalStandard20Clean(input, 'Active-viewing lesson input')
  }
  catch {
    return {
      status: 'rejected',
      data: null,
      withdrawnSourceCount: 0,
      suppressionTitle: null,
      suppressionNotice: null,
      unavailableReason: 'disclosure_rejected',
      message: 'This visual study guide could not be verified for safe display and has been withheld.',
    }
  }

  if (!isPlainRecord(input)) {
    return {
      status: 'rejected',
      data: null,
      withdrawnSourceCount: 0,
      suppressionTitle: null,
      suppressionNotice: null,
      unavailableReason: 'invalid_envelope',
      message: 'This active-viewing lesson definition is malformed and cannot be opened.',
    }
  }

  const withdrawnList = withdrawnCanonicalUrls ?? undefined

  try {
    if (Object.hasOwn(input, 'availability')) {
      for (const key of Object.keys(input)) {
        if (!PUBLIC_ACTIVE_VIEWING_ALLOWED_KEYS.has(key)) {
          throw new LearnInputValidationError(`Unexpected key "${key}" on public active-viewing projection`)
        }
      }
      if (input.availability === 'source_withdrawn_suppressed') {
        const clean = buildCleanSuppressedActiveViewing(input)
        if (!clean) {
          return {
            status: 'rejected',
            data: null,
            withdrawnSourceCount: 0,
            suppressionTitle: null,
            suppressionNotice: null,
            unavailableReason: 'invalid_envelope',
            message: 'This active-viewing lesson definition is malformed and cannot be opened.',
          }
        }
        return {
          status: 'suppressed',
          data: clean,
          withdrawnSourceCount: clean.withdrawnSourceCount,
          suppressionTitle: MULTIMODAL_WITHDRAWN_SUPPRESSED_TITLES.active_viewing_video,
          suppressionNotice: MULTIMODAL_WITHDRAWN_SUPPRESSION_NOTICES.active_viewing_video,
          unavailableReason: null,
          message: null,
        }
      }
      if (input.availability !== 'available') {
        return {
          status: 'rejected',
          data: null,
          withdrawnSourceCount: 0,
          suppressionTitle: null,
          suppressionNotice: null,
          unavailableReason: 'invalid_envelope',
          message: 'This active-viewing lesson has an unsupported availability state.',
        }
      }
      const reconstructed = {
        contractVersion: input.contractVersion,
        mode: input.mode,
        lessonId: input.lessonId,
        title: input.title,
        conceptIds: input.conceptIds,
        videoUrl: input.videoUrl,
        durationSeconds: input.durationSeconds,
        captionTrack: input.captionTrack,
        accessibleTranscript: input.accessibleTranscript,
        preWatchPredictionPrompt: input.preWatchPredictionPrompt,
        takeawaysPrompt: input.takeawaysPrompt,
        uncertaintyPrompt: input.uncertaintyPrompt,
        freshTransferPrompt: input.freshTransferPrompt,
        textOnlyFallbackSummary: input.textOnlyFallbackSummary,
        provenanceTier: input.provenanceTier,
        provenanceLabel: input.provenanceLabel,
        rightsDependent: input.rightsDependent,
        sourceDependencies: input.sourceDependencies,
        awardsMastery: input.awardsMastery,
      }
      const projected = projectPublicActiveViewingLesson(reconstructed, withdrawnList)
      assertCombinedMultimodalStandard20Clean(projected, 'Projected public active-viewing lesson')
      if (projected.availability === 'source_withdrawn_suppressed') {
        return {
          status: 'suppressed',
          data: projected,
          withdrawnSourceCount: Math.max(1, projected.withdrawnSourceCount),
          suppressionTitle: MULTIMODAL_WITHDRAWN_SUPPRESSED_TITLES.active_viewing_video,
          suppressionNotice: MULTIMODAL_WITHDRAWN_SUPPRESSION_NOTICES.active_viewing_video,
          unavailableReason: null,
          message: null,
        }
      }
      return {
        status: 'ready',
        data: projected,
        withdrawnSourceCount: 0,
        suppressionTitle: null,
        suppressionNotice: null,
        unavailableReason: null,
        message: null,
      }
    }

    const projected = projectPublicActiveViewingLesson(input, withdrawnList)
    assertCombinedMultimodalStandard20Clean(projected, 'Projected public active-viewing lesson')
    if (projected.availability === 'source_withdrawn_suppressed') {
      return {
        status: 'suppressed',
        data: projected,
        withdrawnSourceCount: Math.max(1, projected.withdrawnSourceCount),
        suppressionTitle: MULTIMODAL_WITHDRAWN_SUPPRESSED_TITLES.active_viewing_video,
        suppressionNotice: MULTIMODAL_WITHDRAWN_SUPPRESSION_NOTICES.active_viewing_video,
        unavailableReason: null,
        message: null,
      }
    }
    return {
      status: 'ready',
      data: projected,
      withdrawnSourceCount: 0,
      suppressionTitle: null,
      suppressionNotice: null,
      unavailableReason: null,
      message: null,
    }
  }
  catch (error) {
    const isStandard20 = error instanceof Error && error.message.includes('Learn Standard #20')
    return {
      status: 'rejected',
      data: null,
      withdrawnSourceCount: 0,
      suppressionTitle: null,
      suppressionNotice: null,
      unavailableReason: isStandard20 ? 'disclosure_rejected' : 'invalid_envelope',
      message: isStandard20
        ? 'This visual study guide could not be verified for safe display and has been withheld.'
        : 'This active-viewing lesson could not be validated and has been withheld.',
    }
  }
}

export function buildSlideGuideFromActiveViewingLesson(
  lesson: PublicActiveViewingLesson,
): PublicMultimodalSlideGuide {
  if (lesson.availability === 'source_withdrawn_suppressed') {
    return {
      contractVersion: LEARN_M4_MULTIMODAL_CONTRACT_VERSION,
      guideId: `guide-${lesson.lessonId}`,
      title: MULTIMODAL_WITHDRAWN_SUPPRESSED_TITLES.active_viewing_video,
      summary: null,
      provenanceTier: lesson.provenanceTier,
      provenanceLabel: lesson.provenanceLabel,
      rightsDependent: lesson.rightsDependent,
      awardsMastery: false,
      availability: 'source_withdrawn_suppressed',
      withdrawnSourceCount: Math.max(1, lesson.withdrawnSourceCount),
      suppressionNotice: MULTIMODAL_WITHDRAWN_SUPPRESSION_NOTICES.active_viewing_video,
      sourceDependencies: [],
      slides: [],
    }
  }

  const firstSourceUrl = lesson.sourceDependencies[0]?.canonicalUrl
  const citedUrls = firstSourceUrl ? [firstSourceUrl] : undefined
  const fallbackSummary = lesson.textOnlyFallbackSummary ?? 'Accessible text-only conceptual summary.'
  const cues = lesson.captionTrack?.cues ?? []
  const cueDiagramItems: MultimodalSlideDiagramItem[] = cues.slice(0, 4).map((cue, idx) => ({
    id: `cue-${idx + 1}`,
    label: `${formatStudioSeconds(cue.startSeconds)}–${formatStudioSeconds(cue.endSeconds)}`,
    value: `Segment ${idx + 1}`,
    detail: cue.text,
    emphasis: idx === 0 ? 'primary' : 'neutral',
  }))

  const conceptItems: MultimodalSlideDiagramItem[] = lesson.conceptIds.slice(0, 4).map((id, idx) => ({
    id: `concept-${idx + 1}`,
    label: `Concept ${idx + 1}`,
    value: formatConceptIdAsLabel(id),
    emphasis: idx === 0 ? 'primary' : 'neutral',
  }))

  const slides: MultimodalSlideItem[] = [
    {
      slideId: `${lesson.lessonId}-prediction`,
      shortTitle: 'Pre-watch prediction',
      title: `${lesson.title} — Pre-watch prediction`,
      focalHeading: 'Active-viewing prediction frame',
      diagramItems: conceptItems.length > 0
        ? conceptItems
        : [{ id: 'stage-1', label: 'Stage 1', value: 'Pre-watch prediction', emphasis: 'primary' }],
      takeaways: [lesson.preWatchPredictionPrompt ?? 'Predict the core relationship before inspecting the explanation.'],
      speakerNotes: fallbackSummary,
      fallbackText: fallbackSummary,
      ...(citedUrls ? { citedSourceUrls: citedUrls } : {}),
    },
    {
      slideId: `${lesson.lessonId}-walkthrough`,
      shortTitle: 'Grounded cues',
      title: `${lesson.title} — Grounded concept walkthrough`,
      focalHeading: 'Timed conceptual progression',
      diagramItems: cueDiagramItems.length > 0
        ? cueDiagramItems
        : [{ id: 'stage-2', label: 'Duration', value: formatStudioSeconds(lesson.durationSeconds), emphasis: 'primary' }],
      takeaways: cues.length > 0
        ? cues.slice(0, 3).map(cue => cue.text)
        : [fallbackSummary],
      speakerNotes: lesson.accessibleTranscript ?? fallbackSummary,
      fallbackText: fallbackSummary,
      ...(citedUrls ? { citedSourceUrls: citedUrls } : {}),
    },
    {
      slideId: `${lesson.lessonId}-takeaways`,
      shortTitle: 'Takeaways & questions',
      title: `${lesson.title} — Takeaways & uncertainty check`,
      focalHeading: 'Synthesize and surface open questions',
      diagramItems: [
        { id: 'takeaway-node', label: 'Key takeaway', value: 'Consolidate mechanism', detail: lesson.takeawaysPrompt ?? undefined, emphasis: 'primary' },
        { id: 'uncertainty-node', label: 'Open question', value: 'Name one edge case', detail: lesson.uncertaintyPrompt ?? undefined, emphasis: 'secondary' },
      ],
      takeaways: [
        lesson.takeawaysPrompt ?? 'Summarize the key conceptual mechanism in your own words.',
        lesson.uncertaintyPrompt ?? 'Identify one condition or assumption that still feels uncertain.',
      ],
      speakerNotes: fallbackSummary,
      fallbackText: fallbackSummary,
      ...(citedUrls ? { citedSourceUrls: citedUrls } : {}),
    },
    {
      slideId: `${lesson.lessonId}-transfer`,
      shortTitle: 'Fresh transfer',
      title: `${lesson.title} — Ungraded transfer check`,
      focalHeading: 'Apply the concept to a fresh scenario',
      diagramItems: [
        { id: 'transfer-node', label: 'Transfer check', value: 'Ungraded reflection', detail: lesson.freshTransferPrompt ?? undefined, emphasis: 'primary' },
      ],
      takeaways: [lesson.freshTransferPrompt ?? 'Apply the model to an unfamiliar scenario without altering mastery grades.'],
      speakerNotes: fallbackSummary,
      fallbackText: fallbackSummary,
      ...(citedUrls ? { citedSourceUrls: citedUrls } : {}),
    },
  ]

  return {
    contractVersion: LEARN_M4_MULTIMODAL_CONTRACT_VERSION,
    guideId: `guide-${lesson.lessonId}`,
    title: lesson.title,
    summary: fallbackSummary,
    provenanceTier: lesson.provenanceTier,
    provenanceLabel: lesson.provenanceLabel,
    rightsDependent: lesson.rightsDependent,
    awardsMastery: false,
    availability: 'available',
    withdrawnSourceCount: 0,
    suppressionNotice: null,
    sourceDependencies: lesson.sourceDependencies,
    slides,
  }
}

export function projectSafeSlideGuide(
  input: unknown,
  withdrawnCanonicalUrls?: ReadonlySet<string> | ReadonlyArray<string> | null,
): SafeProjectionResult<PublicMultimodalSlideGuide> {
  if (input === null || input === undefined) {
    return {
      status: 'empty',
      data: null,
      withdrawnSourceCount: 0,
      suppressionTitle: null,
      suppressionNotice: null,
      unavailableReason: null,
      message: null,
    }
  }

  try {
    assertCombinedMultimodalStandard20Clean(input, 'Visual slide guide input')
  }
  catch {
    return {
      status: 'rejected',
      data: null,
      withdrawnSourceCount: 0,
      suppressionTitle: null,
      suppressionNotice: null,
      unavailableReason: 'disclosure_rejected',
      message: 'This visual slide guide could not be verified for safe display and has been withheld.',
    }
  }

  if (!isPlainRecord(input)) {
    return {
      status: 'rejected',
      data: null,
      withdrawnSourceCount: 0,
      suppressionTitle: null,
      suppressionNotice: null,
      unavailableReason: 'invalid_envelope',
      message: 'This visual slide guide definition is malformed and cannot be opened.',
    }
  }

  const withdrawnList = withdrawnCanonicalUrls ?? undefined

  try {
    if (Object.hasOwn(input, 'availability')) {
      for (const key of Object.keys(input)) {
        if (!PUBLIC_SLIDE_GUIDE_ALLOWED_KEYS.has(key)) {
          throw new LearnInputValidationError(`Unexpected key "${key}" on public slide guide projection`)
        }
      }
      if (input.availability === 'source_withdrawn_suppressed') {
        if (
          input.contractVersion !== LEARN_M4_MULTIMODAL_CONTRACT_VERSION
          || input.awardsMastery !== false
          || typeof input.guideId !== 'string'
          || !STABLE_ID_RE.test(input.guideId)
          || typeof input.provenanceTier !== 'string'
          || !PROVENANCE_TIER_SET.has(input.provenanceTier)
          || typeof input.rightsDependent !== 'boolean'
        ) {
          return {
            status: 'rejected',
            data: null,
            withdrawnSourceCount: 0,
            suppressionTitle: null,
            suppressionNotice: null,
            unavailableReason: 'invalid_envelope',
            message: 'This visual slide guide definition is malformed and cannot be opened.',
          }
        }
        const tier = input.provenanceTier as MultimodalProvenanceTier
        const rawCount = typeof input.withdrawnSourceCount === 'number' && Number.isInteger(input.withdrawnSourceCount) && input.withdrawnSourceCount > 0
          ? input.withdrawnSourceCount
          : 1
        const cleanSuppressed: PublicMultimodalSlideGuide = {
          contractVersion: LEARN_M4_MULTIMODAL_CONTRACT_VERSION,
          guideId: input.guideId,
          title: MULTIMODAL_WITHDRAWN_SUPPRESSED_TITLES.active_viewing_video,
          summary: null,
          provenanceTier: tier,
          provenanceLabel: MULTIMODAL_PROVENANCE_LABELS[tier],
          rightsDependent: input.rightsDependent,
          awardsMastery: false,
          availability: 'source_withdrawn_suppressed',
          withdrawnSourceCount: rawCount,
          suppressionNotice: MULTIMODAL_WITHDRAWN_SUPPRESSION_NOTICES.active_viewing_video,
          sourceDependencies: [],
          slides: [],
        }
        return {
          status: 'suppressed',
          data: cleanSuppressed,
          withdrawnSourceCount: rawCount,
          suppressionTitle: MULTIMODAL_WITHDRAWN_SUPPRESSED_TITLES.active_viewing_video,
          suppressionNotice: MULTIMODAL_WITHDRAWN_SUPPRESSION_NOTICES.active_viewing_video,
          unavailableReason: null,
          message: null,
        }
      }
      if (input.availability !== 'available') {
        return {
          status: 'rejected',
          data: null,
          withdrawnSourceCount: 0,
          suppressionTitle: null,
          suppressionNotice: null,
          unavailableReason: 'invalid_envelope',
          message: 'This visual slide guide has an unsupported availability state.',
        }
      }
    }

    const candidate = Object.hasOwn(input, 'availability')
      ? {
          contractVersion: input.contractVersion,
          guideId: input.guideId,
          title: input.title,
          summary: input.summary,
          provenanceTier: input.provenanceTier,
          provenanceLabel: input.provenanceLabel,
          rightsDependent: input.rightsDependent,
          sourceDependencies: input.sourceDependencies,
          awardsMastery: input.awardsMastery,
          slides: input.slides,
        }
      : input

    const parsed = multimodalSlideGuideEnvelopeSchema.safeParse(candidate)
    if (!parsed.success) {
      return {
        status: 'rejected',
        data: null,
        withdrawnSourceCount: 0,
        suppressionTitle: null,
        suppressionNotice: null,
        unavailableReason: 'invalid_envelope',
        message: 'This visual slide guide could not be validated and has been withheld.',
      }
    }

    const guide = parsed.data
    assertMultimodalStandard20Clean(guide, 'Validated visual slide guide')

    const withdrawnCount = countWithdrawnSourceDependencies(guide.sourceDependencies, withdrawnList)
    const provenanceLabel = MULTIMODAL_PROVENANCE_LABELS[guide.provenanceTier]

    if (withdrawnCount > 0) {
      const suppressed: PublicMultimodalSlideGuide = {
        contractVersion: guide.contractVersion,
        guideId: guide.guideId,
        title: MULTIMODAL_WITHDRAWN_SUPPRESSED_TITLES.active_viewing_video,
        summary: null,
        provenanceTier: guide.provenanceTier,
        provenanceLabel,
        rightsDependent: guide.rightsDependent,
        awardsMastery: false,
        availability: 'source_withdrawn_suppressed',
        withdrawnSourceCount: withdrawnCount,
        suppressionNotice: MULTIMODAL_WITHDRAWN_SUPPRESSION_NOTICES.active_viewing_video,
        sourceDependencies: [],
        slides: [],
      }
      return {
        status: 'suppressed',
        data: suppressed,
        withdrawnSourceCount: withdrawnCount,
        suppressionTitle: MULTIMODAL_WITHDRAWN_SUPPRESSED_TITLES.active_viewing_video,
        suppressionNotice: MULTIMODAL_WITHDRAWN_SUPPRESSION_NOTICES.active_viewing_video,
        unavailableReason: null,
        message: null,
      }
    }

    const projected: PublicMultimodalSlideGuide = {
      contractVersion: guide.contractVersion,
      guideId: guide.guideId,
      title: guide.title,
      summary: guide.summary,
      provenanceTier: guide.provenanceTier,
      provenanceLabel,
      rightsDependent: guide.rightsDependent,
      awardsMastery: false,
      availability: 'available',
      withdrawnSourceCount: 0,
      suppressionNotice: null,
      sourceDependencies: guide.sourceDependencies.map(dep => ({
        canonicalUrl: dep.canonicalUrl,
        license: dep.license,
        attribution: dep.attribution,
      })),
      slides: guide.slides.map(slide => ({
        slideId: slide.slideId,
        shortTitle: slide.shortTitle,
        title: slide.title,
        focalHeading: slide.focalHeading,
        ...(slide.focalExpression ? { focalExpression: slide.focalExpression } : {}),
        diagramItems: slide.diagramItems.map(item => ({
          id: item.id,
          label: item.label,
          value: item.value,
          ...(item.detail ? { detail: item.detail } : {}),
          ...(item.emphasis ? { emphasis: item.emphasis } : {}),
        })),
        takeaways: [...slide.takeaways],
        speakerNotes: slide.speakerNotes,
        fallbackText: slide.fallbackText,
        ...(slide.citedSourceUrls ? { citedSourceUrls: [...slide.citedSourceUrls] } : {}),
      })),
    }

    assertCombinedMultimodalStandard20Clean(projected, 'Projected visual slide guide')
    return {
      status: 'ready',
      data: projected,
      withdrawnSourceCount: 0,
      suppressionTitle: null,
      suppressionNotice: null,
      unavailableReason: null,
      message: null,
    }
  }
  catch (error) {
    const isStandard20 = error instanceof Error && error.message.includes('Learn Standard #20')
    return {
      status: 'rejected',
      data: null,
      withdrawnSourceCount: 0,
      suppressionTitle: null,
      suppressionNotice: null,
      unavailableReason: isStandard20 ? 'disclosure_rejected' : 'invalid_envelope',
      message: isStandard20
        ? 'This visual slide guide could not be verified for safe display and has been withheld.'
        : 'This visual slide guide could not be validated and has been withheld.',
    }
  }
}

export function projectSafeOralTeachBackPrompt(
  input: unknown,
  withdrawnCanonicalUrls?: ReadonlySet<string> | ReadonlyArray<string> | null,
): SafeProjectionResult<PublicOralTeachBackPrompt> {
  if (input === null || input === undefined) {
    return {
      status: 'empty',
      data: null,
      withdrawnSourceCount: 0,
      suppressionTitle: null,
      suppressionNotice: null,
      unavailableReason: null,
      message: null,
    }
  }

  try {
    assertCombinedMultimodalStandard20Clean(input, 'Oral teach-back prompt input')
  }
  catch {
    return {
      status: 'rejected',
      data: null,
      withdrawnSourceCount: 0,
      suppressionTitle: null,
      suppressionNotice: null,
      unavailableReason: 'disclosure_rejected',
      message: 'This oral teach-back prompt could not be verified for safe display and has been withheld.',
    }
  }

  if (!isPlainRecord(input)) {
    return {
      status: 'rejected',
      data: null,
      withdrawnSourceCount: 0,
      suppressionTitle: null,
      suppressionNotice: null,
      unavailableReason: 'invalid_envelope',
      message: 'This oral teach-back prompt definition is malformed.',
    }
  }

  const withdrawnList = withdrawnCanonicalUrls ?? undefined

  try {
    if (Object.hasOwn(input, 'availability')) {
      for (const key of Object.keys(input)) {
        if (!PUBLIC_ORAL_PROMPT_ALLOWED_KEYS.has(key)) {
          throw new LearnInputValidationError(`Unexpected key "${key}" on public oral teach-back prompt`)
        }
      }
      if (input.availability === 'source_withdrawn_suppressed') {
        if (
          input.contractVersion !== LEARN_M4_MULTIMODAL_CONTRACT_VERSION
          || input.mode !== 'oral_teach_back'
          || input.protocolCode !== 'SPEAK'
          || input.awardsMastery !== false
          || (input.supportsTranscriptFallback !== undefined && input.supportsTranscriptFallback !== true)
          || typeof input.promptId !== 'string'
          || !STABLE_ID_RE.test(input.promptId)
          || typeof input.conceptId !== 'string'
          || !STABLE_ID_RE.test(input.conceptId)
          || typeof input.provenanceTier !== 'string'
          || !PROVENANCE_TIER_SET.has(input.provenanceTier)
          || typeof input.rightsDependent !== 'boolean'
          || typeof input.targetDurationSeconds !== 'number'
          || !Number.isInteger(input.targetDurationSeconds)
          || input.targetDurationSeconds < ORAL_TEACH_BACK_LIMITS.minDurationSeconds
          || input.targetDurationSeconds > ORAL_TEACH_BACK_LIMITS.maxDurationSeconds
        ) {
          return {
            status: 'rejected',
            data: null,
            withdrawnSourceCount: 0,
            suppressionTitle: null,
            suppressionNotice: null,
            unavailableReason: 'invalid_envelope',
            message: 'This oral teach-back prompt definition is malformed.',
          }
        }
        const tier = input.provenanceTier as MultimodalProvenanceTier
        const expectedLabel = MULTIMODAL_PROVENANCE_LABELS[tier]
        if (input.provenanceLabel !== undefined && input.provenanceLabel !== expectedLabel) {
          return {
            status: 'rejected',
            data: null,
            withdrawnSourceCount: 0,
            suppressionTitle: null,
            suppressionNotice: null,
            unavailableReason: 'invalid_envelope',
            message: 'This oral teach-back prompt definition is malformed.',
          }
        }
        const count = typeof input.withdrawnSourceCount === 'number' && Number.isInteger(input.withdrawnSourceCount) && input.withdrawnSourceCount > 0
          ? input.withdrawnSourceCount
          : 1
        const clean: PublicOralTeachBackPrompt = {
          contractVersion: LEARN_M4_MULTIMODAL_CONTRACT_VERSION,
          mode: 'oral_teach_back',
          protocolCode: 'SPEAK',
          promptId: input.promptId,
          conceptId: input.conceptId,
          title: MULTIMODAL_WITHDRAWN_SUPPRESSED_TITLES.oral_teach_back,
          prompt: null,
          targetDurationSeconds: input.targetDurationSeconds,
          supportsTranscriptFallback: true,
          awardsMastery: false,
          provenanceTier: tier,
          provenanceLabel: expectedLabel,
          rightsDependent: input.rightsDependent,
          availability: 'source_withdrawn_suppressed',
          withdrawnSourceCount: count,
          suppressionNotice: MULTIMODAL_WITHDRAWN_SUPPRESSION_NOTICES.oral_teach_back,
          sourceDependencies: [],
        }
        assertCombinedMultimodalStandard20Clean(clean, 'Suppressed oral teach-back prompt projection')
        return {
          status: 'suppressed',
          data: clean,
          withdrawnSourceCount: count,
          suppressionTitle: MULTIMODAL_WITHDRAWN_SUPPRESSED_TITLES.oral_teach_back,
          suppressionNotice: MULTIMODAL_WITHDRAWN_SUPPRESSION_NOTICES.oral_teach_back,
          unavailableReason: null,
          message: null,
        }
      }
      if (input.availability !== 'available') {
        return {
          status: 'rejected',
          data: null,
          withdrawnSourceCount: 0,
          suppressionTitle: null,
          suppressionNotice: null,
          unavailableReason: 'invalid_envelope',
          message: 'This oral teach-back prompt has an unsupported availability state.',
        }
      }
      const reconstructed = {
        contractVersion: input.contractVersion,
        mode: input.mode,
        protocolCode: input.protocolCode,
        promptId: input.promptId,
        conceptId: input.conceptId,
        title: input.title,
        prompt: input.prompt,
        targetDurationSeconds: input.targetDurationSeconds,
        supportsTranscriptFallback: input.supportsTranscriptFallback,
        awardsMastery: input.awardsMastery,
        provenanceTier: input.provenanceTier,
        provenanceLabel: input.provenanceLabel,
        rightsDependent: input.rightsDependent,
        sourceDependencies: input.sourceDependencies,
      }
      const projected = projectPublicOralTeachBackPrompt(reconstructed, withdrawnList)
      assertCombinedMultimodalStandard20Clean(projected, 'Projected public oral teach-back prompt')
      return projected.availability === 'source_withdrawn_suppressed'
        ? {
            status: 'suppressed',
            data: projected,
            withdrawnSourceCount: Math.max(1, projected.withdrawnSourceCount),
            suppressionTitle: MULTIMODAL_WITHDRAWN_SUPPRESSED_TITLES.oral_teach_back,
            suppressionNotice: MULTIMODAL_WITHDRAWN_SUPPRESSION_NOTICES.oral_teach_back,
            unavailableReason: null,
            message: null,
          }
        : {
            status: 'ready',
            data: projected,
            withdrawnSourceCount: 0,
            suppressionTitle: null,
            suppressionNotice: null,
            unavailableReason: null,
            message: null,
          }
    }

    const projected = projectPublicOralTeachBackPrompt(input, withdrawnList)
    assertCombinedMultimodalStandard20Clean(projected, 'Projected public oral teach-back prompt')
    return projected.availability === 'source_withdrawn_suppressed'
      ? {
          status: 'suppressed',
          data: projected,
          withdrawnSourceCount: Math.max(1, projected.withdrawnSourceCount),
          suppressionTitle: MULTIMODAL_WITHDRAWN_SUPPRESSED_TITLES.oral_teach_back,
          suppressionNotice: MULTIMODAL_WITHDRAWN_SUPPRESSION_NOTICES.oral_teach_back,
          unavailableReason: null,
          message: null,
        }
      : {
          status: 'ready',
          data: projected,
          withdrawnSourceCount: 0,
          suppressionTitle: null,
          suppressionNotice: null,
          unavailableReason: null,
          message: null,
        }
  }
  catch (error) {
    const isStandard20 = error instanceof Error && error.message.includes('Learn Standard #20')
    return {
      status: 'rejected',
      data: null,
      withdrawnSourceCount: 0,
      suppressionTitle: null,
      suppressionNotice: null,
      unavailableReason: isStandard20 ? 'disclosure_rejected' : 'invalid_envelope',
      message: isStandard20
        ? 'This oral teach-back prompt could not be verified for safe display and has been withheld.'
        : 'This oral teach-back prompt could not be validated.',
    }
  }
}

export function projectSafeOralTeachBackFeedback(
  input: unknown,
  withdrawnCanonicalUrls?: ReadonlySet<string> | ReadonlyArray<string> | null,
): SafeProjectionResult<PublicOralTeachBackFeedback> {
  if (input === null || input === undefined) {
    return {
      status: 'empty',
      data: null,
      withdrawnSourceCount: 0,
      suppressionTitle: null,
      suppressionNotice: null,
      unavailableReason: null,
      message: null,
    }
  }

  try {
    assertCombinedMultimodalStandard20Clean(input, 'Oral teach-back feedback input')
  }
  catch {
    return {
      status: 'rejected',
      data: null,
      withdrawnSourceCount: 0,
      suppressionTitle: null,
      suppressionNotice: null,
      unavailableReason: 'disclosure_rejected',
      message: 'This oral teach-back feedback could not be verified for safe display and has been withheld.',
    }
  }

  if (!isPlainRecord(input)) {
    return {
      status: 'rejected',
      data: null,
      withdrawnSourceCount: 0,
      suppressionTitle: null,
      suppressionNotice: null,
      unavailableReason: 'invalid_envelope',
      message: 'This oral teach-back feedback definition is malformed.',
    }
  }

  const withdrawnList = withdrawnCanonicalUrls ?? undefined

  try {
    if (Object.hasOwn(input, 'availability')) {
      for (const key of Object.keys(input)) {
        if (!PUBLIC_ORAL_FEEDBACK_ALLOWED_KEYS.has(key)) {
          throw new LearnInputValidationError(`Unexpected key "${key}" on public oral teach-back feedback`)
        }
      }
      if (input.availability === 'source_withdrawn_suppressed') {
        if (
          input.contractVersion !== LEARN_M4_MULTIMODAL_CONTRACT_VERSION
          || input.mode !== 'oral_teach_back'
          || input.protocolCode !== 'SPEAK'
          || input.awardsMastery !== false
          || typeof input.feedbackId !== 'string'
          || !STABLE_ID_RE.test(input.feedbackId)
          || typeof input.promptId !== 'string'
          || !STABLE_ID_RE.test(input.promptId)
          || typeof input.conceptId !== 'string'
          || !STABLE_ID_RE.test(input.conceptId)
          || typeof input.provenanceTier !== 'string'
          || !PROVENANCE_TIER_SET.has(input.provenanceTier)
          || typeof input.rightsDependent !== 'boolean'
        ) {
          return {
            status: 'rejected',
            data: null,
            withdrawnSourceCount: 0,
            suppressionTitle: null,
            suppressionNotice: null,
            unavailableReason: 'invalid_envelope',
            message: 'This oral teach-back feedback definition is malformed.',
          }
        }
        const tier = input.provenanceTier as MultimodalProvenanceTier
        const expectedLabel = MULTIMODAL_PROVENANCE_LABELS[tier]
        if (input.provenanceLabel !== undefined && input.provenanceLabel !== expectedLabel) {
          return {
            status: 'rejected',
            data: null,
            withdrawnSourceCount: 0,
            suppressionTitle: null,
            suppressionNotice: null,
            unavailableReason: 'invalid_envelope',
            message: 'This oral teach-back feedback definition is malformed.',
          }
        }
        const count = typeof input.withdrawnSourceCount === 'number' && Number.isInteger(input.withdrawnSourceCount) && input.withdrawnSourceCount > 0
          ? input.withdrawnSourceCount
          : 1
        const clean: PublicOralTeachBackFeedback = {
          contractVersion: LEARN_M4_MULTIMODAL_CONTRACT_VERSION,
          mode: 'oral_teach_back',
          protocolCode: 'SPEAK',
          feedbackId: input.feedbackId,
          promptId: input.promptId,
          conceptId: input.conceptId,
          intelligibilityBand: null,
          organizationBand: null,
          conceptCoverageNotes: [],
          followUpPrompt: null,
          transcriptExcerpt: null,
          awardsMastery: false,
          provenanceTier: tier,
          provenanceLabel: expectedLabel,
          rightsDependent: input.rightsDependent,
          availability: 'source_withdrawn_suppressed',
          withdrawnSourceCount: count,
          suppressionNotice: MULTIMODAL_WITHDRAWN_SUPPRESSION_NOTICES.oral_teach_back,
          sourceDependencies: [],
        }
        assertCombinedMultimodalStandard20Clean(clean, 'Suppressed oral teach-back feedback projection')
        return {
          status: 'suppressed',
          data: clean,
          withdrawnSourceCount: count,
          suppressionTitle: MULTIMODAL_WITHDRAWN_SUPPRESSED_TITLES.oral_teach_back,
          suppressionNotice: MULTIMODAL_WITHDRAWN_SUPPRESSION_NOTICES.oral_teach_back,
          unavailableReason: null,
          message: null,
        }
      }
      if (input.availability !== 'available') {
        return {
          status: 'rejected',
          data: null,
          withdrawnSourceCount: 0,
          suppressionTitle: null,
          suppressionNotice: null,
          unavailableReason: 'invalid_envelope',
          message: 'This oral teach-back feedback has an unsupported availability state.',
        }
      }
      const reconstructed = {
        contractVersion: input.contractVersion,
        mode: input.mode,
        protocolCode: input.protocolCode,
        feedbackId: input.feedbackId,
        promptId: input.promptId,
        conceptId: input.conceptId,
        intelligibilityBand: input.intelligibilityBand,
        organizationBand: input.organizationBand,
        conceptCoverageNotes: input.conceptCoverageNotes,
        followUpPrompt: input.followUpPrompt,
        transcriptExcerpt: input.transcriptExcerpt,
        awardsMastery: input.awardsMastery,
        provenanceTier: input.provenanceTier,
        provenanceLabel: input.provenanceLabel,
        rightsDependent: input.rightsDependent,
        sourceDependencies: input.sourceDependencies,
      }
      const projected = projectPublicOralTeachBackFeedback(reconstructed, withdrawnList)
      assertCombinedMultimodalStandard20Clean(projected, 'Projected public oral teach-back feedback')
      return projected.availability === 'source_withdrawn_suppressed'
        ? {
            status: 'suppressed',
            data: projected,
            withdrawnSourceCount: Math.max(1, projected.withdrawnSourceCount),
            suppressionTitle: MULTIMODAL_WITHDRAWN_SUPPRESSED_TITLES.oral_teach_back,
            suppressionNotice: MULTIMODAL_WITHDRAWN_SUPPRESSION_NOTICES.oral_teach_back,
            unavailableReason: null,
            message: null,
          }
        : {
            status: 'ready',
            data: projected,
            withdrawnSourceCount: 0,
            suppressionTitle: null,
            suppressionNotice: null,
            unavailableReason: null,
            message: null,
          }
    }

    const projected = projectPublicOralTeachBackFeedback(input, withdrawnList)
    assertCombinedMultimodalStandard20Clean(projected, 'Projected public oral teach-back feedback')
    return projected.availability === 'source_withdrawn_suppressed'
      ? {
          status: 'suppressed',
          data: projected,
          withdrawnSourceCount: Math.max(1, projected.withdrawnSourceCount),
          suppressionTitle: MULTIMODAL_WITHDRAWN_SUPPRESSED_TITLES.oral_teach_back,
          suppressionNotice: MULTIMODAL_WITHDRAWN_SUPPRESSION_NOTICES.oral_teach_back,
          unavailableReason: null,
          message: null,
        }
      : {
          status: 'ready',
          data: projected,
          withdrawnSourceCount: 0,
          suppressionTitle: null,
          suppressionNotice: null,
          unavailableReason: null,
          message: null,
        }
  }
  catch (error) {
    const isStandard20 = error instanceof Error && error.message.includes('Learn Standard #20')
    return {
      status: 'rejected',
      data: null,
      withdrawnSourceCount: 0,
      suppressionTitle: null,
      suppressionNotice: null,
      unavailableReason: isStandard20 ? 'disclosure_rejected' : 'invalid_envelope',
      message: isStandard20
        ? 'This oral teach-back feedback could not be verified for safe display and has been withheld.'
        : 'This oral teach-back feedback could not be validated.',
    }
  }
}

function isDrillInputRecord(item: unknown): item is MultimodalDrillCardInputRecord {
  return isPlainRecord(item) && Object.hasOwn(item, 'card')
}

export function projectSafeMaintenanceDrillDeck(
  itemsInput: readonly unknown[] | null | undefined,
  options: {
    readonly nowMs: number
    readonly maxDurationSeconds?: number
    readonly maxCards?: number
    readonly onlyDue?: boolean
    readonly withdrawnCanonicalUrls?: ReadonlySet<string> | ReadonlyArray<string> | null
  },
): SafeProjectionResult<PublicMultimodalDrillDeck> {
  if (itemsInput === null || itemsInput === undefined) {
    return {
      status: 'empty',
      data: null,
      withdrawnSourceCount: 0,
      suppressionTitle: null,
      suppressionNotice: null,
      unavailableReason: null,
      message: null,
    }
  }

  if (!Array.isArray(itemsInput)) {
    return {
      status: 'rejected',
      data: null,
      withdrawnSourceCount: 0,
      suppressionTitle: null,
      suppressionNotice: null,
      unavailableReason: 'invalid_envelope',
      message: 'Maintenance drill items must be a valid array.',
    }
  }

  if (itemsInput.length === 0) {
    return {
      status: 'empty',
      data: null,
      withdrawnSourceCount: 0,
      suppressionTitle: null,
      suppressionNotice: null,
      unavailableReason: null,
      message: null,
    }
  }

  // Enforce Learn Standard #20 across all raw drill candidates + companion explanations BEFORE suppression
  try {
    assertCombinedMultimodalStandard20Clean(itemsInput, 'Maintenance drill deck input')
  }
  catch {
    return {
      status: 'rejected',
      data: null,
      withdrawnSourceCount: 0,
      suppressionTitle: null,
      suppressionNotice: null,
      unavailableReason: 'disclosure_rejected',
      message: 'This maintenance drill deck could not be verified for safe display and has been withheld.',
    }
  }

  const rawCards: unknown[] = []
  const companionByCardId = new Map<string, { readonly conceptLabel: string | null, readonly explanation: string | null }>()

  for (const item of itemsInput) {
    if (isDrillInputRecord(item)) {
      const allowedKeys = new Set(['card', 'conceptLabel', 'explanation'])
      for (const key of Object.keys(item)) {
        if (!allowedKeys.has(key)) {
          return {
            status: 'rejected',
            data: null,
            withdrawnSourceCount: 0,
            suppressionTitle: null,
            suppressionNotice: null,
            unavailableReason: 'invalid_envelope',
            message: 'A maintenance drill item contained an unsupported field.',
          }
        }
      }

      const rawCard = item.card
      if (!isPlainRecord(rawCard) || typeof rawCard.cardId !== 'string') {
        return {
          status: 'rejected',
          data: null,
          withdrawnSourceCount: 0,
          suppressionTitle: null,
          suppressionNotice: null,
          unavailableReason: 'invalid_envelope',
          message: 'A maintenance drill card definition is malformed.',
        }
      }

      let conceptLabel: string | null = null
      if (item.conceptLabel !== undefined) {
        if (typeof item.conceptLabel !== 'string' || !isSafeMicroLabText(item.conceptLabel.trim()) || item.conceptLabel.trim().length === 0) {
          return {
            status: 'rejected',
            data: null,
            withdrawnSourceCount: 0,
            suppressionTitle: null,
            suppressionNotice: null,
            unavailableReason: 'invalid_envelope',
            message: 'A maintenance drill concept label is invalid.',
          }
        }
        conceptLabel = item.conceptLabel.trim()
      }

      let explanation: string | null = null
      if (item.explanation !== undefined) {
        if (typeof item.explanation !== 'string' || !isSafeMicroLabText(item.explanation.trim()) || item.explanation.trim().length < 4) {
          return {
            status: 'rejected',
            data: null,
            withdrawnSourceCount: 0,
            suppressionTitle: null,
            suppressionNotice: null,
            unavailableReason: 'invalid_envelope',
            message: 'A maintenance drill explanation is invalid.',
          }
        }
        explanation = item.explanation.trim()
      }

      rawCards.push(rawCard)
      companionByCardId.set(rawCard.cardId, { conceptLabel, explanation })
    }
    else {
      rawCards.push(item)
    }
  }

  const withdrawnList = options.withdrawnCanonicalUrls ?? undefined

  try {
    const queue = selectMaintenanceDrillQueue(rawCards, {
      nowMs: options.nowMs,
      maxDurationSeconds: options.maxDurationSeconds ?? MAINTENANCE_DRILL_LIMITS.defaultMaxDurationSeconds,
      maxCards: options.maxCards ?? MAINTENANCE_DRILL_LIMITS.defaultMaxCards,
      onlyDue: options.onlyDue === true,
      withdrawnCanonicalUrls: withdrawnList,
    })

    const withdrawnExcludedCount = queue.excludedReasons.filter(r => r.reason === 'source_withdrawn_suppressed').length
    const ineligibleRungExcludedCount = queue.excludedReasons.filter(r => r.reason === 'ineligible_mastery_rung').length

    // Defense-in-depth: re-verify every selected card via projectPublicMaintenanceDrillCard + Phase E eligibility gate
    const rawCardById = new Map<string, unknown>()
    for (const rawCard of rawCards) {
      if (isPlainRecord(rawCard) && typeof rawCard.cardId === 'string') {
        rawCardById.set(rawCard.cardId, rawCard)
      }
    }

    const deckCards: MultimodalDrillDeckItem[] = []
    let additionalSuppressed = 0
    for (const selected of queue.selectedCards) {
      const rawCard = rawCardById.get(selected.cardId)
      if (!rawCard) continue
      const verified = projectPublicMaintenanceDrillCard(rawCard, {
        nowMs: options.nowMs,
        withdrawnCanonicalUrls: withdrawnList,
      })
      if (verified.availability === 'source_withdrawn_suppressed' || verified.prompt === null) {
        additionalSuppressed += 1
        continue
      }
      if (
        !isMasteryRungEligibleForMaintenanceDrill(verified.masteryRung)
        || !isConceptEligibleForMaintenanceDrill({
          masteryRung: verified.masteryRung,
          evidenceAvailability: 'available',
          sourceDependencies: verified.sourceDependencies,
        }, withdrawnList)
      ) {
        continue
      }

      const companion = companionByCardId.get(verified.cardId)
      deckCards.push({
        card: verified,
        conceptLabel: companion?.conceptLabel ?? formatConceptIdAsLabel(verified.conceptId),
        explanation: companion?.explanation ?? null,
      })
    }

    const totalWithdrawn = withdrawnExcludedCount + additionalSuppressed

    if (deckCards.length === 0 && totalWithdrawn > 0) {
      return {
        status: 'suppressed',
        data: null,
        withdrawnSourceCount: totalWithdrawn,
        suppressionTitle: MULTIMODAL_DRILL_SUPPRESSED_TITLE,
        suppressionNotice: MULTIMODAL_WITHDRAWN_SUPPRESSION_NOTICES.maintenance_drill,
        unavailableReason: null,
        message: null,
      }
    }

    const deck: PublicMultimodalDrillDeck = {
      contractVersion: LEARN_M4_MULTIMODAL_CONTRACT_VERSION,
      awardsMastery: false,
      evaluatedAtMs: queue.evaluatedAtMs,
      totalEstimatedSeconds: deckCards.reduce((sum, item) => sum + item.card.estimatedSeconds, 0),
      cards: deckCards,
      excludedCount: queue.excludedCount,
      excludedReasons: queue.excludedReasons,
      withdrawnExcludedCount: totalWithdrawn,
      ineligibleRungExcludedCount,
    }

    if (deckCards.length === 0) {
      return {
        status: 'empty',
        data: deck,
        withdrawnSourceCount: 0,
        suppressionTitle: null,
        suppressionNotice: null,
        unavailableReason: null,
        message: null,
      }
    }

    assertCombinedMultimodalStandard20Clean(deck, 'Projected maintenance drill deck')
    return {
      status: 'ready',
      data: deck,
      withdrawnSourceCount: totalWithdrawn,
      suppressionTitle: null,
      suppressionNotice: null,
      unavailableReason: null,
      message: null,
    }
  }
  catch (error) {
    const isStandard20 = error instanceof Error && error.message.includes('Learn Standard #20')
    return {
      status: 'rejected',
      data: null,
      withdrawnSourceCount: 0,
      suppressionTitle: null,
      suppressionNotice: null,
      unavailableReason: isStandard20 ? 'disclosure_rejected' : 'invalid_envelope',
      message: isStandard20
        ? 'This maintenance drill deck could not be verified for safe display and has been withheld.'
        : 'This maintenance drill deck could not be validated and has been withheld.',
    }
  }
}

export type SafeEligibleDrillItemsResult =
  | { readonly status: 'ok', readonly itemsByCardId: ReadonlyMap<string, MultimodalDrillDeckItem> }
  | { readonly status: 'disclosure_rejected', readonly message: string }
  | { readonly status: 'invalid_envelope', readonly message: string }

/**
 * Verifies every live eligible maintenance drill candidate (unbounded by the 300s
 * session queue duration cap, still bounded by server per-void limits) against
 * Learn Standard #20, live canonical withdrawals, and Phase E mastery rung eligibility.
 * Used to preserve an active capacity-limited drill session's membership across
 * ordinary SM-2 refreshes without ever retaining withdrawn, suppressed, or ineligible cards.
 */
export function projectSafeEligibleMaintenanceDrillItems(
  itemsInput: readonly unknown[] | null | undefined,
  options: {
    readonly nowMs: number
    readonly withdrawnCanonicalUrls?: ReadonlySet<string> | ReadonlyArray<string> | null
  },
): SafeEligibleDrillItemsResult {
  const itemsByCardId = new Map<string, MultimodalDrillDeckItem>()
  if (itemsInput === null || itemsInput === undefined || (Array.isArray(itemsInput) && itemsInput.length === 0)) {
    return { status: 'ok', itemsByCardId }
  }
  if (!Array.isArray(itemsInput)) {
    return { status: 'invalid_envelope', message: 'Eligible maintenance drill items must be a valid array.' }
  }
  try {
    assertCombinedMultimodalStandard20Clean(itemsInput, 'Eligible maintenance drill items')
  }
  catch {
    return {
      status: 'disclosure_rejected',
      message: 'This maintenance drill deck could not be verified for safe display and has been withheld.',
    }
  }

  const withdrawnList = options.withdrawnCanonicalUrls ?? undefined
  for (const item of itemsInput) {
    let rawCard: unknown = item
    let conceptLabel: string | null = null
    let explanation: string | null = null
    if (isDrillInputRecord(item)) {
      const allowedKeys = new Set(['card', 'conceptLabel', 'explanation'])
      for (const key of Object.keys(item)) {
        if (!allowedKeys.has(key)) {
          return { status: 'invalid_envelope', message: 'An eligible maintenance drill item contained an unsupported field.' }
        }
      }
      rawCard = item.card
      if (item.conceptLabel !== undefined) {
        if (typeof item.conceptLabel !== 'string' || !isSafeMicroLabText(item.conceptLabel.trim()) || item.conceptLabel.trim().length === 0) {
          return { status: 'invalid_envelope', message: 'A maintenance drill concept label is invalid.' }
        }
        conceptLabel = item.conceptLabel.trim()
      }
      if (item.explanation !== undefined) {
        if (typeof item.explanation !== 'string' || !isSafeMicroLabText(item.explanation.trim()) || item.explanation.trim().length < 4) {
          return { status: 'invalid_envelope', message: 'A maintenance drill explanation is invalid.' }
        }
        explanation = item.explanation.trim()
      }
    }

    try {
      const verified = projectPublicMaintenanceDrillCard(rawCard, {
        nowMs: options.nowMs,
        withdrawnCanonicalUrls: withdrawnList,
      })
      if (verified.availability !== 'available' || verified.prompt === null) {
        continue
      }
      if (
        !isMasteryRungEligibleForMaintenanceDrill(verified.masteryRung)
        || !isConceptEligibleForMaintenanceDrill({
          masteryRung: verified.masteryRung,
          evidenceAvailability: 'available',
          sourceDependencies: verified.sourceDependencies,
        }, withdrawnList)
      ) {
        continue
      }
      if (!itemsByCardId.has(verified.cardId)) {
        itemsByCardId.set(verified.cardId, {
          card: verified,
          conceptLabel: conceptLabel ?? formatConceptIdAsLabel(verified.conceptId),
          explanation,
        })
      }
    }
    catch {
      return { status: 'invalid_envelope', message: 'An eligible maintenance drill card definition is malformed.' }
    }
  }

  return { status: 'ok', itemsByCardId }
}

// ============================================================================
// Quota Evaluation, Chapter/Citation Mapping & SM-2 Helpers
// ============================================================================

export function createHtmlAudioMediaAdapter(audioEl: HTMLAudioElement): MultimodalAudioMediaAdapter {
  return {
    play: () => {
      if (typeof audioEl.play !== 'function') return undefined
      return audioEl.play()
    },
    pause: () => {
      if (typeof audioEl.pause === 'function') {
        audioEl.pause()
      }
    },
    load: () => {
      if (typeof audioEl.load === 'function') {
        audioEl.load()
      }
    },
    setSrc: (src: string | null) => {
      if (src) {
        if (audioEl.getAttribute('src') !== src) {
          audioEl.setAttribute('src', src)
        }
      }
      else {
        audioEl.removeAttribute('src')
      }
    },
    getSrc: () => audioEl.getAttribute('src'),
    setCurrentTime: (seconds: number) => {
      try {
        audioEl.currentTime = seconds
      }
      catch {
        // Ignore unready / non-writable media environments
      }
    },
    getCurrentTime: () => (Number.isFinite(audioEl.currentTime) ? audioEl.currentTime : 0),
    setPlaybackRate: (rate: number) => {
      try {
        audioEl.playbackRate = rate
      }
      catch {
        // Ignore unready / non-writable media environments
      }
    },
    getPlaybackRate: () => (Number.isFinite(audioEl.playbackRate) ? audioEl.playbackRate : 1),
  }
}

export function resolveRequiredLectureMinutes(lecture: PublicMilestoneLecture): number {
  return Math.max(1, Math.ceil(resolveLectureDurationSeconds(lecture) / 60))
}

export function evaluateSafeAudioQuota(
  quotaInput: AudioMilestoneQuotaInput | null | undefined,
  checkingAccess: boolean,
  projectedLecture?: PublicMilestoneLecture | null,
): MultimodalAudioQuotaView {
  if (checkingAccess) {
    return {
      status: 'pending_access',
      canPlayAudio: false,
      quotaExceeded: false,
      pillText: 'Checking access',
      dotClass: 'bg-[var(--learn-attention)]',
      ctaLabel: 'Checking access…',
      bannerTone: 'attention',
      bannerTitle: 'Checking Studio access',
      bannerCopy: 'Confirming your server-verified Studio tier and monthly audio allowance before enabling playback controls.',
      result: null,
    }
  }

  if (!projectedLecture || projectedLecture.availability !== 'available') {
    return {
      status: 'quota_exceeded',
      canPlayAudio: false,
      quotaExceeded: false,
      pillText: 'Audio brief unavailable',
      dotClass: 'bg-muted-foreground',
      ctaLabel: 'Audio unavailable',
      bannerTone: 'attention',
      bannerTitle: 'Audio brief unavailable',
      bannerCopy: 'Audio playback requires an available projected lecture. The Visual Slide Guide and Maintenance Drill stay ready.',
      result: null,
    }
  }

  const requiredLectureMinutes = resolveRequiredLectureMinutes(projectedLecture)
  const effectiveQuotaInput: AudioMilestoneQuotaInput | null = quotaInput
    ? {
        ...quotaInput,
        requestedDurationMinutes: requiredLectureMinutes,
      }
    : null

  const result = evaluateAudioMilestoneQuota(effectiveQuotaInput)

  if (result.allowed) {
    const suppliedRequested = quotaInput?.requestedDurationMinutes
    if (
      typeof suppliedRequested !== 'number'
      || !Number.isSafeInteger(suppliedRequested)
      || suppliedRequested !== requiredLectureMinutes
    ) {
      return {
        status: 'quota_exceeded',
        canPlayAudio: false,
        quotaExceeded: true,
        pillText: `Quota mismatch · ${requiredLectureMinutes} min lecture`,
        dotClass: 'bg-destructive',
        ctaLabel: 'Quota mismatch',
        bannerTone: 'attention',
        bannerTitle: 'Audio quota authorization mismatch',
        bannerCopy: `Server-confirmed quota authorization does not match this ${requiredLectureMinutes}-minute lecture. The synced transcript, Visual Slide Guide, and Maintenance Drill stay ready.`,
        result: Object.freeze({
          ...result,
          allowed: false,
          reason: 'invalid_quota_input',
          fundingSource: 'none',
          remainingStudioMinutesAfter: result.remainingStudioMinutes,
          remainingMediaPackMinutesAfter: result.remainingMediaPackMinutes,
        }),
      }
    }

    const limit = quotaInput?.studioIncludedMinutesLimit ?? AUDIO_MILESTONE_LECTURE_LIMITS.studioMonthlyIncludedMinutes
    const pillText = result.fundingSource === 'studio_included'
      ? `${result.remainingStudioMinutes} / ${limit} min remaining · Studio`
      : `${result.remainingMediaPackMinutes} min remaining · Media pack`
    return {
      status: 'allowed',
      canPlayAudio: true,
      quotaExceeded: false,
      pillText,
      dotClass: 'bg-green-700 dark:bg-green-400',
      ctaLabel: 'Play',
      bannerTone: null,
      bannerTitle: null,
      bannerCopy: null,
      result,
    }
  }

  switch (result.reason) {
    case 'insufficient_media_minutes': {
      const limit = quotaInput?.studioIncludedMinutesLimit ?? AUDIO_MILESTONE_LECTURE_LIMITS.studioMonthlyIncludedMinutes
      return {
        status: 'quota_exceeded',
        canPlayAudio: false,
        quotaExceeded: true,
        pillText: `${result.remainingStudioMinutes} / ${limit} min · Quota exceeded`,
        dotClass: 'bg-destructive',
        ctaLabel: 'Quota exceeded',
        bannerTone: 'attention',
        bannerTitle: 'Monthly Studio audio quota exceeded',
        bannerCopy: `This ${requiredLectureMinutes}-minute lecture requires more audio minutes than remain in your current allowance. The synced transcript, Visual Slide Guide, and Maintenance Drill stay ready.`,
        result,
      }
    }
    case 'studio_or_media_pack_required':
      return {
        status: 'quota_exceeded',
        canPlayAudio: false,
        quotaExceeded: true,
        pillText: 'Quota exceeded · Studio required',
        dotClass: 'bg-destructive',
        ctaLabel: 'Studio required',
        bannerTone: 'attention',
        bannerTitle: 'Studio tier or media pack required',
        bannerCopy: 'Audio playback requires an active Studio plan or media pack minutes. The synced transcript, Visual Slide Guide, and Maintenance Drill stay ready.',
        result,
      }
    case 'duration_out_of_bounds':
      return {
        status: 'quota_exceeded',
        canPlayAudio: false,
        quotaExceeded: true,
        pillText: 'Duration out of bounds',
        dotClass: 'bg-destructive',
        ctaLabel: 'Playback unavailable',
        bannerTone: 'attention',
        bannerTitle: 'Audio duration out of bounds',
        bannerCopy: 'Audio brief playback requires a lecture duration between 2 and 20 minutes. The synced transcript stays ready.',
        result,
      }
    default:
      return {
        status: 'quota_exceeded',
        canPlayAudio: false,
        quotaExceeded: true,
        pillText: 'Quota exceeded · Unconfirmed',
        dotClass: 'bg-destructive',
        ctaLabel: 'Quota unavailable',
        bannerTone: 'attention',
        bannerTitle: 'Studio audio quota unconfirmed',
        bannerCopy: 'Audio playback stays disabled until server-confirmed Studio allowance is available. The synced transcript stays ready.',
        result,
      }
  }
}

export function resolveLectureDurationSeconds(lecture: PublicMilestoneLecture): number {
  const segmentMax = lecture.transcriptSegments.reduce(
    (max, seg) => Math.max(max, seg.endSeconds),
    0,
  )
  return Math.max(1, segmentMax, lecture.targetDurationMinutes * 60)
}

export function resolveAudioChapters(
  lecture: PublicMilestoneLecture,
  customChapters?: readonly MultimodalAudioChapterInput[] | null,
): readonly MultimodalAudioChapter[] {
  if (customChapters && customChapters.length > 0) {
    const validated: MultimodalAudioChapter[] = []
    for (let i = 0; i < customChapters.length; i++) {
      const parsed = audioChapterInputSchema.safeParse(customChapters[i])
      if (!parsed.success) continue
      validated.push({
        id: parsed.data.id,
        index: validated.length,
        title: parsed.data.title,
        startSeconds: parsed.data.startSeconds,
        endSeconds: parsed.data.endSeconds,
      })
    }
    if (validated.length > 0) {
      return validated
    }
  }

  const segments = lecture.transcriptSegments
  if (segments.length === 0) return []

  const chapters: MultimodalAudioChapter[] = []
  const maxChapters = Math.min(5, segments.length)
  const chunkSize = Math.ceil(segments.length / maxChapters)
  for (let i = 0; i < segments.length; i += chunkSize) {
    const group = segments.slice(i, i + chunkSize)
    const first = group[0]!
    const last = group[group.length - 1]!
    const chapterIdx = chapters.length
    const conceptId = lecture.conceptIds[chapterIdx]
    chapters.push({
      id: `ch-${chapterIdx + 1}`,
      index: chapterIdx,
      title: conceptId ? formatConceptIdAsLabel(conceptId) : `Part ${chapterIdx + 1}`,
      startSeconds: first.startSeconds,
      endSeconds: last.endSeconds,
    })
  }
  return chapters
}

export function resolveActiveTranscriptSegmentIndex(
  segments: readonly AudioLectureTranscriptSegment[],
  currentSeconds: number,
): number {
  if (segments.length === 0) return -1
  for (let i = segments.length - 1; i >= 0; i--) {
    if (currentSeconds >= segments[i]!.startSeconds) return i
  }
  return 0
}

export function resolveActiveAudioChapter(
  chapters: readonly MultimodalAudioChapter[],
  currentSeconds: number,
): MultimodalAudioChapter | null {
  if (chapters.length === 0) return null
  for (let i = chapters.length - 1; i >= 0; i--) {
    if (currentSeconds >= chapters[i]!.startSeconds) return chapters[i]!
  }
  return chapters[0] ?? null
}

export function resolveCitationNumbers(
  citedUrls: readonly string[] | undefined,
  sourceDependencies: readonly MicroLabSourceDependency[],
): readonly number[] {
  if (!citedUrls || citedUrls.length === 0 || sourceDependencies.length === 0) return []
  const indexByNormalized = new Map<string, number>()
  sourceDependencies.forEach((dep, idx) => {
    indexByNormalized.set(normalizeCanonicalSourceUrl(dep.canonicalUrl), idx + 1)
  })
  const resolved: number[] = []
  const seen = new Set<number>()
  for (const url of citedUrls) {
    const num = indexByNormalized.get(normalizeCanonicalSourceUrl(url))
    if (num !== undefined && !seen.has(num)) {
      seen.add(num)
      resolved.push(num)
    }
  }
  return resolved
}

export function toggleSlideTextFallbackState(currentEnabled: boolean): boolean {
  const transition = validateActiveViewingTransition('watching_or_reading', 'text_fallback', {
    textFallbackEnabled: currentEnabled,
  })
  return transition.valid ? transition.textFallbackEnabled : !currentEnabled
}

export function previewMaintenanceDrillSm2Options(
  card: PublicMaintenanceDrillCard,
  reviewedAtMs: number,
): readonly MultimodalSm2RatingOption[] {
  const rawPreviews = SM2_RATING_META.map((meta) => {
    const preview = computeMaintenanceDrillNextReview({
      quality: meta.quality,
      repetitions: card.repetitions,
      intervalDays: card.intervalDays,
      easeFactor: card.easeFactor,
      reviewedAtMs,
      masteryRung: card.masteryRung,
    })
    return { meta, preview }
  })

  const goodPreview = rawPreviews.find(entry => entry.meta.id === 'good')?.preview

  return rawPreviews.map(({ meta, preview }) => {
    const unit = preview.intervalDays === 1 ? 'day' : 'days'
    const showEaseTiebreaker = meta.id === 'easy'
      && goodPreview !== undefined
      && preview.intervalDays === goodPreview.intervalDays
      && preview.easeFactor !== goodPreview.easeFactor
    return {
      id: meta.id,
      label: meta.label,
      quality: meta.quality,
      nextIntervalDays: preview.intervalDays,
      subtitle: showEaseTiebreaker
        ? `Review in ${preview.intervalDays} ${unit} · Ease ${preview.easeFactor.toFixed(2)}`
        : `Review in ${preview.intervalDays} ${unit}`,
      preview,
    }
  })
}

export function applyMaintenanceDrillRating(
  item: MultimodalDrillDeckItem,
  rating: MultimodalSm2RatingId,
  reviewedAtMs: number,
): MultimodalDrillRatedEvent {
  const meta = SM2_RATING_META.find(entry => entry.id === rating) ?? SM2_RATING_META[1]!
  const result = computeMaintenanceDrillNextReview({
    quality: meta.quality,
    repetitions: item.card.repetitions,
    intervalDays: item.card.intervalDays,
    easeFactor: item.card.easeFactor,
    reviewedAtMs,
    masteryRung: item.card.masteryRung,
  })
  const unit = result.intervalDays === 1 ? 'day' : 'days'
  return {
    cardId: item.card.cardId,
    conceptId: item.card.conceptId,
    conceptLabel: item.conceptLabel,
    masteryRung: item.card.masteryRung,
    rating: meta.id,
    result,
    summaryNote: `Scheduled "${item.conceptLabel}" in ${result.intervalDays} ${unit} · Ungraded maintenance`,
  }
}

export {
  MULTIMODAL_PROVENANCE_LABELS,
  MULTIMODAL_WITHDRAWN_SUPPRESSED_TITLES,
  MULTIMODAL_WITHDRAWN_SUPPRESSION_NOTICES,
}
