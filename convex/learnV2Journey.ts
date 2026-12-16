import { makeFunctionReference } from 'convex/server'
import { getLiveFolder, inspectFolderAncestry } from './lib/folderAncestry'
import { getLearnSession, legacyLearnSessionReads } from './lib/learnV2SessionStates'
import { LearnBlueprintAuthorityError, LearnTeachingScopeError } from '../shared/learn-v2-errors'
import { defineTeachingRead } from './lib/learnV2TeachingReads'
import { isLegacyTeachingAllowed } from './lib/learnV2TeachingLegacyGuard'
import { teachingReadScope } from './lib/learnV2TeachingReadScope'
import { LEARN_MEASUREMENT_CAPABILITIES } from '../shared/learn-v2-measurement-storage-manifest'
import { isStoredDedicatedLearnCheck, readLearnSessionPlanAuthority, readLearnOrdinaryPlanSessionPage, readLearnCarriedSessions, readLearnFixedPlanChecks, readLearnPlanLineage, resolveLearnPlanLineage } from './lib/learnV2FixedChecks'
import { ConvexError, v, type Infer } from 'convex/values'
import { mutation, pilotInternalMutation, query } from './lib/pilotSpaceFunctions'
import { budgetLearnMutation, isLearnReadIncomplete, learnReadContext, withLearnReadBudget } from './lib/learnV2AuthorityReads'
import { helpAdmissionKey, LEARN_HELP_ADMISSION_VERSION } from './lib/learnV2HelpContract'
import { hasOpenLearnHelp, inspectLearnHelpForOwner } from './lib/learnV2HelpAdmission'
import { resolveOpenCheckDestinationForOwner } from './lib/learnV2OpenCheckDestination'
import type { Doc, Id } from './_generated/dataModel'
import { observedTodayAdmission, requireLearnV2QueryAccess } from './lib/learnV2Access'
import { hasObservedPilotAuthority, hasStoredPilotScope } from './lib/learnV2PilotBoundary'
import { requireActiveBlueprint } from './lib/learnV2BlueprintAuthority'
import { getScopedMasteryRecord } from './lib/learnV2MasteryScope'
import { privacyDigest, retainedSourceExcerpt, sourceBodyAvailable } from './lib/learnV2ResponsePrivacy'
import { HAS_PHASE_G_CAPABILITIES } from '../shared/learn-phase-g-capabilities'
import {
  hasStoredPublicSourceProvenance,
  isTrackedCandidateSnapshotWithdrawn,
} from './lib/learnPhaseGSourceAuthority'
import { isDownstreamPublicSourceWithdrawn, isVoidDownstreamAuditPending } from './lib/learnPhaseGDownstreamAuthority'
import { createResponsePrivacyReadContext, privacyRead, responsePrivacyReadContext } from './lib/learnV2PrivacyReadContext'
import {
  blueprintSummary, canReadAssessmentTeaching, masterySummary,
  milestoneSummary, planRootSummary, projectAttempt, projectCalibrationDelivery, projectFields,
  projectObjective, projectPlan, projectUnavailableAttempt, readSourceReviewTitle, sessionSummary, sourceLinkSummary, voidSummary,
} from './lib/learnV2AssessmentDisclosure'
import { sanitizePublicSourceLocator } from './lib/learnV2SourceSanitization'
import type { LearnSessionAdmissionBlock } from '../shared/learn-v2-prerequisites'
import { isPendingMeasurementCheckDelivery } from './learnV2Today'
import {
  evaluateSessionAdmissionForOwner,
  isAdmittedSessionContinuationValid,
  isMeasurementOnlySession,
  readSessionPrerequisiteReadiness,
  resolveEffectiveSessionDurationMinutes,
} from './lib/learnV2PrerequisiteReadiness'
import { LEARN_V2_PURPOSE_SESSION_CONTENT_VERSION } from '../shared/learn-v2-session-content'
import type { LearnTodayTeachingProjection } from '../shared/learn-v2-teaching-api'
import { isProspectivePhaseDSession } from './lib/learnV2ApplicationAuthority'
import {
  buildTodayTeachingProjection,
  isPhaseDTeachingRuntimeActive,
  type learnV2JourneyPhaseDSummaryValidator,
  loadPhaseDSessionProjectionForOwner,
  resolveCallerPhaseDEligibility,
  shouldFailClosedOnPhaseDRecord,
} from './lib/learnV2PhaseDCanvasProjection'
import { observeRootTeachingAccount } from './lib/learnV2TeachingExecution'
import { isPhaseEDelayedTestOnlySession } from './lib/learnV2PhaseEDelayedCheck'
import { readLearnAssessmentStateForOwner } from './lib/learnV2AssessmentDelivery'
import { isTestOnlyMeasurementSession } from './lib/learnV2MeasurementItems'
import type { VersionedTeachingTxGuard } from './lib/learnV2TeachingSlice4Guards'
import {
  journeyCalibrationAttemptValidator,
  journeyCalibrationStateValidator,
  journeyHubValidator,
  journeySessionCandidateValidator,
  journeyValidator,
  type nextActionValidator,
} from './lib/learnV2JourneyValidators'

// Align with the 64-subject paid portfolio ceiling (`MAX_PORTFOLIO_SUBJECTS`)
// while keeping Hub and current-mission scans strictly bounded at `MAX_VOIDS + 1`.
const MAX_VOIDS = 64
const MAX_SOURCES = 64
const MAX_MILESTONES = 8
const MAX_OBJECTIVES = 16
const MAX_SESSIONS = 32
const MAX_ATTEMPTS_PER_OBJECTIVE = 8
const MAX_REVISIONS = 32

type VoidRow = Doc<'learningVoids'>
type BlueprintRow = Doc<'learnBlueprintRevisions'>

/**
 * Teaching cohort used by every journey projection. Ordinary endpoints keep the
 * closed legacy guard (stamped rows are excluded); versioned treatment
 * endpoints require agreeing approved treatment stamps on every row instead.
 */
export type JourneyTeachingCohort = {
  readonly allows: (rawRefs: readonly unknown[]) => boolean
  readonly teachingGuard?: VersionedTeachingTxGuard
}

const LEGACY_JOURNEY_COHORT: JourneyTeachingCohort = Object.freeze({ allows: (rawRefs: readonly unknown[]) => isLegacyTeachingAllowed(rawRefs) })

export function treatmentJourneyCohort(teachingGuard: VersionedTeachingTxGuard): JourneyTeachingCohort {
  return { allows: rawRefs => teachingGuard.resolveContinue({ rawRefs, pilotAllows: true }).allowed, teachingGuard }
}

async function ownedVoid(
  ctx: Parameters<typeof requireLearnV2QueryAccess>[0],
  userId: string,
  id: Id<'learningVoids'>,
  rejectInvalidAncestry = false,
  cohort: JourneyTeachingCohort = LEGACY_JOURNEY_COHORT,
) {
  const row = await ctx.db.get(id)
  if (!row || row.userId !== userId || !cohort.allows([row.teachingExecutionRef])) return null
  if (cohort.teachingGuard && row.status === 'archived') return null
  const folder = await ctx.db.get(row.folderId)
  if (!folder || folder.userId !== userId) return null
  if (cohort.teachingGuard && (hasStoredPilotScope(row) || hasStoredPilotScope(folder))) return null
  const state = await inspectFolderAncestry(ctx, userId, folder)
  if (state === 'live') return { row, folder }
  if (rejectInvalidAncestry && (state === 'foreign' || state === 'cycle')) {
    throw new LearnTeachingScopeError('Teaching scope is unavailable')
  }
  return null
}

async function currentBlueprint(ctx: Parameters<typeof requireLearnV2QueryAccess>[0], userId: string, voidRow: VoidRow) {
  if (voidRow.activeBlueprintRevisionId) {
    return await requireActiveBlueprint(ctx, userId, voidRow)
  }
  if (!['draft', 'sourcing', 'source_review', 'map_review'].includes(voidRow.status)) {
    throw new Error('Active Blueprint pointer is unavailable')
  }
  const rows = await ctx.db.query('learnBlueprintRevisions')
    .withIndex('by_userId_and_learningVoidId', q => q.eq('userId', userId).eq('learningVoidId', voidRow._id))
    .order('desc').take(MAX_REVISIONS + 1)
  if (rows.length > MAX_REVISIONS) throw new Error('Learn V2 blueprint revisions exceed their bounded contract')
  rows.sort((a, b) => b.revision - a.revision)
  return rows.length === 1 || rows[0]?.revision !== rows[1]?.revision ? rows[0] ?? null : null
}

