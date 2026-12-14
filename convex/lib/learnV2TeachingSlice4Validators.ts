import { v } from 'convex/values'
import { adaptiveFixedNextPlanValidator, adaptiveOverrideOptionValidator } from '../../shared/learn-adaptive-controls'
import { learnV2AssessmentContractV2Validator } from '../../shared/learn-v2-mastery-ladder'
import { learnSessionAdmissionBlockValidator } from '../../shared/learn-v2-prerequisites'
import { learnCanvasTeachingAvailableValidator, learnTodayTeachingAvailableValidator } from './learnV2PhaseDTeachingValidators'

const disclosureLiterals = <const T extends string>(values: readonly T[]) => v.union(...values.map(value => v.literal(value)))
const adaptiveIntent = disclosureLiterals(['understand', 'prepare', 'build', 'master', 'refresh', 'explore'])
const adaptiveActivityStatus = disclosureLiterals(['eligible', 'started', 'submitted', 'scoring', 'feedback', 'reconciling', 'blocked', 'replaced', 'ended'])
const adaptiveFallback = v.object({
  version: v.literal('learn-adaptive.text-card-fallback.v1'),
  kind: v.literal('text_card'),
  title: v.string(),
  body: v.string(),
  primaryAction: v.object({ type: v.literal('continue_safe'), label: v.string() }),
  testId: v.literal('learn-activity-fallback'),
})
const adaptiveControls = v.object({
  reasonText: v.object({ version: v.literal('learn-adaptive.reason-text.v1'), purpose: v.string(), text: v.string() }),
  selected: v.union(adaptiveOverrideOptionValidator, v.null()),
  fixedNextPlan: v.union(adaptiveFixedNextPlanValidator, v.null()),
  options: v.array(v.object({
    key: adaptiveOverrideOptionValidator,
    label: v.string(),
    available: v.boolean(),
    unavailableReason: v.union(disclosureLiterals(['state', 'evidence', 'mastery', 'policy']), v.null()),
  })),
})

export const GOOGLE_CALENDAR_EVENTS_URL = 'https://www.googleapis.com/calendar/v3/calendars/primary/events'
export const GOOGLE_CALENDAR_FREE_BUSY_URL = 'https://www.googleapis.com/calendar/v3/freeBusy'
export const BLUEPRINT_INTENT_VERSION = 'learn-v2.blueprint-intent.v1' as const

export const blueprintModeValidator = v.union(v.literal('understand'), v.literal('prepare'), v.literal('apply'))
export const blueprintDepthValidator = v.union(v.literal('overview'), v.literal('working'), v.literal('deep'))
export const blueprintSourcePolicyValidator = v.union(v.literal('folder_only'), v.literal('folder_plus_web'), v.literal('web_only'))
export const blueprintSessionMinutesValidator = v.union(v.literal(15), v.literal(20), v.literal(25), v.literal(30), v.literal(45), v.literal(60))

export const blueprintJobViewValidator = v.object({
  _id: v.id('learnJobs'),
  blueprintRevisionId: v.union(v.id('learnBlueprintRevisions'), v.null()),
  status: v.string(),
  revision: v.number(),
  attempts: v.number(),
  terminalReason: v.union(v.string(), v.null()),
  createdAt: v.number(),
  updatedAt: v.number(),
})

export const blueprintIntentOutcomeValidator = v.object({
  blueprintRevisionId: v.id('learnBlueprintRevisions'),
  recordRevision: v.number(),
  intent: v.object({
    version: v.literal(BLUEPRINT_INTENT_VERSION),
    desiredOutcome: v.string(),
    mode: blueprintModeValidator,
    desiredDepth: blueprintDepthValidator,
    sourcePolicy: blueprintSourcePolicyValidator,
    targetLocalDate: v.union(v.string(), v.null()),
    sessionMinutes: blueprintSessionMinutesValidator,
  }),
  replayed: v.boolean(),
})

