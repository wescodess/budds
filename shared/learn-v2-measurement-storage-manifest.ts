export const LEARN_MEASUREMENT_STORAGE_VERSION = 'learn-v2.measurement-storage.v1' as const
export const LEARN_V2_POST_SEAL_STORAGE_VERSION = 'learn-v2.post-seal-storage.v1' as const
export const LEARN_MEASUREMENT_STORAGE_LIMITS = {
  pageSize: 8, maxSourceDependencies: 64, rejectionRetentionDays: 90,
  maxResponseCodeUnits: 12_000, maxResponseBytes: 48 * 1024, maxEnvelopeBytes: 64 * 1024,
  maxDiagnosticBytes: 12_000, maxReportPageBytes: 256 * 1024,
  maxReportEnrollmentDays: 90, maxReportEpisodes: 10_000, maxReportInputBytes: 64 * 1024 * 1024,
  minFamilyMembers: 2, maxFamilyMembers: 6, maxClaims: 32, maxSupportsPerClaim: 8, maxRubricCriteria: 8,
} as const

// These are storage capabilities, not runtime switches or admission authority.
export const LEARN_MEASUREMENT_CAPABILITIES = {
  enrollment: false, delivery: false, responses: false, scoring: false, reports: false,
  todayCanvasChecks: false,
} as const

type Entry = {
  table: string
  parentField?: string
  parentIndex?: string
  retention: 'artifact_lineage' | 'owner_inventory' | 'assessment_bank' | 'response_history' | 'response_body' | 'response_receipt' | 'report_source' | 'report_snapshot' | 'viewer_grant'
  export: 'metadata_only' | 'owner_response' | 'withheld'
  voidDeletion: 'delete' | 'detach' | 'preserve'
  threadDeletion: 'delete_standalone' | 'detach' | 'preserve'
  indexes: readonly (readonly string[])[]
  optionalFrozenStates?: readonly string[]
  immutability?: 'attempt_stamp_and_atomic_publication_or_purge' | 'immutable_except_purge' | 'dependency_tombstone'
  publicationUpdates?: readonly string[]
  pendingSourceDependencyCount?: 0
  sourcePurge?: 'redact_content' | 'redact_dependency'
  telemetry?: 'omitted'
  maxEnvelopeBytes?: number
  maxPayloadBytes?: number
  maxSourceDependencies?: number
  uniqueBy?: readonly string[]
  fingerprint?: { keyField: string, requestField: string, version: string }
}

