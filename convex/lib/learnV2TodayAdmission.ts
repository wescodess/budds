import { getLearnSession, legacyLearnSessionReads } from './learnV2SessionStates'
import { getDocumentSize } from 'convex/values'
import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../_generated/server'
import { LEARN_MEASUREMENT_CAPABILITIES, LEARN_MEASUREMENT_STORAGE_VERSION } from '../../shared/learn-v2-measurement-storage-manifest'
import { LEARN_TODAY_SYSTEM_MISSING } from '../../shared/learn-v2-delayed-check'
import { LEARN_V2_ASSESSMENT_DISCLOSURE_VERSION } from '../../shared/learn-v2-assessment-disclosure'
import { ADAPTIVE_V2_PILOT_MANIFEST, adaptiveV2PilotDecision } from '../../shared/adaptive-v2-pilot-policy'
import { learnAssessmentBoundSurface, learnMeasurementItemPinsSchema } from '../../shared/learn-v2-measurement'
import { isFrozenTodayCanvasAssignment, learnTodayCheckRoute, todayCanvasChecksEnabled } from '../../shared/learn-v2-today-check'
import type { AdaptiveAssessmentReference } from '../../shared/learn-adaptive-activity-plan'
import { readVerifiedCanvasAssessmentReference } from './learnAdaptiveActivityPlan'
import { privacyDigest } from './learnV2ResponsePrivacy'
import { privacyRead } from './learnV2PrivacyReadContext'
import { hasLearnV2Access } from './learnV2Access'
import { hasAccountDeletionTombstone } from './accountDeletionTombstone'
import { hasAdaptiveExperienceAccess } from './adaptiveLearnAccess'
import { getFrozenLearnMeasurementProtocol, measurementWindowPolicyDigest, todayPresentationPolicy, type LearnMeasurementProtocol } from './learnV2MeasurementAssignment'
import type { AdmittedAssignment } from './learnV2Measurement'
import { measurementAllocationMatches } from './learnV2MeasurementAllocation'
import { measurementItemReason, measurementScopeReason, todayMeasurementCaseExposed } from './learnV2MeasurementChecks'
import { isLearnReadIncomplete, learnReadContext, readLearnAuthorityDocument, requireLearnAuthorityReadRoom, throwLearnReadBudgetExceeded } from './learnV2AuthorityReads'
import { enqueueLearnDueWork, learnDueWorkEnabled, retainTodayCloseWork } from './learnV2DueWorkQueue'

export { hasTodayReadRoom, readTodayPreparationRows, TODAY_WRITE_HEADROOM } from './learnV2AuthorityReads'

type ReadCtx = MutationCtx | QueryCtx
type Opportunity = Doc<'learnAssessmentOpportunities'>
type Ledger = Doc<'learnMeasurementTodayLedgers'>
type Entry = Ledger['entries'][number]
type Authority = Doc<'learnMeasurementTodayAuthorities'>
type Grant = Doc<'learnAssessmentExposures'>
type Surface = Entry['surface']
type Availability = Doc<'learnMeasurementTodayAvailability'>

export const MAX_TODAY_ADMISSIONS = 8
export const MAX_TODAY_DEPENDENCIES = 512
export const TODAY_QUEUE_PAGE_SIZE = 16
export const TODAY_ADMISSION_BYTES = { ledger: 16 * 1024, authority: 144 * 1024, opportunity: 12 * 1024, grant: 4 * 1024 } as const
export const TODAY_PLAYABILITY_READ_LIMIT = 'today_preparation_budget'
export const TODAY_COVERAGE_INTERVAL_MS = 60_000
const TODAY_COVERAGE_TOLERANCE_MS = 90_000
const TODAY_COVERAGE_RETENTION_MS = 35 * 86_400_000
export const todayAdmissionEnabled = () => LEARN_MEASUREMENT_CAPABILITIES.responses && LEARN_MEASUREMENT_CAPABILITIES.delivery
  && LEARN_MEASUREMENT_CAPABILITIES.enrollment

const readTodayAvailability = (ctx: ReadCtx) => ctx.db.query('learnMeasurementTodayAvailability').order('desc').first()
const todayDeliveryProtocol = () => todayAdmissionEnabled() && learnDueWorkEnabled() ? getFrozenLearnMeasurementProtocol() : null

function canvasPilotGate(version: string | undefined, input: NonNullable<Parameters<typeof adaptiveV2PilotDecision>[1]>) {
  return version === process.env.LEARN_ADAPTIVE_V2_PILOT_MANIFEST && adaptiveV2PilotDecision(version, input).allowed
}

export async function canvasPilotDecision(userId: string, binding: Opportunity['scoringBinding'], contractVersion: string,
  evaluationVersion: string, manifestVersion: string | undefined, now = Date.now()) {
  return canvasPilotGate(manifestVersion, { model: binding.kind === 'model' ? binding.requestedModel : '', now,
    activityContractVersion: contractVersion, evaluationContractVersion: evaluationVersion,
    learnerHash: await privacyDigest(['adaptive-v2-pilot-cohort.v1', userId]) })
}

async function canvasCoverageGate(now: number) {
  const manifest = ADAPTIVE_V2_PILOT_MANIFEST
  const allowed = canvasPilotGate(manifest.version, { model: manifest.modelPolicies[0]?.model ?? '', now,
    activityContractVersion: manifest.activityContractVersions[0] ?? '', evaluationContractVersion: manifest.evaluationContractVersions[0] ?? '',
    learnerHash: manifest.cohort.subjectHashes[0] ?? '' })
  return allowed ? await privacyDigest([manifest, todayCanvasChecksEnabled()]) : undefined
}

