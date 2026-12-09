import {
  HAS_PHASE_E_CAPABILITIES,
  LEARN_PHASE_E_CAPABILITIES,
} from '~~/shared/learn-phase-e-capabilities'
import { getErrorMessage } from '~~/shared/errors'
import {
  LEARN_TODAY_FALLBACK_HREF,
  safeOpenCheckHref,
} from '#shared/learn-open-check-destination'
import type {
  AdaptiveMisconceptionTag,
  ConceptProofDetailV1,
  ConfidenceCalibrationLabelV1,
  FreshConceptCheckResultV1,
  HowYoureLearningIndexItemV1,
  PreferenceControlEntryV1,
  ProofAssistanceLabelV1,
  ProofCheckKindV1,
  ProofCheckVerdictLabelV1,
  ProofOpenCheckNavigationV1,
  ProofUnavailableReasonV1,
  ProofWorkExcerptV1,
  SupportSignalLevelV1,
  SupportUnavailableReasonV1,
} from '~~/shared/learn-v2-proof-of-learning'
import {
  LEARN_LEARNER_MODEL_LIMITS,
  type LearnExplicitPace,
  type LearnExplicitPreferenceKey,
  type LearnSupportAvailability,
} from '~~/shared/learn-v2-learner-model'
import type {
  LearnConceptMappingRelation,
  LearnConceptMappingState,
  LearnConceptSubjectKind,
} from '~~/shared/learn-concept-identity'
import type { LearnMasteryLadderRung } from '~~/shared/learn-v2-mastery-ladder'

export type HowYoureLearningSection = 'knowledge' | 'support' | 'preferences'
export type HowYoureLearningTone = 'success' | 'primary' | 'attention' | 'error' | 'muted'
export type HowYoureLearningStatusIcon =
  | 'check-circle'
  | 'shield-check'
  | 'circle-alert'
  | 'circle-dot'
  | 'circle-pause'
  | 'flag'
  | 'ban'
  | 'clock'

export const HOW_YOURE_LEARNING_FOCUS_RING
  = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--learn-focus-ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-background forced-colors:focus-visible:outline-2 forced-colors:focus-visible:outline-offset-2 forced-colors:focus-visible:outline-[Highlight] forced-colors:focus-visible:ring-0'

export const HOW_YOURE_LEARNING_BUTTON_PRIMARY
  = `inline-flex min-h-11 items-center justify-center gap-2 rounded-2xl bg-primary px-4 py-2 text-sm font-semibold leading-[1.3] text-primary-foreground transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50 motion-reduce:transition-none ${HOW_YOURE_LEARNING_FOCUS_RING}`

export const HOW_YOURE_LEARNING_BUTTON_OUTLINE
  = `inline-flex min-h-11 items-center justify-center gap-2 rounded-2xl border border-input bg-transparent px-3.5 py-2 text-[13px] font-medium leading-[1.3] text-foreground transition-colors hover:bg-secondary disabled:cursor-not-allowed disabled:opacity-50 motion-reduce:transition-none ${HOW_YOURE_LEARNING_FOCUS_RING}`

export const HOW_YOURE_LEARNING_BUTTON_DANGER_OUTLINE
  = `inline-flex min-h-11 items-center justify-center gap-2 rounded-2xl border border-destructive bg-transparent px-3.5 py-2 text-[13px] font-medium leading-[1.3] text-foreground transition-colors hover:bg-destructive/10 disabled:cursor-not-allowed disabled:opacity-50 motion-reduce:transition-none ${HOW_YOURE_LEARNING_FOCUS_RING}`

export const HOW_YOURE_LEARNING_BUTTON_GHOST
  = `inline-flex min-h-11 items-center justify-center gap-1.5 rounded-xl px-3 py-2 text-[13px] font-medium leading-[1.3] text-foreground transition-colors hover:bg-secondary disabled:cursor-not-allowed disabled:opacity-50 motion-reduce:transition-none ${HOW_YOURE_LEARNING_FOCUS_RING}`

export const HOW_YOURE_LEARNING_CHOICE_CHIP_BASE
  = `inline-flex min-h-11 items-center justify-center rounded-xl border px-3.5 py-2 text-[13px] leading-[1.3] transition-colors disabled:cursor-not-allowed disabled:opacity-50 motion-reduce:transition-none ${HOW_YOURE_LEARNING_FOCUS_RING}`

export const HOW_YOURE_LEARNING_CHOICE_CHIP_SELECTED
  = 'border-primary bg-[var(--learn-evidence)] font-semibold text-foreground'

export const HOW_YOURE_LEARNING_CHOICE_CHIP_UNSELECTED
  = 'border-input bg-background font-medium text-foreground hover:bg-secondary'

export const HOW_YOURE_LEARNING_TEXT_INPUT
  = `min-h-11 w-full rounded-xl border border-input bg-background px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground disabled:cursor-not-allowed disabled:opacity-50 ${HOW_YOURE_LEARNING_FOCUS_RING}`

export function isHowYoureLearningEnabled(): boolean {
  return HAS_PHASE_E_CAPABILITIES && LEARN_PHASE_E_CAPABILITIES.proofOfLearningUi
}

const utcLongDateFormatter = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  year: 'numeric',
  timeZone: 'UTC',
})

const utcShortDateFormatter = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  timeZone: 'UTC',
})

function parseUtcDateString(utcDate: string | null | undefined): number | null {
  if (!utcDate) return null
  const match = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(utcDate)
  if (!match) return null
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const utcMs = Date.UTC(year, month - 1, day)
  return Number.isFinite(utcMs) ? utcMs : null
}