// Child-first order also defines bounded account deletion. Exposure and case
// identities survive aggregate deletion so deleting a Void cannot reset novelty.
export const LEARN_MEASUREMENT_STORAGE_MANIFEST = [
  { table: 'learnPilotStimulusExposures', retention: 'owner_inventory', export: 'metadata_only', voidDeletion: 'preserve', threadDeletion: 'preserve', telemetry: 'omitted', indexes: [['userId', 'stimulusHash']] },
  { table: 'learnSeparationProofs', retention: 'artifact_lineage', export: 'metadata_only', voidDeletion: 'preserve', threadDeletion: 'preserve', telemetry: 'omitted', indexes: [['userId', 'teaching.lineageId', 'check.itemId'], ['userId', 'pilotSpaceId', 'withdrawnAt'], ['withdrawal.updatedAt']] },
  { table: 'learnMeasurementTodayAuthorities', retention: 'owner_inventory', export: 'withheld', voidDeletion: 'delete', threadDeletion: 'preserve', indexes: [['userId', 'learningVoidId']] },
  { table: 'learnMeasurementTodayLedgers', retention: 'owner_inventory', export: 'withheld', voidDeletion: 'preserve', threadDeletion: 'preserve', indexes: [] },
  { table: 'learnMeasurementTodayWindowEvents', retention: 'owner_inventory', export: 'withheld', voidDeletion: 'delete', threadDeletion: 'preserve', indexes: [['userId', 'learningVoidId'], ['userId', 'opportunityId', 'eventKey'], ['userId', 'opportunityId', 'kind', 'effectiveAt']] },
  { table: 'learnMeasurementDueWork', retention: 'owner_inventory', export: 'withheld', voidDeletion: 'delete', threadDeletion: 'preserve', indexes: [['userId', 'pilotScoped'], ['userId', 'learningVoidId'], ['userId', 'key'], ['userId', 'kind', 'dueAt'], ['userId', 'todayAuthorityId', 'dueAt'], ['userId', 'indexingDocumentId', 'dueAt'], ['userId', 'invalidatedFamilyId', 'dueAt'], ['kind', 'dueAt'], ['kind', 'nextAttemptAt'], ['kind', 'inFlight'], ['kind', 'inFlight', 'dueAt'], ['duringRollback', 'nextAttemptAt'], ['duringRollback', 'inFlight'], ['userId', 'state', 'dueAt'], ['state', 'nextAttemptAt'], ['nextAttemptAt'], ['inFlight']] },
  { table: 'learnPostSealSourceLinks', retention: 'response_history', export: 'metadata_only', voidDeletion: 'delete', threadDeletion: 'preserve', immutability: 'dependency_tombstone', sourcePurge: 'redact_dependency', telemetry: 'omitted', maxEnvelopeBytes: 64 * 1024, indexes: [['userId', 'learningVoidId'], ['userId', 'target.teachingSourceId'], ['userId', 'target.practiceBindingId'], ['userId', 'target.helpReceiptId'], ['userId', 'dependency.sourceSnapshotId', 'invalidatedAt'], ['userId', 'dependency.sourceExcerptId', 'invalidatedAt'], ['userId', 'dependency.documentId', 'invalidatedAt'], ['userId', 'dependency.folderId', 'invalidatedAt']] },
  { table: 'learnPostSealHelpReceipts', parentField: 'practiceBindingId', parentIndex: 'by_userId_and_practiceBindingId', retention: 'response_history', export: 'metadata_only', voidDeletion: 'delete', threadDeletion: 'preserve', immutability: 'immutable_except_purge', sourcePurge: 'redact_content', telemetry: 'omitted', maxEnvelopeBytes: 64 * 1024, maxPayloadBytes: 48 * 1024, maxSourceDependencies: 64, uniqueBy: ['userId', 'idempotencyKeyHash'], fingerprint: { keyField: 'idempotencyKeyHash', requestField: 'requestDigest', version: 'learn-v2.practice-help-fingerprint.v1' }, indexes: [['userId', 'learningVoidId'], ['userId', 'assessmentOpportunityId'], ['userId', 'submissionId'], ['userId', 'responseSlotId', 'assistanceSequence'], ['userId', 'practiceBindingId'], ['userId', 'idempotencyKeyHash'], ['userId', 'authorizationId']] },
  { table: 'learnPostSealPracticeBindings', parentField: 'submissionId', parentIndex: 'by_userId_and_submissionId', retention: 'response_history', export: 'metadata_only', voidDeletion: 'delete', threadDeletion: 'preserve', immutability: 'immutable_except_purge', sourcePurge: 'redact_content', telemetry: 'omitted', maxEnvelopeBytes: 64 * 1024, maxPayloadBytes: 48 * 1024, maxSourceDependencies: 64, uniqueBy: ['userId', 'submissionId'], indexes: [['userId', 'learningVoidId'], ['userId', 'assessmentOpportunityId'], ['userId', 'submissionId'], ['userId', 'responseSlotId'], ['userId', 'practiceCaseId']] },
  { table: 'learnPostSealTeachingSources', parentField: 'submissionId', parentIndex: 'by_userId_and_submissionId', retention: 'response_history', export: 'metadata_only', voidDeletion: 'delete', threadDeletion: 'preserve', immutability: 'attempt_stamp_and_atomic_publication_or_purge', publicationUpdates: ['content', 'sourceDependencyCount', 'sourceLinks'], pendingSourceDependencyCount: 0, sourcePurge: 'redact_content', telemetry: 'omitted', maxEnvelopeBytes: 64 * 1024, maxPayloadBytes: 48 * 1024, maxSourceDependencies: 64, uniqueBy: ['userId', 'submissionId'], indexes: [['userId', 'learningVoidId'], ['userId', 'assessmentOpportunityId'], ['userId', 'submissionId'], ['userId', 'attemptId']] },
  { table: 'learnArtifactSourceLinks', parentField: 'lineageId', parentIndex: 'by_userId_and_lineageId', retention: 'artifact_lineage', export: 'metadata_only', voidDeletion: 'preserve', threadDeletion: 'preserve', indexes: [['userId', 'lineageId'], ['userId', 'dependency.sourceSnapshotId', 'invalidatedAt'], ['userId', 'dependency.sourceExcerptId', 'invalidatedAt'], ['userId', 'dependency.documentId', 'invalidatedAt'], ['userId', 'dependency.folderId', 'invalidatedAt']] },
  { table: 'learnArtifactCaseBindings', parentField: 'lineageId', parentIndex: 'by_userId_and_lineageId', retention: 'artifact_lineage', export: 'metadata_only', voidDeletion: 'preserve', threadDeletion: 'preserve', indexes: [['userId', 'lineageId'], ['userId', 'caseId']] },
  { table: 'learnArtifactLineageOrigins', parentField: 'lineageId', parentIndex: 'by_userId_and_lineageId', retention: 'artifact_lineage', export: 'metadata_only', voidDeletion: 'preserve', threadDeletion: 'preserve', indexes: [['userId', 'lineageId'], ['userId', 'originLineageId']] },
  { table: 'learnArtifactValidations', parentField: 'lineageId', parentIndex: 'by_userId_and_lineageId', retention: 'artifact_lineage', export: 'metadata_only', voidDeletion: 'preserve', threadDeletion: 'preserve', indexes: [['userId', 'lineageId']] },
  { table: 'learnArtifactLineages', retention: 'artifact_lineage', export: 'metadata_only', voidDeletion: 'preserve', threadDeletion: 'preserve', indexes: [['userId', 'artifact.kind', 'artifact.id', 'key', 'revision'], ['artifact.kind', 'artifact.id', 'key', 'revision', 'nextId'], ['artifact.kind', 'artifact.id', 'nextId'], ['userId', 'pilotSpaceId', 'classification']] },
  { table: 'learnMeasurementReportCells', parentField: 'reportRunId', parentIndex: 'by_userId_and_reportRunId_and_sequence', retention: 'report_snapshot', export: 'withheld', voidDeletion: 'preserve', threadDeletion: 'preserve', indexes: [['userId', 'reportRunId', 'sequence'], ['reportRunId', 'sequence'], ['userId', 'reportRunId', 'cellKey']] },
  { table: 'learnMeasurementReportRows', parentField: 'reportRunId', parentIndex: 'by_reportRunId_and_sequence', retention: 'report_snapshot', export: 'withheld', voidDeletion: 'delete', threadDeletion: 'preserve', indexes: [['reportRunId', 'sequence'], ['userId', 'reportRunId', 'sequence'], ['userId', 'learningVoidId'], ['userId', 'assignmentId', 'horizonDays'], ['userId', 'invalidatedAt'], ['userId', 'invalidatedAt', 'createdAt']] },
  { table: 'learnMeasurementReportRuns', retention: 'report_snapshot', export: 'withheld', voidDeletion: 'preserve', threadDeletion: 'preserve', indexes: [
    ['userId', 'status', 'createdAt'], ['userId', 'epoch', 'cutoff'],
    ['userId', 'cohortVersion', 'epoch', 'createdAt'],
    ['userId', 'cohortVersion', 'epoch', 'approvalDigest', 'status', 'enrollmentStartAt', 'enrollmentEndAt', 'codeVersion', 'cutoff'],
    ['userId', 'cohortVersion', 'epoch', 'approvalDigest', 'status', 'progressDeadlineAt'],
  ] },
  { table: 'learnMeasurementReportViewerGrants', retention: 'viewer_grant', export: 'withheld', voidDeletion: 'preserve', threadDeletion: 'preserve', indexes: [
    ['userId', 'cohortVersion', 'epoch'], ['userId', 'status', 'expiresAt'],
    ['userId', 'cohortVersion', 'epoch', 'status', 'expiresAt'], ['expiresAt'],
  ] },
  { table: 'learnResponseBodies', parentField: 'submissionId', parentIndex: 'by_userId_and_submissionId', retention: 'response_body', export: 'owner_response', voidDeletion: 'delete', threadDeletion: 'delete_standalone', indexes: [['userId', 'submissionId'], ['userId', 'learningVoidId'], ['userId', 'threadId']] },
  { table: 'learnResponseEvidenceLinks', parentField: 'submissionId', parentIndex: 'by_userId_and_submissionId', retention: 'response_history', export: 'metadata_only', voidDeletion: 'delete', threadDeletion: 'delete_standalone', indexes: [['userId', 'submissionId'], ['userId', 'learningVoidId'], ['userId', 'threadId'], ['userId', 'dependency.sourceSnapshotId', 'invalidatedAt'], ['userId', 'dependency.documentId', 'invalidatedAt'], ['userId', 'dependency.folderId', 'invalidatedAt']] },
  { table: 'learnResponseIntegrityEvents', parentField: 'submissionId', parentIndex: 'by_userId_and_submissionId_and_sequence', retention: 'response_history', export: 'metadata_only', voidDeletion: 'delete', threadDeletion: 'delete_standalone', indexes: [['userId', 'submissionId', 'sequence'], ['userId', 'learningVoidId'], ['userId', 'threadId']] },
  { table: 'learnResponseCommandReceipts', retention: 'response_receipt', export: 'metadata_only', voidDeletion: 'delete', threadDeletion: 'delete_standalone', indexes: [['userId', 'pilotScoped'], ['userId', 'idempotencyKeyHash'], ['userId', 'learningVoidId'], ['userId', 'threadId'], ['expiresAt'], ['result.kind', 'expiresAt'], ['userId', 'result.kind', 'expiresAt']] },
  { table: 'learnScoringExecutions', parentField: 'submissionId', parentIndex: 'by_userId_and_submissionId', retention: 'assessment_bank', export: 'metadata_only', voidDeletion: 'delete', threadDeletion: 'preserve', indexes: [['userId', 'submissionId'], ['userId', 'assessmentOpportunityId'], ['userId', 'jobId', 'dispatchOrdinal'], ['userId', 'learningVoidId']] },
  { table: 'learnResponses', retention: 'response_history', export: 'metadata_only', voidDeletion: 'delete', threadDeletion: 'delete_standalone', indexes: [['userId', 'flow', 'assessmentPins.kind', 'acceptedAt'], ['userId', 'flow', 'assessmentPins.kind', 'pilotScoped', 'acceptedAt'], ['userId', 'contextPins.canvas.threadId', 'acceptedAt'], ['userId', 'assessmentOpportunityId'], ['userId', 'responseSlotId'], ['userId', 'learningVoidId'], ['userId', 'contextPins.studySessionId'], ['userId', 'threadId']] },
  { table: 'learnResponseSlots', retention: 'response_history', export: 'metadata_only', voidDeletion: 'delete', threadDeletion: 'delete_standalone', indexes: [['userId', 'activityId'], ['userId', 'contextPins.canvas.activityId'], ['userId', 'learningVoidId'], ['userId', 'contextPins.studySessionId'], ['userId', 'threadId'], ['userId', 'slotKey']] },
  { table: 'learnAssessmentOpportunities', parentField: 'assignmentId', parentIndex: 'by_userId_and_assignmentId_and_horizonDays', retention: 'response_history', export: 'metadata_only', voidDeletion: 'delete', threadDeletion: 'preserve', indexes: [['userId', 'pilotDeliverySessionId'], ['userId', 'pilotScoped'], ['userId', 'todayAdmission', 'contextPins.canvas.planVersion', 'purpose.kind', 'phase', 'closeAt', 'delayedCheckId'], ['userId', 'todayAdmission', 'closeAt', 'delayedCheckId'], ['userId', 'todayAdmission', 'openAt'], ['userId', 'todayAdmission', 'phase', 'purpose.kind', 'closeAt'], ['userId', 'contextPins.canvas.planVersion', 'purpose.kind', 'phase', 'closeAt', 'delayedCheckId'], ['userId', 'pilotScoped', 'contextPins.canvas.planVersion', 'purpose.kind', 'phase', 'closeAt', 'delayedCheckId'], ['userId', 'phase'], ['userId', 'phase', 'closeAt'], ['userId', 'pilotScoped', 'phase', 'closeAt'], ['userId', 'phase', 'pilotLearnerCancelledAt', 'closeAt'], ['userId', 'pilotScoped', 'phase', 'pilotLearnerCancelledAt', 'closeAt'], ['userId', 'objectiveId', 'firstSlotEpoch', 'openAt'], ['userId', 'contextPins.canvas.activityId'], ['userId', 'learningVoidId'], ['userId', 'learningVoidId', 'contextPins.studyPlanId', 'workPlanPinId', 'contextPins.kind', 'phase'], ['userId', 'contextPins.studySessionId'], ['userId', 'assignmentId', 'horizonDays'], ['userId', 'delayedCheckId'], ['userId', 'submissionId'], ['phase', 'dueAt'], ['phase', 'openAt'], ['phase', 'closeAt'], ['userId', 'phase', 'openAt'], ['userId', 'phase', 'openAt', 'delayedCheckId'], ['userId', 'pilotScoped', 'pilotLearnerCancelledAt', 'phase', 'openAt', 'delayedCheckId'], ['todayAdmission', 'workPlanPinId', 'phase', 'contextPins.kind', 'purpose.kind', 'closeAt'], ['userId', 'firstCheckClaim.claimKey', 'checkSequence']] },
  { table: 'learnMeasurementAssignments', retention: 'response_history', export: 'metadata_only', voidDeletion: 'delete', threadDeletion: 'preserve', indexes: [['userId', 'assignmentKey'], ['userId', 'flow', 'entryPoint', 'status'], ['userId', 'learningVoidId'], ['userId', 'epoch', 'createdAt'], ['userId', 'blueprintRevisionId', 'objectiveId']] },
  { table: 'learnMeasurementSupports', parentField: 'claimId', parentIndex: 'by_userId_and_claimId', retention: 'assessment_bank', export: 'metadata_only', voidDeletion: 'delete', threadDeletion: 'preserve', indexes: [['userId', 'claimId'], ['userId', 'itemId'], ['userId', 'sourceSnapshotId', 'invalidatedAt'], ['userId', 'sourceExcerptId', 'invalidatedAt'], ['userId', 'learningVoidId']] },
  { table: 'learnMeasurementClaims', parentField: 'itemId', parentIndex: 'by_userId_and_itemId_and_order', retention: 'assessment_bank', export: 'metadata_only', voidDeletion: 'delete', threadDeletion: 'preserve', indexes: [['userId', 'itemId', 'order'], ['userId', 'scoringSpecId'], ['userId', 'learningVoidId']] },
  { table: 'learnMeasurementScoringSpecs', parentField: 'itemId', parentIndex: 'by_userId_and_itemId_and_revision', retention: 'assessment_bank', export: 'metadata_only', voidDeletion: 'delete', threadDeletion: 'preserve', indexes: [['userId', 'itemId', 'revision'], ['userId', 'learningVoidId']] },
  { table: 'learnMeasurementItems', parentField: 'familyId', parentIndex: 'by_userId_and_familyId_and_familyRevision_and_formLabel', retention: 'assessment_bank', export: 'metadata_only', voidDeletion: 'delete', threadDeletion: 'preserve', indexes: [['userId', 'familyId', 'familyRevision', 'formLabel'], ['userId', 'itemKey', 'revision'], ['userId', 'caseId'], ['userId', 'caseId', 'status'], ['userId', 'learningVoidId']] },
  { table: 'learnMeasurementFamilies', retention: 'assessment_bank', export: 'metadata_only', voidDeletion: 'delete', threadDeletion: 'preserve', indexes: [['userId', 'familyKey', 'revision'], ['userId', 'pilotSpaceId', 'familyKey', 'revision'], ['userId', 'learningVoidId'], ['userId', 'blueprintRevisionId', 'objectiveId']] },
  { table: 'learnMeasurementValidations', retention: 'assessment_bank', export: 'metadata_only', voidDeletion: 'delete', threadDeletion: 'preserve', indexes: [['userId', 'subject.caseId'], ['userId', 'subject.itemId'], ['userId', 'subject.familyId'], ['userId', 'subject.scoringSpecId'], ['userId', 'learningVoidId']] },
  { table: 'learnMeasurementReportFacts', optionalFrozenStates: ['opportunity.stateAtEligibility', 'response.stateAtAcceptance'], retention: 'report_source', export: 'metadata_only', voidDeletion: 'delete', threadDeletion: 'preserve', indexes: [['userId', 'retiredThrough', 'sequence'], ['userId', 'sequence'], ['userId', 'fact.kind', 'sequence'], ['userId', 'epoch', 'sequence'], ['userId', 'learningVoidId'], ['userId', 'fact.assignmentId'], ['userId', 'fact.assessmentOpportunityId'], ['userId', 'fact.submissionId'], ['fact.claimKey'], ['fact.basisAttemptId'], ['userId', 'fact.objectiveId', 'fact.stratum.epoch'], ['fact.firstCheckOpportunityId'], ['fact.firstSlot.firstCheckOpportunityId'], ['fact.slot.firstCheckOpportunityId'], ['userId', 'fact.kind'], ['userId', 'fact.claimKey', 'fact.claimSequence']] },
  { table: 'learnMeasurementSourceWatermarks', retention: 'owner_inventory', export: 'metadata_only', voidDeletion: 'preserve', threadDeletion: 'preserve', indexes: [['userId', 'sequence'], ['createdAt']] },
  { table: 'learnAssessmentExposures', retention: 'owner_inventory', export: 'metadata_only', voidDeletion: 'detach', threadDeletion: 'detach', indexes: [['userId', 'assignmentId', 'purpose', 'status', 'serverTime'], ['userId', 'practiceHelp.responseSlotId'], ['userId', 'practiceHelp.practiceBindingId'], ['userId', 'caseId', 'serverTime'], ['userId', 'caseId', 'status'], ['userId', 'caseId', 'status', 'assessmentOpportunityId'], ['userId', 'stimulusHash', 'caseId'], ['userId', 'stimulusHash', 'serverTime'], ['userId', 'assessmentOpportunityId'], ['userId', 'deliveryReceiptHash'], ['userId', 'learningVoidId'], ['userId', 'threadId'], ['userId', 'learningVoidId', 'status'], ['userId', 'assessmentOpportunityId', 'status']] },
  { table: 'learnAssessmentCases', retention: 'owner_inventory', export: 'metadata_only', voidDeletion: 'preserve', threadDeletion: 'preserve', indexes: [['userId', 'caseKey'], ['userId', 'scenarioFingerprint'], ['userId', 'solutionFingerprint'], ['userId', 'usageClass'], ['userId', 'reservedAt'], ['userId', 'pilotSpaceId'], ['userId', 'pilotSpaceId', 'usageClass'], ['userId', 'pilotSpaceId', 'reservedAt'], ['userId', 'scenarioFingerprint', 'solutionFingerprint'], ['userId', 'pilotSpaceId', 'scenarioFingerprint'], ['userId', 'pilotSpaceId', 'solutionFingerprint'], ['userId', 'pilotSpaceId', 'scenarioFingerprint', 'solutionFingerprint']] },
  { table: 'learnAssessmentCatalogs', retention: 'owner_inventory', export: 'metadata_only', voidDeletion: 'preserve', threadDeletion: 'preserve', indexes: [] },
] as const satisfies readonly Entry[]

