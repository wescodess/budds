import { hasStoredPilotScope } from './learnV2PilotBoundary'
import type { LearnTeachingContract } from './learnV2TeachingEpochContract'
import {
  optionalTeachingExecutionRef,
  resolveExistingTeaching,
  resolveInternalTeachingContinuation,
  type StoredLearnTeachingExecutionRef,
} from './learnV2TeachingExecution'

export type TeachingTxPatch =
  | { teachingExecutionRef: StoredLearnTeachingExecutionRef }
  | Record<string, never>

export type TeachingGuardDecision =
  | { readonly allowed: false }
  | { readonly allowed: true, readonly patch: TeachingTxPatch }

export type VersionedTeachingTxGuard = {
  readonly resolveContinue: (args: {
    readonly rawRefs: readonly unknown[]
    readonly pilotAllows: boolean
    readonly surface?: 'canvas' | 'other'
  }) => TeachingGuardDecision
  readonly hasPilotScope: (row: unknown) => boolean
}

export type InternalTeachingContinuationGuard = {
  readonly resolveInternal: (args: {
    readonly rawRefs: readonly unknown[]
    readonly pilotAllows: boolean
  }) => TeachingGuardDecision
  readonly hasPilotScope: (row: unknown) => boolean
}

export function createVersionedTeachingTxGuard(contract: LearnTeachingContract): VersionedTeachingTxGuard {
  const registration = { kind: 'versioned' as const, contract }
  return {
    resolveContinue({ rawRefs, pilotAllows, surface }) {
      const decision = resolveExistingTeaching({
        operation: 'continue',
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

export function createInternalTeachingContinuationGuard(): InternalTeachingContinuationGuard {
  return {
    resolveInternal({ rawRefs, pilotAllows }) {
      const decision = resolveInternalTeachingContinuation({ rawRefs, pilotAllows })
      if (decision.kind !== 'treatment') return { allowed: false }
      return { allowed: true, patch: optionalTeachingExecutionRef(decision) }
    },
    hasPilotScope(row) {
      return hasStoredPilotScope(row as Parameters<typeof hasStoredPilotScope>[0])
    },
  }
}
