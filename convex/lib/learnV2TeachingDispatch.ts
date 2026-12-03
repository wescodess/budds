import { z } from 'zod'
import {
  learnTeachingContractSchema,
  learnTeachingEpochSchema,
  learnTeachingExecutionRefSchema,
  type LearnTeachingContract,
  type LearnTeachingEpoch,
  type LearnTeachingEpochRef,
  type LearnTeachingExecutionRef,
} from './learnV2TeachingEpochContract'
import {
  getFrozenLearnTeachingEpoch,
  LEARN_TEACHING_ADMISSION_CONTROLS,
} from './learnV2TeachingEpochRegistry'

type ObservedMembership =
  | { readonly arm: 'baseline' }
  | { readonly arm: 'treatment', readonly ref?: LearnTeachingExecutionRef }

type RootAccountObservation =
  | { readonly kind: 'unobserved' }
  | { readonly kind: 'observed', readonly membership?: ObservedMembership }

const newRootOperationSchema = z.enum([
  'create_void',
  'fork_void',
  'upgrade_legacy_course',
  'start_blueprint',
  'start_canvas_thread',
])
const existingOperationSchema = z.enum(['continue', 'reserve', 'enroll_measurement'])

type TeachingTarget =
  | {
    readonly kind: 'new_root'
    readonly operation: z.infer<typeof newRootOperationSchema>
    readonly account: RootAccountObservation
  }
  | {
    readonly kind: 'existing'
    readonly operation: z.infer<typeof existingOperationSchema>
    readonly surface: 'canvas' | 'other'
    readonly ref?: LearnTeachingExecutionRef
  }

type TeachingAdapter = Readonly<{
  adapterVersion: string
  // The compiled adapter lists exact epoch references with approved repair parity.
  parityApprovedRepairEpochs?: readonly LearnTeachingEpochRef[]
}>

type TeachingRegistration =
  | { readonly kind: 'legacy' }
  | (TeachingAdapter & { readonly kind: 'internal' })
  | (TeachingAdapter & {
    readonly kind: 'versioned'
    readonly supportedContracts: readonly LearnTeachingContract[]
    readonly contract: LearnTeachingContract
  })

type DispatchInput = Readonly<{
  target: TeachingTarget
  registration: TeachingRegistration
  // Authoritative results supplied by the caller after existing guards run.
  pilotAllows: boolean
  storedWorkAllows: boolean
}>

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

function supportsEpoch(registration: TeachingRegistration, epoch: LearnTeachingEpoch): boolean {
  if (registration.kind === 'legacy') return false
  const supportsOriginal = registration.adapterVersion === epoch.convexAdapterVersion
  const supportsRepair = epoch.ownerPolicy.sameEpochRepair === 'allow'
    && registration.parityApprovedRepairEpochs?.some(ref => ref.epochId === epoch.epochId && ref.digest === epoch.digest)
  if (!supportsOriginal && !supportsRepair) return false
  if (registration.kind !== 'versioned') return registration.kind === 'internal'

  const contract = learnTeachingContractSchema.safeParse(registration.contract)
  return contract.success
    && registration.supportedContracts.includes(contract.data)
    && epoch.supportedContracts.includes(contract.data)
}

/**
 * Adds a treatment constraint to decisions already made by the caller.
 * A dev result leaves existing access, pilot and stored-work decisions in force.
 * Registration metadata and target evidence come from the server. A replay or
 * successor always supplies its existing target, even for a root-capable command.
 */
export function resolveLearnTeachingDispatch({
  target, registration, pilotAllows, storedWorkAllows,
}: DispatchInput): DispatchDecision {
  const { phaseDAdmission, phaseDCanvasAdmission } = LEARN_TEACHING_ADMISSION_CONTROLS
  const newRoot = target.kind === 'new_root'
  const account = newRoot ? target.account : undefined
  // Root admission requires the account row from the existing access read.
  if (newRoot && account?.kind !== 'observed') return { kind: 'unavailable' }
  const membership = account?.kind === 'observed' ? account.membership : undefined
  const treatmentMember = membership?.arm === 'treatment'
  const membershipRef = treatmentMember ? membership.ref : undefined
  const observedRef = newRoot ? membershipRef : target.ref

  if (!treatmentMember && observedRef === undefined) return { kind: 'dev' }
  if (pilotAllows !== true || storedWorkAllows !== true) return { kind: 'unavailable' }
  const operationSchema = newRoot ? newRootOperationSchema : existingOperationSchema
  if (!operationSchema.safeParse(target.operation).success) return { kind: 'unavailable' }

  const reference = learnTeachingExecutionRefSchema.safeParse(observedRef)
  if (!reference.success) return { kind: 'unavailable' }
  const ref = reference.data
  const epoch = resolveEpoch(ref)
  if (!epoch || !supportsEpoch(registration, epoch)) return { kind: 'unavailable' }

  // Reserved work keeps its epoch through rollback, including commit and callbacks.
  // Callers still verify the reservation, lease, revision and live gates.
  if (!newRoot && target.operation === 'continue') return { kind: 'treatment', ref, epoch }

  const canvas = newRoot ? target.operation === 'start_canvas_thread' : target.surface === 'canvas'
  if (phaseDAdmission !== true || (canvas && phaseDCanvasAdmission !== true)) {
    return newRoot && epoch.ownerPolicy.treatmentBaselineFallback === 'allow'
      ? { kind: 'dev' }
      : { kind: 'unavailable' }
  }

  if (!newRoot && target.operation === 'enroll_measurement'
    && epoch.ownerPolicy.treatmentMeasurementEnrollment !== 'allow') return { kind: 'unavailable' }

  return { kind: 'treatment', ref, epoch }
}
