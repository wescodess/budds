import type { PaginationResult } from 'convex/server'
import type { LearnPhaseECollection } from '../../shared/learn-phase-e-capabilities'
import type { Doc } from '../_generated/dataModel'
import type { QueryCtx } from '../_generated/server'
import { personalOwnerPage } from './learnV2PersonalExportPage'
import { personalArchiveRows, type PersonalArchiveAuthority } from './learnV2PilotBoundary'
import { privateFields } from './learnV2ResponsePrivacy'

/**
 * Strict per-table field allowlists for Phase E personal data export (#777).
 *
 * Explicitly withholds:
 * - Digests & hashes (`definitionDigest`, `scoringDemandDigest`, `demandDigest`,
 *   `subjectDigest`, `capabilityDemandDigest`, `idempotencyKeyHash`,
 *   `requestDigest`, `weightsDigest`, `validityDigest`, `epochDigest`,
 *   `assessmentDemandDigest`, `inputDigest`, `valueDigest`)
 * - Model suggestion internals (`modelSuggestion`)
 * - Held-out flags, scorer execution IDs, and internal case/evidence aliases
 *   (`heldOutMeasurement`, `scoringExecutionId`, `caseId`, `canonicalEvidenceKey`,
 *   `lastCanonicalEvidenceKey`, `sourceSnapshotId`, `sourceExcerptId`)
 * - Teaching epoch pins (`teachingEpochPin`, `epochId`)
 *
 * Works regardless of `LEARN_PHASE_E_CAPABILITIES` state so learners retain
 * export rights over any persisted Phase E rows even after capability rollback.
 */