export async function setTodayAvailability(ctx: MutationCtx, enabled: boolean, operator = false): Promise<Availability['_id'] | null> {
  const available = learnDueWorkEnabled()
  if (enabled && !available) return null
  const current = await readTodayAvailability(ctx)
  const now = Date.now()
  if (enabled && available) {
    if (current && current.endedAt === undefined) return current._id
    if (current?.operatorPaused && !operator) return null
    return await ctx.db.insert('learnMeasurementTodayAvailability', { startedAt: now, ...(current ? { resumedAfterShutdown: true as const } : {}) })
  }
  const pause = operator && !enabled
  if (current) {
    if (current.endedAt === undefined || pause && !current.operatorPaused) {
      const endedAt = current.endedAt ?? now
      await ctx.db.patch(current._id, { endedAt, ...(pause ? { operatorPaused: true as const } : {}) })
    }
  } else if (pause) await ctx.db.insert('learnMeasurementTodayAvailability', { startedAt: now, endedAt: now, operatorPaused: true })
  return null
}

export async function recordTodayAvailabilityCoverage(ctx: MutationCtx) {
  if (!Object.values(LEARN_MEASUREMENT_CAPABILITIES).some(Boolean)) return
  const now = Date.now()
  const control = await readTodayAvailability(ctx)
  const protocol = !control?.operatorPaused ? todayDeliveryProtocol() : null
  const protocolDigest = protocol ? await measurementWindowPolicyDigest(protocol) : undefined
  await recordCoverageSample(ctx, now, control, protocolDigest)
  await recordCoverageSample(ctx, now, control, protocolDigest, 'canvas', protocol ? await canvasCoverageGate(now) : undefined)
  const expired = await ctx.db.query('learnMeasurementTodayCoverage').withIndex('by_endsAt', q =>
    q.lt('endsAt', now - TODAY_COVERAGE_RETENTION_MS)).take(8)
  for (const row of expired) await ctx.db.delete(row._id)
}

async function recordCoverageSample(ctx: MutationCtx, now: number, control: Availability | null, protocolDigest: string | undefined,
  surface?: 'canvas', canvasGateDigest?: string) {
  const previous = await ctx.db.query('learnMeasurementTodayCoverage').withIndex('by_surface_and_startedAt', q =>
    q.eq('surface', surface)).order('desc').first()
  if (previous && previous.endsAt > now) return
  const allGatesOn = protocolDigest !== undefined && (surface !== 'canvas' || canvasGateDigest !== undefined)
  const interval = Math.floor(now / TODAY_COVERAGE_INTERVAL_MS)
  const consecutive = previous && interval === Math.floor(previous.endsAt / TODAY_COVERAGE_INTERVAL_MS) + 1
    && now - previous.endsAt <= TODAY_COVERAGE_TOLERANCE_MS
  const controlChanged = !!previous && !!control?.resumedAfterShutdown && control.startedAt > previous.endsAt
  const unchanged = previous && !controlChanged && previous.allGatesOn === allGatesOn && previous.protocolDigest === protocolDigest
    && previous.canvasGateDigest === canvasGateDigest
  if (unchanged && interval === Math.floor(previous.endsAt / TODAY_COVERAGE_INTERVAL_MS)) return
  if (consecutive && unchanged)
    await ctx.db.patch(previous._id, { endsAt: now })
  else await ctx.db.insert('learnMeasurementTodayCoverage', { startedAt: now, endsAt: now, allGatesOn, protocolDigest, surface, canvasGateDigest })
}

async function coverageIncludesWindow(ctx: ReadCtx, entry: Entry) {
  const surface = entry.surface === 'canvas' ? 'canvas' : undefined
  if (surface && entry.canvasGateDigest === undefined) return false
  const run = await ctx.db.query('learnMeasurementTodayCoverage').withIndex('by_surface_and_startedAt', q =>
    q.eq('surface', surface).lte('startedAt', entry.openAt)).order('desc').first()
  if (!run?.allGatesOn || run.protocolDigest !== entry.protocolDigest || run.canvasGateDigest !== entry.canvasGateDigest) return false
  if (run.endsAt >= entry.closeAt) return true
  const next = await ctx.db.query('learnMeasurementTodayCoverage').withIndex('by_surface_and_startedAt', q =>
    q.eq('surface', surface).gt('startedAt', entry.openAt)).first()
  if (!next && Date.now() <= run.endsAt + TODAY_COVERAGE_TOLERANCE_MS) throwLearnReadBudgetExceeded()
  return false
}

async function todayAvailabilityCovers(ctx: ReadCtx, entry: Entry, through: number, entireWindow = false) {
  const generation = entry.availabilityGenerationId && await readLearnAuthorityDocument(ctx, entry.availabilityGenerationId)
  if (!generation) return false
  const since = entireWindow && generation.resumedAfterShutdown ? entry.openAt : entry.admittedAt
  return generation.startedAt <= since && (generation.endedAt ?? Infinity) >= through
}

export async function wakeTodayAdmission(ctx: MutationCtx, userId: string, includeQueued = true) {
  if (!todayAdmissionEnabled()) return
  if (!includeQueued && !await ctx.db.query('learnAssessmentOpportunities').withIndex('by_userId_and_todayAdmission_and_closeAt_and_delayedCheckId', q =>
    q.eq('userId', userId).eq('todayAdmission', 'waiting').gt('closeAt', Date.now())).first()) return
  await enqueueLearnDueWork(ctx, { userId, key: 'today-admission-retry', kind: 'today_retry', dueAt: Date.now() })
}

