import {
  HAS_PHASE_E_CAPABILITIES,
  LEARN_PHASE_E_CAPABILITIES,
} from '../../shared/learn-phase-e-capabilities'
import {
  LEARN_CONCEPT_IDENTITY_LIMITS,
  LEARN_CONCEPT_MAPPING_POLICY_VERSION,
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

const LIVE_MAPPING_STATES = new Set(['suggested', 'approved', 'disputed'])

export function isConceptIdentityLineageEnabled(): boolean {
  return HAS_PHASE_E_CAPABILITIES && LEARN_PHASE_E_CAPABILITIES.conceptIdentity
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
  const seenSnapshots = new Set<string>()
  for (const sourceSnapshotId of input.sourceSnapshotIds) {
    const key = String(sourceSnapshotId)
    if (seenSnapshots.has(key)) continue
    seenSnapshots.add(key)
    const snapshot = await ctx.db.get(sourceSnapshotId)
    if (!snapshot || snapshot.userId !== userId) continue
    await ctx.db.insert('learnConceptDependencies', {
      userId,
      conceptId: input.conceptId,
      mappingId: input.mappingId,
      ...(input.observationLinkId ? { observationLinkId: input.observationLinkId } : {}),
      ...(input.learningVoidId ?? snapshot.learningVoidId
        ? { learningVoidId: input.learningVoidId ?? snapshot.learningVoidId }
        : {}),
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
    await ctx.db.insert('learnConceptDependencies', {
      userId,
      conceptId: input.conceptId,
      mappingId: input.mappingId,
      ...(input.observationLinkId ? { observationLinkId: input.observationLinkId } : {}),
      ...(input.learningVoidId ? { learningVoidId: input.learningVoidId } : {}),
      dependencyKind: 'source_excerpt',
      sourceExcerptId: excerpt._id,
      pinnedRevision: input.pinnedRevision,
      createdAt: input.now,
    })
    if (excerpt.hasPhaseEDependencies !== true) {
      await ctx.db.patch(excerpt._id, { hasPhaseEDependencies: true })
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

  const sourceMappings = await ctx.db
    .query('learnConceptMappings')
    .withIndex('by_userId_and_objectiveId', q =>
      q.eq('userId', userId).eq('objectiveId', sourceObjective._id),
    )
    .take(LEARN_CONCEPT_IDENTITY_LIMITS.maxCapabilityLinksPerSubject * 4 + 1)

  const approvedExactMappings = sourceMappings.filter(
    mapping =>
      mapping.userId === userId
      && mapping.state === 'approved'
      && mapping.relation === 'exact'
      && mapping.subjectKind === 'blueprint_objective'
      && mapping.objectiveId === sourceObjective._id,
  )

  if (approvedExactMappings.length === 0) {
    return { inheritedMappingIds: [], skippedCount: 0 }
  }

  const sourceDigest = computeObjectiveSubjectDigest(sourceObjective)
  const targetDigest = computeObjectiveSubjectDigest(targetObjective)
  const sourceDepth = sourceObjective.depth ?? 'unknown'
  const targetDepth = targetObjective.depth ?? 'unknown'

  // Any semantic, capability, depth, or assessment demand change prevents clone inheritance.
  if (sourceDepth !== targetDepth || sourceDigest !== targetDigest) {
    return {
      inheritedMappingIds: [],
      skippedCount: approvedExactMappings.length,
    }
  }

  const targetCriteria = objectiveRubricCriteria(targetObjective.assessmentContract)
  const targetCriterionSet = targetCriteria ? new Set(targetCriteria.map(criterion => criterion.key)) : null
  const targetContractVersion = objectiveAssessmentContractVersion(targetObjective.assessmentContract)

  const inheritedMappingIds: Id<'learnConceptMappings'>[] = []
  let skippedCount = 0

  for (const sourceMapping of approvedExactMappings) {
    if (inheritedMappingIds.length >= LEARN_CONCEPT_IDENTITY_LIMITS.maxCapabilityLinksPerSubject) {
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

  if (input.objectiveCount > LEARN_CONCEPT_IDENTITY_LIMITS.maxObjectivesPerBlueprint) {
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
  const committedSet = new Set(input.committedObjectiveIds.map(String))
  const bound = LEARN_CONCEPT_IDENTITY_LIMITS.maxObjectivesPerBlueprint
    * LEARN_CONCEPT_IDENTITY_LIMITS.maxCapabilityLinksPerSubject
    + 1

  const existingMappings = await ctx.db
    .query('learnConceptMappings')
    .withIndex('by_userId_and_blueprintRevisionId', q =>
      q.eq('userId', userId).eq('blueprintRevisionId', input.blueprintRevisionId),
    )
    .take(bound)

  let invalidatedCount = 0
  for (const mapping of existingMappings) {
    if (!LIVE_MAPPING_STATES.has(mapping.state)) continue
    if (mapping.objectiveId && committedSet.has(String(mapping.objectiveId))) continue
    if (await systemInvalidateConceptMappingInTx(ctx, userId, mapping, 'blueprint_commit_superseded', now)) {
      invalidatedCount++
    }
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

  const liveMappingsById = new Map<string, Doc<'learnConceptMappings'>>()

  const blueprintBound = LEARN_CONCEPT_IDENTITY_LIMITS.maxObjectivesPerBlueprint
    * LEARN_CONCEPT_IDENTITY_LIMITS.maxCapabilityLinksPerSubject
    + 1
  const blueprintMappings = await ctx.db
    .query('learnConceptMappings')
    .withIndex('by_userId_and_blueprintRevisionId', q =>
      q.eq('userId', userId).eq('blueprintRevisionId', input.blueprintRevisionId),
    )
    .take(blueprintBound)

  for (const mapping of blueprintMappings) {
    if (LIVE_MAPPING_STATES.has(mapping.state)) {
      liveMappingsById.set(String(mapping._id), mapping)
    }
  }

  for (const objective of existingObjectives) {
    const objectiveMappings = await ctx.db
      .query('learnConceptMappings')
      .withIndex('by_userId_and_objectiveId', q =>
        q.eq('userId', userId).eq('objectiveId', objective._id),
      )
      .take(LEARN_CONCEPT_IDENTITY_LIMITS.maxCapabilityLinksPerSubject * 4 + 1)
    for (const mapping of objectiveMappings) {
      if (LIVE_MAPPING_STATES.has(mapping.state)) {
        liveMappingsById.set(String(mapping._id), mapping)
      }
    }
  }

  let invalidatedCount = 0
  for (const mapping of liveMappingsById.values()) {
    if (await systemInvalidateConceptMappingInTx(ctx, userId, mapping, reasonCode, now)) {
      invalidatedCount++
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

  // Locate active approved exact blueprint_objective mappings for this objective.
  const candidateMappings = await ctx.db
    .query('learnConceptMappings')
    .withIndex('by_userId_and_objectiveId', q =>
      q.eq('userId', userId).eq('objectiveId', input.objective._id),
    )
    .take(LEARN_CONCEPT_IDENTITY_LIMITS.maxCapabilityLinksPerSubject * 4 + 1)

  const approvedExactSubjectKeys = new Set<string>()
  for (const mapping of candidateMappings) {
    if (
      mapping.userId === userId
      && mapping.state === 'approved'
      && mapping.relation === 'exact'
      && mapping.subjectKind === 'blueprint_objective'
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
      if (submission.hasPhaseEDependencies !== true) {
        await ctx.db.patch(submission._id, { hasPhaseEDependencies: true })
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
  const mappings = await ctx.db
    .query('learnConceptMappings')
    .withIndex('by_userId_and_subjectKey', q =>
      q.eq('userId', userId).eq('subjectKey', `contribution:${input.contributionId}`),
    )
    .take(LEARN_CONCEPT_IDENTITY_LIMITS.maxCapabilityLinksPerSubject + 1)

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
    ctx.db
      .query('learnConceptMappings')
      .withIndex('by_userId_and_subjectKey', q =>
        q.eq('userId', userId).eq('subjectKey', `contribution:${input.contribution._id}`),
      )
      .take(LEARN_CONCEPT_IDENTITY_LIMITS.maxCapabilityLinksPerSubject + 1),
    ctx.db
      .query('learnConceptMappings')
      .withIndex('by_userId_and_threadId', q =>
        q.eq('userId', userId).eq('threadId', input.thread._id),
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
 * 2. Repeated imports of one canonical `(submissionId, componentKey, targetKey, useKind)`
 *    across multiple contributions or threads deduplicate to **exactly one**
 *    `learnConceptObservationLinks` row.
 * 3. Admitted links stamp `hasPhaseEDependencies: true` on `learnResponses` and
 *    any linked `learnSourceSnapshots` / `learnSourceExcerpts`.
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
  if (mapping.subjectKind === 'cross_feature_contribution' && input.useKind === 'knowledge') {
    return {
      status: 'excluded',
      reasonCode: 'contribution_context_only',
      observationLinkId: null,
      created: false,
    }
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

  const normalizedComponentKey = input.componentKey.trim().replace(/\s+/gu, ' ')
  const targetKey = buildConceptTargetKey(mapping.conceptId, mapping.capabilityId)

  // Canonical deduplication across multiple contributions and threads by
  // `(userId, submissionId, componentKey, targetKey, useKind)`.
  const existingLinks = await ctx.db
    .query('learnConceptObservationLinks')
    .withIndex('by_userId_and_submissionId_and_componentKey', q =>
      q.eq('userId', userId).eq('submissionId', submission._id).eq('componentKey', normalizedComponentKey),
    )
    .order('desc')
    .take(16)

  const existingCanonical = existingLinks.find(
    link =>
      link.status === 'admitted'
      && link.targetKey === targetKey
      && link.useKind === input.useKind,
  )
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
    if (contribution.evidenceSnapshotId) {
      snapshotIds.push(contribution.evidenceSnapshotId)
    }
    const excerptIds: Id<'learnSourceExcerpts'>[] = [...(input.sourceExcerptIds ?? [])]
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
