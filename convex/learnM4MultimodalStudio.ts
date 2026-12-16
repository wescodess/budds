import { v } from 'convex/values'
import type { Doc, Id } from './_generated/dataModel'
import { mutation, query, type MutationCtx, type QueryCtx } from './lib/pilotSpaceFunctions'
import { hasAccountDeletionTombstone } from './lib/accountDeletionTombstone'
import { getLiveFolder } from './lib/folderAncestry'
import { isDownstreamPublicSourceWithdrawn } from './lib/learnPhaseGDownstreamAuthority'
import { readAuthority, readRepresentationAuthority } from './lib/learnPhaseGSourceAuthority'
import {
  createLiveWithdrawalCheckCache,
  inspectObjectiveLadderWithdrawalInTx,
  type LiveWithdrawalCheckCache,
} from './lib/learnM4ObjectiveWithdrawal'
import {
  assertMultimodalPayloadCleanAgainstStoredAssessments,
  detectMultimodalStoredStandard20Echo,
  formatMultimodalConceptIdentifier,
  loadMultimodalStoredStandard20GuardsInTx,
} from './lib/learnM4MultimodalStandard20'
import { requireLearnV2MutationAccess, requireLearnV2QueryAccess } from './lib/learnV2Access'
import { withLearnReadBudget } from './lib/learnV2AuthorityReads'
import { hasStoredPilotScope } from './lib/learnV2PilotBoundary'
import { LearnAccessError } from './learnM2DailyLoop'
import { resolveAuthoritativeLearnerEntitlementInTx } from './learnM3Billing'
import {
  LEARN_M4_MULTIMODAL_CLEANUP_BATCH_SIZE, LEARN_M4_MULTIMODAL_OWNER_COLLECTIONS,
  LEARN_M4_MULTIMODAL_POLICY_VERSION, LEARN_M4_MULTIMODAL_STORAGE_VERSION,
  isLearnM4ActiveViewingVideoEnabled, isLearnM4AudioMilestoneLecturesEnabled,
  isLearnM4ConceptLabCacheEnabled, isLearnM4MaintenanceDrillsEnabled,
  isLearnM4MultimodalStudioBackendEnabled, isLearnM4OralTeachBackEnabled,
  type LearnM4MultimodalOwnerCollection,
} from '../shared/learn-m4-multimodal-capabilities'
import {
  AUDIO_MILESTONE_LECTURE_LIMITS, LEARN_M4_MULTIMODAL_CONTRACT_VERSION, MAINTENANCE_DRILL_LIMITS,
  MULTIMODAL_WITHDRAWN_SUPPRESSION_NOTICES,
  assertMultimodalStandard20Clean, buildConceptMicroLabCacheKey, buildWithdrawnCanonicalUrlIndex,
  computeMaintenanceDrillNextReview, countWithdrawnSourceDependencies, evaluateAudioMilestoneQuota,
  isCanonicalSourceUrlWithdrawn, isMasteryRungEligibleForMaintenanceDrill, isSafeMicroLabText,
  microLabSourceDependencySchema, normalizeCanonicalSourceUrl, projectCachedConceptMicroLab,
  projectPublicActiveViewingLesson, projectPublicMaintenanceDrillCard, projectPublicMilestoneLecture,
  projectPublicOralTeachBackFeedback, projectPublicOralTeachBackPrompt, selectMaintenanceDrillQueue,
  validateActiveViewingVideoLesson, validateAudioMilestoneLecture, validateConceptMicroLabCacheEntry,
  validateMaintenanceDrillCandidate, validateOralTeachBackFeedback, validateOralTeachBackPrompt,
  type AudioMilestoneQuotaInput, type AudioMilestoneQuotaResult, type M4StudioMutationFailureReason, type MaintenanceDrillCandidate,
  type MaintenanceDrillQueueResult, type MaintenanceDrillSm2Result,
  type MicroLabSourceDependency, type PublicActiveViewingLesson, type PublicCachedConceptMicroLab,
  type PublicMaintenanceDrillCard, type PublicMilestoneLecture,
  type PublicOralTeachBackFeedback, type PublicOralTeachBackPrompt,
} from '../shared/learn-m4-multimodal-voids'
import { LearnInputValidationError } from '../shared/learn-v2-errors'

type ReadCtx = QueryCtx | MutationCtx
type StoredArtifactKind = 'audio_milestone_lecture' | 'active_viewing_video' | 'oral_teach_back_prompt'
type ArtifactKindDoc = StoredArtifactKind | 'oral_teach_back_feedback'
type ExportOpts = { readonly openAssessmentActive: boolean, readonly sourceWithdrawn: boolean }
export interface SourceAuthorityPin {
  readonly canonicalUrl: string
  readonly pathRightsRevision: number | null
  readonly representationRightsRevision: number | null
}
interface LiveCanonicalUrlAuthority {
  readonly canonicalUrl: string
  readonly pathRightsRevision: number
  readonly representationRightsRevision: number
  readonly denied: boolean
}
interface LiveMasteryEligibility { readonly eligible: boolean, readonly masteryRung: string, readonly evidenceAvailability: MaintenanceDrillCandidate['evidenceAvailability'], readonly isWithdrawn: boolean }

export interface MultimodalStudioDrillItem {
  readonly card: PublicMaintenanceDrillCard
  readonly objectiveId: Id<'learnObjectives'>
  readonly conceptLabel?: string
  readonly explanation?: string
}

export interface MultimodalStudioStateResult {
  readonly enabled: true
  readonly contractVersion: typeof LEARN_M4_MULTIMODAL_CONTRACT_VERSION
  readonly learningVoidId: Id<'learningVoids'>
  readonly blueprintRevisionId: Id<'learnBlueprintRevisions'>
  readonly subjectTitle: string
  readonly milestoneTitle: string
  readonly awardsMastery: false
  readonly evaluatedAtMs: number
  readonly withdrawnSourceDetected: boolean
  readonly audioLecture: PublicMilestoneLecture | null
  readonly audioLectures: PublicMilestoneLecture[]
  readonly activeViewingLesson: PublicActiveViewingLesson | null
  readonly activeViewingLessons: PublicActiveViewingLesson[]
  readonly oralTeachBackPrompt: PublicOralTeachBackPrompt | null
  readonly oralTeachBackPrompts: PublicOralTeachBackPrompt[]
  readonly oralTeachBackFeedback: PublicOralTeachBackFeedback | null
  readonly oralTeachBackFeedbackHistory: PublicOralTeachBackFeedback[]
  readonly maintenanceDrillQueue: MaintenanceDrillQueueResult
  readonly maintenanceDrillItems: MultimodalStudioDrillItem[]
  readonly eligibleMaintenanceDrillItems: MultimodalStudioDrillItem[]
  readonly conceptLabCacheEntries: PublicCachedConceptMicroLab[]
  readonly quotaInput: AudioMilestoneQuotaInput
  readonly audioQuota: AudioMilestoneQuotaResult
}

type MultimodalDisabledResult = {
  readonly ok: false
  readonly enabled: false
  readonly policyVersion: typeof LEARN_M4_MULTIMODAL_POLICY_VERSION
  readonly reason: 'multimodal_studio_disabled'
}

export type UpsertMultimodalArtifactResult =
  | MultimodalDisabledResult
  | { readonly ok: false, readonly enabled: true, readonly reason: M4StudioMutationFailureReason, readonly masteryRung?: string, readonly audioQuota?: AudioMilestoneQuotaResult }
  | { readonly ok: true, readonly enabled: true, readonly artifactKind: 'maintenance_drill_card', readonly artifactKey: string, readonly drillStateId: Id<'learnM4MaintenanceDrillStates'>, readonly revision: number, readonly awardsMastery: false, readonly projected: PublicMaintenanceDrillCard }
  | { readonly ok: true, readonly enabled: true, readonly artifactKind: StoredArtifactKind, readonly artifactKey: string, readonly artifactId: Id<'learnM4MultimodalArtifacts'>, readonly revision: number, readonly awardsMastery: false, readonly projected: PublicMilestoneLecture | PublicActiveViewingLesson | PublicOralTeachBackPrompt, readonly audioQuota?: AudioMilestoneQuotaResult }

export type RecordOralTeachBackFeedbackResult =
  | MultimodalDisabledResult
  | { readonly ok: false, readonly enabled: true, readonly reason: M4StudioMutationFailureReason }
  | { readonly ok: true, readonly enabled: true, readonly artifactId: Id<'learnM4MultimodalArtifacts'>, readonly feedbackId: string, readonly promptId: string, readonly revision: number, readonly awardsMastery: false, readonly projected: PublicOralTeachBackFeedback }

export type RecordMaintenanceDrillRatingResult =
  | MultimodalDisabledResult
  | { readonly ok: false, readonly enabled: true, readonly reason: M4StudioMutationFailureReason, readonly masteryRung?: string }
  | { readonly ok: true, readonly enabled: true, readonly drillStateId: Id<'learnM4MaintenanceDrillStates'>, readonly cardId: string, readonly revision: number, readonly awardsMastery: false, readonly sm2Result: MaintenanceDrillSm2Result, readonly projectedCard: PublicMaintenanceDrillCard }

export type UpsertConceptLabCacheEntryResult =
  | MultimodalDisabledResult
  | { readonly ok: false, readonly enabled: true, readonly reason: M4StudioMutationFailureReason }
  | { readonly ok: true, readonly enabled: true, readonly cacheEntryId: Id<'learnM4ConceptLabCache'>, readonly cacheKey: string, readonly revision: number, readonly awardsMastery: false, readonly projected: PublicCachedConceptMicroLab }

export const M4_MULTIMODAL_BOUNDED_LIMITS = Object.freeze({
  maxArtifactsPerVoid: 24, maxAudioLecturesPerPeriod: 64, maxDrillStatesPerVoid: 64,
  maxConceptLabCachePerVoid: 32, maxSourceIdentitiesPerVoid: 128, maxSnapshotsPerIdentity: 8,
  maxLadderDepsPerRecord: 32, maxLadderBasisAttempts: 16, maxPinnedAttemptSnapshots: 64,
  maxPayloadJsonBytes: 96_000, maxConceptLabelChars: 120, maxExplanationChars: 1_200, maxCleanupBatchSize: 32,
} as const)

const STABLE_ID_RE = /^[a-z0-9][a-z0-9._:-]{0,63}$/u
const disabledResp = () => ({ ok: false as const, enabled: false as const, policyVersion: LEARN_M4_MULTIMODAL_POLICY_VERSION, reason: 'multimodal_studio_disabled' as const })
const failReason = <R extends M4StudioMutationFailureReason>(reason: R) => ({ ok: false as const, enabled: true as const, reason })
const cmpUpdatedKey = (a: { updatedAt: number }, b: { updatedAt: number }, ka: string, kb: string) => (b.updatedAt - a.updatedAt) || (ka < kb ? -1 : ka > kb ? 1 : 0)