export function formatUtcDateLabel(utcDate: string | null | undefined): string | null {
  const ms = parseUtcDateString(utcDate)
  if (ms === null) return null
  return utcLongDateFormatter.format(ms)
}

export function formatUtcShortDate(utcDate: string | null | undefined): string | null {
  const ms = parseUtcDateString(utcDate)
  if (ms === null) return null
  return utcShortDateFormatter.format(ms)
}

export function formatMasteryRungLabel(rung: LearnMasteryLadderRung): string {
  switch (rung) {
    case 'unseen':
      return 'Unseen'
    case 'practising':
      return 'Practising'
    case 'independent':
      return 'Independent'
    case 'retained':
      return 'Retained'
    case 'needs_review':
      return 'Needs review'
  }
}

export function masteryRungTone(rung: LearnMasteryLadderRung): HowYoureLearningTone {
  switch (rung) {
    case 'retained':
      return 'success'
    case 'independent':
      return 'primary'
    case 'needs_review':
      return 'attention'
    case 'practising':
    case 'unseen':
      return 'muted'
  }
}

export function masteryRungIcon(rung: LearnMasteryLadderRung): HowYoureLearningStatusIcon {
  switch (rung) {
    case 'retained':
      return 'check-circle'
    case 'independent':
      return 'shield-check'
    case 'needs_review':
      return 'circle-alert'
    case 'practising':
    case 'unseen':
      return 'circle-dot'
  }
}

export function formatIndexItemIconState(item: HowYoureLearningIndexItemV1): {
  iconKind: HowYoureLearningStatusIcon
  tone: HowYoureLearningTone
  title: string
} {
  if (item.badges.hasOpenCheck || item.badges.proofUnavailableReason === 'open_check') {
    return { iconKind: 'circle-pause', tone: 'attention', title: 'Check open' }
  }
  if (item.badges.hasOpenDispute || item.badges.proofUnavailableReason === 'open_dispute') {
    return { iconKind: 'flag', tone: 'error', title: 'Open dispute' }
  }
  if (item.badges.sourceRemoved || item.badges.proofUnavailableReason === 'source_removed') {
    return { iconKind: 'ban', tone: 'error', title: 'Source removed' }
  }
  if (item.badges.t2Only || item.badges.proofUnavailableReason === 'no_t0_source') {
    return { iconKind: 'circle-dot', tone: 'muted', title: 'No T0 source' }
  }
  if (item.badges.proofUnavailableReason === 'model_paused') {
    return { iconKind: 'circle-pause', tone: 'attention', title: 'Personalization paused' }
  }
  if (item.badges.isStale || item.badges.proofUnavailableReason === 'stale') {
    return { iconKind: 'clock', tone: 'attention', title: 'Stale' }
  }
  return {
    iconKind: masteryRungIcon(item.ladderRung),
    tone: masteryRungTone(item.ladderRung),
    title: formatMasteryRungLabel(item.ladderRung),
  }
}

export function indexItemTone(item: HowYoureLearningIndexItemV1): HowYoureLearningTone {
  return formatIndexItemIconState(item).tone
}

export function formatKnowledgeUncertaintyLabel(
  uncertainty: ConceptProofDetailV1['knowledgeEstimate']['uncertainty'],
): string {
  switch (uncertainty) {
    case 'ready':
      return 'Ready'
    case 'mixed':
      return 'Mixed'
    case 'sparse':
      return 'Sparse'
    case 'stale':
      return 'Stale'
    case 'unknown':
      return 'Unknown'
    case 'unavailable':
      return 'Unavailable'
  }
}

export function formatKnowledgeEstimateSummary(
  estimate: ConceptProofDetailV1['knowledgeEstimate'],
): string {
  if (estimate.withheldByOpenCheck) {
    return 'Paused · check open'
  }
  if (estimate.withheldByOpenDispute) {
    return 'Unavailable · withheld during open dispute'
  }
  if (estimate.withheldByModelPaused) {
    return 'Unavailable · personalization paused'
  }
  if (estimate.uncertainty === 'ready') {
    switch (estimate.direction) {
      case 'more_passes':
        return 'Ready · more passes than failures'
      case 'balanced':
        return 'Ready · balanced recent results'
      case 'more_failures':
        return 'Ready · more failures than passes'
      case 'none':
        return 'Ready'
    }
  }
  switch (estimate.uncertainty) {
    case 'mixed':
      return 'Mixed · pass & failure within 30 days'
    case 'sparse':
      return 'Sparse · no direction hint yet'
    case 'stale':
      return estimate.freshnessBucket === 'over_90_days'
        ? 'Stale · over 90 days since latest check'
        : 'Stale · over 30 days since latest check'
    case 'unknown':
      return 'Unknown · no verified T0 evidence yet'
    case 'unavailable':
      return 'Unavailable'
  }
}

export function formatEvidenceBasisHeading(detail: ConceptProofDetailV1): string {
  if (detail.masteryLadder.rung === 'needs_review') {
    return 'To re-establish Independent'
  }
  if (detail.masteryLadder.rung === 'independent' && detail.masteryLadder.nextRetainedWindowUtcDate) {
    return 'Next Retained window'
  }
  if (detail.masteryLadder.rung === 'practising') {
    return 'Unassisted passes'
  }
  return 'Evidence basis'
}

