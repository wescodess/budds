import { z } from 'zod'
import { learnDigestSchema, learnVersionSchema } from '../../shared/learn-v2-responses'
import type { LearnMeasurementProtocol } from './learnV2MeasurementAssignment'

export const LEARN_TEACHING_CONTRACTS = Object.freeze(['learn-v2.teaching.v1'] as const)
export const learnTeachingContractSchema = z.enum(LEARN_TEACHING_CONTRACTS)
export type LearnTeachingContract = z.infer<typeof learnTeachingContractSchema>

export const LEARN_TEACHING_EXECUTION_REF_VERSION = 'learn-v2.teaching-execution.v1'
export const LEARN_TEACHING_MEMBERSHIP_VERSION = 'learn-v2.teaching-membership.v1'
export const LEARN_TEACHING_ARMS = Object.freeze(['baseline', 'treatment'] as const)
export const learnTeachingArmSchema = z.enum(LEARN_TEACHING_ARMS)
export type LearnTeachingArm = z.infer<typeof learnTeachingArmSchema>

const epochRefFields = {
  epochId: learnVersionSchema,
  digest: learnDigestSchema,
}

export const learnTeachingCanonicalDigestSchema = z.string().regex(
  /^sha256:[a-f0-9]{64}$/,
  'Teaching epoch digest must use the sha256: prefix',
)

export const learnTeachingEpochRefSchema = z.strictObject(epochRefFields).readonly()
export type LearnTeachingEpochRef = z.infer<typeof learnTeachingEpochRefSchema>

export const learnTeachingPriorEpochRefSchema = z.strictObject({
  epochId: epochRefFields.epochId,
  digest: learnTeachingCanonicalDigestSchema,
}).readonly()

// A missing execution reference represents the frozen baseline.
export const learnTeachingExecutionRefSchema = z.strictObject({
  version: z.literal(LEARN_TEACHING_EXECUTION_REF_VERSION),
  kind: z.literal('treatment'),
  ...epochRefFields,
}).readonly()
export type LearnTeachingExecutionRef = z.infer<typeof learnTeachingExecutionRefSchema>

const tokenIdentifierSchema = z.string()
  .min(1)
  .max(512)
  .refine(value => value.trim() === value, 'Token identifier must not have leading or trailing whitespace')

export const learnTeachingMembershipSchema = z.strictObject({
  version: z.literal(LEARN_TEACHING_MEMBERSHIP_VERSION),
  arm: learnTeachingArmSchema,
  epochId: epochRefFields.epochId,
  digest: learnTeachingCanonicalDigestSchema,
  boundAt: z.number().int().nonnegative(),
}).readonly()
export type LearnTeachingMembership = z.infer<typeof learnTeachingMembershipSchema>

export const learnTeachingMembershipBindRequestSchema = z.strictObject({
  tokenIdentifier: tokenIdentifierSchema,
  arm: learnTeachingArmSchema,
  epochId: epochRefFields.epochId,
  digest: learnTeachingCanonicalDigestSchema,
}).readonly()
export type LearnTeachingMembershipBindRequest = z.infer<typeof learnTeachingMembershipBindRequestSchema>

export type ObservedLearnTeachingMembership =
  | { readonly arm: 'baseline' }
  | { readonly arm: 'treatment', readonly ref: LearnTeachingExecutionRef }

export type ObservedLearnTeachingMembershipResult =
  | { readonly kind: 'unbound' }
  | { readonly kind: 'valid', readonly membership: ObservedLearnTeachingMembership }
  | { readonly kind: 'invalid' }

export function sameLearnTeachingMembership(
  existing: Pick<LearnTeachingMembership, 'arm' | 'epochId' | 'digest'>,
  candidate: Pick<LearnTeachingMembership, 'arm' | 'epochId' | 'digest'>,
): boolean {
  return existing.arm === candidate.arm
    && existing.epochId === candidate.epochId
    && existing.digest === candidate.digest
}

export function observeLearnTeachingMembership(
  stored: unknown,
): ObservedLearnTeachingMembershipResult {
  if (stored === undefined) return { kind: 'unbound' }
  const parsed = learnTeachingMembershipSchema.safeParse(stored)
  if (!parsed.success) return { kind: 'invalid' }
  if (parsed.data.arm === 'baseline') {
    return { kind: 'valid', membership: Object.freeze({ arm: 'baseline' }) }
  }
  return {
    kind: 'valid',
    membership: Object.freeze({
      arm: 'treatment',
      ref: learnTeachingExecutionRefSchema.parse({
        version: LEARN_TEACHING_EXECUTION_REF_VERSION,
        kind: 'treatment',
        epochId: parsed.data.epochId,
        digest: parsed.data.digest,
      }),
    }),
  }
}

