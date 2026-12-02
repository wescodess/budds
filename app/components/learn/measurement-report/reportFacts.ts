import { placeholderOf, type ReportCell, type ReportManifest, type SealedManifest, type UnavailableManifest } from './model'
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
export type RequestRecord = { id: string, cutoff: number, range: EnrollmentRange, discovered: boolean, replacedBy: string | null }

type ExactFact = { status: DecisionRequested, receipt: UnavailableManifest | null, at: number }
type OrdinaryFact = { kind: 'seal', seal: string, at: number } | { kind: 'building' | 'unavailable' | 'protocol', receipt: UnavailableManifest, at: number }
type RunFacts = { exact: ExactFact | null, ordinary: OrdinaryFact | null, buildSeen: number, failed: number, settled: number }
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
}

export type FactEvent =
  | { type: 'exact', run: string, at: number, manifest: ReportManifest | null }
  | { type: 'manifest', run: string, at: number, manifest: ReportManifest }
  | { type: 'cells', seal: SealedManifest, at: number, cells: ReportCell[] }
  | { type: 'refused', seal: string, at: number }
  | { type: 'cycle', run: string, at: number, ok: boolean, confirmed: boolean }
  | { type: 'target', at: number, carry: Carry | null }
  | { type: 'request', request: RequestRecord | null }
  | { type: 'listed', requestId: string, latest: string | null }
  | { type: 'retry' }
  | { type: 'expired' }

export const NO_READ: TargetRead = { target: null, state: 'none', seal: null, receipt: null, cells: null }
export const EMPTY_FACTS: ReportFacts = { runs: {}, seals: {}, request: null, failures: 0, carry: null, since: 0, expired: false }
const NO_RUN: RunFacts = { exact: null, ordinary: null, buildSeen: 0, failed: 0, settled: 0 }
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
      const status = event.manifest ? exactStatus(event.manifest, event.run) : 'unknown'
      const receipt = event.manifest && event.manifest.status !== 'sealed' ? event.manifest : null
      const next = withRun(facts, event.run, current => current.exact && current.exact.at > event.at ? current : {
        ...current, exact: { status, receipt, at: event.at }, buildSeen: status === 'building' ? Math.max(current.buildSeen, event.at) : current.buildSeen,
      })
      return event.manifest?.status === 'sealed' && status === 'sealed' ? withSeal(next, event.manifest) : next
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
      const unconfirmed = !event.ok || (run.ordinary?.kind === 'seal' && run.ordinary.seal !== event.run && run.exact?.status === 'unknown')
      return { ...next, failures: !event.confirmed && unconfirmed ? facts.failures + 1 : 0 }
    }
    case 'target':
      return { ...facts, carry: event.carry, since: event.at }
    case 'request':
      return { ...facts, request: event.request }
    case 'listed': {
      const request = facts.request
      if (!request || request.id !== event.requestId) return facts
      const replacedBy = event.latest && event.latest !== request.id ? event.latest : request.replacedBy
      return { ...facts, request: { ...request, discovered: true, replacedBy } }
    }
    case 'retry':
      return { ...facts, failures: 0 }
    case 'expired':
      return { ...facts, expired: true }
  }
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
  return Math.max(current.exact?.at ?? 0, current.ordinary?.at ?? 0, current.failed, current.settled) > facts.since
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
  const run = facts.runs[request.id]
  const exact = run?.exact
  if (!exact) return 'unknown'
  let status = exact.status
  if (status === 'sealed' && !usableSeal(facts, request.id)) status = 'unknown'
  const ordinary = run.ordinary
  if (inFlight(status) && ordinary && ordinary.kind === 'unavailable' && ordinary.at > exact.at) status = 'unavailable'
  return status
}

function inRange(seal: SealedManifest, range: EnrollmentRange | null) {
  return !!range && seal.query.enrollmentStartAt === range.start && seal.query.enrollmentEndAt === range.end
}
const sealed = (target: string, state: DecisionManifest, seal: SealFacts): TargetRead => ({ target, state, seal: seal.manifest, receipt: null, cells: seal.cells })
const placeholder = (target: string, state: DecisionManifest, receipt: UnavailableManifest | null): TargetRead => ({ target, state, seal: null, receipt, cells: null })

export type DeriveContext = { range: EnrollmentRange | null, pending: boolean }

export function deriveRead(facts: ReportFacts, target: string | null, context: DeriveContext): TargetRead {
  if (!target || facts.expired) return NO_READ
  const run = facts.runs[target]
  const exact = run?.exact ?? null
  const ordinary = run?.ordinary ?? null
  const candidate = usableSeal(facts, target)
  const withdrawn = !!candidate && ((!!ordinary && ordinary.kind !== 'seal' && ordinary.kind !== 'building' && ordinary.at > candidate.verified)
    || (exact?.status === 'unavailable' && exact.at > candidate.verified))
  const own = withdrawn ? null : candidate
  if (own) return sealed(target, 'seal', own)
  const fallback = ordinary?.kind === 'seal' && ordinary.seal !== target ? usableSeal(facts, ordinary.seal) : null
  const pendingFallback = ordinary?.kind === 'seal' && ordinary.seal !== target && !fallback && !sealRefused(facts, ordinary.seal)
  const exactBuilding = exact?.status === 'building' || (exact?.status === 'sealed' && !own)
  const ordinaryBuilding = ordinary?.kind === 'building'
  if (ordinary && (ordinary.kind === 'unavailable' || ordinary.kind === 'protocol') && !(exactBuilding && exact!.at > ordinary.at)) {
    return placeholder(target, ordinary.kind, ordinary.receipt)
  }
  if (exact?.status === 'unavailable' && !(ordinaryBuilding && ordinary!.at > exact.at)) {
    if (fallback) return sealed(target, 'fallback_ended', fallback)
    return pendingFallback ? { ...NO_READ, target, state: 'reading' } : placeholder(target, 'unavailable', exact.receipt)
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
  if (ordinary || exact) return { ...NO_READ, target, state: 'reading' }
  if (carried && carried.target !== target) {
    if (carried.state === 'building' || (carried.state === 'fallback_building' && !carriedSeal)) return placeholder(target, 'building', null)
    if (carried.state === 'fallback_building' || (context.pending && carriedSeal)) return sealed(target, 'fallback_building', carriedSeal!)
    if (readFailed(facts, target) && carriedSeal) return sealed(target, 'fallback_unknown', carriedSeal)
  }
  return { ...NO_READ, target, state: 'reading' }
}

export function unconfirmedTarget(facts: ReportFacts, target: string, read: TargetRead) {
  const run = facts.runs[target]
  return read.state === 'fallback_unknown' || (!run?.exact && !run?.ordinary)
}
export function buildKnown(facts: ReportFacts, target: string | null, read: TargetRead) {
  if (!target) return false
  if ((facts.runs[target]?.buildSeen ?? 0) > 0) return true
  return !!facts.carry?.build && unconfirmedTarget(facts, target, read)
}
