import {
  HAS_PHASE_E_CAPABILITIES,
  LEARN_PHASE_E_CAPABILITIES,
} from '../../shared/learn-phase-e-capabilities'
import {
  LEARN_CONCEPT_IDENTITY_LIMITS,
  LEARN_CONCEPT_MAPPING_POLICY_VERSION,
  qualifiesConceptObservation,
  type LearnConceptMappingState,
} from '../../shared/learn-concept-identity'
import { LEARN_V2_BLUEPRINT_LIMITS } from '../../shared/learn-v2-blueprint'
import { LearnAccessError, LearnInputValidationError } from '../../shared/learn-v2-errors'
import { sha256LearnDigest, sha256LearnHex } from '../../shared/learn-v2-learner-brief'
import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx } from '../_generated/server'
import {
  buildConceptTargetKey,
  disputeConceptMappingInTx,
  inheritApprovedConceptMappingInTx,
  linkConceptObservationForOwnerInTx,
  resolveApprovedConceptMappingInTx,
  revokeConceptMappingInTx,
  type LinkConceptObservationResult,
} from './learnConceptIdentity'

const LIVE_MAPPING_STATES = new Set<LearnConceptMappingState>(['suggested', 'approved', 'disputed'])
const LIVE_MAPPING_STATE_LIST = ['suggested', 'approved', 'disputed'] as const
const INVALIDATION_QUERY_BATCH_SIZE = 32

export function isConceptIdentityLineageEnabled(): boolean {
  return HAS_PHASE_E_CAPABILITIES && LEARN_PHASE_E_CAPABILITIES.conceptIdentity
}

async function loadMappingsBySubjectKeyAndStatesInTx(
  ctx: MutationCtx,
  userId: string,
  subjectKey: string,
  states: readonly LearnConceptMappingState[],
): Promise<Doc<'learnConceptMappings'>[]> {
  const perStateLimit = LEARN_CONCEPT_IDENTITY_LIMITS.maxCapabilityLinksPerSubject + 1
  const results: Doc<'learnConceptMappings'>[] = []
  for (const state of states) {
    const rows = await ctx.db
      .query('learnConceptMappings')
      .withIndex('by_userId_and_subjectKey_and_state', q =>
        q.eq('userId', userId).eq('subjectKey', subjectKey).eq('state', state),
      )
      .take(perStateLimit)
    results.push(...rows)
  }
  return results
}

function canonicalValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalValue)
  if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>
    const sorted: Record<string, unknown> = {}
    for (const key of Object.keys(record).sort()) {
      if (record[key] !== undefined) {
        sorted[key] = canonicalValue(record[key])
      }
    }
    return sorted
  }
  return value
}

function canonicalAssessmentContract(
  contract: Doc<'learnObjectives'>['assessmentContract'],
): unknown {
  if (contract === undefined) return null
  if (typeof contract === 'string') return contract.trim()
  return canonicalValue(contract)
}

function objectiveRubricCriteria(
  contract: Doc<'learnObjectives'>['assessmentContract'],
): readonly { key: string }[] | null {
  if (!contract || typeof contract !== 'object') return null
  if (!('criteria' in contract) || !Array.isArray(contract.criteria)) return null
  return contract.criteria
}

function objectiveAssessmentContractVersion(
  contract: Doc<'learnObjectives'>['assessmentContract'],
): string | null {
  if (!contract || typeof contract !== 'object') return null
  if (!('version' in contract) || typeof contract.version !== 'string') return null
  return contract.version
}

export function computeObjectiveSubjectDigest(
  objective: Pick<
    Doc<'learnObjectives'>,
    'title' | 'capability' | 'depth' | 'assessmentContract'
  >,
): string {
  return sha256LearnDigest({
    policyVersion: LEARN_CONCEPT_MAPPING_POLICY_VERSION,
    title: objective.title.trim(),
    capability: objective.capability?.trim() ?? null,
    depth: objective.depth ?? 'unknown',
    assessmentContract: canonicalAssessmentContract(objective.assessmentContract),
  })
}

async function stampSourceAndExcerptDependenciesInTx(
  ctx: MutationCtx,
  userId: string,
  input: {
    conceptId: Id<'learnConcepts'>
    mappingId: Id<'learnConceptMappings'>
    observationLinkId?: Id<'learnConceptObservationLinks'>
    learningVoidId?: Id<'learningVoids'>
    pinnedRevision: number
    sourceSnapshotIds: readonly Id<'learnSourceSnapshots'>[]
    sourceExcerptIds: readonly Id<'learnSourceExcerpts'>[]
    now: number
  },
): Promise<void> {
  const snapshotVoidIds = new Map<string, Id<'learningVoids'>>()
  const resolvedVoidIds = new Map<string, Id<'learningVoids'>>()
  if (input.learningVoidId) {
    resolvedVoidIds.set(String(input.learningVoidId), input.learningVoidId)
  }

  const seenSnapshots = new Set<string>()
  for (const sourceSnapshotId of input.sourceSnapshotIds) {
    const key = String(sourceSnapshotId)
    if (seenSnapshots.has(key)) continue
    seenSnapshots.add(key)
    const snapshot = await ctx.db.get(sourceSnapshotId)
    if (!snapshot || snapshot.userId !== userId) continue
    snapshotVoidIds.set(String(snapshot._id), snapshot.learningVoidId)
    const effectiveVoidId = input.learningVoidId ?? snapshot.learningVoidId
    resolvedVoidIds.set(String(effectiveVoidId), effectiveVoidId)
    await ctx.db.insert('learnConceptDependencies', {
      userId,
      conceptId: input.conceptId,
      mappingId: input.mappingId,
      ...(input.observationLinkId ? { observationLinkId: input.observationLinkId } : {}),
      learningVoidId: effectiveVoidId,
      dependencyKind: 'source_snapshot',
      sourceSnapshotId: snapshot._id,
      pinnedRevision: input.pinnedRevision,
      createdAt: input.now,
    })
    if (snapshot.hasPhaseEDependencies !== true) {
      await ctx.db.patch(snapshot._id, { hasPhaseEDependencies: true })
    }
  }

  const seenExcerpts = new Set<string>()
  for (const sourceExcerptId of input.sourceExcerptIds) {
    const key = String(sourceExcerptId)
    if (seenExcerpts.has(key)) continue
    seenExcerpts.add(key)
    const excerpt = await ctx.db.get(sourceExcerptId)
    if (!excerpt || excerpt.userId !== userId) continue
    let effectiveVoidId = input.learningVoidId ?? snapshotVoidIds.get(String(excerpt.sourceSnapshotId))
    if (!effectiveVoidId) {
      const parentSnapshot = await ctx.db.get(excerpt.sourceSnapshotId)
      if (parentSnapshot && parentSnapshot.userId === userId) {
        snapshotVoidIds.set(String(parentSnapshot._id), parentSnapshot.learningVoidId)
        effectiveVoidId = parentSnapshot.learningVoidId
      }
    }
    if (effectiveVoidId) {
      resolvedVoidIds.set(String(effectiveVoidId), effectiveVoidId)
    }
    await ctx.db.insert('learnConceptDependencies', {
      userId,
      conceptId: input.conceptId,
      mappingId: input.mappingId,
      ...(input.observationLinkId ? { observationLinkId: input.observationLinkId } : {}),
      ...(effectiveVoidId ? { learningVoidId: effectiveVoidId } : {}),
      dependencyKind: 'source_excerpt',
      sourceExcerptId: excerpt._id,
      pinnedRevision: input.pinnedRevision,
      createdAt: input.now,
    })
    if (excerpt.hasPhaseEDependencies !== true) {
      await ctx.db.patch(excerpt._id, { hasPhaseEDependencies: true })
    }
  }

  for (const voidId of resolvedVoidIds.values()) {
    const voidRow = await ctx.db.get(voidId)
    if (voidRow && voidRow.userId === userId && voidRow.hasConceptRecords !== true) {
      await ctx.db.patch(voidRow._id, { hasConceptRecords: true })
    }
  }
}

