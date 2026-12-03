import { z } from 'zod'
import { learnVersionSchema } from '../../shared/learn-v2-responses'
import {
  LEARN_TEACHING_CONTRACTS,
  learnTeachingContractSchema,
  learnTeachingEpochRefSchema,
  learnTeachingEpochSchema,
  learnTeachingExecutionRefSchema,
  type LearnTeachingEpoch,
  type LearnTeachingExecutionRef,
} from './learnV2TeachingEpochContract'
import {
  getFrozenLearnTeachingEpoch,
  LEARN_TEACHING_ADMISSION_CONTROLS,
} from './learnV2TeachingEpochRegistry'

const observedMembershipSchema = z.discriminatedUnion('arm', [
  z.strictObject({ arm: z.literal('baseline') }),
  z.strictObject({ arm: z.literal('treatment'), ref: learnTeachingExecutionRefSchema }),
])

const rootAccountObservationSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('unobserved') }),
  z.strictObject({ kind: z.literal('observed'), membership: observedMembershipSchema.optional() }),
])

const newRootOperationSchema = z.enum([
  'create_void',
  'fork_void',
  'upgrade_legacy_course',
  'start_blueprint',
  'start_canvas_thread',
])
const existingOperationSchema = z.enum(['continue', 'reserve', 'enroll_measurement'])

const rootSurfaces = {
  create_void: 'other',
  fork_void: 'other',
  upgrade_legacy_course: 'other',
  start_blueprint: 'other',
  start_canvas_thread: 'canvas',
} satisfies Record<z.infer<typeof newRootOperationSchema>, 'canvas' | 'other'>

const existingIntents = {
  continue: 'continuation',
  reserve: 'admission',
  enroll_measurement: 'measurement_admission',
} as const satisfies Record<z.infer<typeof existingOperationSchema>, 'continuation' | 'admission' | 'measurement_admission'>

const teachingTargetSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('new_root'),
    operation: newRootOperationSchema,
    account: rootAccountObservationSchema,
  }),
  z.strictObject({
    kind: z.literal('existing'),
    operation: existingOperationSchema,
    surface: z.enum(['canvas', 'other']),
    ref: learnTeachingExecutionRefSchema.optional(),
  }),
])

const adapterFields = {
  adapterVersion: learnVersionSchema,
  // The compiled adapter lists exact epoch references with approved repair parity.
  parityApprovedRepairEpochs: z.array(learnTeachingEpochRefSchema).readonly().optional(),
}
const teachingRegistrationSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('legacy') }),
  z.strictObject({ kind: z.literal('internal'), ...adapterFields }),
  z.strictObject({
    kind: z.literal('versioned'),
    ...adapterFields,
    supportedContracts: z.array(learnTeachingContractSchema).max(LEARN_TEACHING_CONTRACTS.length).readonly(),
    contract: learnTeachingContractSchema,
  }),
])

const dispatchInputSchema = z.strictObject({
  target: teachingTargetSchema,
  registration: teachingRegistrationSchema,
  // Authoritative results supplied by the caller after existing guards run.
  pilotAllows: z.boolean(),
  storedWorkAllows: z.boolean(),
})
type DispatchInput = z.infer<typeof dispatchInputSchema>

type DispatchDecision =
  | { readonly kind: 'dev' }
  | { readonly kind: 'unavailable' }
  | { readonly kind: 'treatment', readonly ref: LearnTeachingExecutionRef, readonly epoch: LearnTeachingEpoch }

function resolveEpoch(ref: LearnTeachingExecutionRef): LearnTeachingEpoch | null {
  const { epochId, digest } = ref
  const result = learnTeachingEpochSchema.safeParse(getFrozenLearnTeachingEpoch(epochId, digest))
  if (!result.success) return null

  const epoch = result.data
  return epoch.arm === 'treatment' && epoch.epochId === epochId && epoch.digest === digest ? epoch : null
}

function supportsEpoch(
  registration: DispatchInput['registration'],
  epoch: LearnTeachingEpoch,
  continuing: boolean,
): boolean {
  if (registration.kind === 'legacy') return false
  const supportsOriginal = registration.adapterVersion === epoch.convexAdapterVersion
  const supportsRepair = continuing && epoch.ownerPolicy.sameEpochRepair === 'allow'
    && registration.parityApprovedRepairEpochs?.some(ref => ref.epochId === epoch.epochId && ref.digest === epoch.digest)
  if (!supportsOriginal && !supportsRepair) return false
  if (registration.kind === 'internal') return true

  return registration.supportedContracts.includes(registration.contract)
    && epoch.supportedContracts.includes(registration.contract)
}

/**
 * Adds a treatment constraint to decisions already made by the caller.
 * A dev result leaves existing access, pilot and stored-work decisions in force.
 * Registration metadata and target evidence come from the server. A replay or
 * successor always supplies its existing target, even for a root-capable command.
 */
export function resolveLearnTeachingDispatch(input: DispatchInput): DispatchDecision {
  const { phaseDAdmission, phaseDCanvasAdmission } = LEARN_TEACHING_ADMISSION_CONTROLS
  const parsed = dispatchInputSchema.safeParse(input)
  if (!parsed.success) return { kind: 'unavailable' }

  const { target, registration, pilotAllows, storedWorkAllows } = parsed.data
  const newRoot = target.kind === 'new_root'
  // Root admission requires the account row from the existing access read.
  if (newRoot && target.account.kind === 'unobserved') return { kind: 'unavailable' }
  const membership = newRoot && target.account.kind === 'observed' ? target.account.membership : undefined
  const membershipRef = membership?.arm === 'treatment' ? membership.ref : undefined
  const ref = newRoot ? membershipRef : target.ref
  if (!ref) return { kind: 'dev' }
  if (!pilotAllows || !storedWorkAllows) return { kind: 'unavailable' }

  const intent = newRoot ? 'admission' : existingIntents[target.operation]
  const continuing = intent === 'continuation'
  const epoch = resolveEpoch(ref)
  if (!epoch || !supportsEpoch(registration, epoch, continuing)) return { kind: 'unavailable' }

  // Reserved work keeps its epoch through rollback, including commit and callbacks.
  // Callers still verify the reservation, lease, revision and live gates.
  if (continuing) return { kind: 'treatment', ref, epoch }

  const surface = newRoot ? rootSurfaces[target.operation] : target.surface
  if (phaseDAdmission !== true || (surface === 'canvas' && phaseDCanvasAdmission !== true)) {
    return newRoot && epoch.ownerPolicy.treatmentBaselineFallback === 'allow'
      ? { kind: 'dev' }
      : { kind: 'unavailable' }
  }

  if (intent === 'measurement_admission'
    && epoch.ownerPolicy.treatmentMeasurementEnrollment !== 'allow') return { kind: 'unavailable' }

  return { kind: 'treatment', ref, epoch }
}
