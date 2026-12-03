type WorkField = Readonly<{
  slice: 3 | 4 | 5 | 6
  field: 'teachingExecutionRef'
  export: 'opaque_epoch_id' | 'withheld'
}>

// Slices adding these fields apply this policy to their existing export surface.
// The user stamp is withheld in full. Owner metadata may carry its opaque epoch ID.
export const LEARN_TEACHING_FIELD_CLASSIFICATION = {
  users: { slice: 2, field: 'learnTeachingMembership', export: 'withheld' },
  learningVoids: { slice: 3, field: 'teachingExecutionRef', export: 'opaque_epoch_id' },
  learnBlueprintRevisions: { slice: 3, field: 'teachingExecutionRef', export: 'opaque_epoch_id' },
  learnLifecycleReceipts: { slice: 3, field: 'teachingExecutionRef', export: 'opaque_epoch_id' },
  learningThreads: { slice: 3, field: 'teachingExecutionRef', export: 'opaque_epoch_id' },
  learningThreadActivities: { slice: 3, field: 'teachingExecutionRef', export: 'opaque_epoch_id' },
  learnActivityCommandReceipts: { slice: 3, field: 'teachingExecutionRef', export: 'opaque_epoch_id' },
  studyPlans: { slice: 4, field: 'teachingExecutionRef', export: 'opaque_epoch_id' },
  studyPlanRevisions: { slice: 4, field: 'teachingExecutionRef', export: 'opaque_epoch_id' },
  studySessions: { slice: 4, field: 'teachingExecutionRef', export: 'opaque_epoch_id' },
  sessionContent: { slice: 4, field: 'teachingExecutionRef', export: 'opaque_epoch_id' },
  learnPlanCommandReceipts: { slice: 4, field: 'teachingExecutionRef', export: 'opaque_epoch_id' },
  learnJobs: { slice: 4, field: 'teachingExecutionRef', export: 'withheld' },
  learnSessionStates: { slice: 4, field: 'teachingExecutionRef', export: 'withheld' },
  masteryAttempts: { slice: 5, field: 'teachingExecutionRef', export: 'opaque_epoch_id' },
  learnPlanWorkPins: { slice: 5, field: 'teachingExecutionRef', export: 'withheld' },
  learnAssessmentOpportunities: { slice: 5, field: 'teachingExecutionRef', export: 'opaque_epoch_id' },
  learnResponseSlots: { slice: 5, field: 'teachingExecutionRef', export: 'opaque_epoch_id' },
  learnResponses: { slice: 5, field: 'teachingExecutionRef', export: 'opaque_epoch_id' },
  learnResponseCommandReceipts: { slice: 5, field: 'teachingExecutionRef', export: 'opaque_epoch_id' },
  learnAssessmentExposures: { slice: 5, field: 'teachingExecutionRef', export: 'opaque_epoch_id' },
  learnScoringExecutions: { slice: 5, field: 'teachingExecutionRef', export: 'withheld' },
  learnMeasurementDueWork: { slice: 5, field: 'teachingExecutionRef', export: 'withheld' },
  learnPostSealTeachingSources: { slice: 6, field: 'teachingExecutionRef', export: 'opaque_epoch_id' },
  learnPostSealPracticeBindings: { slice: 6, field: 'teachingExecutionRef', export: 'opaque_epoch_id' },
  learnPostSealHelpReceipts: { slice: 6, field: 'teachingExecutionRef', export: 'opaque_epoch_id' },
} as const satisfies Record<string, WorkField | {
  readonly slice: 2
  readonly field: 'learnTeachingMembership'
  readonly export: 'withheld'
}>
