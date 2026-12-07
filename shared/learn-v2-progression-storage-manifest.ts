import { v } from 'convex/values'
import { learnTerminalDispositionValidator } from './learn-v2-assistance'
import { learnMeasurementIndexName } from './learn-v2-measurement-storage-manifest'
import {
  LEARN_V2_PREREQUISITE_READINESS_VERSION,
  LEARN_V2_READINESS_SNAPSHOT_VERSION,
  learnReadinessAncestorProofValidator,
  learnReadinessSnapshotEvidenceStatusValidator,
} from './learn-v2-prerequisites'

export const LEARN_PROGRESSION_STORAGE_VERSION = 'learn-v2.progression-storage.v1' as const
export const LEARN_V2_REVISION_REPLACEMENT_VERSION = 'learn-v2.revision-replacement.v1' as const

export const LEARN_PROGRESSION_STORAGE_LIMITS = {
  cleanupBatchSize: 8,
  maxActiveProtectedWorkRead: 64,
  maxActiveObligationsRead: 64,
  maxReadinessAncestors: 14,
  maxReadinessSourceSnapshots: 64,
} as const

// Optional internal treatment-epoch pin for Phase D progression records.
// Distinct from D1's frozen teachingExecutionRef classification and strictly withheld from exports.
export const learnProgressionEpochPinValidator = v.object({
  version: v.literal('learn-v2.teaching-execution.v1'),
  kind: v.literal('treatment'),
  epochId: v.string(),
  digest: v.string(),
})

export const learnVoidReplacementGuardEventKindValidator = v.union(
  v.literal('initialized'),
  v.literal('protected_work_registered'),
  v.literal('protected_work_settled'),
  v.literal('obligation_registered'),
  v.literal('obligation_materialized'),
  v.literal('obligation_settled'),
  v.literal('readiness_admitted'),
  v.literal('blueprint_replacement_committed'),
  v.literal('plan_reflow_committed'),
)

export const learnProtectedWorkKindValidator = v.union(
  v.literal('admitted_session'),
  v.literal('opened_assessment'),
  v.literal('sealed_submission'),
  v.literal('calibration_scoring'),
)

export const learnEarnedObligationKindValidator = v.union(
  v.literal('retained_check'),
  v.literal('measurement_cold'),
  v.literal('measurement_day7'),
  v.literal('measurement_day30'),
)

export const learnVoidReplacementGuardFields = {
  userId: v.string(),
  learningVoidId: v.id('learningVoids'),
  guardRevision: v.number(),
  trackingMode: v.union(v.literal('indexed_v1'), v.literal('legacy_unverified')),
  lastEventKind: learnVoidReplacementGuardEventKindValidator,
  createdAt: v.number(),
  updatedAt: v.number(),
}

export const learnProtectedWorkLinkFields = {
  userId: v.string(),
  learningVoidId: v.id('learningVoids'),
  blueprintRevisionId: v.id('learnBlueprintRevisions'),
  studyPlanId: v.optional(v.id('studyPlans')),
  studyPlanRevisionId: v.optional(v.id('studyPlanRevisions')),
  workKind: learnProtectedWorkKindValidator,
  status: v.union(v.literal('active'), v.literal('terminal')),
  terminalDisposition: v.optional(learnTerminalDispositionValidator),
  studySessionId: v.optional(v.id('studySessions')),
  assessmentOpportunityId: v.optional(v.id('learnAssessmentOpportunities')),
  submissionId: v.optional(v.id('learnResponses')),
  scoringJobId: v.optional(v.id('learnJobs')),
  guardRevision: v.number(),
  teachingEpochPin: v.optional(learnProgressionEpochPinValidator),
  createdAt: v.number(),
  updatedAt: v.number(),
  terminalizedAt: v.optional(v.number()),
}

