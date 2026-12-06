import { makeFunctionReference } from 'convex/server'
import type { Infer } from 'convex/values'
import type { Id } from '../_generated/dataModel'
import type { MutationCtx } from '../_generated/server'
import { hasLearnV2Access } from './learnV2Access'
import { LearnTeachingUnavailableError } from './learnV2TeachingErrors'
import type { LearnTeachingContract } from './learnV2TeachingEpochContract'
import { teachingReadScope } from './learnV2TeachingReadScope'
import type { VersionedTeachingTxGuard } from './learnV2TeachingSlice5Guards'
import {
  executeTreatmentTeachingMutation,
  executeTreatmentTeachingMutationSubtransaction,
} from './learnV2TeachingSlice5Mutation'
import type { recordAssistanceUseOutcomeValidator } from './learnV2TeachingSlice5Validators'
import {
  recordAssistanceUseInTx,
  resolveTreatmentSessionParentChain,
} from '../learnV2Mastery'

export {
  acceptTreatmentMasterySubmissionInTx,
  beginTreatmentMasteryScoringInTx,
  getTreatmentMasteryScoringInputInTx,
  getTreatmentMasterySubmissionScoringStateInTx,
  getTreatmentSealedMasteryScoringInputInTx,
  recordAssistanceUseInTx,
  recordTreatmentMasteryAttemptInTx,
  recoverTreatmentMasteryScoringJobInTx,
  transitionTreatmentMasteryScoringJobInTx,
  transitionTreatmentSealedMasteryScoringInTx,
} from '../learnV2Mastery'

type TreatmentRecordAssistanceArgs = {
  contract: LearnTeachingContract
  studySessionId: Id<'studySessions'>
  expectedSessionRevision: number
  kind: 'substantive_hint' | 'answer_reveal'
}

export async function runTreatmentRecordAssistanceUseSubtransaction(
  ctx: MutationCtx,
  args: TreatmentRecordAssistanceArgs,
  guard: VersionedTeachingTxGuard,
): Promise<Infer<typeof recordAssistanceUseOutcomeValidator>> {
  return await executeTreatmentTeachingMutationSubtransaction(ctx, {
    name: 'learnV2Teaching.recordAssistanceUse',
    args,
    guard,
    scope: async (scopeCtx, userId, input) => await teachingReadScope(scopeCtx, userId, [{ kind: 'session', id: input.studySessionId }], true),
    handler: async (handlerCtx, userId, input) => {
      const result = await recordAssistanceUseInTx(handlerCtx, userId, input, guard)
      return result ? { status: 'ok' as const, contract: input.contract, result } : { status: 'unavailable' as const }
    },
    hasContent: outcome => outcome.status === 'ok' && 'status' in outcome.result && outcome.result.status === 'recorded',
  })
}

export async function runTreatmentRecordAssistanceUsePublic(
  ctx: MutationCtx,
  userId: string,
  args: TreatmentRecordAssistanceArgs,
  guard: VersionedTeachingTxGuard,
): Promise<Infer<typeof recordAssistanceUseOutcomeValidator>> {
  if (!await hasLearnV2Access(ctx, userId)) return { status: 'unavailable' as const }
  try {
    await resolveTreatmentSessionParentChain(ctx, userId, args.studySessionId, guard)
  }
  catch (error) {
    if (error instanceof LearnTeachingUnavailableError) return { status: 'unavailable' as const }
    throw error
  }
  const outcome = await executeTreatmentTeachingMutation<TreatmentRecordAssistanceArgs, Infer<typeof recordAssistanceUseOutcomeValidator>>(ctx, {
    name: 'learnV2Teaching.recordAssistanceUse',
    userId,
    args,
    guard,
    scope: async (scopeCtx, ownerId, input) => await teachingReadScope(scopeCtx, ownerId, [{ kind: 'session', id: input.studySessionId }], true),
    handler: async (handlerCtx, input): Promise<Infer<typeof recordAssistanceUseOutcomeValidator>> => {
      const result = await recordAssistanceUseInTx(handlerCtx, userId, input, guard)
      return result ? { status: 'ok' as const, contract: input.contract, result } : { status: 'unavailable' as const }
    },
    subtransaction: async (subCtx, input) => await subCtx.runMutation(
      makeFunctionReference<'mutation', typeof input, Infer<typeof recordAssistanceUseOutcomeValidator>>('learnV2Teaching:recordAssistanceUseTeachingSubtransaction'),
      input,
    ),
  })
  if ('admission' in outcome) return { status: 'ok' as const, contract: args.contract, result: outcome }
  return outcome
}
