import { LEARN_V2_MEASUREMENT_REPORT_VERSION } from '#shared/learn-v2-measurement-report'
import { placeholderOf, type ReportCell, type ReportDiscovery, type ReportManifest, type SealedManifest, type UnavailableManifest } from './model'
import type { DecisionManifest, DecisionRequested } from './reportDecision'

export type EnrollmentRange = { start: number, end: number }
export type BuildingRun = { reportRunId: string, cutoff: number }
export type TargetRead = {
  target: string | null
  state: DecisionManifest
  seal: SealedManifest | null
  receipt: UnavailableManifest | null
  cells: ReportCell[] | null
}
export type RequestRecord = { id: string, cutoff: number, range: EnrollmentRange, discovered: boolean, listed: boolean, replacedBy: string | null, overtaken?: boolean }
export type SessionPhase = 'discovering' | 'ready' | 'no_grant' | 'failed'
export type ReportAction = 'copy' | 'export' | 'refresh' | 'retry' | 'recheck'
export type NoticeScope = { target: string | null, seal: string | null, building: boolean, view: string | null, refusal: number | null, action: ReportAction | null }
export type ReportNotice = { tone: 'warning' | 'destructive', title: string, body: string, recovery?: 'refresh' | 'repeat' } & NoticeScope
export type ReportEvent = { text: string, after: string | null } & NoticeScope

type ExactFact = { status: DecisionRequested, receipt: UnavailableManifest | null, at: number }
type OrdinaryFact = { kind: 'seal', seal: string, at: number } | { kind: 'building' | 'unavailable' | 'protocol', receipt: UnavailableManifest, at: number }
type RunFacts = { exact: ExactFact | null, exactEndedAt: number, exactEndedPrevAt: number, exactFailed: number, ordinary: OrdinaryFact | null, buildSeen: number, sealedAt: number, endedAt: number, resolvedAt: number, failed: number, settled: number }
type SealFacts = { manifest: SealedManifest, cells: ReportCell[] | null, verified: number }
export type Carry = { read: TargetRead, build: BuildingRun | null }

export type ReportFacts = {
  runs: Record<string, RunFacts>
  seals: Record<string, SealFacts>
  refusals: Record<string, number>
  closed: Record<string, number>
  request: RequestRecord | null
  requestAt: number
  discoveryAt: number
  discoveredAt: number
  disabledAt: number
  enabledAt: number
  attempt: { at: number, ok: boolean | null } | null
  unverifiedAt: number
  held: { suspended: boolean, recheckFailed: boolean, seal: string | null, state: DecisionManifest } | null
  failures: number
  carry: Carry | null
  since: number
  expired: boolean
  tokenUnconfirmed: boolean
  phase: SessionPhase
  discovery: ReportDiscovery | null
  discoveryErrored: boolean
  requesting: number
  exporting: number
  notice: ReportNotice | null
  event: ReportEvent | null
}

export type FactEvent =
  | { type: 'exact', run: string, at: number, manifest: ReportManifest | null }
  | { type: 'manifest', run: string, at: number, manifest: ReportManifest }
  | { type: 'cells', seal: SealedManifest, at: number, cells: ReportCell[] }
  | { type: 'refused', seal: string, at: number }
  | { type: 'closed', run: string, at: number }
  | { type: 'disabled', at: number }
  | { type: 'cycle', run: string, at: number, ok: boolean, confirmed: boolean }
  | { type: 'target', at: number, carry: Carry | null }
  | { type: 'request', request: RequestRecord | null, at: number }
  | { type: 'listed', requestId: string | null, latest: string | null, discovery: ReportDiscovery | null, at: number, late?: boolean }
  | { type: 'discovered', phase: SessionPhase, discovery: ReportDiscovery | null, at: number }
  | { type: 'retry', at: number }
  | { type: 'unstall' }
  | { type: 'verify', at: number, seal: string | null, state: DecisionManifest }
  | { type: 'verified', at: number, ok: boolean }
  | { type: 'expired' }
  | { type: 'unconfirmed', value: boolean }
  | { type: 'requesting', token: number }
  | { type: 'exporting', token: number }
  | { type: 'notice', notice: ReportNotice | null }
  | { type: 'event', event: ReportEvent | null }

