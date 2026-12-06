import { LEARN_SYSTEM_CHECK_CAPACITY, LEARN_SYSTEM_DUE_WORK_LATE } from '../../shared/learn-v2-delayed-check'
import type { Doc } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../_generated/server'
import { patchLearnAssessment } from './learnV2PlanPins'
import { hasStoredPilotScope, isRetiringPilot, pilotMarkerForOwner } from './learnV2PilotBoundary'
import { SEPARATION_VERIFICATION_INCOMPLETE } from './learnV2SeparationPolicy'

type Opportunity = Doc<'learnAssessmentOpportunities'>
type FailurePhase = 'abandoned' | 'cancelled' | 'invalid'
export function isCheckFailurePhase(phase: unknown): phase is FailurePhase {
  return phase === 'abandoned' || phase === 'cancelled' || phase === 'invalid'
}

export function pilotCheckDisposition(reasonCode: string | null | undefined, kind: string) {
  if (reasonCode === SEPARATION_VERIFICATION_INCOMPLETE) return { kind: 'retry' as const, reasonCode, reportDisposition: null }
  if (reasonCode === 'novel_item_unavailable') return { kind: 'closed' as const, reasonCode, reportDisposition: 'invalid_item_novelty' as const, phase: 'cancelled' as const }
  if (reasonCode === 'evidence_unavailable') return { kind: 'closed' as const, reasonCode, reportDisposition: reasonCode, phase: 'cancelled' as const }
  if (reasonCode === 'missing_cold' || reasonCode === 'missed_window' || reasonCode === 'abandoned') return {
    kind: 'closed' as const, reasonCode, reportDisposition: reasonCode === 'missing_cold' ? 'missing_cold' as const : 'abandoned' as const,
    phase: 'abandoned' as const,
  }
  if (reasonCode === LEARN_SYSTEM_DUE_WORK_LATE || reasonCode === LEARN_SYSTEM_CHECK_CAPACITY) return {
    kind: 'closed' as const, reasonCode, reportDisposition: kind === 'measurement_cold' ? 'missing_cold' as const : 'missing_delayed' as const,
    phase: reasonCode === LEARN_SYSTEM_CHECK_CAPACITY ? 'cancelled' as const : 'abandoned' as const,
  }
  if (reasonCode === 'scoring_attempt_limit') return { kind: 'closed' as const, reasonCode, reportDisposition: 'reconciliation_required' as const, phase: 'invalid' as const }
  return null
}

const reasonForFact = {
  verification_pending: SEPARATION_VERIFICATION_INCOMPLETE,
  evidence_lost: 'evidence_unavailable',
  stimulus_exposed: 'novel_item_unavailable',
  capacity_exhausted: LEARN_SYSTEM_CHECK_CAPACITY,
  delivery_window_unavailable: LEARN_SYSTEM_DUE_WORK_LATE,
  scoring_exhausted: 'scoring_attempt_limit',
  cold_window_ended: 'missing_cold',
  playable_window_ended: 'missed_window',
  learner_ended: 'abandoned',
} as const
export type PilotCheckFact = keyof typeof reasonForFact

export async function recordPilotDeliveryDenial(ctx: MutationCtx, row: Opportunity) {
  const now = Date.now()
  if (!hasStoredPilotScope(row) || row.submissionId || row.pilotDeliveryDeniedAt !== undefined
    || !['preparing', 'ready', 'test_open'].includes(row.phase) || now < row.openAt || now >= row.closeAt
    || await isRetiringPilot(ctx, { learningVoidId: row.learningVoidId }, row.userId)) return
  await ctx.db.patch(row._id, { pilotDeliveryDeniedAt: now })
}

export async function recordPilotDeliveryInterruption(ctx: MutationCtx, row: Opportunity, effectiveAt = Date.now(), verifiedLivePilot = false) {
  if (!hasStoredPilotScope(row) || row.submissionId
    || !['preparing', 'ready', 'test_open'].includes(row.phase) || effectiveAt < row.openAt || effectiveAt >= row.closeAt
    || !verifiedLivePilot && await isRetiringPilot(ctx, { learningVoidId: row.learningVoidId }, row.userId)) return false
  if (row.pilotDeliveryInterruptedAt !== undefined && row.pilotDeliveryInterruptedAt >= row.openAt && row.pilotDeliveryInterruptedAt < row.closeAt) return true
  await ctx.db.patch(row._id, { pilotDeliveryInterruptedAt: effectiveAt })
  return true
}

