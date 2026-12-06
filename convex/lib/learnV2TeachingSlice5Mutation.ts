import { LEARN_MEASUREMENT_CAPABILITIES } from '../../shared/learn-v2-measurement-storage-manifest'
import { ConvexError, convexToJson, type Value } from 'convex/values'
import type { MutationCtx, QueryCtx } from '../_generated/server'
import {
  LEARN_HELP_ADMISSION_VERSION,
  LEARN_HELP_LIMITS,
  helpAdmissionKey,
  type LearnHelpRequest,
} from './learnV2HelpContract'
import {
  TEACHING_MUTATION_FAILURE_VERSION,
  observedLearnHelpDenialSchema,
  type DeniedHelpAdmission,
  type TeachingMutationDenied,
} from './learnV2TeachingMutationContract'
import { requireAuth } from './auth'
import {
  admitLearnHelpForOwner,
  admitLearnHelpWithObservedDenialsForOwner,
  recordObservedLearnHelpDenialsForOwner,
} from './learnV2HelpAdmission'
import { privacyDigest } from './learnV2ResponsePrivacy'
import { unavailableScope } from './learnV2TeachingReads'
import { isCurrentTeachingReadScope } from './learnV2TeachingReadScope'
import type { AnyTeachingTxGuard } from './learnV2TeachingSlice5Guards'
import { z } from 'zod'

export const TREATMENT_TEACHING_MUTATION_NAMES = [
  'learnV2Teaching.recordAssistanceUse',
] as const

export type TreatmentTeachingMutationName = (typeof TREATMENT_TEACHING_MUTATION_NAMES)[number]

const treatmentMutationFailureSchema = z.strictObject({
  version: z.literal(TEACHING_MUTATION_FAILURE_VERSION),
  command: z.enum(TREATMENT_TEACHING_MUTATION_NAMES),
  argsDigest: z.string().regex(/^sha256:[0-9a-f]{64}$/),
  stage: z.enum(['current_scope', 'delivery']),
  admission: z.strictObject({
    version: z.literal(LEARN_HELP_ADMISSION_VERSION),
    status: z.literal('denied'),
    reasonCode: z.enum(['test_open', 'disclosure_unknown', 'unavailable']),
  }),
  denials: z.array(observedLearnHelpDenialSchema).max(LEARN_HELP_LIMITS.openOpportunities),
})

type TreatmentMutationFailureV1 = z.infer<typeof treatmentMutationFailureSchema>
type ReadScope = LearnHelpRequest['scope']

function isTeachingMutationFailureData(value: unknown): boolean {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    && (value as Record<string, unknown>).version === TEACHING_MUTATION_FAILURE_VERSION
}

function isTeachingMutationFailureError(error: unknown): boolean {
  return error instanceof ConvexError && isTeachingMutationFailureData(error.data)
}

function parseTreatmentMutationFailure(error: unknown): TreatmentMutationFailureV1 | null {
  if (!isTeachingMutationFailureError(error)) return null
  const parsed = treatmentMutationFailureSchema.safeParse((error as ConvexError<Value>).data)
  if (!parsed.success) throw new Error('Teaching mutation denial proof is invalid')
  return parsed.data
}

function deniedReceipt(admission: DeniedHelpAdmission): TeachingMutationDenied {
  return { admission, value: null }
}

