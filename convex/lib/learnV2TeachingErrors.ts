import type { StoredLearnTeachingExecutionRef } from './learnV2TeachingExecution'
import type { AnyTeachingTxGuard } from './learnV2TeachingSlice5Guards'

export class LearnTeachingUnavailableError extends Error {
  constructor() {
    super('learn_teaching_unavailable')
    this.name = 'LearnTeachingUnavailableError'
  }
}

export function sameStoredTeachingRef(
  left: StoredLearnTeachingExecutionRef | undefined,
  right: StoredLearnTeachingExecutionRef | undefined,
): boolean {
  if (left === undefined && right === undefined) return true
  if (left === undefined || right === undefined) return false
  return left.version === right.version
    && left.kind === right.kind
    && left.epochId === right.epochId
    && left.digest === right.digest
}

export function requireTreatmentTeachingRef(
  guard: AnyTeachingTxGuard,
  args: {
    readonly rawRefs: readonly unknown[]
    readonly pilotAllows: boolean
    readonly surface?: 'canvas' | 'other'
  },
): StoredLearnTeachingExecutionRef {
  const decision = 'resolveContinue' in guard
    ? guard.resolveContinue(args)
    : guard.resolveInternal({ rawRefs: args.rawRefs, pilotAllows: args.pilotAllows })
  if (!decision.allowed || !('teachingExecutionRef' in decision.patch)) {
    throw new LearnTeachingUnavailableError()
  }
  return decision.patch.teachingExecutionRef
}