const CLOSED: UnavailableManifest = { version: LEARN_V2_MEASUREMENT_REPORT_VERSION, status: 'failed', reasonCodes: ['report_unavailable'] }
export const NO_READ: TargetRead = { target: null, state: 'none', seal: null, receipt: null, cells: null }
export const EMPTY_FACTS: ReportFacts = {
  runs: {}, seals: {}, refusals: {}, closed: {}, request: null, requestAt: 0, discoveryAt: 0, discoveredAt: 0, disabledAt: 0, enabledAt: 0, attempt: null, unverifiedAt: 0, held: null, failures: 0, carry: null, since: 0, expired: false, tokenUnconfirmed: false,
  phase: 'discovering', discovery: null, discoveryErrored: false, requesting: 0, exporting: 0, notice: null, event: null,
}
const NO_RUN: RunFacts = { exact: null, exactEndedAt: 0, exactEndedPrevAt: 0, exactFailed: 0, ordinary: null, buildSeen: 0, sealedAt: 0, endedAt: 0, resolvedAt: 0, failed: 0, settled: 0 }
const earliest = (current: number, at: number) => current ? Math.min(current, at) : at
export const inFlight = (status: DecisionRequested) => status === 'building' || status === 'unknown'

export function exactStatus(manifest: ReportManifest, reportRunId: string): DecisionRequested {
  if (manifest.status === 'sealed') return manifest.reportRunId === reportRunId ? 'sealed' : 'unknown'
  if (manifest.status === 'building') return 'building'
  return manifest.status === 'disabled' ? 'unknown' : 'unavailable'
}
function placeholderKind(manifest: UnavailableManifest): 'building' | 'unavailable' | 'protocol' {
  const placeholder = placeholderOf(manifest)
  return placeholder === 'building' ? 'building' : placeholder === 'protocol_not_frozen' ? 'protocol' : 'unavailable'
}

function withRun(facts: ReportFacts, run: string, update: (current: RunFacts) => RunFacts): ReportFacts {
  return { ...facts, runs: { ...facts.runs, [run]: update(facts.runs[run] ?? NO_RUN) } }
}
function withSeal(facts: ReportFacts, manifest: SealedManifest, update: (current: SealFacts) => SealFacts = current => current): ReportFacts {
  const current = facts.seals[manifest.reportRunId] ?? { manifest, cells: null, verified: 0 }
  return { ...facts, seals: { ...facts.seals, [manifest.reportRunId]: update({ ...current, manifest }) } }
}

const disabledReceipt = (receipt: UnavailableManifest | null | undefined) => receipt?.status === 'disabled'
function enable(facts: ReportFacts, discovery: ReportDiscovery | null, at: number): ReportFacts {
  if (discovery?.status !== 'available') return facts
  if (!(facts.disabledAt > facts.enabledAt && at > facts.disabledAt)) return { ...facts, enabledAt: Math.max(facts.enabledAt, at) }
  const runs = Object.fromEntries(Object.entries(facts.runs).map(([id, run]) => [id, {
    ...run,
    exact: disabledReceipt(run.exact?.receipt) ? null : run.exact,
    ordinary: run.ordinary && run.ordinary.kind !== 'seal' && disabledReceipt(run.ordinary.receipt) ? null : run.ordinary,
  }]))
  const latest = Math.max(at, facts.since, ...Object.values(facts.runs).map(run => Math.max(run.exact?.at ?? 0, run.ordinary?.at ?? 0, run.failed, run.settled)))
  return { ...facts, runs, enabledAt: at, since: latest }
}

