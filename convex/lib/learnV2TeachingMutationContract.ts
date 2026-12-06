import { v, type Infer } from 'convex/values'
import { z } from 'zod'
import { learnIdSchema, learnRevisionSchema, learnTimestampSchema } from '../../shared/learn-v2-responses'
import { LEARN_HELP_ADMISSION_VERSION, LEARN_HELP_LIMITS } from './learnV2HelpContract'

export const deniedHelpAdmissionValidator = v.object({
  version: v.literal(LEARN_HELP_ADMISSION_VERSION),
  status: v.literal('denied'),
  reasonCode: v.union(v.literal('test_open'), v.literal('disclosure_unknown'), v.literal('unavailable')),
})
export type DeniedHelpAdmission = Infer<typeof deniedHelpAdmissionValidator>

export const teachingMutationDeniedValidator = v.object({
  admission: deniedHelpAdmissionValidator,
  value: v.null(),
})
export type TeachingMutationDenied = Infer<typeof teachingMutationDeniedValidator>

export const TEACHING_MUTATION_NAMES = Object.freeze([
  'quizzes.updateQuiz',
  'quizzes.updateQuestion',
  'quizzes.startAttempt',
  'quizzes.submitAnswer',
  'quizzes.submitAllAnswers',
  'quizzes.submitAttempt',
  'learnV2Mastery.recordAssistanceUse',
] as const)
export type TeachingMutationName = (typeof TEACHING_MUTATION_NAMES)[number]

export const TEACHING_MUTATION_FAILURE_VERSION = 'learn-v2.teaching-mutation-failure.v1' as const

const strictSha256Schema = z.string().regex(/^sha256:[a-f0-9]{64}$/u)

export const observedLearnHelpDenialSchema = z.strictObject({
  assessmentOpportunityId: learnIdSchema<'learnAssessmentOpportunities'>(),
  opportunityRevision: learnRevisionSchema,
  scopeDigest: strictSha256Schema,
  deliveryReceiptHash: strictSha256Schema,
  observedAt: learnTimestampSchema,
})
export type ObservedLearnHelpDenial = z.infer<typeof observedLearnHelpDenialSchema>

export const teachingMutationFailureSchema = z.strictObject({
  version: z.literal(TEACHING_MUTATION_FAILURE_VERSION),
  command: z.enum(TEACHING_MUTATION_NAMES),
  argsDigest: strictSha256Schema,
  stage: z.enum(['current_scope', 'delivery']),
  admission: z.strictObject({
    version: z.literal(LEARN_HELP_ADMISSION_VERSION),
    status: z.literal('denied'),
    reasonCode: z.enum(['test_open', 'disclosure_unknown', 'unavailable']),
  }),
  denials: z.array(observedLearnHelpDenialSchema).max(LEARN_HELP_LIMITS.openOpportunities),
})
export type TeachingMutationFailureV1 = z.infer<typeof teachingMutationFailureSchema>