export async function inheritConceptMappingsForClonedObjectiveInTx(
  ctx: MutationCtx,
  userId: string,
  input: {
    sourceObjective: Doc<'learnObjectives'>
    targetObjective: Doc<'learnObjectives'>
    targetBlueprintRecordRevision: number
    learningVoidId: Id<'learningVoids'>
    supportingSourceSnapshotIds?: readonly Id<'learnSourceSnapshots'>[]
    supportingSourceExcerptIds?: readonly Id<'learnSourceExcerpts'>[]
    now?: number
  },
): Promise<{
  readonly inheritedMappingIds: readonly Id<'learnConceptMappings'>[]
  readonly skippedCount: number
}> {
  if (!isConceptIdentityLineageEnabled()) {
    return { inheritedMappingIds: [], skippedCount: 0 }
  }

  const now = input.now ?? Date.now()
  const { sourceObjective, targetObjective } = input
  if (
    sourceObjective._id === targetObjective._id
    || targetObjective.sourceClonedFromObjectiveId !== sourceObjective._id
  ) {
    return { inheritedMappingIds: [], skippedCount: 0 }
  }

  const [canonicalApproved, objectiveApproved] = await Promise.all([
    loadMappingsBySubjectKeyAndStatesInTx(ctx, userId, `objective:${sourceObjective._id}`, ['approved']),
    ctx.db
      .query('learnConceptMappings')
      .withIndex('by_userId_and_objectiveId', q =>
        q.eq('userId', userId).eq('objectiveId', sourceObjective._id),
      )
      .filter(q =>
        q.and(
          q.eq(q.field('state'), 'approved'),
          q.eq(q.field('relation'), 'exact'),
          q.eq(q.field('subjectKind'), 'blueprint_objective'),
        ),
      )
      .take(LEARN_CONCEPT_IDENTITY_LIMITS.maxCapabilityLinksPerSubject * 4 + 1),
  ])

  const approvedExactById = new Map<string, Doc<'learnConceptMappings'>>()
  for (const mapping of [...canonicalApproved, ...objectiveApproved]) {
    if (
      mapping.userId === userId
      && mapping.state === 'approved'
      && mapping.relation === 'exact'
      && mapping.subjectKind === 'blueprint_objective'
      && mapping.objectiveId === sourceObjective._id
    ) {
      approvedExactById.set(String(mapping._id), mapping)
    }
  }
  const approvedExactMappings = [...approvedExactById.values()]

  if (approvedExactMappings.length === 0) {
    return { inheritedMappingIds: [], skippedCount: 0 }
  }

  const sourceDigest = computeObjectiveSubjectDigest(sourceObjective)
  const targetDigest = computeObjectiveSubjectDigest(targetObjective)
  const sourceDepth = sourceObjective.depth ?? 'unknown'
  const targetDepth = targetObjective.depth ?? 'unknown'

  // Any semantic, capability, depth, coverage, or assessment demand change prevents clone inheritance.
  if (
    sourceDepth !== targetDepth
    || (sourceObjective.coverage ?? null) !== (targetObjective.coverage ?? null)
    || sourceDigest !== targetDigest
  ) {
    return {
      inheritedMappingIds: [],
      skippedCount: approvedExactMappings.length,
    }
  }

  const targetCriteria = objectiveRubricCriteria(targetObjective.assessmentContract)
  const targetCriterionSet = targetCriteria ? new Set(targetCriteria.map(criterion => criterion.key)) : null
  const targetContractVersion = objectiveAssessmentContractVersion(targetObjective.assessmentContract)

  const inheritedMappingIds: Id<'learnConceptMappings'>[] = []
  const seenTargetKeys = new Set<string>()
  let skippedCount = 0

  for (const sourceMapping of approvedExactMappings) {
    if (inheritedMappingIds.length >= LEARN_CONCEPT_IDENTITY_LIMITS.maxCapabilityLinksPerSubject) {
      skippedCount++
      continue
    }

    const targetKey = buildConceptTargetKey(sourceMapping.conceptId, sourceMapping.capabilityId)
    if (seenTargetKeys.has(targetKey)) {
      skippedCount++
      continue
    }

    const concept = await ctx.db.get(sourceMapping.conceptId)
    if (!concept || concept.userId !== userId || concept.status !== 'active') {
      skippedCount++
      continue
    }

    const pinnedConceptRevision = await ctx.db
      .query('learnConceptRevisions')
      .withIndex('by_userId_and_conceptId_and_revision', q =>
        q.eq('userId', userId).eq('conceptId', concept._id).eq('revision', sourceMapping.conceptRevision),
      )
      .unique()
    if (!pinnedConceptRevision || pinnedConceptRevision.definitionDigest !== concept.definitionDigest) {
      skippedCount++
      continue
    }

    const capability = await ctx.db.get(sourceMapping.capabilityId)
    if (
      !capability
      || capability.userId !== userId
      || capability.conceptId !== concept._id
      || capability.demandDigest !== sourceMapping.capabilityDemandDigest
    ) {
      skippedCount++
      continue
    }

    if (capability.depth !== 'unknown' && capability.depth !== targetDepth) {
      skippedCount++
      continue
    }

    if (
      capability.assessmentContractVersion !== 'unknown'
      && targetContractVersion !== capability.assessmentContractVersion
    ) {
      skippedCount++
      continue
    }

    if (targetCriterionSet) {
      const missingCapabilityCriterion = capability.criterionKeys.some(key => !targetCriterionSet.has(key))
      const missingCoveredCriterion = sourceMapping.coveredCriterionKeys.some(key => !targetCriterionSet.has(key))
      if (missingCapabilityCriterion || missingCoveredCriterion) {
        skippedCount++
        continue
      }
    }

    seenTargetKeys.add(targetKey)
    const idempotencyKey = `clone:${sha256LearnHex(`${userId}:${sourceMapping._id}:${targetObjective._id}`).slice(0, 48)}`
    const receipt = await inheritApprovedConceptMappingInTx(ctx, userId, {
      sourceMappingId: sourceMapping._id,
      sourceObjectiveId: sourceObjective._id,
      targetObjectiveId: targetObjective._id,
      targetSubjectKey: `objective:${targetObjective._id}`,
      targetSubjectRevision: input.targetBlueprintRecordRevision,
      targetSubjectDigest: targetDigest,
      targetDemandDigest: capability.demandDigest,
      coveredCriterionKeys: sourceMapping.coveredCriterionKeys,
      idempotencyKey,
      now,
    })
    inheritedMappingIds.push(receipt.mappingId)

    if (
      !receipt.replayed
      && ((input.supportingSourceSnapshotIds?.length ?? 0) > 0 || (input.supportingSourceExcerptIds?.length ?? 0) > 0)
    ) {
      await stampSourceAndExcerptDependenciesInTx(ctx, userId, {
        conceptId: concept._id,
        mappingId: receipt.mappingId,
        learningVoidId: input.learningVoidId,
        pinnedRevision: receipt.mappingRevision,
        sourceSnapshotIds: input.supportingSourceSnapshotIds ?? [],
        sourceExcerptIds: input.supportingSourceExcerptIds ?? [],
        now,
      })
    }
  }

  return { inheritedMappingIds, skippedCount }
}