export type LearnMeasurementCollection = typeof LEARN_MEASUREMENT_STORAGE_MANIFEST[number]['table']
export function learnMeasurementIndexName(table: string, fields: readonly string[]) {
  const name = `by_${fields.map(field => field.replaceAll('.', '_')).join('_and_')}`
  if (table === 'learnMeasurementDueWork' && name === 'by_userId_and_pilotScoped') return 'by_owner_pilot'
  if (table === 'learnAssessmentOpportunities' && name === 'by_userId_and_todayAdmission_and_contextPins_canvas_planVersion_and_purpose_kind_and_phase_and_closeAt_and_delayedCheckId')
    return 'byUserIdTodayAdmissionPlanVersionKindPhaseCloseAtDelayedCheckId'
  if (table === 'learnAssessmentOpportunities' && name === 'by_userId_and_todayAdmission_and_phase_and_purpose_kind_and_closeAt')
    return 'by_userId_todayAdmission_phase_purpose_kind_closeAt'
  if (table === 'learnAssessmentOpportunities' && name === 'by_userId_and_learningVoidId_and_contextPins_studyPlanId_and_workPlanPinId_and_contextPins_kind_and_phase')
    return 'userIdLearningVoidIdStudyPlanIdWorkPlanPinIdContextKindPhase'
  if (table === 'learnAssessmentOpportunities' && name === 'by_todayAdmission_and_workPlanPinId_and_phase_and_contextPins_kind_and_purpose_kind_and_closeAt')
    return 'byTodayAdmissionWorkPlanPinIdPhaseContextKindPurposeKindCloseAt'
  if (table === 'learnMeasurementReportRuns') {
    if (name === 'by_userId_and_cohortVersion_and_epoch_and_approvalDigest_and_status_and_enrollmentStartAt_and_enrollmentEndAt_and_codeVersion_and_cutoff') {
      return 'by_userId_cohort_epoch_approvalDigest_status_range_code_cutoff'
    }
    if (name === 'by_userId_and_cohortVersion_and_epoch_and_approvalDigest_and_status_and_progressDeadlineAt') {
      return 'by_userId_cohort_epoch_approvalDigest_status_progressDeadlineAt'
    }
  }
  if (table === 'learnResponses' && name === 'by_userId_and_flow_and_assessmentPins_kind_and_pilotScoped_and_acceptedAt')
    return 'by_owner_flow_assessmentKind_pilotScoped_acceptedAt'
  if (table === 'learnAssessmentOpportunities') {
    if (name === 'by_userId_and_contextPins_canvas_planVersion_and_purpose_kind_and_phase_and_closeAt_and_delayedCheckId')
      return 'by_userId_canvasPlan_purpose_phase_closeAt_delayedCheckId'
    if (name === 'by_userId_and_pilotScoped_and_contextPins_canvas_planVersion_and_purpose_kind_and_phase_and_closeAt_and_delayedCheckId')
      return 'by_owner_pilot_canvasPlan_purpose_phase_closeAt_delayedCheckId'
    if (name === 'by_userId_and_pilotScoped_and_phase_and_closeAt') return 'by_owner_pilot_phase_closeAt'
    if (name === 'by_userId_and_phase_and_pilotLearnerCancelledAt_and_closeAt') return 'by_userId_phase_pilotLearnerCancelledAt_closeAt'
    if (name === 'by_userId_and_pilotScoped_and_phase_and_pilotLearnerCancelledAt_and_closeAt') return 'by_userId_pilotScoped_phase_pilotLearnerCancelledAt_closeAt'
    if (name === 'by_userId_and_pilotScoped_and_pilotLearnerCancelledAt_and_phase_and_openAt_and_delayedCheckId')
      return 'by_owner_pilot_cancelled_phase_openAt_delayedCheckId'
  }
  if (table === 'learnAssessmentCases' && name === 'by_userId_and_pilotSpaceId_and_scenarioFingerprint_and_solutionFingerprint')
    return 'by_userId_pilotSpaceId_scenarioFingerprint_solutionFingerprint'
  return name
}
export const LEARN_MEASUREMENT_COLLECTIONS = LEARN_MEASUREMENT_STORAGE_MANIFEST.map(entry => entry.table)
export function isLearnMeasurementCollection(value: string): value is LearnMeasurementCollection {
  return LEARN_MEASUREMENT_COLLECTIONS.some(table => table === value)
}

