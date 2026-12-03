import { describe, expect, it } from 'vitest'
import {
  ANNOUNCEMENTS, recoveryFor, resolveReportView, type DecisionView, type RecoveryView,
  type Decision, type DecisionAuthority, type DecisionVerification, type DecisionDiscovery, type DecisionGate, type DecisionInput, type DecisionManifest, type DecisionRequested,
} from '~/components/learn/measurement-report/reportDecision'

const AUTHORITIES: DecisionAuthority[] = ['live', 'mismatch', 'denied']
const GATES: DecisionGate[] = ['none', 'refresh']
const DISCOVERIES: DecisionDiscovery[] = ['run', 'run_other', 'empty', 'incomplete', 'errored']
const REQUESTED: DecisionRequested[] = ['none', 'building', 'sealed', 'unavailable', 'unknown']
const VERIFICATIONS: DecisionVerification[] = ['ok', 'pending', 'failed']
const MANIFESTS: DecisionManifest[] = ['seal', 'fallback_building', 'fallback_unknown', 'fallback_ended', 'building', 'unavailable', 'protocol', 'reading', 'none']

function reachable(input: DecisionInput) {
  const { discovery, requested, manifest, watching } = input
  if (watching && requested !== 'none') return false
  if (discovery === 'run_other') return requested !== 'none' && manifest !== 'none'
  if (requested === 'none') return discovery !== 'run' || manifest !== 'none'
  if ((requested === 'sealed' || requested === 'unavailable') && manifest === 'fallback_building') return false
  return manifest !== 'none'
}

const combinations: DecisionInput[] = []
for (const authority of AUTHORITIES) for (const gate of GATES) for (const discovery of DISCOVERIES)
  for (const requested of REQUESTED) for (const manifest of MANIFESTS) for (const readFailed of [false, true]) for (const watching of [false, true])
  for (const stalled of [false, true]) for (const verification of VERIFICATIONS) {
    const input = { authority, gate, discovery, requested, manifest, readFailed, watching, stalled, verification }
    if (reachable(input)) combinations.push(input)
  }

type Expected = Omit<Decision, 'exportable'> & { reportable: boolean }
type Row = { name: string, when: (input: DecisionInput) => boolean, then: (input: DecisionInput) => Expected }

const idle = { latestUnavailable: false, poll: false, settle: false, reportable: false, announcement: null }
const listUnknown = (discovery: DecisionDiscovery) => discovery === 'incomplete' || discovery === 'errored'
const unread = (input: DecisionInput) => input.manifest === 'reading' || input.manifest === 'none'
const inFlight = (input: DecisionInput) => input.requested === 'building' || input.requested === 'unknown'
const watchEnd = (input: DecisionInput, success: boolean) => input.watching ? success ? ANNOUNCEMENTS.sealed : ANNOUNCEMENTS.ended : null
function plain(input: DecisionInput): Expected {
  if (input.readFailed && unread(input)) return { ...idle, view: 'error' }
  switch (input.manifest) {
    case 'seal': return { ...idle, view: 'report', reportable: true, announcement: watchEnd(input, true) }
    case 'fallback_ended': return { ...idle, view: 'report', latestUnavailable: true, reportable: true, announcement: watchEnd(input, false) }
    case 'fallback_building': return { ...idle, view: 'building_over_seal', poll: true }
    case 'fallback_unknown': return input.watching
      ? { ...idle, view: 'building_over_seal', poll: true }
      : { ...idle, view: 'report_unconfirmed', reportable: true }
    case 'building': return { ...idle, view: 'building_placeholder', poll: true }
    case 'unavailable': return { ...idle, view: listUnknown(input.discovery) ? 'incomplete_list' : 'unavailable', announcement: watchEnd(input, false) }
    case 'protocol': return { ...idle, view: 'protocol', announcement: watchEnd(input, false) }
    case 'reading': return { ...idle, view: 'loading' }
    case 'none': return { ...idle, view: input.discovery === 'empty' ? 'no_report' : input.discovery === 'run' ? 'loading' : 'incomplete_list', announcement: watchEnd(input, false) }
  }
}

