import { v, type Infer } from 'convex/values'
import { z } from 'zod'
import { LEARN_V2_BLUEPRINT_LIMITS } from './learn-v2-blueprint'
import { LEARN_V2_MASTERY_THRESHOLD, type MasteryState } from './learn-v2-mastery'
import {
  learnDigestSchema,
  learnIdSchema,
  learnRevisionSchema,
  learnScoreSchema,
  learnSequenceSchema,
  learnTimestampSchema,
  parseLearnContract,
} from './learn-v2-responses'

export const LEARN_V2_PREREQUISITE_READINESS_VERSION = 'learn-v2.prerequisite-readiness.v1' as const
export const LEARN_V2_READINESS_SNAPSHOT_VERSION = 'learn-v2.readiness-snapshot.v1' as const

export const LEARN_V2_PREREQUISITE_LIMITS = {
  maximumObjectives: LEARN_V2_BLUEPRINT_LIMITS.maximumObjectives,
  maximumPrerequisiteEdges: LEARN_V2_BLUEPRINT_LIMITS.maximumPrerequisiteEdges,
  maximumAncestors: LEARN_V2_BLUEPRINT_LIMITS.maximumObjectives - 1,
  maximumClaimsPerProof: 32,
  maximumSupportsPerClaim: 8,
  maximumSourceSnapshotsPerProof: LEARN_V2_BLUEPRINT_LIMITS.maximumAcceptedSources,
  objectiveReadTakeLimit: LEARN_V2_BLUEPRINT_LIMITS.maximumObjectives + 1,
  edgeReadTakeLimit: LEARN_V2_BLUEPRINT_LIMITS.maximumPrerequisiteEdges + 1,
} as const

export const LEARN_V2_PREREQUISITE_BLOCK_REASONS = [
  'state_insufficient',
  'proof_unavailable',
  'evidence_unavailable',
] as const

export const LEARN_V2_PREREQUISITE_GRAPH_INVALID_REASONS = [
  'objective_limit_exceeded',
  'edge_limit_exceeded',
  'duplicate_objective',
  'duplicate_edge',
  'self_edge',
  'missing_node',
  'foreign_edge_scope',
  'cycle_detected',
  'primary_objective_missing',
  'ancestor_limit_exceeded',
  'proof_limit_exceeded',
  'input_invalid',
] as const

export const learnPrerequisiteBlockReasonValidator = v.union(
  v.literal('state_insufficient'),
  v.literal('proof_unavailable'),
  v.literal('evidence_unavailable'),
)

export const learnReadinessAncestorProofValidator = v.object({
  objectiveId: v.id('learnObjectives'),
  state: v.union(v.literal('independent'), v.literal('retained')),
  recordRevision: v.number(),
  proofAttemptId: v.id('masteryAttempts'),
  proofRevision: v.number(),
})

export const learnReadinessSnapshotEvidenceStatusValidator = v.union(
  v.literal('available'),
  v.literal('evidence_unavailable'),
)

export type LearnPrerequisiteBlockReason = Infer<typeof learnPrerequisiteBlockReasonValidator>
export type LearnPrerequisiteGraphInvalidReason = (typeof LEARN_V2_PREREQUISITE_GRAPH_INVALID_REASONS)[number]
export type LearnReadinessAncestorProof = Infer<typeof learnReadinessAncestorProofValidator>
export type LearnReadinessSnapshotEvidenceStatus = Infer<typeof learnReadinessSnapshotEvidenceStatusValidator>

const masteryStateSchema = z.enum([
  'unseen',
  'learning',
  'guided',
  'independent',
  'retained',
  'needs_review',
  'blocked',
  'provisionally_known',
])

export const learnPrerequisiteBlockReasonSchema = z.enum(LEARN_V2_PREREQUISITE_BLOCK_REASONS)
export const learnPrerequisiteGraphInvalidReasonSchema = z.enum(LEARN_V2_PREREQUISITE_GRAPH_INVALID_REASONS)

export const learnPrerequisiteBlockerSchema = z.strictObject({
  objectiveId: learnIdSchema<'learnObjectives'>(),
  state: masteryStateSchema,
  reason: learnPrerequisiteBlockReasonSchema,
})

