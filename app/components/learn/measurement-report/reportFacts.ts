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
export type RequestRecord = { id: string, cutoff: number, range: EnrollmentRange, discovered: boolean, listed: boolean, replacedBy: string | null }
export type SessionPhase = 'discovering' | 'ready' | 'no_grant' | 'failed'
export type NoticeScope = { target: string | null, seal: string | null, building: boolean, view: string | null, refusal: number | null }
export type ReportNotice = { tone: 'warning' | 'destructive', title: string, body: string } & NoticeScope
export type ReportEvent = { text: string, after: string | null } & NoticeScope

type ExactFact = { status: DecisionRequested, receipt: UnavailableManifest | null, at: number }
type OrdinaryFact = { kind: 'seal', seal: string, at: number } | { kind: 'building' | 'unavailable' | 'protocol', receipt: UnavailableManifest, at: number }
type RunFacts = { exact: ExactFact | null, exactFailed: number, ordinary: OrdinaryFact | null, buildSeen: number, failed: number, settled: number }
type SealFacts = { manifest: SealedManifest, cells: ReportCell[] | null, verified: number, refused: number }
export type Carry = { read: TargetRead, build: BuildingRun | null }

export type ReportFacts = {
  runs: Record<string, RunFacts>
  seals: Record<string, SealFacts>
  request: RequestRecord | null
  failures: number
  carry: Carry | null
  since: number
  expired: boolean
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
  | { type: 'cycle', run: string, at: number, ok: boolean, confirmed: boolean }
  | { type: 'target', at: number, carry: Carry | null }
  | { type: 'request', request: RequestRecord | null }
  | { type: 'listed', requestId: string | null, latest: string | null, discovery: ReportDiscovery | null }
  | { type: 'discovered', phase: SessionPhase, discovery: ReportDiscovery | null }
  | { type: 'retry' }
  | { type: 'expired' }
  | { type: 'requesting', token: number }
  | { type: 'exporting', token: number }
  | { type: 'notice', notice: ReportNotice | null }
  | { type: 'event', event: ReportEvent | null }

export const NO_READ: TargetRead = { target: null, state: 'none', seal: null, receipt: null, cells: null }
export const EMPTY_FACTS: ReportFacts = {
  runs: {}, seals: {}, request: null, failures: 0, carry: null, since: 0, expired: false,
  phase: 'discovering', discovery: null, discoveryErrored: false, requesting: 0, exporting: 0, notice: null, event: null,
}
const NO_RUN: RunFacts = { exact: null, exactFailed: 0, ordinary: null, buildSeen: 0, failed: 0, settled: 0 }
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
  const current = facts.seals[manifest.reportRunId] ?? { manifest, cells: null, verified: 0, refused: 0 }
  return { ...facts, seals: { ...facts.seals, [manifest.reportRunId]: update({ ...current, manifest }) } }
}