export function formatEvidenceBasisSummary(detail: ConceptProofDetailV1): string {
  const { masteryLadder } = detail
  const indCount = masteryLadder.independentPassUtcDates.length
  const retCount = masteryLadder.retainedPassUtcDates.length

  if (masteryLadder.rung === 'needs_review') {
    return '3 fresh unseen passes (3rd after 24h)'
  }
  if (masteryLadder.rung === 'retained') {
    const indPart = indCount > 0 ? `${indCount} Independent` : 'Independent verified'
    const retPart = retCount > 0 ? `${retCount} spaced check${retCount === 1 ? '' : 's'}` : 'spaced retention verified'
    return `${indPart} + ${retPart}`
  }
  if (masteryLadder.rung === 'independent') {
    if (masteryLadder.nextRetainedWindowUtcDate) {
      const formatted = formatUtcShortDate(masteryLadder.nextRetainedWindowUtcDate)
      return formatted ? `Opens ${formatted} (7+ days)` : '7+ days after Independent'
    }
    return indCount > 0
      ? `${indCount} unassisted unseen pass${indCount === 1 ? '' : 'es'}`
      : 'Independent verified on unseen cases'
  }
  if (masteryLadder.rung === 'practising') {
    return `${indCount} of 3 unseen cases`
  }
  return 'No unassisted checks yet'
}

export function formatDetailStatusPill(detail: ConceptProofDetailV1): {
  label: string
  tone: HowYoureLearningTone
  iconKind: HowYoureLearningStatusIcon
} {
  if (detail.openCheck.isOpen || detail.proofComparison.unavailableReason === 'open_check') {
    return { label: 'Check open', tone: 'attention', iconKind: 'circle-pause' }
  }
  if (detail.proofComparison.unavailableReason === 'open_dispute' || detail.openDisputes.length > 0) {
    return { label: 'Unavailable · Disputed', tone: 'error', iconKind: 'flag' }
  }
  if (detail.sourceLineage.sourceRemoved || detail.proofComparison.unavailableReason === 'source_removed') {
    return { label: 'Source removed', tone: 'error', iconKind: 'ban' }
  }
  if (detail.sourceLineage.t2Only || !detail.sourceLineage.hasT0Source || detail.proofComparison.unavailableReason === 'no_t0_source') {
    return { label: 'Unknown · No T0 source', tone: 'muted', iconKind: 'circle-dot' }
  }
  if (detail.knowledgeEstimate.withheldByModelPaused || detail.proofComparison.unavailableReason === 'model_paused') {
    return { label: `${formatMasteryRungLabel(detail.masteryLadder.rung)} · Paused`, tone: 'attention', iconKind: 'circle-pause' }
  }
  if (detail.knowledgeEstimate.uncertainty === 'stale' || detail.proofComparison.unavailableReason === 'stale') {
    return { label: `${formatMasteryRungLabel(detail.masteryLadder.rung)} · Stale`, tone: 'attention', iconKind: 'clock' }
  }
  return {
    label: formatMasteryRungLabel(detail.masteryLadder.rung),
    tone: masteryRungTone(detail.masteryLadder.rung),
    iconKind: masteryRungIcon(detail.masteryLadder.rung),
  }
}

export function formatCheckKindLabel(kind: ProofCheckKindV1): string {
  switch (kind) {
    case 'measurement_cold':
      return 'Cold response'
    case 'measurement_delayed':
      return 'Delayed check'
    case 'independent_application':
      return 'Unassisted check'
    case 'retained_transfer':
      return 'Spaced retention check'
    case 'calibration':
      return 'Calibration check'
    case 'practice':
      return 'Practice response'
  }
}

export function formatVerdictLabel(verdict: ProofCheckVerdictLabelV1): string {
  switch (verdict) {
    case 'passed':
      return 'Passed'
    case 'did_not_meet_criteria':
      return 'Did not meet criteria'
    case 'sealed_pending':
      return 'Sealed · scoring pending'
    case 'recorded':
      return 'Sealed'
  }
}

export function formatAssistanceLabel(assistance: ProofAssistanceLabelV1): string {
  switch (assistance) {
    case 'unassisted':
      return 'Unassisted'
    case 'assisted':
      return 'Assisted'
    case 'unknown':
      return 'Assistance unrecorded'
  }
}

export function formatExcerptHeader(work: ProofWorkExcerptV1): string {
  const parts: string[] = [formatCheckKindLabel(work.checkKind)]
  const shortDate = formatUtcShortDate(work.utcDate)
  if (shortDate) parts.push(`${shortDate} (UTC)`)
  if (work.role === 'later') {
    const assist = work.assistanceLabel === 'unassisted' ? 'Unassisted, sealed' : 'Sealed'
    parts.push(work.verdict === 'did_not_meet_criteria' ? 'Did not meet criteria' : assist)
  } else {
    parts.push('Sealed')
  }
  return parts.join(' · ')
}

export function formatDisputeReasonLabel(reasonCode: string): string {
  switch (reasonCode) {
    case 'owner_dispute_result':
      return 'Result disputed'
    case 'owner_dispute_assistance':
      return 'Assistance record disputed'
    case 'owner_dispute_support':
      return 'Support observation disputed'
    case 'owner_dispute_observation_link':
      return 'Evidence link disputed'
    case 'owner_dispute_concept_target':
      return 'Concept record disputed'
    default: {
      const normalized = reasonCode.replace(/[_-]+/g, ' ').trim()
      if (!normalized) return 'Record disputed'
      return normalized.charAt(0).toUpperCase() + normalized.slice(1)
    }
  }
}

