import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../_generated/server'
import { LEARN_TODAY_SYSTEM_MISSING } from '../../shared/learn-v2-delayed-check'
import { LEARN_MEASUREMENT_STORAGE_VERSION } from '../../shared/learn-v2-measurement-storage-manifest'
import { learnReadContext, requireLearnAuthorityReadRoom } from './learnV2AuthorityReads'
import { privacyDigest } from './learnV2ResponsePrivacy'

export const TODAY_COVERAGE_INTERVAL_MS = 60_000
export const TODAY_COVERAGE_TOLERANCE_MS = 90_000
export const todayCanvasSubjectHash = (userId: string) => privacyDigest(['adaptive-v2-pilot-cohort.v1', userId])

type Event = Doc<'learnMeasurementTodayWindowEvents'>
type NewEvent<T = Event> = T extends Event ? Omit<T, '_id' | '_creationTime' | 'createdAt' | 'storageVersion' | 'eventKey'> : never
type Interruption = Extract<Event, { kind: 'interrupted' }>
type Scope = Pick<Interruption, 'userId' | 'opportunityId' | 'learningVoidId'>

async function appendTodayWindowEventOnce(ctx: MutationCtx, event: NewEvent, eventKey: string) {
  const existing = await ctx.db.query('learnMeasurementTodayWindowEvents').withIndex('by_userId_and_opportunityId_and_eventKey', q =>
    q.eq('userId', event.userId).eq('opportunityId', event.opportunityId).eq('eventKey', eventKey)).first()
  if (existing) return
  await ctx.db.insert('learnMeasurementTodayWindowEvents', { ...event, eventKey, storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION, createdAt: Date.now() })
}

export function appendTodayWindowEvent(ctx: MutationCtx, event: Exclude<NewEvent, { kind: 'interrupted' }>) {
  return appendTodayWindowEventOnce(ctx, event, event.kind === 'lineage' ? `lineage:${event.lineageDigest}` : event.kind)
}

export function appendTodayWindowInterruption(ctx: MutationCtx, scope: Scope & { closeAt: number }, effectiveAt: number, cause: Interruption['cause']) {
  const { userId, opportunityId, learningVoidId, closeAt } = scope
  const eventKey = `interrupted:${cause}:${effectiveAt < closeAt ? 'open' : 'closed'}`
  return appendTodayWindowEventOnce(ctx, { userId, opportunityId, learningVoidId, effectiveAt, kind: 'interrupted', cause }, eventKey)
}

type Dependency = { indexingDocumentId: Id<'documents'> } | { invalidatedFamilyId: Id<'learnMeasurementFamilies'>; learningVoidId: Id<'learningVoids'> }

export async function appendTodayDependencyEvent(ctx: MutationCtx, userId: string, dependency: Dependency, effectiveAt: number) {
  const id = 'indexingDocumentId' in dependency ? dependency.indexingDocumentId : dependency.invalidatedFamilyId
  const key = `today-dependency:${id}:${effectiveAt}`
  const existing = await ctx.db.query('learnMeasurementDueWork').withIndex('by_userId_and_key', q => q.eq('userId', userId).eq('key', key)).first()
  if (existing) return
  await ctx.db.insert('learnMeasurementDueWork', { userId, ...dependency, storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
    key, kind: 'today_dependency', state: 'observed', dueAt: effectiveAt,
    createdAt: effectiveAt, updatedAt: effectiveAt, nextAttemptAt: Number.MAX_SAFE_INTEGER, attempts: 0, generation: 0 })
}

export async function readTodayFamilyBlocker(ctx: MutationCtx, row: Doc<'learnAssessmentOpportunities'>) {
  if (row.assessmentPins.kind !== 'measurement') return null
  const { familyId } = row.assessmentPins.itemPins
  const event = await ctx.db.query('learnMeasurementDueWork').withIndex('by_userId_and_invalidatedFamilyId_and_dueAt', q =>
    q.eq('userId', row.userId).eq('invalidatedFamilyId', familyId).lt('dueAt', row.closeAt)).first()
  return event?.kind === 'today_dependency' && event.learningVoidId === row.learningVoidId ? 'family_quarantined' : null
}

