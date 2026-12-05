import { hasStoredPilotScope } from './learnV2PilotBoundary'
import type { Doc } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../_generated/server'
import { isFrozenTodayCanvasAssignment } from '../../shared/learn-v2-today-check'
import { learnAssessmentBoundSurface } from '../../shared/learn-v2-measurement'
import { matchesLearnCanvasActivity } from './learnV2CanvasBinding'
import { activeLearnVoidPlanPins, isLiveLearnPlanWork, matchesLearnAssessmentPlanPin, readLearnAssessmentPlanPin, readLearnSessionAssessment } from './learnV2PlanPins'
import { getLearnSession, LEARN_DELAYED_DELIVERY_VERSION, legacyLearnSessionReads } from './learnV2SessionStates'
import { readLearnAuthorityDocument, throwLearnReadBudgetExceeded } from './learnV2AuthorityReads'

type ReadCtx = QueryCtx | MutationCtx
type Assessment = Doc<'learnAssessmentOpportunities'>
type Assignment = Doc<'learnMeasurementAssignments'>
type Session = Doc<'studySessions'>
type Pin = Doc<'learnPlanWorkPins'>
type Response = Doc<'learnResponses'>
type Target = {
  userId: string
  assessment?: Assessment | null
  session?: Session | null
  canvas?: { thread: Doc<'learningThreads'>, activity: Doc<'learningThreadActivities'> }
  assignment?: Assignment | null
  pin?: Pin
  response?: Response
}

export type StoredMeasurementWork = {
  assessment: Assessment
  session: Session | null
  assignment: Extract<Assignment, { status: 'admitted' }> | null
  phase: 'prepared' | 'started' | 'paused' | 'sealed' | 'scored' | 'closed'
  authority: 'admission' | 'pin' | 'released_pin' | 'legacy' | 'sealed_record'
  surface: 'today' | 'canvas' | null
  pin: Pin | null
  fixed: boolean
  today: boolean
}

function matchesSession(assessment: Assessment, session: Session) {
  const pins = assessment.contextPins
  return pins.kind === 'session' && session.userId === assessment.userId && session.assessmentOpportunityId === assessment._id
    && session._id === pins.studySessionId && session.studyPlanRevisionId === pins.studyPlanRevisionId
    && session.primaryObjectiveId === assessment.objectiveId
}

function matchesSubmission(assessment: Assessment, response: Response) {
  return response.userId === assessment.userId && response.scopeKind === 'v2' && 'assessmentOpportunityId' in response
    && response.assessmentOpportunityId === assessment._id && response._id === assessment.submissionId
    && response.learningVoidId === assessment.learningVoidId && response.objectiveId === assessment.objectiveId
    && response.blueprintRevisionId === assessment.blueprintRevisionId
}

