import { v } from 'convex/values'
import { admitHelpArgs, helpAdmissionValidator } from './learnV2HelpContract'
import { postSealCitationArgs, postSealCitationValidator } from './learnV2PostSealCitationContract'
import {
  assistanceAuthorizationValidator,
  authorizeAssistanceArgs,
  authorizePracticeAssistanceArgs,
  postSealTeachingArgs,
  postSealTeachingValidator,
  practiceAssistanceAuthorizationValidator,
} from './learnV2PublicContract'
import { learnTeachingContractValidator } from './learnV2TeachingExecution'

const unavailableValidator = v.object({ status: v.literal('unavailable') })
const postSealReasonValidator = v.union(
  v.literal('disabled'),
  v.literal('unavailable'),
  v.literal('not_sealed'),
  v.literal('test_open'),
  v.literal('evidence_unavailable'),
  v.literal('disclosure_unknown'),
  v.literal('verification_incomplete'),
)

export const getPostSealTeachingArgsValidator = {
  contract: learnTeachingContractValidator,
  ...postSealTeachingArgs,
}

export const postSealTeachingOutcomeValidator = v.union(
  unavailableValidator,
  v.object({
    status: v.literal('ok'),
    contract: learnTeachingContractValidator,
    teaching: postSealTeachingValidator,
  }),
)

export const getPostSealCitationSourceArgsValidator = {
  contract: learnTeachingContractValidator,
  ...postSealCitationArgs,
}

export const postSealCitationOutcomeValidator = v.union(
  unavailableValidator,
  v.object({
    status: v.literal('ok'),
    contract: learnTeachingContractValidator,
    citation: postSealCitationValidator,
  }),
)

export const authorizePostSealPracticeArgsValidator = {
  contract: learnTeachingContractValidator,
  ...authorizePracticeAssistanceArgs,
}

export const authorizePostSealPracticeOutcomeValidator = v.union(
  unavailableValidator,
  v.object({
    status: v.literal('ok'),
    contract: learnTeachingContractValidator,
    authorization: practiceAssistanceAuthorizationValidator,
  }),
)

export const authorizeAssistanceArgsValidator = {
  contract: learnTeachingContractValidator,
  ...authorizeAssistanceArgs,
}

export const authorizeAssistanceOutcomeValidator = v.union(
  unavailableValidator,
  v.object({
    status: v.literal('ok'),
    contract: learnTeachingContractValidator,
    authorization: assistanceAuthorizationValidator,
  }),
)

export const admitTreatmentHelpArgsValidator = {
  contract: learnTeachingContractValidator,
  ...admitHelpArgs,
}

export const admitTreatmentHelpOutcomeValidator = v.union(
  unavailableValidator,
  v.object({
    status: v.literal('ok'),
    contract: learnTeachingContractValidator,
    admission: helpAdmissionValidator,
  }),
)

export const publishTreatmentPostSealTeachingResultValidator = v.union(
  v.object({ kind: v.literal('unavailable') }),
  v.object({ kind: v.literal('published') }),
  v.object({ kind: v.literal('post_seal_unavailable'), reasonCode: postSealReasonValidator }),
)
