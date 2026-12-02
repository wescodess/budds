import { getLearnSession, legacyLearnSessionReads } from './learnV2SessionStates'
import { makeFunctionReference } from 'convex/server'
import { getDocumentSize } from 'convex/values'
import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../_generated/server'
import { LEARN_MEASUREMENT_CAPABILITIES, LEARN_MEASUREMENT_STORAGE_VERSION } from '../../shared/learn-v2-measurement-storage-manifest'
import { LEARN_TODAY_SYSTEM_MISSING } from '../../shared/learn-v2-delayed-check'
import { LEARN_V2_ASSESSMENT_DISCLOSURE_VERSION } from '../../shared/learn-v2-assessment-disclosure'
import { ADAPTIVE_V2_PILOT_MANIFEST, adaptiveV2PilotDecision } from '../../shared/adaptive-v2-pilot-policy'
import { learnAssessmentBoundSurface, learnMeasurementItemPinsSchema } from '../../shared/learn-v2-measurement'
import { isFrozenTodayCanvasAssignment } from '../../shared/learn-v2-today-check'
import type { AdaptiveAssessmentReference } from '../../shared/learn-adaptive-activity-plan'
import { readVerifiedCanvasAssessmentReference } from './learnAdaptiveActivityPlan'
import { privacyDigest } from './learnV2ResponsePrivacy'
import { privacyRead } from './learnV2PrivacyReadContext'
import { hasLearnV2Access } from './learnV2Access'
import { hasAdaptiveExperienceAccess } from './adaptiveLearnAccess'
import { getFrozenLearnMeasurementProtocol, measurementWindowPolicyDigest, todayPresentationPolicy, type LearnMeasurementProtocol } from './learnV2MeasurementAssignment'
import type { AdmittedAssignment } from './learnV2Measurement'
import { measurementAllocationMatches } from './learnV2MeasurementAllocation'
import { measurementItemReason, measurementScopeReason, todayMeasurementCaseExposed } from './learnV2MeasurementChecks'
import { isLearnReadBudgetExceeded, learnReadContext, LearnAuthorityReadLimit, readLearnAuthorityDocument, requireLearnAuthorityReadRoom, throwLearnReadBudgetExceeded } from './learnV2AuthorityReads'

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
export const todayAdmissionEnabled = () => LEARN_MEASUREMENT_CAPABILITIES.responses && LEARN_MEASUREMENT_CAPABILITIES.delivery
  && LEARN_MEASUREMENT_CAPABILITIES.enrollment

const readTodayAvailability = (ctx: ReadCtx) => ctx.db.query('learnMeasurementTodayAvailability').order('desc').first()

export async function setTodayAvailability(ctx: MutationCtx, enabled: boolean, operator = false): Promise<Availability['_id'] | null> {
  if (!todayAdmissionEnabled()) return null
  const learnEnabled = process.env.LEARN_V2_ENABLED === 'true'
  if (enabled && !learnEnabled) return null
  const current = await readTodayAvailability(ctx)
  const now = Date.now()
  if (enabled) {
    if (current && current.endedAt === undefined) return current._id
    if (current?.operatorPaused && !operator) return null
    return await ctx.db.insert('learnMeasurementTodayAvailability', { startedAt: now })
  }
  if (current) {
    if (current.endedAt === undefined || operator && !current.operatorPaused) {
      const endedAt = current.endedAt ?? (learnEnabled ? now : current.startedAt)
      await ctx.db.patch(current._id, { endedAt, ...(operator ? { operatorPaused: true as const } : {}) })
    }
  } else if (operator) await ctx.db.insert('learnMeasurementTodayAvailability', { startedAt: now, endedAt: now, operatorPaused: true })
  return null
}

export async function observeTodayShutdown(ctx: MutationCtx) {
  if (process.env.LEARN_V2_ENABLED !== 'true') await setTodayAvailability(ctx, false)
}

async function todayAvailabilityCovers(ctx: ReadCtx, entry: Entry, through: number) {
  const generation = entry.availabilityGenerationId && await readLearnAuthorityDocument(ctx, entry.availabilityGenerationId)
  return !!generation && generation.startedAt <= entry.admittedAt && (generation.endedAt ?? Infinity) >= through
}

const retry = makeFunctionReference<'mutation', { userId: string }, null>('learnV2MeasurementDueWork:retryTodayCheckAdmission')
export async function wakeTodayAdmission(ctx: MutationCtx, userId: string, includeQueued = true) {
  if (!todayAdmissionEnabled()) return
  if (!includeQueued && !await ctx.db.query('learnAssessmentOpportunities').withIndex('by_userId_and_todayAdmission_and_closeAt_and_delayedCheckId', q =>
    q.eq('userId', userId).eq('todayAdmission', 'waiting').gt('closeAt', Date.now())).first()) return
  await ctx.scheduler.runAfter(0, retry, { userId })
}