export function isTodayDelayedAssignment(assignment: AdmittedAssignment, row: Opportunity) {
  return row.purpose.kind === 'measurement_delayed'
    && (assignment.flow === 'v2_today' || isFrozenTodayCanvasAssignment(assignment))
}

export async function usesTodayAdmission(ctx: ReadCtx, row: Opportunity, assignment?: Doc<'learnMeasurementAssignments'> | null) {
  if (row.purpose.kind !== 'measurement_delayed') return false
  if (row.todayAdmission !== undefined) return true
  if (!todayAdmissionEnabled()) return false
  if (row.contextPins.kind !== 'calibration' && row.contextPins.checkSurface?.measurementFlow === 'v2_today') return true
  assignment ??= row.assignmentId ? await ctx.db.get(row.assignmentId) : null
  if (assignment && (assignment.userId !== row.userId || assignment._id !== row.assignmentId)) return false
  return !assignment || assignment.status !== 'admitted' || isTodayDelayedAssignment(assignment, row)
}

export async function readTodayAdmissionLedger(ctx: ReadCtx, userId: string) {
  return await ctx.db.query('learnMeasurementTodayLedgers').withIndex('by_userId', q => q.eq('userId', userId)).unique()
}

export async function todayCapacityAuthorityDigest(ctx: ReadCtx, ledger: Ledger, now: number) {
  const control = await readTodayAvailability(ctx)
  const pins = []
  for (const entry of ledger.entries) {
    const authority = await readLearnAuthorityDocument(ctx, entry.authorityId)
    const row = await readLearnAuthorityDocument(ctx, entry.opportunityId)
    pins.push([authority?.userId, authority?.opportunityId, authority?.revision, authority?.activePlanRevisionId,
      row && sameAuthority(row, entry, authority) ? await authorityInvalidatedAt(ctx, authority, entry) : null,
      row?.userId, row?.assignmentId, row?.revision, now >= entry.openAt && now < Math.min(entry.closeAt, entry.playableUntil)])
  }
  const protocol = getFrozenLearnMeasurementProtocol()
  return await privacyDigest([ledger.revision, ledger.entries, pins, control ?? null, protocol ? await measurementWindowPolicyDigest(protocol) : null,
    ledger.entries.some(entry => entry.surface === 'canvas') ? await canvasCoverageGate(now) : null])
}

export async function readTodayTeachingScope(ctx: ReadCtx, userId: string, row: Opportunity) {
  const { entry } = await readTodayAdmission(ctx, userId, row)
  if (!entry) return null
  const authority = await ctx.db.get(entry.authorityId)
  return authority?.teachingScope ?? null
}

export function todayAdmissionOrder(left: Pick<Opportunity, 'closeAt' | 'delayedCheckId' | '_id'>,
  right: Pick<Opportunity, 'closeAt' | 'delayedCheckId' | '_id'>) {
  return left.closeAt - right.closeAt || compare(left.delayedCheckId, right.delayedCheckId) || compare(left._id, right._id)
}
const compare = (left: string, right: string) => left < right ? -1 : Number(left > right)

async function bindingDigest(row: Opportunity) {
  if (row.contextPins.kind !== 'session') return null
  const { sessionRevision: _startedRevision, ...binding } = row.contextPins
  return await privacyDigest([binding, row.learningVoidId, row.blueprintRevisionId, row.blueprintRecordRevision,
    row.objectiveId, row.assessmentContractDigest, row.assessmentPins, row.purpose, row.scoringBinding, row.originalSlot,
    row.replacesOpportunityId ?? null, row.replacementReason ?? null])
}

export function todayGrantProvenance(surface: Surface) {
  return `learn-v2.assessment-delivery.${surface}.v1`
}

function matchingGrant(entry: Entry, row: Opportunity, grant: Grant | null, now: number) {
  if (row.contextPins.kind !== 'session' || row.assessmentPins.kind !== 'measurement' || !grant
    || getDocumentSize(grant) > TODAY_ADMISSION_BYTES.grant) return false
  const pins = row.assessmentPins.itemPins
  return grant._id === row.deliveryGrantId && grant._id === entry.grantId && grant.userId === row.userId
    && grant.assignmentId === entry.assignmentId && grant.assessmentOpportunityId === row._id
    && grant.learningVoidId === row.learningVoidId && grant.blueprintRevisionId === row.blueprintRevisionId && grant.objectiveId === row.objectiveId
    && grant.studySessionId === entry.studySessionId && grant.threadId === row.contextPins.canvas?.threadId && grant.activityId === row.contextPins.canvas?.activityId
    && grant.caseId === pins.caseId && grant.itemId === pins.itemId && grant.itemRevision === pins.itemRevision
    && grant.familyId === pins.familyId && grant.formLabel === pins.formLabel && grant.projectionDigest === pins.promptDigest
    && grant.purpose === 'delayed_measurement' && ['granted', 'acknowledged'].includes(grant.status)
    && grant.provenanceVersion === todayGrantProvenance(entry.surface) && grant.policyVersion === LEARN_V2_ASSESSMENT_DISCLOSURE_VERSION
    && Number.isFinite(grant.serverTime) && grant.serverTime >= entry.admittedAt && grant.serverTime <= now && grant.serverTime < entry.closeAt
}