export async function executeTreatmentTeachingMutation<Args extends Record<string, unknown>, Result>(
  ctx: MutationCtx,
  options: {
    name: TreatmentTeachingMutationName
    userId: string
    args: Args
    guard: AnyTeachingTxGuard
    scope: (ctx: QueryCtx, userId: string, args: Args) => Promise<ReadScope>
    handler: (ctx: MutationCtx, args: Args) => Promise<Result>
    subtransaction: (ctx: MutationCtx, args: Args) => Promise<Result>
  },
): Promise<Result | TeachingMutationDenied> {
  if (!LEARN_MEASUREMENT_CAPABILITIES.responses) return await options.handler(ctx, options.args)
  if (!(TREATMENT_TEACHING_MUTATION_NAMES as readonly string[]).includes(options.name)) {
    throw new Error('Teaching mutation subtransaction is unavailable')
  }
  const command = options.name
  const scope = await options.scope(ctx, options.userId, options.args).catch(unavailableScope)
  const argsDigest = await privacyDigest(convexToJson(options.args as Value))
  const idempotencyKey = await helpAdmissionKey(command, argsDigest)
  const input = {
    version: LEARN_HELP_ADMISSION_VERSION,
    kind: 'replay' as const,
    scope: scope?.references.length ? scope : null,
    idempotencyKey,
  }
  const admission = await admitLearnHelpForOwner(ctx, options.userId, input, false, null, options.guard)
  if (admission.status === 'denied') return deniedReceipt(admission)
  try {
    return await options.subtransaction(ctx, options.args)
  } catch (error) {
    const failure = parseTreatmentMutationFailure(error)
    if (!failure) throw error
    if (failure.command !== command
      || failure.argsDigest !== argsDigest
      || (failure.stage === 'current_scope' && (failure.denials.length > 0 || failure.admission.reasonCode !== 'unavailable'))) {
      throw new Error('Teaching mutation denial proof is invalid', { cause: error })
    }
    if (failure.denials.length > 0) {
      await recordObservedLearnHelpDenialsForOwner(ctx, options.userId, {
        idempotencyKey,
        kind: input.kind,
        reasonCode: failure.admission.reasonCode,
        denials: failure.denials,
      })
    }
    return deniedReceipt(failure.admission)
  }
}

export async function executeTreatmentTeachingMutationSubtransaction<Args extends Record<string, unknown>, Result>(
  ctx: MutationCtx,
  options: {
    name: TreatmentTeachingMutationName
    args: Args
    guard: AnyTeachingTxGuard
    scope: (ctx: QueryCtx, userId: string, args: Args) => Promise<ReadScope>
    handler: (ctx: MutationCtx, userId: string, args: Args) => Promise<Result>
    hasContent?: (result: Result) => boolean
  },
): Promise<Result> {
  if (!LEARN_MEASUREMENT_CAPABILITIES.responses) throw new Error('Teaching mutation subtransaction is unavailable')
  if (!(TREATMENT_TEACHING_MUTATION_NAMES as readonly string[]).includes(options.name)) {
    throw new Error('Teaching mutation subtransaction is unavailable')
  }
  const command = options.name
  const userId = await requireAuth(ctx)
  const argsDigest = await privacyDigest(convexToJson(options.args as Value))
  let value: Result
  try {
    value = await options.handler(ctx, userId, options.args)
  } catch (error) {
    if (isTeachingMutationFailureError(error)) throw new Error('Teaching mutation failed', { cause: error })
    throw error
  }
  const hasContent = options.hasContent ? options.hasContent(value) : value !== null && value !== undefined
  if (!hasContent) return value
  let current: ReadScope
  try {
    current = await options.scope(ctx, userId, options.args).catch(unavailableScope)
  } catch (error) {
    if (isTeachingMutationFailureError(error)) throw new Error('Teaching mutation failed', { cause: error })
    throw error
  }
  if (!isCurrentTeachingReadScope(current)) {
    const admission: DeniedHelpAdmission = { version: LEARN_HELP_ADMISSION_VERSION, status: 'denied', reasonCode: 'unavailable' }
    throw new ConvexError<TreatmentMutationFailureV1>({
      version: TEACHING_MUTATION_FAILURE_VERSION,
      command,
      argsDigest,
      stage: 'current_scope',
      admission,
      denials: [],
    })
  }
  const delivered = await admitLearnHelpWithObservedDenialsForOwner(ctx, userId, {
    version: LEARN_HELP_ADMISSION_VERSION,
    kind: 'replay',
    scope: current?.references.length ? current : null,
    idempotencyKey: await helpAdmissionKey(command, argsDigest),
  }, true, null, options.guard)
  if (delivered.admission.status === 'denied') {
    throw new ConvexError<TreatmentMutationFailureV1>({
      version: TEACHING_MUTATION_FAILURE_VERSION,
      command,
      argsDigest,
      stage: 'delivery',
      admission: delivered.admission,
      denials: delivered.denials,
    })
  }
  return value
}