export const mapEditCandidateValidator = v.object({
  version: v.literal('learn-v2.blueprint-candidate.v1'),
  generatorVersion: v.string(),
  milestones: v.array(v.object({ key: v.string(), order: v.number(), title: v.string(), description: v.optional(v.string()) })),
  objectives: v.array(v.object({
    key: v.string(),
    milestoneKey: v.string(),
    order: v.number(),
    title: v.string(),
    capability: v.string(),
    estimatedMinutes: v.number(),
    depth: v.optional(v.union(v.literal('foundational'), v.literal('working'), v.literal('advanced'))),
    coverage: v.union(v.literal('strong'), v.literal('partial'), v.literal('gap')),
    gapReason: v.optional(v.string()),
    sourceSnapshotIds: v.array(v.id('learnSourceSnapshots')),
    gapSourceSnapshotIds: v.optional(v.array(v.id('learnSourceSnapshots'))),
    prerequisiteObjectiveKeys: v.array(v.string()),
    splitFromObjectiveKey: v.optional(v.string()),
  })),
})

export const schedulingReceiptValidator = v.object({
  _id: v.optional(v.union(v.id('studyPlanRevisions'), v.id('studySessions'))),
  status: v.optional(v.union(v.literal('draft'), v.literal('accepted'), v.literal('missed'), v.literal('unavailable'))),
  reasonCode: v.optional(v.union(v.literal('evidence_unavailable'), v.literal('live_measurement_work'))),
  revision: v.optional(v.number()),
  recordRevision: v.optional(v.number()),
  feasibility: v.optional(v.union(v.literal('feasible'), v.literal('infeasible'))),
  schedulerVersion: v.optional(v.string()),
  reasonCodes: v.optional(v.array(v.string())),
  parentRevisionId: v.optional(v.id('studyPlanRevisions')),
  voidStatus: v.optional(v.literal('scheduled')),
  sessionCount: v.optional(v.number()),
  missedSessionIds: v.optional(v.array(v.id('studySessions'))),
  successorPlanRevisionId: v.optional(v.id('studyPlanRevisions')),
  changedSessionIds: v.optional(v.array(v.string())),
  preservedSessionIds: v.optional(v.array(v.string())),
})

export const schedulingInputValidator = v.object({
  version: v.literal('learn-v2.schedule-input.v1'),
  timezone: v.string(),
  startLocalDate: v.string(),
  targetLocalDate: v.union(v.string(), v.null()),
  sessionMinutes: v.number(),
  minRestMinutes: v.number(),
  availability: v.array(v.object({ weekday: v.number(), start: v.string(), end: v.string() })),
  blackoutDates: v.array(v.string()),
  reviewIntervalsDays: v.array(v.number()),
})

export const calendarConnectionDocValidator = v.object({
  _id: v.id('calendarConnections'),
  _creationTime: v.number(),
  userId: v.string(),
  provider: v.literal('google'),
  accessToken: v.string(),
  refreshToken: v.string(),
  expiresAt: v.number(),
  timezone: v.string(),
  status: v.union(v.literal('connected'), v.literal('disconnecting'), v.literal('disconnected')),
  connectedAt: v.number(),
  disconnectLeaseToken: v.optional(v.string()),
  disconnectLeaseExpiresAt: v.optional(v.number()),
  disconnectAttempts: v.optional(v.number()),
  disconnectDeletedCount: v.optional(v.number()),
  disconnectLastError: v.optional(v.string()),
  disconnectUpdatedAt: v.optional(v.number()),
  disconnectRevokeStartedAt: v.optional(v.number()),
  grantedScopes: v.optional(v.array(v.string())),
  learnV2ConsentVersion: v.optional(v.literal(1)),
  calendarSlotWatermark: v.optional(v.number()),
  learnV2SyncToken: v.optional(v.string()),
  learnV2SyncPageToken: v.optional(v.string()),
  learnV2SyncFullResync: v.optional(v.boolean()),
  learnV2SyncQueryVersion: v.optional(v.literal(1)),
  learnV2WatchChannelId: v.optional(v.string()),
  learnV2WatchResourceId: v.optional(v.string()),
  learnV2WatchTokenHash: v.optional(v.string()),
  learnV2WatchExpiresAt: v.optional(v.number()),
  learnV2WatchLeaseToken: v.optional(v.string()),
  learnV2WatchLeaseExpiresAt: v.optional(v.number()),
  learnV2AttentionRequiredAt: v.optional(v.number()),
  learnV2AttentionReason: v.optional(v.union(v.literal('token_expired'), v.literal('revoked'), v.literal('scope_lost'))),
  preferences: v.optional(v.object({
    morningStart: v.string(),
    eveningEnd: v.string(),
    sessionMinutes: v.number(),
    preferredDays: v.array(v.string()),
  })),
})

