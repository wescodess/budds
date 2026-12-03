import { describe, expect, test } from 'vitest'
import type { Id } from '../_generated/dataModel'
import { REPORT_MAX_RANGE_MS, decideReportView, type ReportViewFacts } from './learnV2MeasurementReportView'

const id = (value: string) => value as Id<'learnMeasurementReportRuns'>
const DAY = 86_400_000
const NOW = 100 * DAY
const facts = (overrides: Partial<ReportViewFacts> = {}): ReportViewFacts => ({
  now: NOW, enrollableFrom: 10 * DAY, complete: true, pagesFailed: false, request: null, target: null, shown: null, ...overrides,
})
const run = (name: string, status: 'sealed' | 'building' | 'ended', start = 20 * DAY, end = 50 * DAY, createdAt = 2) => ({ id: id(name), status, start, end, cutoff: end + DAY, createdAt })
const mine = (createdAt = 1) => ({ id: id('mine'), createdAt })
const seal = (name: string, start = 20 * DAY, end = 50 * DAY) => ({ id: id(name), start, end })

describe('server-decided report view', () => {
  test('a complete empty listing builds the first range from enrollableFrom, capped at 90 days', () => {
    expect(decideReportView(facts())).toMatchObject({
      view: { kind: 'placeholder', placeholder: 'no_report' }, refresh: { enabled: true, range: { start: 10 * DAY, end: 10 * DAY + REPORT_MAX_RANGE_MS }, block: null },
    })
  })

  test('names why Refresh is closed and when it opens', () => {
    expect(decideReportView(facts({ enrollableFrom: NOW + DAY })).refresh).toEqual({ enabled: false, range: { start: NOW + DAY, end: NOW }, block: 'opens_after', opensAt: NOW + DAY + 1 })
    expect(decideReportView(facts({ target: run('open', 'sealed', 20 * DAY, NOW + DAY), shown: seal('open', 20 * DAY, NOW + DAY) })).refresh)
      .toMatchObject({ enabled: false, block: 'enrollment_open', opensAt: NOW + DAY })
    expect(decideReportView(facts({ enrollableFrom: 60 * DAY, target: run('early', 'ended') })).refresh).toMatchObject({ enabled: false, block: 'before_frozen' })
    expect(decideReportView(facts({ complete: false })).refresh).toMatchObject({ enabled: false, block: 'list_incomplete' })
  })

  test('a newer run that seals over an open Refresh settles it as replaced', () => {
    expect(decideReportView(facts({ request: mine(), target: run('newer', 'sealed'), shown: seal('newer') }))).toMatchObject({
      view: { kind: 'sealed', fallback: false }, outcome: 'displaced', announcement: 'displaced', poll: false, exportable: true,
    })
  })

  test('the Refresh\'s own seal shown as a fallback for a newer failed run still announces that it sealed', () => {
    expect(decideReportView(facts({ request: mine(), target: run('newer', 'ended'), shown: seal('mine') }))).toMatchObject({
      view: { kind: 'sealed', fallback: true, latestUnavailable: true }, outcome: 'sealed', announcement: 'sealed',
    })
  })

  test('a newer run that sealed before the Refresh was created does not count as a replacement', () => {
    expect(decideReportView(facts({ request: mine(3), target: run('older', 'sealed'), shown: seal('older') }))).toMatchObject({ outcome: 'ended', announcement: 'ended' })
  })

  test('unverified pages never announce a build that cannot be shown', () => {
    expect(decideReportView(facts({ pagesFailed: true, request: mine(), target: run('newer', 'building'), shown: seal('older') }))).toMatchObject({
      view: { kind: 'error' }, building: { reportRunId: 'newer' }, outcome: 'open', announcement: null, poll: true, exportable: false,
    })
  })

  test('the Refresh\'s own seal settles as sealed while a newer run builds, and that build stays gated', () => {
    expect(decideReportView(facts({ request: mine(), target: run('newer', 'building'), shown: seal('mine') }))).toMatchObject({
      outcome: 'sealed', announcement: 'sealed', building: { reportRunId: 'newer' }, poll: true, exportable: false, refresh: { enabled: false },
    })
  })

  test('an incomplete listing holds every outcome open and announces nothing but a build', () => {
    expect(decideReportView(facts({ complete: false, request: mine(), target: run('mine', 'sealed'), shown: seal('mine') })))
      .toMatchObject({ view: { latestUnconfirmed: true }, outcome: 'open', announcement: null, poll: true, exportable: false })
    expect(decideReportView(facts({ complete: false, request: mine(), target: run('mine', 'building') })))
      .toMatchObject({ view: { kind: 'placeholder', placeholder: 'list_incomplete' }, building: { reportRunId: 'mine' }, announcement: 'building_first' })
  })
})