// Phase C continues to own the protocol, assignments and measurement policy.
export const learnTeachingProtocolRefSchema = z.strictObject({
  version: learnVersionSchema,
  epoch: learnVersionSchema,
  cohortVersion: learnVersionSchema,
  baselineSha: z.string().regex(/^[a-f0-9]{40}$/),
  digest: learnDigestSchema,
}).readonly() satisfies z.ZodType<Readonly<Pick<
  LearnMeasurementProtocol, 'version' | 'epoch' | 'cohortVersion' | 'baselineSha'
> & { digest: string }>>
export type LearnTeachingProtocolRef = z.infer<typeof learnTeachingProtocolRefSchema>

const ownerDecisionSchema = z.enum(['refuse', 'allow'])
export const LEARN_TEACHING_BASELINE_FALLBACK_REASONS = Object.freeze([
  'controls_off',
  'unsupported_registration',
  'unstamped_parent',
] as const)
export const learnTeachingBaselineFallbackReasonSchema = z.enum(LEARN_TEACHING_BASELINE_FALLBACK_REASONS)
export type LearnTeachingBaselineFallbackReason = z.infer<typeof learnTeachingBaselineFallbackReasonSchema>

const treatmentBaselineFallbackSchema = z.union([
  z.literal('refuse'),
  z.strictObject({
    mode: z.literal('allow'),
    reasons: z.array(learnTeachingBaselineFallbackReasonSchema)
      .min(1)
      .max(LEARN_TEACHING_BASELINE_FALLBACK_REASONS.length)
      .refine(reasons => new Set(reasons).size === reasons.length)
      .readonly(),
  }).readonly(),
])

export const LEARN_TEACHING_OWNER_DEFAULTS = Object.freeze({
  treatmentMeasurementEnrollment: 'refuse',
  sameEpochRepair: 'refuse',
  treatmentBaselineFallback: 'refuse',
} as const)

const ownerPolicySchema = z.strictObject({
  treatmentMeasurementEnrollment: ownerDecisionSchema.default(LEARN_TEACHING_OWNER_DEFAULTS.treatmentMeasurementEnrollment),
  sameEpochRepair: ownerDecisionSchema.default(LEARN_TEACHING_OWNER_DEFAULTS.sameEpochRepair),
  treatmentBaselineFallback: treatmentBaselineFallbackSchema.default(LEARN_TEACHING_OWNER_DEFAULTS.treatmentBaselineFallback),
}).readonly().prefault({})

const teachingPoliciesSchema = z.strictObject({
  prerequisite: learnVersionSchema,
  calibration: learnVersionSchema,
  learnerBrief: learnVersionSchema,
  practiceExposure: learnVersionSchema,
  candidateCoverage: learnVersionSchema,
  generator: learnVersionSchema,
  verifier: learnVersionSchema,
  content: learnVersionSchema,
  sourceLineage: learnVersionSchema,
  help: learnVersionSchema,
  scheduling: learnVersionSchema,
  reflow: learnVersionSchema,
  replacement: learnVersionSchema,
  transition: learnVersionSchema,
  scorer: learnVersionSchema,
  renderer: learnVersionSchema,
}).readonly()

export const learnPhaseEPoliciesSchema = z.strictObject({
  conceptMapping: learnVersionSchema,
  reviewClock: learnVersionSchema,
  assessment: learnVersionSchema,
  masteryLadderThreshold: learnVersionSchema,
  masteryLadderTransition: learnVersionSchema,
  learnerModel: learnVersionSchema,
  knowledgeEstimate: learnVersionSchema,
  supportEstimate: learnVersionSchema,
  explicitPreferences: learnVersionSchema,
  learnerBriefModelContext: learnVersionSchema,
}).readonly()
export type LearnPhaseEPolicies = z.infer<typeof learnPhaseEPoliciesSchema>

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
])

function rotr(value: number, bits: number): number {
  return (value >>> bits) | (value << (32 - bits))
}