export const learnDispatchSlotRouteSnapshotValidator = v.object({
  routingVersion: v.literal('learn-model-routing.v1'),
  mode: v.union(v.literal('legacy_passthrough'), v.literal('open_weight_default')),
  slot: v.union(v.literal('R2_session_content'), v.literal('R4_entailment_verifier')),
  lane: v.union(
    v.literal('lane1_open_default'),
    v.literal('lane2_local_bridge'),
    v.literal('lane3_remote_mcp'),
    v.literal('lane4_byok'),
  ),
  model: v.string(),
  maxOutputTokens: v.union(v.number(), v.null()),
  providerOrder: v.optional(v.array(v.string())),
  allowProviderFallbacks: v.optional(v.boolean()),
  denyProviderDataCollection: v.optional(v.boolean()),
  requireZeroDataRetention: v.optional(v.boolean()),
  collectLogPayload: v.optional(v.boolean()),
  reasoningEnabled: v.optional(v.boolean()),
  maxPricePer1M: v.optional(v.object({
    prompt: v.number(),
    completion: v.number(),
  })),
})

export const learnDispatchRouteSnapshotValidator = v.object({
  r2: v.optional(learnDispatchSlotRouteSnapshotValidator),
  r4: v.optional(learnDispatchSlotRouteSnapshotValidator),
})

export const treatmentSessionContentInputValidator = v.union(
  v.null(),
  v.object({ kind: v.literal('validated_item') }),
  v.object({
    kind: v.literal('provider'),
    providerEnabled: v.boolean(),
    model: v.union(v.string(), v.null()),
    modelRoutingVersion: v.optional(v.string()),
    phaseDJson: v.optional(v.string()),
    objective: v.object({
      title: v.string(),
      capability: v.string(),
      assessmentRubric: v.union(
        v.null(),
        v.string(),
        v.object({
          version: v.literal('learn-v2.assessment.v1'),
          kind: v.union(v.literal('machine_checkable'), v.literal('bounded_rubric')),
          responseFormat: v.union(v.literal('short_text'), v.literal('structured')),
          instructions: v.string(),
          passingScorePercent: v.literal(80),
          criteria: v.array(v.object({
            key: v.string(),
            description: v.string(),
            weightPercent: v.number(),
          })),
        }),
      ),
    }),
    sources: v.array(v.object({
      alias: v.string(),
      sourceSnapshotId: v.id('learnSourceSnapshots'),
      sourceExcerptId: v.id('learnSourceExcerpts'),
      excerpt: v.optional(v.string()),
      folderEvidence: v.optional(v.object({
        documentId: v.string(),
        contentHash: v.string(),
        sourceRevision: v.string(),
      })),
    })),
  }),
)

export const planChangeReasonValidator = v.union(
  v.literal('availability_changed'),
  v.literal('deadline_changed'),
  v.literal('session_length_changed'),
)

export const retrySessionContentResultValidator = v.object({
  status: v.literal('pending'),
  sessionRevision: v.number(),
  jobId: v.id('learnJobs'),
})

export const startStudySessionResultValidator = v.object({
  status: v.literal('in_progress'),
  sessionContentId: v.id('sessionContent'),
  sessionContentRevision: v.number(),
})

