import { z } from 'zod'
import { learnVersionSchema } from '../../shared/learn-v2-responses'
import {
  LEARN_TEACHING_CONTRACTS,
  learnTeachingContractSchema,
  learnTeachingEpochRefSchema,
  learnTeachingEpochSchema,
  learnTeachingExecutionRefSchema,
  type LearnTeachingBaselineFallbackReason,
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

const parentObservationSchema = z.strictObject({
  ref: learnTeachingExecutionRefSchema.optional(),
})

const newRootOperationSchema = z.enum([
  'create_void',
  'upgrade_legacy_course',
  'start_canvas_thread',
])
const childRootOperationSchema = z.enum([
  'start_blueprint',
  'fork_blueprint',
])
const existingOperationSchema = z.enum(['continue', 'reserve', 'enroll_measurement'])

const rootSurfaces = {
  create_void: 'other',
  upgrade_legacy_course: 'other',
  start_canvas_thread: 'canvas',
} satisfies Record<z.infer<typeof newRootOperationSchema>, 'canvas' | 'other'>

const childRootSurfaces = {
  start_blueprint: 'other',
  fork_blueprint: 'other',
} satisfies Record<z.infer<typeof childRootOperationSchema>, 'canvas' | 'other'>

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
    kind: z.literal('child_root'),
    operation: childRootOperationSchema,
    parent: parentObservationSchema,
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

function sameExecutionRef(a: LearnTeachingExecutionRef, b: LearnTeachingExecutionRef): boolean {
  return a.version === b.version && a.kind === b.kind && a.epochId === b.epochId && a.digest === b.digest
}

function isControlExplicitlyOff(control: unknown): boolean {
  return control === false || control === undefined
}

function isControlValid(control: unknown): boolean {
  return control === true || isControlExplicitlyOff(control)
}

function isAdmissionOpen(
  surface: 'canvas' | 'other',
  controls: { phaseDAdmission?: boolean, phaseDCanvasAdmission?: boolean },
): boolean {
  return controls.phaseDAdmission === true
    && (surface !== 'canvas' || controls.phaseDCanvasAdmission === true)
}

function allowsBaselineFallback(
  epoch: LearnTeachingEpoch,
  reasons: readonly LearnTeachingBaselineFallbackReason[],
): boolean {
  const policy = epoch.ownerPolicy.treatmentBaselineFallback
  return policy !== 'refuse'
    && reasons.length > 0
    && reasons.every(reason => policy.reasons.includes(reason))
}

/**
 * Adds a treatment constraint to decisions already made by the caller.
 * A dev result leaves existing access, pilot and stored-work decisions in force.
 * Registration metadata and target evidence come from the server. Child roots
 * inside an existing Void carry their parent Void's reference; a replay or
 * successor always supplies its existing target, even for a root-capable command.
 */
export function resolveLearnTeachingDispatch(input: DispatchInput): DispatchDecision {
  const controls = {
    phaseDAdmission: LEARN_TEACHING_ADMISSION_CONTROLS.phaseDAdmission,
    phaseDCanvasAdmission: LEARN_TEACHING_ADMISSION_CONTROLS.phaseDCanvasAdmission,
  }
  const controlsOff = isControlExplicitlyOff(controls.phaseDAdmission)
    && isControlExplicitlyOff(controls.phaseDCanvasAdmission)
  const parsed = dispatchInputSchema.safeParse(input)
  if (!parsed.success) return { kind: 'unavailable' }

  const { target, registration, pilotAllows, storedWorkAllows } = parsed.data
  if (target.kind === 'existing') {
    const ref = target.ref
    if (!ref) return { kind: 'dev' }
    if (!pilotAllows || !storedWorkAllows) return { kind: 'unavailable' }

    const intent = existingIntents[target.operation]
    const continuing = intent === 'continuation'
    const epoch = resolveEpoch(ref)
    if (!epoch || !supportsEpoch(registration, epoch, continuing)) return { kind: 'unavailable' }

    // Reserved work keeps its epoch through rollback, including commit and callbacks.
    // Callers still verify the reservation, lease, revision and live gates.
    if (continuing) return { kind: 'treatment', ref, epoch }

    if (!isAdmissionOpen(target.surface, controls)) return { kind: 'unavailable' }
    if (intent === 'measurement_admission'
      && epoch.ownerPolicy.treatmentMeasurementEnrollment !== 'allow') return { kind: 'unavailable' }

    return { kind: 'treatment', ref, epoch }
  }

  if (target.kind === 'child_root' && target.parent.ref) {
    const parentRef = target.parent.ref
    if (target.account.kind !== 'observed'
      || target.account.membership?.arm !== 'treatment'
      || !sameExecutionRef(target.account.membership.ref, parentRef)) {
      return { kind: 'unavailable' }
    }
    if (!pilotAllows || !storedWorkAllows) return { kind: 'unavailable' }

    const epoch = resolveEpoch(parentRef)
    if (!epoch || !supportsEpoch(registration, epoch, false)) return { kind: 'unavailable' }
    if (!isAdmissionOpen(childRootSurfaces[target.operation], controls)) return { kind: 'unavailable' }

    return { kind: 'treatment', ref: parentRef, epoch }
  }

  // Root admission requires the account row from the existing access read once D controls are enabled.
  // Ordinary traffic with unobserved membership must never be refused while both D controls are off.
  if (target.account.kind === 'unobserved') {
    return controlsOff ? { kind: 'dev' } : { kind: 'unavailable' }
  }
  const membership = target.account.membership
  if (membership?.arm !== 'treatment') return { kind: 'dev' }
  if (!pilotAllows || !storedWorkAllows) return { kind: 'unavailable' }

  const ref = membership.ref
  const epoch = resolveEpoch(ref)
  if (!epoch) return { kind: 'unavailable' }

  const surface = target.kind === 'new_root'
    ? rootSurfaces[target.operation]
    : childRootSurfaces[target.operation]
  const fallbackReasons: LearnTeachingBaselineFallbackReason[] = []
  if (target.kind === 'child_root') fallbackReasons.push('unstamped_parent')
  if (!supportsEpoch(registration, epoch, false)) fallbackReasons.push('unsupported_registration')
  if (!isAdmissionOpen(surface, controls)) {
    if (!isControlValid(controls.phaseDAdmission) || !isControlValid(controls.phaseDCanvasAdmission)) {
      return { kind: 'unavailable' }
    }
    fallbackReasons.push('controls_off')
  }

  if (fallbackReasons.length === 0) return { kind: 'treatment', ref, epoch }
  return allowsBaselineFallback(epoch, fallbackReasons) ? { kind: 'dev' } : { kind: 'unavailable' }
}
