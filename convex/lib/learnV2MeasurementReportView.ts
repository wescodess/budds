import type { Id } from '../_generated/dataModel'
import type { LearnV2ReportView } from './learnV2PublicContract'

type Ready = Extract<LearnV2ReportView, { status: 'ready' }>
export type ReportViewDecision = Pick<Ready, 'view' | 'building' | 'outcome' | 'announcement' | 'refresh' | 'exportable' | 'poll'>
type Range = { start: number, end: number }
type RunId = Id<'learnMeasurementReportRuns'>
export type ReportViewFacts = {
  now: number
  enrollableFrom: number
  complete: boolean
  target: Range & { id: RunId, cutoff: number, createdAt: number, status: 'sealed' | 'building' | 'ended' } | null
  shown: Range & { id: RunId } | null
  pagesFailed: boolean
  request: { id: RunId, createdAt: number } | null
}

export const REPORT_MAX_RANGE_MS = 90 * 86_400_000

function viewOf(facts: ReportViewFacts): Ready['view'] {
  const { target, shown, complete } = facts
  if (facts.pagesFailed) return { kind: 'error' }
  const fallback = !!shown && shown.id !== target?.id
  if (!complete) return shown
    ? { kind: 'sealed', fallback, latestUnavailable: false, latestUnconfirmed: true }
    : { kind: 'placeholder', placeholder: 'list_incomplete' }
  if (!target) return { kind: 'placeholder', placeholder: 'no_report' }
  if (!shown) return { kind: 'placeholder', placeholder: target.status === 'building' ? 'building' : 'failed' }
  return { kind: 'sealed', fallback, latestUnavailable: fallback && target.status === 'ended', latestUnconfirmed: false }
}

function outcomeOf(facts: ReportViewFacts, building: boolean): Pick<Ready, 'outcome' | 'announcement'> {
  const { request, target, shown } = facts
  if (!request) return { outcome: null, announcement: null }
  if (facts.pagesFailed) return { outcome: 'open', announcement: null }
  if (facts.complete && shown?.id === request.id) return { outcome: 'sealed', announcement: 'sealed' }
  if (building) return { outcome: 'open', announcement: shown ? 'building' : 'building_first' }
  if (!facts.complete) return { outcome: 'open', announcement: null }
  if (target && target.id !== request.id && target.status === 'sealed' && shown?.id === target.id && target.createdAt > request.createdAt) {
    return { outcome: 'displaced', announcement: 'displaced' }
  }
  return { outcome: 'ended', announcement: 'ended' }
}

function refreshOf(facts: ReportViewFacts, view: Ready['view'], gated: boolean): Ready['refresh'] {
  const displayed = facts.shown ?? facts.target
  const range = displayed
    ? { start: Math.max(displayed.start, facts.enrollableFrom), end: displayed.end }
    : { start: facts.enrollableFrom, end: Math.min(facts.enrollableFrom + REPORT_MAX_RANGE_MS, facts.now) }
  const closed = (block: Ready['refresh']['block'], opensAt: number | null = null) => ({ enabled: false, range, block, opensAt })
  if (view.kind === 'placeholder' && view.placeholder === 'protocol_not_frozen') return closed('protocol')
  if (!facts.complete) return closed('list_incomplete')
  if (gated) return closed(null)
  if (!displayed && range.end <= range.start) return closed('opens_after', facts.enrollableFrom + 1)
  if (range.end > facts.now) return closed('enrollment_open', range.end)
  if (range.end <= range.start) return closed('before_frozen')
  return { enabled: true, range, block: null, opensAt: null }
}

export function decideReportView(facts: ReportViewFacts): ReportViewDecision {
  const building = facts.target?.status === 'building'
  const view = viewOf(facts)
  const { outcome, announcement } = outcomeOf(facts, building)
  const gated = building || outcome === 'open' || view.kind === 'error'
  return {
    view,
    building: building ? { reportRunId: facts.target!.id, cutoff: facts.target!.cutoff } : null,
    outcome,
    announcement,
    refresh: refreshOf(facts, view, gated),
    exportable: view.kind === 'sealed' && !view.latestUnconfirmed && !gated,
    poll: building || (outcome === 'open' && !facts.pagesFailed),
  }
}