function singleOrThrow<T>(rows: readonly T[], label: string): T | null {
  if (rows.length > 1) throw new LearnAccessError(`Duplicate ${label} records detected`)
  return rows[0] ?? null
}

function parsePayloadJsonPreDb(payloadJson: string, label: string): unknown {
  if (typeof payloadJson !== 'string' || payloadJson.length === 0 || payloadJson.length > M4_MULTIMODAL_BOUNDED_LIMITS.maxPayloadJsonBytes) throw new LearnInputValidationError(`${label} payloadJson must be a non-empty JSON string within size bounds`)
  let parsed: unknown
  try { parsed = JSON.parse(payloadJson) } catch { throw new LearnInputValidationError(`${label} payloadJson is not valid JSON`) }
  assertMultimodalStandard20Clean(parsed, label)
  return parsed
}

function validateOptionalCompanionText(value: string | undefined, label: string, min: number, max: number): string | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'string' || value !== value.trim() || value.length < min || value.length > max || !isSafeMicroLabText(value)) throw new LearnInputValidationError(`${label} must be safe trimmed text (${min}..${max} chars)`)
  assertMultimodalStandard20Clean(value, label)
  return value
}

function normalizeUniqueUrls(urls: readonly (string | null | undefined)[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const raw of urls) {
    if (typeof raw !== 'string' || !raw.trim()) continue
    const normalized = normalizeCanonicalSourceUrl(raw.trim())
    if (!seen.has(normalized)) { seen.add(normalized); out.push(normalized) }
  }
  return out
}

function extractDeclaredUrls(payload: unknown): string[] {
  if (!payload || typeof payload !== 'object') return []
  const rec = payload as Record<string, unknown>
  const urls: string[] = []
  if (typeof rec.audioUrl === 'string') urls.push(rec.audioUrl)
  if (typeof rec.videoUrl === 'string') urls.push(rec.videoUrl)
  const tpl = rec.template && typeof rec.template === 'object' ? rec.template as Record<string, unknown> : null
  const deps = Array.isArray(rec.sourceDependencies) ? rec.sourceDependencies : (Array.isArray(tpl?.sourceDependencies) ? tpl.sourceDependencies : [])
  for (const dep of deps) if (dep && typeof dep === 'object' && typeof (dep as Record<string, unknown>).canonicalUrl === 'string') urls.push((dep as Record<string, unknown>).canonicalUrl as string)
  return urls
}

function parseStoredSourceDependencies(json: string): MicroLabSourceDependency[] {
  let parsed: unknown
  try { parsed = JSON.parse(json) } catch { throw new LearnInputValidationError('Stored maintenance drill sourceDependenciesJson is malformed') }
  if (!Array.isArray(parsed)) throw new LearnInputValidationError('Stored sourceDependenciesJson must be an array')
  return parsed.map((item) => {
    const validated = microLabSourceDependencySchema.safeParse(item)
    if (!validated.success) throw new LearnInputValidationError('Stored maintenance drill sourceDependency failed validation')
    return validated.data
  })
}