function sameAuthority(row: Opportunity, entry: Entry, authority: Authority | null): authority is Authority {
  return !!authority && authority.userId === row.userId && authority.learningVoidId === entry.learningVoidId
    && authority.opportunityId === row._id && authority.dependencyKeys.length <= MAX_TODAY_DEPENDENCIES
    && getDocumentSize(authority) <= TODAY_ADMISSION_BYTES.authority
}

function changesAuthority(change: Doc<'learnMeasurementDueWork'>, authority: Authority, entry: Entry) {
  const invalidation = change.todayAuthorityChange
  return change.userId === authority.userId && invalidation !== undefined && invalidation.except !== entry.opportunityId
    && change.dueAt >= entry.admittedAt && change._creationTime >= authority._creationTime
    && invalidation.keys.some(key => authority.dependencyKeys.includes(key) || key === entry.grantId)
}

async function authorityInvalidatedAt(ctx: ReadCtx, authority: Authority, entry: Entry) {
  if (authority.invalidatedAt !== undefined) return authority.invalidatedAt
  await requireLearnAuthorityReadRoom(ctx)
  const pending = await ctx.db.query('learnMeasurementDueWork').withIndex('by_userId_and_todayAuthorityId_and_dueAt', q =>
    q.eq('userId', authority.userId).eq('todayAuthorityId', authority._id).gte('dueAt', entry.admittedAt)).first()
  if (pending?.kind === 'today_authority' && pending.assessmentOpportunityId === entry.opportunityId && pending.assignmentId === entry.assignmentId)
    return pending.dueAt
}

async function checkBinding(ctx: ReadCtx, row: Opportunity, entry: Entry, authority: Authority, now: number) {
  const pins = row.contextPins
  if (pins.kind !== 'session' || row.assessmentPins.kind !== 'measurement' || row.todayAdmission !== 'open'
    || getDocumentSize(row) > TODAY_ADMISSION_BYTES.opportunity || !row.delayedCheckId.length || row.delayedCheckId.length > 256
    || row.assignmentId !== entry.assignmentId
    || row.evidenceStatus !== 'available' || row.invalidatedAt !== undefined
    || row.operationalEligibility !== 'eligible' || row.submissionId || !['ready', 'test_open'].includes(row.phase)) return 'assessment_unavailable'
  if (row.openAt !== entry.openAt || row.closeAt !== entry.closeAt
    || pins.studySessionId !== entry.studySessionId || pins.sessionContentId !== entry.sessionContentId
    || await bindingDigest(row) !== entry.bindingDigest) return 'pins_mismatch'
  const item = learnMeasurementItemPinsSchema.safeParse(row.assessmentPins.itemPins)
  if (!item.success) return 'pins_mismatch'
  const itemPins = item.data
  await requireLearnAuthorityReadRoom(ctx, 5)
  const legacy = legacyLearnSessionReads(ctx)
  const incomplete = legacy.incomplete
  const [assignment, root, session, content, family] = await Promise.all([
    ctx.db.get(entry.assignmentId), ctx.db.get(authority.studyPlanId), getLearnSession(ctx, entry.studySessionId, legacy),
    ctx.db.get(entry.sessionContentId), ctx.db.get(itemPins.familyId),
  ])
  if (legacy.incomplete !== incomplete) throwLearnReadBudgetExceeded()
  if (!assignment || assignment.userId !== row.userId || assignment.status !== 'admitted' || assignment.invalidatedAt !== undefined
    || assignment.evidenceStatus !== 'available' || assignment.windowPolicyDigest !== entry.protocolDigest
    || learnAssessmentBoundSurface(assignment, pins) !== entry.surface
    || !root || root.userId !== row.userId || root.activeRevisionId !== authority.activePlanRevisionId
    || !family || family.userId !== row.userId || family.revision !== itemPins.familyRevision
    || family.evidenceStatus !== 'available' || family.invalidatedAt !== undefined
    || !['provisional_equivalent', 'empirically_supported'].includes(family.status)
    || !session || session.userId !== row.userId || session.assessmentOpportunityId !== row._id || session.revision !== pins.sessionRevision
    || session.studyPlanRevisionId !== pins.studyPlanRevisionId || session.primaryObjectiveId !== row.objectiveId
    || !(session.status === 'ready' && session.revision === entry.sessionRevision
      || session.status === 'in_progress' && session.revision === entry.sessionRevision + 1
        && session.startedSessionContentId === entry.sessionContentId && session.startedSessionContentRevision === pins.contentRevision)
    || !content || content.userId !== row.userId || content.assessmentOpportunityId !== row._id
    || content.studySessionId !== session._id || content.status !== 'published' || content.revision !== pins.contentRevision
    || content.studyPlanRevisionId !== pins.studyPlanRevisionId || content.blueprintRevisionId !== row.blueprintRevisionId || content.objectiveId !== row.objectiveId
    || content.inputDigest !== pins.contentInputDigest || content.generatorVersion !== pins.generatorVersion) return 'assessment_unavailable'
  if (row.replacesOpportunityId && !await measurementAllocationMatches(ctx, row.userId, row, assignment)) return 'pins_mismatch'
  if (row.phase === 'ready') {
    if (row.deliveryGrantId !== undefined || entry.grantId !== undefined || session.status !== 'ready') return 'disclosure_unknown'
  } else if (!entry.grantId || !matchingGrant(entry, row, await readLearnAuthorityDocument(ctx, entry.grantId), now)) return 'disclosure_unknown'
  let canvasReference: AdaptiveAssessmentReference | undefined
  if (entry.surface === 'canvas') {
    const canvas = pins.canvas
    if (!canvas || learnTodayCheckRoute(canvas.threadId, row.delayedCheckId).length > 512) return 'canvas_not_admitted'
    await requireLearnAuthorityReadRoom(ctx, 2)
    const [thread, activity] = await Promise.all([ctx.db.get(canvas.threadId), ctx.db.get(canvas.activityId)])
    if (!thread || thread.userId !== row.userId || thread.currentActivityId !== canvas.activityId || thread.revision !== canvas.threadRevision
      || thread.authorityKind !== 'v2_mission' || thread.learningVoidId !== row.learningVoidId
      || thread.deletionStartedAt !== undefined || ['ended', 'rollback'].includes(thread.lifecycle)
      || !activity || activity.userId !== row.userId || activity.threadId !== thread._id || activity.planRevision !== canvas.activityRevision
      || activity.sessionContentId !== content._id || activity.blueprintRevisionId !== row.blueprintRevisionId
      || activity.objectiveId !== row.objectiveId || activity.learningVoidId !== row.learningVoidId
      || activity.activityClass !== 'factual' || ['ended', 'replaced', 'blocked'].includes(activity.status)
      || activity.planVersion !== canvas.planVersion || activity.replayVersion !== canvas.replayVersion
      || activity.rendererVersion !== canvas.rendererVersion || activity.evaluationContract.version !== canvas.evaluationVersion
      || !await canvasPilotDecision(row.userId, row.scoringBinding, activity.contractVersion, activity.evaluationContract.version,
        canvas.pilotConfigurationVersion, now)) return 'canvas_not_admitted'
    const reference = await readVerifiedCanvasAssessmentReference(activity, entry.grantId ?? null)
    if (!reference || reference.assessmentOpportunityId !== row._id
      || activity.generationInputs.sessionContentRevision !== content.revision
      || activity.generationInputs.sessionContentInputDigest !== content.inputDigest || activity.generationInputs.generatorVersion !== content.generatorVersion
      || reference.item.itemId !== itemPins.itemId || reference.item.itemRevision !== itemPins.itemRevision || reference.item.promptDigest !== itemPins.promptDigest)
      return 'disclosure_unknown'
    canvasReference = reference
  }
  await requireLearnAuthorityReadRoom(ctx, 6)
  return await measurementScopeReason(ctx, row.userId, row, new Set())
    ?? await measurementItemReason(ctx, row.userId, itemPins, row, row.scoringBinding, { checkContents: true, canvasReference })
    ?? (await todayMeasurementCaseExposed(ctx, row.userId, itemPins.caseId, row._id, true) ? 'novel_item_unavailable' : null)
}

