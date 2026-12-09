import {
  HAS_PHASE_G_CAPABILITIES,
  LEARN_PHASE_G_CAPABILITIES,
} from '~~/shared/learn-phase-g-capabilities'
import {
  T2_REQUIRED_LABEL,
  canPromoteToT0,
  canSatisfyMasteryOrAssessment,
  canonicalizeDiscoveryUrl,
  validateT2TeachingBlock,
  type AllowedT2TeachingUse,
  type ProvenanceTier,
  type T2ValidationResult,
} from '~~/shared/learn-phase-g-discovery'

export type EmptyKbWorkspaceStage =
  | 'empty'
  | 'discovery'
  | 'lesson'
  | 'not-measurable'
  | 'recovery'

export type EmptyKbEntryMode = 'direct' | 'scope'

export const EMPTY_KB_FAMILIARITY_OPTIONS = Object.freeze([
  'First time seeing this',
  'Heard the terms',
  'Applying in class',
] as const)

export type EmptyKbFamiliarity = typeof EMPTY_KB_FAMILIARITY_OPTIONS[number]

export type VoidIntentState = {
  title: string
  familiarity: EmptyKbFamiliarity
  focus: string
}

export type DiscoveryPhase = 'searching' | 'auto-opened'

export type DiscoveryLaneId = 'shared_packs' | 'open_oer' | 'citations' | 'web_search'

export type DiscoveryLaneStatus =
  | 'completed'
  | 'active'
  | 'pending'
  | 'held_back'
  | 'skipped'
  | 'exhausted'
  | 'error'

export type DiscoveryLaneState = {
  id: DiscoveryLaneId
  label: string
  status: DiscoveryLaneStatus
  detail: string
  searchingDetail?: string
}

export type LessonSourceItem = {
  id: string
  tier: 'T0' | 'T1'
  citationLabel: string
  promotedCitationLabel?: string
  title: string
  shortTitle: string
  displayHost: string
  url: string
  license?: string
  statusNote: string
  promotedStatusNote?: string
  canUndo?: boolean
  hasEntailmentVerifiedT0Block?: boolean
  excerptRedacted?: boolean
}

export type T0TeachingBlock = {
  id: string
  tier: 'T0'
  sourceId: string
  heading: string
  bodyBeforeCitation: string
  citedAnchorWord: string
  passage: string
  verifiedLabel: string
}

export type T1TeachingBlock = {
  id: string
  tier: 'T1'
  sourceId: string
  heading: string
  bodyBeforeCitation: string
  citedAnchorWord: string
  passage: string
  fetchedLabel: string
  acceptedLabel: string
  inlineAcceptCopy: string
}

export type T2TeachingBlock = {
  id: string
  tier: 'T2'
  useKind: AllowedT2TeachingUse
  label: string
  boundaryNote: string
  heading?: string
  paragraphs: readonly string[]
  footerLeft?: string
  footerRight?: string
}

export type LessonTeachingBlock = T0TeachingBlock | T1TeachingBlock | T2TeachingBlock

export type ExploratoryPracticeModel = {
  heading: string
  description: string
  prompt: string
  placeholder: string
  savedLabel: string
  savedBody: string
}

export type RecoveryScenario = 'budget' | 'timeout' | 'rights'

export type RecoveryContentModel = {
  removedSourceName: string
  monthlyCapNote?: string
}

export const EMPTY_KB_AUTO_OPEN_DELAY_MS = 3_000

/**
 * Default-off capability gate (#642). Always false while
 * HAS_PHASE_G_CAPABILITIES is false so production Learn pages have zero
 * visible or behavioral change.
 */
export function isEmptyKbProvenanceEnabled(): boolean {
  return HAS_PHASE_G_CAPABILITIES && LEARN_PHASE_G_CAPABILITIES.discoveryWaterfall
}

/**
 * ADR-0009 promotion guard: only fetched T1 candidates may be promoted to T0.
 * T2 model bridges can never be promoted into accepted study sources.
 */
export function canPromoteSourceToT0(tier: ProvenanceTier): boolean {
  return canPromoteToT0(tier)
}