export const learnReadinessObservedAncestorSchema = z.strictObject({
  objectiveId: learnIdSchema<'learnObjectives'>(),
  state: z.enum(['independent', 'retained']),
  recordRevision: learnRevisionSchema,
  proofAttemptId: learnIdSchema<'masteryAttempts'>(),
  proofRevision: learnRevisionSchema,
})

export const learnPrerequisiteGraphNodeSchema = z.strictObject({
  objectiveId: learnIdSchema<'learnObjectives'>(),
  blueprintRevisionId: learnIdSchema<'learnBlueprintRevisions'>(),
})

export const learnPrerequisiteGraphEdgeSchema = z.strictObject({
  objectiveId: learnIdSchema<'learnObjectives'>(),
  prerequisiteObjectiveId: learnIdSchema<'learnObjectives'>(),
  blueprintRevisionId: learnIdSchema<'learnBlueprintRevisions'>(),
})

export const learnPrerequisiteProofEvidenceSchema = z.strictObject({
  attemptId: learnIdSchema<'masteryAttempts'>(),
  blueprintRevisionId: learnIdSchema<'learnBlueprintRevisions'>(),
  objectiveId: learnIdSchema<'learnObjectives'>(),
  kind: z.enum([
    'calibration',
    'guided_application',
    'independent_application',
    'retained_transfer',
    'measurement_cold',
    'measurement_delayed',
  ]),
  scorePercent: learnScoreSchema,
  passingScorePercent: z.number().int().min(1).max(100),
  assisted: z.union([z.boolean(), z.literal('unknown')]),
  serverScored: z.boolean(),
  rubricPinned: z.boolean(),
  scorerPinned: z.boolean(),
  acceptedT0: z.boolean(),
  contentEvidenceReady: z.boolean(),
  evidenceAvailability: z.enum([
    'available',
    'unavailable',
    'purged',
    'tombstoned',
    'conflicting',
    'access_lost',
  ]),
  claimCount: z.number().int().min(0).max(1_000),
  maxSupportsPerClaim: z.number().int().min(0).max(1_000),
  sourceSnapshotIds: z.array(learnIdSchema<'learnSourceSnapshots'>()).max(256),
  proofSource: z.enum(['readiness_pointer', 'legacy_last_attempt']),
  proofRevision: learnRevisionSchema,
})

export const learnAncestorReadinessRecordSchema = z.strictObject({
  objectiveId: learnIdSchema<'learnObjectives'>(),
  blueprintRevisionId: learnIdSchema<'learnBlueprintRevisions'>(),
  recordRevision: learnSequenceSchema,
  state: masteryStateSchema,
  readinessAttemptId: learnIdSchema<'masteryAttempts'>().nullable(),
  lastAttemptId: learnIdSchema<'masteryAttempts'>().nullable(),
  reviewDue: z.boolean().optional(),
  proof: learnPrerequisiteProofEvidenceSchema.nullable(),
})

export const learnPrerequisiteReadinessInputSchema = z.strictObject({
  studySessionId: learnIdSchema<'studySessions'>(),
  learningVoidId: learnIdSchema<'learningVoids'>(),
  blueprintRevisionId: learnIdSchema<'learnBlueprintRevisions'>(),
  primaryObjectiveId: learnIdSchema<'learnObjectives'>(),
  objectivesOverflowed: z.boolean().optional(),
  edgesOverflowed: z.boolean().optional(),
  objectives: z.array(learnPrerequisiteGraphNodeSchema).max(128),
  edges: z.array(learnPrerequisiteGraphEdgeSchema).max(256),
  records: z.array(learnAncestorReadinessRecordSchema).max(128),
})