async function checkPlayability(ctx: ReadCtx, row: Opportunity, entry: Entry, authority: Authority, now: number) {
  const protocol = todayDeliveryProtocol()
  if (!protocol || entry.protocolDigest !== await measurementWindowPolicyDigest(protocol)
    || !await hasLearnV2Access(ctx, row.userId) || entry.surface === 'canvas' && !await hasAdaptiveExperienceAccess(ctx, row.userId)) return 'not_admitted'
  return await checkBinding(ctx, row, entry, authority, now)
}

export async function readTodayAdmission(ctx: ReadCtx, userId: string, row: Opportunity, supplied?: Entry, at?: number) {
  ctx = learnReadContext(ctx)
  const incomplete = { reason: TODAY_PLAYABILITY_READ_LIMIT, entry: null }
  if (!todayAdmissionEnabled() || row.userId !== userId) return { reason: 'assessment_unavailable', entry: null }
  try {
    const decision = await privacyRead(ctx, userId, ['today-admission', row._id, row.revision, at ?? null], incomplete, async ctx => {
      if (!supplied) await requireLearnAuthorityReadRoom(ctx, 2)
      const entry = supplied ?? (await readTodayAdmissionLedger(ctx, userId))?.entries.find(entry => entry.opportunityId === row._id)
      if (!entry) return { reason: 'assessment_unavailable', entry: null }
      const now = at ?? Date.now()
      if (now < entry.openAt || now >= entry.closeAt) return { reason: 'outside_window', entry: null }
      const authority = await readLearnAuthorityDocument(ctx, entry.authorityId)
      if (!sameAuthority(row, entry, authority) || authority.revision !== entry.authorityRevision
        || await authorityInvalidatedAt(ctx, authority, entry) !== undefined
        || now >= entry.playableUntil || !await todayAvailabilityCovers(ctx, entry, now + 1)) return { reason: 'assessment_unavailable', entry: null }
      const reason = await checkPlayability(ctx, row, entry, authority, now)
      return reason ? { reason, entry: null } : { reason: null, entry }
    })
    if (decision.reason === TODAY_PLAYABILITY_READ_LIMIT) throwLearnReadBudgetExceeded()
    return decision
  } catch (error) {
    if (!isLearnReadIncomplete(error)) throw error
    throwLearnReadBudgetExceeded()
  }
}