/**
 * ADR-0009 & Learn Standard #20 mastery guard: mastery measurement is strictly
 * impossible without at least one accepted T0 source backing T0 evidence.
 */
export function canAwardMasteryForWorkspace(input: {
  acceptedT0Count: number
  hasT0EvidenceBlock: boolean
}): boolean {
  if (!Number.isFinite(input.acceptedT0Count) || input.acceptedT0Count <= 0) {
    return false
  }
  if (!input.hasT0EvidenceBlock) {
    return false
  }
  return canSatisfyMasteryOrAssessment('T0')
}

/**
 * Validates that any T2 block rendered in the Evidence Strip obeys ADR-0009:
 * explicit "not source-checked" label, permitted teaching scaffold use,
 * no mastery or evidence credit, and no silent blending with T0/T1.
 */
export function validateRenderableT2Block(block: T2TeachingBlock | null | undefined): T2ValidationResult {
  const normalizedLabel = typeof block?.label === 'string' ? block.label.trim().toLowerCase() : ''
  const startsWithRequiredPhrase = normalizedLabel.startsWith(T2_REQUIRED_LABEL)
  return validateT2TeachingBlock({
    tier: 'T2',
    useKind: typeof block?.useKind === 'string' ? block.useKind : '',
    label: startsWithRequiredPhrase ? T2_REQUIRED_LABEL : '',
    awardsMastery: false,
    countsAsEvidence: false,
    separateTierLabels: true,
  })
}

/**
 * Ensures external citation links only render safe canonical https:// public URLs.
 */
export function sanitizeExternalSourceUrl(rawUrl: string): string | null {
  return canonicalizeDiscoveryUrl(rawUrl)
}

export function formatVoidTitle(rawTitle: string): string {
  const trimmed = rawTitle.trim()
  return trimmed.length > 0 ? trimmed : 'Untitled study Void'
}

export function formatVoidFocusLine(rawFocus: string): string {
  const trimmed = rawFocus.trim()
  return trimmed.length > 0 ? `Focus: ${trimmed}` : 'General overview'
}

export function formatCountLabel(count: number, singular: string, plural = `${singular}s`): string {
  return `${count} ${count === 1 ? singular : plural}`
}

// ============================================================================
// Warm Focus semantic Tailwind class tokens (zero raw hex, raw amber, or style blocks)
// ============================================================================

export const EVIDENCE_STRIP_FOCUS_RING
  = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--learn-focus-ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-background forced-colors:focus-visible:outline-2 forced-colors:focus-visible:outline-offset-2 forced-colors:focus-visible:outline-[Highlight] forced-colors:focus-visible:ring-0'

export const EVIDENCE_STRIP_BTN_PRIMARY
  = `inline-flex min-h-11 max-w-full items-center justify-center gap-2 rounded-2xl bg-primary px-4.5 py-2 text-center text-sm font-semibold leading-[1.3] text-primary-foreground transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50 motion-reduce:transition-none max-[360px]:gap-1.5 max-[360px]:px-3 max-[360px]:text-[13px] ${EVIDENCE_STRIP_FOCUS_RING}`

export const EVIDENCE_STRIP_BTN_OUTLINE
  = `inline-flex min-h-11 max-w-full items-center justify-center gap-2 rounded-2xl border border-input bg-transparent px-3.5 py-2 text-center text-[13px] font-medium leading-[1.3] text-foreground transition-colors hover:bg-secondary disabled:cursor-not-allowed disabled:opacity-50 motion-reduce:transition-none aria-pressed:border-primary aria-pressed:bg-[var(--learn-evidence)] aria-pressed:font-semibold ${EVIDENCE_STRIP_FOCUS_RING}`

export const EVIDENCE_STRIP_BTN_GHOST
  = `inline-flex min-h-11 max-w-full items-center justify-center gap-1.5 rounded-xl px-3 py-2 text-center text-[13px] font-medium leading-[1.3] text-foreground transition-colors hover:bg-secondary disabled:cursor-not-allowed disabled:opacity-50 motion-reduce:transition-none ${EVIDENCE_STRIP_FOCUS_RING}`