const ROWS: Row[] = [
  { name: 'mismatch shows the reload recovery', when: i => i.authority === 'mismatch', then: () => ({ ...idle, view: 'mismatch' }) },
  { name: 'denial shows the denied state', when: i => i.authority === 'denied', then: () => ({ ...idle, view: 'denied' }) },
  { name: 'no request follows the ordinary read', when: i => i.requested === 'none', then: plain },
  {
    name: 'a request whose replacing run’s own seal is readable settles as replaced, whatever the request’s status',
    when: i => i.discovery === 'run_other' && i.manifest === 'seal',
    then: () => ({ ...idle, view: 'report', reportable: true, settle: true, announcement: ANNOUNCEMENTS.displaced }),
  },
  {
    name: 'a building request replaced by a run that ended settles as ended',
    when: i => inFlight(i) && i.discovery === 'run_other' && ['unavailable', 'fallback_ended'].includes(i.manifest),
    then: i => ({ ...plain({ ...i, watching: false }), settle: true, announcement: ANNOUNCEMENTS.ended }),
  },
  {
    name: 'a building request whose own seal is readable settles as sealed',
    when: i => inFlight(i) && i.discovery !== 'run_other' && i.manifest === 'seal',
    then: () => ({ ...idle, view: 'report', reportable: true, settle: true, announcement: ANNOUNCEMENTS.sealed }),
  },
  {
    name: 'a building request with reports off settles as ended',
    when: i => inFlight(i) && i.manifest === 'protocol',
    then: () => ({ ...idle, view: 'protocol', settle: true, announcement: ANNOUNCEMENTS.ended }),
  },
  {
    name: 'a building request keeps any readable seal under the building banner, whatever the read errors',
    when: i => inFlight(i) && ['seal', 'fallback_building', 'fallback_unknown', 'fallback_ended'].includes(i.manifest),
    then: () => ({ ...idle, view: 'building_over_seal', poll: true, announcement: ANNOUNCEMENTS.building }),
  },
  {
    name: 'a building request without a readable seal keeps the building placeholder, whatever the read errors',
    when: inFlight,
    then: () => ({ ...idle, view: 'building_placeholder', poll: true, announcement: ANNOUNCEMENTS.buildingFirst }),
  },
  {
    name: 'a finished request waits while its target is unread or its read failed',
    when: i => unread(i),
    then: i => ({ ...plain({ ...i, watching: false }), announcement: null }),
  },
  {
    name: 'a finished request whose own seal cannot be confirmed stays open and announces nothing',
    when: i => i.requested === 'sealed' && i.manifest === 'fallback_unknown',
    then: i => ({ ...plain({ ...i, watching: false }), announcement: null }),
  },
  {
    name: 'a finished request replaced by a building run settles and keeps the build state',
    when: i => i.discovery === 'run_other' && ['building', 'fallback_building'].includes(i.manifest),
    then: i => ({ ...plain({ ...i, watching: false }), settle: true, announcement: null }),
  },
  {
    name: 'a finished request replaced by an unreadable run settles as ended',
    when: i => i.discovery === 'run_other',
    then: i => ({ ...plain({ ...i, watching: false }), settle: true, announcement: ANNOUNCEMENTS.ended }),
  },
  {
    name: 'a finished request whose ordinary read still shows a build keeps polling',
    when: i => ['building', 'fallback_building'].includes(i.manifest),
    then: i => ({ ...plain({ ...i, watching: false }), announcement: null }),
  },
  {
    name: 'a finished request whose own seal is readable settles as sealed',
    when: i => i.manifest === 'seal',
    then: () => ({ ...idle, view: 'report', reportable: true, settle: true, announcement: ANNOUNCEMENTS.sealed }),
  },
  {
    name: 'any other finished request settles as ended with the ordinary view',
    when: () => true,
    then: i => ({ ...plain({ ...i, watching: false }), settle: true, announcement: ANNOUNCEMENTS.ended }),
  },
]