export function isTodayDelayedAssignment(assignment: AdmittedAssignment, row: Opportunity) {
  return row.purpose.kind === 'measurement_delayed'
    && (assignment.flow === 'v2_today' || isFrozenTodayCanvasAssignment(assignment))
}

export async function usesTodayAdmission(ctx: ReadCtx, row: Opportunity, assignment?: Doc<'learnMeasurementAssignments'> | null) {
  if (!LEARN_MEASUREMENT_CAPABILITIES.responses || row.purpose.kind !== 'measurement_delayed') return false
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

async function checkBinding(ctx: ReadCtx, row: Opportunity, entry: Entry, authority: Authority, now: number) {
  const pins = row.contextPins
  if (pins.kind !== 'session' || row.assessmentPins.kind !== 'measurement' || row.todayAdmission !== 'open'
    || getDocumentSize(row) > TODAY_ADMISSION_BYTES.opportunity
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
  if (!session && legacy.incomplete !== incomplete) return TODAY_PLAYABILITY_READ_LIMIT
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
    if (!canvas) return 'canvas_not_admitted'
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
      || canvas.pilotConfigurationVersion !== process.env.LEARN_ADAPTIVE_V2_PILOT_MANIFEST
      || !adaptiveV2PilotDecision(canvas.pilotConfigurationVersion, {
        model: row.scoringBinding.kind === 'model' ? row.scoringBinding.requestedModel : '', now,
        activityContractVersion: activity.contractVersion, evaluationContractVersion: activity.evaluationContract.version,
        learnerHash: await privacyDigest(['adaptive-v2-pilot-cohort.v1', row.userId]),
      }).allowed) return 'canvas_not_admitted'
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
  const protocol = getFrozenLearnMeasurementProtocol()
  if (!protocol || entry.protocolDigest !== await measurementWindowPolicyDigest(protocol)
    || !await hasLearnV2Access(ctx, row.userId) || entry.surface === 'canvas' && !await hasAdaptiveExperienceAccess(ctx, row.userId)) return 'not_admitted'
  return await checkBinding(ctx, row, entry, authority, now)
}

export async function readTodayAdmission(ctx: ReadCtx, userId: string, row: Opportunity, supplied?: Entry) {
  ctx = learnReadContext(ctx)
  return await privacyRead(ctx, userId, ['today-admission', row._id, row.revision], { reason: 'assessment_unavailable', entry: null }, async ctx => {
    if (!todayAdmissionEnabled() || row.userId !== userId) return { reason: 'assessment_unavailable', entry: null }
    try {
      if (!supplied) await requireLearnAuthorityReadRoom(ctx, 2)
      const entry = supplied ?? (await readTodayAdmissionLedger(ctx, userId))?.entries.find(entry => entry.opportunityId === row._id)
      if (!entry) return { reason: 'assessment_unavailable', entry: null }
      const now = Date.now()
      if (now < entry.openAt || now >= entry.closeAt) return { reason: 'outside_window', entry: null }
      const authority = await readLearnAuthorityDocument(ctx, entry.authorityId)
      if (!sameAuthority(row, entry, authority) || authority.revision !== entry.authorityRevision || authority.invalidatedAt !== undefined
        || now >= entry.playableUntil || !await todayAvailabilityCovers(ctx, entry, now + 1)) return { reason: 'assessment_unavailable', entry: null }
      const reason = await checkPlayability(ctx, row, entry, authority, now)
      return reason ? { reason, entry: null } : { reason: null, entry }
    } catch (error) {
      if (!(error instanceof LearnAuthorityReadLimit) && !isLearnReadBudgetExceeded(error)) throw error
      return { reason: TODAY_PLAYABILITY_READ_LIMIT, entry: null }
    }
  })
}

export async function readTodayAdmissionInventory(ctx: ReadCtx, userId: string) {
  ctx = learnReadContext(ctx)
  const live: Array<{ entry: Entry, row: Opportunity }> = []
  if (!todayAdmissionEnabled()) return { live, limited: false }
  const ledger = await readTodayAdmissionLedger(ctx, userId)
  if (!ledger || ledger.entries.length > MAX_TODAY_ADMISSIONS) return { live, limited: false }
  const now = Date.now()
  let limited = false
  for (const entry of ledger.entries) {
    if (now < entry.openAt || now >= entry.closeAt) continue
    try {
      const row = await readLearnAuthorityDocument(ctx, entry.opportunityId)
      if (!row) continue
      const decision = await readTodayAdmission(ctx, userId, row, entry)
      if (decision.entry) live.push({ entry: decision.entry, row })
      else if (decision.reason === TODAY_PLAYABILITY_READ_LIMIT) { limited = true; break }
    } catch (error) {
      if (!(error instanceof LearnAuthorityReadLimit) && !isLearnReadBudgetExceeded(error)) throw error
      limited = true
      break
    }
  }
  live.sort((left, right) => todayAdmissionOrder(left.row, right.row))
  return { live, limited }
}

type Transition =
  | { kind: 'open', row: Opportunity, assignment: AdmittedAssignment, protocol: LearnMeasurementProtocol,
    surface: Surface, dependencies: Set<string>, activePlan: Doc<'studyPlanRevisions'>, teachingScope: NonNullable<Authority['teachingScope']>,
    availabilityGenerationId: Availability['_id'] }
  | { kind: 'grant', id: Opportunity['_id'], grantId: Grant['_id'] }
  | { kind: 'present', id: Opportunity['_id'], revision: number }
  | { kind: 'release', id: Opportunity['_id'] }

export async function transitionTodayAdmission(ctx: MutationCtx, userId: string, transition: Transition) {
  if (!todayAdmissionEnabled()) return false
  const ledger = await readTodayAdmissionLedger(ctx, userId)
  const entries = ledger?.entries ?? []
  if (entries.length > MAX_TODAY_ADMISSIONS) throw new Error('Learn Today admission inventory exceeds capacity')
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
    revision++
    next = [...entries, { opportunityId: row._id, assignmentId: assignment._id, authorityId, authorityRevision: 1, availabilityGenerationId,
      revision, learningVoidId: row.learningVoidId, objectiveId: row.objectiveId, surface,
      studySessionId: pins.studySessionId, sessionContentId: pins.sessionContentId, sessionRevision: pins.sessionRevision,
      bindingDigest: (await bindingDigest(row))!, openAt: row.openAt, closeAt: row.closeAt, admittedAt: Date.now(),
      minimumPlayableMs: todayPresentationPolicy(protocol).minimumPlayableMs, protocolDigest: assignment.windowPolicyDigest,
      playableUntil: surface === 'canvas' ? Date.parse(ADAPTIVE_V2_PILOT_MANIFEST.endsAt) : row.closeAt }]
  } else {
    const entry = entries.find(entry => entry.opportunityId === transition.id)
    if (!entry) return false
    if (transition.kind === 'release') {
      const authority = await ctx.db.get(entry.authorityId)
      if (authority?.userId === userId && authority.opportunityId === entry.opportunityId) await ctx.db.delete(entry.authorityId)
      next = entries.filter(value => value !== entry)
      await wakeTodayAdmission(ctx, userId)
    } else if (transition.kind === 'grant') {
      if (entry.grantId !== undefined) throw new Error('Learn Today grant already bound')
      next = entries.map(value => value === entry ? { ...value, grantId: transition.grantId } : value)
    } else {
      if (transition.revision !== entry.revision) return false
      if (entry.presentedAt !== undefined) return true
      next = entries.map(value => value === entry ? { ...value, presentedAt: Date.now() } : value)
    }
  }
  const snapshot = { userId, storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION, createdAt: ledger?.createdAt ?? Date.now(), entries: next, revision }
  if (getDocumentSize(snapshot, { customIdLength: 64 }) > TODAY_ADMISSION_BYTES.ledger) throw new Error('Learn Today admission ledger exceeds capacity')
  if (ledger) await ctx.db.patch(ledger._id, { entries: next, revision })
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

async function freezeBeforeAuthorityChange(ctx: MutationCtx, userId: string, entry: Entry, at: number) {
  if (at < entry.closeAt) return
  const row = await ctx.db.get(entry.opportunityId)
  if (row?.userId !== userId || row.assignmentId !== entry.assignmentId || row.closeAt !== entry.closeAt
    || row.submissionId || row.todayWindowOutcome || !['ready', 'test_open'].includes(row.phase)) return
  const assignment = await ctx.db.get(entry.assignmentId)
  if (assignment?.userId !== userId || assignment.status !== 'admitted') return
  await freezeTodayWindow(ctx, row, await todayExpiryReason(ctx, row, entry))
}

export async function freezeTodayBeforeAuthorityChange(ctx: MutationCtx, userId: string, key: string, at = Date.now()) {
  if (!todayAdmissionEnabled()) return
  const ledger = await readTodayAdmissionLedger(ctx, userId)
  if (!ledger || ledger.entries.length > MAX_TODAY_ADMISSIONS) return
  for (const entry of ledger.entries) {
    if (entry.closeAt > at) continue
    const authority = await ctx.db.get(entry.authorityId)
    if (authority?.userId === userId && authority.opportunityId === entry.opportunityId && authority.dependencyKeys.includes(key))
      await freezeBeforeAuthorityChange(ctx, userId, entry, at)
  }
}

export async function invalidateTodayAuthority(ctx: MutationCtx, userId: string, keys: readonly string[], at = Date.now(),
  except?: Id<'learnAssessmentOpportunities'>) {
  if (!todayAdmissionEnabled()) return
  const ledger = await readTodayAdmissionLedger(ctx, userId)
  if (!ledger || ledger.entries.length > MAX_TODAY_ADMISSIONS) return
  const changed = new Set(keys)
  let released = false
  for (const entry of ledger.entries) {
    if (entry.opportunityId === except) continue
    const authority = await ctx.db.get(entry.authorityId)
    if (!authority || authority.userId !== userId || authority.opportunityId !== entry.opportunityId
      || authority.invalidatedAt !== undefined || !authority.dependencyKeys.some(key => changed.has(key)) && !(entry.grantId && changed.has(entry.grantId))) continue
    await freezeBeforeAuthorityChange(ctx, userId, entry, at)
    await ctx.db.patch(authority._id, { revision: authority.revision + 1, invalidatedAt: at })
    released ||= at < entry.closeAt
  }
  if (released) await wakeTodayAdmission(ctx, userId)
}

export async function carryTodayAuthority(ctx: MutationCtx, userId: string, previous: Doc<'studyPlanRevisions'>, nextId: Id<'studyPlanRevisions'>) {
  if (!todayAdmissionEnabled()) return
  const ledger = await readTodayAdmissionLedger(ctx, userId)
  if (!ledger || ledger.entries.length > MAX_TODAY_ADMISSIONS) return
  for (const entry of ledger.entries) {
    const authority = await ctx.db.get(entry.authorityId)
    if (!authority || authority.userId !== userId || authority.opportunityId !== entry.opportunityId
      || authority.invalidatedAt !== undefined || authority.activePlanRevisionId !== previous._id) continue
    if (authority.planDistance < 32)
      await ctx.db.patch(authority._id, { activePlanRevisionId: nextId, planDistance: authority.planDistance + 1 })
    else {
      await freezeBeforeAuthorityChange(ctx, userId, entry, Date.now())
      await ctx.db.patch(authority._id, { revision: authority.revision + 1, invalidatedAt: Date.now() })
    }
  }
}

export async function todayExpiryReason(ctx: ReadCtx, row: Opportunity, entry?: Entry) {
  if (row.todayWindowOutcome?.closedAt === row.closeAt) return row.todayWindowOutcome.reasonCode
  if (row.todaySystemRefusal && row.todaySystemRefusal.refusedAt < row.closeAt) return LEARN_TODAY_SYSTEM_MISSING.responseRefused
  if (!entry) return row.todayCapacityWaited || row.todayAdmission === 'waiting' ? LEARN_TODAY_SYSTEM_MISSING.capacity
    : row.eligibleAt !== undefined || row.todayAdmission === 'open' ? LEARN_TODAY_SYSTEM_MISSING.authorityLost : LEARN_TODAY_SYSTEM_MISSING.neverPresented
  ctx = learnReadContext(ctx)
  try {
    const authority = await readLearnAuthorityDocument(ctx, entry.authorityId)
    if (!sameAuthority(row, entry, authority) || entry.playableUntil < entry.closeAt || (authority.invalidatedAt ?? Infinity) < entry.closeAt
      || !await todayAvailabilityCovers(ctx, entry, entry.closeAt)
      || authority.invalidatedAt === undefined && authority.revision !== entry.authorityRevision) return LEARN_TODAY_SYSTEM_MISSING.authorityLost
    const reason = await checkPlayability(ctx, row, entry, authority, entry.closeAt - 1)
    if (reason === TODAY_PLAYABILITY_READ_LIMIT) throwLearnReadBudgetExceeded()
    if (reason) return LEARN_TODAY_SYSTEM_MISSING.authorityLost
  } catch (error) {
    if (!(error instanceof LearnAuthorityReadLimit)) throw error
    throwLearnReadBudgetExceeded()
  }
  if (entry.presentedAt === undefined) return LEARN_TODAY_SYSTEM_MISSING.neverPresented
  if (entry.closeAt - Math.max(entry.presentedAt, entry.admittedAt) < entry.minimumPlayableMs) return LEARN_TODAY_SYSTEM_MISSING.presentedTooLate
  return 'missed_window'
}