export async function readTodayAdmissionInventory(ctx: ReadCtx, userId: string,
  { afterRevision = 0, throughRevision = Infinity, at }: { afterRevision?: number, throughRevision?: number, at?: number } = {}) {
  ctx = learnReadContext(ctx)
  const live: Array<{ entry: Entry, row: Opportunity }> = []
  let lastRevision = afterRevision
  let inventoryRevision: number | undefined
  let limited = false
  if (todayAdmissionEnabled()) try {
    const ledger = await readTodayAdmissionLedger(ctx, userId)
    if (ledger && ledger.entries.length > MAX_TODAY_ADMISSIONS) throwLearnReadBudgetExceeded()
    inventoryRevision = Math.max(afterRevision, Math.min(throughRevision, ledger?.revision ?? 0))
    const now = at ?? Date.now()
    for (const entry of ledger?.entries ?? []) {
      if (entry.revision <= afterRevision || entry.revision > inventoryRevision) continue
      if (now >= entry.openAt && now < entry.closeAt) {
        const row = await readLearnAuthorityDocument(ctx, entry.opportunityId)
        if (row) {
          const decision = await readTodayAdmission(ctx, userId, row, entry, at)
          if (decision.entry) live.push({ entry: decision.entry, row })
        }
      }
      lastRevision = entry.revision
    }
  } catch (error) {
    if (!isLearnReadIncomplete(error)) throw error
    limited = true
  }
  live.sort((left, right) => todayAdmissionOrder(left.row, right.row))
  return { live, limited, lastRevision, inventoryRevision }
}

type Transition =
  | { kind: 'open', row: Opportunity, assignment: AdmittedAssignment, protocol: LearnMeasurementProtocol,
    surface: Surface, dependencies: Set<string>, activePlan: Doc<'studyPlanRevisions'>, teachingScope: NonNullable<Authority['teachingScope']>,
    availabilityGenerationId: Availability['_id'] }
  | { kind: 'grant', id: Opportunity['_id'], grantId: Grant['_id'] }
  | { kind: 'present', id: Opportunity['_id'], revision: number, afterRevision: number }
  | { kind: 'release', id: Opportunity['_id'], wake?: false }
  | { kind: 'capacity_verification', verification: NonNullable<Ledger['capacityVerification']> }

export async function transitionTodayAdmission(ctx: MutationCtx, userId: string, transition: Transition) {
  if (transition.kind !== 'release' && !todayAdmissionEnabled()) return false
  const ledger = await readTodayAdmissionLedger(ctx, userId)
  const entries = ledger?.entries ?? []
  if (entries.length > MAX_TODAY_ADMISSIONS) throw new Error('Learn Today admission inventory exceeds capacity')
  if (transition.kind === 'capacity_verification') {
    if (!ledger || ledger.revision !== transition.verification.ledgerRevision) return false
    await ctx.db.patch(ledger._id, { capacityVerification: transition.verification })
    return true
  }
  let revision = ledger?.revision ?? 0
  let next: Entry[]
  if (transition.kind === 'open') {
    const { row, assignment, protocol, surface, dependencies, activePlan, teachingScope, availabilityGenerationId } = transition
    const pins = row.contextPins
    if (entries.length >= MAX_TODAY_ADMISSIONS || entries.some(entry => entry.opportunityId === row._id)
      || row.userId !== userId || pins.kind !== 'session' || !Number.isSafeInteger(revision + 1)) throw new Error('Learn Today admission conflicts')
    for (const id of [pins.studySessionId, pins.sessionContentId, pins.canvas?.threadId, pins.canvas?.activityId]) {
      if (id) dependencies.add(id)
    }
    dependencies.add('learn-entitlement')
    if (surface === 'canvas') dependencies.add('canvas-entitlement')
    if (dependencies.size > MAX_TODAY_DEPENDENCIES) throw new Error('Learn Today authority inventory exceeds capacity')
    const authority = {
      userId, storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION, createdAt: Date.now(),
      learningVoidId: row.learningVoidId, opportunityId: row._id, revision: 1,
      dependencyKeys: [...dependencies].sort(), studyPlanId: pins.studyPlanId,
      activePlanRevisionId: activePlan._id, planDistance: activePlan.revision - pins.planRevision, teachingScope,
    }
    if (getDocumentSize(authority, { customIdLength: 64 }) > TODAY_ADMISSION_BYTES.authority
      || getDocumentSize(row) > TODAY_ADMISSION_BYTES.opportunity) throw new Error('Learn Today authority size exceeds capacity')
    const authorityId = await ctx.db.insert('learnMeasurementTodayAuthorities', authority)
    await retainTodayCloseWork(ctx, row, assignment._id)
    revision++
    next = [...entries, { opportunityId: row._id, assignmentId: assignment._id, authorityId, authorityRevision: 1, availabilityGenerationId,
      revision, learningVoidId: row.learningVoidId, objectiveId: row.objectiveId, surface,
      studySessionId: pins.studySessionId, sessionContentId: pins.sessionContentId, sessionRevision: pins.sessionRevision,
      bindingDigest: (await bindingDigest(row))!, openAt: row.openAt, closeAt: row.closeAt, admittedAt: Date.now(),
      minimumPlayableMs: todayPresentationPolicy(protocol).minimumPlayableMs, protocolDigest: assignment.windowPolicyDigest,
      playableUntil: surface === 'canvas' ? Date.parse(ADAPTIVE_V2_PILOT_MANIFEST.endsAt) : row.closeAt,
      canvasGateDigest: surface === 'canvas' ? await canvasCoverageGate(Date.now()) : undefined }]
  } else {
    const entry = entries.find(entry => entry.opportunityId === transition.id)
    if (!entry) return false
    if (transition.kind === 'release') {
      const authority = await ctx.db.get(entry.authorityId)
      if (authority?.userId === userId && authority.opportunityId === entry.opportunityId) await ctx.db.delete(entry.authorityId)
      next = entries.filter(value => value !== entry)
      if (transition.wake !== false) await wakeTodayAdmission(ctx, userId)
    } else if (transition.kind === 'grant') {
      if (entry.grantId !== undefined) throw new Error('Learn Today grant already bound')
      next = entries.map(value => value === entry ? { ...value, grantId: transition.grantId } : value)
    } else {
      if (transition.revision !== entry.revision) return false
      if (entry.presentedAt !== undefined && entry.presentationAfterRevision !== undefined) return true
      next = entries.map(value => value === entry ? { ...value, presentedAt: Date.now(), presentationAfterRevision: transition.afterRevision } : value)
    }
  }
  const snapshot = { userId, storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION, createdAt: ledger?.createdAt ?? Date.now(), entries: next, revision }
  if (getDocumentSize(snapshot, { customIdLength: 64 }) > TODAY_ADMISSION_BYTES.ledger) throw new Error('Learn Today admission ledger exceeds capacity')
  if (ledger) await ctx.db.patch(ledger._id, { entries: next, revision, capacityVerification: undefined })
  else await ctx.db.insert('learnMeasurementTodayLedgers', snapshot)
  return true
}

