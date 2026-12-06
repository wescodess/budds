import { v } from 'convex/values'
import type { Doc } from '../_generated/dataModel'
import { resolveLearnTeachingDispatch } from './learnV2TeachingDispatch'
import {
  LEARN_TEACHING_CONTRACTS,
  LEARN_TEACHING_EXECUTION_REF_VERSION,
  learnTeachingExecutionRefSchema,
  observeLearnTeachingMembership,
  type LearnTeachingContract,
  type LearnTeachingExecutionRef,
  type ObservedLearnTeachingMembership,
} from './learnV2TeachingEpochContract'
import { getFrozenLearnTeachingEpoch, LEARN_TEACHING_ADMISSION_CONTROLS } from './learnV2TeachingEpochRegistry'
export { isLegacyTeachingAllowed } from './learnV2TeachingLegacyGuard'

export const LEARN_TEACHING_CONVEX_ADAPTER_VERSION = 'learn-v2.teaching-adapter.v1' as const

export const learnTeachingContractValidator = v.literal(LEARN_TEACHING_CONTRACTS[0])

export const learnTeachingExecutionRefValidator = v.object({
  version: v.literal(LEARN_TEACHING_EXECUTION_REF_VERSION),
  kind: v.literal('treatment'),
  epochId: v.string(),
  digest: v.string(),
})

export type StoredLearnTeachingExecutionRef = {
  version: typeof LEARN_TEACHING_EXECUTION_REF_VERSION
  kind: 'treatment'
  epochId: string
  digest: string
}

export type LearnTeachingRegistrationMode =
  | { readonly kind: 'legacy' }
  | { readonly kind: 'versioned', readonly contract: LearnTeachingContract }

export type LearnTeachingDispatchDecision = ReturnType<typeof resolveLearnTeachingDispatch>

export const LEGACY_TEACHING_REGISTRATION = Object.freeze({ kind: 'legacy' as const })

export function versionedTeachingRegistration(contract: LearnTeachingContract) {
  return {
    kind: 'versioned' as const,
    adapterVersion: LEARN_TEACHING_CONVEX_ADAPTER_VERSION,
    supportedContracts: LEARN_TEACHING_CONTRACTS,
    contract,
  }
}

function toDispatchRegistration(mode: LearnTeachingRegistrationMode) {
  return mode.kind === 'legacy'
    ? LEGACY_TEACHING_REGISTRATION
    : versionedTeachingRegistration(mode.contract)
}

export function toStoredLearnTeachingExecutionRef(
  ref: LearnTeachingExecutionRef,
): StoredLearnTeachingExecutionRef {
  return {
    version: ref.version,
    kind: ref.kind,
    epochId: ref.epochId,
    digest: ref.digest,
  }
}

export function optionalTeachingExecutionRef(
  decision: LearnTeachingDispatchDecision,
): { teachingExecutionRef: StoredLearnTeachingExecutionRef } | Record<string, never> {
  return decision.kind === 'treatment'
    ? { teachingExecutionRef: toStoredLearnTeachingExecutionRef(decision.ref) }
    : {}
}

type RootAccountObservation =
  | { readonly kind: 'unobserved' }
  | { readonly kind: 'observed', readonly membership?: ObservedLearnTeachingMembership }

export function observeRootTeachingAccount(
  owner: Doc<'users'> | null | undefined,
): RootAccountObservation | 'invalid' {
  if (owner === undefined || owner === null) return { kind: 'unobserved' }
  const observed = observeLearnTeachingMembership(owner.learnTeachingMembership)
  if (observed.kind === 'invalid') return 'invalid'
  if (observed.kind === 'unbound') return { kind: 'observed' }
  return { kind: 'observed', membership: observed.membership }
}

export type ParsedStoredTeachingRef =
  | { readonly kind: 'absent' }
  | { readonly kind: 'present', readonly ref: LearnTeachingExecutionRef }
  | { readonly kind: 'invalid' }

export function parseStoredTeachingRef(raw: unknown): ParsedStoredTeachingRef {
  if (raw === undefined) return { kind: 'absent' }
  const parsed = learnTeachingExecutionRefSchema.safeParse(raw)
  if (!parsed.success) return { kind: 'invalid' }
  return { kind: 'present', ref: parsed.data }
}

export function sameTeachingExecutionRef(
  left: LearnTeachingExecutionRef,
  right: LearnTeachingExecutionRef,
): boolean {
  return left.version === right.version
    && left.kind === right.kind
    && left.epochId === right.epochId
    && left.digest === right.digest
}

/**
 * Verifies that every supplied stored execution reference agrees:
 * either all are absent (baseline unstamped) or all are valid and identical.
 * Any missing/present split, epoch/digest disagreement, or malformed value fails closed.
 */
export function agreeingTeachingRef(raws: readonly unknown[]): ParsedStoredTeachingRef {
  if (raws.every(raw => raw === undefined)) return { kind: 'absent' }
  let agreed: LearnTeachingExecutionRef | null = null
  for (const raw of raws) {
    const parsed = parseStoredTeachingRef(raw)
    if (parsed.kind !== 'present') return { kind: 'invalid' }
    if (agreed === null) agreed = parsed.ref
    else if (!sameTeachingExecutionRef(agreed, parsed.ref)) return { kind: 'invalid' }
  }
  return agreed ? { kind: 'present', ref: agreed } : { kind: 'absent' }
}