async function mapProjection(ctx: Parameters<typeof requireLearnV2QueryAccess>[0], userId: string, blueprint: BlueprintRow | null) {
  if (!blueprint) return null
  const milestones = await ctx.db.query('learnMilestones')
    .withIndex('by_userId_and_blueprintRevisionId_and_order', q => q.eq('userId', userId).eq('blueprintRevisionId', blueprint._id))
    .take(MAX_MILESTONES + 1)
  const objectives = await ctx.db.query('learnObjectives')
    .withIndex('by_userId_and_blueprintRevisionId_and_order', q => q.eq('userId', userId).eq('blueprintRevisionId', blueprint._id))
    .take(MAX_OBJECTIVES + 1)
  if (milestones.length > MAX_MILESTONES || objectives.length > MAX_OBJECTIVES) throw new Error('Learn V2 map exceeds its bounded contract')
  const objectiveViews = []
  for (const objective of objectives) {
    const links = await ctx.db.query('learnObjectiveSources')
      .withIndex('by_userId_and_objectiveId_and_sourceSnapshotId', q => q.eq('userId', userId).eq('objectiveId', objective._id))
      .take(MAX_SOURCES + 1)
    if (links.length > MAX_SOURCES) throw new Error('Learn V2 objective evidence exceeds its bounded contract')
    const prerequisites = await ctx.db.query('learnObjectivePrerequisites')
      .withIndex('by_userId_and_blueprintRevisionId_and_objectiveId', q => q.eq('userId', userId).eq('blueprintRevisionId', blueprint._id).eq('objectiveId', objective._id))
      .take(MAX_OBJECTIVES + 1)
    if (LEARN_MEASUREMENT_CAPABILITIES.responses && prerequisites.length > MAX_OBJECTIVES) throw new Error('Learn V2 prerequisites exceed their bounded contract')
    objectiveViews.push({ ...projectObjective(objective, blueprint.recordRevision), sourceLinks: links.map(row => projectFields(sourceLinkSummary.fields, row)), prerequisiteObjectiveIds: prerequisites.map(row => row.prerequisiteObjectiveId) })
  }
  return { blueprint: projectFields(blueprintSummary.fields, blueprint), milestones: milestones.map(row => projectFields(milestoneSummary.fields, row)), objectives: objectiveViews }
}

async function sourceProjection(ctx: Parameters<typeof requireLearnV2QueryAccess>[0], userId: string, blueprint: BlueprintRow | null, summaryOnly = false, learningVoid?: Pick<VoidRow, 'phaseGDownstreamAuditPending'> | null, cohort: JourneyTeachingCohort = LEGACY_JOURNEY_COHORT, redactTeachingContent = false) {
  if (!blueprint) return { items: [], counts: { total: 0, accepted: 0, evaluated: 0, rejected: 0, unavailable: 0, pending: 0 } }
  const teachingAllowed = redactTeachingContent || (summaryOnly && LEARN_MEASUREMENT_CAPABILITIES.responses) ? false : await canReadAssessmentTeaching(ctx, blueprint.learningVoidId, cohort.teachingGuard)
  const rows = await ctx.db.query('learnSourceSnapshots')
    .withIndex('by_userId_and_blueprintRevisionId', q => q.eq('userId', userId).eq('blueprintRevisionId', blueprint._id))
    .take(MAX_SOURCES + 1)
  if (rows.length > MAX_SOURCES) throw new Error('Learn V2 source set exceeds its bounded contract')
  const counts = { total: rows.length, accepted: 0, evaluated: 0, rejected: 0, unavailable: 0, pending: 0 }
  const withdrawnIds = new Set<string>()
  for (const source of rows) {
    const rawStatus = source.effectiveStatus ?? source.status
    const hasPhaseGProvenance = HAS_PHASE_G_CAPABILITIES
      || hasStoredPublicSourceProvenance(source)
      || isVoidDownstreamAuditPending(learningVoid)
    let withdrawn = hasPhaseGProvenance
      && (source.rightsStatus === 'prohibited' || source.publicRightsKey === 'denied')
    if (!withdrawn) {
      withdrawn = (rawStatus === 'user_accepted' || rawStatus === 'evaluated' || rawStatus === 'fetched')
        && source.rightsStatus === 'permitted'
        && hasPhaseGProvenance
        && await isDownstreamPublicSourceWithdrawn(ctx, source, undefined, { learningVoid })
    }
    if (!withdrawn && rawStatus === 'candidate' && hasStoredPublicSourceProvenance(source)) {
      withdrawn = await isTrackedCandidateSnapshotWithdrawn(ctx, source)
    }
    if (withdrawn) withdrawnIds.add(String(source._id))
    const status = withdrawn ? 'unavailable' : rawStatus
    if (status === 'user_accepted') counts.accepted += 1
    else if (status === 'evaluated') counts.evaluated += 1
    else if (status === 'rejected') counts.rejected += 1
    else if (status === 'unavailable') counts.unavailable += 1
    else counts.pending += 1
  }
  if (summaryOnly) return { items: [], counts }
  const objectives = await ctx.db.query('learnObjectives').withIndex('by_userId_and_blueprintRevisionId_and_order', q => q.eq('userId', userId).eq('blueprintRevisionId', blueprint._id)).take(MAX_OBJECTIVES + 1)
  if (objectives.length > MAX_OBJECTIVES) throw new Error('Learn V2 map exceeds its bounded contract')
  const mappedBySource = new Map<string, Array<{ objectiveId: Id<'learnObjectives'>, title: string, coverage: 'strong' | 'partial' | 'gap' }>>()
  for (const objective of objectives) {
    const links = await ctx.db.query('learnObjectiveSources').withIndex('by_userId_and_objectiveId_and_sourceSnapshotId', q => q.eq('userId', userId).eq('objectiveId', objective._id)).take(MAX_SOURCES + 1)
    if (links.length > MAX_SOURCES) throw new Error('Learn V2 objective evidence exceeds its bounded contract')
    for (const link of links) {
      const current = mappedBySource.get(String(link.sourceSnapshotId)) ?? []
      current.push({ objectiveId: objective._id, title: objective.title, coverage: link.coverage })
      mappedBySource.set(String(link.sourceSnapshotId), current)
    }
  }
  const items = []
  for (const source of rows) {
    const withdrawn = withdrawnIds.has(String(source._id))
    const status = withdrawn ? 'unavailable' : (source.effectiveStatus ?? source.status)
    const identity = await ctx.db.get(source.sourceIdentityId)
    const title = withdrawn ? null : await readSourceReviewTitle(ctx, userId, source, identity, teachingAllowed)
    const available = !withdrawn && (!LEARN_MEASUREMENT_CAPABILITIES.responses || teachingAllowed && await sourceBodyAvailable(ctx, userId, source._id))
    const excerpt = available ? await retainedSourceExcerpt(ctx, userId, source._id) : null
    items.push({
      _id: source._id,
      sourceIdentityId: source.sourceIdentityId,
      status: source.status,
      effectiveStatus: status,
      recordRevision: source.recordRevision ?? 1,
      publicLocator: withdrawn ? null : !LEARN_MEASUREMENT_CAPABILITIES.responses ? source.publicLocator ?? null : available ? sanitizePublicSourceLocator(source.publicLocator) ?? null : null,
      origin: identity?.origin ?? null,
      title,
      retrievedAt: source.fetchedAt ?? null,
      excerpt: !withdrawn && excerpt?.rightsStatus === 'permitted' && excerpt.evidencePurgedAt === undefined && excerpt.excerpt?.trim() ? { locator: LEARN_MEASUREMENT_CAPABILITIES.responses ? sanitizePublicSourceLocator(excerpt.locator) ?? null : excerpt.locator, text: excerpt.excerpt } : null,
      mappedObjectives: mappedBySource.get(String(source._id)) ?? [],
      rightsStatus: withdrawn ? 'prohibited' : (source.rightsStatus ?? null),
      conflictStatus: source.conflictStatus ?? null,
    })
  }
  return { items, counts }
}