export async function readTodayOffSample(ctx: MutationCtx | QueryCtx, openAt: number, closeAt: number, canvasSubject?: string) {
  const surface = canvasSubject ? 'canvas' : undefined
  return await ctx.db.query('learnMeasurementTodayCoverage').withIndex('by_surface_and_canvasSubject_and_allGatesOn_and_endsAt', q =>
    q.eq('surface', surface).eq('canvasSubject', canvasSubject).eq('allGatesOn', false).gte('endsAt', openAt).lt('endsAt', closeAt)).first()
}

export async function readTodayWindowOutcome(ctx: MutationCtx | QueryCtx, row: Doc<'learnAssessmentOpportunities'>) {
  ctx = learnReadContext(ctx)
  await requireLearnAuthorityReadRoom(ctx)
  const { userId, learningVoidId, openAt, closeAt } = row
  const events = (kind: Event['kind']) => ctx.db.query('learnMeasurementTodayWindowEvents')
    .withIndex('by_userId_and_opportunityId_and_kind_and_effectiveAt', q => q.eq('userId', userId).eq('opportunityId', row._id)
      .eq('kind', kind).gte('effectiveAt', openAt).lt('effectiveAt', closeAt))
  const admission = await events('admitted').first()
  const missing = LEARN_TODAY_SYSTEM_MISSING
  if (admission?.kind !== 'admitted' || admission.learningVoidId !== learningVoidId
    || admission.openAt !== openAt || admission.closeAt !== closeAt || !admission.bindingDigest || !admission.lineageDigest || !admission.evidenceDigest
    || admission.indexingDocumentIds.length > 64) return missing.authorityLost
  const refusal = await events('refused').first()
  if (refusal?.learningVoidId === learningVoidId) return missing.responseRefused
  const interruption = await events('interrupted').first()
  if (interruption?.learningVoidId === learningVoidId) return missing.authorityLost
  for (const documentId of admission.indexingDocumentIds) {
    const indexing = await ctx.db.query('learnMeasurementDueWork').withIndex('by_userId_and_indexingDocumentId_and_dueAt', q =>
      q.eq('userId', userId).eq('indexingDocumentId', documentId).gte('dueAt', admission.effectiveAt).lt('dueAt', closeAt)).first()
    if (indexing?.kind === 'today_dependency') return missing.authorityLost
  }

  const ended = await ctx.db.query('learnMeasurementTodayAvailabilityEnds').withIndex('by_generationId', q =>
    q.eq('generationId', admission.availabilityGenerationId)).first()
  const requiredSince = admission.resumedAfterShutdown ? openAt : admission.effectiveAt
  if (admission.generationStartedAt > requiredSince || ended && ended.effectiveAt < closeAt || admission.playableUntil < closeAt)
    return missing.authorityLost

  const presentation = await events('presented').first()
  if (!presentation) return missing.neverPresented
  if (presentation.kind !== 'presented' || presentation.learningVoidId !== learningVoidId || presentation.effectiveAt < admission.effectiveAt
    || presentation.bindingDigest !== admission.bindingDigest) return missing.authorityLost
  if (closeAt - presentation.effectiveAt < admission.minimumPlayableMs) return missing.presentedTooLate

  const lineage = await events('lineage').order('desc').first()
  if (lineage && (lineage.kind !== 'lineage' || !lineage.lineageDigest || lineage.learningVoidId !== learningVoidId
    || lineage.effectiveAt < admission.effectiveAt)) return missing.authorityLost

  const surface = admission.surface === 'canvas' ? 'canvas' : undefined
  if (surface && (!admission.canvasSubject || !admission.canvasGateDigest)) return missing.authorityLost
  const sample = await ctx.db.query('learnMeasurementTodayCoverage').withIndex('by_surface_and_canvasSubject_and_endsAt', q =>
    q.eq('surface', surface).eq('canvasSubject', admission.canvasSubject).lt('endsAt', closeAt)).order('desc').first()
  if (!sample?.allGatesOn || sample.protocolDigest !== admission.protocolDigest || sample.canvasGateDigest !== admission.canvasGateDigest
    || sample.startedAt > openAt || sample.endsAt < closeAt - TODAY_COVERAGE_INTERVAL_MS) return missing.authorityLost
  if (surface && await ctx.db.query('learnMeasurementTodayCoverage').withIndex('by_rollbackGenerationId_and_endsAt', q =>
    q.eq('rollbackGenerationId', admission.availabilityGenerationId).gte('endsAt', openAt).lt('endsAt', closeAt)).first()) return missing.authorityLost
  if (await readTodayOffSample(ctx, openAt, closeAt, admission.canvasSubject)) return missing.authorityLost
  return 'missed_window'
}
