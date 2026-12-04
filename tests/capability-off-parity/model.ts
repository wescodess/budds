import type { JSONValue } from 'convex/values'
import type { UserIdentity } from 'convex/server'
import type { ReadTrace, Snapshot } from './convex-test-adapter'
import type { NitroRegistration } from './nitro-config'

export type FunctionKind = 'query' | 'mutation' | 'action'
export type RegisteredFunction = {
  kind: 'convex' | 'component'
  id: string
  source: string
  path: string
  component: string
  functionKind: FunctionKind
  visibility: 'public' | 'internal'
  argsDigest: string
  returnsDigest: string
}
export type Registration = RegisteredFunction | NitroRegistration | {
  kind: 'cron'
  id: string
  source: string
  target: string
  args: JSONValue[]
  schedule: JSONValue
} | {
  kind: 'scheduled'
  id: string
  source: string
  target: string
} | {
  kind: 'convex-http'
  id: string
  source: string
  route: string
  method: string
}
export type OutboundResponder = {
  method?: string
  url?: string
  urlPrefix?: string
  bodyIncludes?: string
  once?: boolean
  status: number
  headers?: Record<string, string>
  body?: string
  bodyBase64?: string
}
export type OutboundRequest = {
  method: string
  url: string
  headers: [string, string][]
  body: string
}
export type Input = {
  args?: Record<string, JSONValue>
  identity?: Partial<UserIdentity>
  request?: { path: string, method?: string, headers?: Record<string, string>, body?: string }
  outbound?: OutboundResponder[]
}
export type Outcome =
  | { kind: 'return', value: JSONValue }
  | { kind: 'error', name: string, value: JSONValue }
  | { kind: 'http', status: number, headers: [string, string][], body: string }
export type Observation = {
  outcome: Outcome
  reads: ReadTrace[]
  outbound: OutboundRequest[]
  writes: number
  scheduled: number
  fields: FieldChange[]
  queue: FieldChange[]
}
export type FieldChange = { at: string[], before?: JSONValue, after?: JSONValue }
export type CompactRangeAllowance = {
  component: string
  source: string
  maxExtra?: number
}
export type IndexSubstitutionAllowance = {
  component?: string
  from: string
  to: string
}
export type Case = {
  id: string
  entry: string
  mode: 'success' | 'refusal' | 'disabled'
  compactRange?: CompactRangeAllowance | CompactRangeAllowance[]
  allowReadSavings?: { reason: string }
  allowEmptyMeasurementReads?: { reason: string }
  allowIndexSubstitution?: IndexSubstitutionAllowance[]
  inertWhileOff?: { reason: string }
  disabled?: { outcome: Outcome, reads: ReadTrace[] }
}
export type InertProof =
  | { kind: 'disabled-response' }
  | { kind: 'disabled-error', message: string }
  | { kind: 'measurement-id', path: string[], table: string, array?: boolean }
  | { kind: 'measurement-only' }
  | { kind: 'read-only-call-graph' }
  | { kind: 'scheduled-requires-auth' }
export type CapturedCase = {
  definition: Case
  initial: Snapshot
  input: Input
  base: Observation | null
  inert?: InertProof
}
export type BuilderKind = 'query' | 'mutation' | 'action' | 'internalQuery' | 'internalMutation' | 'internalAction'
export type ExtraRead = { component: string, source: string }
export type ProvedCaseSummary = { id: string, export: string, kind?: BuilderKind }
export type ProvedModuleSummary = {
  module: string
  builders?: Record<string, BuilderKind>
  routeWrappers?: string[]
  extraRead?: ExtraRead
  cases: ProvedCaseSummary[]
}
export type ProofObservation = Observation & {
  entered: boolean
  called: boolean
  validators?: { args: JSONValue, returns: JSONValue }
}
export type CapturedProof = {
  module: string
  case: ProvedCaseSummary
  initial: Snapshot
  input: Input
  base: ProofObservation
}
export type Artifact = {
  version: 1
  base: string
  environment: string
  registrations: Registration[]
  schema: JSONValue
  cases: CapturedCase[]
  provedModules?: ProvedModuleSummary[]
  proved?: CapturedProof[]
}

export type Golden = Omit<Artifact, 'schema'> & { schemaDigest: string }