async function planProjection(ctx: Parameters<typeof requireLearnV2QueryAccess>[0], userId: string, voidRow: VoidRow, summaryOnly = false, cohort: JourneyTeachingCohort = LEGACY_JOURNEY_COHORT) {
  const roots = await ctx.db.query('studyPlans').withIndex('by_userId_and_learningVoidId', q => q.eq('userId', userId).eq('learningVoidId', voidRow._id)).take(2)
  if (roots.length > 1) throw new Error('Learn V2 study plan identity is ambiguous')
  const root = roots[0]
  const enabled = LEARN_MEASUREMENT_CAPABILITIES.responses
  if (!root || !cohort.allows([voidRow.teachingExecutionRef, root.teachingExecutionRef]) || (cohort.teachingGuard && hasStoredPilotScope(root))) return { root: null, preview: null, accepted: null, sessions: [], brokenCarries: false, incomplete: undefined, ...(enabled ? { fixedChecks: [] } : {}) }
  let preview: Doc<'studyPlanRevisions'> | null = null
  let accepted: Doc<'studyPlanRevisions'> | null = null
  const compact = enabled && summaryOnly ? resolveLearnPlanLineage(root) : null
  if (!enabled) {
    const revisions = await ctx.db.query('studyPlanRevisions').withIndex('by_userId_and_studyPlanId_and_revision', q =>
      q.eq('userId', userId).eq('studyPlanId', root._id)).order('desc').take(MAX_REVISIONS + 1)
    if (revisions.length > MAX_REVISIONS) throw new Error('Learn V2 plan revisions exceed their bounded contract')
    preview = revisions.find(row => row.status === 'draft') ?? null
    accepted = root.activeRevisionId ? await ctx.db.get(root.activeRevisionId) : revisions.find(row => row.status === 'accepted') ?? null
  } else {
    const latest = (status: 'draft' | 'accepted') => ctx.db.query('studyPlanRevisions')
      .withIndex('by_userId_and_studyPlanId_and_status_and_revision', q =>
        q.eq('userId', userId).eq('studyPlanId', root._id).eq('status', status)).order('desc').first()
    if (!summaryOnly || voidRow.status === 'plan_review') preview = await latest('draft')
    if (!compact) accepted = root.activeRevisionId ? await ctx.db.get(root.activeRevisionId) : await latest('accepted')
    if (accepted && (accepted.userId !== userId || accepted.studyPlanId !== root._id || accepted.learningVoidId !== voidRow._id))
      throw new Error('Learn V2 plan scope is unavailable')
  }
  if ((preview && (!cohort.allows([voidRow.teachingExecutionRef, preview.teachingExecutionRef]) || (cohort.teachingGuard && hasStoredPilotScope(preview))))
    || (accepted && (!cohort.allows([voidRow.teachingExecutionRef, accepted.teachingExecutionRef]) || (cohort.teachingGuard && hasStoredPilotScope(accepted))))) {
    return { root: null, preview: null, accepted: null, sessions: [], brokenCarries: false, incomplete: undefined, ...(enabled ? { fixedChecks: [] } : {}) }
  }
  const lineage = compact ?? (enabled && accepted ? await readLearnPlanLineage(ctx, root, accepted) : null)
  const legacy = legacyLearnSessionReads(ctx)
  const activeId = lineage?.activeId ?? accepted?._id
  const { sessions, complete } = activeId ? await readLearnOrdinaryPlanSessionPage(ctx, userId, activeId, MAX_SESSIONS, true) : { sessions: [], complete: true }
  if (sessions.length > MAX_SESSIONS) throw new Error('Learn V2 sessions exceed their bounded contract')
  const carried = complete && lineage ? await readLearnCarriedSessions(ctx, userId, lineage, MAX_SESSIONS - sessions.length, legacy) : { sessions: [], skipped: false, readLimited: false }
  const fixed = complete && lineage ? await readLearnFixedPlanChecks(ctx, userId, lineage, legacy, summaryOnly ? 2 : 0) : { checks: [], complete: true }
  const incomplete = !complete || carried.readLimited || !fixed.complete
  return { root: projectFields(planRootSummary.fields, root), preview: preview ? projectPlan(preview, true) : null,
    accepted: accepted ? projectPlan(accepted, true) : null, sessions: [...sessions, ...carried.sessions].filter(row => cohort.allows([voidRow.teachingExecutionRef, row.teachingExecutionRef]) && (!cohort.teachingGuard || !hasStoredPilotScope(row))).map(row => projectFields(sessionSummary.fields, row)),
    brokenCarries: carried.skipped, ...(incomplete ? { incomplete: true as const } : {}),
    ...(enabled ? { fixedChecks: fixed.checks.filter(row => cohort.allows([voidRow.teachingExecutionRef, row.teachingExecutionRef]) && (!cohort.teachingGuard || !hasStoredPilotScope(row))).map(row => ({ ...projectFields(sessionSummary.fields, row),
      assessmentPurpose: row.assessmentPurpose === 'measurement_cold' ? 'measurement_cold' as const : 'measurement_delayed' as const,
      assessmentOpportunityId: row.assessmentOpportunityId! })) } : {}) }
}

async function blueprintGenerationProjection(ctx: Parameters<typeof requireLearnV2QueryAccess>[0], userId: string, blueprint: BlueprintRow | null, cohort: JourneyTeachingCohort = LEGACY_JOURNEY_COHORT) {
  if (!blueprint) return null
  const jobs = await ctx.db.query('learnJobs')
    .withIndex('by_userId_and_learningVoidId_and_type', q => q.eq('userId', userId).eq('learningVoidId', blueprint.learningVoidId).eq('type', 'blueprint_generation'))
    .take(8)
  const job = jobs
    .filter(row => row.blueprintRevisionId === blueprint._id && cohort.allows([blueprint.teachingExecutionRef, row.teachingExecutionRef]) && (!cohort.teachingGuard || !hasStoredPilotScope(row)))
    .sort((left, right) => (right.updatedAt ?? right._creationTime) - (left.updatedAt ?? left._creationTime))[0]
  if (!job) return null
  return {
    status: job.status,
    attempts: job.attempts ?? 0,
    terminalReason: job.terminalReason ?? null,
    updatedAt: job.updatedAt ?? job._creationTime,
  }
}

function nextAction(voidRow: VoidRow, blueprint: BlueprintRow | null, sourceCounts: Awaited<ReturnType<typeof sourceProjection>>, plan: Pick<Awaited<ReturnType<typeof planProjection>>, 'preview' | 'sessions' | 'incomplete'>): Infer<typeof nextActionValidator> {
  if (voidRow.status === 'draft' || voidRow.status === 'sourcing') return 'source_selection'
  if (voidRow.status === 'source_review' && sourceCounts.counts.accepted === 0) return 'source_review'
  if (voidRow.status === 'source_review') return 'blueprint_generation'
  if (voidRow.status === 'map_review' && blueprint?.status !== 'accepted') return 'map_review'
  if (voidRow.status === 'calibration') return 'calibration'
  if (voidRow.status === 'plan_review' && !plan.preview) return 'plan_preview'
  if (voidRow.status === 'plan_review') return 'plan_acceptance'
  if (voidRow.status === 'scheduled' || voidRow.status === 'active') {
    if (plan.sessions.some(row => row.status === 'in_progress')) return 'mastery'
    return plan.incomplete ? 'needs_attention' : 'study_session'
  }
  return voidRow.status
}

