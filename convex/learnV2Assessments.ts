import { makeFunctionReference, type DefaultFunctionArgs } from 'convex/server'
import { pilotInternalMutation as internalMutation, pilotQuery as query, pilotMutation as mutation, type MutationCtx, type QueryCtx } from './lib/pilotSpaceFunctions'
import { v } from 'convex/values'
import type { Doc, Id } from './_generated/dataModel'
import { requireAuth } from './lib/auth'
import { LEARN_MEASUREMENT_CAPABILITIES } from '../shared/learn-v2-measurement-storage-manifest'
import { HAS_PHASE_E_CAPABILITIES, LEARN_PHASE_E_CAPABILITIES } from '../shared/learn-phase-e-capabilities'
import { LEARN_MASTERY_LADDER_UNAVAILABLE_REASONS } from '../shared/learn-v2-mastery-ladder'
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
import { isTodayDeliveryRefusal, queueTodayDeliveryInterruption, requireTodayDeliveryMutation, todayDeliveryAccessDenied } from './lib/learnV2TodayAdmission'
import { LEARN_HELP_ADMISSION_VERSION, helpAdmissionValidator } from './lib/learnV2HelpContract'
import { recordPilotDeliveryInterruption } from './lib/learnV2PilotCheckDisposition'
import { isLegacyOpportunityChainAllowed, isTeachingScopeBlockedError } from './lib/learnV2PublicAccess'
import { isPhaseEMasteryLadderEpochRef } from './lib/learnV2MasteryLadder'
import { HAS_APPROVED_LEARN_TEACHING_EPOCHS } from './lib/learnV2TeachingEpochFlag'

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
type GrantRequest = { version: typeof LEARN_V2_PUBLIC_API_VERSION, assessmentOpportunityId: Id<'learnAssessmentOpportunities'>, expectedRevision: number, idempotencyKey: string }
async function grantTodayAssessment(ctx: MutationCtx, args: GrantRequest, onOpenAdmission?: () => void,
  onPilotTarget?: (row: Doc<'learnAssessmentOpportunities'>) => void) {
  const userId = await requireAuth(ctx)
  const request = parsePublicLearnRequest(grantAssessmentDeliverySchema, args)
  return await grantLearnAssessmentDeliveryForOwner(ctx, userId, { assessmentOpportunityId: request.assessmentOpportunityId,
    expectedRevision: request.expectedRevision, idempotencyKey: request.idempotencyKey, flow: 'today' }, onOpenAdmission, onPilotTarget)
}

const PHASE_E_EXCLUSIVE_UNAVAILABLE_REASON_SET = new Set<string>([
  'teaching_gap_not_met',
  'independent_delay_not_met',
  'retained_spacing_not_met',
  'inventory_unavailable',
])
const PHASE_E_UNAVAILABLE_REASON_SET = new Set<string>(LEARN_MASTERY_LADDER_UNAVAILABLE_REASONS)