async function systemInvalidateConceptMappingInTx(
  ctx: MutationCtx,
  userId: string,
  mapping: Doc<'learnConceptMappings'>,
  reasonCode: string,
  now: number,
): Promise<boolean> {
  if (!LIVE_MAPPING_STATES.has(mapping.state)) return false

  const baseKey = sha256LearnHex(`${userId}:${reasonCode}:${mapping._id}:${mapping.mappingRevision}:${now}`).slice(0, 40)

  if (mapping.state === 'suggested') {
    const disputed = await disputeConceptMappingInTx(ctx, userId, {
      mappingId: mapping._id,
      expectedMappingRevision: mapping.mappingRevision,
      authority: 'system_invalidation',
      reasonCode,
      idempotencyKey: `sys-dispute:${baseKey}`,
      now,
    })
    await revokeConceptMappingInTx(ctx, userId, {
      mappingId: mapping._id,
      expectedMappingRevision: disputed.receipt.mappingRevision,
      authority: 'system_invalidation',
      reasonCode,
      idempotencyKey: `sys-revoke:${baseKey}`,
      now,
    })
    return true
  }

  await revokeConceptMappingInTx(ctx, userId, {
    mappingId: mapping._id,
    expectedMappingRevision: mapping.mappingRevision,
    authority: 'system_invalidation',
    reasonCode,
    idempotencyKey: `sys-revoke:${baseKey}`,
    now,
  })
  return true
}

/**
 * Validates bounded objective/criteria counts and invalidates any obsolete
 * pre-existing draft mappings attached to a Blueprint revision on commit.
 * Never auto-approves `'suggested'` concept mappings.
 */
export async function bindCommittedBlueprintConceptLineageInTx(
  ctx: MutationCtx,
  userId: string,
  input: {
    blueprintRevisionId: Id<'learnBlueprintRevisions'>
    committedObjectiveIds: readonly Id<'learnObjectives'>[]
    objectiveCount: number
    maxCriteriaCount: number
    now?: number
  },
): Promise<{ readonly invalidatedCount: number }> {
  if (!isConceptIdentityLineageEnabled()) {
    return { invalidatedCount: 0 }
  }

  const uniqueCommittedObjectiveIds = [...new Set(input.committedObjectiveIds)]
  if (
    input.objectiveCount > LEARN_CONCEPT_IDENTITY_LIMITS.maxObjectivesPerBlueprint
    || uniqueCommittedObjectiveIds.length > LEARN_CONCEPT_IDENTITY_LIMITS.maxObjectivesPerBlueprint
  ) {
    throw new LearnInputValidationError(
      `Blueprint revision exceeds hard bound of ${LEARN_CONCEPT_IDENTITY_LIMITS.maxObjectivesPerBlueprint} objectives`,
    )
  }
  if (input.maxCriteriaCount > LEARN_CONCEPT_IDENTITY_LIMITS.maxRubricCriteriaPerComponent) {
    throw new LearnInputValidationError(
      `Objective assessment contract exceeds hard bound of ${LEARN_CONCEPT_IDENTITY_LIMITS.maxRubricCriteriaPerComponent} rubric criteria`,
    )
  }

  const now = input.now ?? Date.now()
  let invalidatedCount = 0
  while (true) {
    const obsoleteBatch = await ctx.db
      .query('learnConceptMappings')
      .withIndex('by_userId_and_blueprintRevisionId', q =>
        q.eq('userId', userId).eq('blueprintRevisionId', input.blueprintRevisionId),
      )
      .filter((q) => {
        const isLive = q.or(
          q.eq(q.field('state'), 'suggested'),
          q.eq(q.field('state'), 'approved'),
          q.eq(q.field('state'), 'disputed'),
        )
        if (uniqueCommittedObjectiveIds.length === 0) return isLive
        return q.and(
          isLive,
          ...uniqueCommittedObjectiveIds.map(id => q.neq(q.field('objectiveId'), id)),
        )
      })
      .take(INVALIDATION_QUERY_BATCH_SIZE)

    if (obsoleteBatch.length === 0) break

    let invalidatedInPass = 0
    for (const mapping of obsoleteBatch) {
      if (await systemInvalidateConceptMappingInTx(ctx, userId, mapping, 'blueprint_commit_superseded', now)) {
        invalidatedCount++
        invalidatedInPass++
      }
    }
    if (invalidatedInPass === 0 || obsoleteBatch.length < INVALIDATION_QUERY_BATCH_SIZE) break
  }

  return { invalidatedCount }
}

