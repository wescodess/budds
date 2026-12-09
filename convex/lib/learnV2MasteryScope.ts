import {
  LEARN_V2_MASTERY_THRESHOLD,
  LEARN_V2_MASTERY_TRANSITION_VERSION,
} from '../../shared/learn-v2-mastery'
import {
  LEARN_V2_MASTERY_TRANSITION_V2_VERSION,
  parseLearnMasteryPriorInstructionPin,
  parseLearnMasteryRemedialCause,
  type ReadinessAttemptAction,
} from '../../shared/learn-v2-mastery-v2'
import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../_generated/server'

type DatabaseCtx = MutationCtx | QueryCtx

export async function masteryScopeKey(
  userId: string,
  blueprintRevisionId: Id<'learnBlueprintRevisions'>,
  objectiveId: Id<'learnObjectives'>,
) {
  const canonical = JSON.stringify(['learn-v2-mastery-scope.v1', userId, String(blueprintRevisionId), String(objectiveId)])
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonical)))
  return `sha256:${[...bytes].map(byte => byte.toString(16).padStart(2, '0')).join('')}`
}

export async function getScopedMasteryRecord(
  ctx: DatabaseCtx,
  userId: string,
  blueprintRevisionId: Id<'learnBlueprintRevisions'>,
  objectiveId: Id<'learnObjectives'>,
) {
  const scopeKey = await masteryScopeKey(userId, blueprintRevisionId, objectiveId)
  const record = await ctx.db.query('masteryRecords')
    .withIndex('by_userId_and_scopeKey', q => q.eq('userId', userId).eq('scopeKey', scopeKey))
    .unique()
  if (record && (record.blueprintRevisionId !== blueprintRevisionId || record.objectiveId !== objectiveId || record.scopeKey !== scopeKey)) {
    throw new Error('Mastery scope identity is invalid')
  }
  return { record, scopeKey }
}

// Bounded proof lookup: reads only the scoped record and either readinessAttemptId or, for legacy
// rows without readinessAttemptId, lastAttemptId directly. Never scans attempt history.
export async function readScopedMasteryReadinessRecord(
  ctx: DatabaseCtx,
  userId: string,
  blueprintRevisionId: Id<'learnBlueprintRevisions'>,
  objectiveId: Id<'learnObjectives'>,
) {
  const { record, scopeKey } = await getScopedMasteryRecord(ctx, userId, blueprintRevisionId, objectiveId)
  if (!record) {
    return {
      scopeKey,
      record: null,
      proofAttempt: null,
      proofSource: null as 'readiness_pointer' | 'legacy_last_attempt' | null,
    }
  }
  if (record.readinessAttemptId) {
    const attempt = await ctx.db.get(record.readinessAttemptId)
    const scopedAttempt = attempt
      && attempt.userId === userId
      && attempt.blueprintRevisionId === blueprintRevisionId
      && attempt.objectiveId === objectiveId
      ? attempt
      : null
    return {
      scopeKey,
      record,
      proofAttempt: scopedAttempt,
      proofSource: 'readiness_pointer' as const,
    }
  }
  if (record.lastAttemptId) {
    const attempt = await ctx.db.get(record.lastAttemptId)
    const scopedAttempt = attempt
      && attempt.userId === userId
      && attempt.blueprintRevisionId === blueprintRevisionId
      && attempt.objectiveId === objectiveId
      ? attempt
      : null
    return {
      scopeKey,
      record,
      proofAttempt: scopedAttempt,
      proofSource: 'legacy_last_attempt' as const,
    }
  }
  return {
    scopeKey,
    record,
    proofAttempt: null,
    proofSource: null as 'readiness_pointer' | 'legacy_last_attempt' | null,
  }
}

type MasteryTransition = Pick<Doc<'masteryRecords'>, 'state'> & Partial<Pick<Doc<'masteryRecords'>,
  'schedulingPriority' | 'recordRevision' | 'firstIndependentPassAt' | 'firstIndependentLocalDate' |
  'firstIndependentTimezone' | 'lastAttemptAt' | 'lastAttemptId' | 'readinessAttemptId' | 'remediationAttemptId' |
  'remedialCause' | 'priorInstructionPin' | 'nextReviewAt' | 'updatedAt'>>

export function isQualifyingReadinessAttempt(attempt: Doc<'masteryAttempts'>): boolean {
  const qualifyingKind = attempt.kind === 'independent_application'
    || attempt.kind === 'retained_transfer'
    || attempt.kind === 'measurement_delayed'
  const unassisted = attempt.usedHint === false
    && attempt.usedReveal === false
    && (attempt.assistanceSnapshot === undefined || attempt.assistanceSnapshot.state === 'unassisted')
  const validForMastery = attempt.validitySnapshot === undefined
    || (attempt.validitySnapshot.status === 'valid' && attempt.validitySnapshot.masteryEligible === true)
  const passed = typeof attempt.serverScorePercent === 'number'
    && attempt.serverScorePercent >= LEARN_V2_MASTERY_THRESHOLD
    && attempt.allEssentialCriteriaMet !== false
  return qualifyingKind && unassisted && validForMastery && passed
}