export const sessionContentSummaryValidator = v.object({
  _id: v.id('sessionContent'),
  studySessionId: v.id('studySessions'),
  studyPlanRevisionId: v.optional(v.id('studyPlanRevisions')),
  blueprintRevisionId: v.optional(v.id('learnBlueprintRevisions')),
  objectiveId: v.optional(v.id('learnObjectives')),
  revision: v.number(),
  status: v.union(v.literal('draft'), v.literal('ready'), v.literal('published'), v.literal('superseded')),
  blocks: v.array(v.object({
    _id: v.id('sessionContentBlocks'),
    sessionContentId: v.id('sessionContent'),
    order: v.number(),
    kind: v.string(),
    content: v.optional(v.string()),
  })),
  claims: v.array(v.object({
    _id: v.id('sessionContentClaims'),
    order: v.number(),
    claim: v.string(),
  })),
  supports: v.array(v.object({
    _id: v.id('learnClaimSupports'),
    sessionContentClaimId: v.id('sessionContentClaims'),
    sourceSnapshotId: v.optional(v.id('learnSourceSnapshots')),
    entailment: v.union(v.literal('entailed'), v.literal('not_entailed'), v.literal('not_evaluated')),
    conflictStatus: v.union(v.literal('clear'), v.literal('unresolved')),
    evidenceStatus: v.optional(v.union(v.literal('evidence_available'), v.literal('evidence_unavailable'))),
    verifierVersion: v.optional(v.string()),
    confidence: v.optional(v.number()),
  })),
  teachingProjection: v.optional(learnTodayTeachingAvailableValidator),
})

export const calendarProjectionStatusValidator = v.union(
  v.literal('pending_projection'),
  v.literal('reserving'),
  v.literal('creating'),
  v.literal('projected'),
  v.literal('failed'),
  v.literal('reconciliation_needed'),
  v.literal('disconnecting'),
)

export const calendarProjectionSummaryValidator = v.object({
  _id: v.id('calendarProjections'),
  studySessionId: v.id('studySessions'),
  status: calendarProjectionStatusValidator,
  pinnedPlanRevision: v.optional(v.number()),
  pinnedSessionRevision: v.optional(v.number()),
  projectedAt: v.optional(v.number()),
  updatedAt: v.optional(v.number()),
})

export const calendarProposalSummaryValidator = v.object({
  _id: v.id('calendarReconciliationProposals'),
  kind: v.union(v.literal('moved'), v.literal('deleted'), v.literal('conflict')),
  proposedStartAt: v.optional(v.number()),
  proposedEndAt: v.optional(v.number()),
  expiresAt: v.number(),
  createdAt: v.number(),
})

export const rejectCalendarProposalResultValidator = v.object({
  resolved: v.literal('rejected'),
})

export const treatmentProjectionInputValidator = v.union(
  v.object({ kind: v.literal('teaching_unavailable') }),
  v.object({
    kind: v.literal('unavailable'),
    reasonCode: v.literal('fixed_assessment_window'),
    studySessionId: v.id('studySessions'),
  }),
  v.object({
    kind: v.literal('ready'),
    connection: calendarConnectionDocValidator,
    session: v.object({
      _id: v.id('studySessions'),
      revision: v.number(),
      scheduledStartAt: v.number(),
      scheduledEndAt: v.optional(v.number()),
    }),
    plan: v.object({
      _id: v.id('studyPlanRevisions'),
      revision: v.number(),
    }),
    existing: v.union(
      v.null(),
      v.object({
        status: calendarProjectionStatusValidator,
        _creationTime: v.number(),
        updatedAt: v.optional(v.number()),
        providerCreateLeaseExpiresAt: v.optional(v.number()),
        providerCreateSettleAfter: v.optional(v.number()),
      }),
    ),
  }),
)