/**
 * Invalidates all live draft concept bindings/mappings attached to a Blueprint
 * revision and its existing draft objectives before `clearMap` replaces them,
 * ensuring replaced draft objectives (including reused `stableKey`s with changed
 * depth) never silently inherit old Capability Contracts.
 */
export async function invalidateDraftBlueprintConceptMappingsInTx(
  ctx: MutationCtx,
  userId: string,
  input: {
    blueprintRevisionId: Id<'learnBlueprintRevisions'>
    reasonCode?: string
    now?: number
  },
): Promise<{ readonly invalidatedCount: number }> {
  if (!isConceptIdentityLineageEnabled()) {
    return { invalidatedCount: 0 }
  }

  const now = input.now ?? Date.now()
  const reasonCode = input.reasonCode ?? 'draft_map_replaced'

  const existingObjectives = await ctx.db
    .query('learnObjectives')
    .withIndex('by_userId_and_blueprintRevisionId_and_order', q =>
      q.eq('userId', userId).eq('blueprintRevisionId', input.blueprintRevisionId),
    )
    .take(LEARN_V2_BLUEPRINT_LIMITS.maximumObjectives + 1)

  let invalidatedCount = 0

  // Drain all live mappings indexed by blueprintRevisionId in bounded batches.
  while (true) {
    const liveBlueprintBatch = await ctx.db
      .query('learnConceptMappings')
      .withIndex('by_userId_and_blueprintRevisionId', q =>
        q.eq('userId', userId).eq('blueprintRevisionId', input.blueprintRevisionId),
      )
      .filter(q =>
        q.or(
          q.eq(q.field('state'), 'suggested'),
          q.eq(q.field('state'), 'approved'),
          q.eq(q.field('state'), 'disputed'),
        ),
      )
      .take(INVALIDATION_QUERY_BATCH_SIZE)

    if (liveBlueprintBatch.length === 0) break
    let invalidatedInPass = 0
    for (const mapping of liveBlueprintBatch) {
      if (await systemInvalidateConceptMappingInTx(ctx, userId, mapping, reasonCode, now)) {
        invalidatedCount++
        invalidatedInPass++
      }
    }
    if (invalidatedInPass === 0 || liveBlueprintBatch.length < INVALIDATION_QUERY_BATCH_SIZE) break
  }

  // Drain any remaining live mappings bound directly to each replaced draft objective.
  for (const objective of existingObjectives) {
    const canonicalLive = await loadMappingsBySubjectKeyAndStatesInTx(
      ctx,
      userId,
      `objective:${objective._id}`,
      LIVE_MAPPING_STATE_LIST,
    )
    for (const mapping of canonicalLive) {
      if (await systemInvalidateConceptMappingInTx(ctx, userId, mapping, reasonCode, now)) {
        invalidatedCount++
      }
    }

    while (true) {
      const liveObjectiveBatch = await ctx.db
        .query('learnConceptMappings')
        .withIndex('by_userId_and_objectiveId', q =>
          q.eq('userId', userId).eq('objectiveId', objective._id),
        )
        .filter(q =>
          q.or(
            q.eq(q.field('state'), 'suggested'),
            q.eq(q.field('state'), 'approved'),
            q.eq(q.field('state'), 'disputed'),
          ),
        )
        .take(INVALIDATION_QUERY_BATCH_SIZE)

      if (liveObjectiveBatch.length === 0) break
      let invalidatedInPass = 0
      for (const mapping of liveObjectiveBatch) {
        if (await systemInvalidateConceptMappingInTx(ctx, userId, mapping, reasonCode, now)) {
          invalidatedCount++
          invalidatedInPass++
        }
      }
      if (invalidatedInPass === 0 || liveObjectiveBatch.length < INVALIDATION_QUERY_BATCH_SIZE) break
    }
  }

  return { invalidatedCount }
}

type VerifiedCalibrationEvidencePin = {
  sourceSnapshotId: string
  sourceExcerptId: string
  locator: string
  revision: number
  recordRevision: number
  sourceRevision: string | null
  evidenceContentHash: string
}

/**
 * Links additive concept observations from a calibration attempt ONLY when
 * complete verified pins exist (verified `learnResponses` submission, verified
 * `assistanceSnapshot`, verified `learnAssessmentCases` novelty, verified T0
 * source snapshots/excerpts, and an active unambiguously resolved approved exact
 * capability mapping). Never trusts legacy hard-coded `usedHint: false` /
 * `usedReveal: false` fallback pins.
 */