export const learnPrerequisiteReadinessReadySchema = z.strictObject({
  status: z.literal('ready'),
  predicateVersion: z.literal(LEARN_V2_PREREQUISITE_READINESS_VERSION),
  studySessionId: learnIdSchema<'studySessions'>(),
  blueprintRevisionId: learnIdSchema<'learnBlueprintRevisions'>(),
  primaryObjectiveId: learnIdSchema<'learnObjectives'>(),
  ancestorObjectiveIds: z.array(learnIdSchema<'learnObjectives'>()).max(LEARN_V2_PREREQUISITE_LIMITS.maximumAncestors),
  observedAncestors: z.array(learnReadinessObservedAncestorSchema).max(LEARN_V2_PREREQUISITE_LIMITS.maximumAncestors),
  sourceSnapshotIds: z.array(learnIdSchema<'learnSourceSnapshots'>()).max(LEARN_V2_PREREQUISITE_LIMITS.maximumSourceSnapshotsPerProof),
})

export const learnPrerequisiteReadinessBlockedSchema = z.strictObject({
  status: z.literal('blocked'),
  code: z.literal('prerequisites_not_ready'),
  predicateVersion: z.literal(LEARN_V2_PREREQUISITE_READINESS_VERSION),
  studySessionId: learnIdSchema<'studySessions'>(),
  blueprintRevisionId: learnIdSchema<'learnBlueprintRevisions'>(),
  blockingPrerequisites: z.array(learnPrerequisiteBlockerSchema).min(1).max(LEARN_V2_PREREQUISITE_LIMITS.maximumAncestors),
  canRetryGeneration: z.literal(false),
})

export const learnPrerequisiteReadinessGraphInvalidSchema = z.strictObject({
  status: z.literal('blocked'),
  code: z.literal('prerequisite_graph_invalid'),
  predicateVersion: z.literal(LEARN_V2_PREREQUISITE_READINESS_VERSION),
  studySessionId: learnIdSchema<'studySessions'>(),
  blueprintRevisionId: learnIdSchema<'learnBlueprintRevisions'>(),
  blockingPrerequisites: z.array(learnPrerequisiteBlockerSchema).max(0),
  graphReasonCodes: z.array(learnPrerequisiteGraphInvalidReasonSchema).min(1).max(16),
  canRetryGeneration: z.literal(false),
})

export const learnPrerequisiteReadinessResultSchema = z.union([
  learnPrerequisiteReadinessReadySchema,
  learnPrerequisiteReadinessBlockedSchema,
  learnPrerequisiteReadinessGraphInvalidSchema,
])

export const learnPrerequisiteAdmissionUnavailableSchema = z.strictObject({
  status: z.literal('unavailable'),
  predicateVersion: z.literal(LEARN_V2_PREREQUISITE_READINESS_VERSION),
  reasonCode: z.enum(['phase_d_progression_disabled', 'admission_unavailable']),
  canRetryGeneration: z.literal(false),
})

export const learnPrerequisiteAdmissionEnvelopeSchema = z.union([
  learnPrerequisiteReadinessReadySchema,
  learnPrerequisiteReadinessBlockedSchema,
  learnPrerequisiteReadinessGraphInvalidSchema,
  learnPrerequisiteAdmissionUnavailableSchema,
])

export const learnReadinessAdmissionSnapshotSchema = z.strictObject({
  version: z.literal(LEARN_V2_READINESS_SNAPSHOT_VERSION),
  predicateVersion: z.literal(LEARN_V2_PREREQUISITE_READINESS_VERSION),
  learningVoidId: learnIdSchema<'learningVoids'>(),
  blueprintRevisionId: learnIdSchema<'learnBlueprintRevisions'>(),
  blueprintRecordRevision: learnRevisionSchema,
  studyPlanRevisionId: learnIdSchema<'studyPlanRevisions'>(),
  studySessionId: learnIdSchema<'studySessions'>(),
  primaryObjectiveId: learnIdSchema<'learnObjectives'>(),
  sessionContentId: learnIdSchema<'sessionContent'>(),
  contentRevision: learnRevisionSchema,
  graphDigest: learnDigestSchema,
  observedAncestors: z.array(learnReadinessObservedAncestorSchema).max(LEARN_V2_PREREQUISITE_LIMITS.maximumAncestors)
    .refine(values => new Set(values.map(entry => entry.objectiveId)).size === values.length, 'Duplicate observed ancestor objective IDs'),
  sourceSnapshotIds: z.array(learnIdSchema<'learnSourceSnapshots'>()).max(LEARN_V2_PREREQUISITE_LIMITS.maximumSourceSnapshotsPerProof)
    .refine(values => new Set(values).size === values.length, 'Duplicate source snapshot IDs'),
  evidenceStatus: z.enum(['available', 'evidence_unavailable']),
  admittedAt: learnTimestampSchema,
}).refine(
  snapshot => !snapshot.observedAncestors.some(entry => entry.objectiveId === snapshot.primaryObjectiveId),
  'Primary objective cannot appear in observedAncestors',
)