export const PHASE_E_EXPORT_FIELDS = {
  // Concept Identity (#473) — 7 tables
  learnConcepts: [
    'conceptKey', 'policyVersion', 'status', 'currentRevision', 'label', 'aliases',
    'canonicalDefinition', 'disambiguators', 'inclusions', 'exclusions',
    'supersededByConceptId', 'supersedesConceptId', 'createdAt', 'updatedAt',
  ],
  learnConceptRevisions: [
    'conceptId', 'revision', 'policyVersion', 'changeKind', 'label', 'aliases',
    'canonicalDefinition', 'disambiguators', 'inclusions', 'exclusions', 'createdAt',
  ],
  learnConceptCapabilities: [
    'conceptId', 'capabilityKey', 'policyVersion', 'operation', 'coverageSummary',
    'exclusions', 'depth', 'assumptionsContext', 'transferDemand', 'permittedSupport',
    'responseRequirement', 'assessmentContractVersion', 'criterionKeys', 'createdAt',
  ],
  learnConceptMappings: [
    'policyVersion', 'subjectKind', 'subjectKey', 'subjectRevision',
    'learningVoidId', 'blueprintRevisionId', 'objectiveId', 'threadId',
    'contributionId', 'submissionId', 'conceptId', 'conceptRevision', 'capabilityId',
    'relation', 'state', 'authority', 'mappingRevision', 'mappingEpoch',
    'coveredCriterionKeys', 'equivalenceBasis', 'cloneSourceObjectiveId',
    'cloneSourceMappingId', 'lastEventSequence', 'createdAt', 'updatedAt',
  ],
  learnConceptMappingEvents: [
    'policyVersion', 'mappingId', 'conceptId', 'capabilityId', 'learningVoidId',
    'sequence', 'eventKind', 'actor', 'authority', 'previousState', 'nextState',
    'relation', 'reasonCode', 'subjectKey', 'subjectRevision', 'conceptRevision',
    'supersededEventId', 'createdAt',
  ],
  learnConceptObservationLinks: [
    'policyVersion', 'targetKey', 'conceptId', 'conceptRevision', 'capabilityId',
    'mappingId', 'mappingRevision', 'mappingEpoch', 'useKind', 'status',
    'learningVoidId', 'blueprintRevisionId', 'objectiveId', 'threadId',
    'submissionId', 'attemptId', 'componentKey', 'componentRosterSize',
    'knowledgeResetEpoch', 'supportResetEpoch', 'acceptedAt', 'availableAt',
    'invalidatedAt', 'invalidationReason', 'createdAt',
  ],
  learnConceptDependencies: [
    'conceptId', 'mappingId', 'observationLinkId', 'learningVoidId', 'dependencyKind',
    'blueprintRevisionId', 'objectiveId', 'submissionId', 'threadId',
    'contributionId', 'pinnedRevision', 'invalidatedAt', 'invalidationReason', 'createdAt',
  ],

  // FSRS-7 Review Clock (#475) — 3 tables
  learnReviewClockPolicies: [
    'policyKey', 'policyVersion', 'libraryPin', 'algorithm', 'weightsVersion', 'weights',
    'ratingAdapterVersion', 'timePolicyVersion', 'desiredRetention', 'maximumInterval',
    'enableFuzz', 'fractionalDays', 'enableShortTerm', 'learningSteps',
    'relearningSteps', 'graduatingInterval', 'allowModelOverride', 'createdAt',
  ],
  learnReviewClocks: [
    'policyId', 'policyVersion', 'targetKind', 'targetKey', 'targetRevision',
    'evidenceKind', 'reviewItemId', 'conceptId', 'capabilityId', 'clockRevision',
    'resetEpoch', 'initializationProvenance', 'pinnedTimezone', 'stability',
    'stabilityFast', 'difficulty', 'state', 'scheduleStatus', 'lastReviewAtUtcMs',
    'dueAtUtcMs', 'projectedDueLocalDate', 'reps', 'lapses', 'scheduledDays', 'step',
    'lastEventSequence', 'createdAt', 'updatedAt',
  ],
  learnReviewClockEvents: [
    'clockId', 'policyId', 'policyVersion', 'evidenceKind', 'sequence', 'status',
    'reviewItemId', 'submissionId', 'attemptId', 'originalQuality', 'mappedGrade',
    'timeBasis', 'performedAtUtcMs', 'committedAtUtcMs', 'elapsedDays', 'scheduledDays',
    'preSnapshot', 'postSnapshot', 'retractedAtUtcMs', 'retractionReason', 'createdAt',
  ],

  // Mastery Ladder (#476) — 4 tables
  learnMasteryLadderRecords: [
    'scopeKey', 'learningVoidId', 'blueprintRevisionId', 'objectiveId',
    'assessmentVersion', 'thresholdPolicyVersion', 'transitionPolicyVersion',
    'rung', 'liveReadiness', 'evidenceAvailability', 'availabilityReasonCode',
    'proofSequenceEpoch', 'recordRevision', 'lastDecisionSequence',
    'practisingEvidenceSubmissionId', 'practisingAtUtcMs',
    'independentAttainedAtUtcMs', 'retainedAttainedAtUtcMs',
    'lastVerifiedResultAtUtcMs', 'lastTeachingOrHelpAtUtcMs', 'revokedAtUtcMs',
    'createdAt', 'updatedAt',
  ],
  learnMasteryLadderDecisions: [
    'ladderRecordId', 'scopeKey', 'learningVoidId', 'blueprintRevisionId',
    'objectiveId', 'sequence', 'proofSequenceEpoch', 'decisionKind',
    'thresholdPolicyVersion', 'transitionPolicyVersion', 'rungBefore', 'rungAfter',
    'liveReadinessAfter', 'reasonCode', 'submissionId', 'attemptId',
    'assessmentOpportunityId', 'acceptedAtUtcMs', 'scoreCommittedAtUtcMs', 'createdAt',
  ],
  learnMasteryLadderAuditSlots: [
    'ladderRecordId', 'scopeKey', 'learningVoidId', 'blueprintRevisionId',
    'objectiveId', 'reportVersion', 'metricVersion', 'thresholdPolicyVersion',
    'transitionPolicyVersion', 'firstIndependentAttainedAtUtcMs',
    'independentBasisAttemptIds', 'firstCheckOpportunityId',
    'plannedWindowOpenAtUtcMs', 'plannedWindowCloseAtUtcMs', 'status',
    'outcomeSubmissionId', 'outcomeAttemptId', 'outcomeReasonCode',
    'flow', 'scorerVersion', 'familyValidityStatus', 'createdAt', 'updatedAt',
  ],
  learnMasteryLadderDependencies: [
    'ladderRecordId', 'learningVoidId', 'dependencyKind', 'submissionId',
    'attemptId', 'assessmentOpportunityId', 'pinnedRevision',
    'invalidatedAt', 'invalidationReason', 'createdAt',
  ],

  // Learner Model (#474) — 4 tables
  learnLearnerModelState: [
    'policyVersion', 'enabled', 'useEpoch', 'knowledgeResetEpoch',
    'supportResetEpoch', 'invalidationEpoch', 'appliedInvalidationEpoch',
    'stateRevision', 'lastEventSequence', 'disabledAtUtcMs', 'reenabledAtUtcMs',
    'createdAt', 'updatedAt',
  ],
  learnLearnerModelProjections: [
    'targetKey', 'conceptId', 'capabilityId', 'modelPolicyVersion',
    'knowledgePolicyVersion', 'supportPolicyVersion', 'appliedUseEpoch',
    'appliedKnowledgeResetEpoch', 'appliedSupportResetEpoch',
    'appliedInvalidationEpoch', 'inputRevision', 'asOfUtcMs',
    'nextAgeTransitionAtUtcMs', 'knowledgeUncertainty', 'knowledgeDirection',
    'knowledgePositiveWeightUnits', 'knowledgeNegativeWeightUnits',
    'knowledgeFreshWeightUnits', 'knowledgePosteriorMean',
    'knowledgePosteriorDispersion', 'knowledgeGroupCount',
    'knowledgeDistinctCaseCount', 'knowledgeFreshDistinctCaseCount',
    'knowledgeLatestAcceptedAtUtcMs', 'knowledgeReasonCode',
    'supportAvailability', 'supportObservationCount', 'supportHelpObservationCount',
    'supportHelpUsedCount', 'supportHelpRate', 'supportHelpActionable',
    'supportErrorObservationCount', 'supportErrorCount', 'supportErrorRate',
    'supportErrorActionable', 'supportConfidencePairCount',
    'supportConfidenceMeanError', 'supportConfidenceMeanSquaredError',
    'supportRecurringMisconceptionTags', 'supportActionableReasonCodes',
    'openDisputeCount', 'stale', 'createdAt', 'updatedAt',
  ],
  learnLearnerModelPreferences: [
    'policyVersion', 'key', 'state', 'revision', 'cataloguePreferenceId',
    'paceValue', 'exampleInterests', 'createdAt', 'updatedAt',
  ],
  learnLearnerModelEvents: [
    'policyVersion', 'sequence', 'eventKind', 'actor', 'reasonCode',
    'targetKey', 'targetRevision', 'preferenceKey', 'disputeLayer',
    'disputeStatus', 'disputedSubmissionId', 'disputedObservationLinkId',
    'withdrawnDisputeEventId', 'createdAt',
  ],
} as const satisfies Record<LearnPhaseECollection, readonly string[]>

