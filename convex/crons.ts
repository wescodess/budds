import { cronJobs, makeFunctionReference } from 'convex/server'
import { internal } from './_generated/api'

const crons = cronJobs()

crons.interval('cleanup terminal tasks', { hours: 1 }, internal.tasks.cleanupTerminalTasks, {})
crons.interval('cleanup audio overview uploads', { hours: 1 }, internal.audioOverviewUploads.cleanupExpired, {})
crons.interval('reconcile stale audio overview jobs', { minutes: 30 }, internal.audioOverviewJobs.reconcileStale, {})
crons.interval('cleanup terminal audio overview jobs', { hours: 1 }, internal.audioOverviewJobs.cleanupTerminalJobs, {})
crons.interval('check missed calendar sessions', { hours: 1 }, internal.calendarEvents.checkMissedSessions, {})
crons.interval('rescue calendar event cleanup', { minutes: 5 }, internal.calendarEventCleanup.sweepDue, {})
crons.interval('purge terminal calendar event cleanup', { hours: 1 }, internal.calendarEventCleanup.purgeTerminal, {})
crons.interval('rescue pending external cleanup', { hours: 6 }, internal.accountDeletion.sweepPendingCleanup, {})
crons.interval('resume stale account deletion jobs', { minutes: 15 }, internal.accountDeletion.resumeStaleDeletionJobs, {})
crons.interval('resume stale pilot retirement', { minutes: 5 }, internal.learnV2PilotRetirement.resumeStale, {})
crons.interval('resume stale pilot proof withdrawals', { minutes: 5 }, internal.learnV2PilotSpaces.resumeStaleWithdrawals, {})
crons.interval('resume stale course deletion jobs', { minutes: 15 }, internal.courseDeletion.resumeStale, {})
crons.interval('resume stale folder deletion jobs', { minutes: 15 }, internal.folders.resumeStaleFolderDeletionJobs, {})
crons.interval('cleanup distributed rate limits', { hours: 1 }, internal.rateLimits.cleanupExpired, {})
crons.interval('cleanup undispatched Learn V2 searches', { minutes: 5 }, internal.learnV2Search.cleanupExpiredUndispatched, {})
crons.interval('cleanup undispatched Phase G searches', { minutes: 5 }, internal.learnPhaseGSearch.expireUndispatchedReservationsCron, {})
crons.interval('recover expired Learn V2 blueprint jobs', { minutes: 5 }, internal.learnV2Blueprints.recoverExpiredBlueprintJobs, {})
crons.interval('recover expired Learn V2 session-content jobs', { minutes: 5 }, internal.learnV2SessionContent.recoverExpiredSessionContentJobs, {})
crons.interval('materialize Learn V2 delayed checks', { minutes: 1 }, makeFunctionReference<'mutation'>('learnV2MeasurementDueWork:sweepDelayedCheckEligibility'), {})
crons.interval('record Learn V2 delivery coverage', { minutes: 1 }, internal.learnV2Access.recordTodayDeliveryCoverage, {})
crons.interval('recover expired Learn V2 mastery scoring jobs', { minutes: 5 }, internal.learnV2Mastery.recoverExpiredMasteryScoringJobs, {})
crons.interval('cleanup Learn V2 mastery scoring rate events', { hours: 1 }, internal.learnV2Mastery.cleanupExpiredMasteryScoringRateEvents, {})
crons.interval('expire Learn V2 calendar reconciliation proposals', { hours: 1 }, internal.learnV2CalendarReconciliation.expireProposals, {})
crons.interval('poll and renew Learn V2 calendar watches', { minutes: 15 }, internal.learnV2CalendarReconciliation.maintainConnections, { cursor: null })
crons.interval('purge Learn V2 calendar webhook receipts', { hours: 1 }, internal.learnV2CalendarReconciliation.purgeWebhookReceipts, {})
crons.interval('purge stopped Learn V2 calendar watches', { hours: 1 }, internal.learnV2CalendarReconciliation.purgeStoppedWatches, {})
crons.interval('purge expired Adaptive Learn operational events', { hours: 24 }, internal.learnActivityEventRetention.purgeExpiredLearnActivityEvents, {})
crons.interval('purge expired Learn V2 response rejections', { hours: 24 }, internal.learnV2Retention.purgeExpiredResponseRejections, {})

crons.interval('purge expired report access audits', { hours: 24 }, internal.learnV2MeasurementReports.purgeExpiredAccessAudits, {})

export default crons
