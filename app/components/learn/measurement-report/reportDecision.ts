export type DecisionAuthority = 'live' | 'mismatch' | 'denied'
export type DecisionGate = 'none' | 'refresh'
export type DecisionVerification = 'ok' | 'pending' | 'failed'
export type DecisionDiscovery = 'run' | 'run_other' | 'empty' | 'incomplete' | 'errored'
export type DecisionRequested = 'none' | 'building' | 'sealed' | 'unavailable' | 'unknown'
export type DecisionManifest =
  | 'seal' | 'fallback_building' | 'fallback_unknown' | 'fallback_ended' | 'building' | 'unavailable' | 'protocol' | 'reading' | 'none'
export type DecisionView =
  | 'report' | 'report_unconfirmed' | 'building_over_seal' | 'building_placeholder' | 'incomplete_list' | 'unavailable' | 'protocol' | 'no_report'
  | 'denied' | 'mismatch' | 'error' | 'loading'

export type DecisionInput = {
  authority: DecisionAuthority
  gate: DecisionGate
  discovery: DecisionDiscovery
  requested: DecisionRequested
  manifest: DecisionManifest
  readFailed: boolean
  watching: boolean
  stalled: boolean
  verification: DecisionVerification
}

export type Decision = {
  view: DecisionView
  latestUnavailable: boolean
  poll: boolean
  settle: boolean
  exportable: boolean
  announcement: string | null
}

export const ANNOUNCEMENTS = {
  sealed: 'The new report sealed and is now shown.',
  ended: 'The refresh didn’t finish.',
  displaced: 'A newer report replaced this refresh.',
  building: 'Building a new report. The sealed report stays visible until it finishes.',
  buildingFirst: 'Building a new report. Results appear here when it seals.',
} as const

const BUILDING_VIEWS: readonly DecisionView[] = ['building_over_seal', 'building_placeholder']
const REPORT_VIEWS: readonly DecisionView[] = ['report', 'report_unconfirmed']

function shown(manifest: DecisionManifest, discovery: DecisionDiscovery, readFailed: boolean, buildKnown: boolean): Pick<Decision, 'view' | 'latestUnavailable'> {
  if (readFailed && (manifest === 'reading' || manifest === 'none')) return { view: 'error', latestUnavailable: false }
  switch (manifest) {
    case 'seal': return { view: 'report', latestUnavailable: false }
    case 'fallback_ended': return { view: 'report', latestUnavailable: true }
    case 'fallback_building': return { view: 'building_over_seal', latestUnavailable: false }
    case 'fallback_unknown': return { view: buildKnown ? 'building_over_seal' : 'report_unconfirmed', latestUnavailable: false }
    case 'building': return { view: 'building_placeholder', latestUnavailable: false }
    case 'unavailable': return { view: discovery === 'incomplete' || discovery === 'errored' ? 'incomplete_list' : 'unavailable', latestUnavailable: false }
    case 'protocol': return { view: 'protocol', latestUnavailable: false }
    case 'reading': return { view: 'loading', latestUnavailable: false }
    case 'none': return {
      view: discovery === 'empty' ? 'no_report' : discovery === 'incomplete' || discovery === 'errored' ? 'incomplete_list' : 'loading',
      latestUnavailable: false,
    }
  }
}

function finish(input: DecisionInput, decision: Omit<Decision, 'poll' | 'exportable'>): Decision {
  return {
    ...decision,
    poll: BUILDING_VIEWS.includes(decision.view),
    exportable: REPORT_VIEWS.includes(decision.view) && input.gate === 'none',
  }
}

export function resolveReportView(input: DecisionInput): Decision {
  const idle = { latestUnavailable: false, poll: false, settle: false, exportable: false, announcement: null }
  if (input.authority === 'mismatch') return { ...idle, view: 'mismatch' }
  if (input.authority === 'denied') return { ...idle, view: 'denied' }
  const live = resolveLive(input)
  const checked = input.verification === 'failed' ? unconfirmed(live) : input.verification === 'pending' ? { ...live, settle: false, exportable: false, announcement: null } : live
  const decision = input.discovery !== 'incomplete' ? checked
    : BUILDING_VIEWS.includes(checked.view)
      ? { ...checked, view: checked.view === 'building_over_seal' ? 'report_unconfirmed' as const : 'incomplete_list' as const, settle: false, exportable: false, announcement: null }
      : { ...checked, settle: false, exportable: false, announcement: null }
  return input.stalled && decision.poll ? { ...idle, view: 'error' } : decision
}