const OBSERVATION_NON_HELD_OUT_FIELDS = [
  'passed', 'usedSubstantiveHelp', 'confidenceRating', 'misconceptionTags',
] as const

type LadderProofBasisEntry = Doc<'learnMasteryLadderRecords'>['independentBasis'][number]

function projectLadderBasis(entries: readonly LadderProofBasisEntry[] | undefined) {
  if (!Array.isArray(entries)) return undefined
  return entries.map(entry => ({
    submissionId: entry.submissionId,
    attemptId: entry.attemptId,
    acceptedAtUtcMs: entry.acceptedAtUtcMs,
    scoreCommittedAtUtcMs: entry.scoreCommittedAtUtcMs,
    sequence: entry.sequence,
  }))
}

export type PhaseEExportRow = Record<string, unknown> & { _id: string, _creationTime: number }

export function projectPhaseERow(
  collection: LearnPhaseECollection,
  row: Doc<LearnPhaseECollection>,
): PhaseEExportRow {
  const projected = privateFields(row, PHASE_E_EXPORT_FIELDS[collection])

  if (collection === 'learnConceptObservationLinks') {
    const obs = row as Doc<'learnConceptObservationLinks'>
    // Never leak held-out measurement outcomes or features (#474, #373).
    if (obs.heldOutMeasurement !== true) {
      for (const field of OBSERVATION_NON_HELD_OUT_FIELDS) {
        if (obs[field] !== undefined) projected[field] = obs[field]
      }
    }
  }
  else if (collection === 'learnMasteryLadderRecords') {
    const record = row as Doc<'learnMasteryLadderRecords'>
    const independentBasis = projectLadderBasis(record.independentBasis)
    const retainedBasis = projectLadderBasis(record.retainedBasis)
    if (independentBasis !== undefined) projected.independentBasis = independentBasis
    if (retainedBasis !== undefined) projected.retainedBasis = retainedBasis
  }

  return projected
}

export async function exportPhaseEPage(
  ctx: QueryCtx,
  userId: string,
  collection: LearnPhaseECollection,
  paginationOpts: { cursor: string | null, numItems: number },
  authority: PersonalArchiveAuthority,
): Promise<PaginationResult<PhaseEExportRow>> {
  const result = await personalOwnerPage(ctx, userId, collection, paginationOpts, authority.pilotPartition)
  const owned = await personalArchiveRows(ctx, userId, collection, result.page, false, authority)
  const page = owned
    .filter(row => row.userId === userId)
    .map(row => projectPhaseERow(collection, row))
  return { ...result, page }
}