export function reduce(facts: ReportFacts, event: FactEvent): ReportFacts {
  switch (event.type) {
    case 'exact': {
      if (event.manifest?.status === 'disabled') return facts
      if (!event.manifest) return withRun(facts, event.run, current => ({ ...current, exactFailed: Math.max(current.exactFailed, event.at) }))
      const status = exactStatus(event.manifest, event.run)
      const receipt = event.manifest.status !== 'sealed' ? event.manifest : null
      const next = withRun(facts, event.run, current => ({
        ...current,
        exact: current.exact && current.exact.at > event.at ? current.exact : { status, receipt, at: event.at },
        exactEndedAt: status === 'unavailable' ? Math.max(current.exactEndedAt, event.at) : current.exactEndedAt,
        exactEndedPrevAt: status === 'unavailable' ? Math.max(current.exactEndedPrevAt, Math.min(current.exactEndedAt, event.at)) : current.exactEndedPrevAt,
        buildSeen: status === 'building' ? Math.max(current.buildSeen, event.at) : current.buildSeen,
        sealedAt: status === 'sealed' ? Math.max(current.sealedAt, event.at) : current.sealedAt,
        endedAt: status === 'unavailable' ? Math.max(current.endedAt, event.at) : current.endedAt,
        resolvedAt: status === 'sealed' || status === 'unavailable' ? earliest(current.resolvedAt, event.at) : current.resolvedAt,
      }))
      return event.manifest.status === 'sealed' && status === 'sealed' ? withSeal(next, event.manifest) : next
    }
    case 'manifest': {
      if (event.manifest.status === 'disabled') return facts
      const manifest = event.manifest
      const fact: OrdinaryFact = manifest.status === 'sealed'
        ? { kind: 'seal', seal: manifest.reportRunId, at: event.at }
        : { kind: placeholderKind(manifest), receipt: manifest, at: event.at }
      const next = withRun(facts, event.run, current => ({
        ...current,
        ordinary: current.ordinary && current.ordinary.at > event.at ? current.ordinary : fact,
        buildSeen: fact.kind === 'building' ? Math.max(current.buildSeen, event.at) : current.buildSeen,
        sealedAt: fact.kind === 'seal' && fact.seal === event.run ? Math.max(current.sealedAt, event.at) : current.sealedAt,
        endedAt: fact.kind === 'unavailable' ? Math.max(current.endedAt, event.at) : current.endedAt,
        resolvedAt: fact.kind === 'unavailable' || (fact.kind === 'seal' && fact.seal === event.run) ? earliest(current.resolvedAt, event.at) : current.resolvedAt,
      }))
      return manifest.status === 'sealed' ? withSeal(next, manifest) : next
    }
    case 'cells':
      return withSeal(facts, event.seal, current => current.verified > event.at ? current : { ...current, cells: event.cells, verified: event.at })
    case 'disabled':
      return { ...facts, disabledAt: Math.max(facts.disabledAt, event.at) }
    case 'refused':
      return (facts.refusals[event.seal] ?? 0) >= event.at ? facts : { ...facts, refusals: { ...facts.refusals, [event.seal]: event.at } }
    case 'closed':
      return facts.closed[event.run] ? facts : { ...facts, closed: { ...facts.closed, [event.run]: event.at } }
    case 'cycle': {
      const next = withRun(facts, event.run, current => event.ok
        ? { ...current, settled: Math.max(current.settled, event.at) }
        : { ...current, failed: Math.max(current.failed, event.at) })
      const run = next.runs[event.run]!
      const unconfirmed = !event.ok || (run.ordinary?.kind === 'seal' && run.ordinary.seal !== event.run && exactOf(run)?.status === 'unknown')
      return { ...next, failures: !event.confirmed && unconfirmed ? facts.failures + 1 : 0 }
    }
    case 'target':
      return { ...facts, carry: event.carry, since: event.at }
    case 'request':
      return event.at < facts.requestAt ? facts : { ...facts, request: event.request, requestAt: event.at }
    case 'listed': {
      const freshest = !!event.discovery && event.at >= facts.discoveredAt
      const discoveryAt = facts.discoveryAt
      const enabled = enable(facts, event.discovery, event.at)
      const listed = {
        ...enabled,
        ...(freshest ? { discovery: event.discovery, discoveredAt: event.at } : {}),
        ...(event.at >= discoveryAt ? { discoveryErrored: !event.discovery, discoveryAt: event.at } : {}),
      }
      const request = listed.request
      if (!request || request.id !== event.requestId) return listed
      if (!event.discovery) return { ...listed, request: { ...request, listed: true } }
      const resolvedBy = (id: string | null) => {
        const run = id ? listed.runs[id] : undefined
        return !!run && run.resolvedAt > 0 && (event.late || run.resolvedAt < event.at)
      }
      const open = !resolvedBy(request.id) && !resolvedBy(request.replacedBy)
      const replacedBy = open && freshest && event.latest && event.latest !== request.id ? event.latest : request.replacedBy
      const overtaken = request.overtaken || (!open && freshest && event.discovery.isComplete !== false)
      return { ...listed, request: { ...request, discovered: true, listed: true, replacedBy, overtaken } }
    }
    case 'discovered': {
      const enabled = enable(facts, event.discovery, event.at)
      if (event.at < enabled.discoveryAt) return enabled
      if (!event.discovery || event.at < enabled.discoveredAt) return { ...enabled, phase: event.phase, discoveryAt: event.at }
      return { ...enabled, phase: event.phase, discovery: event.discovery, discoveryAt: event.at, discoveredAt: event.at, discoveryErrored: false }
    }
    case 'unstall':
      return facts.failures ? { ...facts, failures: 0 } : facts
    case 'retry':
      return { ...facts, failures: 0, notice: null, event: null, since: Math.max(facts.since, event.at) }
    case 'verify': {
      if (facts.attempt && facts.attempt.at > event.at) return facts
      const held = facts.held ? { ...facts.held, suspended: heldSuspended(facts), recheckFailed: heldRecheckFailed(facts) }
        : { suspended: suspended(facts), recheckFailed: recheckFailed(facts), seal: event.seal, state: event.state }
      return { ...facts, attempt: { at: event.at, ok: null }, held }
    }
    case 'verified':
      if (facts.attempt?.at !== event.at) return facts
      return event.ok
        ? { ...facts, attempt: { at: event.at, ok: true }, unverifiedAt: 0, held: null, discoveryErrored: false }
        : { ...facts, attempt: { at: event.at, ok: false }, unverifiedAt: event.at, held: null }
    case 'expired':
      return { ...facts, expired: true }
    case 'unconfirmed':
      return { ...facts, tokenUnconfirmed: event.value }
    case 'requesting':
      return { ...facts, requesting: event.token }
    case 'exporting':
      return { ...facts, exporting: event.token }
    case 'notice':
      return { ...facts, notice: event.notice }
    case 'event':
      return { ...facts, event: event.event }
  }
}