async function resolveOwnerUserRowInTx(ctx: ReadCtx, userId: string): Promise<Doc<'users'>> {
  const ownerRow = singleOrThrow(await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', userId)).take(2), 'user authority')
  if (!ownerRow) throw new LearnAccessError('Owner user record is required for Multimodal Studio access')
  if (await hasAccountDeletionTombstone(ctx, ownerRow.tokenIdentifier)) throw new LearnAccessError('Account deletion is active or completed')
  return ownerRow
}

export async function markOwnerHasLearnM4MultimodalRecords(ctx: MutationCtx, userId: string): Promise<Doc<'users'>> {
  const ownerRow = await resolveOwnerUserRowInTx(ctx, userId)
  if (ownerRow.hasLearnM4MultimodalRecords !== true) await ctx.db.patch(ownerRow._id, { hasLearnM4MultimodalRecords: true })
  return ownerRow
}

async function resolveOwnedStudioScopeInTx(
  ctx: ReadCtx, userId: string, learningVoidId: Id<'learningVoids'>,
  blueprintRevisionId?: Id<'learnBlueprintRevisions'>, objectiveId?: Id<'learnObjectives'>,
) {
  const learningVoid = await ctx.db.get(learningVoidId)
  if (!learningVoid || learningVoid.userId !== userId || hasStoredPilotScope(learningVoid) || learningVoid.status === 'archived') return null
  if (!(await getLiveFolder(ctx, userId, learningVoid.folderId))) return null
  const targetRevisionId = blueprintRevisionId ?? learningVoid.activeBlueprintRevisionId
  if (!targetRevisionId) return null
  const blueprintRevision = await ctx.db.get(targetRevisionId)
  if (!blueprintRevision || blueprintRevision.userId !== userId || blueprintRevision.learningVoidId !== learningVoidId || hasStoredPilotScope(blueprintRevision)) return null
  const blueprint = await ctx.db.get(blueprintRevision.blueprintId)
  if (!blueprint || blueprint.userId !== userId || blueprint.learningVoidId !== learningVoidId || hasStoredPilotScope(blueprint)) return null
  let objective: Doc<'learnObjectives'> | null = null
  if (objectiveId !== undefined) {
    const loaded = await ctx.db.get(objectiveId)
    if (!loaded || loaded.userId !== userId || loaded.blueprintRevisionId !== blueprintRevision._id || hasStoredPilotScope(loaded)) return null
    objective = loaded
  }
  return { learningVoid, blueprintRevision, blueprint, objective }
}

const isVoidAtCapInTx = async (ctx: ReadCtx, table: LearnM4MultimodalOwnerCollection, userId: string, learningVoidId: Id<'learningVoids'>, cap: number) =>
  (await ctx.db.query(table).withIndex('by_userId_and_learningVoidId_and_blueprintRevisionId', q => q.eq('userId', userId).eq('learningVoidId', learningVoidId)).take(cap + 1)).length >= cap

const findArtifactByKeyInTx = async (ctx: ReadCtx, userId: string, learningVoidId: Id<'learningVoids'>, artifactKind: ArtifactKindDoc, artifactKey: string) =>
  singleOrThrow(await ctx.db.query('learnM4MultimodalArtifacts').withIndex('by_userId_and_learningVoidId_and_artifactKind_and_artifactKey', q => q.eq('userId', userId).eq('learningVoidId', learningVoidId).eq('artifactKind', artifactKind).eq('artifactKey', artifactKey)).take(2), `${artifactKind} artifact`)

const findDrillByKeyInTx = async (ctx: ReadCtx, userId: string, blueprintRevisionId: Id<'learnBlueprintRevisions'>, objectiveId: Id<'learnObjectives'>, cardId: string) =>
  singleOrThrow(await ctx.db.query('learnM4MaintenanceDrillStates').withIndex('by_userId_and_blueprintRevisionId_and_objectiveId_and_cardId', q => q.eq('userId', userId).eq('blueprintRevisionId', blueprintRevisionId).eq('objectiveId', objectiveId).eq('cardId', cardId)).take(2), 'maintenance drill state')

async function readLiveCanonicalAuthorityMapInTx(
  ctx: ReadCtx,
  urls: readonly string[],
): Promise<Map<string, LiveCanonicalUrlAuthority>> {
  const uniqueUrls = normalizeUniqueUrls(urls)
  const liveMap = new Map<string, LiveCanonicalUrlAuthority>()
  for (const url of uniqueUrls) {
    const pathAuth = await readAuthority(ctx, url)
    const reprAuth = await readRepresentationAuthority(ctx, url, pathAuth?.cache ?? null)
    if (!pathAuth || !reprAuth) {
      liveMap.set(url, {
        canonicalUrl: url,
        pathRightsRevision: 0,
        representationRightsRevision: 0,
        denied: true,
      })
      continue
    }
    const pathRightsRevision = pathAuth.revision
    const representationRightsRevision = reprAuth.revision
    const denied = pathAuth.denied || reprAuth.denied
    liveMap.set(url, {
      canonicalUrl: url,
      pathRightsRevision,
      representationRightsRevision,
      denied,
    })
  }
  return liveMap
}

async function collectVoidWithdrawalContextInTx(
  ctx: ReadCtx,
  userId: string,
  learningVoid: Pick<Doc<'learningVoids'>, '_id' | 'phaseGDownstreamAuditPending'>,
  candidateUrls: readonly string[],
): Promise<{
  readonly liveAuthorityByUrl: Map<string, LiveCanonicalUrlAuthority>
  readonly voidWithdrawnUrls: ReadonlySet<string>
}> {
  const uniqueUrls = normalizeUniqueUrls(candidateUrls)
  const liveAuthorityByUrl = await readLiveCanonicalAuthorityMapInTx(ctx, uniqueUrls)
  const withdrawn = new Set<string>()
  if (uniqueUrls.length === 0) return { liveAuthorityByUrl, voidWithdrawnUrls: withdrawn }
  for (const url of uniqueUrls) {
    const live = liveAuthorityByUrl.get(url)
    if (!live || live.denied) withdrawn.add(url)
  }
  const identities = await ctx.db.query('learnSourceIdentities').withIndex('by_userId_and_learningVoidId', q => q.eq('userId', userId).eq('learningVoidId', learningVoid._id)).take(M4_MULTIMODAL_BOUNDED_LIMITS.maxSourceIdentitiesPerVoid + 1)
  if (identities.length > M4_MULTIMODAL_BOUNDED_LIMITS.maxSourceIdentitiesPerVoid) { for (const u of uniqueUrls) withdrawn.add(u); return { liveAuthorityByUrl, voidWithdrawnUrls: withdrawn } }
  for (const identity of identities) {
    const idUrl = identity.canonicalUrl ?? identity.privateLocator ?? identity.publicLocator
    if (!idUrl) continue
    const matched = uniqueUrls.filter(c => isCanonicalSourceUrlWithdrawn(c, buildWithdrawnCanonicalUrlIndex([idUrl])))
    if (matched.length === 0) continue
    const markAll = () => { withdrawn.add(normalizeCanonicalSourceUrl(idUrl)); for (const u of matched) withdrawn.add(u) }
    if (identity.tombstonedAt !== undefined) { markAll(); continue }
    const snapshots = await ctx.db.query('learnSourceSnapshots').withIndex('by_userId_and_sourceIdentityId_and_revision', q => q.eq('userId', userId).eq('sourceIdentityId', identity._id)).order('desc').take(M4_MULTIMODAL_BOUNDED_LIMITS.maxSnapshotsPerIdentity + 1)
    if (snapshots.length > M4_MULTIMODAL_BOUNDED_LIMITS.maxSnapshotsPerIdentity) { markAll(); continue }
    for (const snap of snapshots) {
      const eff = snap.effectiveStatus ?? snap.status
      if (snap.rightsStatus === 'prohibited' || snap.evidencePurgedAt !== undefined || snap.status === 'unavailable' || eff === 'unavailable' || await isDownstreamPublicSourceWithdrawn(ctx, snap, identity, { forceCanonicalCheck: true, learningVoid })) { markAll(); break }
    }
  }
  return { liveAuthorityByUrl, voidWithdrawnUrls: withdrawn }
}

function evaluateRowWithdrawnUrls(
  rowUrls: readonly string[],
  sourceAuthorityPins: readonly SourceAuthorityPin[] | undefined,
  liveAuthorityByUrl: ReadonlyMap<string, LiveCanonicalUrlAuthority>,
  voidWithdrawnUrls: ReadonlySet<string>,
): ReadonlySet<string> {
  const pinUrls = sourceAuthorityPins?.map(pin => pin.canonicalUrl) ?? []
  const allUrls = normalizeUniqueUrls([...rowUrls, ...pinUrls])
  const rowWithdrawn = new Set<string>()
  if (allUrls.length === 0) return rowWithdrawn
  const voidIndex = buildWithdrawnCanonicalUrlIndex(voidWithdrawnUrls)
  const pinsByKey = new Map<string, SourceAuthorityPin>()
  if (sourceAuthorityPins !== undefined) {
    for (const pin of sourceAuthorityPins) {
      const normalized = normalizeCanonicalSourceUrl(pin.canonicalUrl)
      if (pinsByKey.has(normalized)) rowWithdrawn.add(normalized)
      else pinsByKey.set(normalized, pin)
    }
  }
  for (const url of allUrls) {
    if (isCanonicalSourceUrlWithdrawn(url, voidIndex)) {
      rowWithdrawn.add(url)
      continue
    }
    const live = liveAuthorityByUrl.get(url)
    if (!live || live.denied) {
      rowWithdrawn.add(url)
      continue
    }
    if (sourceAuthorityPins === undefined) {
      // Source-backed rows lacking persisted authority pins fail closed at every revision, including revision 0.
      rowWithdrawn.add(url)
      continue
    }
    const pin = pinsByKey.get(url)
    if (
      !pin
      || pin.pathRightsRevision === null
      || pin.representationRightsRevision === null
      || live.pathRightsRevision !== pin.pathRightsRevision
      || live.representationRightsRevision !== pin.representationRightsRevision
    ) {
      rowWithdrawn.add(url)
    }
  }
  return rowWithdrawn
}

function buildSourceAuthorityPinsFromLive(
  urls: readonly string[],
  liveAuthorityByUrl: ReadonlyMap<string, LiveCanonicalUrlAuthority>,
): SourceAuthorityPin[] {
  return normalizeUniqueUrls(urls).map((url) => {
    const live = liveAuthorityByUrl.get(url)
    if (!live || live.denied) throw new LearnAccessError('Cannot pin denied or unresolved canonical source authority')
    return {
      canonicalUrl: url,
      pathRightsRevision: live.pathRightsRevision,
      representationRightsRevision: live.representationRightsRevision,
    }
  })
}

const suppressProjectedOralFeedback = (projected: PublicOralTeachBackFeedback, withdrawnCount: number, rightsDependent: boolean): PublicOralTeachBackFeedback => ({
  ...projected, intelligibilityBand: null, organizationBand: null, conceptCoverageNotes: [], followUpPrompt: null, transcriptExcerpt: null,
  rightsDependent: projected.rightsDependent || rightsDependent, availability: 'source_withdrawn_suppressed',
  withdrawnSourceCount: Math.max(1, projected.withdrawnSourceCount, withdrawnCount), suppressionNotice: MULTIMODAL_WITHDRAWN_SUPPRESSION_NOTICES.oral_teach_back, sourceDependencies: [],
})

async function resolveLiveObjectiveMasteryEligibilityInTx(
  ctx: ReadCtx,
  userId: string,
  learningVoid: Pick<Doc<'learningVoids'>, '_id' | 'phaseGDownstreamAuditPending'>,
  blueprintRevisionId: Id<'learnBlueprintRevisions'>,
  objectiveId: Id<'learnObjectives'>,
  options?: {
    readonly ladderCache?: Map<string, Doc<'learnMasteryLadderRecords'>[] | null>
    readonly checkCache?: LiveWithdrawalCheckCache
  },
): Promise<LiveMasteryEligibility> {
  const inspection = await inspectObjectiveLadderWithdrawalInTx(
    ctx,
    userId,
    learningVoid,
    blueprintRevisionId,
    objectiveId,
    options,
  )
  if (inspection.duplicateLadder) {
    return { eligible: false, masteryRung: 'needs_review', evidenceAvailability: 'evidence_unavailable', isWithdrawn: false }
  }
  const record = inspection.ladder
  if (!record || inspection.scopeMismatch) {
    return { eligible: false, masteryRung: 'unseen', evidenceAvailability: 'evidence_unavailable', isWithdrawn: false }
  }
  if (inspection.withdrawn || inspection.overflow) {
    return { eligible: false, masteryRung: record.rung, evidenceAvailability: 'source_withdrawn_suppressed', isWithdrawn: true }
  }
  const rungEligible = isMasteryRungEligibleForMaintenanceDrill(record.rung) && record.liveReadiness === true
  const eligible = rungEligible && record.evidenceAvailability === 'available'
  const effectiveMasteryRung = rungEligible ? record.rung : (isMasteryRungEligibleForMaintenanceDrill(record.rung) ? 'needs_review' : record.rung)
  return { eligible, masteryRung: effectiveMasteryRung, evidenceAvailability: record.evidenceAvailability, isWithdrawn: false }
}

async function evaluateOwnerAudioQuotaInTx(
  ctx: ReadCtx, userId: string, ownerRow: Doc<'users'>, requestedDurationMinutes: number, nowMs: number, excludeArtifactId?: Id<'learnM4MultimodalArtifacts'>,
): Promise<{ readonly quotaPeriodKey: string, readonly quotaInput: AudioMilestoneQuotaInput, readonly audioQuota: AudioMilestoneQuotaResult }> {
  const entitlement = await resolveAuthoritativeLearnerEntitlementInTx(ctx, ownerRow._id, nowMs)
  const quotaPeriodKey = new Date(nowMs).toISOString().slice(0, 7)
  const periodLectures = await ctx.db.query('learnM4MultimodalArtifacts').withIndex('by_userId_and_artifactKind_and_quotaPeriodKey', q => q.eq('userId', userId).eq('artifactKind', 'audio_milestone_lecture').eq('quotaPeriodKey', quotaPeriodKey)).take(M4_MULTIMODAL_BOUNDED_LIMITS.maxAudioLecturesPerPeriod + 1)
  const limit = AUDIO_MILESTONE_LECTURE_LIMITS.studioMonthlyIncludedMinutes
  let used = periodLectures.length > M4_MULTIMODAL_BOUNDED_LIMITS.maxAudioLecturesPerPeriod ? limit : 0
  if (used === 0) {
    for (const row of periodLectures) {
      if (excludeArtifactId !== undefined && row._id === excludeArtifactId) continue
      if (typeof row.targetDurationMinutes === 'number' && Number.isSafeInteger(row.targetDurationMinutes) && row.targetDurationMinutes > 0) used += row.targetDurationMinutes
    }
  }
  const quotaInput: AudioMilestoneQuotaInput = { entitlement, requestedDurationMinutes, studioIncludedMinutesLimit: limit, studioMinutesUsedThisPeriod: Math.min(AUDIO_MILESTONE_LECTURE_LIMITS.maxMediaPackBalanceMinutes, used), mediaPackRemainingMinutes: 0 }
  return { quotaPeriodKey, quotaInput, audioQuota: evaluateAudioMilestoneQuota(quotaInput) }
}

function resolveLectureMinutesForQuota(lecture: PublicMilestoneLecture | null): number {
  if (!lecture || lecture.availability !== 'available') return AUDIO_MILESTONE_LECTURE_LIMITS.minDurationMinutes
  const segmentMax = lecture.transcriptSegments.reduce((max, seg) => Math.max(max, seg.endSeconds), 0)
  return Math.max(AUDIO_MILESTONE_LECTURE_LIMITS.minDurationMinutes, Math.ceil(Math.max(1, segmentMax, lecture.targetDurationMinutes * 60) / 60))
}

function toDrillCandidate(row: Doc<'learnM4MaintenanceDrillStates'>, ladder: LiveMasteryEligibility, deps: readonly MicroLabSourceDependency[], sm2?: { dueAtMs: number, stabilityDays: number, easeFactor: number, repetitions: number, intervalDays: number }): MaintenanceDrillCandidate {
  return {
    contractVersion: LEARN_M4_MULTIMODAL_CONTRACT_VERSION, mode: 'maintenance_drill', cardId: row.cardId, conceptId: row.conceptId,
    masteryRung: ladder.masteryRung, evidenceAvailability: ladder.evidenceAvailability, prompt: row.prompt,
    estimatedSeconds: row.estimatedSeconds, dueAtMs: sm2?.dueAtMs ?? row.dueAtMs, stabilityDays: sm2?.stabilityDays ?? row.stabilityDays,
    easeFactor: sm2?.easeFactor ?? row.easeFactor, repetitions: sm2?.repetitions ?? row.repetitions, intervalDays: sm2?.intervalDays ?? row.intervalDays,
    isWithdrawn: ladder.isWithdrawn, provenanceTier: row.provenanceTier, rightsDependent: row.rightsDependent, sourceDependencies: [...deps], awardsMastery: false,
  }
}

function validateStoredArtifactPayload(storedKind: StoredArtifactKind, rawPayload: unknown) {
  if (storedKind === 'audio_milestone_lecture') {
    const l = validateAudioMilestoneLecture(rawPayload)
    return { artifactKey: l.lectureId, conceptIds: l.conceptIds, provenanceTier: l.provenanceTier, rightsDependent: l.rightsDependent, targetDurationMinutes: l.targetDurationMinutes, sourceUrls: normalizeUniqueUrls([...l.sourceDependencies.map(d => d.canonicalUrl), l.audioUrl]), canonicalPayloadJson: JSON.stringify(l), projected: projectPublicMilestoneLecture(l) as PublicMilestoneLecture | PublicActiveViewingLesson | PublicOralTeachBackPrompt }
  }
  if (storedKind === 'active_viewing_video') {
    const vDoc = validateActiveViewingVideoLesson(rawPayload)
    return { artifactKey: vDoc.lessonId, conceptIds: vDoc.conceptIds, provenanceTier: vDoc.provenanceTier, rightsDependent: vDoc.rightsDependent, targetDurationMinutes: undefined, sourceUrls: normalizeUniqueUrls([...vDoc.sourceDependencies.map(d => d.canonicalUrl), vDoc.videoUrl]), canonicalPayloadJson: JSON.stringify(vDoc), projected: projectPublicActiveViewingLesson(vDoc) as PublicMilestoneLecture | PublicActiveViewingLesson | PublicOralTeachBackPrompt }
  }
  const p = validateOralTeachBackPrompt(rawPayload)
  return { artifactKey: p.promptId, conceptIds: [p.conceptId] as readonly string[], provenanceTier: p.provenanceTier, rightsDependent: p.rightsDependent, targetDurationMinutes: undefined, sourceUrls: normalizeUniqueUrls(p.sourceDependencies.map(d => d.canonicalUrl)), canonicalPayloadJson: JSON.stringify(p), projected: projectPublicOralTeachBackPrompt(p) as PublicMilestoneLecture | PublicActiveViewingLesson | PublicOralTeachBackPrompt }
}

export const getMultimodalStudioState = query({
  args: { learningVoidId: v.id('learningVoids'), blueprintRevisionId: v.optional(v.id('learnBlueprintRevisions')) },
  handler: async (ctx, args): Promise<MultimodalStudioStateResult | null> => {
    if (!isLearnM4MultimodalStudioBackendEnabled()) return null
    const userId = await requireLearnV2QueryAccess(ctx)

    return await withLearnReadBudget(ctx, async (budgetCtx) => {
      const ownerRow = await resolveOwnerUserRowInTx(budgetCtx, userId)
      const scope = await resolveOwnedStudioScopeInTx(budgetCtx, userId, args.learningVoidId, args.blueprintRevisionId)
      if (!scope) return null

      const nowMs = Date.now()
      const vid = scope.learningVoid._id
      const revId = scope.blueprintRevision._id
      const [scopedArtifactsRaw, scopedDrills, scopedCachesRaw, storedGuards] = await Promise.all([
        budgetCtx.db.query('learnM4MultimodalArtifacts').withIndex('by_userId_and_learningVoidId_and_blueprintRevisionId', q => q.eq('userId', userId).eq('learningVoidId', vid).eq('blueprintRevisionId', revId)).take(M4_MULTIMODAL_BOUNDED_LIMITS.maxArtifactsPerVoid + 1),
        budgetCtx.db.query('learnM4MaintenanceDrillStates').withIndex('by_userId_and_learningVoidId_and_blueprintRevisionId', q => q.eq('userId', userId).eq('learningVoidId', vid).eq('blueprintRevisionId', revId)).take(M4_MULTIMODAL_BOUNDED_LIMITS.maxDrillStatesPerVoid + 1),
        budgetCtx.db.query('learnM4ConceptLabCache').withIndex('by_userId_and_learningVoidId_and_blueprintRevisionId', q => q.eq('userId', userId).eq('learningVoidId', vid).eq('blueprintRevisionId', revId)).take(M4_MULTIMODAL_BOUNDED_LIMITS.maxConceptLabCachePerVoid + 1),
        loadMultimodalStoredStandard20GuardsInTx(budgetCtx, userId, vid, revId),
      ])
      if (
        storedGuards.overflow
        || scopedArtifactsRaw.length > M4_MULTIMODAL_BOUNDED_LIMITS.maxArtifactsPerVoid
        || scopedDrills.length > M4_MULTIMODAL_BOUNDED_LIMITS.maxDrillStatesPerVoid
        || scopedCachesRaw.length > M4_MULTIMODAL_BOUNDED_LIMITS.maxConceptLabCachePerVoid
      ) return null
      const candidateUrls: string[] = []
      const parsedArtifacts = [...scopedArtifactsRaw].sort((a, b) => cmpUpdatedKey(a, b, a.artifactKey, b.artifactKey)).map((row) => {
        const rawPayload = parsePayloadJsonPreDb(row.payloadJson, `Stored ${row.artifactKind}`)
        const declaredUrls = extractDeclaredUrls(rawPayload)
        const rowUrls = normalizeUniqueUrls([...row.sourceCanonicalUrls, ...declaredUrls])
        candidateUrls.push(...rowUrls, ...(row.sourceAuthorityPins?.map(p => p.canonicalUrl) ?? []))
        return { row, rawPayload, declaredUrls, rowUrls }
      })
      const parsedDrills = [...scopedDrills].sort((a, b) => cmpUpdatedKey(a, b, String(a._id), String(b._id))).map((row) => {
        const deps = parseStoredSourceDependencies(row.sourceDependenciesJson)
        const rowUrls = normalizeUniqueUrls([...row.sourceCanonicalUrls, ...deps.map(d => d.canonicalUrl)])
        candidateUrls.push(...rowUrls, ...(row.sourceAuthorityPins?.map(p => p.canonicalUrl) ?? []))
        return { row, deps, rowUrls }
      })
      const parsedCaches = [...scopedCachesRaw].sort((a, b) => cmpUpdatedKey(a, b, a.cacheKey, b.cacheKey)).map((row) => {
        const rawEntry = parsePayloadJsonPreDb(row.payloadJson, 'Stored concept_lab_cache')
        const declaredUrls = extractDeclaredUrls(rawEntry)
        const rowUrls = normalizeUniqueUrls([...row.sourceCanonicalUrls, ...declaredUrls])
        candidateUrls.push(...rowUrls, ...(row.sourceAuthorityPins?.map(p => p.canonicalUrl) ?? []))
        return { row, rawEntry, declaredUrls, rowUrls }
      })
      const { liveAuthorityByUrl, voidWithdrawnUrls } = await collectVoidWithdrawalContextInTx(budgetCtx, userId, scope.learningVoid, candidateUrls)
      const ladderCheckCache = createLiveWithdrawalCheckCache()
      const ladderRowCache = new Map<string, Doc<'learnMasteryLadderRecords'>[] | null>()
      let anyRowWithdrawn = voidWithdrawnUrls.size > 0
      const [audioLectures, activeViewingLessons, oralTeachBackPrompts, oralTeachBackFeedback] = [[] as PublicMilestoneLecture[], [] as PublicActiveViewingLesson[], [] as PublicOralTeachBackPrompt[], [] as PublicOralTeachBackFeedback[]]
      const promptById = new Map<string, PublicOralTeachBackPrompt>()
      const pendingFeedback: Array<{ row: Doc<'learnM4MultimodalArtifacts'>, rawPayload: unknown, rowUrls: readonly string[] }> = []
      for (const { row, rawPayload, declaredUrls, rowUrls } of parsedArtifacts) {
        if (row.artifactKind === 'oral_teach_back_feedback' && isLearnM4OralTeachBackEnabled()) {
          pendingFeedback.push({ row, rawPayload, rowUrls })
          continue
        }
        const rowWithdrawn = evaluateRowWithdrawnUrls(rowUrls, row.sourceAuthorityPins, liveAuthorityByUrl, voidWithdrawnUrls)
        let objectiveLadderWithdrawn = false
        if (row.objectiveId !== undefined) {
          const ladderInspection = await inspectObjectiveLadderWithdrawalInTx(
            budgetCtx,
            userId,
            scope.learningVoid,
            row.blueprintRevisionId,
            row.objectiveId,
            { ladderCache: ladderRowCache, checkCache: ladderCheckCache },
          )
          if (
            ladderInspection.withdrawn
            || ladderInspection.overflow
            || ladderInspection.duplicateLadder
            || ladderInspection.scopeMismatch
          ) {
            objectiveLadderWithdrawn = true
          }
        }
        const artifactWithdrawn = rowWithdrawn.size > 0 || objectiveLadderWithdrawn
        if (artifactWithdrawn) anyRowWithdrawn = true
        const fallbackWithdrawn = () => new Set([...rowWithdrawn, ...declaredUrls])
        if (row.artifactKind === 'audio_milestone_lecture' && isLearnM4AudioMilestoneLecturesEnabled()) {
          let projected = projectPublicMilestoneLecture(rawPayload, rowWithdrawn)
          if (artifactWithdrawn && projected.availability === 'available') projected = projectPublicMilestoneLecture(rawPayload, fallbackWithdrawn())
          if (artifactWithdrawn && projected.availability === 'available') {
            continue
          }
          if (projected.availability === 'available' && detectMultimodalStoredStandard20Echo([rawPayload, projected], storedGuards).leaked) {
            continue
          }
          audioLectures.push(projected)
        }
        else if (row.artifactKind === 'active_viewing_video' && isLearnM4ActiveViewingVideoEnabled()) {
          let projected = projectPublicActiveViewingLesson(rawPayload, rowWithdrawn)
          if (artifactWithdrawn && projected.availability === 'available') projected = projectPublicActiveViewingLesson(rawPayload, fallbackWithdrawn())
          if (artifactWithdrawn && projected.availability === 'available') {
            continue
          }
          if (projected.availability === 'available' && detectMultimodalStoredStandard20Echo([rawPayload, projected], storedGuards).leaked) {
            continue
          }
          activeViewingLessons.push(projected)
        }
        else if (row.artifactKind === 'oral_teach_back_prompt' && isLearnM4OralTeachBackEnabled()) {
          let p = projectPublicOralTeachBackPrompt(rawPayload, rowWithdrawn)
          if (artifactWithdrawn && p.availability === 'available') p = projectPublicOralTeachBackPrompt(rawPayload, fallbackWithdrawn())
          if (artifactWithdrawn && p.availability === 'available') {
            continue
          }
          if (p.availability === 'available' && detectMultimodalStoredStandard20Echo([rawPayload, p], storedGuards).leaked) {
            continue
          }
          oralTeachBackPrompts.push(p)
          promptById.set(p.promptId, p)
        }
      }
      for (const { row, rawPayload, rowUrls } of pendingFeedback) {
        const rowWithdrawn = evaluateRowWithdrawnUrls(rowUrls, row.sourceAuthorityPins, liveAuthorityByUrl, voidWithdrawnUrls)
        if (rowWithdrawn.size > 0) anyRowWithdrawn = true
        const rowWithdrawnIndex = buildWithdrawnCanonicalUrlIndex(rowWithdrawn)
        const projected = projectPublicOralTeachBackFeedback(rawPayload, rowWithdrawn)
        const parentPrompt = promptById.get(projected.promptId)
        if (detectMultimodalStoredStandard20Echo([parentPrompt ?? null, rawPayload, projected], storedGuards).leaked) {
          continue
        }
        const storedWithdrawn = row.sourceCanonicalUrls.filter(url => isCanonicalSourceUrlWithdrawn(url, rowWithdrawnIndex)).length
        const shouldSuppress = projected.availability !== 'available'
          || !parentPrompt
          || parentPrompt.conceptId !== projected.conceptId
          || parentPrompt.availability !== 'available'
          || storedWithdrawn > 0
          || rowWithdrawn.size > 0
        if (shouldSuppress) anyRowWithdrawn = true
        oralTeachBackFeedback.push(shouldSuppress
          ? suppressProjectedOralFeedback(projected, Math.max(storedWithdrawn, rowWithdrawn.size, parentPrompt?.withdrawnSourceCount ?? 0), row.rightsDependent || (parentPrompt?.rightsDependent ?? false))
          : projected)
      }
      const ladderCache = new Map<string, LiveMasteryEligibility>()
      const drillCandidates: MaintenanceDrillCandidate[] = []
      const drillMetaByCardId = new Map<string, { objectiveId: Id<'learnObjectives'>, conceptLabel?: string, explanation?: string }>()
      if (isLearnM4MaintenanceDrillsEnabled()) {
        for (const { row, deps, rowUrls } of parsedDrills) {
          if (drillMetaByCardId.has(row.cardId)) continue
          const objKey = String(row.objectiveId)
          const ladder = ladderCache.get(objKey) ?? await resolveLiveObjectiveMasteryEligibilityInTx(
            budgetCtx,
            userId,
            scope.learningVoid,
            row.blueprintRevisionId,
            row.objectiveId,
            { ladderCache: ladderRowCache, checkCache: ladderCheckCache },
          )
          ladderCache.set(objKey, ladder)
          const rowWithdrawn = evaluateRowWithdrawnUrls(rowUrls, row.sourceAuthorityPins, liveAuthorityByUrl, voidWithdrawnUrls)
          if (rowWithdrawn.size > 0 || ladder.isWithdrawn) anyRowWithdrawn = true
          const effectiveLadder: LiveMasteryEligibility = rowWithdrawn.size > 0
            ? { ...ladder, eligible: false, evidenceAvailability: 'source_withdrawn_suppressed', isWithdrawn: true }
            : ladder
          const candidate = toDrillCandidate(row, effectiveLadder, deps)
          const effectiveConceptLabel = row.conceptLabel ?? formatMultimodalConceptIdentifier(row.conceptId)
          if (detectMultimodalStoredStandard20Echo([effectiveConceptLabel, row.prompt, row.explanation ?? '', candidate], storedGuards).leaked) {
            continue
          }
          drillCandidates.push(candidate)
          drillMetaByCardId.set(row.cardId, { objectiveId: row.objectiveId, ...(row.conceptLabel !== undefined ? { conceptLabel: row.conceptLabel } : {}), ...(row.explanation !== undefined ? { explanation: row.explanation } : {}) })
        }
      }
      const maintenanceDrillQueue = selectMaintenanceDrillQueue(drillCandidates, { nowMs, withdrawnCanonicalUrls: voidWithdrawnUrls })
      const maintenanceDrillItems = maintenanceDrillQueue.selectedCards.map(card => ({ card, ...drillMetaByCardId.get(card.cardId)! }))
      const selectedCardIds = new Set(maintenanceDrillItems.map(item => item.card.cardId))
      const nonCapacityExcludedIds = new Set(
        maintenanceDrillQueue.excludedReasons
          .filter(entry =>
            entry.reason === 'source_withdrawn_suppressed'
            || entry.reason === 'ineligible_mastery_rung'
            || entry.reason === 'evidence_unavailable',
          )
          .map(entry => entry.cardId),
      )
      const overflowEligibleItems: MultimodalStudioDrillItem[] = []
      for (const candidate of drillCandidates) {
        if (selectedCardIds.has(candidate.cardId) || nonCapacityExcludedIds.has(candidate.cardId)) continue
        if (
          !isMasteryRungEligibleForMaintenanceDrill(candidate.masteryRung)
          || candidate.evidenceAvailability !== 'available'
          || candidate.isWithdrawn === true
          || candidate.isSuppressed === true
        ) {
          continue
        }
        const projected = projectPublicMaintenanceDrillCard(candidate, { nowMs, withdrawnCanonicalUrls: voidWithdrawnUrls })
        if (projected.availability !== 'available' || projected.prompt === null) continue
        overflowEligibleItems.push({ card: projected, ...drillMetaByCardId.get(candidate.cardId)! })
      }
      overflowEligibleItems.sort((left, right) =>
        (left.card.dueAtMs - right.card.dueAtMs)
        || (left.card.stabilityDays - right.card.stabilityDays)
        || (left.card.easeFactor - right.card.easeFactor)
        || (left.card.conceptId < right.card.conceptId ? -1 : left.card.conceptId > right.card.conceptId ? 1 : 0)
        || (left.card.cardId < right.card.cardId ? -1 : left.card.cardId > right.card.cardId ? 1 : 0),
      )
      const eligibleMaintenanceDrillItems = [...maintenanceDrillItems, ...overflowEligibleItems]
      const conceptLabCacheEntries: PublicCachedConceptMicroLab[] = []
      if (isLearnM4ConceptLabCacheEnabled()) {
        for (const { row, rawEntry, declaredUrls, rowUrls } of parsedCaches) {
          const rowWithdrawn = evaluateRowWithdrawnUrls(rowUrls, row.sourceAuthorityPins, liveAuthorityByUrl, voidWithdrawnUrls)
          if (rowWithdrawn.size > 0) anyRowWithdrawn = true
          let projected = projectCachedConceptMicroLab(rawEntry, rowWithdrawn)
          if (rowWithdrawn.size > 0 && projected.availability === 'available') {
            projected = projectCachedConceptMicroLab(rawEntry, new Set([...rowWithdrawn, ...declaredUrls]))
          }
          if (projected.availability === 'available' && detectMultimodalStoredStandard20Echo([rawEntry, projected], storedGuards).leaked) {
            continue
          }
          conceptLabCacheEntries.push(projected)
        }
      }
      const primaryAudioLecture = audioLectures[0] ?? null
      const primaryOralTeachBackPrompt = oralTeachBackPrompts[0] ?? null
      const primaryOralTeachBackFeedback = primaryOralTeachBackPrompt
        ? (oralTeachBackFeedback.find(
            fb => fb.promptId === primaryOralTeachBackPrompt.promptId
              && fb.conceptId === primaryOralTeachBackPrompt.conceptId,
          ) ?? null)
        : null
      const { quotaInput, audioQuota } = await evaluateOwnerAudioQuotaInTx(budgetCtx, userId, ownerRow, resolveLectureMinutesForQuota(primaryAudioLecture), nowMs)
      const response = {
        enabled: true as const, contractVersion: LEARN_M4_MULTIMODAL_CONTRACT_VERSION,
        learningVoidId: vid, blueprintRevisionId: revId, subjectTitle: scope.learningVoid.title,
        milestoneTitle: primaryAudioLecture && primaryAudioLecture.availability === 'available' ? primaryAudioLecture.title : scope.learningVoid.title,
        awardsMastery: false as const, evaluatedAtMs: nowMs, withdrawnSourceDetected: anyRowWithdrawn,
        audioLecture: primaryAudioLecture, audioLectures, activeViewingLesson: activeViewingLessons[0] ?? null, activeViewingLessons,
        oralTeachBackPrompt: primaryOralTeachBackPrompt, oralTeachBackPrompts, oralTeachBackFeedback: primaryOralTeachBackFeedback,
        oralTeachBackFeedbackHistory: oralTeachBackFeedback, maintenanceDrillQueue, maintenanceDrillItems, eligibleMaintenanceDrillItems, conceptLabCacheEntries, quotaInput, audioQuota,
      }
      assertMultimodalStandard20Clean(response, 'Multimodal Studio state response')
      if (detectMultimodalStoredStandard20Echo(response, storedGuards).leaked) return null
      return response
    }, null)
  },
})

export const upsertMultimodalArtifact = mutation({
  args: {
    learningVoidId: v.id('learningVoids'), blueprintRevisionId: v.optional(v.id('learnBlueprintRevisions')), objectiveId: v.optional(v.id('learnObjectives')),
    artifactKind: v.union(v.literal('audio_milestone_lecture'), v.literal('active_viewing_video'), v.literal('oral_teach_back_prompt'), v.literal('maintenance_drill_card')),
    payloadJson: v.string(), conceptLabel: v.optional(v.string()), explanation: v.optional(v.string()),
  },
  handler: async (ctx, args): Promise<UpsertMultimodalArtifactResult> => {
    if (!isLearnM4MultimodalStudioBackendEnabled()
      || (args.artifactKind === 'audio_milestone_lecture' && !isLearnM4AudioMilestoneLecturesEnabled())
      || (args.artifactKind === 'active_viewing_video' && !isLearnM4ActiveViewingVideoEnabled())
      || (args.artifactKind === 'oral_teach_back_prompt' && !isLearnM4OralTeachBackEnabled())
      || (args.artifactKind === 'maintenance_drill_card' && !isLearnM4MaintenanceDrillsEnabled())) return disabledResp()

    const userId = await requireLearnV2MutationAccess(ctx)
    const rawPayload = parsePayloadJsonPreDb(args.payloadJson, args.artifactKind)
    const conceptLabel = validateOptionalCompanionText(args.conceptLabel, 'conceptLabel', 1, M4_MULTIMODAL_BOUNDED_LIMITS.maxConceptLabelChars)
    const explanation = validateOptionalCompanionText(args.explanation, 'explanation', 4, M4_MULTIMODAL_BOUNDED_LIMITS.maxExplanationChars)
    if (conceptLabel !== undefined || explanation !== undefined) assertMultimodalStandard20Clean([rawPayload, conceptLabel ?? '', explanation ?? ''], `${args.artifactKind} companion`)

    if (args.artifactKind === 'maintenance_drill_card') {
      const candidate = validateMaintenanceDrillCandidate(rawPayload)
      if (candidate.isWithdrawn === true || candidate.isSuppressed === true || candidate.evidenceAvailability !== 'available') {
        throw new LearnInputValidationError('maintenance_drill_card cannot persist withdrawn, suppressed, or evidence-unavailable candidates')
      }
      if (!args.objectiveId) throw new LearnInputValidationError('maintenance_drill_card requires objectiveId')
      const scope = await resolveOwnedStudioScopeInTx(ctx, userId, args.learningVoidId, args.blueprintRevisionId, args.objectiveId)
      if (!scope || !scope.objective) throw new LearnAccessError('Multimodal Studio resource access denied')
      const storedGuards = await loadMultimodalStoredStandard20GuardsInTx(ctx, userId, scope.learningVoid._id, scope.blueprintRevision._id)
      const effectiveConceptLabel = conceptLabel ?? formatMultimodalConceptIdentifier(candidate.conceptId)
      assertMultimodalPayloadCleanAgainstStoredAssessments([effectiveConceptLabel, candidate.prompt, explanation ?? '', candidate], 'maintenance_drill_card', storedGuards)
      const ladder = await resolveLiveObjectiveMasteryEligibilityInTx(ctx, userId, scope.learningVoid, scope.blueprintRevision._id, scope.objective._id)
      if (ladder.isWithdrawn) return failReason('source_withdrawn_suppressed')
      if (!ladder.eligible) return { ok: false as const, enabled: true as const, reason: 'ineligible_mastery_rung' as const, masteryRung: ladder.masteryRung }
      const sourceUrls = normalizeUniqueUrls(candidate.sourceDependencies.map(dep => dep.canonicalUrl))
      const { liveAuthorityByUrl, voidWithdrawnUrls } = await collectVoidWithdrawalContextInTx(ctx, userId, scope.learningVoid, sourceUrls)
      if (voidWithdrawnUrls.size > 0 || countWithdrawnSourceDependencies(candidate.sourceDependencies, voidWithdrawnUrls) > 0) return failReason('source_withdrawn_suppressed')
      const sourceAuthorityPins = buildSourceAuthorityPinsFromLive(sourceUrls, liveAuthorityByUrl)
      const existing = await findDrillByKeyInTx(ctx, userId, scope.blueprintRevision._id, scope.objective._id, candidate.cardId)
      if (existing && existing.learningVoidId !== scope.learningVoid._id) throw new LearnAccessError('Multimodal Studio resource access denied')
      const revisionDrills = await ctx.db.query('learnM4MaintenanceDrillStates').withIndex('by_userId_and_learningVoidId_and_blueprintRevisionId', q => q.eq('userId', userId).eq('learningVoidId', scope.learningVoid._id).eq('blueprintRevisionId', scope.blueprintRevision._id)).take(M4_MULTIMODAL_BOUNDED_LIMITS.maxDrillStatesPerVoid + 1)
      if (revisionDrills.length > M4_MULTIMODAL_BOUNDED_LIMITS.maxDrillStatesPerVoid) return failReason('void_drill_cap_exceeded')
      if (revisionDrills.some(row => row.cardId === candidate.cardId && row.objectiveId !== scope.objective!._id)) throw new LearnInputValidationError('Duplicate maintenance drill cardId in this blueprint revision')
      if (!existing && await isVoidAtCapInTx(ctx, 'learnM4MaintenanceDrillStates', userId, scope.learningVoid._id, M4_MULTIMODAL_BOUNDED_LIMITS.maxDrillStatesPerVoid)) return failReason('void_drill_cap_exceeded')
      await markOwnerHasLearnM4MultimodalRecords(ctx, userId)
      const nowMs = Date.now()
      const nextRevision = (existing?.revision ?? 0) + 1
      const fields = { conceptId: candidate.conceptId, conceptLabel, prompt: candidate.prompt, explanation, estimatedSeconds: candidate.estimatedSeconds, dueAtMs: candidate.dueAtMs, stabilityDays: candidate.stabilityDays, easeFactor: candidate.easeFactor, repetitions: candidate.repetitions, intervalDays: candidate.intervalDays, provenanceTier: candidate.provenanceTier, rightsDependent: candidate.rightsDependent, sourceDependenciesJson: JSON.stringify(candidate.sourceDependencies), sourceCanonicalUrls: sourceUrls, sourceAuthorityPins, revision: nextRevision, updatedAt: nowMs }
      const drillStateId = existing
        ? (await ctx.db.patch(existing._id, fields), existing._id)
        : await ctx.db.insert('learnM4MaintenanceDrillStates', { ...fields, userId, learningVoidId: scope.learningVoid._id, blueprintRevisionId: scope.blueprintRevision._id, objectiveId: scope.objective._id, storageVersion: LEARN_M4_MULTIMODAL_STORAGE_VERSION, contractVersion: LEARN_M4_MULTIMODAL_CONTRACT_VERSION, cardId: candidate.cardId, awardsMastery: false, createdAt: nowMs })
      return { ok: true as const, enabled: true as const, artifactKind: 'maintenance_drill_card' as const, artifactKey: candidate.cardId, drillStateId, revision: nextRevision, awardsMastery: false as const, projected: projectPublicMaintenanceDrillCard({ ...candidate, masteryRung: ladder.masteryRung, evidenceAvailability: 'available' }, { nowMs, withdrawnCanonicalUrls: voidWithdrawnUrls }) }
    }

    const storedKind: StoredArtifactKind = args.artifactKind
    const parsed = validateStoredArtifactPayload(storedKind, rawPayload)
    const scope = await resolveOwnedStudioScopeInTx(ctx, userId, args.learningVoidId, args.blueprintRevisionId, args.objectiveId)
    if (!scope) throw new LearnAccessError('Multimodal Studio resource access denied')
    const storedGuards = await loadMultimodalStoredStandard20GuardsInTx(ctx, userId, scope.learningVoid._id, scope.blueprintRevision._id)
    assertMultimodalPayloadCleanAgainstStoredAssessments([rawPayload, conceptLabel ?? '', explanation ?? '', parsed.projected], storedKind, storedGuards)

    const { liveAuthorityByUrl, voidWithdrawnUrls } = await collectVoidWithdrawalContextInTx(ctx, userId, scope.learningVoid, parsed.sourceUrls)
    if (voidWithdrawnUrls.size > 0) return failReason('source_withdrawn_suppressed')
    if (scope.objective) {
      const objLadder = await inspectObjectiveLadderWithdrawalInTx(
        ctx,
        userId,
        scope.learningVoid,
        scope.blueprintRevision._id,
        scope.objective._id,
      )
      if (
        objLadder.withdrawn
        || objLadder.overflow
        || objLadder.duplicateLadder
        || objLadder.scopeMismatch
      ) {
        return failReason('source_withdrawn_suppressed')
      }
    }
    const sourceAuthorityPins = buildSourceAuthorityPinsFromLive(parsed.sourceUrls, liveAuthorityByUrl)

    const existing = await findArtifactByKeyInTx(ctx, userId, scope.learningVoid._id, storedKind, parsed.artifactKey)
    if (!existing && await isVoidAtCapInTx(ctx, 'learnM4MultimodalArtifacts', userId, scope.learningVoid._id, M4_MULTIMODAL_BOUNDED_LIMITS.maxArtifactsPerVoid)) return failReason('void_artifact_cap_exceeded')

    const ownerRow = await resolveOwnerUserRowInTx(ctx, userId)
    const nowMs = Date.now()
    let quotaPeriodKey: string | undefined
    let audioQuota: AudioMilestoneQuotaResult | undefined
    if (storedKind === 'audio_milestone_lecture') {
      const evaluated = await evaluateOwnerAudioQuotaInTx(ctx, userId, ownerRow, parsed.targetDurationMinutes!, nowMs, existing?._id)
      if (!evaluated.audioQuota.allowed) return { ok: false as const, enabled: true as const, reason: evaluated.audioQuota.reason, audioQuota: evaluated.audioQuota }
      quotaPeriodKey = evaluated.quotaPeriodKey
      audioQuota = evaluated.audioQuota
    }

    await markOwnerHasLearnM4MultimodalRecords(ctx, userId)
    const nextRevision = (existing?.revision ?? 0) + 1
    const fields = { blueprintRevisionId: scope.blueprintRevision._id, objectiveId: scope.objective?._id, conceptIds: [...parsed.conceptIds], provenanceTier: parsed.provenanceTier, rightsDependent: parsed.rightsDependent, sourceCanonicalUrls: parsed.sourceUrls, sourceAuthorityPins, targetDurationMinutes: parsed.targetDurationMinutes, quotaPeriodKey, payloadJson: parsed.canonicalPayloadJson, revision: nextRevision, updatedAt: nowMs }
    const artifactId = existing
      ? (await ctx.db.patch(existing._id, fields), existing._id)
      : await ctx.db.insert('learnM4MultimodalArtifacts', { ...fields, userId, learningVoidId: scope.learningVoid._id, storageVersion: LEARN_M4_MULTIMODAL_STORAGE_VERSION, contractVersion: LEARN_M4_MULTIMODAL_CONTRACT_VERSION, artifactKind: storedKind, artifactKey: parsed.artifactKey, awardsMastery: false, createdAt: nowMs })
    return { ok: true as const, enabled: true as const, artifactKind: storedKind, artifactKey: parsed.artifactKey, artifactId, revision: nextRevision, awardsMastery: false as const, projected: parsed.projected, ...(audioQuota ? { audioQuota } : {}) }
  },
})

export const recordOralTeachBackFeedback = mutation({
  args: { learningVoidId: v.id('learningVoids'), blueprintRevisionId: v.optional(v.id('learnBlueprintRevisions')), payloadJson: v.string() },
  handler: async (ctx, args): Promise<RecordOralTeachBackFeedbackResult> => {
    if (!isLearnM4OralTeachBackEnabled()) return disabledResp()
    const userId = await requireLearnV2MutationAccess(ctx)
    const feedback = validateOralTeachBackFeedback(parsePayloadJsonPreDb(args.payloadJson, 'oral_teach_back_feedback'))
    const scope = await resolveOwnedStudioScopeInTx(ctx, userId, args.learningVoidId, args.blueprintRevisionId)
    if (!scope) throw new LearnAccessError('Multimodal Studio resource access denied')

    const parentPrompt = await findArtifactByKeyInTx(ctx, userId, scope.learningVoid._id, 'oral_teach_back_prompt', feedback.promptId)
    if (!parentPrompt) return failReason('prompt_not_found')
    if (parentPrompt.blueprintRevisionId !== scope.blueprintRevision._id || !parentPrompt.conceptIds.includes(feedback.conceptId)) {
      throw new LearnAccessError('Oral teach-back feedback does not match owning prompt scope')
    }

    const parentParsed = validateOralTeachBackPrompt(parsePayloadJsonPreDb(parentPrompt.payloadJson, 'Stored oral_teach_back_prompt'))
    const parentProjected = projectPublicOralTeachBackPrompt(parentParsed)
    const storedGuards = await loadMultimodalStoredStandard20GuardsInTx(ctx, userId, scope.learningVoid._id, scope.blueprintRevision._id)
    if (storedGuards.overflow || detectMultimodalStoredStandard20Echo([parentParsed, parentProjected], storedGuards).leaked) {
      return failReason('standard20_isolation_suppressed')
    }
    assertMultimodalPayloadCleanAgainstStoredAssessments([parentParsed, feedback], 'oral_teach_back_feedback', storedGuards)
    const feedbackUrls = normalizeUniqueUrls(feedback.sourceDependencies.map(dep => dep.canonicalUrl))
    const parentPromptUrls = normalizeUniqueUrls([
      ...parentPrompt.sourceCanonicalUrls,
      ...parentParsed.sourceDependencies.map(d => d.canonicalUrl),
      ...(parentPrompt.sourceAuthorityPins?.map(p => p.canonicalUrl) ?? []),
    ])
    const combinedUrls = normalizeUniqueUrls([...feedbackUrls, ...parentPromptUrls])
    const { liveAuthorityByUrl, voidWithdrawnUrls } = await collectVoidWithdrawalContextInTx(ctx, userId, scope.learningVoid, combinedUrls)
    const parentWithdrawn = evaluateRowWithdrawnUrls(parentPromptUrls, parentPrompt.sourceAuthorityPins, liveAuthorityByUrl, voidWithdrawnUrls)
    if (voidWithdrawnUrls.size > 0 || parentWithdrawn.size > 0) return failReason('source_withdrawn_suppressed')
    if (parentPrompt.objectiveId !== undefined) {
      const parentLadder = await inspectObjectiveLadderWithdrawalInTx(
        ctx,
        userId,
        scope.learningVoid,
        parentPrompt.blueprintRevisionId,
        parentPrompt.objectiveId,
      )
      if (
        parentLadder.withdrawn
        || parentLadder.overflow
        || parentLadder.duplicateLadder
        || parentLadder.scopeMismatch
      ) {
        return failReason('source_withdrawn_suppressed')
      }
    }
    const sourceAuthorityPins = buildSourceAuthorityPinsFromLive(combinedUrls, liveAuthorityByUrl)

    const existing = await findArtifactByKeyInTx(ctx, userId, scope.learningVoid._id, 'oral_teach_back_feedback', feedback.feedbackId)
    if (!existing && await isVoidAtCapInTx(ctx, 'learnM4MultimodalArtifacts', userId, scope.learningVoid._id, M4_MULTIMODAL_BOUNDED_LIMITS.maxArtifactsPerVoid)) return failReason('void_artifact_cap_exceeded')

    await markOwnerHasLearnM4MultimodalRecords(ctx, userId)
    const nowMs = Date.now()
    const nextRevision = (existing?.revision ?? 0) + 1
    const fields = { blueprintRevisionId: scope.blueprintRevision._id, promptId: feedback.promptId, conceptIds: [feedback.conceptId], provenanceTier: feedback.provenanceTier, rightsDependent: feedback.rightsDependent || parentPrompt.rightsDependent || parentParsed.rightsDependent, sourceCanonicalUrls: combinedUrls, sourceAuthorityPins, payloadJson: JSON.stringify(feedback), revision: nextRevision, updatedAt: nowMs }
    const artifactId = existing
      ? (await ctx.db.patch(existing._id, fields), existing._id)
      : await ctx.db.insert('learnM4MultimodalArtifacts', { ...fields, userId, learningVoidId: scope.learningVoid._id, storageVersion: LEARN_M4_MULTIMODAL_STORAGE_VERSION, contractVersion: LEARN_M4_MULTIMODAL_CONTRACT_VERSION, artifactKind: 'oral_teach_back_feedback', artifactKey: feedback.feedbackId, awardsMastery: false, createdAt: nowMs })
    return { ok: true as const, enabled: true as const, artifactId, feedbackId: feedback.feedbackId, promptId: feedback.promptId, revision: nextRevision, awardsMastery: false as const, projected: projectPublicOralTeachBackFeedback(feedback, voidWithdrawnUrls) }
  },
})

export const recordMaintenanceDrillRating = mutation({
  args: { learningVoidId: v.id('learningVoids'), blueprintRevisionId: v.id('learnBlueprintRevisions'), objectiveId: v.id('learnObjectives'), cardId: v.string(), quality: v.number() },
  handler: async (ctx, args): Promise<RecordMaintenanceDrillRatingResult> => {
    if (!isLearnM4MaintenanceDrillsEnabled()) return disabledResp()
    const userId = await requireLearnV2MutationAccess(ctx)
    if (typeof args.cardId !== 'string' || !STABLE_ID_RE.test(args.cardId) || !isSafeMicroLabText(args.cardId)) throw new LearnInputValidationError('cardId must match stable identifier format')
    if (typeof args.quality !== 'number' || !Number.isSafeInteger(args.quality) || args.quality < MAINTENANCE_DRILL_LIMITS.minSm2Quality || args.quality > MAINTENANCE_DRILL_LIMITS.maxSm2Quality) throw new LearnInputValidationError('quality must be an integer between 0 and 5')

    const scope = await resolveOwnedStudioScopeInTx(ctx, userId, args.learningVoidId, args.blueprintRevisionId, args.objectiveId)
    if (!scope || !scope.objective) throw new LearnAccessError('Multimodal Studio resource access denied')

    const drillRow = await findDrillByKeyInTx(ctx, userId, scope.blueprintRevision._id, scope.objective._id, args.cardId)
    if (!drillRow || drillRow.learningVoidId !== scope.learningVoid._id) return failReason('drill_card_not_found')

    const ladder = await resolveLiveObjectiveMasteryEligibilityInTx(ctx, userId, scope.learningVoid, scope.blueprintRevision._id, scope.objective._id)
    if (ladder.isWithdrawn) return failReason('source_withdrawn_suppressed')
    if (!ladder.eligible) return { ok: false as const, enabled: true as const, reason: 'ineligible_mastery_rung' as const, masteryRung: ladder.masteryRung }

    const sourceDeps = parseStoredSourceDependencies(drillRow.sourceDependenciesJson)
    const drillUrls = normalizeUniqueUrls([
      ...drillRow.sourceCanonicalUrls,
      ...sourceDeps.map(d => d.canonicalUrl),
      ...(drillRow.sourceAuthorityPins?.map(p => p.canonicalUrl) ?? []),
    ])
    const { liveAuthorityByUrl, voidWithdrawnUrls } = await collectVoidWithdrawalContextInTx(ctx, userId, scope.learningVoid, drillUrls)
    const rowWithdrawn = evaluateRowWithdrawnUrls(drillUrls, drillRow.sourceAuthorityPins, liveAuthorityByUrl, voidWithdrawnUrls)
    if (rowWithdrawn.size > 0 || countWithdrawnSourceDependencies(sourceDeps, rowWithdrawn) > 0) return failReason('source_withdrawn_suppressed')

    const storedGuards = await loadMultimodalStoredStandard20GuardsInTx(ctx, userId, scope.learningVoid._id, scope.blueprintRevision._id)
    const effectiveConceptLabel = drillRow.conceptLabel ?? formatMultimodalConceptIdentifier(drillRow.conceptId)
    if (storedGuards.overflow || detectMultimodalStoredStandard20Echo([effectiveConceptLabel, drillRow.prompt, drillRow.explanation ?? '', drillRow], storedGuards).leaked) {
      return failReason('standard20_isolation_suppressed')
    }

    const nowMs = Date.now()
    const sm2Result = computeMaintenanceDrillNextReview({ quality: args.quality, repetitions: drillRow.repetitions, intervalDays: drillRow.intervalDays, easeFactor: drillRow.easeFactor, reviewedAtMs: nowMs, masteryRung: ladder.masteryRung })
    await markOwnerHasLearnM4MultimodalRecords(ctx, userId)
    const nextRevision = drillRow.revision + 1
    // Strictly patch SM-2 maintenance state only — ZERO writes to masteryRecords / learnMasteryLadderRecords / masteryAttempts.
    await ctx.db.patch(drillRow._id, { dueAtMs: sm2Result.nextDueAtMs, stabilityDays: sm2Result.stabilityDays, easeFactor: sm2Result.easeFactor, repetitions: sm2Result.repetitions, intervalDays: sm2Result.intervalDays, lastQuality: sm2Result.quality, lastReviewedAtMs: nowMs, revision: nextRevision, updatedAt: nowMs })
    const projectedCard: PublicMaintenanceDrillCard = projectPublicMaintenanceDrillCard(toDrillCandidate(drillRow, ladder, sourceDeps, { dueAtMs: sm2Result.nextDueAtMs, stabilityDays: sm2Result.stabilityDays, easeFactor: sm2Result.easeFactor, repetitions: sm2Result.repetitions, intervalDays: sm2Result.intervalDays }), { nowMs, withdrawnCanonicalUrls: rowWithdrawn })
    return { ok: true as const, enabled: true as const, drillStateId: drillRow._id, cardId: drillRow.cardId, revision: nextRevision, awardsMastery: false as const, sm2Result, projectedCard }
  },
})

export const upsertConceptLabCacheEntry = mutation({
  args: { learningVoidId: v.id('learningVoids'), blueprintRevisionId: v.optional(v.id('learnBlueprintRevisions')), payloadJson: v.string() },
  handler: async (ctx, args): Promise<UpsertConceptLabCacheEntryResult> => {
    if (!isLearnM4ConceptLabCacheEnabled()) return disabledResp()
    const userId = await requireLearnV2MutationAccess(ctx)
    const entry = validateConceptMicroLabCacheEntry(parsePayloadJsonPreDb(args.payloadJson, 'concept_lab_cache'))
    const canonicalKey = buildConceptMicroLabCacheKey({ conceptSlug: entry.conceptSlug, engineKind: entry.engineKind, schemaVersion: entry.schemaVersion, sourceDigest: entry.sourceDigest })
    if (entry.cacheKey !== canonicalKey) throw new LearnInputValidationError('Concept micro-lab cacheKey mismatch')

    const scope = await resolveOwnedStudioScopeInTx(ctx, userId, args.learningVoidId, args.blueprintRevisionId)
    if (!scope) throw new LearnAccessError('Multimodal Studio resource access denied')
    const storedGuards = await loadMultimodalStoredStandard20GuardsInTx(ctx, userId, scope.learningVoid._id, scope.blueprintRevision._id)
    assertMultimodalPayloadCleanAgainstStoredAssessments(entry, 'concept_lab_cache', storedGuards)

    const sourceUrls = normalizeUniqueUrls(entry.template.sourceDependencies.map(dep => dep.canonicalUrl))
    const { liveAuthorityByUrl, voidWithdrawnUrls } = await collectVoidWithdrawalContextInTx(ctx, userId, scope.learningVoid, sourceUrls)
    if (voidWithdrawnUrls.size > 0 || countWithdrawnSourceDependencies(entry.template.sourceDependencies, voidWithdrawnUrls) > 0) return failReason('source_withdrawn_suppressed')
    const sourceAuthorityPins = buildSourceAuthorityPinsFromLive(sourceUrls, liveAuthorityByUrl)

    const existing = singleOrThrow(await ctx.db.query('learnM4ConceptLabCache').withIndex('by_userId_and_learningVoidId_and_cacheKey', q => q.eq('userId', userId).eq('learningVoidId', scope.learningVoid._id).eq('cacheKey', canonicalKey)).take(2), 'concept micro-lab cache')
    if (!existing && await isVoidAtCapInTx(ctx, 'learnM4ConceptLabCache', userId, scope.learningVoid._id, M4_MULTIMODAL_BOUNDED_LIMITS.maxConceptLabCachePerVoid)) return failReason('void_cache_cap_exceeded')

    await markOwnerHasLearnM4MultimodalRecords(ctx, userId)
    const nowMs = Date.now()
    const nextRevision = (existing?.revision ?? 0) + 1
    const fields = { blueprintRevisionId: scope.blueprintRevision._id, conceptSlug: entry.conceptSlug, engineKind: entry.engineKind, schemaVersion: entry.schemaVersion, sourceDigest: entry.sourceDigest, verifiedTrackSlug: entry.verifiedTrackSlug, provenanceTier: entry.template.provenanceTier, rightsDependent: entry.template.rightsDependent, sourceCanonicalUrls: sourceUrls, sourceAuthorityPins, payloadJson: JSON.stringify(entry), cachedAtMs: entry.cachedAtMs, revision: nextRevision, updatedAt: nowMs }
    const cacheEntryId = existing
      ? (await ctx.db.patch(existing._id, fields), existing._id)
      : await ctx.db.insert('learnM4ConceptLabCache', { ...fields, userId, learningVoidId: scope.learningVoid._id, storageVersion: LEARN_M4_MULTIMODAL_STORAGE_VERSION, contractVersion: LEARN_M4_MULTIMODAL_CONTRACT_VERSION, cacheKey: canonicalKey, awardsMastery: false, createdAt: nowMs })
    return { ok: true as const, enabled: true as const, cacheEntryId, cacheKey: canonicalKey, revision: nextRevision, awardsMastery: false as const, projected: projectCachedConceptMicroLab(entry, voidWithdrawnUrls) }
  },
})

export async function drainLearnM4MultimodalForAccountDeletion(ctx: MutationCtx, userId: string, batchSize: number = LEARN_M4_MULTIMODAL_CLEANUP_BATCH_SIZE): Promise<number> {
  const limit = Math.max(1, Math.min(M4_MULTIMODAL_BOUNDED_LIMITS.maxCleanupBatchSize, Math.floor(batchSize)))
  let deleted = 0
  for (const table of LEARN_M4_MULTIMODAL_OWNER_COLLECTIONS) {
    const remaining = limit - deleted
    if (remaining <= 0) break
    const rows = await ctx.db.query(table).withIndex('by_userId', q => q.eq('userId', userId)).take(remaining)
    for (const row of rows) { await ctx.db.delete(row._id); deleted += 1; if (deleted >= limit) return deleted }
  }
  return deleted
}

export async function isMultimodalRowSourceWithdrawnForExportInTx(
  ctx: QueryCtx,
  userId: string,
  collection: LearnM4MultimodalOwnerCollection,
  row: Doc<'learnM4MultimodalArtifacts'> | Doc<'learnM4MaintenanceDrillStates'> | Doc<'learnM4ConceptLabCache'>,
): Promise<boolean> {
  const learningVoid = await ctx.db.get(row.learningVoidId)
  if (!learningVoid || learningVoid.userId !== userId || hasStoredPilotScope(learningVoid)) return true

  let declaredUrls: string[]
  if (collection === 'learnM4MaintenanceDrillStates') {
    const drillRow = row as Doc<'learnM4MaintenanceDrillStates'>
    try {
      declaredUrls = parseStoredSourceDependencies(drillRow.sourceDependenciesJson).map(dep => dep.canonicalUrl)
    }
    catch {
      return true
    }
  }
  else {
    const payloadRow = row as Doc<'learnM4MultimodalArtifacts'> | Doc<'learnM4ConceptLabCache'>
    try {
      const parsed: unknown = JSON.parse(payloadRow.payloadJson)
      declaredUrls = extractDeclaredUrls(parsed)
    }
    catch {
      return true
    }
  }

  const rowUrls = normalizeUniqueUrls([...row.sourceCanonicalUrls, ...declaredUrls])
  const allUrls = normalizeUniqueUrls([
    ...rowUrls,
    ...(row.sourceAuthorityPins?.map(p => p.canonicalUrl) ?? []),
  ])
  if (allUrls.length === 0) {
    if (row.rightsDependent) return true
  }
  else {
    const { liveAuthorityByUrl, voidWithdrawnUrls } = await collectVoidWithdrawalContextInTx(ctx, userId, learningVoid, allUrls)
    if (evaluateRowWithdrawnUrls(rowUrls, row.sourceAuthorityPins, liveAuthorityByUrl, voidWithdrawnUrls).size > 0) {
      return true
    }
  }

  const checkCache = createLiveWithdrawalCheckCache()
  if (collection === 'learnM4MaintenanceDrillStates') {
    const drillRow = row as Doc<'learnM4MaintenanceDrillStates'>
    const ladderCheck = await inspectObjectiveLadderWithdrawalInTx(
      ctx,
      userId,
      learningVoid,
      drillRow.blueprintRevisionId,
      drillRow.objectiveId,
      { checkCache },
    )
    if (
      ladderCheck.withdrawn
      || ladderCheck.overflow
      || ladderCheck.duplicateLadder
      || ladderCheck.scopeMismatch
    ) {
      return true
    }
    return false
  }

  if (collection === 'learnM4MultimodalArtifacts') {
    const artifact = row as Doc<'learnM4MultimodalArtifacts'>
    if (artifact.objectiveId !== undefined) {
      const ladderCheck = await inspectObjectiveLadderWithdrawalInTx(
        ctx,
        userId,
        learningVoid,
        artifact.blueprintRevisionId,
        artifact.objectiveId,
        { checkCache },
      )
      if (
        ladderCheck.withdrawn
        || ladderCheck.overflow
        || ladderCheck.duplicateLadder
        || ladderCheck.scopeMismatch
      ) {
        return true
      }
    }
    if (artifact.artifactKind === 'oral_teach_back_feedback' && artifact.promptId !== undefined) {
      let parentPrompt: Doc<'learnM4MultimodalArtifacts'> | null
      try {
        parentPrompt = await findArtifactByKeyInTx(ctx, userId, learningVoid._id, 'oral_teach_back_prompt', artifact.promptId)
      }
      catch {
        return true
      }
      if (!parentPrompt || parentPrompt.blueprintRevisionId !== artifact.blueprintRevisionId) return true
      let parentDeclared: string[]
      try {
        parentDeclared = extractDeclaredUrls(JSON.parse(parentPrompt.payloadJson))
      }
      catch {
        return true
      }
      const parentUrls = normalizeUniqueUrls([...parentPrompt.sourceCanonicalUrls, ...parentDeclared])
      const parentAllUrls = normalizeUniqueUrls([
        ...parentUrls,
        ...(parentPrompt.sourceAuthorityPins?.map(p => p.canonicalUrl) ?? []),
      ])
      if (parentAllUrls.length === 0) {
        if (parentPrompt.rightsDependent) return true
      }
      else {
        const { liveAuthorityByUrl, voidWithdrawnUrls } = await collectVoidWithdrawalContextInTx(ctx, userId, learningVoid, parentAllUrls)
        if (evaluateRowWithdrawnUrls(parentUrls, parentPrompt.sourceAuthorityPins, liveAuthorityByUrl, voidWithdrawnUrls).size > 0) {
          return true
        }
      }
      if (parentPrompt.objectiveId !== undefined) {
        const parentLadder = await inspectObjectiveLadderWithdrawalInTx(
          ctx,
          userId,
          learningVoid,
          parentPrompt.blueprintRevisionId,
          parentPrompt.objectiveId,
          { checkCache },
        )
        if (
          parentLadder.withdrawn
          || parentLadder.overflow
          || parentLadder.duplicateLadder
          || parentLadder.scopeMismatch
        ) {
          return true
        }
      }
    }
  }

  return false
}

export function projectLearnM4MultimodalRowForOwnerExport(
  collection: LearnM4MultimodalOwnerCollection,
  row: Doc<'learnM4MultimodalArtifacts'> | Doc<'learnM4MaintenanceDrillStates'> | Doc<'learnM4ConceptLabCache'>,
  opts: ExportOpts,
) {
  const base = {
    _id: row._id, _creationTime: row._creationTime, learningVoidId: row.learningVoidId, blueprintRevisionId: row.blueprintRevisionId,
    contractVersion: row.contractVersion, provenanceTier: row.provenanceTier, rightsDependent: row.rightsDependent, awardsMastery: false as const,
    availability: opts.sourceWithdrawn ? ('source_withdrawn_suppressed' as const) : ('available' as const),
    ...(opts.openAssessmentActive ? { contentRedactedForAssessment: true as const } : {}),
    revision: row.revision, createdAt: row.createdAt, updatedAt: row.updatedAt,
  }
  if (collection === 'learnM4MultimodalArtifacts') {
    const r = row as Doc<'learnM4MultimodalArtifacts'>
    return { ...base, artifactKind: r.artifactKind, artifactKey: r.artifactKey, ...(r.objectiveId !== undefined ? { objectiveId: r.objectiveId } : {}), ...(r.promptId !== undefined ? { promptId: r.promptId } : {}), ...(r.targetDurationMinutes !== undefined ? { targetDurationMinutes: r.targetDurationMinutes } : {}) }
  }
  if (collection === 'learnM4MaintenanceDrillStates') {
    const r = row as Doc<'learnM4MaintenanceDrillStates'>
    return { ...base, objectiveId: r.objectiveId, cardId: r.cardId, conceptId: r.conceptId, estimatedSeconds: r.estimatedSeconds, dueAtMs: r.dueAtMs, stabilityDays: r.stabilityDays, easeFactor: r.easeFactor, repetitions: r.repetitions, intervalDays: r.intervalDays, ...(r.lastQuality !== undefined ? { lastQuality: r.lastQuality } : {}), ...(r.lastReviewedAtMs !== undefined ? { lastReviewedAtMs: r.lastReviewedAtMs } : {}) }
  }
  const r = row as Doc<'learnM4ConceptLabCache'>
  return { ...base, cacheKey: r.cacheKey, conceptSlug: r.conceptSlug, engineKind: r.engineKind, schemaVersion: r.schemaVersion, sourceDigest: r.sourceDigest, cachedAtMs: r.cachedAtMs, ...(r.verifiedTrackSlug !== undefined ? { verifiedTrackSlug: r.verifiedTrackSlug } : {}) }
}