async function observeGrantRefusal(ctx: MutationCtx, args: GrantRequest, result?: LearnV2DeliveryGrant, error?: unknown) {
  if (isTeachingScopeBlockedError(error)) return false
  if (
    HAS_PHASE_E_CAPABILITIES
    && LEARN_PHASE_E_CAPABILITIES.masteryLadder
    && result?.status === 'unavailable'
    && result.reasonCodes.some(code => PHASE_E_UNAVAILABLE_REASON_SET.has(code))
  ) {
    if (result.reasonCodes.some(code => PHASE_E_EXCLUSIVE_UNAVAILABLE_REASON_SET.has(code))) {
      return false
    }
    const userId = (await ctx.auth.getUserIdentity())?.tokenIdentifier
    const row = userId ? await ctx.db.get(args.assessmentOpportunityId) : null
    if (row && row.userId === userId && isPhaseEMasteryLadderEpochRef(row.teachingExecutionRef)) {
      return false
    }
  }
  if (!todayDeliveryAccessDenied(error) && result?.status !== 'disabled'
    && !(result?.status === 'unavailable' && result.reasonCodes.some(isTodayDeliveryRefusal))) return false
  if (todayDeliveryAccessDenied(error)) {
    const userId = (await ctx.auth.getUserIdentity())?.tokenIdentifier
    const row = userId ? await ctx.db.get(args.assessmentOpportunityId) : null
    if (row && row.userId === userId) {
      if (HAS_APPROVED_LEARN_TEACHING_EPOCHS && !await isLegacyOpportunityChainAllowed(ctx, row)) return false
      if (await recordPilotDeliveryInterruption(ctx, row)) return true
    }
  } else if (HAS_APPROVED_LEARN_TEACHING_EPOCHS) {
    const userId = (await ctx.auth.getUserIdentity())?.tokenIdentifier
    const row = userId ? await ctx.db.get(args.assessmentOpportunityId) : null
    if (row && row.userId === userId && !await isLegacyOpportunityChainAllowed(ctx, row)) return false
  }
  return await queueTodayDeliveryInterruption(ctx, { surface: 'today', opportunityId: args.assessmentOpportunityId,
    opportunityRevision: args.expectedRevision, idempotencyKey: args.idempotencyKey }, error)
}
const grantAssessment = budgetLearnMutation((ctx, args) => ctx.runMutation(makeFunctionReference<'mutation'>('learnV2Assessments:grantWithinBudget'), args), {
  args: grantAssessmentDeliveryArgs,
  handler: (ctx, args): Promise<LearnV2DeliveryGrant> => grantTodayAssessment(ctx, args),
}, assessmentUnavailable, observeGrantRefusal)
export const grantWithinBudget = internalMutation({ ...grantAssessment.internal, returns: grantAssessmentDeliveryValidator })
export const grantAssessmentDelivery = mutation({ ...grantAssessment.public, returns: grantAssessmentDeliveryValidator,
  handler: async (ctx, args) => {
    if (LEARN_MEASUREMENT_CAPABILITIES.responses) return await grantAssessment.public.handler(ctx, args)
    let hasOpenAdmission = false
    let pilotTarget: Doc<'learnAssessmentOpportunities'> | undefined
    try {
      const result = await grantTodayAssessment(ctx, args, () => { hasOpenAdmission = true }, row => { pilotTarget = row })
      if (hasOpenAdmission) await observeGrantRefusal(ctx, args, result)
      return result
    } catch (error) {
      if (pilotTarget && todayDeliveryAccessDenied(error)
        && (!HAS_APPROVED_LEARN_TEACHING_EPOCHS || await isLegacyOpportunityChainAllowed(ctx, pilotTarget))
        && await recordPilotDeliveryInterruption(ctx, pilotTarget)) return assessmentUnavailable
      if (hasOpenAdmission && await observeGrantRefusal(ctx, args, undefined, error)) return assessmentUnavailable
      throw error
    }
  },
})

const addressedReadTarget = (opportunityId: Id<'learnAssessmentOpportunities'>) => ({ surface: 'today' as const, opportunityId })
const assessmentReadRefused = (value: LearnV2AssessmentDelivery | LearnV2AssessmentState) => value.status === 'disabled'
  || value.status === 'unavailable' && ('reasonCodes' in value ? value.reasonCodes : [value.reasonCode]).some(isTodayDeliveryRefusal)
const unavailableDelivery = { admission: { version: LEARN_HELP_ADMISSION_VERSION, status: 'denied' as const, reasonCode: 'unavailable' as const }, value: null }