export async function recordTodayResponseRefusal(ctx: MutationCtx, userId: string, row: Opportunity, reasonCode: string) {
  if (!todayAdmissionEnabled() || row.userId !== userId || row.todayAdmission !== 'open' || row.submissionId
    || !['unavailable', 'pins_mismatch', 'evidence_unavailable', 'disclosure_unknown', 'not_admitted', 'not_delivered',
      'source_scope_too_large', 'item_evidence_limit', 'item_payload_limit', 'item_scoring_request_limit', 'provider_payload_unavailable'].includes(reasonCode)) return false
  const refusedAt = Date.now()
  if (refusedAt < row.openAt || refusedAt >= row.closeAt || row.todayWindowOutcome) return false
  const entry = (await readTodayAdmissionLedger(ctx, userId))?.entries.find(value => value.opportunityId === row._id)
  if (entry?.presentedAt === undefined || entry.presentedAt > refusedAt || entry.assignmentId !== row.assignmentId) return false
  if (!entry.grantId) {
    const session = await getLearnSession(ctx, entry.studySessionId)
    if (session?.userId !== userId || session.assessmentOpportunityId !== row._id || session.status !== 'in_progress'
      || session.startedSessionContentId !== entry.sessionContentId || session.revision !== entry.sessionRevision + 1) return false
  }
  const assignment = await ctx.db.get(entry.assignmentId)
  if (assignment?.userId !== userId || assignment.status !== 'admitted') return false
  if (!row.todaySystemRefusal) await ctx.db.patch(row._id, { todaySystemRefusal: { refusedAt, reasonCode } })
  return true
}

export async function freezeTodayWindow(ctx: MutationCtx, row: Opportunity, reasonCode: string) {
  if (row.todayWindowOutcome || row.submissionId || Date.now() < row.closeAt) return
  await ctx.db.patch(row._id, { todayWindowOutcome: { closedAt: row.closeAt, reasonCode } })
}

async function queueTodayAuthorityInterruptions(ctx: MutationCtx, ledger: Ledger, changes: ReadonlySet<string>, at: number,
  except?: Opportunity['_id']) {
  const { userId } = ledger
  for (const entry of ledger.entries.slice(0, MAX_TODAY_ADMISSIONS)) {
    if (entry.opportunityId === except || at < entry.admittedAt) continue
    const direct = changes.has('learn-entitlement') || changes.has('canvas-entitlement') && entry.surface === 'canvas'
      || entry.grantId && changes.has(entry.grantId)
    if (!direct) {
      if (changes.size === 1 && changes.has('canvas-entitlement')) continue
      const authority = await ctx.db.get(entry.authorityId)
      if (!authority || authority.userId !== userId || authority.opportunityId !== entry.opportunityId
        || authority.invalidatedAt !== undefined || !authority.dependencyKeys.some(key => changes.has(key))) continue
    }
    await enqueueLearnDueWork(ctx, { userId, key: `today-authority-interruption:${entry.authorityId}`, kind: 'today_authority',
      dueAt: at, todayAuthorityId: entry.authorityId, assessmentOpportunityId: entry.opportunityId,
      assignmentId: entry.assignmentId, learningVoidId: entry.learningVoidId })
  }
}

export async function invalidateOpenTodayAdmissions(ctx: MutationCtx, userId: string, keys: readonly string[], at = Date.now()) {
  const ledger = await readTodayAdmissionLedger(ctx, userId)
  if (ledger?.entries.length) await queueTodayAuthorityInterruptions(ctx, ledger, new Set(keys), at)
}

export async function invalidateTodayAuthority(ctx: MutationCtx, userId: string, keys: readonly string[], at = Date.now(),
  except?: Opportunity['_id']) {
  const ledger = await readTodayAdmissionLedger(ctx, userId)
  if (!todayAdmissionEnabled() && !ledger?.entries.length) return false
  const changes = new Set(keys)
  if (ledger?.entries.length) await queueTodayAuthorityInterruptions(ctx, ledger, changes, at, except)
  const changed = [...changes]
  for (let offset = 0; offset < changed.length; offset += MAX_TODAY_DEPENDENCIES) {
    await ctx.db.insert('learnMeasurementDueWork', { userId, storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
      key: `today-authority:${crypto.randomUUID()}`, kind: 'today_authority', state: 'pending', dueAt: at,
      createdAt: at, updatedAt: at, nextAttemptAt: at, attempts: 0, generation: 0,
      todayAuthorityChange: { keys: changed.slice(offset, offset + MAX_TODAY_DEPENDENCIES), scoped: true, ...(except ? { except } : {}) } })
  }
  return changed.length > 0
}