export function exactOf(run: RunFacts | undefined): ExactFact | null {
  if (!run) return null
  const exact = run.exact
  if (!exact) return run.exactFailed ? { status: 'unknown', receipt: null, at: run.exactFailed } : null
  if (run.exactFailed > exact.at && inFlight(exact.status)) return { status: 'unknown', receipt: null, at: run.exactFailed }
  return exact
}

export const refusedAt = (facts: ReportFacts, id: string) => facts.refusals[id] ?? 0
export function confirmedSinceRefusal(facts: ReportFacts, id: string) {
  const refused = refusedAt(facts, id)
  const exact = facts.runs[id]?.exact
  return !refused || (exact?.status === 'sealed' && exact.at > refused)
}
export function sealResolved(facts: ReportFacts, target: string | null) {
  const run = target ? facts.runs[target] : undefined
  if (!run) return false
  const exact = exactOf(run)
  const ended = Math.max(
    run.ordinary && (run.ordinary.kind === 'unavailable' || run.ordinary.kind === 'protocol') ? run.ordinary.at : 0,
    exact?.status === 'unavailable' ? exact.at : 0,
    exact?.status === 'building' ? exact.at : 0,
  )
  return run.sealedAt > ended
}
export function ownSealKnown(facts: ReportFacts, target: string | null) {
  if (!sealResolved(facts, target)) return false
  const run = facts.runs[target!]!
  const refused = refusedAt(facts, target!)
  const unverified = refused >= run.sealedAt || refused >= (facts.seals[target!]?.verified ?? 0)
  return !(refused > 0 && unverified && run.ordinary?.kind === 'seal' && run.ordinary.seal !== target && run.ordinary.at > refused)
}
export const suspended = (facts: ReportFacts) => facts.disabledAt > facts.enabledAt
export const recheckFailed = (facts: ReportFacts) => suspended(facts) && facts.discoveryErrored && facts.discoveryAt > facts.disabledAt
export const heldSuspended = (facts: ReportFacts) => suspended(facts) || !!facts.held?.suspended
export const heldRecheckFailed = (facts: ReportFacts) => recheckFailed(facts) || !!facts.held?.recheckFailed
export function usableSeal(facts: ReportFacts, id: string | null | undefined): SealFacts | null {
  const seal = id ? facts.seals[id] : undefined
  return seal?.cells && seal.verified > refusedAt(facts, id!) ? seal : null
}
export function sealRefused(facts: ReportFacts, id: string) {
  return refusedAt(facts, id) > 0 && refusedAt(facts, id) >= (facts.seals[id]?.verified ?? 0)
}
export function readFailed(facts: ReportFacts, run: string | null) {
  const current = run ? facts.runs[run] : undefined
  return !!current && current.failed > current.settled && current.failed > facts.since
}
export function hasFreshFacts(facts: ReportFacts, run: string) {
  const current = facts.runs[run]
  if (!current) return false
  return Math.max(exactOf(current)?.at ?? 0, current.ordinary?.at ?? 0, current.failed, current.settled) > facts.since
}