export function buildWhatChangedSummary(
  cold: ProofWorkExcerptV1,
  later: ProofWorkExcerptV1,
): string {
  const coldDate = formatUtcShortDate(cold.utcDate) ?? cold.utcDate
  const laterDate = formatUtcShortDate(later.utcDate) ?? later.utcDate
  const daySpan = Math.max(0, Math.round((later.acceptedAtUtcMs - cold.acceptedAtUtcMs) / 86_400_000))
  const spanSuffix = daySpan > 0 ? ` (${daySpan} day${daySpan === 1 ? '' : 's'} later)` : ''

  if (cold.bodyStatus === 'purged' && later.bodyStatus === 'purged') {
    const coldVerdict = formatVerdictLabel(cold.verdict).toLowerCase()
    const laterVerdict = formatVerdictLabel(later.verdict).toLowerCase()
    return `Written response text was purged under retention settings; verified sealed outcomes remain from ${coldDate} UTC (${coldVerdict}) and ${laterDate} UTC (${laterVerdict})${spanSuffix}.`
  }

  if (later.verdict === 'passed' && later.assistanceLabel === 'unassisted') {
    return `Compared your initial sealed cold response (${coldDate} UTC) with a passed unassisted check on ${laterDate} UTC${spanSuffix}.`
  }
  if (later.verdict === 'did_not_meet_criteria') {
    return `Compared your initial sealed cold response (${coldDate} UTC) with your later check on ${laterDate} UTC${spanSuffix}, which did not meet criteria.`
  }
  if (later.verdict === 'sealed_pending') {
    return `Both your initial sealed cold response (${coldDate} UTC) and later check (${laterDate} UTC${spanSuffix}) are sealed while scoring completes.`
  }
  return `Recorded both your initial sealed cold response (${coldDate} UTC) and your later sealed check (${laterDate} UTC${spanSuffix}).`
}

export function resolveProofOpenCheckHref(openCheck: ProofOpenCheckNavigationV1 | null | undefined): string {
  if (!openCheck || !openCheck.isOpen) {
    return LEARN_TODAY_FALLBACK_HREF
  }
  if (openCheck.threadId) {
    const candidate = safeOpenCheckHref(`/app/learn/void/${encodeURIComponent(openCheck.threadId)}`)
    if (candidate) return candidate
  }
  if (openCheck.learningVoidId && openCheck.studySessionId) {
    const candidate = safeOpenCheckHref(
      `/app/learn/${encodeURIComponent(openCheck.learningVoidId)}/sessions/${encodeURIComponent(openCheck.studySessionId)}`,
    )
    if (candidate) return candidate
  }
  if (openCheck.learningVoidId) {
    const candidate = safeOpenCheckHref(`/app/learn/${encodeURIComponent(openCheck.learningVoidId)}`)
    if (candidate) return candidate
  }
  return safeOpenCheckHref('/app/learn/today') ?? LEARN_TODAY_FALLBACK_HREF
}

export function partitionConceptIndexItems(
  items: readonly HowYoureLearningIndexItemV1[],
): {
  demonstrated: HowYoureLearningIndexItemV1[]
  unavailableAndSparse: HowYoureLearningIndexItemV1[]
} {
  const demonstrated: HowYoureLearningIndexItemV1[] = []
  const unavailableAndSparse: HowYoureLearningIndexItemV1[] = []

  for (const item of items) {
    const reason = item.badges.proofUnavailableReason
    const isUnavailableOrSparse
      = item.badges.hasOpenCheck
        || item.badges.hasOpenDispute
        || item.badges.sourceRemoved
        || item.badges.t2Only
        || reason === 'open_check'
        || reason === 'open_dispute'
        || reason === 'source_removed'
        || reason === 'no_t0_source'
        || reason === 'model_paused'
        || reason === 'sparse_unpaired'
        || item.ladderRung === 'unseen'
        || item.knowledgeUncertainty === 'sparse'
        || item.knowledgeUncertainty === 'unknown'
        || item.knowledgeUncertainty === 'unavailable'

    if (isUnavailableOrSparse) {
      unavailableAndSparse.push(item)
    } else {
      demonstrated.push(item)
    }
  }

  return { demonstrated, unavailableAndSparse }
}

export function formatIndexItemSubtitle(item: HowYoureLearningIndexItemV1): string {
  const parts: string[] = []
  if (item.voidContext?.voidTitle) {
    parts.push(item.voidContext.voidTitle)
  }

  if (item.badges.hasOpenCheck || item.badges.proofUnavailableReason === 'open_check') {
    parts.push('Open check · Proof paused')
    return parts.join(' · ')
  }
  if (item.badges.hasOpenDispute || item.badges.proofUnavailableReason === 'open_dispute') {
    parts.push('Open dispute · Withheld')
    return parts.join(' · ')
  }
  if (item.badges.sourceRemoved || item.badges.proofUnavailableReason === 'source_removed') {
    parts.push('Source removed · Excluded')
    return parts.join(' · ')
  }
  if (item.badges.t2Only || item.badges.proofUnavailableReason === 'no_t0_source') {
    parts.push('Unknown · No T0 source')
    return parts.join(' · ')
  }
  if (item.badges.proofUnavailableReason === 'model_paused') {
    parts.push('Personalization paused')
    return parts.join(' · ')
  }

  parts.push(formatMasteryRungLabel(item.ladderRung))

  if (item.badges.isStale || item.knowledgeUncertainty === 'stale') {
    parts.push('Stale')
  } else if (item.knowledgeUncertainty === 'sparse' || item.badges.proofUnavailableReason === 'sparse_unpaired') {
    parts.push('Sparse')
  }

  if (item.badges.bodyPurgedVerdictIntact) {
    parts.push('Text purged')
  } else if (item.lastEvidenceUtcDate) {
    const shortDate = formatUtcShortDate(item.lastEvidenceUtcDate)
    if (shortDate) parts.push(`Checked ${shortDate}`)
  }

  return parts.join(' · ')
}