export const learnEarnedObligationFields = {
  userId: v.string(),
  learningVoidId: v.id('learningVoids'),
  blueprintRevisionId: v.id('learnBlueprintRevisions'),
  objectiveId: v.id('learnObjectives'),
  studyPlanId: v.optional(v.id('studyPlans')),
  obligationKind: learnEarnedObligationKindValidator,
  status: v.union(v.literal('earned_unmaterialized'), v.literal('materialized'), v.literal('terminal')),
  terminalDisposition: v.optional(learnTerminalDispositionValidator),
  basisAttemptId: v.optional(v.id('masteryAttempts')),
  assignmentId: v.optional(v.id('learnMeasurementAssignments')),
  assessmentOpportunityId: v.optional(v.id('learnAssessmentOpportunities')),
  studySessionId: v.optional(v.id('studySessions')),
  firstIndependentLocalDate: v.optional(v.string()),
  timezone: v.optional(v.string()),
  horizonDays: v.optional(v.union(v.literal(7), v.literal(30))),
  openAt: v.optional(v.number()),
  closeAt: v.optional(v.number()),
  guardRevision: v.number(),
  teachingEpochPin: v.optional(learnProgressionEpochPinValidator),
  createdAt: v.number(),
  updatedAt: v.number(),
  terminalizedAt: v.optional(v.number()),
}

export const learnReadinessSnapshotFields = {
  userId: v.string(),
  learningVoidId: v.id('learningVoids'),
  blueprintRevisionId: v.id('learnBlueprintRevisions'),
  blueprintRecordRevision: v.number(),
  studyPlanRevisionId: v.id('studyPlanRevisions'),
  studySessionId: v.id('studySessions'),
  primaryObjectiveId: v.id('learnObjectives'),
  sessionContentId: v.id('sessionContent'),
  contentRevision: v.number(),
  version: v.literal(LEARN_V2_READINESS_SNAPSHOT_VERSION),
  predicateVersion: v.literal(LEARN_V2_PREREQUISITE_READINESS_VERSION),
  graphDigest: v.string(),
  observedAncestors: v.array(learnReadinessAncestorProofValidator),
  sourceSnapshotIds: v.array(v.id('learnSourceSnapshots')),
  evidenceStatus: learnReadinessSnapshotEvidenceStatusValidator,
  invalidatedAt: v.optional(v.number()),
  teachingEpochPin: v.optional(learnProgressionEpochPinValidator),
  admittedAt: v.number(),
  createdAt: v.number(),
}

export const learnReadinessSnapshotSourceFields = {
  userId: v.string(),
  learningVoidId: v.id('learningVoids'),
  snapshotId: v.id('learnReadinessSnapshots'),
  sourceSnapshotId: v.id('learnSourceSnapshots'),
  invalidatedAt: v.optional(v.number()),
  createdAt: v.number(),
}

export const learnRevisionHandoffReceiptFields = {
  userId: v.string(),
  learningVoidId: v.id('learningVoids'),
  command: v.union(v.literal('blueprint_replacement'), v.literal('plan_reflow')),
  policyVersion: v.literal(LEARN_V2_REVISION_REPLACEMENT_VERSION),
  idempotencyKeyHash: v.string(),
  requestDigest: v.string(),
  expectedGuardRevision: v.number(),
  committedGuardRevision: v.number(),
  previousBlueprintRevisionId: v.optional(v.id('learnBlueprintRevisions')),
  nextBlueprintRevisionId: v.optional(v.id('learnBlueprintRevisions')),
  previousPlanRevisionId: v.optional(v.id('studyPlanRevisions')),
  nextPlanRevisionId: v.optional(v.id('studyPlanRevisions')),
  teachingEpochPin: v.optional(learnProgressionEpochPinValidator),
  createdAt: v.number(),
}

type ProgressionStorageEntry = {
  table: string
  parentField: string
  parentIndex: string
  retention: 'evidence_identity' | 'response_receipt' | 'operational_job' | 'response_history'
  export: 'metadata_only'
  withheldFields: readonly string[]
  voidDeletion: 'delete'
  accountDeletion: 'delete'
  sourcePurge?: 'invalidate_snapshot'
  indexes: readonly (readonly string[])[]
}