export async function readScopedMasteryProofStatus(
  ctx: DatabaseCtx,
  userId: string,
  blueprintRevisionId: Id<'learnBlueprintRevisions'>,
  objectiveId: Id<'learnObjectives'>,
) {
  const readiness = await readScopedMasteryReadinessRecord(ctx, userId, blueprintRevisionId, objectiveId)
  if (!readiness.record) {
    return {
      ...readiness,
      satisfied: false as const,
      reasonCode: 'no_mastery_record' as const,
    }
  }
  const qualifyingState = readiness.record.state === 'independent' || readiness.record.state === 'retained'
  if (!qualifyingState) {
    return {
      ...readiness,
      satisfied: false as const,
      reasonCode: 'state_not_independent' as const,
    }
  }
  if (!readiness.proofAttempt) {
    return {
      ...readiness,
      satisfied: false as const,
      reasonCode: 'proof_attempt_missing' as const,
    }
  }
  if (!isQualifyingReadinessAttempt(readiness.proofAttempt)) {
    return {
      ...readiness,
      satisfied: false as const,
      reasonCode: 'proof_attempt_not_qualifying' as const,
    }
  }
  return {
    ...readiness,
    satisfied: true as const,
    reasonCode: 'proof_satisfied' as const,
  }
}

export async function readScopedCalibrationRevocationState(
  ctx: DatabaseCtx,
  userId: string,
  blueprintRevisionId: Id<'learnBlueprintRevisions'>,
  objectiveId: Id<'learnObjectives'>,
) {
  const { record, scopeKey } = await getScopedMasteryRecord(ctx, userId, blueprintRevisionId, objectiveId)
  if (!record) {
    return {
      scopeKey,
      record: null,
      revoked: false,
      remedialCause: null,
      priorInstructionPin: null,
      triggeringAttempt: null,
    }
  }
  const attemptId = record.remediationAttemptId ?? record.lastAttemptId
  const triggeringAttempt = attemptId ? await ctx.db.get(attemptId) : null
  const scopedAttempt = triggeringAttempt
    && triggeringAttempt.userId === userId
    && triggeringAttempt.blueprintRevisionId === blueprintRevisionId
    && triggeringAttempt.objectiveId === objectiveId
    ? triggeringAttempt
    : null
  const remedialCause = record.remedialCause ?? scopedAttempt?.remedialCause ?? null
  const revoked = record.schedulingPriority === 'remediation' && (
    remedialCause?.kind === 'calibration_nonqualifying'
    || scopedAttempt?.masteryStateBefore === 'provisionally_known'
  )
  return {
    scopeKey,
    record,
    revoked,
    remedialCause,
    priorInstructionPin: record.priorInstructionPin ?? scopedAttempt?.priorInstructionPin ?? null,
    triggeringAttempt: scopedAttempt,
  }
}