export const EVIDENCE_STRIP_BTN_ICON
  = `inline-flex min-h-11 min-w-11 items-center justify-center rounded-xl p-2 text-foreground transition-colors hover:bg-secondary disabled:cursor-not-allowed disabled:opacity-50 motion-reduce:transition-none ${EVIDENCE_STRIP_FOCUS_RING}`

export const EVIDENCE_STRIP_CHOICE_CHIP_BASE
  = `inline-flex min-h-11 max-w-full items-center gap-1.5 rounded-xl border px-3 py-1.5 text-left text-[13px] font-medium leading-[1.35] text-foreground transition-colors disabled:cursor-not-allowed disabled:opacity-50 motion-reduce:transition-none ${EVIDENCE_STRIP_FOCUS_RING}`

export const EVIDENCE_STRIP_CHOICE_CHIP_SELECTED
  = 'border-primary bg-[var(--learn-evidence)] font-semibold'

export const EVIDENCE_STRIP_CHOICE_CHIP_UNSELECTED
  = 'border-input bg-card hover:bg-secondary'

export const EVIDENCE_STRIP_SEG_CONTAINER
  = 'inline-flex self-start max-w-full flex-wrap overflow-hidden rounded-xl border border-input bg-background max-[440px]:w-full'

export const EVIDENCE_STRIP_SEG_BTN_BASE
  = `inline-flex min-h-11 max-w-full items-center justify-center whitespace-normal border-r border-border px-3.5 py-1.5 text-left text-[13px] leading-[1.35] transition-colors last:border-r-0 max-[440px]:flex-[1_1_100%] max-[440px]:justify-start max-[440px]:border-r-0 max-[440px]:border-b max-[440px]:last:border-b-0 motion-reduce:transition-none ${EVIDENCE_STRIP_FOCUS_RING}`

export const EVIDENCE_STRIP_SEG_BTN_ACTIVE
  = 'border-b-2 border-b-primary bg-[var(--learn-evidence)] font-semibold text-foreground'

export const EVIDENCE_STRIP_SEG_BTN_INACTIVE
  = 'font-medium text-muted-foreground hover:bg-secondary/60 hover:text-foreground'

export const EVIDENCE_STRIP_INPUT
  = `min-h-11 w-full rounded-xl border border-input bg-background px-3 py-2.5 text-sm leading-[1.5] text-foreground placeholder:text-muted-foreground disabled:cursor-not-allowed disabled:opacity-50 ${EVIDENCE_STRIP_FOCUS_RING}`

export const EVIDENCE_STRIP_TEXTAREA
  = `min-h-[88px] w-full resize-y rounded-xl border border-input bg-background px-3 py-2.5 text-sm leading-[1.5] text-foreground placeholder:text-muted-foreground disabled:cursor-not-allowed disabled:opacity-50 ${EVIDENCE_STRIP_FOCUS_RING}`

export const EVIDENCE_STRIP_CITE_PILL_T0
  = `ml-1 inline-flex min-h-[26px] min-w-[28px] items-center justify-center rounded-lg bg-primary px-[7px] align-baseline font-inter text-xs font-semibold leading-none text-primary-foreground transition-opacity hover:opacity-90 motion-reduce:transition-none ${EVIDENCE_STRIP_FOCUS_RING}`

export const EVIDENCE_STRIP_CITE_PILL_T1
  = `ml-1 inline-flex min-h-[26px] min-w-[28px] items-center justify-center rounded-lg border border-input bg-background px-2 align-baseline font-inter text-xs font-medium leading-none text-foreground transition-colors hover:bg-secondary motion-reduce:transition-none ${EVIDENCE_STRIP_FOCUS_RING}`

export const EVIDENCE_STRIP_SOURCE_LINK
  = `inline-flex min-h-[26px] min-w-0 max-w-full items-center gap-[5px] [overflow-wrap:anywhere] font-inter text-xs font-medium leading-normal text-foreground underline decoration-input underline-offset-[3px] transition-colors hover:decoration-primary motion-reduce:transition-none ${EVIDENCE_STRIP_FOCUS_RING}`