export function refusedSinceRead(facts: ReportFacts, run: string) {
  const current = facts.runs[run]
  const lastRead = Math.max(current?.settled ?? 0, current?.failed ?? 0)
  const seals = [run, current?.ordinary?.kind === 'seal' ? current.ordinary.seal : null]
  return seals.some(id => !!id && refusedAt(facts, id) > lastRead)
}

export function requestedStatus(facts: ReportFacts): DecisionRequested | 'none' {
  const request = facts.request
  if (!request) return 'none'
  const replacement = request.replacedBy ? facts.runs[request.replacedBy] : undefined
  if (request.replacedBy && sealResolved(facts, request.replacedBy)) return 'sealed'
  const replacementExact = exactOf(replacement)
  if (replacementExact?.status === 'unavailable') return 'unavailable'
  if (replacement?.ordinary?.kind === 'unavailable' && (!replacementExact || replacement.ordinary.at > replacementExact.at)) return 'unavailable'
  const run = facts.runs[request.id]
  const exact = exactOf(run)
  const ordinary = run?.ordinary
  if (sealResolved(facts, request.id)) return 'sealed'
  if (!exact) return ordinary?.kind === 'unavailable' || (!!run && run.endedAt > run.buildSeen && run.endedAt > run.sealedAt) ? 'unavailable' : 'unknown'
  if (inFlight(exact.status) && run && run.endedAt > Math.max(run.exact?.at ?? 0, run.buildSeen, run.sealedAt)) return 'unavailable'
  return exact.status
}

export function inRange(seal: SealedManifest, range: EnrollmentRange | null) {
  return !!range && seal.query.enrollmentStartAt === range.start && seal.query.enrollmentEndAt === range.end
}
const sealed = (target: string, state: DecisionManifest, seal: SealFacts): TargetRead => ({ target, state, seal: seal.manifest, receipt: null, cells: seal.cells })
const placeholder = (target: string, state: DecisionManifest, receipt: UnavailableManifest | null): TargetRead => ({ target, state, seal: null, receipt, cells: null })

export type DeriveContext = { range: EnrollmentRange | null, pending: boolean }

export const attemptFailed = (facts: ReportFacts) => facts.unverifiedAt > 0

export function pendingRead(facts: ReportFacts, target: string | null, value: TargetRead): TargetRead {
  const held = facts.held
  if (!target || !held || facts.attempt?.ok !== null || value.state === 'none') return value
  const seal = value.seal?.reportRunId ?? null
  if (seal === held.seal && value.state === held.state) return value
  if (seal && seal === held.seal) return { ...value, state: 'fallback_unknown' }
  const kept = usableSeal(facts, held.seal)
  if (kept) return { target, state: 'fallback_unknown', seal: kept.manifest, receipt: null, cells: kept.cells }
  return { ...NO_READ, target, state: 'reading' }
}