export function sha256Hex(text: string): string {
  const input = new TextEncoder().encode(text)
  const paddedLength = Math.ceil((input.length + 9) / 64) * 64
  const padded = new Uint8Array(paddedLength)
  padded.set(input)
  padded[input.length] = 0x80
  const view = new DataView(padded.buffer)
  view.setUint32(paddedLength - 8, Math.floor(input.length / 0x2000_0000), false)
  view.setUint32(paddedLength - 4, (input.length << 3) >>> 0, false)

  let h0 = 0x6a09e667
  let h1 = 0xbb67ae85
  let h2 = 0x3c6ef372
  let h3 = 0xa54ff53a
  let h4 = 0x510e527f
  let h5 = 0x9b05688c
  let h6 = 0x1f83d9ab
  let h7 = 0x5be0cd19

  const w = new Uint32Array(64)
  for (let offset = 0; offset < paddedLength; offset += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(offset + i * 4, false)
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15]!, 7) ^ rotr(w[i - 15]!, 18) ^ (w[i - 15]! >>> 3)
      const s1 = rotr(w[i - 2]!, 17) ^ rotr(w[i - 2]!, 19) ^ (w[i - 2]! >>> 10)
      w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) >>> 0
    }

    let a = h0
    let b = h1
    let c = h2
    let d = h3
    let e = h4
    let f = h5
    let g = h6
    let h = h7

    for (let i = 0; i < 64; i++) {
      const s1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)
      const ch = (e & f) ^ (~e & g)
      const temp1 = (h + s1 + ch + SHA256_K[i]! + w[i]!) | 0
      const s0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)
      const maj = (a & b) ^ (a & c) ^ (b & c)
      const temp2 = (s0 + maj) | 0

      h = g
      g = f
      f = e
      e = (d + temp1) | 0
      d = c
      c = b
      b = a
      a = (temp1 + temp2) | 0
    }

    h0 = (h0 + a) >>> 0
    h1 = (h1 + b) >>> 0
    h2 = (h2 + c) >>> 0
    h3 = (h3 + d) >>> 0
    h4 = (h4 + e) >>> 0
    h5 = (h5 + f) >>> 0
    h6 = (h6 + g) >>> 0
    h7 = (h7 + h) >>> 0
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map(word => word.toString(16).padStart(8, '0'))
    .join('')
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>
    return `{${Object.keys(record).filter(key => record[key] !== undefined).sort().map(key => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(',')}}`
  }
  return JSON.stringify(value)
}

const epochSnapshotFields = {
  epochId: epochRefFields.epochId,
  arm: learnTeachingArmSchema,
  supportedContracts: z.array(learnTeachingContractSchema)
    .max(LEARN_TEACHING_CONTRACTS.length)
    .refine(values => new Set(values).size === values.length, 'Duplicate supported contract')
    .readonly(),
  convexAdapterVersion: learnVersionSchema,
  policies: teachingPoliciesSchema,
  // Strictly optional additive Phase E policy pin block. Omitted for Phase D
  // epochs so all existing Phase D epoch canonical digests remain identical.
  phaseEPolicies: learnPhaseEPoliciesSchema.optional(),
  measurementProtocol: learnTeachingProtocolRefSchema.nullable(),
  ownerPolicy: ownerPolicySchema,
}

export const learnTeachingEpochSnapshotSchema = z.strictObject(epochSnapshotFields)
  .refine(epoch => epoch.arm !== 'treatment' || epoch.supportedContracts.length > 0)
  .refine(epoch => epoch.ownerPolicy.treatmentMeasurementEnrollment !== 'allow' || epoch.measurementProtocol !== null)
  .readonly()
export type LearnTeachingEpochSnapshot = z.infer<typeof learnTeachingEpochSnapshotSchema>
export type LearnTeachingEpochSnapshotInput = z.input<typeof learnTeachingEpochSnapshotSchema>

function hashTeachingEpochSnapshot(snapshot: LearnTeachingEpochSnapshot): string {
  return `sha256:${sha256Hex(canonicalJson(snapshot))}`
}

export function computeLearnTeachingEpochDigest(snapshot: LearnTeachingEpochSnapshotInput): string {
  return hashTeachingEpochSnapshot(learnTeachingEpochSnapshotSchema.parse(snapshot))
}

// The registry is keyed by the immutable ID and canonical digest of the approved snapshot.
// Work separately records actual inputs, outputs and execution identities.
export const learnTeachingEpochSchema = z.strictObject({
  ...epochSnapshotFields,
  digest: epochRefFields.digest,
}).refine(epoch => epoch.arm !== 'treatment' || epoch.supportedContracts.length > 0)
  .refine(epoch => epoch.ownerPolicy.treatmentMeasurementEnrollment !== 'allow' || epoch.measurementProtocol !== null)
  .refine((epoch) => {
    const { digest, ...snapshot } = epoch
    return digest === hashTeachingEpochSnapshot(snapshot)
  }, { message: 'Teaching epoch digest mismatch', path: ['digest'] })
  .readonly()
export type LearnTeachingEpoch = z.infer<typeof learnTeachingEpochSchema>
export type LearnTeachingEpochInput = z.input<typeof learnTeachingEpochSchema>