export type UnavailableNoticeModel = {
  reason: ProofUnavailableReasonV1
  tone: 'attention' | 'error'
  headline: string
  body: string
  showOpenCheckLink: boolean
  showWithdrawDisputeAction: boolean
}

export function buildUnavailableNoticeModel(
  reason: ProofUnavailableReasonV1,
  detail: ConceptProofDetailV1,
): UnavailableNoticeModel {
  switch (reason) {
    case 'open_check':
      return {
        reason,
        tone: 'attention',
        headline: 'Proof of learning paused while your check is open',
        body: 'Your check has not been sealed yet. Prior responses and feedback stay hidden until you submit your answer so the check remains unassisted.',
        showOpenCheckLink: true,
        showWithdrawDisputeAction: false,
      }
    case 'open_dispute': {
      const dispute = detail.openDisputes[0]
      const disputeDate = formatUtcDateLabel(dispute?.utcDate)
      return {
        reason,
        tone: 'error',
        headline: 'Model context withheld during open dispute',
        body: disputeDate
          ? `You opened a dispute on ${disputeDate} (UTC). Budds will not use this concept's Knowledge or Support estimates until the dispute is resolved or withdrawn.`
          : 'You have an open dispute on this concept. Budds will not use its Knowledge or Support estimates until the dispute is resolved or withdrawn.',
        showOpenCheckLink: false,
        showWithdrawDisputeAction: detail.openDisputes.length > 0,
      }
    }
    case 'source_removed': {
      const removedDate = formatUtcDateLabel(detail.sourceLineage.sourceRemovedUtcDate)
      return {
        reason,
        tone: 'error',
        headline: removedDate
          ? `Backing source withdrawn on ${removedDate} (UTC)`
          : 'Backing source withdrawn',
        body: 'Evidence depending on the removed source is excluded from your estimate and mastery ladder until re-verified against an accepted T0 source.',
        showOpenCheckLink: false,
        showWithdrawDisputeAction: false,
      }
    }
    case 'no_t0_source':
      return {
        reason,
        tone: 'attention',
        headline: 'Practised with model-assisted examples only',
        body: 'Model knowledge can help you explore a topic, but cannot back mastery checks. Add and accept a T0 source to enable graded checks and Proof of learning.',
        showOpenCheckLink: false,
        showWithdrawDisputeAction: false,
      }
    case 'body_purged_verdict_intact': {
      const summary = detail.proofComparison.verdictIntactSummary
      const laterDate = formatUtcDateLabel(summary?.laterUtcDate ?? detail.masteryLadder.lastVerifiedResultUtcDate)
      const laterVerdict = summary?.laterVerdict ? formatVerdictLabel(summary.laterVerdict).toLowerCase() : null
      const coldDate = formatUtcDateLabel(summary?.coldUtcDate)
      const verdictParts: string[] = []
      if (coldDate && summary?.coldVerdict) {
        verdictParts.push(`Cold check on ${coldDate} UTC (${formatVerdictLabel(summary.coldVerdict).toLowerCase()})`)
      }
      if (laterDate && laterVerdict) {
        verdictParts.push(`Later check on ${laterDate} UTC (${laterVerdict})`)
      }
      const verdictLine = verdictParts.length > 0
        ? ` Verified verdicts remain intact: ${verdictParts.join('; ')}.`
        : ' Your verified verdict and UTC date still count on the mastery ladder.'
      return {
        reason,
        tone: 'attention',
        headline: 'Written response text purged under retention settings',
        body: `Raw written response text is no longer stored.${verdictLine}`,
        showOpenCheckLink: false,
        showWithdrawDisputeAction: false,
      }
    }
    case 'sparse_unpaired': {
      const coldDate = formatUtcDateLabel(detail.proofComparison.coldWork?.utcDate)
      return {
        reason,
        tone: 'attention',
        headline: 'Proof comparison not ready yet',
        body: coldDate
          ? `Your sealed cold response from ${coldDate} (UTC) is saved. Side-by-side comparison appears once you complete a later unassisted delayed check on an unseen case.`
          : 'Side-by-side Proof of learning appears after you complete both a sealed cold response and a later unassisted delayed check on an unseen case.',
        showOpenCheckLink: false,
        showWithdrawDisputeAction: false,
      }
    }
    case 'stale': {
      const latestDate = formatUtcDateLabel(detail.knowledgeEstimate.latestEvidenceUtcDate ?? detail.masteryLadder.lastVerifiedResultUtcDate)
      const windowLabel = detail.knowledgeEstimate.freshnessBucket === 'over_90_days' ? '90 days' : '30 days'
      return {
        reason,
        tone: 'attention',
        headline: 'Knowledge estimate marked Stale due to age',
        body: latestDate
          ? `Your latest verified check on ${latestDate} (UTC) is over ${windowLabel} old. Age reduces evidentiary weight in the Knowledge estimate without recording a failure.`
          : `Your latest verified check is over ${windowLabel} old. Age reduces evidentiary weight in the Knowledge estimate without recording a failure.`,
        showOpenCheckLink: false,
        showWithdrawDisputeAction: false,
      }
    }
    case 'model_paused':
      return {
        reason,
        tone: 'attention',
        headline: 'Learner Model personalization is paused',
        body: 'Budds is withholding derived Knowledge and Support estimates while personalization is paused. Your sealed responses and mastery ladder rungs remain intact.',
        showOpenCheckLink: false,
        showWithdrawDisputeAction: false,
      }
  }
}

