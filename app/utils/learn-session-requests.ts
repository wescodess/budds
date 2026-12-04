import type { Id } from '../../convex/_generated/dataModel'

export function assessmentAddress(assessmentOpportunityId?: string | null) {
  return assessmentOpportunityId ? { assessmentOpportunityId: assessmentOpportunityId as Id<'learnAssessmentOpportunities'> } : {}
}

export function studySessionAssistanceArgs(studySessionId: string, expectedSessionRevision: number,
  kind: 'substantive_hint' | 'answer_reveal', assessmentOpportunityId?: string | null) {
  return { studySessionId: studySessionId as Id<'studySessions'>, expectedSessionRevision, kind, ...assessmentAddress(assessmentOpportunityId) }
}
