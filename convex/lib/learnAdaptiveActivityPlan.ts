import { getDocumentSize } from 'convex/values'
import { ZodError } from 'zod'
import { LearnInputValidationError } from '../../shared/learn-v2-errors'
import { canonicalAdaptiveActivityJson, composeAdaptiveActivityPlan, readAdaptiveAssessmentReference,
  type ComposedAdaptiveActivityPlan } from '../../shared/learn-adaptive-activity-plan'
import type { Doc, Id } from '../_generated/dataModel'

export const CANVAS_ASSESSMENT_ACTIVITY_BYTES = 128 * 1024

export function storedPlan(activity: Doc<'learningThreadActivities'>): ComposedAdaptiveActivityPlan {
  return {
    ...(activity.attribution ? { attribution: { ...activity.attribution, contributionId: String(activity.attribution.contributionId) } } : {}),
    planVersion: activity.planVersion, replayVersion: activity.replayVersion, contractVersion: activity.contractVersion,
    rendererVersion: activity.rendererVersion, validationVersion: activity.validationVersion,
    sequenceValidationVersion: activity.sequenceValidationVersion, fallbackVersion: activity.fallbackVersion,
    activityId: activity.activityId, threadId: String(activity.threadId), boundaryOrdinal: activity.boundaryOrdinal,
    planRevision: activity.planRevision, activityClass: activity.activityClass, intent: activity.intent,
    objectiveId: activity.objectiveId ? String(activity.objectiveId) : null, purpose: activity.purpose,
    reasonCode: activity.reasonCode, primitivePlan: activity.primitivePlan, requiredAction: activity.requiredAction,
    evaluationContract: activity.evaluationContract, fallback: activity.fallback, accessibilityMetadata: activity.accessibilityMetadata,
    pins: { learningVoidId: activity.learningVoidId ? String(activity.learningVoidId) : null,
      blueprintRevisionId: activity.blueprintRevisionId ? String(activity.blueprintRevisionId) : null,
      objectiveId: activity.objectiveId ? String(activity.objectiveId) : null,
      sessionContentId: activity.sessionContentId ? String(activity.sessionContentId) : null },
    evidenceReferences: activity.evidenceReferences.map(reference => ({ ...reference, claimId: String(reference.claimId), supportId: String(reference.supportId), sourceSnapshotId: String(reference.sourceSnapshotId) })),
    generationInputs: activity.generationInputs, decisionInputs: activity.decisionInputs,
    replacesActivityId: activity.replacesActivityId, canonicalInputSnapshot: activity.canonicalInputSnapshot,
    inputDigest: activity.inputDigest,
  }
}

export async function readVerifiedCanvasAssessmentReference(activity: Doc<'learningThreadActivities'>,
  deliveryGrantId: Id<'learnAssessmentExposures'> | null) {
  if (activity.canonicalInputSnapshot.length > 32_000 || getDocumentSize(activity) > CANVAS_ASSESSMENT_ACTIVITY_BYTES
    || activity.primitivePlan.length !== 0) return null
  const reference = readAdaptiveAssessmentReference(activity)
  if (!reference || reference.deliveryGrantId !== deliveryGrantId) return null
  const plan = storedPlan(activity)
  const { canonicalInputSnapshot, inputDigest, ...core } = plan
  if (canonicalAdaptiveActivityJson({ ...core, assessmentReference: reference }) !== canonicalInputSnapshot) return null
  try {
    const rebuilt = await composeAdaptiveActivityPlan({ ...plan, replacesActivityId: deliveryGrantId ? plan.replacesActivityId ?? undefined : undefined,
      primitiveSequence: [], assessmentReference: reference })
    return rebuilt.inputDigest === inputDigest && rebuilt.canonicalInputSnapshot === canonicalInputSnapshot ? reference : null
  } catch (error) {
    if (!(error instanceof LearnInputValidationError || error instanceof ZodError)) throw error
    return null
  }
}