export function deriveRead(facts: ReportFacts, target: string | null, context: DeriveContext): TargetRead {
  const value = settledRead(facts, target, context)
  if (!target || !attemptFailed(facts) || facts.closed[target]) return value
  const since = facts.unverifiedAt
  const run = facts.runs[target]
  const confirmedAt = Math.max(run?.ordinary && run.ordinary.kind !== 'seal' ? run.ordinary.at : 0, run?.exact?.status === 'unavailable' ? run.exact.at : 0, run?.endedAt ?? 0)
  if (value.seal && (value.state === 'seal' || value.state === 'fallback_ended')) {
    const verified = facts.seals[value.seal.reportRunId]?.verified ?? 0
    if (value.state === 'seal' || confirmedAt <= since || verified <= since) return { ...value, state: 'fallback_unknown' }
  }
  if ((value.state === 'unavailable' || value.state === 'protocol') && confirmedAt < since) return { ...NO_READ, target, state: 'reading' }
  return value
}

function withdrawalOf(facts: ReportFacts, target: string) {
  const run = facts.runs[target]
  const exact = exactOf(run)
  const ordinary = run?.ordinary ?? null
  const candidate = usableSeal(facts, target)
  const selectedElsewhere = ordinary?.kind === 'seal' && ordinary.seal !== target && ordinary.at > Math.max(run?.sealedAt ?? 0, candidate?.verified ?? 0)
  const withdrawn = !!candidate && (selectedElsewhere || (!!ordinary && ordinary.kind !== 'seal' && ordinary.kind !== 'building' && ordinary.at > candidate.verified)
    || (exact?.status === 'unavailable' && exact.at > candidate.verified))
  const pending = withdrawn && (run?.exactEndedPrevAt ?? 0) <= candidate!.verified
  return { candidate, selectedElsewhere, withdrawn, pending }
}
export const withdrawalPending = (facts: ReportFacts, target: string | null) => !!target && withdrawalOf(facts, target).pending

function settledRead(facts: ReportFacts, target: string | null, context: DeriveContext): TargetRead {
  if (!target || facts.expired || facts.tokenUnconfirmed || heldSuspended(facts)) return NO_READ
  const run = facts.runs[target]
  const exact = exactOf(run)
  const ordinary = run?.ordinary ?? null
  const { candidate, selectedElsewhere, withdrawn, pending } = withdrawalOf(facts, target)
  const ended = (state: DecisionManifest) => pending && state === 'fallback_ended' ? 'fallback_unknown' : state
  const own = withdrawn ? null : candidate
  const named = ordinary?.kind === 'seal' ? usableSeal(facts, ordinary.seal) : null
  const ownNamed = ordinary?.kind === 'seal' && ordinary.seal === target
  const fallback = named && !ownNamed && (!context.range || inRange(named.manifest, context.range)) ? named : null
  if (facts.closed[target]) return fallback ? sealed(target, 'fallback_ended', fallback) : placeholder(target, 'unavailable', CLOSED)
  if (own) return sealed(target, 'seal', own)
  const unverified = ordinary?.kind === 'seal' && !fallback && !(ownNamed && named) && !facts.closed[ordinary.seal]
  const ownSealed = !selectedElsewhere && ownSealKnown(facts, target)
  const exactBuilding = exact?.status === 'building' && !ownSealed
  const ordinaryBuilding = ordinary?.kind === 'building'
  if (ordinary && (ordinary.kind === 'unavailable' || ordinary.kind === 'protocol') && !ownSealed && !(exactBuilding && exact!.at > ordinary.at)) {
    return placeholder(target, ordinary.kind, ordinary.receipt)
  }
  if (exact?.status === 'unavailable' && !ownSealed && !(ordinaryBuilding && ordinary!.at > exact.at)) {
    if (fallback) return sealed(target, ended('fallback_ended'), fallback)
    return unverified ? { ...NO_READ, target, state: 'reading' } : placeholder(target, 'unavailable', exact.receipt)
  }
  if (ownSealed) return { ...NO_READ, target, state: 'reading' }
  const carried = facts.carry?.read
  const carriedSeal = carried?.seal && carried.cells && usableSeal(facts, carried.seal.reportRunId) && inRange(carried.seal, context.range)
    ? usableSeal(facts, carried.seal.reportRunId)
    : null
  if (exactBuilding || ordinaryBuilding) {
    if (fallback) return sealed(target, 'fallback_building', fallback)
    return carriedSeal ? sealed(target, 'fallback_building', carriedSeal) : placeholder(target, 'building', ordinary?.kind === 'building' ? ordinary.receipt : null)
  }
  const runEnded = !!run && run.endedAt > run.buildSeen && run.endedAt > run.sealedAt
  if (fallback && (sealResolved(facts, target) || runEnded)) return sealed(target, ended('fallback_ended'), fallback)
  if (fallback) return exact ? sealed(target, ended(exact.status === 'unknown' ? 'fallback_unknown' : 'fallback_ended'), fallback) : { ...NO_READ, target, state: 'reading' }
  if (carried && carried.target !== target) {
    if (carriedSeal && (context.pending || (carried.state === 'fallback_building' && !ordinary && !run?.exact))) return sealed(target, 'fallback_building', carriedSeal)
    if (!ordinary && !run?.exact && (carried.state === 'building' || carried.state === 'fallback_building')) return placeholder(target, 'building', null)
    if (carriedSeal && readFailed(facts, target)) return sealed(target, 'fallback_unknown', carriedSeal)
  }
  return { ...NO_READ, target, state: 'reading' }
}