function todayAssessmentRead<Result extends LearnV2AssessmentDelivery | LearnV2AssessmentState>(
  dispatch: (ctx: MutationCtx, args: DefaultFunctionArgs) => Promise<unknown>, read: (ctx: QueryCtx | MutationCtx, userId: string, id: Id<'learnAssessmentOpportunities'>, flow: 'today', onOpenAdmission: () => void, onPilotTarget?: (row: Doc<'learnAssessmentOpportunities'>) => void) => Promise<Result>,
) {
  const args = assessmentReferenceArgs
  const readForOwner = async (ctx: QueryCtx | MutationCtx, input: { version: typeof LEARN_V2_PUBLIC_API_VERSION, assessmentOpportunityId: Id<'learnAssessmentOpportunities'> }, onOpenAdmission: () => void, onPilotTarget?: (row: Doc<'learnAssessmentOpportunities'>) => void) => {
    const userId = await requireAuth(ctx)
    const request = parsePublicLearnRequest(assessmentReferenceSchema, input)
    return await read(ctx, userId, request.assessmentOpportunityId, 'today', onOpenAdmission, onPilotTarget)
  }
  const delivery = budgetLearnMutation(dispatch, {
    args: { ...args, idempotencyKey: v.string() },
    handler: async (ctx, { idempotencyKey, ...input }) => {
      if (!idempotencyKey.trim() || idempotencyKey.length > 128) return unavailableDelivery
      let hasOpenAdmission = false
      let pilotTarget: Doc<'learnAssessmentOpportunities'> | undefined
      const target = addressedReadTarget(input.assessmentOpportunityId)
      let value: Result
      try { value = await readForOwner(ctx, input, () => { hasOpenAdmission = true }, row => { pilotTarget = row }) }
      catch (error) {
        if (todayDeliveryAccessDenied(error)) {
          if (pilotTarget
            && (!HAS_APPROVED_LEARN_TEACHING_EPOCHS || await isLegacyOpportunityChainAllowed(ctx, pilotTarget))
            && await recordPilotDeliveryInterruption(ctx, pilotTarget)) return unavailableDelivery
          if (hasOpenAdmission && await queueTodayDeliveryInterruption(ctx, target, error)) return unavailableDelivery
          if (!LEARN_MEASUREMENT_CAPABILITIES.responses) return unavailableDelivery
        }
        throw error
      }
      if (pilotTarget && value.status === 'disabled'
        && (!HAS_APPROVED_LEARN_TEACHING_EPOCHS || await isLegacyOpportunityChainAllowed(ctx, pilotTarget))) await recordPilotDeliveryInterruption(ctx, pilotTarget)
      if (hasOpenAdmission && assessmentReadRefused(value)) await queueTodayDeliveryInterruption(ctx, target)
      return { admission: { version: LEARN_HELP_ADMISSION_VERSION, status: 'ordinary' as const }, value }
    },
  }, unavailableDelivery)
  return { delivery, query: { args, handler: (ctx: QueryCtx, input: Parameters<typeof readForOwner>[1]): Promise<Result | typeof assessmentUnavailable> =>
    withLearnReadBudget(ctx, async ctx => {
      const target = addressedReadTarget(input.assessmentOpportunityId)
      let hasOpenAdmission = false
      let value: Result
      try { value = await readForOwner(ctx, input, () => { hasOpenAdmission = true }) }
      catch (error) {
        if (hasOpenAdmission && todayDeliveryAccessDenied(error)) await requireTodayDeliveryMutation(ctx, target)
        throw error
      }
      if (hasOpenAdmission && assessmentReadRefused(value)) await requireTodayDeliveryMutation(ctx, target, true)
      return value
    }, assessmentUnavailable) } }
}

const assessmentRead = todayAssessmentRead((ctx, args) => ctx.runMutation(makeFunctionReference<'mutation'>('learnV2Assessments:deliverAssessmentWithinBudget'), args), readLearnAssessmentForOwner)
const assessmentStateRead = todayAssessmentRead((ctx, args) => ctx.runMutation(makeFunctionReference<'mutation'>('learnV2Assessments:deliverAssessmentStateWithinBudget'), args), readLearnAssessmentStateForOwner)
const assessmentDeliveryResult = v.object({ admission: helpAdmissionValidator, value: v.union(v.null(), assessmentDeliveryValidator) })
const assessmentStateDeliveryResult = v.object({ admission: helpAdmissionValidator, value: v.union(v.null(), assessmentStateValidator) })
export const getAssessment = query({ ...assessmentRead.query, returns: assessmentDeliveryValidator })
export const getAssessmentState = query({ ...assessmentStateRead.query, returns: assessmentStateValidator })
export const deliverAssessmentWithinBudget = internalMutation({ ...assessmentRead.delivery.internal, returns: assessmentDeliveryResult })
export const getAssessmentDelivery = mutation({ ...assessmentRead.delivery.public, returns: assessmentDeliveryResult })
export const deliverAssessmentStateWithinBudget = internalMutation({ ...assessmentStateRead.delivery.internal, returns: assessmentStateDeliveryResult })
export const getAssessmentStateDelivery = mutation({ ...assessmentStateRead.delivery.public, returns: assessmentStateDeliveryResult })

export const getPostSealTeaching = query({
  args: postSealTeachingArgs, returns: postSealTeachingValidator,
  handler: (ctx, args): Promise<LearnV2PostSealTeaching> => withLearnReadBudget(ctx, async ctx => {
    const userId = await requireAuth(ctx)
    const request = parsePublicLearnRequest(postSealTeachingReferenceSchema, args)
    return await readPostSealTeachingForOwner(ctx, userId, request.assessmentOpportunityId)
  }, { version: LEARN_V2_POST_SEAL_TEACHING_VERSION, status: 'unavailable', reasonCode: 'unavailable' } as const),
})