export const treatmentProjectionReservationValidator = v.union(
  v.object({ kind: v.literal('teaching_unavailable') }),
  v.object({
    kind: v.literal('unavailable'),
    reasonCode: v.literal('fixed_assessment_window'),
    studySessionId: v.id('studySessions'),
  }),
  v.object({ kind: v.literal('already_projected') }),
  v.object({ kind: v.literal('conflict') }),
  v.object({ kind: v.literal('busy') }),
  v.object({
    kind: v.literal('reserved'),
    projection: v.object({
      _id: v.id('calendarProjections'),
      externalEventId: v.string(),
      privateMetadata: v.string(),
    }),
  }),
)

export const projectSessionResultValidator = v.object({
  kind: v.union(
    v.literal('projected'),
    v.literal('already_projected'),
    v.literal('busy'),
    v.literal('conflict'),
    v.literal('unavailable'),
  ),
  studySessionId: v.id('studySessions'),
  reasonCode: v.optional(v.string()),
  scheduledStartAt: v.optional(v.number()),
  scheduledEndAt: v.optional(v.number()),
})

export const projectSessionOutcomeValidator = v.union(
  v.object({ status: v.literal('unavailable') }),
  v.object({
    status: v.literal('ok'),
    contract: v.literal('learn-v2.teaching.v1'),
    projection: projectSessionResultValidator,
  }),
)

export const treatmentSessionContentTransitionResultValidator = v.union(
  v.object({ kind: v.literal('unavailable') }),
  v.object({ kind: v.literal('skipped') }),
  v.object({ kind: v.literal('stale'), reason: v.literal('stale_brief_input') }),
  v.object({
    kind: v.literal('route_changed'),
    r2RouteSnapshot: v.optional(learnDispatchSlotRouteSnapshotValidator),
    r4RouteSnapshot: v.optional(learnDispatchSlotRouteSnapshotValidator),
    executionInputDigest: v.optional(v.string()),
  }),
  v.object({ kind: v.literal('blocked'), revision: v.optional(v.number()), reason: v.optional(v.string()) }),
  v.object({ kind: v.literal('leased'), leaseToken: v.string(), revision: v.number() }),
  v.object({ kind: v.literal('running'), revision: v.number() }),
  v.object({ kind: v.literal('ready'), sessionContentId: v.id('sessionContent') }),
  v.object({ kind: v.literal('generation_failed') }),
  v.object({ kind: v.literal('ok') }),
)

export const blueprintCandidateV2Validator = v.object({
  version: v.literal('learn-v2.blueprint-candidate.v1'),
  generatorVersion: v.string(),
  milestones: v.array(v.object({
    key: v.string(),
    order: v.number(),
    title: v.string(),
    description: v.optional(v.string()),
  })),
  objectives: v.array(v.object({
    key: v.string(),
    milestoneKey: v.string(),
    order: v.number(),
    title: v.string(),
    capability: v.string(),
    estimatedMinutes: v.number(),
    depth: v.optional(v.union(v.literal('foundational'), v.literal('working'), v.literal('advanced'))),
    coverage: v.union(v.literal('strong'), v.literal('partial'), v.literal('gap')),
    gapReason: v.optional(v.string()),
    sourceSnapshotIds: v.array(v.id('learnSourceSnapshots')),
    gapSourceSnapshotIds: v.optional(v.array(v.id('learnSourceSnapshots'))),
    prerequisiteObjectiveKeys: v.array(v.string()),
    assessmentContract: learnV2AssessmentContractV2Validator,
  })),
})

export const markTreatmentBlueprintDispatchResultValidator = v.union(
  v.object({ status: v.literal('unavailable') }),
  v.object({ status: v.literal('running') }),
  v.object({
    status: v.literal('blocked'),
    reason: v.union(
      v.literal('access_revoked'),
      v.literal('source_input_unavailable'),
      v.literal('source_set_changed'),
    ),
  }),
)

export const commitTreatmentBlueprintCandidateResultValidator = v.union(
  v.object({ status: v.literal('unavailable') }),
  v.object({
    status: v.literal('map_review'),
    jobId: v.id('learnJobs'),
    blueprintRevisionId: v.id('learnBlueprintRevisions'),
    replayed: v.boolean(),
  }),
)