export async function linkVerifiedCalibrationConceptObservationsInTx(
  ctx: MutationCtx,
  userId: string,
  input: {
    learningVoidId: Id<'learningVoids'>
    blueprintRevisionId: Id<'learnBlueprintRevisions'>
    objective: Doc<'learnObjectives'>
    attemptId: Id<'masteryAttempts'>
    serverScorePercent: number
    confidence: number
    scoringJob: Doc<'learnJobs'> | null
    sourceSnapshotIds: readonly Id<'learnSourceSnapshots'>[]
    contentRevisionPins: readonly VerifiedCalibrationEvidencePin[]
    now?: number
  },
): Promise<{
  readonly linkedObservationIds: readonly Id<'learnConceptObservationLinks'>[]
  readonly excludedReasonCode?: string
}> {
  if (!isConceptIdentityLineageEnabled()) {
    return { linkedObservationIds: [] }
  }

  const now = input.now ?? Date.now()
  const submissionId = input.scoringJob?.submissionId
  if (!submissionId) {
    // Legacy calibration jobs have no verified submission or assistance/novelty pins.
    return {
      linkedObservationIds: [],
      excludedReasonCode: 'unverified_legacy_calibration_pins',
    }
  }

  const submission = await ctx.db.get(submissionId)
  if (
    !submission
    || submission.userId !== userId
    || submission.scopeKind !== 'v2'
    || submission.learningVoidId !== input.learningVoidId
    || submission.blueprintRevisionId !== input.blueprintRevisionId
    || submission.objectiveId !== input.objective._id
    || submission.contextPins.kind !== 'calibration'
    || submission.evidenceStatus !== 'available'
    || submission.bodyAvailability !== 'available'
    || submission.invalidatedAt !== undefined
    || !('assessmentPins' in submission)
  ) {
    return {
      linkedObservationIds: [],
      excludedReasonCode: 'incomplete_calibration_submission_pins',
    }
  }

  const caseId = submission.assessmentPins.kind === 'measurement'
    ? submission.assessmentPins.itemPins.caseId
    : submission.assessmentPins.caseId
  const assessmentCase = await ctx.db.get(caseId)
  if (!assessmentCase || assessmentCase.userId !== userId) {
    return {
      linkedObservationIds: [],
      excludedReasonCode: 'case_novelty_unknown',
    }
  }

  // Assistance derived strictly from verified server assistanceSnapshot — never legacy booleans.
  const assistance = submission.assistanceSnapshot
  const unassisted: boolean | 'unknown' = (
    assistance.state === 'assisted'
    || assistance.substantiveHintUsedAt !== null
    || assistance.answerRevealedAt !== null
    || assistance.outsideHelp === 'reported'
  )
    ? false
    : (
        assistance.state === 'unassisted'
        && assistance.substantiveHintUsedAt === null
        && assistance.answerRevealedAt === null
        && assistance.outsideHelp === 'not_reported'
      )
        ? true
        : 'unknown'

  const caseClean: boolean | 'unknown' = assessmentCase.usageClass === 'unknown'
    ? 'unknown'
    : assistance.priorExposure === 'prospectively_unexposed'
      ? true
      : assistance.priorExposure === 'known'
        ? false
        : 'unknown'

  // Check optional scoring execution integrity if a scoring execution exists for this submission.
  const executions = await ctx.db
    .query('learnScoringExecutions')
    .withIndex('by_userId_and_submissionId', q =>
      q.eq('userId', userId).eq('submissionId', submission._id),
    )
    .order('desc')
    .take(2)
  const latestExecution = executions[0] ?? null
  const executionValid = latestExecution === null
    || (
      latestExecution.outcome === 'validated'
      && latestExecution.evidenceStatus === 'available'
      && latestExecution.invalidatedAt === undefined
    )

  const serverScoredValid = submission.validitySnapshot.status === 'valid'
    && submission.validitySnapshot.masteryEligible === true
    && submission.validitySnapshot.exclusionReasons.length === 0
    && submission.currentEligibility === 'eligible'
    && executionValid

  // Verify T0 backing on every pinned source snapshot & excerpt.
  const verifiedSourceSnapshotIds: Id<'learnSourceSnapshots'>[] = []
  const verifiedSourceExcerptIds: Id<'learnSourceExcerpts'>[] = []
  let t0Backed = input.objective.coverage !== 'gap'
    && input.sourceSnapshotIds.length > 0
    && input.contentRevisionPins.length === input.sourceSnapshotIds.length

  if (t0Backed) {
    for (let index = 0; index < input.sourceSnapshotIds.length; index++) {
      const snapshotId = input.sourceSnapshotIds[index]!
      const pin = input.contentRevisionPins[index]!
      const snapshot = await ctx.db.get(snapshotId)
      const normalizedExcerptId = ctx.db.normalizeId('learnSourceExcerpts', pin.sourceExcerptId)
      const excerpt = normalizedExcerptId ? await ctx.db.get(normalizedExcerptId) : null
      if (
        !snapshot
        || snapshot.userId !== userId
        || snapshot.blueprintRevisionId !== input.blueprintRevisionId
        || (snapshot.effectiveStatus ?? snapshot.status) !== 'user_accepted'
        || snapshot.evidencePurgedAt !== undefined
        || snapshot.conflictStatus !== 'clear'
        || snapshot.rightsStatus === 'prohibited'
        || !excerpt
        || excerpt.userId !== userId
        || excerpt.sourceSnapshotId !== snapshot._id
        || excerpt.evidencePurgedAt !== undefined
        || excerpt.rightsStatus === 'prohibited'
      ) {
        t0Backed = false
        break
      }
      verifiedSourceSnapshotIds.push(snapshot._id)
      verifiedSourceExcerptIds.push(excerpt._id)
    }
  }

  const criteria = objectiveRubricCriteria(input.objective.assessmentContract)
  const componentRosterSize = criteria?.length ?? 0
  if (
    componentRosterSize < 1
    || componentRosterSize > LEARN_CONCEPT_IDENTITY_LIMITS.maxRubricCriteriaPerComponent
  ) {
    return {
      linkedObservationIds: [],
      excludedReasonCode: 'incomplete_rubric_pins',
    }
  }

  // Locate active approved exact blueprint_objective mappings without truncation behind terminal rows.
  const [canonicalApproved, objectiveApproved] = await Promise.all([
    loadMappingsBySubjectKeyAndStatesInTx(ctx, userId, `objective:${input.objective._id}`, ['approved']),
    ctx.db
      .query('learnConceptMappings')
      .withIndex('by_userId_and_objectiveId', q =>
        q.eq('userId', userId).eq('objectiveId', input.objective._id),
      )
      .filter(q =>
        q.and(
          q.eq(q.field('state'), 'approved'),
          q.eq(q.field('relation'), 'exact'),
          q.eq(q.field('subjectKind'), 'blueprint_objective'),
        ),
      )
      .take(LEARN_CONCEPT_IDENTITY_LIMITS.maxCapabilityLinksPerSubject * 4 + 1),
  ])

  const approvedExactSubjectKeys = new Set<string>()
  for (const mapping of [...canonicalApproved, ...objectiveApproved]) {
    if (
      mapping.userId === userId
      && mapping.state === 'approved'
      && mapping.relation === 'exact'
      && mapping.subjectKind === 'blueprint_objective'
      && mapping.objectiveId === input.objective._id
    ) {
      approvedExactSubjectKeys.add(mapping.subjectKey)
    }
  }

  if (approvedExactSubjectKeys.size === 0) {
    return {
      linkedObservationIds: [],
      excludedReasonCode: 'no_approved_exact_mapping',
    }
  }

  const objectiveDepth = input.objective.depth ?? 'unknown'
  const linkedObservationIds: Id<'learnConceptObservationLinks'>[] = []
  let submissionStamped = submission.hasPhaseEDependencies === true
  let lastExcludedReason: string | undefined

  for (const subjectKey of approvedExactSubjectKeys) {
    const resolution = await resolveApprovedConceptMappingInTx(ctx, userId, { subjectKey })
    if (resolution.status !== 'resolved') {
      lastExcludedReason = resolution.status === 'ambiguous' ? 'mapping_ambiguous' : 'mapping_unmapped'
      continue
    }

    const { mapping, capability } = resolution
    if (mapping.objectiveId !== input.objective._id) continue

    const depthCompatible = capability.depth === 'unknown' || capability.depth === objectiveDepth
    const completePins = depthCompatible
      && t0Backed
      && unassisted !== 'unknown'
      && caseClean !== 'unknown'
      && serverScoredValid

    const linkResult = await linkConceptObservationForOwnerInTx(ctx, userId, {
      mappingId: mapping._id,
      expectedMappingRevision: mapping.mappingRevision,
      useKind: 'knowledge',
      submissionId: submission._id,
      ...(latestExecution ? { scoringExecutionId: latestExecution._id } : {}),
      attemptId: input.attemptId,
      caseId: assessmentCase._id,
      learningVoidId: input.learningVoidId,
      blueprintRevisionId: input.blueprintRevisionId,
      objectiveId: input.objective._id,
      componentKey: `calibration:objective:${input.objective._id}`,
      componentRosterSize,
      passed: input.serverScorePercent >= 80,
      usedSubstantiveHelp: unassisted === true ? false : unassisted === false ? true : 'unknown',
      confidenceRating: input.confidence,
      heldOutMeasurement: false,
      acceptedAt: submission.acceptedAt,
      availableAt: now,
      assessedCapability: true,
      t0Backed,
      unassisted,
      serverScoredValid,
      completePins,
      caseClean,
      now,
    })

    if (linkResult.status === 'admitted') {
      linkedObservationIds.push(linkResult.observationLinkId)
      if (!submissionStamped) {
        await ctx.db.patch(submission._id, { hasPhaseEDependencies: true })
        submissionStamped = true
      }
      await stampSourceAndExcerptDependenciesInTx(ctx, userId, {
        conceptId: mapping.conceptId,
        mappingId: mapping._id,
        observationLinkId: linkResult.observationLinkId,
        learningVoidId: input.learningVoidId,
        pinnedRevision: mapping.mappingRevision,
        sourceSnapshotIds: verifiedSourceSnapshotIds,
        sourceExcerptIds: verifiedSourceExcerptIds,
        now,
      })
    } else if (linkResult.status === 'deduplicated') {
      linkedObservationIds.push(linkResult.observationLinkId)
    } else {
      lastExcludedReason = linkResult.reasonCode
    }
  }

  return {
    linkedObservationIds,
    ...(linkedObservationIds.length === 0 && lastExcludedReason ? { excludedReasonCode: lastExcludedReason } : {}),
  }
}