async function journey(ctx: Parameters<typeof requireLearnV2QueryAccess>[0], userId: string, voidRow: VoidRow, folder: Doc<'folders'>, requireBrokenCarry = false, cohort: JourneyTeachingCohort = LEGACY_JOURNEY_COHORT, redactTeachingContent = false) {
  if (isPhaseDTeachingRuntimeActive()) {
    const owner = await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', userId)).unique()
    if (!owner || observeRootTeachingAccount(owner) === 'invalid') return null
  }
  const blueprint = await currentBlueprint(ctx, userId, voidRow)
  if (blueprint && (!cohort.allows([voidRow.teachingExecutionRef, blueprint.teachingExecutionRef]) || (cohort.teachingGuard && hasStoredPilotScope(blueprint)))) return null
  const projection = LEARN_MEASUREMENT_CAPABILITIES.responses
    ? await privacyRead(ctx, userId, ['mission-plan', voidRow._id], null, ctx => planProjection(ctx, userId, voidRow, false, cohort))
    : await planProjection(ctx, userId, voidRow, false, cohort)
  if (!projection) throw new Error('Learn V2 plan scope is unavailable')
  const { brokenCarries, ...plan } = projection
  const metadataOnly = brokenCarries || plan.incomplete
  if (requireBrokenCarry && !metadataOnly) return null
  const sources = await sourceProjection(ctx, userId, blueprint, metadataOnly, voidRow, cohort, redactTeachingContent)
  const generation = await blueprintGenerationProjection(ctx, userId, blueprint, cohort)
  const metadata = { folder: { _id: folder._id, name: folder.name }, learningVoid: projectFields(voidSummary.fields, voidRow),
    currentBlueprint: blueprint ? projectFields(blueprintSummary.fields, blueprint) : null, generation,
    nextAction: nextAction(voidRow, blueprint, sources, plan), sources, plan }
  if (metadataOnly) return { ...metadata, map: null, calibration: { attempts: [], items: [], completed: false }, mastery: [] }
  const map = await mapProjection(ctx, userId, blueprint)
  const calibrationAttempts = (blueprint ? await ctx.db.query('masteryAttempts').withIndex('by_userId_and_blueprintRevisionId_and_kind', q =>
    q.eq('userId', userId).eq('blueprintRevisionId', blueprint._id).eq('kind', 'calibration')).take(8) : [])
    .filter(row => cohort.allows([voidRow.teachingExecutionRef, row.teachingExecutionRef]) && (!cohort.teachingGuard || !hasStoredPilotScope(row)))
  const mastery = []
  for (const objective of map?.objectives ?? []) {
    const record = (await getScopedMasteryRecord(ctx, userId, blueprint!._id, objective._id)).record
    const attempts = (await ctx.db.query('masteryAttempts').withIndex('by_userId_blueprintRevisionId_objectiveId_attemptedAt', q => q.eq('userId', userId).eq('blueprintRevisionId', blueprint!._id).eq('objectiveId', objective._id)).order('desc').take(MAX_ATTEMPTS_PER_OBJECTIVE))
      .filter(row => cohort.allows([voidRow.teachingExecutionRef, row.teachingExecutionRef]) && (!cohort.teachingGuard || !hasStoredPilotScope(row)))
    mastery.push({ objectiveId: objective._id, record: record ? projectFields(masterySummary.fields, record) : null, attempts })
  }
  const discloseBody = voidRow.status !== 'archived'
  const readAttempt = (row: Doc<'masteryAttempts'>) => privacyRead(ctx, userId, ['journey-attempt', row._id], projectUnavailableAttempt(row),
    scoped => projectAttempt(scoped, row, discloseBody, cohort.teachingGuard))
  const projectedMastery = []
  for (const row of mastery) projectedMastery.push({ ...row, attempts: await Promise.all(row.attempts.map(readAttempt)) })
  const projectedCalibration = await Promise.all(calibrationAttempts.map(readAttempt))
  const calibrationItems = []
  for (const objective of map?.objectives ?? []) {
    const assessment = await privacyRead<Awaited<ReturnType<typeof projectCalibrationDelivery>>>(ctx, userId, ['journey-calibration', objective._id], null, async scoped => {
      const stored = await scoped.db.get(objective._id)
      return stored ? await projectCalibrationDelivery(scoped, stored, voidRow._id, cohort.teachingGuard) : null
    })
    calibrationItems.push({ objectiveId: objective._id, title: objective.title, capability: objective.capability, prompt: assessment?.prompt ?? null, assessment })
  }
  return { ...metadata, map, calibration: { attempts: projectedCalibration, items: calibrationItems,
    completed: voidRow.status !== 'calibration' && calibrationAttempts.length >= 3 }, mastery: projectedMastery }
}

async function readOrdinaryVoids(ctx: Parameters<typeof requireLearnV2QueryAccess>[0], userId: string) {
  const voids = ctx.db.query('learningVoids')
  const rows = await (hasObservedPilotAuthority(ctx, userId)
    ? voids.withIndex('by_owner_pilot', q => q.eq('userId', userId).eq('pilotScoped', undefined))
    : voids.withIndex('by_userId', q => q.eq('userId', userId))).order('desc').take(MAX_VOIDS + 1)
  return rows.filter(row => !hasStoredPilotScope(row) && isLegacyTeachingAllowed([row.teachingExecutionRef]))
}

export const listHub = query({
  args: {},
  returns: journeyHubValidator,
  handler: async ctx => await readJourneyHub(ctx, LEGACY_JOURNEY_COHORT),
})

export async function readJourneyHub(ctx: Parameters<typeof requireLearnV2QueryAccess>[0], cohort: JourneyTeachingCohort) {
    const items = []
    let incomplete = false
    const enabled = LEARN_MEASUREMENT_CAPABILITIES.responses
    try {
      if (enabled) ctx = learnReadContext(ctx)
      const userId = await requireLearnV2QueryAccess(ctx)
      if (isPhaseDTeachingRuntimeActive()) {
        const owner = await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', userId)).unique()
        if (!owner || observeRootTeachingAccount(owner) === 'invalid') return { items: [] }
      }
      ctx = createResponsePrivacyReadContext(ctx, userId).ctx
      const range = ctx.db.query('learningVoids').withIndex('by_owner_pilot', q =>
        q.eq('userId', userId).eq('pilotScoped', undefined)).order('desc')
      const rows = enabled ? range : await range.take(MAX_VOIDS + 1)
      if (Array.isArray(rows) && rows.length > MAX_VOIDS) throw new Error('Learn V2 Learning Void list exceeds its bounded contract')
      let visited = 0
      for await (const row of rows) {
        if (++visited > MAX_VOIDS) throw new Error('Learn V2 Learning Void list exceeds its bounded contract')
        const owned = await ownedVoid(ctx, userId, row._id, false, cohort)
        if (!owned) continue
        const blueprint = await currentBlueprint(ctx, userId, row)
        if (blueprint && (!cohort.allows([row.teachingExecutionRef, blueprint.teachingExecutionRef]) || (cohort.teachingGuard && hasStoredPilotScope(blueprint)))) continue
        const sources = await sourceProjection(ctx, userId, LEARN_MEASUREMENT_CAPABILITIES.responses && row.status !== 'source_review' ? null : blueprint, true, row, cohort)
        const plan = await planProjection(ctx, userId, row, true, cohort)
        incomplete ||= !!plan.incomplete
        const scheduled = [...plan.sessions, ...(plan.fixedChecks ?? [])]
        items.push({ _id: row._id, title: row.title, status: row.status, revision: row.revision, folderId: row.folderId, blueprintRevisionId: blueprint?._id ?? null, nextAction: nextAction(row, blueprint, sources, plan), nextScheduledAt: plan.incomplete ? null : scheduled.filter(session => session.status === 'planned' || session.status === 'ready').map(session => session.scheduledStartAt).sort((a, b) => a - b)[0] ?? null })
      }
    } catch (error) {
      if (!enabled || !isLearnReadIncomplete(error)) throw error
      incomplete = true
    }
    return incomplete ? { items, status: 'unavailable' as const } : { items }
}

export async function readJourneyMission(
  ctx: Parameters<typeof requireLearnV2QueryAccess>[0],
  id: Id<'learningVoids'> | string | null,
  cohort: JourneyTeachingCohort,
  options?: { requireBrokenCarry?: boolean, redactTeachingContent?: boolean },
) {
  return await mission(ctx, id, options?.requireBrokenCarry ?? false, cohort, options?.redactTeachingContent ?? false)
}

async function mission(ctx: Parameters<typeof requireLearnV2QueryAccess>[0], id?: Id<'learningVoids'> | string | null, requireBrokenCarry = false, cohort: JourneyTeachingCohort = LEGACY_JOURNEY_COHORT, redactTeachingContent = false) {
  const userId = await requireLearnV2QueryAccess(ctx)
  ctx = responsePrivacyReadContext(ctx, userId)
  const target = id === undefined ? await currentMissionId(ctx, userId)
    : typeof id === 'string' ? ctx.db.normalizeId('learningVoids', id) : null
  if (!target) return null
  const owned = await ownedVoid(ctx, userId, target, LEARN_MEASUREMENT_CAPABILITIES.responses && !requireBrokenCarry, cohort)
  return owned ? await journey(ctx, userId, owned.row, owned.folder, requireBrokenCarry, cohort, redactTeachingContent) : null
}

async function currentMissionId(ctx: Parameters<typeof requireLearnV2QueryAccess>[0], userId: string, requireBounded = true) {
  const rows = await readOrdinaryVoids(ctx, userId)
  if (rows.length > MAX_VOIDS) {
    if (requireBounded) throw new Error('Learn V2 Learning Void list exceeds its bounded contract')
    return null
  }
  return rows.find(row => !['completed', 'archived'].includes(row.status))?._id ?? null
}

