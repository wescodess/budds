import { LEARN_V2_ASSESSMENT_DISCLOSURE_VERSION } from '../../shared/learn-v2-assessment-disclosure'
import { LEARN_SYSTEM_DELIVERY_GRANT_UNAVAILABLE } from '../../shared/learn-v2-delayed-check'
import type { Doc } from '../_generated/dataModel'
import type { QueryCtx } from '../_generated/server'

type Opportunity = Doc<'learnAssessmentOpportunities'>
type Exposure = Doc<'learnAssessmentExposures'>
type Flow = 'today' | 'canvas'

export const learnAssessmentGrantProvenance = (flow: Flow) => `learn-v2.assessment-delivery.${flow}.v1`

export function learnAssessmentGrantPinsMatch(row: Opportunity, exposure: Exposure | null): exposure is Exposure {
  const context = row.contextPins
  const pins = row.assessmentPins
  const purpose = { calibration: 'calibration', independent_application: 'practice', retained_transfer: 'retained_check',
    measurement_cold: 'cold_measurement', measurement_delayed: 'delayed_measurement' }[row.purpose.kind]
  return exposure !== null && exposure._id === row.deliveryGrantId && exposure.userId === row.userId && exposure.assessmentOpportunityId === row._id
    && exposure.policyVersion === LEARN_V2_ASSESSMENT_DISCLOSURE_VERSION && exposure.purpose === purpose
    && (exposure.status === 'granted' || exposure.status === 'acknowledged') && exposure.learningVoidId === row.learningVoidId
    && exposure.blueprintRevisionId === row.blueprintRevisionId && exposure.objectiveId === row.objectiveId
    && (context.kind !== 'session' || exposure.studySessionId === context.studySessionId)
    && (pins.kind === 'measurement' ? exposure.itemId === pins.itemPins.itemId
      && exposure.itemRevision === pins.itemPins.itemRevision && exposure.caseId === pins.itemPins.caseId
      : exposure.caseId === pins.caseId && exposure.itemId === undefined)
}

export async function readLearnAssessmentGrantBlock(ctx: Pick<QueryCtx, 'db'>, row: Opportunity, flow: Flow) {
  if (row.deliveryGrantId === undefined) return null
  const exposure = await ctx.db.get(row.deliveryGrantId)
  if (!exposure) return 'missing_grant'
  if (!learnAssessmentGrantPinsMatch(row, exposure)) return 'pins_mismatch'
  const pins = row.assessmentPins
  const digest = pins.kind === 'measurement' ? pins.itemPins.promptDigest : pins.promptDigest
  return exposure.provenanceVersion !== learnAssessmentGrantProvenance(flow) || exposure.projectionDigest !== digest ? 'disclosure_unknown' : null
}

export async function readTodayGrantBlock(ctx: Pick<QueryCtx, 'db'>, row: Opportunity) {
  return row.phase === 'test_open' && row.deliveryGrantId === undefined || await readLearnAssessmentGrantBlock(ctx, row, 'today')
    ? LEARN_SYSTEM_DELIVERY_GRANT_UNAVAILABLE : null
}
