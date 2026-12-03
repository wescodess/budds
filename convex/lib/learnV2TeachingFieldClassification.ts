type WorkField = Readonly<{
  slice: 3 | 4 | 5 | 6
  field: 'teachingExecutionRef'
  export: 'withheld'
}>

// Slices adding these fields apply this policy to their existing export surface.
// Treatment work is stamped while baseline work stays unstamped, so exporting an
// epoch ID on stamped rows would reveal the arm by presence alone (#644 item 33).
// Withhold every D1 stamp field from learner exports unless both arms emit an
// arm-blind opaque label under an approved future export contract.
export const LEARN_TEACHING_FIELD_CLASSIFICATION = Object.freeze({
  users: Object.freeze({ slice: 2, field: 'learnTeachingMembership', export: 'withheld' }),
  learningVoids: Object.freeze({ slice: 3, field: 'teachingExecutionRef', export: 'withheld' }),
  learnBlueprintRevisions: Object.freeze({ slice: 3, field: 'teachingExecutionRef', export: 'withheld' }),
  learnLifecycleReceipts: Object.freeze({ slice: 3, field: 'teachingExecutionRef', export: 'withheld' }),
  learningThreads: Object.freeze({ slice: 3, field: 'teachingExecutionRef', export: 'withheld' }),
  learningThreadActivities: Object.freeze({ slice: 3, field: 'teachingExecutionRef', export: 'withheld' }),
  learnActivityCommandReceipts: Object.freeze({ slice: 3, field: 'teachingExecutionRef', export: 'withheld' }),
  studyPlans: Object.freeze({ slice: 4, field: 'teachingExecutionRef', export: 'withheld' }),
  studyPlanRevisions: Object.freeze({ slice: 4, field: 'teachingExecutionRef', export: 'withheld' }),
  studySessions: Object.freeze({ slice: 4, field: 'teachingExecutionRef', export: 'withheld' }),
  sessionContent: Object.freeze({ slice: 4, field: 'teachingExecutionRef', export: 'withheld' }),
  learnPlanCommandReceipts: Object.freeze({ slice: 4, field: 'teachingExecutionRef', export: 'withheld' }),
  learnJobs: Object.freeze({ slice: 4, field: 'teachingExecutionRef', export: 'withheld' }),
  learnSessionStates: Object.freeze({ slice: 4, field: 'teachingExecutionRef', export: 'withheld' }),
  masteryAttempts: Object.freeze({ slice: 5, field: 'teachingExecutionRef', export: 'withheld' }),
  learnPlanWorkPins: Object.freeze({ slice: 5, field: 'teachingExecutionRef', export: 'withheld' }),
  learnAssessmentOpportunities: Object.freeze({ slice: 5, field: 'teachingExecutionRef', export: 'withheld' }),
  learnResponseSlots: Object.freeze({ slice: 5, field: 'teachingExecutionRef', export: 'withheld' }),
  learnResponses: Object.freeze({ slice: 5, field: 'teachingExecutionRef', export: 'withheld' }),
  learnResponseCommandReceipts: Object.freeze({ slice: 5, field: 'teachingExecutionRef', export: 'withheld' }),
  learnAssessmentExposures: Object.freeze({ slice: 5, field: 'teachingExecutionRef', export: 'withheld' }),
  learnScoringExecutions: Object.freeze({ slice: 5, field: 'teachingExecutionRef', export: 'withheld' }),
  learnMeasurementDueWork: Object.freeze({ slice: 5, field: 'teachingExecutionRef', export: 'withheld' }),
  learnPostSealTeachingSources: Object.freeze({ slice: 6, field: 'teachingExecutionRef', export: 'withheld' }),
  learnPostSealPracticeBindings: Object.freeze({ slice: 6, field: 'teachingExecutionRef', export: 'withheld' }),
  learnPostSealHelpReceipts: Object.freeze({ slice: 6, field: 'teachingExecutionRef', export: 'withheld' }),
} as const satisfies Record<string, WorkField | {
  readonly slice: 2
  readonly field: 'learnTeachingMembership'
  readonly export: 'withheld'
}>)