const getMissionTeaching = defineTeachingRead({
  name: 'learnV2Journey.getMission',
  scope: async (ctx, userId, args) => {
    const learningVoidId = typeof args.learningVoidId === 'string' ? ctx.db.normalizeId('learningVoids', args.learningVoidId) : null
    return learningVoidId ? await teachingReadScope(ctx, userId, [{ kind: 'learning_void', id: learningVoidId }]) : null
  },
  args: { learningVoidId: v.union(v.id('learningVoids'), v.string(), v.null()) },
  returns: v.union(journeyValidator, v.null()),
  handler: (ctx, args) => mission(ctx, args.learningVoidId),
  metadataFallback: (ctx, args) => mission(ctx, args.learningVoidId, true),
}, { hasContent: value => Boolean(value?.sources.items.some(row => row.excerpt)), metadataBeforeAdmission: true })
const missionUnavailable = { admission: { version: LEARN_HELP_ADMISSION_VERSION, status: 'denied', reasonCode: 'unavailable' }, value: null } as const
const missionDelivery = budgetLearnMutation((ctx, args) => ctx.runMutation(makeFunctionReference<'mutation'>('learnV2Journey:deliverMissionWithinBudget'), args), getMissionTeaching.delivery, missionUnavailable)
export const getMission = query({ ...getMissionTeaching.query,
  handler: (ctx, args) => withLearnReadBudget(ctx, ctx => getMissionTeaching.query.handler(ctx, args), null) })
export const deliverMissionWithinBudget = pilotInternalMutation({ ...getMissionTeaching.delivery, ...missionDelivery.internal })
export const getMissionDelivery = mutation({ ...getMissionTeaching.delivery, ...missionDelivery.public })

const getCurrentMissionTeaching = defineTeachingRead({
  name: 'learnV2Journey.getCurrentMission',
  scope: async (ctx, userId) => {
    const id = await currentMissionId(ctx, userId, false)
    return id ? await teachingReadScope(ctx, userId, [{ kind: 'learning_void', id }]) : null
  },
  args: {},
  returns: v.union(journeyValidator, v.null()),
  handler: ctx => mission(ctx),
  metadataFallback: ctx => mission(ctx, undefined, true),
}, { hasContent: value => Boolean(value?.sources.items.some(row => row.excerpt)), metadataBeforeAdmission: true })
const currentDelivery = budgetLearnMutation((ctx, args) => ctx.runMutation(makeFunctionReference<'mutation'>('learnV2Journey:deliverCurrentMissionWithinBudget'), args), getCurrentMissionTeaching.delivery, missionUnavailable)
export const getCurrentMission = query({ ...getCurrentMissionTeaching.query,
  handler: (ctx, args) => withLearnReadBudget(ctx, ctx => getCurrentMissionTeaching.query.handler(ctx, args), null) })
export const deliverCurrentMissionWithinBudget = pilotInternalMutation({ ...getCurrentMissionTeaching.delivery, ...currentDelivery.internal })
export const getCurrentMissionDelivery = mutation({ ...getCurrentMissionTeaching.delivery, ...currentDelivery.public })

async function sourceCanCalibrate(
  ctx: Parameters<typeof requireLearnV2QueryAccess>[0],
  userId: string,
  learningVoid: VoidRow,
  blueprint: BlueprintRow,
  sourceSnapshotId: Id<'learnSourceSnapshots'>,
  cohort: JourneyTeachingCohort,
  cache: Map<string, boolean>,
): Promise<boolean> {
  const key = String(sourceSnapshotId)
  const cached = cache.get(key)
  if (cached !== undefined) return cached

  const compute = async (): Promise<boolean> => {
    const source = await ctx.db.get(sourceSnapshotId)
    if (
      !source
      || source.userId !== userId
      || source.learningVoidId !== learningVoid._id
      || source.blueprintRevisionId !== blueprint._id
      || (cohort.teachingGuard && hasStoredPilotScope(source))
      || (source.effectiveStatus ?? source.status) !== 'user_accepted'
      || source.status !== 'user_accepted'
      || source.evidencePurgedAt !== undefined
      || source.rightsStatus === 'prohibited'
      || source.publicRightsKey === 'denied'
      || source.conflictStatus !== 'clear'
    ) {
      return false
    }
    const identity = await ctx.db.get(source.sourceIdentityId)
    if (
      !identity
      || identity.userId !== userId
      || identity.learningVoidId !== learningVoid._id
      || identity.tombstonedAt !== undefined
    ) {
      return false
    }
    if (await isDownstreamPublicSourceWithdrawn(ctx, source, identity, { learningVoid })) {
      return false
    }
    if (!await sourceBodyAvailable(ctx, userId, source._id)) {
      return false
    }
    const excerpt = await ctx.db.query('learnSourceExcerpts')
      .withIndex('by_userId_and_sourceSnapshotId_and_evidencePurgedAt', q =>
        q.eq('userId', userId).eq('sourceSnapshotId', source._id).eq('evidencePurgedAt', undefined))
      .first()
    if (!excerpt || excerpt.userId !== userId || excerpt.evidencePurgedAt !== undefined || excerpt.rightsStatus === 'prohibited') {
      return false
    }
    if (source.rightsStatus === 'permitted' && excerpt.rightsStatus === 'permitted' && Boolean(excerpt.excerpt?.trim())) {
      return true
    }
    return identity.origin === 'folder_document'
      && Boolean(identity.folderDocumentId)
      && typeof source.contentHash === 'string'
      && typeof source.sourceRevision === 'string'
  }

  const result = await compute()
  cache.set(key, result)
  return result
}

async function objectiveCanCalibrate(
  ctx: Parameters<typeof requireLearnV2QueryAccess>[0],
  userId: string,
  learningVoid: VoidRow,
  blueprint: BlueprintRow,
  objective: Doc<'learnObjectives'>,
  cohort: JourneyTeachingCohort,
  cache: Map<string, boolean>,
): Promise<boolean> {
  if (objective.coverage === 'gap') return false
  const links = await ctx.db.query('learnObjectiveSources')
    .withIndex('by_userId_and_objectiveId_and_sourceSnapshotId', q => q.eq('userId', userId).eq('objectiveId', objective._id))
    .take(MAX_SOURCES + 1)
  if (links.length > MAX_SOURCES) throw new Error('Learn V2 objective evidence exceeds its bounded contract')
  if (links.length > 8) return false
  for (const link of links) {
    if (link.coverage === 'gap') continue
    if (await sourceCanCalibrate(ctx, userId, learningVoid, blueprint, link.sourceSnapshotId, cohort, cache)) {
      return true
    }
  }
  return false
}

/**
 * Authorized, content-redacted calibration projection. Exposes ONLY safe
 * revision pins, objective calibration readiness booleans, and attempt
 * summaries (zero source excerpts, titles, locators, domains, withdrawn source
 * metadata, rubrics, or answer keys) so calibration can continue on surviving
 * supported objectives after a partial source withdrawal denies `getMission`.
 */
function projectSafeCalibrationScheduleInput(raw: string | undefined) {
  if (!raw) return undefined
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  }
  catch {
    return undefined
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined
  const record = parsed as Record<string, unknown>
  if (
    typeof record.timezone !== 'string' || !record.timezone.trim()
    || typeof record.startLocalDate !== 'string' || !record.startLocalDate.trim()
    || (record.targetLocalDate !== null && record.targetLocalDate !== undefined && typeof record.targetLocalDate !== 'string')
    || typeof record.sessionMinutes !== 'number' || !Number.isFinite(record.sessionMinutes)
    || !Array.isArray(record.availability)
  ) {
    return undefined
  }
  const availability = record.availability.flatMap((slot) => {
    if (!slot || typeof slot !== 'object' || Array.isArray(slot)) return []
    const row = slot as Record<string, unknown>
    if (
      typeof row.weekday !== 'number' || !Number.isInteger(row.weekday)
      || typeof row.start !== 'string' || typeof row.end !== 'string'
    ) {
      return []
    }
    return [{ weekday: row.weekday, start: row.start, end: row.end }]
  })
  const blackoutDates = Array.isArray(record.blackoutDates)
    ? record.blackoutDates.filter((entry): entry is string => typeof entry === 'string')
    : []
  const reviewIntervalsDays = Array.isArray(record.reviewIntervalsDays)
    ? record.reviewIntervalsDays.filter((entry): entry is number => typeof entry === 'number' && Number.isFinite(entry))
    : [1, 3]
  const minRestMinutes = typeof record.minRestMinutes === 'number' && Number.isFinite(record.minRestMinutes)
    ? record.minRestMinutes
    : 720
  return {
    version: 'learn-v2.schedule-input.v1' as const,
    timezone: record.timezone,
    startLocalDate: record.startLocalDate,
    targetLocalDate: typeof record.targetLocalDate === 'string' ? record.targetLocalDate : null,
    sessionMinutes: record.sessionMinutes,
    availability,
    blackoutDates,
    reviewIntervalsDays,
    minRestMinutes,
  }
}