export type LearnPrerequisiteReadinessInput = z.input<typeof learnPrerequisiteReadinessInputSchema>
export type LearnPrerequisiteReadinessResult = z.infer<typeof learnPrerequisiteReadinessResultSchema>
export type LearnPrerequisiteAdmissionEnvelope = z.infer<typeof learnPrerequisiteAdmissionEnvelopeSchema>
export type LearnReadinessAdmissionSnapshot = z.infer<typeof learnReadinessAdmissionSnapshotSchema>

function invalidGraph(
  studySessionId: z.output<typeof learnPrerequisiteReadinessInputSchema>['studySessionId'],
  blueprintRevisionId: z.output<typeof learnPrerequisiteReadinessInputSchema>['blueprintRevisionId'],
  reasons: readonly LearnPrerequisiteGraphInvalidReason[],
) {
  return learnPrerequisiteReadinessGraphInvalidSchema.parse({
    status: 'blocked',
    code: 'prerequisite_graph_invalid',
    predicateVersion: LEARN_V2_PREREQUISITE_READINESS_VERSION,
    studySessionId,
    blueprintRevisionId,
    blockingPrerequisites: [],
    graphReasonCodes: [...new Set(reasons)],
    canRetryGeneration: false,
  })
}

function detectCycle(
  nodeIds: readonly string[],
  prerequisitesByNode: Map<string, string[]>,
): boolean {
  const visiting = new Set<string>()
  const visited = new Set<string>()
  const visit = (nodeId: string): boolean => {
    if (visiting.has(nodeId)) return true
    if (visited.has(nodeId)) return false
    visiting.add(nodeId)
    for (const prerequisiteId of prerequisitesByNode.get(nodeId) ?? []) {
      if (visit(prerequisiteId)) return true
    }
    visiting.delete(nodeId)
    visited.add(nodeId)
    return false
  }
  for (const nodeId of nodeIds) {
    if (visit(nodeId)) return true
  }
  return false
}

