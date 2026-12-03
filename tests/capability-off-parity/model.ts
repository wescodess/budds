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
export type Case = {
  id: string
  entry: string
  mode: 'success' | 'refusal' | 'disabled'
  compactRange?: CompactRangeAllowance | CompactRangeAllowance[]
  allowReadSavings?: { reason: string }
  disabled?: { outcome: Outcome, reads: ReadTrace[] }
}
export type CapturedCase = {
  definition: Case
  initial: Snapshot
  input: Input
  base: Observation | null
}
export type Artifact = {
  version: 1
  base: string
  environment: string
  registrations: Registration[]
  schema: JSONValue
  cases: CapturedCase[]
}

export type Golden = Omit<Artifact, 'schema'> & { schemaDigest: string }