function projectSafeCalibrationPlanReasonCodes(raw: string | undefined): string[] {
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw) as { reasonCodes?: unknown }
    return Array.isArray(parsed?.reasonCodes)
      ? parsed.reasonCodes.filter((code): code is string => typeof code === 'string')
      : []
  }
  catch {
    return []
  }
}

async function readCalibrationPlanPreview(
  ctx: Parameters<typeof requireLearnV2QueryAccess>[0],
  userId: string,
  voidRow: VoidRow,
  blueprint: BlueprintRow,
  cohort: JourneyTeachingCohort,
) {
  if (voidRow.status !== 'plan_review') return null
  const roots = await ctx.db.query('studyPlans')
    .withIndex('by_userId_and_learningVoidId', q => q.eq('userId', userId).eq('learningVoidId', voidRow._id))
    .take(2)
  if (roots.length !== 1) return null
  const root = roots[0]!
  if (!cohort.allows([voidRow.teachingExecutionRef, root.teachingExecutionRef]) || (cohort.teachingGuard && hasStoredPilotScope(root))) {
    return null
  }
  const latest = await ctx.db.query('studyPlanRevisions')
    .withIndex('by_userId_and_studyPlanId_and_revision', q => q.eq('userId', userId).eq('studyPlanId', root._id))
    .order('desc')
    .first()
  if (
    !latest
    || latest.userId !== userId
    || latest.learningVoidId !== voidRow._id
    || latest.status !== 'draft'
    || typeof latest.recordRevision !== 'number'
    || latest.blueprintRevisionId !== blueprint._id
    || latest.blueprintRecordRevision !== blueprint.recordRevision
    || !cohort.allows([voidRow.teachingExecutionRef, latest.teachingExecutionRef])
    || (cohort.teachingGuard && hasStoredPilotScope(latest))
  ) {
    return null
  }
  const scheduleInput = projectSafeCalibrationScheduleInput(latest.inputSnapshot)
  return {
    _id: latest._id,
    status: 'draft' as const,
    revision: latest.revision,
    recordRevision: latest.recordRevision,
    ...(latest.feasibility ? { feasibility: latest.feasibility } : {}),
    reasonCodes: projectSafeCalibrationPlanReasonCodes(latest.resultSnapshot),
    ...(scheduleInput ? { scheduleInput } : {}),
  }
}

export async function inspectOwnedJourneyVoidForTreatment(
  ctx: Parameters<typeof requireLearnV2QueryAccess>[0],
  userId: string,
  id: Id<'learningVoids'>,
  cohort: JourneyTeachingCohort,
): Promise<{ readonly owned: boolean; readonly calibrationRecoverable: boolean }> {
  if (isPhaseDTeachingRuntimeActive()) {
    const owner = await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', userId)).unique()
    if (!owner || observeRootTeachingAccount(owner) === 'invalid') return { owned: false, calibrationRecoverable: false }
  }
  try {
    const owned = await ownedVoid(ctx, userId, id, LEARN_MEASUREMENT_CAPABILITIES.responses, cohort)
    if (!owned || owned.row.status === 'archived') return { owned: false, calibrationRecoverable: false }
    let blueprint: BlueprintRow | null = null
    try {
      blueprint = await currentBlueprint(ctx, userId, owned.row)
    }
    catch (error) {
      if (error instanceof LearnBlueprintAuthorityError || error instanceof LearnTeachingScopeError) {
        return { owned: true, calibrationRecoverable: false }
      }
      if (error instanceof Error && error.message === 'Active Blueprint pointer is unavailable') {
        return { owned: true, calibrationRecoverable: false }
      }
      throw error
    }
    if (blueprint && (!cohort.allows([owned.row.teachingExecutionRef, blueprint.teachingExecutionRef]) || (cohort.teachingGuard && hasStoredPilotScope(blueprint)))) {
      return { owned: false, calibrationRecoverable: false }
    }
    const calibrationRecoverable = Boolean(blueprint) && (owned.row.status === 'calibration' || owned.row.status === 'plan_review')
    return { owned: true, calibrationRecoverable }
  }
  catch (error) {
    if (error instanceof LearnTeachingScopeError) return { owned: false, calibrationRecoverable: false }
    throw error
  }
}

export async function readJourneyCalibrationState(
  ctx: Parameters<typeof requireLearnV2QueryAccess>[0],
  id: Id<'learningVoids'> | string | null,
  cohort: JourneyTeachingCohort,
  options?: {
    admissionEndpointName?: string
    denyAsNull?: boolean
  },
): Promise<Infer<typeof journeyCalibrationStateValidator> | null> {
  return await withLearnReadBudget(ctx, async scoped => {
    const userId = await requireLearnV2QueryAccess(scoped)
    const target = typeof id === 'string' ? scoped.db.normalizeId('learningVoids', id) : null
    if (!target) return null
    if (isPhaseDTeachingRuntimeActive()) {
      const owner = await scoped.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', userId)).unique()
      if (!owner || observeRootTeachingAccount(owner) === 'invalid') return null
    }
    const privacyCtx = responsePrivacyReadContext(scoped, userId)
    try {
      let owned: Awaited<ReturnType<typeof ownedVoid>>
      try {
        owned = await ownedVoid(privacyCtx, userId, target, LEARN_MEASUREMENT_CAPABILITIES.responses, cohort)
      }
      catch (error) {
        if (error instanceof LearnTeachingScopeError) return null
        throw error
      }
      if (!owned || owned.row.status === 'archived') return null

      let blueprint: BlueprintRow | null
      try {
        blueprint = await currentBlueprint(privacyCtx, userId, owned.row)
      }
      catch (error) {
        if (error instanceof LearnBlueprintAuthorityError || error instanceof LearnTeachingScopeError) return null
        if (error instanceof Error && error.message === 'Active Blueprint pointer is unavailable') return null
        throw error
      }
      if (
        !blueprint
        || !cohort.allows([owned.row.teachingExecutionRef, blueprint.teachingExecutionRef])
        || (cohort.teachingGuard && hasStoredPilotScope(blueprint))
      ) {
        return null
      }

      if (LEARN_MEASUREMENT_CAPABILITIES.responses && await hasOpenLearnHelp(privacyCtx, userId)) {
        const endpointName = options?.admissionEndpointName ?? 'learnV2Journey.getCalibrationState'
        const admission = await inspectLearnHelpForOwner(
          privacyCtx,
          userId,
          {
            version: LEARN_HELP_ADMISSION_VERSION,
            kind: 'replay',
            scope: {
              references: [
                { kind: 'learning_void', id: owned.row._id },
                { kind: 'folder', id: owned.folder._id },
              ],
            },
            ordinaryOnly: true,
            idempotencyKey: await helpAdmissionKey(
              `${endpointName}:${await privacyDigest({ learningVoidId: owned.row._id })}`,
              'query_read_admission',
            ),
          },
          null,
          cohort.teachingGuard,
        )
        if (admission.status !== 'ordinary') {
          if (options?.denyAsNull) return null
          const denied = admission.status === 'denied'
            ? admission
            : { version: LEARN_HELP_ADMISSION_VERSION, status: 'denied' as const, reasonCode: 'unavailable' as const }
          const checkDestination = denied.reasonCode === 'test_open'
            ? await resolveOpenCheckDestinationForOwner(privacyCtx, userId)
            : null
          throw new ConvexError({
            admission: denied,
            ...(checkDestination ? { checkDestination } : {}),
          })
        }
      }

      const objectives = await privacyCtx.db.query('learnObjectives')
        .withIndex('by_userId_and_blueprintRevisionId_and_order', q => q.eq('userId', userId).eq('blueprintRevisionId', blueprint._id))
        .take(MAX_OBJECTIVES + 1)
      if (objectives.length > MAX_OBJECTIVES) throw new Error('Learn V2 map exceeds its bounded contract')

      const sourceSupportCache = new Map<string, boolean>()
      const projectedObjectives: Infer<typeof journeyCalibrationStateValidator>['objectives'] = []
      for (const objective of objectives) {
        const projected = projectObjective(objective, blueprint.recordRevision)
        const calibratable = await objectiveCanCalibrate(privacyCtx, userId, owned.row, blueprint, objective, cohort, sourceSupportCache)
        projectedObjectives.push({
          _id: projected._id,
          order: projected.order,
          title: projected.title,
          capability: projected.capability,
          ...(projected.coverage !== undefined ? { coverage: projected.coverage } : {}),
          calibratable,
        })
      }

      const rawAttempts = await privacyCtx.db.query('masteryAttempts')
        .withIndex('by_userId_and_blueprintRevisionId_and_kind', q =>
          q.eq('userId', userId).eq('blueprintRevisionId', blueprint._id).eq('kind', 'calibration'))
        .take(MAX_ATTEMPTS_PER_OBJECTIVE + 1)
      if (rawAttempts.length > MAX_ATTEMPTS_PER_OBJECTIVE) throw new Error('Learn V2 calibration attempts exceed their bounded contract')
      const calibrationAttempts = rawAttempts.filter(row =>
        cohort.allows([owned.row.teachingExecutionRef, row.teachingExecutionRef])
        && (!cohort.teachingGuard || !hasStoredPilotScope(row)),
      )
      const readAttempt = async (row: Doc<'masteryAttempts'>) => {
        const safe = await privacyRead(
          privacyCtx,
          userId,
          ['journey-calibration-attempt', row._id],
          projectUnavailableAttempt(row),
          attemptCtx => projectAttempt(attemptCtx, row, true, cohort.teachingGuard),
        )
        return projectFields(journeyCalibrationAttemptValidator.fields, safe)
      }
      const projectedAttempts = await Promise.all(calibrationAttempts.map(readAttempt))
      const planPreview = await readCalibrationPlanPreview(privacyCtx, userId, owned.row, blueprint, cohort)

      return {
        learningVoid: {
          _id: owned.row._id,
          status: owned.row.status,
          revision: owned.row.revision,
        },
        currentBlueprint: {
          _id: blueprint._id,
          status: blueprint.status,
          revision: blueprint.revision,
          recordRevision: blueprint.recordRevision,
        },
        objectives: projectedObjectives,
        calibration: {
          attempts: projectedAttempts,
          completed: owned.row.status !== 'calibration' && calibrationAttempts.length >= 3,
        },
        ...(planPreview ? { planPreview } : {}),
      }
    }
    catch (error) {
      if (isLearnReadIncomplete(error)) return null
      throw error
    }
  }, null)
}