export async function resolveStoredMeasurementWork(ctx: ReadCtx, target: Target): Promise<StoredMeasurementWork | null> {
  const { userId, canvas, response } = target
  let session = target.session ?? null
  const assessment = target.assessment !== undefined ? target.assessment
    : session?.userId === userId ? await readLearnSessionAssessment(ctx, session) : null
  if (!assessment || assessment.userId !== userId || session && !matchesSession(assessment, session)
    || response && !matchesSubmission(assessment, response)) return null
  const pins = assessment.contextPins
  if (canvas && (pins.kind !== 'session' || !matchesLearnCanvasActivity(assessment, userId, pins, canvas.thread, canvas.activity))) return null
  const purpose = assessment.purpose
  const fixed = purpose.kind === 'measurement_delayed' || purpose.kind === 'measurement_cold'
  const purposeAssignmentId = fixed ? purpose.assignmentId : undefined
  const hasAdmission = assessment.todayAdmission !== undefined
  const pin = target.pin ? matchesLearnAssessmentPlanPin(assessment, target.pin, undefined, true) ? target.pin : null
    : !hasAdmission && assessment.workPlanPinId ? await readLearnAssessmentPlanPin(ctx, assessment, undefined, true) : null
  const assignmentRow = fixed && !hasAdmission && assessment.assignmentId
    ? target.assignment !== undefined ? target.assignment : await readLearnAuthorityDocument(ctx, assessment.assignmentId) : null
  const assignment = assignmentRow?.status === 'admitted' && assignmentRow.userId === userId && assignmentRow._id === assessment.assignmentId
    && assignmentRow.learningVoidId === assessment.learningVoidId && assignmentRow.blueprintRevisionId === assessment.blueprintRevisionId
    && assignmentRow.objectiveId === assessment.objectiveId ? assignmentRow : null
  const surface = assignment ? learnAssessmentBoundSurface(assignment, pins) : pins.kind === 'session' && pins.canvas ? 'canvas' : null
  let authority: StoredMeasurementWork['authority']
  if (hasAdmission) authority = 'admission'
  else if (pin) authority = pin.releasedAt === undefined ? 'pin' : 'released_pin'
  else if (assessment.submissionId) authority = 'sealed_record'
  else {
    if (pins.kind !== 'session' || assessment.phase === 'preparing'
      || fixed && (!assignment || !surface || purposeAssignmentId !== assignment._id)) return null
    if (!session) {
      const legacy = legacyLearnSessionReads(ctx)
      const incomplete = legacy.incomplete
      session = await getLearnSession(ctx, pins.studySessionId, legacy)
      if (legacy.incomplete !== incomplete) throwLearnReadBudgetExceeded()
    }
    if (!session || !matchesSession(assessment, session)
      || !['ready', 'in_progress'].includes(session.status) || session.revision !== pins.sessionRevision
      || fixed && session.assessmentPurpose !== assessment.purpose.kind) return null
    if (assessment.deliveryGrantId) {
      const grant = await readLearnAuthorityDocument(ctx, assessment.deliveryGrantId)
      if (!grant || grant.userId !== userId || grant.assessmentOpportunityId !== assessment._id
        || fixed && grant.assignmentId !== assignment?._id) return null
    } else if (fixed) {
      const prepared = assessment.phase === 'ready' && session.status === 'ready' && assessment.operationalEligibility === 'eligible'
        && (assessment.purpose.kind === 'measurement_cold' ? !!pins.canvas : pins.generatorVersion === LEARN_DELAYED_DELIVERY_VERSION)
      if (!prepared) return null
    } else if (session.startedSessionContentId !== pins.sessionContentId || session.startedSessionContentRevision !== pins.contentRevision) return null
    authority = 'legacy'
  }
  const phase = assessment.submissionId ? assessment.authoritativeAttemptId ? 'scored' : 'sealed'
    : !isLiveLearnPlanWork(assessment) ? 'closed' : canvas?.thread.lifecycle === 'paused' ? 'paused'
      : assessment.deliveryGrantId || assessment.phase === 'test_open' || session?.status === 'in_progress' ? 'started' : 'prepared'
  const today = !hasStoredPilotScope(assessment) && assessment.purpose.kind === 'measurement_delayed' && (hasAdmission
    || pin?.legacyCarry?.todayClose === true || !!surface && !!assignment
      && (assignment.flow === 'v2_today' || isFrozenTodayCanvasAssignment(assignment)))
  return { assessment, session, assignment, phase, authority, surface, fixed, today, pin }
}

export async function hasStoredMeasurementPlanPin(ctx: ReadCtx, userId: string, scope: Pick<Doc<'learningVoids'>, '_id' | 'hasWorkPlanPins'>,
  plan?: Pick<Doc<'studyPlans'>, 'hasWorkPlanPins'>) {
  if (!scope.hasWorkPlanPins && !plan?.hasWorkPlanPins) return false
  return await activeLearnVoidPlanPins(ctx, userId, scope._id).first() !== null
}

export async function hasStoredMeasurementHistory(ctx: ReadCtx, userId: string) {
  return await ctx.db.query('learnAssessmentOpportunities').withIndex('by_userId', q => q.eq('userId', userId)).first() !== null
}