// Child-first order defines bounded Learning Void and account cleanup order (batches of 8).
export const LEARN_PROGRESSION_STORAGE_MANIFEST = [
  {
    table: 'learnReadinessSnapshotSources',
    parentField: 'snapshotId',
    parentIndex: 'by_userId_and_snapshotId',
    retention: 'evidence_identity',
    export: 'metadata_only',
    withheldFields: ['sourceSnapshotId'],
    voidDeletion: 'delete',
    accountDeletion: 'delete',
    sourcePurge: 'invalidate_snapshot',
    indexes: [
      ['userId', 'learningVoidId'],
      ['userId', 'snapshotId'],
      ['userId', 'sourceSnapshotId', 'invalidatedAt'],
    ],
  },
  {
    table: 'learnReadinessSnapshots',
    parentField: 'studySessionId',
    parentIndex: 'by_userId_and_studySessionId',
    retention: 'evidence_identity',
    export: 'metadata_only',
    withheldFields: ['teachingEpochPin', 'graphDigest', 'observedAncestors', 'sourceSnapshotIds'],
    voidDeletion: 'delete',
    accountDeletion: 'delete',
    sourcePurge: 'invalidate_snapshot',
    indexes: [
      ['userId', 'learningVoidId'],
      ['userId', 'studySessionId'],
      ['userId', 'blueprintRevisionId'],
    ],
  },
  {
    table: 'learnRevisionHandoffReceipts',
    parentField: 'learningVoidId',
    parentIndex: 'by_userId_and_learningVoidId',
    retention: 'response_receipt',
    export: 'metadata_only',
    withheldFields: ['teachingEpochPin', 'idempotencyKeyHash', 'requestDigest'],
    voidDeletion: 'delete',
    accountDeletion: 'delete',
    indexes: [
      ['userId', 'learningVoidId'],
      ['userId', 'idempotencyKeyHash'],
    ],
  },
  {
    table: 'learnProtectedWorkLinks',
    parentField: 'learningVoidId',
    parentIndex: 'by_userId_and_learningVoidId',
    retention: 'operational_job',
    export: 'metadata_only',
    withheldFields: ['teachingEpochPin'],
    voidDeletion: 'delete',
    accountDeletion: 'delete',
    indexes: [
      ['userId', 'learningVoidId'],
      ['userId', 'learningVoidId', 'status'],
      ['userId', 'studySessionId'],
      ['userId', 'assessmentOpportunityId'],
      ['userId', 'submissionId'],
    ],
  },
  {
    table: 'learnEarnedObligations',
    parentField: 'learningVoidId',
    parentIndex: 'by_userId_and_learningVoidId',
    retention: 'response_history',
    export: 'metadata_only',
    withheldFields: ['teachingEpochPin'],
    voidDeletion: 'delete',
    accountDeletion: 'delete',
    indexes: [
      ['userId', 'learningVoidId'],
      ['userId', 'learningVoidId', 'status'],
      ['userId', 'blueprintRevisionId', 'status'],
      ['userId', 'assessmentOpportunityId'],
      ['userId', 'assignmentId'],
    ],
  },
  {
    table: 'learnVoidReplacementGuards',
    parentField: 'learningVoidId',
    parentIndex: 'by_userId_and_learningVoidId',
    retention: 'operational_job',
    export: 'metadata_only',
    withheldFields: [],
    voidDeletion: 'delete',
    accountDeletion: 'delete',
    indexes: [
      ['userId', 'learningVoidId'],
    ],
  },
] as const satisfies readonly ProgressionStorageEntry[]

export type LearnProgressionCollection = typeof LEARN_PROGRESSION_STORAGE_MANIFEST[number]['table']
export const LEARN_PROGRESSION_COLLECTIONS: readonly LearnProgressionCollection[] = [
  'learnReadinessSnapshotSources',
  'learnReadinessSnapshots',
  'learnRevisionHandoffReceipts',
  'learnProtectedWorkLinks',
  'learnEarnedObligations',
  'learnVoidReplacementGuards',
] as const

export function isLearnProgressionCollection(value: string): value is LearnProgressionCollection {
  return LEARN_PROGRESSION_COLLECTIONS.some(table => table === value)
}

export function learnProgressionIndexName(table: string, fields: readonly string[]) {
  return learnMeasurementIndexName(table, fields)
}