export const getCalibrationState = query({
  args: { learningVoidId: v.union(v.id('learningVoids'), v.string(), v.null()) },
  returns: v.union(journeyCalibrationStateValidator, v.null()),
  handler: async (ctx, args) => await readJourneyCalibrationState(ctx, args.learningVoidId, LEGACY_JOURNEY_COHORT),
})

/** A bounded, owner-scoped session handoff. Routes use this instead of
 * reconstructing authoritative revisions from content fragments. */
export const getSessionCandidate = query({
  args: { learningVoidId: v.union(v.id('learningVoids'), v.string()), studySessionId: v.union(v.id('studySessions'), v.string()) },
  returns: v.union(journeySessionCandidateValidator, v.null()),
  handler: async (ctx, args) => await readJourneySessionCandidate(ctx, args, LEGACY_JOURNEY_COHORT),
})

export async function readJourneySessionCandidate(
  ctx: Parameters<typeof requireLearnV2QueryAccess>[0],
  args: { learningVoidId: Id<'learningVoids'> | string, studySessionId: Id<'studySessions'> | string },
  cohort: JourneyTeachingCohort,
) {
  return await withLearnReadBudget(ctx, async ctx => {
    const userId = await requireLearnV2QueryAccess(ctx)
    const learningVoidId = ctx.db.normalizeId('learningVoids', args.learningVoidId)
    const studySessionId = ctx.db.normalizeId('studySessions', args.studySessionId)
    if (!learningVoidId || !studySessionId) return null
    const owner = isPhaseDTeachingRuntimeActive()
      ? await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', userId)).unique()
      : undefined
    if (owner === null || (owner !== undefined && observeRootTeachingAccount(owner) === 'invalid')) return null
    const owned = await ownedVoid(ctx, userId, learningVoidId, false, cohort)
    if (!owned) return null
    const session = await getLearnSession(ctx, studySessionId)
    if (!session || session.userId !== userId || !cohort.allows([owned.row.teachingExecutionRef, session.teachingExecutionRef]) || (cohort.teachingGuard && hasStoredPilotScope(session))) return null
    if (!LEARN_MEASUREMENT_CAPABILITIES.responses && isStoredDedicatedLearnCheck(session)) return null
    const isVersionedTestOnly = Boolean(cohort.teachingGuard && isTestOnlyMeasurementSession(session))
    let versionedDelayedOpp: Doc<'learnAssessmentOpportunities'> | null = null
    if (isVersionedTestOnly) {
      if (!isPhaseEDelayedTestOnlySession(session)) return null
      const opp = session.assessmentOpportunityId ? await ctx.db.get(session.assessmentOpportunityId) : null
      if (!opp || opp.userId !== userId || !cohort.allows([owned.row.teachingExecutionRef, opp.teachingExecutionRef]) || hasStoredPilotScope(opp)) return null
      versionedDelayedOpp = opp
    }
    const plan = await ctx.db.get(session.studyPlanRevisionId)
    if (!plan || plan.userId !== userId || plan.learningVoidId !== owned.row._id || !cohort.allows([owned.row.teachingExecutionRef, session.teachingExecutionRef, plan.teachingExecutionRef]) || (cohort.teachingGuard && hasStoredPilotScope(plan))) return null
    const authority = await readLearnSessionPlanAuthority(ctx, userId, session, plan)
    if (!authority) return null
    if (!plan.blueprintRevisionId) return null
    const blueprint = await ctx.db.get(plan.blueprintRevisionId)
    const objective = await ctx.db.get(session.primaryObjectiveId)
    if (!blueprint || blueprint.userId !== userId || blueprint.status !== 'accepted'
      || !cohort.allows([owned.row.teachingExecutionRef, blueprint.teachingExecutionRef])
      || (cohort.teachingGuard && hasStoredPilotScope(blueprint))
      || plan.blueprintRecordRevision !== blueprint.recordRevision
      || !objective || objective.userId !== userId || objective.blueprintRevisionId !== blueprint._id) return null
    try { await requireActiveBlueprint(ctx, userId, owned.row, blueprint._id) }
    catch (error) {
      if (LEARN_MEASUREMENT_CAPABILITIES.responses && !(error instanceof LearnBlueprintAuthorityError)) throw error
      return null
    }
    const usesStartedContent = (session.status === 'in_progress' || session.status === 'completed')
      && session.startedSessionContentRevision !== undefined
    const content = usesStartedContent
      ? await ctx.db.query('sessionContent').withIndex('by_userId_and_studySessionId_and_revision', q => q.eq('userId', userId).eq('studySessionId', session._id).eq('revision', session.startedSessionContentRevision!)).unique()
      : await ctx.db.query('sessionContent').withIndex('by_userId_and_studySessionId_and_revision', q => q.eq('userId', userId).eq('studySessionId', session._id)).order('desc').first()
    const requireStartedPin = session.status === 'in_progress'
      || (session.status === 'completed' && (
        session.startedSessionContentId !== undefined
        || session.startedSessionContentRevision !== undefined
        || isProspectivePhaseDSession(session, content)
      ))
    const contentIsPinned = Boolean(content?.status === 'published'
      && cohort.allows([owned.row.teachingExecutionRef, session.teachingExecutionRef, content.teachingExecutionRef])
      && (!cohort.teachingGuard || !hasStoredPilotScope(content))
      && content.studyPlanRevisionId === plan._id
      && content.blueprintRevisionId === blueprint._id
      && content.objectiveId === objective._id
      && (!requireStartedPin
        || session.startedSessionContentId === content._id && session.startedSessionContentRevision === content.revision))
    if (cohort.teachingGuard && content && isTestOnlyMeasurementSession(content) && !isVersionedTestOnly) return null
    if (shouldFailClosedOnPhaseDRecord(owner, 'today', session, content)) return null
    const phaseDEnabled = owner !== undefined && resolveCallerPhaseDEligibility(owner, 'today').phaseDEnabled
    let exposeContent = contentIsPinned
    let readinessBlock: LearnSessionAdmissionBlock | undefined
    const skipInstructionalAdmission = isMeasurementOnlySession(session) || isVersionedTestOnly
    const pendingMeasurementCheck = phaseDEnabled && !skipInstructionalAdmission
      && LEARN_MEASUREMENT_CAPABILITIES.responses
      && await isPendingMeasurementCheckDelivery(ctx, userId, {
        session,
        blueprint,
        objective,
        plan,
        learningVoid: owned.row,
      })
    if (isVersionedTestOnly && cohort.teachingGuard && versionedDelayedOpp) {
      const now = Date.now()
      if (versionedDelayedOpp.submissionId === undefined && session.scheduledEndAt !== undefined && session.scheduledEndAt < now) {
        return null
      }
      const delayedState = await readLearnAssessmentStateForOwner(ctx, userId, versionedDelayedOpp._id, 'today', undefined, undefined, cohort.teachingGuard)
      const isFutureDelayedWindow = versionedDelayedOpp.submissionId === undefined
        && delayedState.status === 'unavailable'
        && delayedState.reasonCodes.includes('outside_window')
        && now < versionedDelayedOpp.openAt
      if (delayedState.status !== 'available' && !isFutureDelayedWindow) {
        return null
      }
      if (
        delayedState.status === 'available'
        && session.status !== 'in_progress'
        && session.status !== 'completed'
        && !delayedState.capabilities.canDeliver
        && !delayedState.capabilities.canSubmit
      ) {
        return null
      }
    }
    else if (phaseDEnabled && !skipInstructionalAdmission && !pendingMeasurementCheck) {
      const isTeachingOnlyPhaseDV2 = Boolean(
        contentIsPinned
        && content
        && content.contentVersion === LEARN_V2_PURPOSE_SESSION_CONTENT_VERSION
        && content.teachingAvailability === 'teaching_only_t1_t2',
      )
      if (isTeachingOnlyPhaseDV2 && content) {
        const studyPlan = await ctx.db.get(plan.studyPlanId)
        if (
          !studyPlan
          || studyPlan.userId !== userId
          || !cohort.allows([owned.row.teachingExecutionRef, studyPlan.teachingExecutionRef])
          || (cohort.teachingGuard && hasStoredPilotScope(studyPlan))
          || owned.row.status === 'archived'
          || owned.row.status === 'failed'
          || !await getLiveFolder(ctx, userId, owned.row.folderId)
          || !await readLearnSessionPlanAuthority(ctx, userId, session, plan, studyPlan)
        ) {
          exposeContent = false
        }
        else if (session.status === 'ready') {
          const prereq = await readSessionPrerequisiteReadiness(ctx, userId, {
            studySessionId: session._id,
            learningVoidId: owned.row._id,
            blueprintRevisionId: blueprint._id,
            primaryObjectiveId: objective._id,
            expectedTeachingExecutionRef: session.teachingExecutionRef,
          })
          if (prereq.readiness.status !== 'ready') {
            exposeContent = false
            readinessBlock = prereq.readiness
          }
        }
      }
      else if (session.status === 'ready') {
        if (contentIsPinned && content) {
          const studyPlan = await ctx.db.get(plan.studyPlanId)
          if (!studyPlan || studyPlan.userId !== userId || !cohort.allows([owned.row.teachingExecutionRef, studyPlan.teachingExecutionRef]) || (cohort.teachingGuard && hasStoredPilotScope(studyPlan))) return null
          const admission = await evaluateSessionAdmissionForOwner(ctx, userId, {
            flow: 'today',
            learningVoid: owned.row,
            blueprintRevision: blueprint,
            studyPlan,
            studyPlanRevision: plan,
            studySession: session,
            primaryObjective: objective,
            sessionContent: content,
            expectedTeachingExecutionRef: session.teachingExecutionRef,
          })
          if (admission.status === 'blocked') {
            exposeContent = false
            readinessBlock = admission.block
          }
        }
        else {
          const prereq = await readSessionPrerequisiteReadiness(ctx, userId, {
            studySessionId: session._id,
            learningVoidId: owned.row._id,
            blueprintRevisionId: blueprint._id,
            primaryObjectiveId: objective._id,
            expectedTeachingExecutionRef: session.teachingExecutionRef,
          })
          if (prereq.readiness.status !== 'ready') {
            exposeContent = false
            readinessBlock = prereq.readiness
          }
        }
      }
      else if (session.status === 'in_progress' && contentIsPinned && content) {
        const studyPlan = await ctx.db.get(plan.studyPlanId)
        if (!studyPlan || studyPlan.userId !== userId || !cohort.allows([owned.row.teachingExecutionRef, studyPlan.teachingExecutionRef]) || (cohort.teachingGuard && hasStoredPilotScope(studyPlan)) || !await isAdmittedSessionContinuationValid(ctx, userId, {
          learningVoid: owned.row,
          blueprintRevision: blueprint,
          studyPlan,
          studyPlanRevision: plan,
          studySession: session,
          sessionContent: content,
        })) {
          exposeContent = false
        }
      }
    }
    let teachingPhaseD: Infer<typeof learnV2JourneyPhaseDSummaryValidator> | undefined
    let teachingProjection: Extract<LearnTodayTeachingProjection, { status: 'available' }> | undefined
    const projectableSessionStatus = session.status === 'ready'
      || session.status === 'in_progress'
      || session.status === 'completed'
    if (
      phaseDEnabled
      && owner
      && projectableSessionStatus
      && exposeContent
      && content
      && content.contentVersion === LEARN_V2_PURPOSE_SESSION_CONTENT_VERSION
      && !skipInstructionalAdmission
      && !pendingMeasurementCheck
    ) {
      const projected = await loadPhaseDSessionProjectionForOwner(ctx, userId, {
        flow: 'today',
        owner,
        session,
        plan,
        learningVoid: owned.row,
        blueprint,
        objective,
        content,
        includeSavedResponse: false,
        ...(cohort.teachingGuard ? { guard: cohort.teachingGuard } : {}),
      })
      const apiProjection = projected
        ? buildTodayTeachingProjection(projected, {
            studySessionId: session._id,
            sessionStatus: session.status,
          })
        : null
      if (!projected || !apiProjection) {
        exposeContent = false
      }
      else {
        teachingPhaseD = {
          contentVersion: LEARN_V2_PURPOSE_SESSION_CONTENT_VERSION,
          sessionContentId: content._id,
          contentRevision: content.revision,
          purpose: projected.purpose,
          workload: projected.workload,
          teachingAvailability: projected.teachingAvailability,
          assessmentEligibility: projected.assessmentEligibility,
          retrievalState: projected.retrievalState,
          formativeStage: {
            currentStage: projected.formativeStage.currentStage,
            retrievalApplicability: projected.formativeStage.retrievalApplicability,
            applicationReady: projected.formativeStage.applicationReady,
            applicationBlockingReasons: projected.formativeStage.applicationBlockingReasons,
            applicationSealed: projected.formativeStage.applicationSealed,
            activeTestOpen: projected.formativeStage.activeTestOpen,
          },
          releasedSurfaceRoles: projected.surfaces.map(surface => surface.role),
          withheldSurfaceRoles: projected.withheldSurfaces.map(surface => surface.role),
          teachingEpoch: projected.teachingEpoch,
        }
        teachingProjection = apiProjection
      }
    }
    const projectedEstimatedMinutes = teachingPhaseD
      ? teachingPhaseD.workload.effectiveDurationMinutes
      : phaseDEnabled
        ? resolveEffectiveSessionDurationMinutes(session, objective)
        : (objective.estimatedMinutes ?? null)
    const admission = exposeContent && observedTodayAdmission(ctx, userId, { studySessionId })
    const exposedOpportunityId = admission && !admission.canvasThreadId && admission.opportunityId === session.assessmentOpportunityId
      ? admission.opportunityId
      : (cohort.teachingGuard && exposeContent ? session.assessmentOpportunityId : undefined)
    return { status: session.status, studySessionId: session._id, sessionRevision: session.revision, scheduledStartAt: session.scheduledStartAt, scheduledEndAt: session.scheduledEndAt, timezone: session.timezone, objective: { title: objective.title, capability: objective.capability, estimatedMinutes: projectedEstimatedMinutes }, plan: { recordRevision: authority.recordRevision ?? 1 }, blueprint: { recordRevision: blueprint.recordRevision }, content: exposeContent && content ? { revision: content.revision } : null,
      ...(cohort.teachingGuard && session.assessmentPurpose ? { assessmentPurpose: session.assessmentPurpose } : {}),
      ...(readinessBlock ? { readiness: readinessBlock } : {}),
      ...(teachingPhaseD ? { teachingPhaseD } : {}),
      ...(teachingProjection ? { teachingProjection } : {}),
      ...(exposedOpportunityId ? { assessmentOpportunityId: exposedOpportunityId } : {}) }
  }, null)
}