export const treatmentTodayResultValidator = v.union(
  v.object({
    kind: v.literal('ready'),
    learningVoidId: v.optional(v.id('learningVoids')),
    sessionId: v.id('studySessions'),
    sessionRevision: v.number(),
    sessionStatus: v.union(v.literal('ready'), v.literal('in_progress')),
    contentRevision: v.number(),
    placementKind: v.union(v.literal('learning'), v.literal('retained_review')),
    assessmentPurpose: v.optional(v.union(
      v.literal('calibration'),
      v.literal('independent_application'),
      v.literal('retained_transfer'),
      v.literal('measurement_cold'),
      v.literal('measurement_delayed'),
    )),
    assessmentOpportunityId: v.optional(v.id('learnAssessmentOpportunities')),
    objectiveId: v.id('learnObjectives'),
    objectiveTitle: v.string(),
    objectiveCapability: v.union(v.string(), v.null()),
    estimatedMinutes: v.union(v.number(), v.null()),
    planRecordRevision: v.number(),
    blueprintRecordRevision: v.number(),
    scheduledStartAt: v.number(),
    scheduledEndAt: v.union(v.number(), v.null()),
    timezone: v.string(),
    nextScheduledAt: v.union(v.number(), v.null()),
    teachingProjection: v.optional(learnTodayTeachingAvailableValidator),
  }),
  v.object({
    kind: v.literal('blocked'),
    reason: v.string(),
    sessionId: v.id('studySessions'),
    sessionRevision: v.number(),
    canRetryGeneration: v.boolean(),
    nextScheduledAt: v.union(v.number(), v.null()),
  }),
  v.object({
    kind: v.literal('empty'),
    nextScheduledAt: v.union(v.number(), v.null()),
  }),
)

export const clarificationResolutionValidator = v.union(
  v.object({ kind: v.literal('answer'), answer: v.string() }),
  v.object({ kind: v.literal('skip') }),
)

export const initialDecisionValueValidator = v.object({
  decisionVersion: v.literal('learn-adaptive.initial-decision.v1'),
  status: disclosureLiterals(['not_required', 'pending', 'answered', 'skipped']),
  reasonCode: disclosureLiterals(['outcome_needed_for_first_move', 'declared_inputs_sufficient', 'evidence_requires_recovery']),
  continuationKind: disclosureLiterals(['ready_v2', 'standalone_non_factual', 'preparing_non_factual', 'evidence_recovery']),
  question: v.optional(v.object({ key: v.literal('useful_outcome'), templateVersion: v.literal('learn-adaptive.clarification-templates.v1'), prompt: v.string(), help: v.string() })),
})

export const initialDecisionSummaryValidator = v.object({
  ...initialDecisionValueValidator.fields,
  originalNeed: v.string(),
  outcome: v.string(),
  intent: adaptiveIntent,
  revision: v.number(),
})

const adaptiveCommandConflictValidator = v.object({
  kind: v.literal('conflict'),
  code: v.union(v.literal('stale_revision'), v.literal('duplicate_key'), v.literal('activity_boundary_changed')),
  expectedRevision: v.number(),
  actualRevision: v.number(),
  authority: v.literal('convex'),
})

const adaptiveCommandFailureValidator = v.object({
  kind: v.union(v.literal('denied'), v.literal('blocked'), v.literal('invalid')),
  code: v.string(),
  message: v.string(),
  retryable: v.boolean(),
})

export const initialDecisionCommandResultValidator = v.union(
  v.object({
    kind: v.literal('ok'),
    value: initialDecisionValueValidator,
    revision: v.number(),
    receiptId: v.string(),
  }),
  adaptiveCommandConflictValidator,
  adaptiveCommandFailureValidator,
)

export const setIntentCommandResultValidator = v.union(
  v.object({
    kind: v.literal('ok'),
    value: v.object({ intent: adaptiveIntent }),
    revision: v.number(),
    receiptId: v.string(),
  }),
  adaptiveCommandConflictValidator,
  adaptiveCommandFailureValidator,
)

