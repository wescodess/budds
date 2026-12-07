import { hasStoredPilotScope } from './learnV2PilotBoundary'
import type { LearnTeachingContract } from './learnV2TeachingEpochContract'
import { sameStoredTeachingRef } from './learnV2TeachingErrors'
import {
  optionalTeachingExecutionRef,
  resolveExistingTeaching,
  type StoredLearnTeachingExecutionRef,
} from './learnV2TeachingExecution'
import {
  createInternalTeachingContinuationGuard,
  createVersionedTeachingTxGuard,
  type InternalTeachingContinuationGuard,
  type TeachingGuardDecision,
  type TeachingTxPatch,
  type VersionedTeachingTxGuard,
} from './learnV2TeachingSlice4Guards'

export {
  createInternalTeachingContinuationGuard,
  createVersionedTeachingTxGuard,
  type InternalTeachingContinuationGuard,
  type TeachingGuardDecision,
  type TeachingTxPatch,
  type VersionedTeachingTxGuard,
}

export type AnyTeachingTxGuard = VersionedTeachingTxGuard | InternalTeachingContinuationGuard

export type VersionedTeachingEnrollmentGuard = {
  readonly resolveEnrollment: (args: {
    readonly rawRefs: readonly unknown[]
    readonly pilotAllows: boolean
    readonly surface?: 'canvas' | 'other'
  }) => TeachingGuardDecision
  readonly hasPilotScope: (row: unknown) => boolean
}

export function createVersionedTeachingEnrollmentGuard(
  contract: LearnTeachingContract,
): VersionedTeachingEnrollmentGuard {
  const registration = { kind: 'versioned' as const, contract }
  return {
    resolveEnrollment({ rawRefs, pilotAllows, surface }) {
      const decision = resolveExistingTeaching({
        operation: 'enroll_measurement',
        ...(surface ? { surface } : {}),
        rawRefs,
        registration,
        pilotAllows,
      })
      if (decision.kind !== 'treatment') return { allowed: false }
      return { allowed: true, patch: optionalTeachingExecutionRef(decision) }
    },
    hasPilotScope(row) {
      return hasStoredPilotScope(row as Parameters<typeof hasStoredPilotScope>[0])
    },
  }
}

export function resolveTeachingGuardDecision(
  guard: AnyTeachingTxGuard,
  args: {
    readonly rawRefs: readonly unknown[]
    readonly pilotAllows: boolean
    readonly surface?: 'canvas' | 'other'
  },
): TeachingGuardDecision {
  if ('resolveContinue' in guard) {
    return guard.resolveContinue(args)
  }
  return guard.resolveInternal({
    rawRefs: args.rawRefs,
    pilotAllows: args.pilotAllows,
  })
}

export function extractTeachingRef(decision: TeachingGuardDecision): StoredLearnTeachingExecutionRef | null {
  if (!decision.allowed || !('teachingExecutionRef' in decision.patch)) return null
  return decision.patch.teachingExecutionRef
}

export function pinTeachingTxGuard<T extends AnyTeachingTxGuard>(
  guard: T,
  expectedRef: StoredLearnTeachingExecutionRef,
): T {
  const check = (decision: TeachingGuardDecision): TeachingGuardDecision => {
    const resolved = extractTeachingRef(decision)
    if (!resolved || !sameStoredTeachingRef(resolved, expectedRef)) return { allowed: false }
    return decision
  }
  if ('resolveContinue' in guard) {
    return {
      resolveContinue: args => check(guard.resolveContinue(args)),
      hasPilotScope: row => guard.hasPilotScope(row),
    } as T
  }
  return {
    resolveInternal: args => check(guard.resolveInternal(args)),
    hasPilotScope: row => guard.hasPilotScope(row),
  } as T
}
