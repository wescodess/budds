import type { Doc } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../_generated/server'
import { LearnAccessError } from '../../shared/learn-v2-errors'
import { LEARN_MEASUREMENT_CAPABILITIES } from '../../shared/learn-v2-measurement-storage-manifest'
import { readLearnAssessmentStateForOwner } from './learnV2AssessmentDelivery'
import { measurementCanvasReason } from './learnV2Measurement'
import { measurementReadContext } from './learnV2MeasurementReadContext'
import { hasStoredPilotScope } from './learnV2PilotBoundary'
import { PrivacyReadBudgetExceeded } from './learnV2PrivacyReadContext'
import { SEPARATION_VERIFICATION_INCOMPLETE } from './learnV2SeparationPolicy'

type Opportunity = Doc<'learnAssessmentOpportunities'>
type Actionability = 'actionable' | 'inactive' | 'incomplete'

export function hasUnresolvedPilotDeliveryLoss(row: Opportunity, now: number) {
  const { pilotDeliveryDeniedAt, pilotSurfaceLostAt, eligibleAt } = row
  return pilotSurfaceLostAt !== undefined && pilotSurfaceLostAt <= now
    || pilotDeliveryDeniedAt !== undefined && pilotDeliveryDeniedAt <= now && (eligibleAt === undefined || eligibleAt <= pilotDeliveryDeniedAt)
}

export async function readLearnCheckActionability(ctx: QueryCtx | MutationCtx, row: Opportunity, now = Date.now()): Promise<Actionability> {
  if (!hasStoredPilotScope(row)) return 'actionable'
  if (row.pilotLearnerCancelledAt !== undefined || row.submissionId || now < row.openAt || now >= row.closeAt
    || row.evidenceStatus !== 'available' || row.invalidatedAt !== undefined || hasUnresolvedPilotDeliveryLoss(row, now)) return 'inactive'
  if (row.operationalEligibility !== 'eligible' || !['ready', 'test_open'].includes(row.phase))
    return row.reasonCode === SEPARATION_VERIFICATION_INCOMPLETE ? 'incomplete' : 'inactive'
  if (!row.deliveryGrantId && !LEARN_MEASUREMENT_CAPABILITIES.delivery) return 'inactive'
  try {
    ctx = measurementReadContext(ctx, row.userId)
    const canvas = row.contextPins.kind === 'session' && row.contextPins.canvas
    if (canvas && await measurementCanvasReason(ctx, row.userId, row, true, now)) return 'inactive'
    const state = await readLearnAssessmentStateForOwner(ctx, row.userId, row._id, canvas ? 'canvas' : 'today', true)
    if (state.status === 'unavailable' && state.reasonCodes.includes(SEPARATION_VERIFICATION_INCOMPLETE)) return 'incomplete'
    if (state.status !== 'available') return 'inactive'
    return (row.deliveryGrantId ? state.capabilities.canSubmit : state.capabilities.canDeliver) ? 'actionable' : 'inactive'
  } catch (error) {
    if (error instanceof PrivacyReadBudgetExceeded) return 'incomplete'
    if (error instanceof LearnAccessError) return 'inactive'
    throw error
  }
}