const factualPrimitiveBase = {
  contractVersion: v.literal('learn-adaptive.activity-contract.v1'),
  rendererVersion: v.literal('learn-adaptive.renderer.v1'),
}

const evidenceIntegrityStateValidator = disclosureLiterals(['accepted', 'conflict', 'gap', 'stale', 'unavailable'])

const treatmentCanvasPrimitiveValidator = v.union(
  v.object({
    ...factualPrimitiveBase,
    type: v.literal('cited_explanation'),
    action: disclosureLiterals(['continue', 'inspect_source', 'ask_for_example']),
    testId: v.literal('learn-primitive-cited-explanation'),
    props: v.object({ heading: v.string(), explanation: v.string(), sourceRefs: v.array(v.string()) }),
  }),
  v.object({
    ...factualPrimitiveBase,
    type: v.literal('worked_example'),
    action: disclosureLiterals(['reveal_example', 'continue']),
    testId: v.literal('learn-primitive-worked-example'),
    props: v.object({ heading: v.string(), problem: v.string(), steps: v.array(v.string()), guidedConsequence: v.string(), sourceRefs: v.array(v.string()) }),
  }),
  v.object({
    ...factualPrimitiveBase,
    type: v.literal('independent_application'),
    action: disclosureLiterals(['submit_response', 'save_draft']),
    testId: v.literal('learn-primitive-independent-application'),
    props: v.object({ prompt: v.string(), responseFormat: disclosureLiterals(['short_text', 'long_text', 'structured']), draftPersistence: v.boolean() }),
  }),
  v.object({
    ...factualPrimitiveBase,
    type: v.literal('source_comparison'),
    action: disclosureLiterals(['choose_source', 'submit_comparison']),
    testId: v.literal('learn-primitive-source-comparison'),
    props: v.object({
      prompt: v.string(),
      sources: v.array(v.object({
        sourceRef: v.string(),
        label: v.string(),
        summary: v.string(),
        integrityState: evidenceIntegrityStateValidator,
      })),
    }),
  }),
)

export const treatmentCanvasSummaryValidator = v.object({
  status: disclosureLiterals(['ready', 'started', 'submitted', 'scoring', 'feedback', 'reconciling', 'blocked', 'paused']),
  ownerId: v.id('users'),
  thread: v.object({
    id: v.id('learningThreads'),
    outcome: v.string(),
    intent: adaptiveIntent,
    revision: v.number(),
  }),
  recoveryState: v.union(v.string(), v.null()),
  recoveryEvidenceIssue: v.union(v.literal('conflict'), v.literal('gap'), v.null()),
  recovery: v.union(v.object({ title: v.string(), body: v.string(), action: v.string() }), v.null()),
  readiness: v.optional(learnSessionAdmissionBlockValidator),
  teachingProjection: v.optional(learnCanvasTeachingAvailableValidator),
  activity: v.object({
    id: v.string(),
    status: adaptiveActivityStatus,
    purpose: v.string(),
    reasonCode: v.string(),
    planRevision: v.number(),
    draftKind: v.union(v.literal('source_comparison'), v.null()),
    evidenceScope: v.object({
      version: v.literal('learn-adaptive.canvas-evidence-scope.v1'),
      integrityState: disclosureLiterals(['accepted', 'blocked']),
      sourceRefs: v.array(v.string()),
    }),
    controls: adaptiveControls,
    primitive: v.union(treatmentCanvasPrimitiveValidator, v.null()),
    fallback: adaptiveFallback,
    requiredAction: v.object({ kind: v.string(), label: v.string() }),
  }),
  session: v.object({
    studySessionId: v.id('studySessions'),
    revision: v.number(),
    contentRevision: v.number(),
    planRecordRevision: v.number(),
    blueprintRecordRevision: v.number(),
    scheduledStartAt: v.number(),
    scheduledEndAt: v.union(v.number(), v.null()),
    timezone: v.string(),
  }),
  responsePrompt: v.union(v.string(), v.null()),
  savedResponse: v.union(v.object({ response: v.string(), confidence: v.number() }), v.null()),
})