function unconfirmed(decision: Decision): Decision {
  const open = { ...decision, settle: false, exportable: false, announcement: null }
  if (!BUILDING_VIEWS.includes(decision.view)) return open
  return { ...open, view: decision.view === 'building_over_seal' ? 'report_unconfirmed' : 'error' }
}

function resolveLive(input: DecisionInput): Decision {
  const pending = input.requested === 'building' || input.requested === 'unknown'
  const base = shown(input.manifest, input.discovery, input.readFailed, pending || input.watching)
  const ownsTarget = input.discovery !== 'run_other'
  const waiting = base.view === 'loading' || base.view === 'error'
  const unsettled = BUILDING_VIEWS.includes(base.view) || waiting

  if (input.requested === 'none') {
    const ended = input.watching && !unsettled
    const announcement = ended ? base.view === 'report' && !base.latestUnavailable ? ANNOUNCEMENTS.sealed : ANNOUNCEMENTS.ended : null
    return finish(input, { ...base, settle: false, announcement })
  }

  if (!ownsTarget && input.manifest === 'seal') return finish(input, { ...base, settle: true, announcement: ANNOUNCEMENTS.displaced })

  if (pending) {
    if (!ownsTarget && (input.manifest === 'unavailable' || input.manifest === 'fallback_ended')) {
      return finish(input, { ...base, settle: true, announcement: ANNOUNCEMENTS.ended })
    }
    if (ownsTarget && input.manifest === 'seal') return finish(input, { ...base, settle: true, announcement: ANNOUNCEMENTS.sealed })
    if (input.manifest === 'protocol') return finish(input, { ...base, settle: true, announcement: ANNOUNCEMENTS.ended })
    const overSeal = ['seal', 'fallback_building', 'fallback_unknown', 'fallback_ended'].includes(input.manifest)
    return finish(input, {
      view: overSeal ? 'building_over_seal' : 'building_placeholder',
      latestUnavailable: false,
      settle: false,
      announcement: overSeal ? ANNOUNCEMENTS.building : ANNOUNCEMENTS.buildingFirst,
    })
  }

  if (waiting || (input.requested === 'sealed' && input.manifest === 'fallback_unknown')) return finish(input, { ...base, settle: false, announcement: null })
  if (!ownsTarget) {
    if (BUILDING_VIEWS.includes(base.view)) return finish(input, { ...base, settle: true, announcement: null })
    return finish(input, { ...base, settle: true, announcement: ANNOUNCEMENTS.ended })
  }
  if (BUILDING_VIEWS.includes(base.view)) return finish(input, { ...base, settle: false, announcement: null })
  return finish(input, { ...base, settle: true, announcement: input.manifest === 'seal' ? ANNOUNCEMENTS.sealed : ANNOUNCEMENTS.ended })
}

export type RecoveryView = {
  kind: 'loading' | 'denied' | 'error' | 'sealed' | 'placeholder'
  placeholder?: 'protocol_not_frozen' | 'failed' | 'building' | 'no_report' | 'list_incomplete'
  latestUnavailable?: boolean
  latestUnconfirmed?: boolean
  building: boolean
  canRefresh: boolean
}
export type Recovery = 'success' | 'in_progress' | 'terminal' | 'retry' | 'refresh'

export function recoveryFor(view: RecoveryView): Recovery {
  if (view.kind === 'loading') return 'in_progress'
  if (view.kind === 'denied') return 'terminal'
  if (view.kind === 'error' || view.latestUnconfirmed || view.placeholder === 'list_incomplete') return 'retry'
  if (view.building || view.placeholder === 'building') return 'in_progress'
  if (view.kind === 'sealed' && !view.latestUnavailable) return 'success'
  return view.canRefresh ? 'refresh' : 'retry'
}

export function screenFor(authority: DecisionAuthority, session: string): string {
  return authority === 'live' ? session : resolveReportView({
    authority, gate: 'none', discovery: 'run', requested: 'none', manifest: 'none', readFailed: false, watching: false, stalled: false, verification: 'ok',
  }).view
}