export async function transitionScopedMasteryRecord(
  ctx: MutationCtx,
  input: {
    userId: string
    blueprintRevisionId: Id<'learnBlueprintRevisions'>
    objectiveId: Id<'learnObjectives'>
    historyAttemptId: Id<'masteryAttempts'>
    transition: MasteryTransition
    readinessAttemptAction?: ReadinessAttemptAction
  },
) {
  const { record, scopeKey } = await getScopedMasteryRecord(ctx, input.userId, input.blueprintRevisionId, input.objectiveId)
  const recordRevision = (record?.recordRevision ?? 0) + 1
  const history = await ctx.db.get(input.historyAttemptId)
  const isV1History = history?.masteryTransitionVersion === LEARN_V2_MASTERY_TRANSITION_VERSION
    && history?.masteryTransitionV2 === undefined
  const isV2History = history?.masteryTransitionV2?.version === LEARN_V2_MASTERY_TRANSITION_V2_VERSION
    && history?.masteryTransitionVersion === undefined
  const supportedTransitionVersion = isV1History || isV2History
  if (!history || history.userId !== input.userId || history.blueprintRevisionId !== input.blueprintRevisionId || history.objectiveId !== input.objectiveId
    || history.masteryStateBefore !== (record?.state ?? 'unseen') || history.masteryStateAfter !== input.transition.state
    || !supportedTransitionVersion || history.masteryRecordRevision !== recordRevision) {
    throw new Error('Mastery transition history does not authorize the projection')
  }

  if (input.transition.remedialCause !== undefined) {
    parseLearnMasteryRemedialCause(input.transition.remedialCause)
  }
  if (input.transition.priorInstructionPin !== undefined) {
    const pin = parseLearnMasteryPriorInstructionPin(input.transition.priorInstructionPin)
    if (pin.blueprintRevisionId !== input.blueprintRevisionId || pin.objectiveId !== input.objectiveId) {
      throw new Error('Mastery prior-instruction pin does not match the scoped objective')
    }
  }

  const nextStateQualifies = input.transition.state === 'independent' || input.transition.state === 'retained'
  const explicitReadinessId = input.transition.readinessAttemptId
  const historyAction = isV2History ? history.masteryTransitionV2!.readinessAttemptAction : undefined
  if (historyAction !== undefined && input.readinessAttemptAction !== undefined && input.readinessAttemptAction !== historyAction) {
    throw new Error('Readiness attempt action does not match the authorizing v2 transition history')
  }
  const effectiveAction = input.readinessAttemptAction ?? historyAction
  let resolvedReadinessAttemptId: Id<'masteryAttempts'> | undefined = explicitReadinessId

  if (effectiveAction === 'establish') {
    if (!nextStateQualifies || !isQualifyingReadinessAttempt(history)) {
      throw new Error('Only an unassisted qualifying application or retained transfer pass may establish readinessAttemptId')
    }
    if (explicitReadinessId !== undefined && explicitReadinessId !== input.historyAttemptId) {
      throw new Error('Established readinessAttemptId must reference the authorizing history attempt')
    }
    resolvedReadinessAttemptId = input.historyAttemptId
  }
  else if (effectiveAction === 'preserve') {
    if (!nextStateQualifies) {
      throw new Error('Cannot preserve readinessAttemptId on a non-qualifying mastery state')
    }
    let existingPreservedId = record?.readinessAttemptId
    if (existingPreservedId === undefined && record?.lastAttemptId !== undefined) {
      const prior = await ctx.db.get(record.lastAttemptId)
      if (
        prior
        && prior.userId === input.userId
        && prior.blueprintRevisionId === input.blueprintRevisionId
        && prior.objectiveId === input.objectiveId
        && isQualifyingReadinessAttempt(prior)
      ) {
        existingPreservedId = prior._id
      }
    }
    if ('readinessAttemptId' in input.transition && explicitReadinessId === undefined && existingPreservedId !== undefined) {
      throw new Error('Cannot clear readinessAttemptId while preserving a qualifying mastery state')
    }
    if (explicitReadinessId !== undefined && explicitReadinessId !== existingPreservedId) {
      throw new Error('Preserved readinessAttemptId must match the existing scoped readiness pointer')
    }
    resolvedReadinessAttemptId = existingPreservedId
  }
  else if (effectiveAction === 'clear') {
    if (nextStateQualifies) {
      throw new Error('Cannot clear readinessAttemptId while remaining in a qualifying mastery state')
    }
    if (explicitReadinessId !== undefined) {
      throw new Error('Cannot set readinessAttemptId while clearing readiness')
    }
    resolvedReadinessAttemptId = undefined
  }
  else if ('readinessAttemptId' in input.transition && explicitReadinessId === undefined && nextStateQualifies && record?.readinessAttemptId !== undefined) {
    throw new Error('Cannot clear an existing readinessAttemptId while remaining in a qualifying mastery state')
  }
  else if (explicitReadinessId !== undefined) {
    if (!nextStateQualifies) {
      throw new Error('Cannot retain readinessAttemptId on a non-qualifying mastery state')
    }
    if (explicitReadinessId === input.historyAttemptId) {
      if (!isQualifyingReadinessAttempt(history)) {
        throw new Error('Only an unassisted qualifying application or retained transfer pass may establish readinessAttemptId')
      }
    }
    else if (explicitReadinessId !== record?.readinessAttemptId) {
      throw new Error('Mastery readinessAttemptId must reference either the authorizing pass or the prior preserved pointer')
    }
  }
  else if (!nextStateQualifies && record?.readinessAttemptId !== undefined) {
    // Any failure or non-qualifying transition clears a previously stored readiness pointer.
    resolvedReadinessAttemptId = undefined
  }
  else if (nextStateQualifies && record?.readinessAttemptId !== undefined && !('readinessAttemptId' in input.transition)) {
    resolvedReadinessAttemptId = record.readinessAttemptId
  }

  const transition: MasteryTransition & { recordRevision: number } = {
    ...input.transition,
    recordRevision,
  }
  if (
    effectiveAction !== undefined
    || 'readinessAttemptId' in input.transition
    || (!nextStateQualifies && record?.readinessAttemptId !== undefined)
  ) {
    transition.readinessAttemptId = resolvedReadinessAttemptId
  }

  if (record) {
    await ctx.db.patch(record._id, transition)
    return record._id
  }
  return await ctx.db.insert('masteryRecords', {
    userId: input.userId,
    blueprintRevisionId: input.blueprintRevisionId,
    objectiveId: input.objectiveId,
    scopeKey,
    ...transition,
  })
}