async function invalidateAdmission(ctx: MutationCtx, authority: Authority, entry: Entry, at: number) {
  if (authority.invalidatedAt === undefined || authority.invalidatedAt > at)
    await ctx.db.patch(authority._id, { revision: authority.revision + 1, invalidatedAt: at })
  await enqueueLearnDueWork(ctx, { userId: authority.userId, key: `today-authority-close:${entry.opportunityId}`, kind: 'today_authority',
    dueAt: Date.now(), assessmentOpportunityId: entry.opportunityId, assignmentId: entry.assignmentId, learningVoidId: entry.learningVoidId })
}

export async function applyTodayAuthorityChangeWork(ctx: MutationCtx, work: Doc<'learnMeasurementDueWork'>) {
  if (work.kind !== 'today_authority' || !work.todayAuthorityChange && !work.todayAuthorityId) return
  if (!work.todayAuthorityChange?.scoped) {
    const ledger = await hasAccountDeletionTombstone(ctx, work.userId) ? null : await readTodayAdmissionLedger(ctx, work.userId)
    const matches = work.todayAuthorityId ? ledger?.entries.filter(entry => entry.authorityId === work.todayAuthorityId
      && entry.opportunityId === work.assessmentOpportunityId && entry.assignmentId === work.assignmentId) : ledger?.entries
    for (const entry of (matches ?? []).slice(0, MAX_TODAY_ADMISSIONS)) {
      const authority = await ctx.db.get(entry.authorityId)
      if (authority?.userId === work.userId && authority.opportunityId === entry.opportunityId
        && getDocumentSize(authority) <= TODAY_ADMISSION_BYTES.authority && (work.todayAuthorityId || changesAuthority(work, authority, entry)))
        await invalidateAdmission(ctx, authority, entry, work.dueAt)
    }
  }
  await ctx.db.delete(work._id)
}

export async function carryTodayAuthority(ctx: MutationCtx, userId: string, previous: Doc<'studyPlanRevisions'>, nextId: Id<'studyPlanRevisions'>) {
  if (!learnDueWorkEnabled()) return
  const ledger = await readTodayAdmissionLedger(ctx, userId)
  if (!ledger || ledger.entries.length > MAX_TODAY_ADMISSIONS) return
  for (const entry of ledger.entries) {
    const authority = await ctx.db.get(entry.authorityId)
    if (!authority || authority.userId !== userId || authority.opportunityId !== entry.opportunityId
      || authority.invalidatedAt !== undefined || authority.activePlanRevisionId !== previous._id) continue
    if (authority.planDistance < 32)
      await ctx.db.patch(authority._id, { activePlanRevisionId: nextId, planDistance: authority.planDistance + 1 })
    else await invalidateAdmission(ctx, authority, entry, Date.now())
  }
}

export async function todayExpiryReason(ctx: ReadCtx, row: Opportunity, entry?: Entry) {
  if (row.todayWindowOutcome?.closedAt === row.closeAt) return row.todayWindowOutcome.reasonCode
  if (row.todaySystemRefusal && row.todaySystemRefusal.refusedAt < row.closeAt) return LEARN_TODAY_SYSTEM_MISSING.responseRefused
  if (!entry) return row.todayCapacityWaited && row.reasonCode !== TODAY_PLAYABILITY_READ_LIMIT ? LEARN_TODAY_SYSTEM_MISSING.capacity
    : row.eligibleAt !== undefined || row.todayAdmission === 'open' || row.todayAdmission !== undefined && !learnDueWorkEnabled()
      ? LEARN_TODAY_SYSTEM_MISSING.authorityLost : LEARN_TODAY_SYSTEM_MISSING.neverPresented
  ctx = learnReadContext(ctx)
  try {
    const authority = await readLearnAuthorityDocument(ctx, entry.authorityId)
    if (!sameAuthority(row, entry, authority) || entry.playableUntil < entry.closeAt
      || !await todayAvailabilityCovers(ctx, entry, entry.closeAt, true)) return LEARN_TODAY_SYSTEM_MISSING.authorityLost
    const invalidatedAt = await authorityInvalidatedAt(ctx, authority, entry)
    if (invalidatedAt !== undefined)
      return invalidatedAt < entry.closeAt ? LEARN_TODAY_SYSTEM_MISSING.authorityLost : LEARN_TODAY_SYSTEM_MISSING.unavailable
    const at = entry.closeAt - 1
    if (entry.presentedAt === undefined || entry.presentationAfterRevision === undefined) {
      const { entry: playable } = await readTodayAdmission(ctx, row.userId, row, entry, at)
      return playable ? LEARN_TODAY_SYSTEM_MISSING.neverPresented : LEARN_TODAY_SYSTEM_MISSING.authorityLost
    }
    const inventory = await readTodayAdmissionInventory(ctx, row.userId, {
      afterRevision: entry.presentationAfterRevision, throughRevision: entry.revision, at,
    })
    if (inventory.limited) throwLearnReadBudgetExceeded()
    if (!inventory.live.some(({ row: reachable }) => reachable._id === row._id)) return LEARN_TODAY_SYSTEM_MISSING.authorityLost
    if (entry.closeAt - Math.max(entry.presentedAt, entry.admittedAt) < entry.minimumPlayableMs) return LEARN_TODAY_SYSTEM_MISSING.presentedTooLate
    return await coverageIncludesWindow(ctx, entry) ? 'missed_window' : LEARN_TODAY_SYSTEM_MISSING.authorityLost
  } catch (error) {
    if (!isLearnReadIncomplete(error)) throw error
    throwLearnReadBudgetExceeded()
  }
}