const STALLED = 'a stalled build stops polling and shows the retry state'
const INCOMPLETE = 'an incomplete listing shows a known build as unconfirmed with Try again and keeps polling'
const UNVERIFIED = 'after a failed verification a known build shows the unconfirmed state with Try again and keeps polling'
function expected(input: DecisionInput): Decision & { row: string } {
  const row = ROWS.find(candidate => candidate.when(input))!
  const { reportable, ...rest } = row.then(input)
  const checking = input.verification !== 'ok' && input.authority === 'live'
  let result = { ...rest, exportable: reportable && input.gate === 'none' && !checking, row: row.name }
  if (checking) result = { ...result, settle: false, announcement: null }
  if (input.verification === 'failed' && input.authority === 'live' && ['building_over_seal', 'building_placeholder'].includes(result.view)) {
    result = { ...result, view: result.view === 'building_over_seal' ? 'report_unconfirmed' : 'error', row: UNVERIFIED }
  }
  if (input.discovery === 'incomplete' && input.authority === 'live' && ['building_over_seal', 'building_placeholder'].includes(result.view)) {
    result = { ...result, view: result.view === 'building_over_seal' ? 'report_unconfirmed' : 'incomplete_list', settle: false, exportable: false, announcement: null, row: INCOMPLETE }
  }
  else if (input.discovery === 'incomplete' && input.authority === 'live') result = { ...result, settle: false, exportable: false, announcement: null }
  if (!input.stalled || !result.poll) return result
  return { view: 'error', latestUnavailable: false, poll: false, settle: false, exportable: false, announcement: null, row: STALLED }
}

describe('resolveReportView decision table', () => {
  it('covers a known number of reachable combinations', () => {
    expect(combinations.length).toBe(15984)
  })

  it.each(combinations.map(input => [JSON.stringify(input), input] as const))('%s', (_name, input) => {
    const { row: _row, ...want } = expected(input)
    expect(resolveReportView(input)).toEqual(want)
  })

  it('uses every rule row', () => {
    const used = new Set(combinations.map(input => expected(input).row))
    expect([...used].sort()).toEqual([...ROWS.map(row => row.name), STALLED, UNVERIFIED, INCOMPLETE].sort())
  })
})