export function unconfirmedTarget(facts: ReportFacts, target: string, read: TargetRead) {
  const run = facts.runs[target]
  return read.state === 'fallback_unknown' || (!exactOf(run) && !run?.ordinary)
}

export function buildUnresolved(facts: ReportFacts, target: string | null) {
  if (!target) return false
  const request = facts.request
  if (request && !request.replacedBy && request.id === target && !usableSeal(facts, target) && inFlight(requestedStatus(facts) as DecisionRequested)) return true
  const run = facts.runs[target]
  if (run && run.buildSeen > 0) {
    const exact = exactOf(run)
    const resolved = Math.max(
      usableSeal(facts, target)?.verified ?? 0,
      run.ordinary && run.ordinary.kind !== 'building' && run.ordinary.kind !== 'seal' ? run.ordinary.at : 0,
      run.sealedAt,
      exact && (exact.status === 'unavailable' || exact.status === 'sealed') ? exact.at : 0,
    )
    return resolved < run.buildSeen
  }
  return !!facts.carry?.build && !exactOf(run) && !run?.ordinary
}

export type EffectInput = {
  facts: ReportFacts
  target: string | null
  read: TargetRead
  poll: boolean
  running: boolean
  discovering: boolean
  pollScheduled: boolean
  hasGrant: boolean
}
export type Effects = { read: boolean, rediscover: boolean, poll: boolean }

export function nextEffects(input: EffectInput): Effects {
  const { facts, target } = input
  const ready = facts.phase === 'ready' && input.hasGrant && !facts.expired
  if (suspended(facts)) return { read: false, rediscover: ready && !input.discovering && facts.discoveredAt < facts.disabledAt, poll: false }
  const request = facts.request
  const awaitingListing = !!request && !request.listed
  const gatedRead = !!request && request.id === target && awaitingListing
  const stale = !!target && (!hasFreshFacts(facts, target) || refusedSinceRead(facts, target)
    || (input.read.state === 'reading' && !readFailed(facts, target)))
  return {
    read: ready && !!target && !input.running && !gatedRead && stale,
    rediscover: ready && awaitingListing && !input.discovering,
    poll: ready && input.poll && !input.running && !input.pollScheduled,
  }
}
export function buildKnown(facts: ReportFacts, target: string | null, read: TargetRead) {
  if (!target) return false
  const run = facts.runs[target]
  if (run && run.endedAt > run.buildSeen && run.endedAt > run.sealedAt) return false
  if ((facts.runs[target]?.buildSeen ?? 0) > 0) return true
  return !!facts.carry?.build && unconfirmedTarget(facts, target, read)
}