const protectedCheckWrite = Symbol('protectedCheckWrite')
type CheckState = Pick<Opportunity, 'phase' | 'operationalEligibility' | 'eligibleAt' | 'reasonCode' | 'replacementBinding' | 'revision'
  | 'todayAdmission' | 'todayCapacityWaited' | 'todayWindowOutcome'>
type ProgressPatch = Partial<Omit<CheckState, 'phase'>> & { phase?: Exclude<Opportunity['phase'], FailurePhase> }
type ClosurePatch = Partial<CheckState> & { phase: FailurePhase }

export function protectLearnCheckWrites<Ctx extends QueryCtx | MutationCtx>(ctx: Ctx): Ctx {
  if (!('insert' in ctx.db) || Reflect.get(ctx, protectedCheckWrite)) return ctx
  const permits = new WeakSet<object>()
  const db = new Proxy(ctx.db, { get(target, key) {
    const method: unknown = Reflect.get(target, key)
    if (typeof method !== 'function') return method
    if (key !== 'patch' && key !== 'replace' && key !== 'insert') return method.bind(target)
    return (...args: unknown[]) => {
      const fields = args.at(-1)
      if (fields && typeof fields === 'object' && !permits.has(fields)
        && (key === 'replace' || 'reasonCode' in fields && (key !== 'insert' || fields.reasonCode !== undefined)
          || 'phase' in fields && isCheckFailurePhase(fields.phase))) {
        const opportunity = args.length === 3 || key === 'insert' ? args[0] === 'learnAssessmentOpportunities'
          : typeof args[0] === 'string' && target.normalizeId('learnAssessmentOpportunities', args[0]) !== null
        if (opportunity) throw new Error('Learn check terminal fields require a disposition')
      }
      return Reflect.apply(method, target, args)
    }
  } })
  return new Proxy(ctx, { get: (target, key) => key === protectedCheckWrite ? permits : key === 'db' ? db : Reflect.get(target, key) })
}

async function patchCheckState(ctx: MutationCtx, row: Opportunity, fields: Partial<CheckState>) {
  const permits = Reflect.get(ctx, protectedCheckWrite) as WeakSet<object> | undefined
  permits?.add(fields)
  try { await patchLearnAssessment(ctx, row, fields) }
  finally { permits?.delete(fields) }
}

export async function patchLearnCheckProgress(ctx: MutationCtx, row: Opportunity, fields: ProgressPatch) {
  if (isCheckFailurePhase(fields.phase) || hasStoredPilotScope(row) && (isCheckFailurePhase(row.phase) || pilotCheckDisposition(fields.reasonCode, row.purpose.kind)))
    throw new Error('Learn check terminal fields require a disposition')
  await patchCheckState(ctx, row, fields)
}

export async function patchOrdinaryLearnCheckClosure(ctx: MutationCtx, row: Opportunity, fields: ClosurePatch) {
  if (hasStoredPilotScope(row)) throw new Error('Pilot check terminal fields require a disposition')
  await patchCheckState(ctx, row, fields)
}

export async function writePilotCheckDisposition(ctx: MutationCtx, row: Opportunity, fact: PilotCheckFact, close: boolean,
  replacementBinding?: Opportunity['replacementBinding']) {
  if (!hasStoredPilotScope(row) && !(fact === 'evidence_lost' && await pilotMarkerForOwner(ctx, row.userId, { learningVoidId: row.learningVoidId })))
    throw new Error('Pilot check scope conflicts')
  const decision = pilotCheckDisposition(reasonForFact[fact], row.purpose.kind)!
  if (decision.kind === 'retry') return decision
  const fields = {
    operationalEligibility: 'blocked' as const, reasonCode: decision.reasonCode,
    ...(close ? { phase: row.submissionId ? 'invalid' as const : decision.phase } : {}),
    ...(fact === 'capacity_exhausted' ? { eligibleAt: undefined } : {}),
    ...(replacementBinding ? { replacementBinding } : {}),
  }
  if (Object.entries(fields).every(([key, value]) => row[key as keyof Opportunity] === value)) return null
  const revision = row.revision + 1
  await patchCheckState(ctx, row, { ...fields, revision })
  return { ...decision, row: { ...row, ...fields, revision } }
}