const diagnosticNonFactualPrimitiveValidator = v.union(
  v.object({
    ...factualPrimitiveBase,
    type: v.literal('diagnostic_prompt'),
    action: v.literal('submit_response'),
    testId: v.literal('learn-primitive-diagnostic-prompt'),
    props: v.object({
      prompt: v.string(),
      responseFormat: disclosureLiterals(['short_text', 'long_text']),
      assistance: disclosureLiterals(['none', 'hint_available']),
    }),
  }),
  v.object({
    ...factualPrimitiveBase,
    type: v.literal('artifact_workspace'),
    action: disclosureLiterals(['save_artifact', 'apply_artifact', 'share_artifact']),
    testId: v.literal('learn-primitive-artifact-workspace'),
    props: v.object({
      prompt: v.string(),
      artifactKind: disclosureLiterals(['note', 'plan', 'draft', 'answer', 'other']),
      starterText: v.string(),
    }),
  }),
  v.object({
    ...factualPrimitiveBase,
    type: v.literal('reflection_next_move'),
    action: disclosureLiterals(['accept_next_move', 'override_next_move', 'end_thread']),
    testId: v.literal('learn-primitive-reflection-next-move'),
    props: v.object({
      feedback: v.string(),
      nextMove: v.string(),
      allowedDecisions: v.array(disclosureLiterals(['accept', 'override', 'end'])),
    }),
  }),
)

export const diagnosticCanvasSummaryValidator = v.object({
  ownerId: v.id('users'),
  thread: v.object({
    id: v.id('learningThreads'),
    outcome: v.string(),
    intent: adaptiveIntent,
    revision: v.number(),
  }),
  status: v.string(),
  evidenceState: v.string(),
  recovery: v.object({ title: v.string(), body: v.string(), action: v.string() }),
  decisionPending: v.boolean(),
  activity: v.union(v.object({
    id: v.string(),
    status: adaptiveActivityStatus,
    planRevision: v.number(),
    primitive: v.union(diagnosticNonFactualPrimitiveValidator, v.null()),
    controls: adaptiveControls,
    response: v.union(v.string(), v.null()),
    fallback: adaptiveFallback,
    requiredAction: v.object({ kind: v.literal('submit_response'), label: v.literal('Save response') }),
  }), v.null()),
})

export const diagnosticContinueValueValidator = v.object({
  status: v.literal('eligible'),
  activityId: v.string(),
})

export const diagnosticContinueCommandResultValidator = v.union(
  v.object({
    kind: v.literal('ok'),
    value: diagnosticContinueValueValidator,
    revision: v.number(),
    receiptId: v.string(),
  }),
  adaptiveCommandConflictValidator,
  adaptiveCommandFailureValidator,
)

export const diagnosticSubmitValueValidator = v.object({
  status: v.literal('submitted'),
  activityId: v.string(),
})

export const diagnosticSubmitCommandResultValidator = v.union(
  v.object({
    kind: v.literal('ok'),
    value: diagnosticSubmitValueValidator,
    revision: v.number(),
    receiptId: v.string(),
  }),
  adaptiveCommandConflictValidator,
  adaptiveCommandFailureValidator,
)

export const diagnosticRenderAckResultValidator = v.object({
  status: v.literal('recorded'),
  replayed: v.boolean(),
})

export const applyOverrideValueValidator = v.object({
  option: adaptiveOverrideOptionValidator,
  source: v.literal('learner'),
  fixedNextPlan: adaptiveFixedNextPlanValidator,
})

export const applyOverrideCommandResultValidator = v.union(
  v.object({
    kind: v.literal('ok'),
    value: applyOverrideValueValidator,
    revision: v.number(),
    receiptId: v.string(),
  }),
  adaptiveCommandConflictValidator,
  adaptiveCommandFailureValidator,
)