export type ContributionConceptProvenance = Readonly<{
  canonicalSourceKey: string
  subjectKind: 'cross_feature_contribution'
  assessedKnowledgeAuthority: false
}>

export function buildContributionConceptProvenance(
  feature: string,
  sourceId: string,
): ContributionConceptProvenance {
  return {
    canonicalSourceKey: `${feature}:${sourceId}`,
    subjectKind: 'cross_feature_contribution',
    assessedKnowledgeAuthority: false,
  }
}

/**
 * Ensures recorded Adaptive contributions remain strictly non-factual
 * `cross_feature_contribution` context links (never emitting assessed Knowledge
 * observations).
 */
export async function syncRecordedContributionConceptLineageInTx(
  ctx: MutationCtx,
  userId: string,
  input: {
    contributionId: Id<'learningThreadContributions'>
    threadId: Id<'learningThreads'>
    learningVoidId?: Id<'learningVoids'>
    evidenceSnapshotId?: Id<'learnSourceSnapshots'>
    now?: number
  },
): Promise<{ readonly attachedDependencies: number }> {
  if (!isConceptIdentityLineageEnabled()) {
    return { attachedDependencies: 0 }
  }
  if (!input.evidenceSnapshotId) {
    return { attachedDependencies: 0 }
  }

  const now = input.now ?? Date.now()
  const mappings = await loadMappingsBySubjectKeyAndStatesInTx(
    ctx,
    userId,
    `contribution:${input.contributionId}`,
    LIVE_MAPPING_STATE_LIST,
  )

  const liveContributionMappings = mappings.filter(
    mapping =>
      mapping.contributionId === input.contributionId
      && mapping.subjectKind === 'cross_feature_contribution'
      && LIVE_MAPPING_STATES.has(mapping.state),
  )
  if (liveContributionMappings.length === 0) {
    return { attachedDependencies: 0 }
  }

  const excerpt = await ctx.db
    .query('learnSourceExcerpts')
    .withIndex('by_userId_and_sourceSnapshotId_and_evidencePurgedAt', q =>
      q.eq('userId', userId).eq('sourceSnapshotId', input.evidenceSnapshotId!).eq('evidencePurgedAt', undefined),
    )
    .first()

  let attachedDependencies = 0
  for (const mapping of liveContributionMappings) {
    await stampSourceAndExcerptDependenciesInTx(ctx, userId, {
      conceptId: mapping.conceptId,
      mappingId: mapping._id,
      learningVoidId: input.learningVoidId ?? mapping.learningVoidId,
      pinnedRevision: mapping.mappingRevision,
      sourceSnapshotIds: [input.evidenceSnapshotId],
      sourceExcerptIds: excerpt ? [excerpt._id] : [],
      now,
    })
    attachedDependencies++
  }

  return { attachedDependencies }
}

/**
 * Verifies converted contribution activities keep concept tags strictly as
 * non-factual `cross_feature_contribution` context links and never emit
 * assessed Knowledge observations.
 */
export async function syncConvertedContributionConceptLineageInTx(
  ctx: MutationCtx,
  userId: string,
  input: {
    contribution: Doc<'learningThreadContributions'>
    thread: Doc<'learningThreads'>
    now?: number
  },
): Promise<{
  readonly contextMappingCount: number
  readonly knowledgeObservationCount: 0
}> {
  if (!isConceptIdentityLineageEnabled()) {
    return { contextMappingCount: 0, knowledgeObservationCount: 0 }
  }

  const now = input.now ?? Date.now()
  const [subjectMappings, threadMappings] = await Promise.all([
    loadMappingsBySubjectKeyAndStatesInTx(
      ctx,
      userId,
      `contribution:${input.contribution._id}`,
      LIVE_MAPPING_STATE_LIST,
    ),
    ctx.db
      .query('learnConceptMappings')
      .withIndex('by_userId_and_threadId', q =>
        q.eq('userId', userId).eq('threadId', input.thread._id),
      )
      .filter(q =>
        q.and(
          q.eq(q.field('contributionId'), input.contribution._id),
          q.eq(q.field('subjectKind'), 'cross_feature_contribution'),
          q.or(
            q.eq(q.field('state'), 'suggested'),
            q.eq(q.field('state'), 'approved'),
            q.eq(q.field('state'), 'disputed'),
          ),
        ),
      )
      .take(LEARN_CONCEPT_IDENTITY_LIMITS.maxCapabilityLinksPerSubject * 4 + 1),
  ])

  const uniqueMappings = new Map<string, Doc<'learnConceptMappings'>>()
  for (const mapping of [...subjectMappings, ...threadMappings]) {
    if (
      mapping.contributionId === input.contribution._id
      && mapping.subjectKind === 'cross_feature_contribution'
      && LIVE_MAPPING_STATES.has(mapping.state)
    ) {
      uniqueMappings.set(String(mapping._id), mapping)
    }
  }
  const contributionMappings = [...uniqueMappings.values()]

  if (contributionMappings.length > 0 && input.contribution.evidenceSnapshotId) {
    const excerpt = await ctx.db
      .query('learnSourceExcerpts')
      .withIndex('by_userId_and_sourceSnapshotId_and_evidencePurgedAt', q =>
        q.eq('userId', userId)
          .eq('sourceSnapshotId', input.contribution.evidenceSnapshotId!)
          .eq('evidencePurgedAt', undefined),
      )
      .first()

    for (const mapping of contributionMappings) {
      await stampSourceAndExcerptDependenciesInTx(ctx, userId, {
        conceptId: mapping.conceptId,
        mappingId: mapping._id,
        learningVoidId: input.thread.learningVoidId ?? mapping.learningVoidId,
        pinnedRevision: mapping.mappingRevision,
        sourceSnapshotIds: [input.contribution.evidenceSnapshotId],
        sourceExcerptIds: excerpt ? [excerpt._id] : [],
        now,
      })
    }
  }

  return {
    contextMappingCount: contributionMappings.length,
    knowledgeObservationCount: 0,
  }
}

