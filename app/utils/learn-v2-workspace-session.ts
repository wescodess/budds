export interface WorkspaceSessionRow {
  _id: string
  status: string
  scheduledStartAt?: number
}

const ACTIVE_SCHEDULED_SESSION_STATUSES = new Set(['in_progress', 'ready', 'planned'])

function compareScheduledSessions(left: WorkspaceSessionRow, right: WorkspaceSessionRow) {
  const leftAt = left.scheduledStartAt ?? Number.POSITIVE_INFINITY
  const rightAt = right.scheduledStartAt ?? Number.POSITIVE_INFINITY
  return leftAt - rightAt || String(left._id).localeCompare(String(right._id))
}

export function selectWorkspaceStartSession<T extends WorkspaceSessionRow>(
  sessions: readonly T[] | null | undefined,
  action: 'start_session' | 'resume_session',
): T | undefined {
  if (!sessions?.length) return undefined
  if (action === 'resume_session') {
    const inProgress = sessions.filter(row => row.status === 'in_progress').sort(compareScheduledSessions)[0]
    if (inProgress) return inProgress
  }
  return sessions
    .filter(row => ACTIVE_SCHEDULED_SESSION_STATUSES.has(row.status))
    .sort(compareScheduledSessions)[0]
}