export function formatFreshCheckUnavailableMessage(
  result: Extract<FreshConceptCheckResultV1, { status: 'unavailable' }>,
): { headline: string, body: string } {
  switch (result.reasonCode) {
    case 'teaching_gap_not_met': {
      const dateLabel = formatUtcDateLabel(result.earliestEligibleUtcDate)
      return {
        headline: 'Fresh check opens after the 24-hour teaching gap',
        body: dateLabel
          ? `To keep checks unassisted, a fresh check becomes eligible on or after ${dateLabel} (UTC). Requesting a check never alters your ladder rung.`
          : 'To keep checks unassisted, wait for the 24-hour gap after teaching or practice on this concept before requesting a fresh check.',
      }
    }
    case 'no_unseen_inventory':
      return {
        headline: 'No unseen check case is available yet',
        body: 'Budds will not reuse a previously seen prompt for an unassisted mastery check. Check back after new unseen cases are prepared.',
      }
    case 'open_check_exists':
      return {
        headline: 'You already have an open check for this concept',
        body: 'Complete and seal your open check before requesting another one.',
      }
    case 'no_t0_source':
      return {
        headline: 'An accepted T0 source is required first',
        body: 'Add and accept a backing source in your Learning Void before scheduling an unassisted mastery check.',
      }
    case 'source_removed':
      return {
        headline: 'Backing source was removed',
        body: 'Replace and accept a T0 source in your Learning Void before running a fresh check.',
      }
    case 'capability_not_approved':
      return {
        headline: 'Concept mapping needs approval first',
        body: 'This concept does not currently have an approved uncontested mapping to a Learning Void objective.',
      }
    case 'feature_disabled':
      return {
        headline: 'Fresh checks are not enabled yet',
        body: 'This capability is currently turned off for this workspace.',
      }
  }
}

export function formatHowYoureLearningActionError(error: unknown, fallback: string): string {
  const message = getErrorMessage(error, fallback)
  if (/revision conflict|expected.*revision/iu.test(message)) {
    return 'Your learning record updated in another tab or session. Refreshing now — please review the latest state and try again.'
  }
  if (/access denied|not found for authenticated owner/iu.test(message)) {
    return 'Budds could not verify access to this learning record. Please reload and try again.'
  }
  return message
}

// ============================================================================
// Phase E15: Canonical Preference Catalogues, Support Formatters & Mappings
// ============================================================================

export type PreferenceCatalogueOption = Readonly<{
  id: string
  label: string
}>

export type PacePreferenceOption = Readonly<{
  value: LearnExplicitPace
  label: string
}>

export const REPRESENTATION_PREFERENCE_OPTIONS: readonly PreferenceCatalogueOption[] = Object.freeze([
  { id: 'rep.worked_examples_first.v1', label: 'Worked examples before rules' },
  { id: 'rep.diagrams_alongside_text.v1', label: 'Diagrams alongside text' },
  { id: 'rep.plain_step_by_step.v1', label: 'Plain step-by-step text' },
])

export const PRACTICE_STYLE_PREFERENCE_OPTIONS: readonly PreferenceCatalogueOption[] = Object.freeze([
  { id: 'practice.short_recall_bursts.v1', label: 'Short recall bursts' },
  { id: 'practice.worked_then_solo.v1', label: 'Worked example then solo try' },
  { id: 'practice.compare_cases.v1', label: 'Compare contrasting cases' },
])

export const PACE_PREFERENCE_OPTIONS: readonly PacePreferenceOption[] = Object.freeze([
  { value: 'shorter_steps', label: 'Shorter steps' },
  { value: 'standard', label: 'Standard' },
  { value: 'more_detail', label: 'More detail' },
])

export function formatPreferenceKeyLabel(key: LearnExplicitPreferenceKey): string {
  switch (key) {
    case 'representation':
      return 'Representation'
    case 'practice_style':
      return 'Practice style'
    case 'pace':
      return 'Instructional pace'
    case 'example_interests':
      return 'Example interests'
  }
}

export function formatPaceLabel(pace: LearnExplicitPace | null | undefined): string {
  if (!pace) return 'Not set'
  const match = PACE_PREFERENCE_OPTIONS.find(option => option.value === pace)
  return match?.label ?? pace
}

export function formatCataloguePreferenceLabel(
  key: 'representation' | 'practice_style',
  id: string | null | undefined,
): string {
  if (!id) return 'Not set'
  const options = key === 'representation'
    ? REPRESENTATION_PREFERENCE_OPTIONS
    : PRACTICE_STYLE_PREFERENCE_OPTIONS
  const direct = options.find(option => option.id === id)
  if (direct) return direct.label
  const cleaned = id
    .replace(/^(?:rep|practice)\./u, '')
    .replace(/\.v\d+$/u, '')
    .replace(/[_.-]+/gu, ' ')
    .trim()
  if (!cleaned) return id
  return cleaned.charAt(0).toUpperCase() + cleaned.slice(1)
}

export function formatThreadOverrideValue(entry: PreferenceControlEntryV1): string {
  const raw = entry.threadOverrideValue?.trim()
  if (!raw) return 'Thread setting'
  if (entry.key === 'pace') {
    const paceMatch = PACE_PREFERENCE_OPTIONS.find(option => option.value === raw)
    if (paceMatch) return paceMatch.label
  }
  if (entry.key === 'representation' || entry.key === 'practice_style') {
    return formatCataloguePreferenceLabel(entry.key, raw)
  }
  return raw
}

