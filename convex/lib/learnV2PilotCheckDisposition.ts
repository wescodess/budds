import { LEARN_SYSTEM_CHECK_CAPACITY, LEARN_SYSTEM_DUE_WORK_LATE } from '../../shared/learn-v2-delayed-check'
import { SEPARATION_VERIFICATION_INCOMPLETE } from './learnV2SeparationPolicy'

export function pilotCheckDisposition(reasonCode: string | null | undefined, kind: string) {
  if (reasonCode === SEPARATION_VERIFICATION_INCOMPLETE) return { kind: 'retry' as const, reasonCode, reportDisposition: null }
  if (reasonCode === 'novel_item_unavailable') return { kind: 'closed' as const, reasonCode, reportDisposition: 'invalid_item_novelty' as const, phase: 'cancelled' as const }
  if (reasonCode === 'evidence_unavailable') return { kind: 'closed' as const, reasonCode, reportDisposition: reasonCode, phase: 'cancelled' as const }
  if (reasonCode === 'missing_cold' || reasonCode === 'missed_window') return {
    kind: 'closed' as const, reasonCode, reportDisposition: reasonCode === 'missing_cold' ? 'missing_cold' as const : 'abandoned' as const,
    phase: 'abandoned' as const,
  }
  if (reasonCode === LEARN_SYSTEM_DUE_WORK_LATE || reasonCode === LEARN_SYSTEM_CHECK_CAPACITY) return {
    kind: 'closed' as const, reasonCode, reportDisposition: kind === 'measurement_cold' ? 'missing_cold' as const : 'missing_delayed' as const,
    phase: reasonCode === LEARN_SYSTEM_CHECK_CAPACITY ? 'cancelled' as const : 'abandoned' as const,
  }
  return null
}
