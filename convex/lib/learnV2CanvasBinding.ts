import type { Doc } from '../_generated/dataModel'

type Assessment = Doc<'learnAssessmentOpportunities'>
type Thread = Doc<'learningThreads'>
type Activity = Doc<'learningThreadActivities'>
type SessionPins = Extract<Assessment['contextPins'], { kind: 'session' }>
type CanvasPins = NonNullable<SessionPins['canvas']>

export function isLearnCanvasAssessmentPaused(thread: Pick<Thread, 'lifecycle'>, assessment: Pick<Assessment, 'phase' | 'submissionId'>) {
  return thread.lifecycle === 'paused' && assessment.submissionId === undefined && (assessment.phase === 'ready' || assessment.phase === 'test_open')
}

export function carriedLearnCanvasThreadRevision(thread: Thread, revision = thread.revision) {
  const binding = thread.canvasLifecycleBinding
  return binding?.activityId === thread.currentActivityId && binding?.revision === revision ? binding.boundRevision : undefined
}

export function matchesLearnCanvasThreadRevision(thread: Thread, canvas: CanvasPins, revision = thread.revision) {
  return thread._id === canvas.threadId && thread.currentActivityId === canvas.activityId
    && (revision === canvas.threadRevision || carriedLearnCanvasThreadRevision(thread, revision) === canvas.threadRevision)
}

export function matchesLearnCanvasActivity(scope: Pick<Assessment, 'learningVoidId' | 'blueprintRevisionId' | 'objectiveId'>,
  userId: string, pins: SessionPins, thread: Thread | null, activity: Activity | null, endedAfterSeal = false) {
  const canvas = pins.canvas
  return !!canvas && thread?.userId === userId && activity?.userId === userId && thread.authorityKind === 'v2_mission'
    && thread.learningVoidId === scope.learningVoidId && thread.deletionStartedAt === undefined
    && thread.lifecycle !== 'rollback' && (endedAfterSeal || thread.lifecycle !== 'ended')
    && matchesLearnCanvasThreadRevision(thread, canvas, thread.revision - Number(endedAfterSeal))
    && activity._id === canvas.activityId && activity.threadId === thread._id && activity.activityClass === 'factual'
    && !['ended', 'replaced', 'blocked'].includes(activity.status) && activity.learningVoidId === scope.learningVoidId
    && activity.blueprintRevisionId === scope.blueprintRevisionId && activity.objectiveId === scope.objectiveId
    && activity.sessionContentId === pins.sessionContentId && activity.planRevision === canvas.activityRevision
    && activity.planVersion === canvas.planVersion && activity.replayVersion === canvas.replayVersion
    && activity.rendererVersion === canvas.rendererVersion && activity.evaluationContract.version === canvas.evaluationVersion
}

export function preservesLearnCanvasLifecycleBinding(previous: Thread, current: Thread) {
  const binding = current.canvasLifecycleBinding
  return !!binding && binding.activityId === previous.currentActivityId && binding.activityId === current.currentActivityId
    && binding.revision === current.revision && current.revision === previous.revision + 1
    && (binding.boundRevision === previous.revision || binding.boundRevision === carriedLearnCanvasThreadRevision(previous))
}