describe('resolveReportView properties', () => {
  const results = combinations.map(input => ({ input, decision: resolveReportView(input) }))

  it('while verification is pending keeps the view, and announces or settles nothing', () => {
    for (const { input, decision } of results.filter(({ input }) => input.authority === 'live' && input.verification === 'pending' && !input.stalled)) {
      const settledView = resolveReportView({ ...input, verification: 'ok' })
      expect(decision).toEqual({ ...settledView, settle: false, exportable: false, announcement: null })
    }
  })

  it('after a failed verification never shows a build as the primary state, and never exports', () => {
    for (const { decision } of results.filter(({ input }) => input.authority === 'live' && input.verification === 'failed')) {
      expect(['building_over_seal', 'building_placeholder']).not.toContain(decision.view)
      expect(decision.exportable).toBe(false)
      if (decision.poll) expect(['report_unconfirmed', 'error']).toContain(decision.view)
    }
  })

  it('announces success only while the newly sealed report is the one shown', () => {
    for (const { input, decision } of results.filter(({ decision }) => decision.announcement === ANNOUNCEMENTS.sealed)) {
      expect(decision.view).toBe('report')
      expect(decision.latestUnavailable).toBe(false)
      expect(input.manifest).toBe('seal')
      expect(input.discovery).not.toBe('run_other')
    }
  })

  it('announces failure only when the shown view is not the newly sealed report and nothing is still building', () => {
    for (const { input, decision } of results.filter(({ decision }) => decision.announcement === ANNOUNCEMENTS.ended)) {
      expect(decision.view === 'report' && !decision.latestUnavailable && input.manifest === 'seal').toBe(false)
      expect(decision.poll).toBe(false)
    }
  })

  it('announces a replacement only while the replacement’s own seal is displayed', () => {
    for (const { input, decision } of results.filter(({ decision }) => decision.announcement === ANNOUNCEMENTS.displaced)) {
      expect(input.discovery).toBe('run_other')
      expect(input.manifest).toBe('seal')
      expect(decision.view).toBe('report')
      expect(decision.latestUnavailable).toBe(false)
    }
  })

  it('gates Refresh while any run known to be building is shown or pending', () => {
    for (const { input, decision } of results.filter(({ input }) => input.authority === 'live' && !input.stalled)) {
      const pending = input.requested === 'building' || input.requested === 'unknown'
      const shownBuilding = ['building', 'fallback_building'].includes(input.manifest) || (input.manifest === 'fallback_unknown' && input.watching)
      const replacementEnded = input.discovery === 'run_other' && ['unavailable', 'fallback_ended'].includes(input.manifest)
      const pendingBuild = pending && input.manifest !== 'seal' && input.manifest !== 'protocol' && !replacementEnded
      if (shownBuilding || pendingBuild) {
        expect(decision.poll).toBe(true)
        expect(decision.exportable).toBe(false)
      }
    }
  })

  it('announces only a building message while anything is still building', () => {
    for (const { decision } of results.filter(({ decision }) => decision.poll)) {
      expect([null, ANNOUNCEMENTS.building, ANNOUNCEMENTS.buildingFirst]).toContain(decision.announcement)
    }
  })

  it('never announces a visible seal over a placeholder', () => {
    for (const { decision } of results.filter(({ decision }) => decision.view !== 'building_over_seal')) {
      expect(decision.announcement).not.toBe(ANNOUNCEMENTS.building)
    }
  })

  it('settles a pending request whose replacing run ended, whatever the original run is doing', () => {
    for (const { decision } of results.filter(({ input }) => input.authority === 'live' && input.verification === 'ok' && !input.stalled && input.discovery === 'run_other'
      && ['unavailable', 'fallback_ended'].includes(input.manifest))) {
      expect(decision.settle).toBe(true)
      expect(decision.poll).toBe(false)
      expect(decision.announcement).toBe(ANNOUNCEMENTS.ended)
    }
  })

  it('settles on a readable replacement seal before looking at the replaced request’s status', () => {
    for (const { input, decision } of results.filter(({ input }) => input.authority === 'live' && input.verification === 'ok' && input.discovery === 'run_other' && input.manifest === 'seal')) {
      expect(decision).toEqual({
        view: 'report', latestUnavailable: false, poll: false, settle: true, exportable: input.gate === 'none', announcement: ANNOUNCEMENTS.displaced,
      })
    }
  })

  it('never polls once reads have stalled, and shows the retry state instead of a build', () => {
    for (const { input, decision } of results.filter(({ input }) => input.authority === 'live' && input.stalled)) {
      expect(decision.poll).toBe(false)
      const unstalled = resolveReportView({ ...input, stalled: false })
      expect(decision).toEqual(unstalled.poll ? { view: 'error', latestUnavailable: false, poll: false, settle: false, exportable: false, announcement: null } : unstalled)
    }
  })

  it('never shows an unconfirmed run as building or blocks Export without a confirmed build', () => {
    const unconfirmed = results.filter(({ input }) => input.authority === 'live' && input.manifest === 'fallback_unknown' && !input.watching
      && input.requested !== 'building' && input.requested !== 'unknown')
    expect(unconfirmed.length).toBeGreaterThan(0)
    for (const { input, decision } of unconfirmed) {
      expect(decision.poll).toBe(false)
      expect(['building_over_seal', 'building_placeholder']).not.toContain(decision.view)
      if (input.discovery !== 'run_other') {
        expect(decision.view).toBe('report_unconfirmed')
        expect(decision.exportable).toBe(input.gate === 'none' && input.verification === 'ok' && input.discovery !== 'incomplete')
      }
    }
  })

  it('never lets a read error end a known build, enable Refresh or settle a request', () => {
    for (const { input, decision } of results.filter(({ input }) => input.authority === 'live' && input.readFailed && !input.stalled)) {
      const withoutError = resolveReportView({ ...input, readFailed: false })
      if (withoutError.poll) expect(decision).toEqual(withoutError)
      if (decision.view === 'error') {
        expect(decision.settle).toBe(false)
        expect(decision.announcement).toBeNull()
      }
    }
  })

  it('never treats an incomplete or errored discovery as complete and empty', () => {
    for (const { decision } of results.filter(({ input }) => listUnknown(input.discovery))) expect(decision.view).not.toBe('no_report')
  })

  it('gives mismatch precedence over denial and blocks every action without live authority', () => {
    for (const { input, decision } of results.filter(({ input }) => input.authority !== 'live')) {
      expect(decision).toEqual({ view: input.authority, latestUnavailable: false, poll: false, settle: false, exportable: false, announcement: null })
    }
  })

  it('enables Export and Copy only on a settled report without a pending Refresh command', () => {
    for (const { input, decision } of results.filter(({ decision }) => decision.exportable)) {
      expect(['report', 'report_unconfirmed']).toContain(decision.view)
      expect(input.gate).toBe('none')
      expect(input.authority).toBe('live')
      expect(decision.poll).toBe(false)
    }
  })

  it('polls exactly while a building view is shown and settles only a pending request', () => {
    for (const { input, decision } of results) {
      const built = decision.view === 'building_over_seal' || decision.view === 'building_placeholder'
      if (built) expect(decision.poll).toBe(true)
      else if (decision.poll) {
        expect(input.verification === 'failed' || input.discovery === 'incomplete').toBe(true)
        expect(['report_unconfirmed', 'incomplete_list', 'error']).toContain(decision.view)
      }
      if (decision.settle) expect(input.requested).not.toBe('none')
    }
  })
})