export const LEARN_MEASUREMENT_SOURCE_REGISTRATIONS = [
  { table: 'learnPostSealSourceLinks', field: 'dependency.sourceSnapshotId', index: 'by_userId_and_dependency_sourceSnapshotId_and_invalidatedAt' },
  { table: 'learnPostSealSourceLinks', field: 'dependency.sourceExcerptId', index: 'by_userId_and_dependency_sourceExcerptId_and_invalidatedAt' },
  { table: 'learnPostSealSourceLinks', field: 'dependency.documentId', index: 'by_userId_and_dependency_documentId_and_invalidatedAt' },
  { table: 'learnPostSealSourceLinks', field: 'dependency.folderId', index: 'by_userId_and_dependency_folderId_and_invalidatedAt' },
  { table: 'learnArtifactSourceLinks', field: 'dependency.sourceSnapshotId', index: 'by_userId_and_dependency_sourceSnapshotId_and_invalidatedAt' },
  { table: 'learnArtifactSourceLinks', field: 'dependency.sourceExcerptId', index: 'by_userId_and_dependency_sourceExcerptId_and_invalidatedAt' },
  { table: 'learnArtifactSourceLinks', field: 'dependency.documentId', index: 'by_userId_and_dependency_documentId_and_invalidatedAt' },
  { table: 'learnArtifactSourceLinks', field: 'dependency.folderId', index: 'by_userId_and_dependency_folderId_and_invalidatedAt' },
  { table: 'learnMeasurementSupports', field: 'sourceSnapshotId', index: 'by_userId_and_sourceSnapshotId_and_invalidatedAt' },
  { table: 'learnMeasurementSupports', field: 'sourceExcerptId', index: 'by_userId_and_sourceExcerptId_and_invalidatedAt' },
  { table: 'learnResponseEvidenceLinks', field: 'dependency.sourceSnapshotId', index: 'by_userId_and_dependency_sourceSnapshotId_and_invalidatedAt' },
  { table: 'learnResponseEvidenceLinks', field: 'dependency.documentId', index: 'by_userId_and_dependency_documentId_and_invalidatedAt' },
  { table: 'learnResponseEvidenceLinks', field: 'dependency.folderId', index: 'by_userId_and_dependency_folderId_and_invalidatedAt' },
] as const


export const LEARN_ARTIFACT_INTERJECTION_REGISTRATIONS = [
  { kind: 'audio_interjection', table: 'audioOverviewInterjections', parentField: 'audioOverviewId', sourceRecordField: 'taskId', key: 'whole', questionAuthority: 'owner', answerClassification: 'teaching' },
  { kind: 'audio_interjection_v2', table: 'audioOverviewInterjectionsV2', parentField: 'audioOverviewId', sourceRecordField: 'sourceManifestId', key: 'whole', questionAuthority: 'owner', answerClassification: 'teaching' },
] as const
