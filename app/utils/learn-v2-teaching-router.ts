import { toValue, type MaybeRefOrGetter } from 'vue'

/**
 * Single client-side routing adapter for the Learn V2 treatment arm.
 *
 * The server publishes `teachingExecution.contract` on `learnV2Access.status`
 * only for enrolled, approved treatment accounts while admission is open. When
 * it is present, Learn V2 callers address the versioned `learnV2Teaching.*`
 * registrations instead of the ordinary endpoints (which refuse stamped
 * treatment rows). The contract is a routing hint only: every
 * `learnV2Teaching.*` call re-authorizes the caller, membership, epoch, contract
 * and stored row stamps server-side. When it is absent, callers keep the exact
 * ordinary call path.
 */
export type LearnTeachingContract = 'learn-v2.teaching.v1'

export type LearnTeachingContractSource = MaybeRefOrGetter<LearnTeachingContract | null | undefined> | null | undefined

export const LEARN_TEACHING_ROUTE_UNAVAILABLE_MESSAGE = 'This learning plan is unavailable right now. Refresh the page and try again.'

export class LearnTeachingRouteUnavailableError extends Error {
  readonly reason = 'teaching_unavailable' as const

  constructor() {
    super(LEARN_TEACHING_ROUTE_UNAVAILABLE_MESSAGE)
    this.name = 'LearnTeachingRouteUnavailableError'
  }
}

export function isLearnTeachingRouteUnavailableError(cause: unknown): cause is LearnTeachingRouteUnavailableError {
  return cause instanceof LearnTeachingRouteUnavailableError
}

/**
 * Reads the active treatment contract at call time. Callers must read it per
 * call rather than freezing it at setup so a contract that resolves after
 * mount never sends a command to the wrong registration.
 */
export function readTeachingContract(source: LearnTeachingContractSource): LearnTeachingContract | null {
  if (source === null || source === undefined) return null
  return toValue(source) ?? null
}

type TreatmentEnvelope = { status?: unknown } & Record<string, unknown>

function isEnvelope(value: unknown): value is TreatmentEnvelope {
  return Boolean(value) && typeof value === 'object'
}

/**
 * Unwraps a versioned command envelope (`{ status: 'ok' | 'available', contract, [key] }`).
 * Anything else, including `{ status: 'unavailable' }`, fails closed with a learner-safe error.
 */
export function unwrapTeachingResult<T = unknown>(envelope: unknown, key: string): T {
  if (isEnvelope(envelope) && (envelope.status === 'ok' || envelope.status === 'available') && key in envelope) {
    return envelope[key] as T
  }
  throw new LearnTeachingRouteUnavailableError()
}

/**
 * Projects a versioned query envelope to its payload, or `null` when the server
 * reports the treatment read as unavailable. `undefined` stays `undefined`
 * while the subscription is still loading.
 */
export function teachingQueryPayload<T = unknown>(envelope: unknown, key: string): T | null | undefined {
  if (envelope === undefined) return undefined
  if (isEnvelope(envelope) && envelope.status === 'available' && key in envelope) return envelope[key] as T
  return null
}

/**
 * Routes one command: ordinary callers (no contract) run the unchanged legacy
 * call; treatment callers send `{ contract, ...args }` to the versioned
 * registration and receive the unwrapped payload.
 */
export function routeTeachingCommand<Args extends object, Result>(
  contract: LearnTeachingContractSource,
  legacy: (args: Args) => Promise<Result>,
  treatment: (args: Args & { contract: LearnTeachingContract }) => Promise<unknown>,
  payloadKey: string,
): (args: Args) => Promise<Result> {
  return async (args) => {
    const active = readTeachingContract(contract)
    if (!active) return await legacy(args)
    return unwrapTeachingResult<Result>(await treatment({ ...args, contract: active }), payloadKey)
  }
}

type TreatmentToday =
  | {
    kind: 'ready'
    learningVoidId?: string
    sessionId: string
    sessionRevision: number
    sessionStatus: 'ready' | 'in_progress'
    contentRevision: number
    placementKind?: 'learning' | 'retained_review'
    assessmentPurpose?: 'calibration' | 'independent_application' | 'retained_transfer' | 'measurement_cold' | 'measurement_delayed'
    assessmentOpportunityId?: string
    objectiveTitle: string
    objectiveCapability: string | null
    estimatedMinutes: number | null
    planRecordRevision: number
    blueprintRecordRevision: number
    scheduledStartAt: number
    scheduledEndAt: number | null
    timezone: string
    nextScheduledAt: number | null
    teachingProjection?: unknown
  }
  | { kind: 'blocked', reason: string, sessionId: string, sessionRevision: number, canRetryGeneration: boolean, nextScheduledAt: number | null }
  | { kind: 'empty', nextScheduledAt: number | null }

/**
 * Adapts the versioned treatment Today envelope to the ordinary Today result
 * shape rendered by `today.vue`. Unavailable treatment reads fail closed to the
 * existing empty state; nothing is fabricated client-side.
 */
export function adaptTreatmentToday(envelope: unknown) {
  const today = teachingQueryPayload<TreatmentToday>(envelope, 'today')
  if (today === undefined) return undefined
  if (today === null || today.kind === 'empty') return { status: 'empty' as const, nextScheduledAt: today?.nextScheduledAt ?? null }
  if (today.kind === 'blocked') {
    return { status: 'blocked' as const, reason: today.reason, sessionId: today.sessionId, sessionRevision: today.sessionRevision, canRetryGeneration: today.canRetryGeneration, nextScheduledAt: today.nextScheduledAt }
  }
  return {
    status: 'ready' as const,
    ...(today.learningVoidId ? { learningVoidId: today.learningVoidId } : {}),
    sessionId: today.sessionId,
    sessionRevision: today.sessionRevision,
    sessionStatus: today.sessionStatus,
    content: { revision: today.contentRevision },
    plan: { recordRevision: today.planRecordRevision, blueprintRecordRevision: today.blueprintRecordRevision },
    objective: { title: today.objectiveTitle, capability: today.objectiveCapability, estimatedMinutes: today.estimatedMinutes },
    scheduledStartAt: today.scheduledStartAt,
    scheduledEndAt: today.scheduledEndAt,
    timezone: today.timezone,
    nextScheduledAt: today.nextScheduledAt,
    ...(today.assessmentPurpose ? { assessmentPurpose: today.assessmentPurpose } : {}),
    ...(today.assessmentOpportunityId ? { treatmentAssessmentOpportunityId: today.assessmentOpportunityId } : {}),
    ...(today.teachingProjection ? { teachingProjection: today.teachingProjection } : {}),
  }
}

/** Maps the versioned treatment session-content envelope to the ordinary read shape. */
export function adaptTreatmentSessionContent(envelope: unknown) {
  if (envelope === undefined) return undefined
  if (envelope && typeof envelope === 'object' && 'status' in envelope) {
    const { status } = envelope as { status: unknown }
    if (status === 'available' && 'content' in envelope) return (envelope as { content: unknown }).content
    if (status === 'blocked') {
      const { contract: _contract, ...blocked } = envelope as Record<string, unknown>
      return blocked
    }
  }
  return { status: 'unavailable' as const }
}