describe('Every settled view offers recovery', () => {
  const asView = (decision: Decision, canRefresh: boolean): RecoveryView | 'terminal' => {
    const sealed = (latestUnconfirmed: boolean, building: boolean): RecoveryView => ({ kind: 'sealed', latestUnavailable: decision.latestUnavailable, latestUnconfirmed, building, canRefresh })
    const placeholder = (value: RecoveryView['placeholder']): RecoveryView => ({ kind: 'placeholder', placeholder: value, building: value === 'building', canRefresh })
    const views: Record<DecisionView, RecoveryView | 'terminal'> = {
      report: sealed(false, false),
      report_unconfirmed: sealed(true, false),
      building_over_seal: sealed(false, true),
      building_placeholder: placeholder('building'),
      incomplete_list: placeholder('list_incomplete'),
      unavailable: placeholder('failed'),
      protocol: placeholder('protocol_not_frozen'),
      no_report: placeholder('no_report'),
      error: { kind: 'error', building: false, canRefresh },
      loading: { kind: 'loading', building: false, canRefresh },
      denied: 'terminal',
      mismatch: 'terminal',
    }
    return views[decision.view]
  }

  it('gives every non-success view a recovery the page can act on, for every reachable decision', () => {
    const seen = new Set<DecisionView>()
    for (const input of combinations) for (const canRefresh of [false, true]) {
      const decision = resolveReportView(input)
      seen.add(decision.view)
      const view = asView(decision, canRefresh)
      if (view === 'terminal') continue
      const recovery = recoveryFor(view)
      const success = decision.view === 'report' && !decision.latestUnavailable
      const inProgress = ['loading', 'building_over_seal', 'building_placeholder'].includes(decision.view)
      if (success) expect(recovery).toBe('success')
      else if (inProgress) expect(recovery).toBe('in_progress')
      else expect(recovery === 'retry' || (recovery === 'refresh' && canRefresh)).toBe(true)
    }
    expect([...seen].sort()).toEqual(['building_over_seal', 'building_placeholder', 'denied', 'error', 'incomplete_list', 'loading', 'mismatch', 'no_report', 'protocol', 'report', 'report_unconfirmed', 'unavailable'])
  })
})
