import { internalMutation, query, mutation } from './_generated/server'
import { requireAuth } from './lib/auth'
import { budgetLearnMutation, withLearnReadBudget } from './lib/learnV2AuthorityReads'
import { LEARN_V2_POST_SEAL_TEACHING_VERSION } from '../shared/learn-v2-assessment-disclosure'
import {
  assessmentReferenceArgs, assessmentReferenceSchema, assessmentDeliveryValidator, assessmentStateValidator,
  grantAssessmentDeliveryArgs, grantAssessmentDeliverySchema, grantAssessmentDeliveryValidator,
  featureReadinessValidator, LEARN_V2_PUBLIC_API_VERSION, parsePublicLearnRequest,
  type LearnV2FeatureReadiness, type LearnV2DeliveryGrant, type LearnV2AssessmentDelivery, type LearnV2AssessmentState,
  postSealTeachingArgs, postSealTeachingReferenceSchema, postSealTeachingValidator, type LearnV2PostSealTeaching,
} from './lib/learnV2PublicContract'
import { readPostSealTeachingForOwner } from './lib/learnV2PostSealTeaching'
import { grantLearnAssessmentDeliveryForOwner, readLearnAssessmentForOwner, readLearnAssessmentStateForOwner } from './lib/learnV2AssessmentDelivery'
import { isTodayDeliveryRefusal, queueTodayDeliveryInterruption, todayDeliveryAccessDenied } from './lib/learnV2TodayAdmission'

export const getFeatureReadiness = query({
  args: {}, returns: featureReadinessValidator,
  handler: async (ctx): Promise<LearnV2FeatureReadiness> => {
    await requireAuth(ctx)
    const off = () => ({ status: 'disabled' as const, reasonCodes: ['disabled'] })
    return {
      version: LEARN_V2_PUBLIC_API_VERSION, status: 'disabled', protocolStatus: 'protocol_not_frozen',
      serverUsable: false, uiRequired: false, realBaselineCaptured: false, day7Observed: false, day30Observed: false,
      capabilities: { responseAcceptance: off(), assessmentDelivery: off(), assessmentAcceptance: off(), scoringBySubmission: off(),
        assistanceAuthorization: off(), reportRequest: off(), reportRead: off(), aggregateExport: off() },
    }
  },
})

const assessmentUnavailable = { version: LEARN_V2_PUBLIC_API_VERSION, status: 'unavailable' as const, reasonCodes: ['assessment_unavailable'] }
const grantAssessment = budgetLearnMutation('learnV2Assessments:grantWithinBudget', {
  args: grantAssessmentDeliveryArgs,
  handler: async (ctx, args): Promise<LearnV2DeliveryGrant> => {
    const userId = await requireAuth(ctx)
    const request = parsePublicLearnRequest(grantAssessmentDeliverySchema, args)
    return await grantLearnAssessmentDeliveryForOwner(ctx, userId, { assessmentOpportunityId: request.assessmentOpportunityId,
      expectedRevision: request.expectedRevision, idempotencyKey: request.idempotencyKey, flow: 'today' })
  },
}, assessmentUnavailable, async (ctx, args, result, error) => {
  if (!todayDeliveryAccessDenied(error) && result?.status !== 'disabled'
    && !(result?.status === 'unavailable' && result.reasonCodes.some(isTodayDeliveryRefusal))) return false
  return await queueTodayDeliveryInterruption(ctx, { surface: 'today', opportunityId: args.assessmentOpportunityId,
    opportunityRevision: args.expectedRevision, idempotencyKey: args.idempotencyKey }, error)
})
export const grantWithinBudget = internalMutation({ ...grantAssessment.internal, returns: grantAssessmentDeliveryValidator })
export const grantAssessmentDelivery = mutation({ ...grantAssessment.public, returns: grantAssessmentDeliveryValidator })

export const getAssessment = query({
  args: assessmentReferenceArgs, returns: assessmentDeliveryValidator,
  handler: (ctx, args): Promise<LearnV2AssessmentDelivery> => withLearnReadBudget(ctx, async ctx => {
    const userId = await requireAuth(ctx)
    const request = parsePublicLearnRequest(assessmentReferenceSchema, args)
    return await readLearnAssessmentForOwner(ctx, userId, request.assessmentOpportunityId, 'today')
  }, assessmentUnavailable),
})

export const getAssessmentState = query({
  args: assessmentReferenceArgs, returns: assessmentStateValidator,
  handler: (ctx, args): Promise<LearnV2AssessmentState> => withLearnReadBudget(ctx, async ctx => {
    const userId = await requireAuth(ctx)
    const request = parsePublicLearnRequest(assessmentReferenceSchema, args)
    return await readLearnAssessmentStateForOwner(ctx, userId, request.assessmentOpportunityId, 'today')
  }, assessmentUnavailable),
})

export const getPostSealTeaching = query({
  args: postSealTeachingArgs, returns: postSealTeachingValidator,
  handler: (ctx, args): Promise<LearnV2PostSealTeaching> => withLearnReadBudget(ctx, async ctx => {
    const userId = await requireAuth(ctx)
    const request = parsePublicLearnRequest(postSealTeachingReferenceSchema, args)
    return await readPostSealTeachingForOwner(ctx, userId, request.assessmentOpportunityId)
  }, { version: LEARN_V2_POST_SEAL_TEACHING_VERSION, status: 'unavailable', reasonCode: 'unavailable' } as const),
})