export function formatMisconceptionTagLabel(tag: AdaptiveMisconceptionTag): string {
  switch (tag) {
    case 'missing_required_step':
      return 'Missing required step'
    case 'unsupported_claim':
      return 'Unsupported claim'
    case 'confused_concepts':
      return 'Confused related concepts'
    case 'incorrect_sequence':
      return 'Incorrect sequence or order'
    case 'scope_overgeneralization':
      return 'Overgeneralized scope'
    case 'incomplete_transfer':
      return 'Incomplete transfer to a new case'
    case 'calculation_or_unit_error':
      return 'Calculation or unit error'
    case 'evidence_mismatch':
      return 'Evidence mismatch'
  }
}

export function formatSupportAvailabilityBadge(
  availability: LearnSupportAvailability,
  unavailableReason: SupportUnavailableReasonV1 | null,
): {
  label: string
  tone: HowYoureLearningTone
  iconKind: HowYoureLearningStatusIcon
} {
  if (availability === 'unavailable') {
    switch (unavailableReason) {
      case 'open_check':
        return { label: 'Check open', tone: 'attention', iconKind: 'circle-pause' }
      case 'open_dispute':
        return { label: 'Withheld · Disputed', tone: 'error', iconKind: 'flag' }
      case 'model_paused':
        return { label: 'Personalization paused', tone: 'attention', iconKind: 'circle-pause' }
      case 'authority_fence':
        return { label: 'Updating observations', tone: 'attention', iconKind: 'clock' }
      case 'feature_disabled':
      default:
        return { label: 'Unavailable', tone: 'muted', iconKind: 'circle-alert' }
    }
  }
  switch (availability) {
    case 'ready':
      return { label: 'Active observations', tone: 'primary', iconKind: 'check-circle' }
    case 'sparse':
      return { label: 'Sparse observations', tone: 'muted', iconKind: 'circle-dot' }
    case 'unknown':
    default:
      return { label: 'Not enough steps yet', tone: 'muted', iconKind: 'circle-dot' }
  }
}

export function buildSupportUnavailableNotice(
  reason: SupportUnavailableReasonV1 | null,
  availability: LearnSupportAvailability,
): {
  tone: 'attention' | 'error'
  iconKind: HowYoureLearningStatusIcon
  headline: string
  body: string
} | null {
  if (availability === 'unavailable') {
    switch (reason) {
      case 'model_paused':
        return {
          tone: 'attention',
          iconKind: 'circle-pause',
          headline: 'Support observations paused while personalization is off',
          body: 'Budds is withholding Layer 2 Support observations while Learner Model personalization is paused. Re-enabling starts a fresh epoch with no catch-up.',
        }
      case 'open_check':
        return {
          tone: 'attention',
          iconKind: 'circle-pause',
          headline: 'Support observations paused while a check is open',
          body: 'Your unassisted check has not been sealed yet. Support observations stay hidden until you submit your answer.',
        }
      case 'open_dispute':
        return {
          tone: 'error',
          iconKind: 'flag',
          headline: 'Support observations withheld during open dispute',
          body: 'Budds will not use Layer 2 Support observations for disputed concepts until the dispute is resolved or withdrawn.',
        }
      case 'authority_fence':
        return {
          tone: 'attention',
          iconKind: 'clock',
          headline: 'Updating Support observations after a recent control change',
          body: 'Budds is rebuilding derived Support signals under your latest reset or preference epoch. Your sealed work and mastery ladder stay intact.',
        }
      case 'feature_disabled':
      default:
        return {
          tone: 'attention',
          iconKind: 'circle-alert',
          headline: 'Support observations are currently unavailable',
          body: 'Layer 2 Support observations are turned off for this workspace.',
        }
    }
  }

  if (availability === 'unknown') {
    return {
      tone: 'attention',
      iconKind: 'circle-dot',
      headline: 'No recent Support observations yet',
      body: 'Factual observations from recent instructional steps appear here after you practise concepts within the 30-day window. Budds never infers a learning style.',
    }
  }

  return null
}

export function formatSupportHelpSignal(
  level: SupportSignalLevelV1,
  observationCount: number,
): { label: string, description: string } {
  switch (level) {
    case 'elevated':
      return {
        label: 'Frequently opened before sealing',
        description: 'Pre-seal hints or worked examples were opened often on recent instructional steps. Reflects both what Budds offered and what you requested.',
      }
    case 'typical':
      return {
        label: 'Used occasionally before sealing',
        description: 'Pre-seal hints or worked examples were used occasionally on recent instructional steps. Reflects both what Budds offered and what you requested.',
      }
    case 'withheld':
      return {
        label: 'Withheld',
        description: 'Pre-seal help observations are currently withheld for this concept.',
      }
    case 'insufficient_evidence':
    default:
      return {
        label: 'Not enough steps yet',
        description: observationCount > 0
          ? 'Too few recent instructional steps to summarize pre-seal help use yet.'
          : 'No recent pre-seal help observations recorded in the current 30-day window.',
      }
  }
}