export type LinkCanonicalAssessedResultForContributionInput = {
  contributionId: Id<'learningThreadContributions'>
  mappingId: Id<'learnConceptMappings'>
  submissionId: Id<'learnResponses'>
  scoringExecutionId?: Id<'learnScoringExecutions'>
  attemptId?: Id<'masteryAttempts'>
  caseId?: Id<'learnAssessmentCases'>
  componentKey: string
  componentRosterSize: number
  useKind: 'knowledge' | 'support_only'
  passed?: boolean
  usedSubstantiveHelp?: boolean | 'unknown'
  confidenceRating?: number
  misconceptionTags?: readonly string[]
  heldOutMeasurement: boolean
  acceptedAt: number
  availableAt: number
  assessedCapability: boolean
  t0Backed: boolean
  unassisted: boolean | 'unknown'
  serverScoredValid: boolean
  completePins: boolean
  caseClean: boolean | 'unknown'
  sourceSnapshotIds?: readonly Id<'learnSourceSnapshots'>[]
  sourceExcerptIds?: readonly Id<'learnSourceExcerpts'>[]
  now?: number
}

/**
 * Links an assessed canonical result referenced across Adaptive contributions
 * and threads while enforcing:
 * 1. `cross_feature_contribution` tags NEVER produce assessed Knowledge observations.
 * 2. Mapping, concept/capability demand, and qualification eligibility are verified
 *    BEFORE canonical deduplication so disqualified/revoked/disputed calls always
 *    return `excluded`.
 * 3. Repeated eligible imports of one canonical `(submissionId, componentKey, targetKey, useKind)`
 *    across multiple contributions or threads deduplicate to **exactly one**
 *    `learnConceptObservationLinks` row.
 * 4. Admitted links stamp `hasPhaseEDependencies: true` on `learnResponses` and
 *    any linked `learnSourceSnapshots` / `learnSourceExcerpts` (including the live
 *    excerpt of `contribution.evidenceSnapshotId`).
 */