export function evaluatePrerequisiteReadiness(
  input: LearnPrerequisiteReadinessInput,
): LearnPrerequisiteReadinessResult {
  const value = parseLearnContract(learnPrerequisiteReadinessInputSchema, input)
  const graphErrors: LearnPrerequisiteGraphInvalidReason[] = []

  if (value.objectivesOverflowed || value.objectives.length > LEARN_V2_PREREQUISITE_LIMITS.maximumObjectives) {
    graphErrors.push('objective_limit_exceeded')
  }
  if (value.objectives.length === 0) {
    graphErrors.push('input_invalid')
  }
  if (value.edgesOverflowed || value.edges.length > LEARN_V2_PREREQUISITE_LIMITS.maximumPrerequisiteEdges) {
    graphErrors.push('edge_limit_exceeded')
  }

  const nodeIds = new Set<string>()
  for (const node of value.objectives) {
    if (node.blueprintRevisionId !== value.blueprintRevisionId) {
      graphErrors.push('foreign_edge_scope')
    }
    if (nodeIds.has(node.objectiveId)) {
      graphErrors.push('duplicate_objective')
    }
    nodeIds.add(node.objectiveId)
  }

  if (!nodeIds.has(value.primaryObjectiveId)) {
    graphErrors.push('primary_objective_missing')
  }

  const edgeKeys = new Set<string>()
  const prerequisitesByNode = new Map<string, string[]>()
  for (const edge of value.edges) {
    if (edge.blueprintRevisionId !== value.blueprintRevisionId) {
      graphErrors.push('foreign_edge_scope')
      continue
    }
    if (edge.objectiveId === edge.prerequisiteObjectiveId) {
      graphErrors.push('self_edge')
      continue
    }
    if (!nodeIds.has(edge.objectiveId) || !nodeIds.has(edge.prerequisiteObjectiveId)) {
      graphErrors.push('missing_node')
      continue
    }
    const edgeKey = `${edge.objectiveId}->${edge.prerequisiteObjectiveId}`
    if (edgeKeys.has(edgeKey)) {
      graphErrors.push('duplicate_edge')
      continue
    }
    edgeKeys.add(edgeKey)
    const list = prerequisitesByNode.get(edge.objectiveId) ?? []
    list.push(edge.prerequisiteObjectiveId)
    prerequisitesByNode.set(edge.objectiveId, list)
  }

  if (graphErrors.length > 0) {
    return invalidGraph(value.studySessionId, value.blueprintRevisionId, graphErrors)
  }

  if (detectCycle([...nodeIds], prerequisitesByNode)) {
    return invalidGraph(value.studySessionId, value.blueprintRevisionId, ['cycle_detected'])
  }

  // Transitive ancestor closure excluding the primary objective itself.
  const ancestors = new Set<z.output<typeof learnPrerequisiteReadinessInputSchema>['primaryObjectiveId']>()
  const queue = [...(prerequisitesByNode.get(value.primaryObjectiveId) ?? [])]
  while (queue.length > 0) {
    const current = queue.shift()!
    if (current === value.primaryObjectiveId || ancestors.has(current as typeof value.primaryObjectiveId)) {
      continue
    }
    ancestors.add(current as typeof value.primaryObjectiveId)
    for (const parent of prerequisitesByNode.get(current) ?? []) {
      if (!ancestors.has(parent as typeof value.primaryObjectiveId)) {
        queue.push(parent)
      }
    }
  }

  const ancestorObjectiveIds = [...ancestors].sort((left, right) => left.localeCompare(right))
  if (ancestorObjectiveIds.length > LEARN_V2_PREREQUISITE_LIMITS.maximumAncestors) {
    return invalidGraph(value.studySessionId, value.blueprintRevisionId, ['ancestor_limit_exceeded'])
  }

  // Root objectives have an empty prerequisite set; their own needs_review never blocks remediation.
  if (ancestorObjectiveIds.length === 0) {
    return learnPrerequisiteReadinessReadySchema.parse({
      status: 'ready',
      predicateVersion: LEARN_V2_PREREQUISITE_READINESS_VERSION,
      studySessionId: value.studySessionId,
      blueprintRevisionId: value.blueprintRevisionId,
      primaryObjectiveId: value.primaryObjectiveId,
      ancestorObjectiveIds: [],
      observedAncestors: [],
      sourceSnapshotIds: [],
    })
  }

  const recordsByObjective = new Map<string, z.output<typeof learnAncestorReadinessRecordSchema>>()
  const duplicateRecords = new Set<string>()
  for (const record of value.records) {
    // Only records scoped to the exact active blueprint revision may supply credit.
    if (record.blueprintRevisionId !== value.blueprintRevisionId) continue
    if (recordsByObjective.has(record.objectiveId)) {
      duplicateRecords.add(record.objectiveId)
      continue
    }
    recordsByObjective.set(record.objectiveId, record)
  }

  const blockers: Array<{
    objectiveId: typeof value.primaryObjectiveId
    state: MasteryState
    reason: LearnPrerequisiteBlockReason
  }> = []
  const observedAncestors: Array<z.output<typeof learnReadinessObservedAncestorSchema>> = []
  const combinedSourceSnapshots = new Set<z.output<typeof learnPrerequisiteProofEvidenceSchema>['sourceSnapshotIds'][number]>()

  for (const objectiveId of ancestorObjectiveIds) {
    if (duplicateRecords.has(objectiveId)) {
      blockers.push({ objectiveId, state: 'unseen', reason: 'proof_unavailable' })
      continue
    }
    const record = recordsByObjective.get(objectiveId)
    if (!record) {
      blockers.push({ objectiveId, state: 'unseen', reason: 'state_insufficient' })
      continue
    }
    if (record.state !== 'independent' && record.state !== 'retained') {
      blockers.push({ objectiveId, state: record.state, reason: 'state_insufficient' })
      continue
    }
    const proof = record.proof
    if (!proof) {
      blockers.push({ objectiveId, state: record.state, reason: 'proof_unavailable' })
      continue
    }
    const uniqueProofSources = new Set(proof.sourceSnapshotIds)
    if (
      proof.claimCount > LEARN_V2_PREREQUISITE_LIMITS.maximumClaimsPerProof
      || proof.maxSupportsPerClaim > LEARN_V2_PREREQUISITE_LIMITS.maximumSupportsPerClaim
      || uniqueProofSources.size > LEARN_V2_PREREQUISITE_LIMITS.maximumSourceSnapshotsPerProof
      || proof.sourceSnapshotIds.length > LEARN_V2_PREREQUISITE_LIMITS.maximumSourceSnapshotsPerProof
    ) {
      return invalidGraph(value.studySessionId, value.blueprintRevisionId, ['proof_limit_exceeded'])
    }

    const pointerMatches = record.readinessAttemptId !== null
      ? (proof.attemptId === record.readinessAttemptId
        && proof.proofSource === 'readiness_pointer')
      : (record.lastAttemptId !== null
        && proof.attemptId === record.lastAttemptId
        && proof.proofSource === 'legacy_last_attempt')

    const qualifyingAttemptKind = proof.kind === 'independent_application' || proof.kind === 'retained_transfer'
    const proofScopeMatches = proof.blueprintRevisionId === value.blueprintRevisionId && proof.objectiveId === objectiveId
    const proofQualified = pointerMatches
      && proofScopeMatches
      && qualifyingAttemptKind
      && proof.serverScored
      && proof.assisted === false
      && proof.passingScorePercent === LEARN_V2_MASTERY_THRESHOLD
      && proof.scorePercent >= LEARN_V2_MASTERY_THRESHOLD
      && proof.rubricPinned
      && proof.scorerPinned
      && record.recordRevision >= 1

    if (!proofQualified) {
      blockers.push({ objectiveId, state: record.state, reason: 'proof_unavailable' })
      continue
    }

    const evidenceReady = proof.acceptedT0
      && proof.contentEvidenceReady
      && proof.evidenceAvailability === 'available'
      && uniqueProofSources.size > 0

    if (!evidenceReady) {
      blockers.push({ objectiveId, state: record.state, reason: 'evidence_unavailable' })
      continue
    }

    for (const sourceSnapshotId of uniqueProofSources) {
      combinedSourceSnapshots.add(sourceSnapshotId)
    }
    observedAncestors.push({
      objectiveId,
      state: record.state,
      recordRevision: record.recordRevision,
      proofAttemptId: proof.attemptId,
      proofRevision: proof.proofRevision,
    })
  }

  if (blockers.length > 0) {
    return learnPrerequisiteReadinessBlockedSchema.parse({
      status: 'blocked',
      code: 'prerequisites_not_ready',
      predicateVersion: LEARN_V2_PREREQUISITE_READINESS_VERSION,
      studySessionId: value.studySessionId,
      blueprintRevisionId: value.blueprintRevisionId,
      blockingPrerequisites: blockers,
      canRetryGeneration: false,
    })
  }

  const sourceSnapshotIds = [...combinedSourceSnapshots].sort((left, right) => left.localeCompare(right))
  if (sourceSnapshotIds.length > LEARN_V2_PREREQUISITE_LIMITS.maximumSourceSnapshotsPerProof) {
    return invalidGraph(value.studySessionId, value.blueprintRevisionId, ['proof_limit_exceeded'])
  }

  return learnPrerequisiteReadinessReadySchema.parse({
    status: 'ready',
    predicateVersion: LEARN_V2_PREREQUISITE_READINESS_VERSION,
    studySessionId: value.studySessionId,
    blueprintRevisionId: value.blueprintRevisionId,
    primaryObjectiveId: value.primaryObjectiveId,
    ancestorObjectiveIds,
    observedAncestors,
    sourceSnapshotIds,
  })
}