export function reduce(facts: ReportFacts, event: FactEvent): ReportFacts {
  switch (event.type) {
    case 'exact': {
      if (!event.manifest) return withRun(facts, event.run, current => ({ ...current, exactFailed: Math.max(current.exactFailed, event.at) }))
      const status = exactStatus(event.manifest, event.run)
      const receipt = event.manifest.status !== 'sealed' ? event.manifest : null
      const next = withRun(facts, event.run, current => current.exact && current.exact.at > event.at ? current : {
        ...current, exact: { status, receipt, at: event.at }, buildSeen: status === 'building' ? Math.max(current.buildSeen, event.at) : current.buildSeen,
      })
      return event.manifest.status === 'sealed' && status === 'sealed' ? withSeal(next, event.manifest) : next
    }
    case 'manifest': {
      const manifest = event.manifest
      const fact: OrdinaryFact = manifest.status === 'sealed'
        ? { kind: 'seal', seal: manifest.reportRunId, at: event.at }
        : { kind: placeholderKind(manifest), receipt: manifest, at: event.at }
      const next = withRun(facts, event.run, current => current.ordinary && current.ordinary.at > event.at ? current : {
        ...current, ordinary: fact, buildSeen: fact.kind === 'building' ? Math.max(current.buildSeen, event.at) : current.buildSeen,
      })
      return manifest.status === 'sealed' ? withSeal(next, manifest) : next
    }
    case 'cells':
      return withSeal(facts, event.seal, current => current.refused > event.at ? current : { ...current, cells: event.cells, verified: event.at })
    case 'refused': {
      const current = facts.seals[event.seal]
      if (!current || current.verified > event.at) return facts
      return withSeal(facts, current.manifest, seal => ({ ...seal, refused: Math.max(seal.refused, event.at) }))
    }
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
      return { ...facts, request: event.request }
    case 'listed': {
      const listed = event.discovery ? { ...facts, discovery: event.discovery, discoveryErrored: false } : { ...facts, discoveryErrored: true }
      const request = listed.request
      if (!request || request.id !== event.requestId) return listed
      if (!event.discovery) return { ...listed, request: { ...request, listed: true } }
      const replacedBy = event.latest && event.latest !== request.id ? event.latest : request.replacedBy
      return { ...listed, request: { ...request, discovered: true, listed: true, replacedBy } }
    }
    case 'discovered':
      return { ...facts, phase: event.phase, discovery: event.discovery ?? facts.discovery }
    case 'retry':
      return { ...facts, failures: 0, notice: null, event: null }
    case 'expired':
      return { ...facts, expired: true }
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

export function usableSeal(facts: ReportFacts, id: string | null | undefined): SealFacts | null {
  const seal = id ? facts.seals[id] : undefined
  return seal?.cells && seal.verified > seal.refused ? seal : null
}
export function sealRefused(facts: ReportFacts, id: string) {
  const seal = facts.seals[id]
  return !!seal && seal.refused >= seal.verified && seal.refused > 0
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
  return seals.some(id => !!id && (facts.seals[id]?.refused ?? 0) > lastRead)
}

export function requestedStatus(facts: ReportFacts): DecisionRequested | 'none' {
  const request = facts.request
  if (!request) return 'none'
  if (request.replacedBy && exactOf(facts.runs[request.replacedBy])?.status === 'unavailable') return 'unavailable'
  const run = facts.runs[request.id]
  const exact = exactOf(run)
  if (!exact) return 'unknown'
  let status = exact.status
  if (status === 'sealed' && !request.replacedBy && !usableSeal(facts, request.id)) status = 'unknown'
  const ordinary = run!.ordinary
  if (inFlight(status) && ordinary && ordinary.kind === 'unavailable' && ordinary.at > exact.at) status = 'unavailable'
  return status
}

export function inRange(seal: SealedManifest, range: EnrollmentRange | null) {
  return !!range && seal.query.enrollmentStartAt === range.start && seal.query.enrollmentEndAt === range.end
}
const sealed = (target: string, state: DecisionManifest, seal: SealFacts): TargetRead => ({ target, state, seal: seal.manifest, receipt: null, cells: seal.cells })
const placeholder = (target: string, state: DecisionManifest, receipt: UnavailableManifest | null): TargetRead => ({ target, state, seal: null, receipt, cells: null })

export type DeriveContext = { range: EnrollmentRange | null, pending: boolean }

export function deriveRead(facts: ReportFacts, target: string | null, context: DeriveContext): TargetRead {
  if (!target || facts.expired) return NO_READ
  const run = facts.runs[target]
  const exact = exactOf(run)
  const ordinary = run?.ordinary ?? null
  const candidate = usableSeal(facts, target)
  const withdrawn = !!candidate && ((!!ordinary && ordinary.kind !== 'seal' && ordinary.kind !== 'building' && ordinary.at > candidate.verified)
    || (exact?.status === 'unavailable' && exact.at > candidate.verified))
  const own = withdrawn ? null : candidate
  if (own) return sealed(target, 'seal', own)
  const named = ordinary?.kind === 'seal' ? usableSeal(facts, ordinary.seal) : null
  const ownNamed = ordinary?.kind === 'seal' && ordinary.seal === target
  const fallback = named && !ownNamed && (!context.range || inRange(named.manifest, context.range)) ? named : null
  const unverified = ordinary?.kind === 'seal' && !fallback && !(ownNamed && named)
  const exactBuilding = exact?.status === 'building' || (exact?.status === 'sealed' && !own)
  const ordinaryBuilding = ordinary?.kind === 'building'
  if (ordinary && (ordinary.kind === 'unavailable' || ordinary.kind === 'protocol') && !(exactBuilding && exact!.at > ordinary.at)) {
    return placeholder(target, ordinary.kind, ordinary.receipt)
  }
  if (exact?.status === 'unavailable' && !(ordinaryBuilding && ordinary!.at > exact.at)) {
    if (fallback) return sealed(target, 'fallback_ended', fallback)
    return unverified ? { ...NO_READ, target, state: 'reading' } : placeholder(target, 'unavailable', exact.receipt)
  }
  const carried = facts.carry?.read
  const carriedSeal = carried?.seal && carried.cells && usableSeal(facts, carried.seal.reportRunId) && inRange(carried.seal, context.range)
    ? usableSeal(facts, carried.seal.reportRunId)
    : null
  if (exactBuilding || ordinaryBuilding) {
    if (fallback) return sealed(target, 'fallback_building', fallback)
    return carriedSeal ? sealed(target, 'fallback_building', carriedSeal) : placeholder(target, 'building', ordinary?.kind === 'building' ? ordinary.receipt : null)
  }
  if (fallback) return exact ? sealed(target, exact.status === 'unknown' ? 'fallback_unknown' : 'fallback_ended', fallback) : { ...NO_READ, target, state: 'reading' }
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
      run.ordinary && run.ordinary.kind !== 'seal' && run.ordinary.kind !== 'building' ? run.ordinary.at : 0,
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
  if ((facts.runs[target]?.buildSeen ?? 0) > 0) return true
  return !!facts.carry?.build && unconfirmedTarget(facts, target, read)
}