export function isTeachingAdmissionOpen(surface: 'canvas' | 'other'): boolean {
  return LEARN_TEACHING_ADMISSION_CONTROLS.phaseDAdmission === true
    && (surface !== 'canvas' || LEARN_TEACHING_ADMISSION_CONTROLS.phaseDCanvasAdmission === true)
}

export function hasApprovedTreatmentAccount(owner: Doc<'users'> | null | undefined): boolean {
  const account = observeRootTeachingAccount(owner)
  return account !== 'invalid'
    && account.kind === 'observed'
    && account.membership?.arm === 'treatment'
    && getFrozenLearnTeachingEpoch(account.membership.ref.epochId, account.membership.ref.digest) !== null
}

/**
 * Fast pre-check for versioned child-root / Canvas attachment registrations before
 * loading target rows: a versioned treatment admission can only succeed when the
 * caller is an observed treatment member and the surface's admission control is open.
 */
export function canAdmitTreatmentOnSurface(
  owner: Doc<'users'> | null | undefined,
  surface: 'canvas' | 'other',
): boolean {
  return isTeachingAdmissionOpen(surface) && hasApprovedTreatmentAccount(owner)
}

export function resolveRootTeaching(args: {
  readonly operation: 'create_void' | 'upgrade_legacy_course' | 'start_canvas_thread'
  readonly owner: Doc<'users'> | null | undefined
  readonly registration: LearnTeachingRegistrationMode
  readonly pilotAllows?: boolean
  readonly storedWorkAllows?: boolean
}): LearnTeachingDispatchDecision {
  const account = observeRootTeachingAccount(args.owner)
  if (account === 'invalid') return { kind: 'unavailable' }
  return resolveLearnTeachingDispatch({
    target: {
      kind: 'new_root',
      operation: args.operation,
      account,
    },
    registration: toDispatchRegistration(args.registration),
    pilotAllows: args.pilotAllows ?? true,
    storedWorkAllows: args.storedWorkAllows ?? true,
  })
}

export function resolveChildRootTeaching(args: {
  readonly operation: 'start_blueprint' | 'fork_blueprint'
  readonly parentRefs: readonly unknown[]
  readonly owner: Doc<'users'> | null | undefined
  readonly registration: LearnTeachingRegistrationMode
  readonly pilotAllows?: boolean
  readonly storedWorkAllows?: boolean
}): LearnTeachingDispatchDecision {
  const account = observeRootTeachingAccount(args.owner)
  if (account === 'invalid') return { kind: 'unavailable' }
  const parent = agreeingTeachingRef(args.parentRefs)
  if (parent.kind === 'invalid') return { kind: 'unavailable' }
  return resolveLearnTeachingDispatch({
    target: {
      kind: 'child_root',
      operation: args.operation,
      parent: parent.kind === 'present' ? { ref: parent.ref } : {},
      account,
    },
    registration: toDispatchRegistration(args.registration),
    pilotAllows: args.pilotAllows ?? true,
    storedWorkAllows: args.storedWorkAllows ?? true,
  })
}

export function resolveExistingTeaching(args: {
  readonly operation?: 'continue' | 'reserve' | 'enroll_measurement'
  readonly surface?: 'canvas' | 'other'
  readonly rawRefs: readonly unknown[]
  readonly registration: LearnTeachingRegistrationMode
  readonly pilotAllows?: boolean
  readonly storedWorkAllows?: boolean
}): LearnTeachingDispatchDecision {
  const agreed = agreeingTeachingRef(args.rawRefs)
  if (agreed.kind === 'invalid') return { kind: 'unavailable' }
  return resolveLearnTeachingDispatch({
    target: {
      kind: 'existing',
      operation: args.operation ?? 'continue',
      surface: args.surface ?? 'other',
      ...(agreed.kind === 'present' ? { ref: agreed.ref } : {}),
    },
    registration: toDispatchRegistration(args.registration),
    pilotAllows: args.pilotAllows ?? true,
    storedWorkAllows: args.storedWorkAllows ?? true,
  })
}

/**
 * Resolves internal worker / callback / recovery continuation with zero overhead
 * on unstamped capability-off rows and fail-closed verification on any stamped row.
 */
export function resolveInternalTeachingContinuation(args: {
  readonly rawRefs: readonly unknown[]
  readonly pilotAllows?: boolean
  readonly storedWorkAllows?: boolean
}): LearnTeachingDispatchDecision {
  if (args.rawRefs.every(raw => raw === undefined)) {
    if (args.pilotAllows === false || args.storedWorkAllows === false) {
      return { kind: 'unavailable' }
    }
    return { kind: 'dev' }
  }
  const agreed = agreeingTeachingRef(args.rawRefs)
  if (agreed.kind !== 'present') return { kind: 'unavailable' }
  return resolveLearnTeachingDispatch({
    target: {
      kind: 'existing',
      operation: 'continue',
      surface: 'other',
      ref: agreed.ref,
    },
    registration: {
      kind: 'internal',
      adapterVersion: LEARN_TEACHING_CONVEX_ADAPTER_VERSION,
    },
    pilotAllows: args.pilotAllows ?? true,
    storedWorkAllows: args.storedWorkAllows ?? true,
  })
}