export function formatSupportErrorPatternSignal(
  level: SupportSignalLevelV1,
  tags: readonly AdaptiveMisconceptionTag[],
): { label: string, description: string } {
  if (level === 'withheld') {
    return {
      label: 'Withheld',
      description: 'Recurring misconception signals are currently withheld for this concept.',
    }
  }
  if (tags.length > 0) {
    return {
      label: level === 'elevated' ? 'Recurring patterns noticed' : 'Patterns noticed',
      description: 'Observed across 2 or more verified checks to guide optional scaffolding only.',
    }
  }
  switch (level) {
    case 'elevated':
      return {
        label: 'Repeated difficulty noticed',
        description: 'Recent verified checks showed repeated difficulty; Budds may offer optional scaffolding.',
      }
    case 'typical':
      return {
        label: 'No recurring pattern noticed',
        description: 'Recent verified checks did not show a recurring error pattern.',
      }
    case 'insufficient_evidence':
    default:
      return {
        label: 'Not enough checks yet',
        description: 'At least 2 verified checks with a repeated pattern are needed before surfacing recurring error patterns.',
      }
  }
}

export function formatConfidenceCalibration(
  label: ConfidenceCalibrationLabelV1,
  checkCount: number,
): { label: string, description: string } {
  const checkWord = checkCount === 1 ? 'unassisted check' : 'unassisted checks'
  switch (label) {
    case 'tends_higher':
      return {
        label: 'Pre-check ratings tended higher than outcomes',
        description: `Diagnostic only across ${checkCount} recent ${checkWord}. Used only for optional check-in prompts.`,
      }
    case 'tends_lower':
      return {
        label: 'Pre-check ratings tended lower than outcomes',
        description: `Diagnostic only across ${checkCount} recent ${checkWord}. Used only for optional check-in prompts.`,
      }
    case 'broadly_aligned':
      return {
        label: 'Pre-check ratings broadly aligned with outcomes',
        description: `Diagnostic only across ${checkCount} recent ${checkWord}. Used only for optional check-in prompts.`,
      }
    case 'withheld':
      return {
        label: 'Withheld',
        description: 'Diagnostic confidence calibration is currently withheld for this concept.',
      }
    case 'insufficient_evidence':
    default:
      return {
        label: 'Not enough rated checks yet',
        description: 'Diagnostic only. Needs at least 3 unassisted checks with confidence ratings before summarizing calibration.',
      }
  }
}

const EXAMPLE_INTEREST_CONTROL_CHARS_RE = /[\p{Cc}\p{Cf}]/u

export type ExampleInterestValidationResult =
  | { readonly ok: true, readonly normalized: string }
  | {
    readonly ok: false
    readonly reason: 'empty' | 'cap_reached' | 'too_long' | 'control_chars' | 'duplicate'
    readonly message: string
  }

export function validateExampleInterestDraft(
  rawDraft: string,
  existing: readonly string[],
): ExampleInterestValidationResult {
  if (existing.length >= LEARN_LEARNER_MODEL_LIMITS.maxExampleInterests) {
    return {
      ok: false,
      reason: 'cap_reached',
      message: `Limit of ${LEARN_LEARNER_MODEL_LIMITS.maxExampleInterests} example interests reached. Remove one before adding another.`,
    }
  }
  if (EXAMPLE_INTEREST_CONTROL_CHARS_RE.test(rawDraft)) {
    return {
      ok: false,
      reason: 'control_chars',
      message: 'Example interests must be plain text without control or line-break characters.',
    }
  }
  const normalized = rawDraft.trim().replace(/\s+/gu, ' ')
  if (normalized.length === 0) {
    return {
      ok: false,
      reason: 'empty',
      message: 'Enter a topic before adding an example interest.',
    }
  }
  if (normalized.length > LEARN_LEARNER_MODEL_LIMITS.maxExampleInterestCodeUnits) {
    return {
      ok: false,
      reason: 'too_long',
      message: `Keep each example interest at or under ${LEARN_LEARNER_MODEL_LIMITS.maxExampleInterestCodeUnits} characters.`,
    }
  }
  const lowered = normalized.toLowerCase()
  const isDuplicate = existing.some(
    item => item.trim().replace(/\s+/gu, ' ').toLowerCase() === lowered,
  )
  if (isDuplicate) {
    return {
      ok: false,
      reason: 'duplicate',
      message: 'That example interest is already in your list.',
    }
  }
  return { ok: true, normalized }
}

export function formatMappingStatePill(
  state: LearnConceptMappingState,
  relation: LearnConceptMappingRelation,
): {
  label: string
  tone: HowYoureLearningTone
  iconKind: HowYoureLearningStatusIcon
} {
  switch (state) {
    case 'approved':
      return relation === 'exact'
        ? { label: 'Approved exact', tone: 'success', iconKind: 'check-circle' }
        : { label: `Approved (${relation})`, tone: 'primary', iconKind: 'shield-check' }
    case 'suggested':
      return { label: 'Suggested (unapproved)', tone: 'attention', iconKind: 'circle-alert' }
    case 'disputed':
      return { label: 'Disputed', tone: 'error', iconKind: 'flag' }
    case 'revoked':
      return { label: 'Revoked', tone: 'muted', iconKind: 'ban' }
    case 'rejected':
      return { label: 'Rejected', tone: 'muted', iconKind: 'ban' }
  }
}

export function formatMappingSubjectKind(kind: LearnConceptSubjectKind): string {
  switch (kind) {
    case 'blueprint_objective':
      return 'Learning objective'
    case 'cross_feature_contribution':
      return 'Thread contribution'
    case 'assessed_response_component':
      return 'Assessed check component'
  }
}

export function getAllowedMappingActions(state: LearnConceptMappingState): {
  canConfirm: boolean
  canDispute: boolean
  canRevoke: boolean
} {
  return {
    canConfirm: state === 'suggested' || state === 'disputed',
    canDispute: state === 'approved' || state === 'suggested',
    canRevoke: state === 'approved' || state === 'disputed',
  }
}