export async function linkCanonicalAssessedResultForContributionInTx(
  ctx: MutationCtx,
  userId: string,
  input: LinkCanonicalAssessedResultForContributionInput,
): Promise<LinkConceptObservationResult> {
  if (!isConceptIdentityLineageEnabled()) {
    return {
      status: 'excluded',
      reasonCode: 'concept_identity_disabled',
      observationLinkId: null,
      created: false,
    }
  }

  const now = input.now ?? Date.now()
  const contribution = await ctx.db.get(input.contributionId)
  if (!contribution || contribution.userId !== userId) {
    throw new LearnAccessError('Thread contribution not found for authenticated owner')
  }
  if (contribution.sourceStatus !== 'available') {
    return {
      status: 'excluded',
      reasonCode: 'contribution_source_unavailable',
      observationLinkId: null,
      created: false,
    }
  }

  const mapping = await ctx.db.get(input.mappingId)
  if (!mapping || mapping.userId !== userId) {
    throw new LearnAccessError('Concept mapping not found for authenticated owner')
  }

  const submission = await ctx.db.get(input.submissionId)
  if (!submission || submission.userId !== userId) {
    throw new LearnAccessError('Response submission not found for authenticated owner')
  }
  if (
    submission.evidenceStatus !== 'available'
    || submission.bodyAvailability !== 'available'
    || submission.invalidatedAt !== undefined
  ) {
    return {
      status: 'excluded',
      reasonCode: 'submission_evidence_unavailable',
      observationLinkId: null,
      created: false,
    }
  }

  const concept = await ctx.db.get(mapping.conceptId)
  if (!concept || concept.userId !== userId) {
    throw new LearnAccessError('Concept not found for authenticated owner')
  }
  const capability = await ctx.db.get(mapping.capabilityId)
  if (!capability || capability.userId !== userId || capability.conceptId !== concept._id) {
    throw new LearnAccessError('Capability contract not found for authenticated owner and concept')
  }

  if (concept.status !== 'active') {
    return {
      status: 'excluded',
      reasonCode: 'concept_not_active',
      observationLinkId: null,
      created: false,
    }
  }
  if (capability.demandDigest !== mapping.capabilityDemandDigest) {
    return {
      status: 'excluded',
      reasonCode: 'capability_demand_mismatch',
      observationLinkId: null,
      created: false,
    }
  }

  // Validate mapping state, relation, and qualification pins BEFORE deduplicating so
  // disqualified, revoked, disputed, suggested, or non-exact calls always exclude.
  if (input.useKind === 'knowledge') {
    const qualification = qualifiesConceptObservation({
      mappingState: mapping.state,
      mappingRelation: mapping.relation,
      subjectKind: mapping.subjectKind,
      assessedCapability: input.assessedCapability,
      t0Backed: input.t0Backed,
      unassisted: input.unassisted,
      serverScoredValid: input.serverScoredValid,
      completePins: input.completePins,
      caseClean: input.caseClean,
      disputed: mapping.state === 'disputed',
      revoked: mapping.state === 'revoked',
      factualContributionOnly: false,
      compoundTotalOnly: false,
    })
    if (!qualification.eligible) {
      return {
        status: 'excluded',
        reasonCode: qualification.reasonCode,
        observationLinkId: null,
        created: false,
      }
    }
    if (typeof input.passed !== 'boolean') {
      return {
        status: 'excluded',
        reasonCode: 'missing_pass_fail_outcome',
        observationLinkId: null,
        created: false,
      }
    }
  } else if (mapping.state !== 'approved') {
    return {
      status: 'excluded',
      reasonCode: mapping.state === 'revoked'
        ? 'mapping_revoked'
        : mapping.state === 'disputed'
          ? 'mapping_disputed'
          : 'mapping_not_approved',
      observationLinkId: null,
      created: false,
    }
  }

  if (mapping.subjectKind === 'assessed_response_component' && mapping.submissionId !== submission._id) {
    throw new LearnInputValidationError('Submission does not match assessed_response_component mapping submissionId')
  }
  if (submission.scopeKind === 'v2') {
    if (mapping.learningVoidId && mapping.learningVoidId !== submission.learningVoidId) {
      throw new LearnInputValidationError('Mapping learningVoidId does not match submission learningVoidId')
    }
  } else {
    if (mapping.threadId && mapping.threadId !== submission.threadId) {
      throw new LearnInputValidationError('Mapping threadId does not match submission threadId')
    }
    const submissionThread = await ctx.db.get(submission.threadId)
    if (!submissionThread || submissionThread.userId !== userId) {
      throw new LearnAccessError('Submission learning thread not found for authenticated owner')
    }
    if (
      submissionThread.learningVoidId
      && mapping.learningVoidId
      && mapping.learningVoidId !== submissionThread.learningVoidId
    ) {
      throw new LearnInputValidationError('Mapping learningVoidId does not match submission thread learningVoidId')
    }
  }

  const normalizedComponentKey = input.componentKey.trim().replace(/\s+/gu, ' ')
  const targetKey = buildConceptTargetKey(mapping.conceptId, mapping.capabilityId)

  // Canonical deduplication across multiple contributions and threads by
  // `(userId, submissionId, componentKey, targetKey, useKind)`.
  const existingCanonical = await ctx.db
    .query('learnConceptObservationLinks')
    .withIndex('by_userId_and_submissionId_and_componentKey', q =>
      q.eq('userId', userId).eq('submissionId', submission._id).eq('componentKey', normalizedComponentKey),
    )
    .filter(q =>
      q.and(
        q.eq(q.field('status'), 'admitted'),
        q.eq(q.field('targetKey'), targetKey),
        q.eq(q.field('useKind'), input.useKind),
      ),
    )
    .first()

  if (existingCanonical) {
    return {
      status: 'deduplicated',
      reasonCode: 'canonical_observation_exists',
      observationLinkId: existingCanonical._id,
      targetKey: existingCanonical.targetKey,
      created: false,
    }
  }

  const canonicalVoidId = submission.scopeKind === 'v2' ? submission.learningVoidId : undefined
  const canonicalBlueprintId = submission.scopeKind === 'v2' ? submission.blueprintRevisionId : undefined
  const canonicalObjectiveId = submission.scopeKind === 'v2' ? submission.objectiveId : undefined
  const canonicalThreadId = submission.scopeKind === 'standalone' ? submission.threadId : undefined

  const result = await linkConceptObservationForOwnerInTx(ctx, userId, {
    mappingId: mapping._id,
    expectedMappingRevision: mapping.mappingRevision,
    useKind: input.useKind,
    submissionId: submission._id,
    ...(input.scoringExecutionId ? { scoringExecutionId: input.scoringExecutionId } : {}),
    ...(input.attemptId ? { attemptId: input.attemptId } : {}),
    ...(input.caseId ? { caseId: input.caseId } : {}),
    ...(canonicalVoidId ? { learningVoidId: canonicalVoidId } : {}),
    ...(canonicalBlueprintId ? { blueprintRevisionId: canonicalBlueprintId } : {}),
    ...(canonicalObjectiveId ? { objectiveId: canonicalObjectiveId } : {}),
    ...(canonicalThreadId ? { threadId: canonicalThreadId } : {}),
    componentKey: normalizedComponentKey,
    componentRosterSize: input.componentRosterSize,
    ...(input.passed !== undefined ? { passed: input.passed } : {}),
    ...(input.usedSubstantiveHelp !== undefined ? { usedSubstantiveHelp: input.usedSubstantiveHelp } : {}),
    ...(input.confidenceRating !== undefined ? { confidenceRating: input.confidenceRating } : {}),
    ...(input.misconceptionTags !== undefined ? { misconceptionTags: input.misconceptionTags } : {}),
    heldOutMeasurement: input.heldOutMeasurement,
    acceptedAt: input.acceptedAt,
    availableAt: input.availableAt,
    assessedCapability: input.assessedCapability,
    t0Backed: input.t0Backed,
    unassisted: input.unassisted,
    serverScoredValid: input.serverScoredValid,
    completePins: input.completePins,
    caseClean: input.caseClean,
    now,
  })

  if (result.status === 'admitted') {
    if (submission.hasPhaseEDependencies !== true) {
      await ctx.db.patch(submission._id, { hasPhaseEDependencies: true })
    }
    const snapshotIds: Id<'learnSourceSnapshots'>[] = [...(input.sourceSnapshotIds ?? [])]
    const excerptIds: Id<'learnSourceExcerpts'>[] = [...(input.sourceExcerptIds ?? [])]
    if (contribution.evidenceSnapshotId) {
      snapshotIds.push(contribution.evidenceSnapshotId)
      const contributionExcerpt = await ctx.db
        .query('learnSourceExcerpts')
        .withIndex('by_userId_and_sourceSnapshotId_and_evidencePurgedAt', q =>
          q.eq('userId', userId)
            .eq('sourceSnapshotId', contribution.evidenceSnapshotId!)
            .eq('evidencePurgedAt', undefined),
        )
        .first()
      if (contributionExcerpt) {
        excerptIds.push(contributionExcerpt._id)
      }
    }
    if (snapshotIds.length > 0 || excerptIds.length > 0) {
      await stampSourceAndExcerptDependenciesInTx(ctx, userId, {
        conceptId: mapping.conceptId,
        mappingId: mapping._id,
        observationLinkId: result.observationLinkId,
        learningVoidId: canonicalVoidId ?? mapping.learningVoidId,
        pinnedRevision: mapping.mappingRevision,
        sourceSnapshotIds: snapshotIds,
        sourceExcerptIds: excerptIds,
        now,
      })
    }
  }

  return result
}
