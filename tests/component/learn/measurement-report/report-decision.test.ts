import { describe, expect, it } from 'vitest'
import {
  ANNOUNCEMENTS, resolveReportView,
  type Decision, type DecisionAuthority, type DecisionDiscovery, type DecisionGate, type DecisionInput, type DecisionManifest, type DecisionRequested,
} from '~/components/learn/measurement-report/reportDecision'

const AUTHORITIES: DecisionAuthority[] = ['live', 'mismatch', 'denied']
const GATES: DecisionGate[] = ['none', 'refresh']
const DISCOVERIES: DecisionDiscovery[] = ['run', 'run_other', 'empty', 'incomplete', 'errored']
const REQUESTED: DecisionRequested[] = ['none', 'building', 'sealed', 'unavailable', 'unknown']
const MANIFESTS: DecisionManifest[] = ['seal', 'fallback_building', 'fallback_ended', 'building', 'unavailable', 'protocol', 'reading', 'none']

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
  for (const requested of REQUESTED) for (const manifest of MANIFESTS) for (const watching of [false, true]) {
    const input = { authority, gate, discovery, requested, manifest, watching }
    if (reachable(input)) combinations.push(input)
  }

type Expected = Omit<Decision, 'exportable'> & { reportable: boolean }
type Row = { name: string, when: (input: DecisionInput) => boolean, then: (input: DecisionInput) => Expected }

const idle = { latestUnavailable: false, poll: false, settle: false, reportable: false, announcement: null }
const listUnknown = (discovery: DecisionDiscovery) => discovery === 'incomplete' || discovery === 'errored'
const watchEnd = (input: DecisionInput, success: boolean) => input.watching ? success ? ANNOUNCEMENTS.sealed : ANNOUNCEMENTS.ended : null
function plain(input: DecisionInput): Expected {
  switch (input.manifest) {
    case 'seal': return { ...idle, view: 'report', reportable: true, announcement: watchEnd(input, true) }
    case 'fallback_ended': return { ...idle, view: 'report', latestUnavailable: true, reportable: true, announcement: watchEnd(input, false) }
    case 'fallback_building': return { ...idle, view: 'building_over_seal', poll: true }
    case 'building': return { ...idle, view: 'building_placeholder', poll: true }
    case 'unavailable': return { ...idle, view: listUnknown(input.discovery) ? 'incomplete_list' : 'unavailable', announcement: watchEnd(input, false) }
    case 'protocol': return { ...idle, view: 'protocol', announcement: watchEnd(input, false) }
    case 'reading': return { ...idle, view: 'loading' }
    case 'none': return { ...idle, view: input.discovery === 'empty' ? 'no_report' : 'incomplete_list', announcement: watchEnd(input, false) }
  }
}

const ROWS: Row[] = [
  { name: 'mismatch shows the reload recovery', when: i => i.authority === 'mismatch', then: () => ({ ...idle, view: 'mismatch' }) },
  { name: 'denial shows the denied state', when: i => i.authority === 'denied', then: () => ({ ...idle, view: 'denied' }) },
  { name: 'no request follows the ordinary read', when: i => i.requested === 'none', then: plain },
  {
    name: 'a building request whose own seal is readable settles as sealed',
    when: i => (i.requested === 'building' || i.requested === 'unknown') && i.discovery !== 'run_other' && i.manifest === 'seal',
    then: () => ({ ...idle, view: 'report', reportable: true, settle: true, announcement: ANNOUNCEMENTS.sealed }),
  },
  {
    name: 'a building request with reports off settles as ended',
    when: i => (i.requested === 'building' || i.requested === 'unknown') && i.manifest === 'protocol',
    then: () => ({ ...idle, view: 'protocol', settle: true, announcement: ANNOUNCEMENTS.ended }),
  },
  {
    name: 'a building request keeps any readable seal under the building banner',
    when: i => (i.requested === 'building' || i.requested === 'unknown') && ['seal', 'fallback_building', 'fallback_ended'].includes(i.manifest),
    then: () => ({ ...idle, view: 'building_over_seal', poll: true }),
  },
  {
    name: 'a building request without a readable seal shows the building placeholder',
    when: i => i.requested === 'building' || i.requested === 'unknown',
    then: () => ({ ...idle, view: 'building_placeholder', poll: true }),
  },
  {
    name: 'a finished request waits while its target is still being read',
    when: i => i.manifest === 'reading',
    then: () => ({ ...idle, view: 'loading' }),
  },
  {
    name: 'a finished request replaced by a building run settles and keeps the build state',
    when: i => i.discovery === 'run_other' && (i.manifest === 'building' || i.manifest === 'fallback_building'),
    then: i => ({ ...plain({ ...i, watching: false }), settle: true, announcement: null }),
  },
  {
    name: 'a finished request replaced by a sealed run settles as replaced',
    when: i => i.discovery === 'run_other' && i.manifest === 'seal',
    then: () => ({ ...idle, view: 'report', reportable: true, settle: true, announcement: ANNOUNCEMENTS.displaced }),
  },
  {
    name: 'a finished request replaced by an unreadable run settles as ended',
    when: i => i.discovery === 'run_other',
    then: i => ({ ...plain({ ...i, watching: false }), settle: true, announcement: ANNOUNCEMENTS.ended }),
  },
  {
    name: 'a finished request whose ordinary read still reports building keeps polling',
    when: i => i.manifest === 'building',
    then: () => ({ ...idle, view: 'building_placeholder', poll: true }),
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

function expected(input: DecisionInput): Decision & { row: string } {
  const row = ROWS.find(candidate => candidate.when(input))!
  const { reportable, ...rest } = row.then(input)
  return { ...rest, exportable: reportable && input.gate === 'none', row: row.name }
}

describe('resolveReportView decision table', () => {
  it('covers a known number of reachable combinations', () => {
    expect(combinations.length).toBe(1164)
  })

  it.each(combinations.map(input => [JSON.stringify(input), input] as const))('%s', (_name, input) => {
    const { row: _row, ...want } = expected(input)
    expect(resolveReportView(input)).toEqual(want)
  })

  it('uses every rule row', () => {
    const used = new Set(combinations.map(input => expected(input).row))
    expect([...used].sort()).toEqual(ROWS.map(row => row.name).sort())
  })
})

describe('resolveReportView properties', () => {
  const results = combinations.map(input => ({ input, decision: resolveReportView(input) }))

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
    for (const { input, decision } of results.filter(({ input }) => input.authority === 'live')) {
      const shownBuilding = input.manifest === 'building' || input.manifest === 'fallback_building'
      const pendingBuild = (input.requested === 'building' || input.requested === 'unknown')
        && !(input.discovery !== 'run_other' && input.manifest === 'seal') && input.manifest !== 'protocol'
      if (shownBuilding || pendingBuild) {
        expect(decision.poll).toBe(true)
        expect(decision.exportable).toBe(false)
      }
    }
  })

  it('announces nothing while the requested run is still building', () => {
    for (const { input, decision } of results.filter(({ input, decision }) => decision.poll && input.discovery !== 'run_other')) {
      expect(decision.announcement).toBeNull()
      expect(input.watching && decision.settle).toBe(false)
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
      expect(decision.view).toBe('report')
      expect(input.gate).toBe('none')
      expect(input.authority).toBe('live')
      expect(decision.poll).toBe(false)
    }
  })

  it('polls exactly while a building view is shown and settles only a pending request', () => {
    for (const { input, decision } of results) {
      expect(decision.poll).toBe(decision.view === 'building_over_seal' || decision.view === 'building_placeholder')
      if (decision.settle) expect(input.requested).not.toBe('none')
    }
  })
})
