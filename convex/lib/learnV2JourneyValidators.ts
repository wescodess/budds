import { v } from 'convex/values'
import { attemptSummary, blueprintSummary, disclosureLiterals, mapSummary, masterySummary, planRootSummary, planSummary, sessionSummary, voidSummary } from './learnV2AssessmentDisclosure'
import { assessmentDeliveryValidator } from './learnV2PublicContract'
import { learnSessionAdmissionBlockValidator } from '../../shared/learn-v2-prerequisites'
import { learnTodayTeachingAvailableValidator, learnV2JourneyPhaseDSummaryValidator } from './learnV2PhaseDTeachingValidators'

// Shared by the ordinary `learnV2Journey.*` projections and the versioned
// `learnV2Teaching.*` treatment projections so both return identical shapes.
const fixedCheckSummary = v.object({ ...sessionSummary.fields, assessmentPurpose: v.union(v.literal('measurement_delayed'), v.literal('measurement_cold')),
  assessmentOpportunityId: v.id('learnAssessmentOpportunities') })
export const nextActionValidator = disclosureLiterals(['source_selection', 'source_review', 'blueprint_generation', 'map_review', 'calibration', 'plan_preview', 'plan_acceptance', 'mastery', 'study_session', 'draft', 'sourcing', 'plan_review', 'scheduled', 'active', 'completed', 'paused', 'needs_attention', 'failed', 'archived'])
const sourceState = disclosureLiterals(['candidate', 'fetched', 'evaluated', 'user_accepted', 'rejected', 'unavailable'])
export const journeyValidator = v.object({
  folder: v.object({ _id: v.id('folders'), name: v.string() }), learningVoid: voidSummary,
  currentBlueprint: v.union(blueprintSummary, v.null()),
  generation: v.union(v.object({ status: v.string(), attempts: v.number(), terminalReason: v.union(v.string(), v.null()), updatedAt: v.number() }), v.null()),
  nextAction: nextActionValidator,
  sources: v.object({ items: v.array(v.object({ _id: v.id('learnSourceSnapshots'), sourceIdentityId: v.id('learnSourceIdentities'), status: sourceState,
    effectiveStatus: sourceState, recordRevision: v.number(), publicLocator: v.union(v.string(), v.null()), origin: v.union(v.string(), v.null()), title: v.union(v.string(), v.null()),
    retrievedAt: v.union(v.number(), v.null()), excerpt: v.union(v.object({ locator: v.union(v.string(), v.null()), text: v.string() }), v.null()),
    mappedObjectives: v.array(v.object({ objectiveId: v.id('learnObjectives'), title: v.string(), coverage: disclosureLiterals(['strong', 'partial', 'gap']) })),
    rightsStatus: v.union(v.string(), v.null()), conflictStatus: v.union(v.string(), v.null()) })),
  counts: v.object({ total: v.number(), accepted: v.number(), evaluated: v.number(), rejected: v.number(), unavailable: v.number(), pending: v.number() }) }),
  map: v.union(mapSummary, v.null()), calibration: v.object({ attempts: v.array(attemptSummary), completed: v.boolean(),
    items: v.array(v.object({ objectiveId: v.id('learnObjectives'), title: v.string(), capability: v.string(), prompt: v.union(v.string(), v.null()), assessment: v.union(assessmentDeliveryValidator, v.null()) })) }),
  plan: v.object({ root: v.union(planRootSummary, v.null()), preview: v.union(planSummary, v.null()), accepted: v.union(planSummary, v.null()), sessions: v.array(sessionSummary),
    fixedChecks: v.optional(v.array(fixedCheckSummary)), incomplete: v.optional(v.literal(true)) }),
  mastery: v.array(v.object({ objectiveId: v.id('learnObjectives'), record: v.union(masterySummary, v.null()), attempts: v.array(attemptSummary) })),
})

