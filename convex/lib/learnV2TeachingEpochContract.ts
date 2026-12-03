import { z } from 'zod'
import { learnDigestSchema, learnVersionSchema } from '../../shared/learn-v2-responses'
import type { LearnMeasurementProtocol } from './learnV2MeasurementAssignment'

export const LEARN_TEACHING_CONTRACTS = Object.freeze(['learn-v2.teaching.v1'] as const)
export const learnTeachingContractSchema = z.enum(LEARN_TEACHING_CONTRACTS)
export type LearnTeachingContract = z.infer<typeof learnTeachingContractSchema>

export const LEARN_TEACHING_EXECUTION_REF_VERSION = 'learn-v2.teaching-execution.v1'

const epochRefFields = {
  epochId: learnVersionSchema,
  digest: learnDigestSchema,
}

export const learnTeachingEpochRefSchema = z.strictObject(epochRefFields).readonly()
export type LearnTeachingEpochRef = z.infer<typeof learnTeachingEpochRefSchema>

// A missing execution reference represents the frozen baseline.
export const learnTeachingExecutionRefSchema = z.strictObject({
  version: z.literal(LEARN_TEACHING_EXECUTION_REF_VERSION),
  kind: z.literal('treatment'),
  ...epochRefFields,
}).readonly()
export type LearnTeachingExecutionRef = z.infer<typeof learnTeachingExecutionRefSchema>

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

// The registry is keyed by the immutable ID and canonical digest of the approved snapshot.
// Work separately records actual inputs, outputs and execution identities.
export const learnTeachingEpochSchema = z.strictObject({
  ...epochRefFields,
  arm: z.enum(['baseline', 'treatment']),
  supportedContracts: z.array(learnTeachingContractSchema).max(LEARN_TEACHING_CONTRACTS.length).readonly(),
  convexAdapterVersion: learnVersionSchema,
  policies: teachingPoliciesSchema,
  measurementProtocol: learnTeachingProtocolRefSchema.nullable(),
  ownerPolicy: ownerPolicySchema,
}).refine(epoch => epoch.arm !== 'treatment' || epoch.supportedContracts.length > 0)
  .refine(epoch => epoch.ownerPolicy.treatmentMeasurementEnrollment !== 'allow' || epoch.measurementProtocol !== null)
  .readonly()
export type LearnTeachingEpoch = z.infer<typeof learnTeachingEpochSchema>