export const journeyHubValidator = v.object({ status: v.optional(v.literal('unavailable')), items: v.array(v.object({ _id: v.id('learningVoids'), title: v.string(), status: voidSummary.fields.status,
    revision: v.number(), folderId: v.id('folders'), blueprintRevisionId: v.union(v.id('learnBlueprintRevisions'), v.null()), nextAction: nextActionValidator, nextScheduledAt: v.union(v.number(), v.null()) })) })

export const journeyCalibrationObjectiveValidator = v.object({
  _id: v.id('learnObjectives'),
  order: v.number(),
  title: v.string(),
  capability: v.string(),
  coverage: v.optional(disclosureLiterals(['strong', 'partial', 'gap'])),
  calibratable: v.boolean(),
})

export const journeyCalibrationAttemptValidator = v.object({
  _id: attemptSummary.fields._id,
  objectiveId: attemptSummary.fields.objectiveId,
  kind: attemptSummary.fields.kind,
  attemptedAt: attemptSummary.fields.attemptedAt,
  serverScorePercent: attemptSummary.fields.serverScorePercent,
  confidence: attemptSummary.fields.confidence,
  bodyAvailability: attemptSummary.fields.bodyAvailability,
  bodyUnavailableReason: attemptSummary.fields.bodyUnavailableReason,
  masteryStateBefore: attemptSummary.fields.masteryStateBefore,
  masteryStateAfter: attemptSummary.fields.masteryStateAfter,
})

export const journeyCalibrationPlanPreviewValidator = v.object({
  _id: v.id('studyPlanRevisions'),
  status: v.literal('draft'),
  revision: v.number(),
  recordRevision: v.number(),
  feasibility: v.optional(v.union(v.literal('pending'), v.literal('feasible'), v.literal('infeasible'))),
  reasonCodes: v.array(v.string()),
  scheduleInput: v.optional(v.object({
    version: v.literal('learn-v2.schedule-input.v1'),
    timezone: v.string(),
    startLocalDate: v.string(),
    targetLocalDate: v.union(v.string(), v.null()),
    sessionMinutes: v.number(),
    availability: v.array(v.object({
      weekday: v.number(),
      start: v.string(),
      end: v.string(),
    })),
    blackoutDates: v.array(v.string()),
    reviewIntervalsDays: v.array(v.number()),
    minRestMinutes: v.number(),
  })),
})

export const journeyCalibrationStateValidator = v.object({
  learningVoid: v.object({
    _id: v.id('learningVoids'),
    status: voidSummary.fields.status,
    revision: v.number(),
  }),
  currentBlueprint: v.object({
    _id: v.id('learnBlueprintRevisions'),
    status: blueprintSummary.fields.status,
    revision: v.number(),
    recordRevision: v.number(),
  }),
  objectives: v.array(journeyCalibrationObjectiveValidator),
  calibration: v.object({
    attempts: v.array(journeyCalibrationAttemptValidator),
    completed: v.boolean(),
  }),
  planPreview: v.optional(v.union(journeyCalibrationPlanPreviewValidator, v.null())),
})

export const journeySessionCandidateValidator = v.object({ status: sessionSummary.fields.status, studySessionId: v.id('studySessions'), sessionRevision: v.number(),
    scheduledStartAt: v.number(), scheduledEndAt: v.optional(v.number()), timezone: v.optional(v.string()),
    assessmentPurpose: v.optional(v.union(
      v.literal('calibration'),
      v.literal('independent_application'),
      v.literal('retained_transfer'),
      v.literal('measurement_cold'),
      v.literal('measurement_delayed'),
    )),
    assessmentOpportunityId: v.optional(v.id('learnAssessmentOpportunities')),
    objective: v.object({ title: v.string(), capability: v.optional(v.string()), estimatedMinutes: v.union(v.number(), v.null()) }),
    plan: v.object({ recordRevision: v.number() }), blueprint: v.object({ recordRevision: v.number() }), content: v.union(v.object({ revision: v.number() }), v.null()),
    readiness: v.optional(learnSessionAdmissionBlockValidator),
    teachingPhaseD: v.optional(learnV2JourneyPhaseDSummaryValidator),
    teachingProjection: v.optional(learnTodayTeachingAvailableValidator) })
