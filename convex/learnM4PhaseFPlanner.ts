import { v } from 'convex/values'
import type { Doc, Id } from './_generated/dataModel'
import { mutation, query, type MutationCtx, type QueryCtx } from './lib/pilotSpaceFunctions'
import { hasAccountDeletionTombstone } from './lib/accountDeletionTombstone'
import { getLiveFolder } from './lib/folderAncestry'
import { isDownstreamPublicSourceWithdrawn } from './lib/learnPhaseGDownstreamAuthority'
import { readAuthority, readRepresentationAuthority } from './lib/learnPhaseGSourceAuthority'
import { privacyDigest } from './lib/learnPrivacyDigest'
import { requireLearnV2MutationAccess, requireLearnV2QueryAccess } from './lib/learnV2Access'
import { withLearnReadBudget } from './lib/learnV2AuthorityReads'
import { hasStoredPilotScope } from './lib/learnV2PilotBoundary'
import { LEARN_M4_PHASE_F_OWNER_COLLECTIONS, type LearnM4PhaseFOwnerCollection } from './lib/learnV2PersonalExportCollections'
import { LearnAccessError } from './learnM2DailyLoop'
import {
  LEARN_M4_PHASE_F_EXPERIMENT_ANALYSIS_VERSION, LEARN_M4_PHASE_F_PLANNER_POLICY_VERSION, PHASE_F_PLANNER_LIMITS,
  assertPhaseFPlannerStandard20Clean, assignMilestoneSequencingArm, computePhaseFPlannerSnapshotDigest,
  derivePhaseFNextMove, evaluatePhaseFDecisionAtPointOfUse, isPhaseFMilestoneSequencingExperimentEnabled,
  isPhaseFNextMovePlannerEnabled, isValidPhaseFSourceHttpsUrl, linkGraphSuccessorAssignment, normalizePhaseFCanonicalUrl,
  phaseFMilestoneAssignmentSchema, phaseFPlannedMoveDecisionSchema, phaseFPlannerSnapshotSchema,
  replayPhaseFNextMoveDecision, serializeCanonicalPhaseFJson, validatePhaseFDeliveredExposure,
  type PhaseFDeliveredExposure, type PhaseFMilestoneAssignment, type PhaseFNextMove, type PhaseFPlannedMoveDecision,
  type PhaseFPlannerSnapshot, type PhaseFPointOfUseResult, type PhaseFReplayResult, type PhaseFSourceDependency, type PhaseFWorkState,
} from '../shared/learn-m4-phase-f-planner'
import { LearnInputValidationError } from '../shared/learn-v2-errors'

type ReadCtx = QueryCtx | MutationCtx
type ExportOpts = { readonly openAssessmentActive: boolean, readonly sourceWithdrawn: boolean }
export interface PhaseFSourceAuthorityPin { readonly canonicalUrl: string, readonly pathRightsRevision: number | null, readonly representationRightsRevision: number | null }
interface LiveCanonicalUrlAuthority { readonly canonicalUrl: string, readonly pathRightsRevision: number, readonly representationRightsRevision: number, readonly denied: boolean }

export const M4_PHASE_F_BOUNDED_LIMITS = Object.freeze({
  maxDecisionsPerVoid: 48, maxAssignmentsPerVoid: 32, maxExposuresPerVoid: 64, maxAncestorDepth: 8,
  maxSourceIdentitiesPerVoid: 128, maxSnapshotsPerIdentity: 8, maxPayloadJsonBytes: 64_000, maxCleanupBatchSize: 32,
} as const)

const STABLE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u
const HEX_DIGEST_RE = /^[0-9a-f]{16,128}$/u
const SHA256_HEX_RE = /^[0-9a-f]{64}$/u
const PROHIBITED_CONTROL_RE = /[\p{Cc}\p{Cf}]/u
const nextMoveDisabledResp = () => ({ ok: false as const, enabled: false as const, policyVersion: LEARN_M4_PHASE_F_PLANNER_POLICY_VERSION, reason: 'phase_f_next_move_planner_disabled' as const })
const sequencingDisabledResp = () => ({ ok: false as const, enabled: false as const, analysisVersion: LEARN_M4_PHASE_F_EXPERIMENT_ANALYSIS_VERSION, reason: 'phase_f_milestone_sequencing_disabled' as const })
const failReason = <R extends string>(reason: R) => ({ ok: false as const, enabled: true as const, reason, awardsMastery: false as const })
const cmpUpdatedKey = (a: { updatedAt: number }, b: { updatedAt: number }, ka: string, kb: string) => (b.updatedAt - a.updatedAt) || (ka < kb ? -1 : ka > kb ? 1 : 0)
const nextMoveValidator = v.union(v.literal('guided_explanation'), v.literal('worked_example'), v.literal('interactive_microlab'), v.literal('independent_practice'), v.literal('spaced_retrieval_check'), v.literal('remediation_targeted'), v.literal('held_out_transfer_check'))
const singleOrThrow = <T>(rows: readonly T[], label: string): T | null => { if (rows.length > 1) throw new LearnAccessError(`Duplicate ${label} records detected`); return rows[0] ?? null }
const assertSafeHexDigest = (value: string, label: string, exactSha256 = false): string => { if (typeof value !== 'string' || !(exactSha256 ? SHA256_HEX_RE : HEX_DIGEST_RE).test(value)) throw new LearnInputValidationError(`${label} must be a lowercase hexadecimal digest`); return value }
const assertSafeStableId = (value: string, label: string): string => {
  if (typeof value !== 'string' || !STABLE_ID_RE.test(value) || PROHIBITED_CONTROL_RE.test(value)) throw new LearnInputValidationError(`${label} must match bounded stable identifier format`)
  assertPhaseFPlannerStandard20Clean(value, label)
  return value
}
const parseJsonPreDb = (rawJson: string, label: string): unknown => {
  if (typeof rawJson !== 'string' || rawJson.length === 0 || rawJson.length > M4_PHASE_F_BOUNDED_LIMITS.maxPayloadJsonBytes) throw new LearnInputValidationError(`${label} JSON must be a non-empty string within size bounds`)
  let parsed: unknown
  try { parsed = JSON.parse(rawJson) }
  catch { throw new LearnInputValidationError(`${label} JSON is malformed`) }
  assertPhaseFPlannerStandard20Clean(parsed, label)
  return parsed
}
const normalizeUniqueUrls = (urls: readonly (string | null | undefined)[]): string[] => {
  const seen = new Set<string>(); const out: string[] = []
  for (const raw of urls) {
    if (typeof raw !== 'string' || !raw.trim()) continue
    const normalized = normalizePhaseFCanonicalUrl(raw.trim()); const key = normalized.toLowerCase()
    if (!seen.has(key)) { seen.add(key); out.push(normalized) }
  }
  return out
}
const validateInputSourceUrls = (urls: readonly string[] | undefined): string[] => {
  if (!urls || urls.length === 0) return []
  if (urls.length > PHASE_F_PLANNER_LIMITS.maxSourceDependencies) throw new LearnInputValidationError('sourceCanonicalUrls exceeds bounded limit')
  for (const url of urls) if (!isValidPhaseFSourceHttpsUrl(url)) throw new LearnInputValidationError('sourceCanonicalUrls contains an invalid public HTTPS URL')
  return normalizeUniqueUrls(urls)
}
const normalizeUrlForMatching = (rawUrl: string) => {
  const trimmed = rawUrl.trim()
  try {
    const parsed = new URL(trimmed)
    const queryless = `${parsed.protocol.toLowerCase()}//${parsed.host.toLowerCase()}${parsed.pathname.replace(/\/+$/u, '') || '/'}`
    if (!parsed.search) return { sorted: queryless, queryless, hasQuery: false }
    const params = new URLSearchParams(parsed.searchParams); params.sort(); const qs = params.toString()
    return { sorted: qs ? `${queryless}?${qs}` : queryless, queryless, hasQuery: qs.length > 0 }
  }
  catch { return { sorted: trimmed.toLowerCase(), queryless: null as string | null, hasQuery: false } }
}
const buildWithdrawnUrlMatcher = (withdrawnUrls: Iterable<string>) => {
  const exact = new Set<string>(); const queryless = new Set<string>()
  for (const raw of withdrawnUrls) {
    const t = raw.trim(); if (!t) continue
    const m = normalizeUrlForMatching(t)
    exact.add(normalizePhaseFCanonicalUrl(t).toLowerCase()); exact.add(m.sorted.toLowerCase()); exact.add(t.toLowerCase())
    if (!m.hasQuery && m.queryless) queryless.add(m.queryless.toLowerCase())
  }
  return (candidate: string): boolean => {
    const t = candidate.trim(); if (!t) return false
    const m = normalizeUrlForMatching(t)
    return exact.has(normalizePhaseFCanonicalUrl(t).toLowerCase()) || exact.has(m.sorted.toLowerCase()) || exact.has(t.toLowerCase()) || (m.queryless !== null && queryless.has(m.queryless.toLowerCase()))
  }
}

const toContractStableId = (rawConvexId: string) => assertSafeStableId(String(rawConvexId).replace(/;/gu, ':'), 'contract identifier')
const deriveOpaqueLearnerKey = async (userId: string) => `lrn_${(await privacyDigest(['phase-f-learner-key:v1', userId])).slice(7, 39)}`
const rowPinUrls = (row: { sourceCanonicalUrls: readonly string[], sourceAuthorityPins?: readonly PhaseFSourceAuthorityPin[] }, extra: readonly string[] = []) =>
  normalizeUniqueUrls([...row.sourceCanonicalUrls, ...extra, ...(row.sourceAuthorityPins?.map(p => p.canonicalUrl) ?? [])])
const isVoidAtCapInTx = async (ctx: ReadCtx, table: LearnM4PhaseFOwnerCollection, userId: string, learningVoidId: Id<'learningVoids'>, cap: number) =>
  (await ctx.db.query(table).withIndex('by_userId_and_learningVoidId_and_blueprintRevisionId', q => q.eq('userId', userId).eq('learningVoidId', learningVoidId)).take(cap + 1)).length >= cap
const findDecisionByKeyInTx = async (ctx: ReadCtx, userId: string, learningVoidId: Id<'learningVoids'>, decisionKey: string) =>
  singleOrThrow(await ctx.db.query('learnM4PhaseFNextMoveDecisions').withIndex('by_userId_and_learningVoidId_and_decisionKey', q => q.eq('userId', userId).eq('learningVoidId', learningVoidId).eq('decisionKey', decisionKey)).take(2), 'Phase F next-move decision')
const findDecisionByIdemInTx = async (ctx: ReadCtx, userId: string, learningVoidId: Id<'learningVoids'>, idempotencyKey: string) =>
  singleOrThrow(await ctx.db.query('learnM4PhaseFNextMoveDecisions').withIndex('by_userId_and_learningVoidId_and_idempotencyKey', q => q.eq('userId', userId).eq('learningVoidId', learningVoidId).eq('idempotencyKey', idempotencyKey)).take(2), 'Phase F next-move decision')
const findAssignmentByRevInTx = async (ctx: ReadCtx, userId: string, milestoneRevisionId: string, analysisVersion: string) =>
  singleOrThrow(await ctx.db.query('learnM4PhaseFMilestoneAssignments').withIndex('by_userId_and_milestoneRevisionId_and_analysisVersion', q => q.eq('userId', userId).eq('milestoneRevisionId', milestoneRevisionId).eq('analysisVersion', analysisVersion)).take(2), 'Phase F milestone assignment')
const findAssignmentByKeyInTx = async (ctx: ReadCtx, userId: string, learningVoidId: Id<'learningVoids'>, assignmentKey: string) =>
  singleOrThrow(await ctx.db.query('learnM4PhaseFMilestoneAssignments').withIndex('by_userId_and_learningVoidId_and_assignmentKey', q => q.eq('userId', userId).eq('learningVoidId', learningVoidId).eq('assignmentKey', assignmentKey)).take(2), 'Phase F milestone assignment')
const findExposureByKeyInTx = async (ctx: ReadCtx, userId: string, learningVoidId: Id<'learningVoids'>, exposureKey: string) =>
  singleOrThrow(await ctx.db.query('learnM4PhaseFDeliveredExposures').withIndex('by_userId_and_learningVoidId_and_exposureKey', q => q.eq('userId', userId).eq('learningVoidId', learningVoidId).eq('exposureKey', exposureKey)).take(2), 'Phase F delivered exposure')

async function resolveOwnerUserRowInTx(ctx: ReadCtx, userId: string): Promise<Doc<'users'>> {
  const ownerRow = singleOrThrow(await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', userId)).take(2), 'user authority')
  if (!ownerRow) throw new LearnAccessError('Owner user record is required for Phase F Planner access')
  if (await hasAccountDeletionTombstone(ctx, ownerRow.tokenIdentifier)) throw new LearnAccessError('Account deletion is active or completed')
  return ownerRow
}
export async function markOwnerHasLearnM4PhaseFRecords(ctx: MutationCtx, userId: string): Promise<Doc<'users'>> {
  const ownerRow = await resolveOwnerUserRowInTx(ctx, userId)
  if (ownerRow.hasLearnM4PhaseFRecords !== true) await ctx.db.patch(ownerRow._id, { hasLearnM4PhaseFRecords: true })
  return ownerRow
}
async function resolveOwnedPhaseFScopeInTx(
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
async function requireOwnedScopeInTx(
  ctx: ReadCtx, userId: string, learningVoidId: Id<'learningVoids'>,
  blueprintRevisionId?: Id<'learnBlueprintRevisions'>, objectiveId?: Id<'learnObjectives'>,
) {
  await resolveOwnerUserRowInTx(ctx, userId)
  const scope = await resolveOwnedPhaseFScopeInTx(ctx, userId, learningVoidId, blueprintRevisionId, objectiveId)
  if (!scope || (objectiveId !== undefined && !scope.objective)) throw new LearnAccessError('Phase F Planner resource access denied')
  return scope
}

async function readLiveCanonicalAuthorityMapInTx(ctx: ReadCtx, urls: readonly string[]): Promise<Map<string, LiveCanonicalUrlAuthority>> {
  const liveMap = new Map<string, LiveCanonicalUrlAuthority>()
  for (const url of normalizeUniqueUrls(urls)) {
    const pathAuth = await readAuthority(ctx, url)
    const reprAuth = await readRepresentationAuthority(ctx, url, pathAuth?.cache ?? null)
    liveMap.set(url.toLowerCase(), !pathAuth || !reprAuth
      ? { canonicalUrl: url, pathRightsRevision: 0, representationRightsRevision: 0, denied: true }
      : { canonicalUrl: url, pathRightsRevision: pathAuth.revision, representationRightsRevision: reprAuth.revision, denied: pathAuth.denied || reprAuth.denied })
  }
  return liveMap
}
const isSnapWithdrawnStatus = (snap: Doc<'learnSourceSnapshots'>) => {
  const eff = snap.effectiveStatus ?? snap.status
  return snap.evidencePurgedAt !== undefined || snap.rightsStatus === 'prohibited' || snap.status === 'unavailable' || snap.status === 'rejected' || eff === 'unavailable' || eff === 'rejected'
}
async function collectVoidWithdrawalContextInTx(
  ctx: ReadCtx, userId: string, learningVoid: Pick<Doc<'learningVoids'>, '_id' | 'phaseGDownstreamAuditPending'>, candidateUrls: readonly string[],
): Promise<{ readonly liveAuthorityByUrl: Map<string, LiveCanonicalUrlAuthority>, readonly voidWithdrawnUrls: ReadonlySet<string> }> {
  const uniqueUrls = normalizeUniqueUrls(candidateUrls)
  const liveAuthorityByUrl = await readLiveCanonicalAuthorityMapInTx(ctx, uniqueUrls); const withdrawn = new Set<string>()
  if (uniqueUrls.length === 0) return { liveAuthorityByUrl, voidWithdrawnUrls: withdrawn }
  for (const url of uniqueUrls) if (!liveAuthorityByUrl.get(url.toLowerCase()) || liveAuthorityByUrl.get(url.toLowerCase())!.denied) withdrawn.add(url)
  const identities = await ctx.db.query('learnSourceIdentities').withIndex('by_userId_and_learningVoidId', q => q.eq('userId', userId).eq('learningVoidId', learningVoid._id)).take(M4_PHASE_F_BOUNDED_LIMITS.maxSourceIdentitiesPerVoid + 1)
  if (identities.length > M4_PHASE_F_BOUNDED_LIMITS.maxSourceIdentitiesPerVoid) { for (const u of uniqueUrls) withdrawn.add(u); return { liveAuthorityByUrl, voidWithdrawnUrls: withdrawn } }
  for (const identity of identities) {
    const idUrl = identity.canonicalUrl ?? identity.privateLocator ?? identity.publicLocator; if (!idUrl) continue
    const matched = uniqueUrls.filter(buildWithdrawnUrlMatcher([idUrl])); if (matched.length === 0) continue
    const markAll = () => { withdrawn.add(normalizePhaseFCanonicalUrl(idUrl)); for (const u of matched) withdrawn.add(u) }
    if (identity.tombstonedAt !== undefined) { markAll(); continue }
    const snapshots = await ctx.db.query('learnSourceSnapshots').withIndex('by_userId_and_sourceIdentityId_and_revision', q => q.eq('userId', userId).eq('sourceIdentityId', identity._id)).order('desc').take(M4_PHASE_F_BOUNDED_LIMITS.maxSnapshotsPerIdentity + 1)
    if (snapshots.length > M4_PHASE_F_BOUNDED_LIMITS.maxSnapshotsPerIdentity) { markAll(); continue }
    for (const snap of snapshots) if (isSnapWithdrawnStatus(snap) || await isDownstreamPublicSourceWithdrawn(ctx, snap, identity, { forceCanonicalCheck: true, learningVoid })) { markAll(); break }
  }
  return { liveAuthorityByUrl, voidWithdrawnUrls: withdrawn }
}
function evaluateRowWithdrawnUrls(
  rowUrls: readonly string[], sourceAuthorityPins: readonly PhaseFSourceAuthorityPin[] | undefined,
  liveAuthorityByUrl: ReadonlyMap<string, LiveCanonicalUrlAuthority>, voidWithdrawnUrls: ReadonlySet<string>,
): ReadonlySet<string> {
  const allUrls = normalizeUniqueUrls([...rowUrls, ...(sourceAuthorityPins?.map(p => p.canonicalUrl) ?? [])]); const rowWithdrawn = new Set<string>()
  if (allUrls.length === 0) return rowWithdrawn
  const isVoidWithdrawn = buildWithdrawnUrlMatcher(voidWithdrawnUrls); const pinsByKey = new Map<string, PhaseFSourceAuthorityPin>()
  for (const pin of sourceAuthorityPins ?? []) {
    const normalized = normalizePhaseFCanonicalUrl(pin.canonicalUrl); const key = normalized.toLowerCase()
    if (pinsByKey.has(key)) rowWithdrawn.add(normalized)
    else pinsByKey.set(key, pin)
  }
  for (const url of allUrls) {
    if (isVoidWithdrawn(url)) { rowWithdrawn.add(url); continue }
    const live = liveAuthorityByUrl.get(url.toLowerCase())
    if (!live || live.denied || sourceAuthorityPins === undefined) { rowWithdrawn.add(url); continue }
    const pin = pinsByKey.get(url.toLowerCase())
    if (!pin || pin.pathRightsRevision === null || pin.representationRightsRevision === null || live.pathRightsRevision !== pin.pathRightsRevision || live.representationRightsRevision !== pin.representationRightsRevision) rowWithdrawn.add(url)
  }
  return rowWithdrawn
}
const buildSourceAuthorityPinsFromLive = (urls: readonly string[], liveAuthorityByUrl: ReadonlyMap<string, LiveCanonicalUrlAuthority>): PhaseFSourceAuthorityPin[] =>
  normalizeUniqueUrls(urls).map((url) => {
    const live = liveAuthorityByUrl.get(url.toLowerCase())
    if (!live || live.denied) throw new LearnAccessError('Cannot pin denied or unresolved canonical source authority')
    return { canonicalUrl: url, pathRightsRevision: live.pathRightsRevision, representationRightsRevision: live.representationRightsRevision }
  })
async function hasWithdrawnSnapshotDepsInTx(
  ctx: ReadCtx, userId: string, learningVoid: Pick<Doc<'learningVoids'>, '_id' | 'phaseGDownstreamAuditPending'>, deps: readonly PhaseFSourceDependency[],
): Promise<boolean> {
  for (const dep of deps) {
    if (!dep.sourceSnapshotId) continue
    const snapId = ctx.db.normalizeId('learnSourceSnapshots', dep.sourceSnapshotId); if (!snapId) return true
    const snap = await ctx.db.get(snapId)
    if (!snap || snap.userId !== userId || snap.learningVoidId !== learningVoid._id || hasStoredPilotScope(snap) || isSnapWithdrawnStatus(snap)) return true
    const identity = await ctx.db.get(snap.sourceIdentityId)
    if (!identity || identity.userId !== userId || hasStoredPilotScope(identity) || identity.tombstonedAt !== undefined || await isDownstreamPublicSourceWithdrawn(ctx, snap, identity, { forceCanonicalCheck: true, learningVoid })) return true
  }
  return false
}
function safeParseStoredDecisionRow(row: Doc<'learnM4PhaseFNextMoveDecisions'>) {
  const snapshotRaw = parseJsonPreDb(row.snapshotJson, 'Stored Phase F snapshot'); const decisionRaw = parseJsonPreDb(row.decisionJson, 'Stored Phase F decision')
  const snapParsed = phaseFPlannerSnapshotSchema.safeParse(snapshotRaw); const decParsed = phaseFPlannedMoveDecisionSchema.safeParse(decisionRaw)
  return {
    snapshotRaw, decisionRaw,
    snapshot: snapParsed.success ? (snapParsed.data as PhaseFPlannerSnapshot) : null,
    decision: decParsed.success ? (decParsed.data as PhaseFPlannedMoveDecision) : null,
    declaredUrls: normalizeUniqueUrls([...(snapParsed.success ? snapParsed.data.sourceDependencies.map(d => d.canonicalUrl) : []), ...(decParsed.success ? decParsed.data.sourceDependencies.map(d => d.canonicalUrl) : [])]),
  }
}
const tryParseStoredDecisionRow = (row: Doc<'learnM4PhaseFNextMoveDecisions'>) => { try { return safeParseStoredDecisionRow(row) } catch { return null } }
const getCached = async <T>(cache: Map<string, T | null> | undefined, key: string, load: () => Promise<T | null>): Promise<T | null> => {
  const hit = cache?.get(key); if (hit !== undefined) return hit
  const val = await load(); cache?.set(key, val); return val
}
const isRowSuppressed = (row: { sourceCanonicalUrls: readonly string[], sourceAuthorityPins?: readonly PhaseFSourceAuthorityPin[], rightsDependent: boolean }, live: ReadonlyMap<string, LiveCanonicalUrlAuthority>, withdrawn: ReadonlySet<string>, extraUrls: readonly string[] = []) => {
  const urls = extraUrls.length > 0 ? normalizeUniqueUrls([...row.sourceCanonicalUrls, ...extraUrls]) : row.sourceCanonicalUrls
  return evaluateRowWithdrawnUrls(urls, row.sourceAuthorityPins, live, withdrawn).size > 0 || (row.rightsDependent && urls.length === 0)
}
async function loadAssignmentChainInTx(
  ctx: ReadCtx, userId: string, learningVoidId: Id<'learningVoids'>, startRow: Doc<'learnM4PhaseFMilestoneAssignments'>,
  cache?: Map<string, Doc<'learnM4PhaseFMilestoneAssignments'> | null>,
): Promise<{ readonly complete: boolean, readonly rows: Doc<'learnM4PhaseFMilestoneAssignments'>[] }> {
  const rows: Doc<'learnM4PhaseFMilestoneAssignments'>[] = [startRow]; const seen = new Set<string>([startRow.milestoneRevisionId])
  let cur = startRow; let depth = 0
  while (cur.parentMilestoneRevisionId !== undefined) {
    if (depth >= M4_PHASE_F_BOUNDED_LIMITS.maxAncestorDepth || seen.has(cur.parentMilestoneRevisionId)) return { complete: false, rows }
    const parent = await getCached(cache, `${cur.analysisVersion}:${cur.parentMilestoneRevisionId}`, () => findAssignmentByRevInTx(ctx, userId, cur.parentMilestoneRevisionId!, cur.analysisVersion))
    if (!parent || parent.learningVoidId !== learningVoidId) return { complete: false, rows }
    seen.add(parent.milestoneRevisionId); rows.push(parent); cur = parent; depth += 1
  }
  return { complete: true, rows }
}
async function evaluateStoredDecisionLiveInTx(
  ctx: ReadCtx, userId: string, learningVoid: Pick<Doc<'learningVoids'>, '_id' | 'phaseGDownstreamAuditPending'>,
  row: Doc<'learnM4PhaseFNextMoveDecisions'>, parsed: ReturnType<typeof safeParseStoredDecisionRow>, rowUrls: readonly string[],
  liveAuthorityByUrl: ReadonlyMap<string, LiveCanonicalUrlAuthority>, voidWithdrawnUrls: ReadonlySet<string>,
) {
  const rowWithdrawn = evaluateRowWithdrawnUrls(rowUrls, row.sourceAuthorityPins, liveAuthorityByUrl, voidWithdrawnUrls)
  const snapDepsWithdrawn = parsed.snapshot ? await hasWithdrawnSnapshotDepsInTx(ctx, userId, learningVoid, parsed.snapshot.sourceDependencies) : false
  const isSuppressed = rowWithdrawn.size > 0 || snapDepsWithdrawn || (row.rightsDependent && rowUrls.length === 0)
  const effectiveWithdrawn = isSuppressed ? new Set([...rowWithdrawn, ...rowUrls]) : rowWithdrawn
  let replay: PhaseFReplayResult | null
  try { replay = replayPhaseFNextMoveDecision(parsed.snapshotRaw, parsed.decisionRaw, { withdrawnCanonicalUrls: effectiveWithdrawn }) }
  catch { replay = null }
  return { isSuppressed, effectiveWithdrawn, replay }
}

export const getPhaseFPlannerState = query({
  args: { learningVoidId: v.id('learningVoids'), blueprintRevisionId: v.optional(v.id('learnBlueprintRevisions')) },
  handler: async (ctx, args) => {
    const nextMoveEnabled = isPhaseFNextMovePlannerEnabled()
    const sequencingEnabled = isPhaseFMilestoneSequencingExperimentEnabled()
    if (!nextMoveEnabled && !sequencingEnabled) return null
    const userId = await requireLearnV2QueryAccess(ctx)
    return await withLearnReadBudget(ctx, async (budgetCtx) => {
      await resolveOwnerUserRowInTx(budgetCtx, userId)
      const scope = await resolveOwnedPhaseFScopeInTx(budgetCtx, userId, args.learningVoidId, args.blueprintRevisionId)
      if (!scope) return null
      const vid = scope.learningVoid._id; const revId = scope.blueprintRevision._id
      const [decisionsRaw, assignmentsRaw, exposuresRaw] = await Promise.all([
        nextMoveEnabled ? budgetCtx.db.query('learnM4PhaseFNextMoveDecisions').withIndex('by_userId_and_learningVoidId_and_blueprintRevisionId', q => q.eq('userId', userId).eq('learningVoidId', vid).eq('blueprintRevisionId', revId)).take(M4_PHASE_F_BOUNDED_LIMITS.maxDecisionsPerVoid + 1) : Promise.resolve([] as Doc<'learnM4PhaseFNextMoveDecisions'>[]),
        sequencingEnabled ? budgetCtx.db.query('learnM4PhaseFMilestoneAssignments').withIndex('by_userId_and_learningVoidId_and_blueprintRevisionId', q => q.eq('userId', userId).eq('learningVoidId', vid).eq('blueprintRevisionId', revId)).take(M4_PHASE_F_BOUNDED_LIMITS.maxAssignmentsPerVoid + 1) : Promise.resolve([] as Doc<'learnM4PhaseFMilestoneAssignments'>[]),
        sequencingEnabled ? budgetCtx.db.query('learnM4PhaseFDeliveredExposures').withIndex('by_userId_and_learningVoidId_and_blueprintRevisionId', q => q.eq('userId', userId).eq('learningVoidId', vid).eq('blueprintRevisionId', revId)).take(M4_PHASE_F_BOUNDED_LIMITS.maxExposuresPerVoid + 1) : Promise.resolve([] as Doc<'learnM4PhaseFDeliveredExposures'>[]),
      ])
      if (decisionsRaw.length > M4_PHASE_F_BOUNDED_LIMITS.maxDecisionsPerVoid || assignmentsRaw.length > M4_PHASE_F_BOUNDED_LIMITS.maxAssignmentsPerVoid || exposuresRaw.length > M4_PHASE_F_BOUNDED_LIMITS.maxExposuresPerVoid) return null

      const candidateUrls: string[] = []
      const parsedDecisions = [...decisionsRaw].sort((a, b) => cmpUpdatedKey(a, b, a.decisionKey, b.decisionKey)).map((row) => {
        const parsed = safeParseStoredDecisionRow(row)
        const rowUrls = normalizeUniqueUrls([...row.sourceCanonicalUrls, ...parsed.declaredUrls])
        candidateUrls.push(...rowPinUrls(row, parsed.declaredUrls))
        return { row, parsed, rowUrls }
      })
      const assignmentRevCache = new Map<string, Doc<'learnM4PhaseFMilestoneAssignments'> | null>(assignmentsRaw.map(r => [`${r.analysisVersion}:${r.milestoneRevisionId}`, r]))
      const assignmentKeyCache = new Map<string, Doc<'learnM4PhaseFMilestoneAssignments'> | null>(assignmentsRaw.map(r => [r.assignmentKey, r]))
      const decisionKeyCache = new Map<string, Doc<'learnM4PhaseFNextMoveDecisions'> | null>(decisionsRaw.map(r => [r.decisionKey, r]))
      const parsedAssignments = await Promise.all([...assignmentsRaw].sort((a, b) => cmpUpdatedKey(a, b, a.assignmentKey, b.assignmentKey)).map(async (row) => {
        const chain = await loadAssignmentChainInTx(budgetCtx, userId, vid, row, assignmentRevCache)
        for (const anc of chain.rows) candidateUrls.push(...rowPinUrls(anc))
        return { row, chain, assignment: phaseFMilestoneAssignmentSchema.parse(parseJsonPreDb(row.assignmentJson, 'Stored Phase F assignment')) }
      }))
      const parsedExposures = await Promise.all([...exposuresRaw].sort((a, b) => cmpUpdatedKey(a, b, a.exposureKey, b.exposureKey)).map(async (row) => {
        candidateUrls.push(...rowPinUrls(row))
        const parentAssign = await getCached(assignmentKeyCache, row.assignmentKey, () => findAssignmentByKeyInTx(budgetCtx, userId, vid, row.assignmentKey))
        const parentAssignChain = parentAssign && parentAssign.learningVoidId === vid ? await loadAssignmentChainInTx(budgetCtx, userId, vid, parentAssign, assignmentRevCache) : null
        if (parentAssignChain) for (const anc of parentAssignChain.rows) candidateUrls.push(...rowPinUrls(anc))
        const cachedDec = row.decisionKey !== undefined ? await getCached(decisionKeyCache, row.decisionKey, () => findDecisionByKeyInTx(budgetCtx, userId, vid, row.decisionKey!)) : null
        const linkedDecRow = cachedDec && cachedDec.learningVoidId === vid ? cachedDec : null
        const linkedDecParsed = linkedDecRow ? tryParseStoredDecisionRow(linkedDecRow) : null
        if (linkedDecRow) candidateUrls.push(...rowPinUrls(linkedDecRow, linkedDecParsed?.declaredUrls ?? []))
        return { row, parentAssignChain, linkedDecRow, linkedDecParsed, exposure: validatePhaseFDeliveredExposure(parseJsonPreDb(row.exposureJson, 'Stored Phase F exposure')) }
      }))

      const { liveAuthorityByUrl, voidWithdrawnUrls } = await collectVoidWithdrawalContextInTx(budgetCtx, userId, scope.learningVoid, candidateUrls)
      let withdrawnSourceDetected = voidWithdrawnUrls.size > 0
      const decisionSuppressedByKey = new Map<string, boolean>()
      const decisions = await Promise.all(parsedDecisions.map(async ({ row, parsed, rowUrls }) => {
        const { isSuppressed, effectiveWithdrawn, replay } = await evaluateStoredDecisionLiveInTx(budgetCtx, userId, scope.learningVoid, row, parsed, rowUrls, liveAuthorityByUrl, voidWithdrawnUrls)
        decisionSuppressedByKey.set(row.decisionKey, isSuppressed || !parsed.snapshot)
        if (isSuppressed) withdrawnSourceDetected = true
        let pointOfUse: PhaseFPointOfUseResult | null = null
        if (parsed.decision && parsed.snapshot) {
          try {
            pointOfUse = evaluatePhaseFDecisionAtPointOfUse({
              decision: parsed.decision, frozenSnapshot: parsed.snapshot, workState: row.workState, liveAuthorityValid: !isSuppressed && replay?.status === 'verified',
              liveEvidenceAvailability: isSuppressed ? 'source_withdrawn_suppressed' : parsed.snapshot.evidenceAvailability,
              liveEvidenceDigest: parsed.snapshot.evidenceDigest, liveSnapshotDigest: row.snapshotDigest,
              liveTeachingEpochId: row.teachingEpochBinding?.epochId ?? parsed.snapshot.teachingEpochId, sourceDependencies: parsed.snapshot.sourceDependencies,
              originalActivityPinId: row.originalActivityPinId ?? null, originalSubmissionPinId: row.originalSubmissionPinId ?? null,
            }, { withdrawnCanonicalUrls: effectiveWithdrawn })
          }
          catch { pointOfUse = null }
        }
        const withheld = isSuppressed || replay?.status !== 'verified' || !pointOfUse || pointOfUse.action === 'withhold_unavailable'
        const availability = isSuppressed || pointOfUse?.reasonCode === 'source_withdrawn_suppressed' ? ('source_withdrawn_suppressed' as const) : (withheld ? ('evidence_unavailable' as const) : ('available' as const))
        return {
          decisionId: row._id, decisionKey: row.decisionKey, objectiveId: row.objectiveId, policyVersion: row.policyVersion,
          snapshotDigest: row.snapshotDigest, workState: row.workState, plannedMove: withheld ? null : (row.plannedMove as PhaseFNextMove),
          reasonCode: isSuppressed ? 'source_withdrawn_suppressed' : (withheld ? (replay?.reasonCode ?? pointOfUse?.reasonCode ?? 'evidence_unavailable') : row.reasonCode),
          availability, decision: withheld ? null : parsed.decision, pointOfUse, replay,
          originalActivityPinId: withheld ? null : (row.originalActivityPinId ?? null), originalSubmissionPinId: withheld ? null : (row.originalSubmissionPinId ?? null),
          ...(row.replacesDecisionKey !== undefined ? { replacesDecisionKey: row.replacesDecisionKey } : {}),
          awardsMastery: false as const, revision: row.revision, createdAt: row.createdAt, updatedAt: row.updatedAt,
        }
      }))
      const milestoneAssignments = parsedAssignments.map(({ row, chain, assignment }) => {
        const isSuppressed = !chain.complete || chain.rows.some(r => isRowSuppressed(r, liveAuthorityByUrl, voidWithdrawnUrls))
        if (isSuppressed) withdrawnSourceDetected = true
        return {
          assignmentId: row._id, assignmentKey: row.assignmentKey, milestoneId: row.milestoneId, milestoneRevisionId: row.milestoneRevisionId,
          measurementObjectiveId: row.measurementObjectiveId, analysisVersion: row.analysisVersion, arm: row.arm, rootAssignmentKey: row.rootAssignmentKey,
          ...(row.parentMilestoneRevisionId !== undefined ? { parentMilestoneRevisionId: row.parentMilestoneRevisionId } : {}),
          availability: isSuppressed ? ('source_withdrawn_suppressed' as const) : ('available' as const), assignment: isSuppressed ? null : (assignment as PhaseFMilestoneAssignment),
          awardsMastery: false as const, revision: row.revision, createdAt: row.createdAt, updatedAt: row.updatedAt,
        }
      })
      const deliveredExposures = await Promise.all(parsedExposures.map(async ({ row, parentAssignChain, linkedDecRow, linkedDecParsed, exposure }) => {
        const selfWithdrawn = isRowSuppressed(row, liveAuthorityByUrl, voidWithdrawnUrls)
        const parentAssignSuppressed = !parentAssignChain || !parentAssignChain.complete || parentAssignChain.rows.some(r => isRowSuppressed(r, liveAuthorityByUrl, voidWithdrawnUrls))
        let linkedDecSuppressed = false
        if (row.decisionKey !== undefined) {
          if (!linkedDecRow || !linkedDecParsed?.snapshot) linkedDecSuppressed = true
          else if (decisionSuppressedByKey.has(row.decisionKey)) linkedDecSuppressed = decisionSuppressedByKey.get(row.decisionKey)!
          else {
            const evalRes = await evaluateStoredDecisionLiveInTx(budgetCtx, userId, scope.learningVoid, linkedDecRow, linkedDecParsed, normalizeUniqueUrls([...linkedDecRow.sourceCanonicalUrls, ...linkedDecParsed.declaredUrls]), liveAuthorityByUrl, voidWithdrawnUrls)
            linkedDecSuppressed = evalRes.isSuppressed; decisionSuppressedByKey.set(row.decisionKey, linkedDecSuppressed)
          }
        }
        const liveWithdrawn = selfWithdrawn || parentAssignSuppressed || linkedDecSuppressed
        const isSuppressed = liveWithdrawn || row.exposureStatus === 'withdrawn_suppressed'
        if (liveWithdrawn) withdrawnSourceDetected = true
        return {
          exposureId: row._id, exposureKey: row.exposureKey, assignmentKey: row.assignmentKey, milestoneRevisionId: row.milestoneRevisionId,
          ...(row.decisionKey !== undefined ? { decisionKey: row.decisionKey } : {}),
          exposureStatus: isSuppressed ? ('withdrawn_suppressed' as const) : row.exposureStatus, deliveredMove: isSuppressed ? null : exposure.deliveredMove,
          availability: isSuppressed ? ('source_withdrawn_suppressed' as const) : ('available' as const), exposure: isSuppressed ? null : (exposure as PhaseFDeliveredExposure),
          awardsMastery: false as const, revision: row.revision, createdAt: row.createdAt, updatedAt: row.updatedAt,
        }
      }))
      const response = {
        enabled: true as const, capabilities: { nextMovePlanner: nextMoveEnabled, milestoneSequencingExperiment: sequencingEnabled },
        policyVersion: LEARN_M4_PHASE_F_PLANNER_POLICY_VERSION, analysisVersion: LEARN_M4_PHASE_F_EXPERIMENT_ANALYSIS_VERSION,
        learningVoidId: vid, blueprintRevisionId: revId, withdrawnSourceDetected, awardsMastery: false as const,
        evaluatedAtMs: Date.now(), decisions, milestoneAssignments, deliveredExposures,
      }
      assertPhaseFPlannerStandard20Clean(response, 'Phase F planner state response')
      return response
    }, null)
  },
})

export const freezeNextMoveDecision = mutation({
  args: {
    learningVoidId: v.id('learningVoids'), blueprintRevisionId: v.optional(v.id('learnBlueprintRevisions')), objectiveId: v.id('learnObjectives'),
    idempotencyKey: v.string(), snapshotJson: v.string(), replacesDecisionKey: v.optional(v.string()),
    teachingEpochBinding: v.optional(v.object({ version: v.literal('learn-v2.teaching-execution.v1'), kind: v.literal('treatment'), epochId: v.string(), digest: v.string() })),
  },
  handler: async (ctx, args) => {
    if (!isPhaseFNextMovePlannerEnabled()) return nextMoveDisabledResp()
    const userId = await requireLearnV2MutationAccess(ctx)
    const idempotencyKey = assertSafeStableId(args.idempotencyKey, 'idempotencyKey')
    const replacesDecisionKey = args.replacesDecisionKey !== undefined ? assertSafeStableId(args.replacesDecisionKey, 'replacesDecisionKey') : undefined
    if (args.teachingEpochBinding !== undefined) { assertSafeStableId(args.teachingEpochBinding.epochId, 'teachingEpochBinding.epochId'); assertSafeHexDigest(args.teachingEpochBinding.digest, 'teachingEpochBinding.digest') }
    const rawSnapshot = parseJsonPreDb(args.snapshotJson, 'Phase F planner snapshot')
    assertPhaseFPlannerStandard20Clean([rawSnapshot, idempotencyKey, replacesDecisionKey ?? '', args.teachingEpochBinding?.epochId ?? ''], 'Phase F freezeNextMoveDecision args')
    const parsedSnap = phaseFPlannerSnapshotSchema.safeParse(rawSnapshot)
    if (!parsedSnap.success) throw new LearnInputValidationError(`Phase F planner snapshot validation failed: ${parsedSnap.error.issues[0]?.message ?? 'Invalid snapshot'}`)
    const snapshot = parsedSnap.data
    if (args.teachingEpochBinding && args.teachingEpochBinding.epochId !== snapshot.teachingEpochId) throw new LearnInputValidationError('teachingEpochBinding.epochId must match snapshot.teachingEpochId')
    const snapshotDigest = computePhaseFPlannerSnapshotDigest(snapshot)
    if (snapshot.evidenceAvailability === 'source_withdrawn_suppressed' || snapshot.evidenceAvailability === 'evidence_unavailable') return { ok: false as const, enabled: true as const, reason: snapshot.evidenceAvailability, snapshotDigest, awardsMastery: false as const }

    const scope = await requireOwnedScopeInTx(ctx, userId, args.learningVoidId, args.blueprintRevisionId, args.objectiveId)
    const existing = await findDecisionByIdemInTx(ctx, userId, scope.learningVoid._id, idempotencyKey)
    if (existing) {
      if (existing.blueprintRevisionId !== scope.blueprintRevision._id || existing.objectiveId !== scope.objective!._id || existing.snapshotDigest !== snapshotDigest || existing.teachingEpochBinding?.epochId !== args.teachingEpochBinding?.epochId) throw new LearnInputValidationError('idempotencyKey already bound to a different Phase F decision')
      const existingParsed = safeParseStoredDecisionRow(existing)
      const existingUrls = normalizeUniqueUrls([...existing.sourceCanonicalUrls, ...existingParsed.declaredUrls])
      const { liveAuthorityByUrl, voidWithdrawnUrls } = await collectVoidWithdrawalContextInTx(ctx, userId, scope.learningVoid, rowPinUrls(existing, existingParsed.declaredUrls))
      const liveEval = await evaluateStoredDecisionLiveInTx(ctx, userId, scope.learningVoid, existing, existingParsed, existingUrls, liveAuthorityByUrl, voidWithdrawnUrls)
      if (liveEval.isSuppressed || liveEval.replay?.status !== 'verified' || !existingParsed.decision) return failReason('source_withdrawn_suppressed')
      return { ok: true as const, enabled: true as const, idempotentReplay: true as const, decisionId: existing._id, decisionKey: existing.decisionKey, snapshotDigest: existing.snapshotDigest, workState: existing.workState, revision: existing.revision, awardsMastery: false as const, decision: existingParsed.decision }
    }
    if (replacesDecisionKey !== undefined) {
      const prior = await findDecisionByKeyInTx(ctx, userId, scope.learningVoid._id, replacesDecisionKey)
      if (!prior || prior.blueprintRevisionId !== scope.blueprintRevision._id || prior.objectiveId !== scope.objective!._id) throw new LearnAccessError('replacesDecisionKey does not reference an owned decision in this objective scope')
      if (prior.workState !== 'unstarted') throw new LearnInputValidationError('Only unstarted Phase F decisions may be replaced by a linked replacement decision')
    }
    const sourceUrls = normalizeUniqueUrls(snapshot.sourceDependencies.map(d => d.canonicalUrl))
    if (await hasWithdrawnSnapshotDepsInTx(ctx, userId, scope.learningVoid, snapshot.sourceDependencies)) return failReason('source_withdrawn_suppressed')
    const { liveAuthorityByUrl, voidWithdrawnUrls } = await collectVoidWithdrawalContextInTx(ctx, userId, scope.learningVoid, sourceUrls)
    const derived = derivePhaseFNextMove(snapshot, { enabled: true, withdrawnCanonicalUrls: voidWithdrawnUrls })
    if (derived.status !== 'planned' || voidWithdrawnUrls.size > 0) return { ok: false as const, enabled: true as const, reason: voidWithdrawnUrls.size > 0 ? ('source_withdrawn_suppressed' as const) : derived.reasonCode, snapshotDigest: derived.snapshotDigest ?? snapshotDigest, awardsMastery: false as const }
    const sourceAuthorityPins = buildSourceAuthorityPinsFromLive(sourceUrls, liveAuthorityByUrl)
    if (await isVoidAtCapInTx(ctx, 'learnM4PhaseFNextMoveDecisions', userId, scope.learningVoid._id, M4_PHASE_F_BOUNDED_LIMITS.maxDecisionsPerVoid)) return failReason('void_decision_cap_exceeded')

    const decisionKey = `pfd_${snapshotDigest.slice(0, 16)}_${(await privacyDigest(['phase-f-decision-key:v1', userId, String(scope.learningVoid._id), idempotencyKey, snapshotDigest])).slice(7, 23)}`
    await markOwnerHasLearnM4PhaseFRecords(ctx, userId)
    const nowMs = Date.now()
    const decisionId = await ctx.db.insert('learnM4PhaseFNextMoveDecisions', {
      userId, learningVoidId: scope.learningVoid._id, blueprintRevisionId: scope.blueprintRevision._id, objectiveId: scope.objective!._id,
      decisionKey, policyVersion: derived.policyVersion, ...(args.teachingEpochBinding !== undefined ? { teachingEpochBinding: args.teachingEpochBinding } : {}),
      snapshotDigest, snapshotJson: serializeCanonicalPhaseFJson(snapshot), decisionJson: serializeCanonicalPhaseFJson(derived),
      plannedMove: derived.move, reasonCode: derived.reasonCode, workState: 'unstarted',
      ...(replacesDecisionKey !== undefined ? { replacesDecisionKey } : {}),
      rightsDependent: sourceUrls.length > 0, sourceCanonicalUrls: sourceUrls, sourceAuthorityPins, idempotencyKey, awardsMastery: false, revision: 1, createdAt: nowMs, updatedAt: nowMs,
    })
    return { ok: true as const, enabled: true as const, idempotentReplay: false as const, decisionId, decisionKey, snapshotDigest, workState: 'unstarted' as const, revision: 1, awardsMastery: false as const, decision: derived }
  },
})

export const evaluateOrAdvanceNextMoveDecision = mutation({
  args: {
    learningVoidId: v.id('learningVoids'), blueprintRevisionId: v.optional(v.id('learnBlueprintRevisions')), decisionKey: v.string(),
    targetWorkState: v.optional(v.union(v.literal('unstarted'), v.literal('admitted'), v.literal('submitted'))),
    liveEvidenceAvailability: v.optional(v.union(v.literal('available'), v.literal('stale'), v.literal('evidence_unavailable'), v.literal('source_withdrawn_suppressed'))),
    liveEvidenceDigest: v.optional(v.string()), liveSnapshotDigest: v.optional(v.string()), liveTeachingEpochId: v.optional(v.string()),
    originalActivityPinId: v.optional(v.string()), originalSubmissionPinId: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    if (!isPhaseFNextMovePlannerEnabled()) return nextMoveDisabledResp()
    const userId = await requireLearnV2MutationAccess(ctx)
    assertPhaseFPlannerStandard20Clean(args, 'Phase F evaluateOrAdvanceNextMoveDecision args')
    const decisionKey = assertSafeStableId(args.decisionKey, 'decisionKey')
    const liveTeachingEpochId = args.liveTeachingEpochId !== undefined ? assertSafeStableId(args.liveTeachingEpochId, 'liveTeachingEpochId') : undefined
    const activityPinArg = args.originalActivityPinId !== undefined ? assertSafeStableId(args.originalActivityPinId, 'originalActivityPinId') : undefined
    const submissionPinArg = args.originalSubmissionPinId !== undefined ? assertSafeStableId(args.originalSubmissionPinId, 'originalSubmissionPinId') : undefined
    if (args.liveEvidenceDigest !== undefined) assertSafeHexDigest(args.liveEvidenceDigest, 'liveEvidenceDigest')
    if (args.liveSnapshotDigest !== undefined) assertSafeHexDigest(args.liveSnapshotDigest, 'liveSnapshotDigest', true)

    const scope = await requireOwnedScopeInTx(ctx, userId, args.learningVoidId, args.blueprintRevisionId)
    const row = await findDecisionByKeyInTx(ctx, userId, scope.learningVoid._id, decisionKey)
    if (!row || row.blueprintRevisionId !== scope.blueprintRevision._id) return failReason('decision_not_found')

    const targetState: PhaseFWorkState = args.targetWorkState ?? row.workState; const isTransition = targetState !== row.workState
    if (isTransition && !(row.workState === 'unstarted' && targetState === 'admitted') && !(row.workState === 'admitted' && targetState === 'submitted')) return { ok: false as const, enabled: true as const, reason: 'invalid_work_state_transition' as const, workState: row.workState, awardsMastery: false as const }
    const parsed = safeParseStoredDecisionRow(row); const rowUrls = normalizeUniqueUrls([...row.sourceCanonicalUrls, ...parsed.declaredUrls])
    const { liveAuthorityByUrl, voidWithdrawnUrls } = await collectVoidWithdrawalContextInTx(ctx, userId, scope.learningVoid, rowPinUrls(row, parsed.declaredUrls))
    const { isSuppressed, effectiveWithdrawn, replay } = await evaluateStoredDecisionLiveInTx(ctx, userId, scope.learningVoid, row, parsed, rowUrls, liveAuthorityByUrl, voidWithdrawnUrls)
    if (!replay || replay.status !== 'verified' || isSuppressed || !parsed.decision || !parsed.snapshot) return { ok: false as const, enabled: true as const, reason: isSuppressed ? ('source_withdrawn_suppressed' as const) : (replay?.status === 'unavailable' ? replay.reasonCode : ('replay_divergence' as const)), workState: row.workState, replay, pointOfUse: null, awardsMastery: false as const }
    if (row.workState !== 'unstarted' && activityPinArg !== undefined && row.originalActivityPinId !== undefined && activityPinArg !== row.originalActivityPinId) throw new LearnInputValidationError('originalActivityPinId cannot be modified after admission')
    if (row.workState === 'submitted' && submissionPinArg !== undefined && row.originalSubmissionPinId !== undefined && submissionPinArg !== row.originalSubmissionPinId) throw new LearnInputValidationError('originalSubmissionPinId cannot be modified after submission')
    if (targetState === 'admitted' && (row.originalActivityPinId ?? activityPinArg) === undefined) throw new LearnInputValidationError('originalActivityPinId is required to admit a Phase F decision')
    if (targetState === 'submitted' && (row.originalSubmissionPinId ?? submissionPinArg) === undefined) throw new LearnInputValidationError('originalSubmissionPinId is required to submit a Phase F decision')

    const pointOfUse = evaluatePhaseFDecisionAtPointOfUse({
      decision: parsed.decision, frozenSnapshot: parsed.snapshot, workState: row.workState, liveAuthorityValid: true,
      liveEvidenceAvailability: args.liveEvidenceAvailability ?? parsed.snapshot.evidenceAvailability,
      liveEvidenceDigest: args.liveEvidenceDigest ?? parsed.snapshot.evidenceDigest, liveSnapshotDigest: args.liveSnapshotDigest ?? row.snapshotDigest,
      liveTeachingEpochId: liveTeachingEpochId ?? row.teachingEpochBinding?.epochId ?? parsed.snapshot.teachingEpochId,
      sourceDependencies: parsed.snapshot.sourceDependencies,
      originalActivityPinId: row.originalActivityPinId ?? activityPinArg ?? null, originalSubmissionPinId: row.originalSubmissionPinId ?? submissionPinArg ?? null,
    }, { withdrawnCanonicalUrls: effectiveWithdrawn })

    if (pointOfUse.action === 'withhold_unavailable' || pointOfUse.action === 'invalidate_and_replan') return { ok: false as const, enabled: true as const, reason: pointOfUse.reasonCode, requiresLinkedReplacementDecision: pointOfUse.requiresLinkedReplacementDecision, workState: row.workState, replay, pointOfUse, awardsMastery: false as const }
    const nextActivityPinId = row.originalActivityPinId ?? activityPinArg ?? null; const nextSubmissionPinId = row.originalSubmissionPinId ?? (targetState === 'submitted' ? submissionPinArg : undefined) ?? null
    let nextRevision = row.revision
    if (isTransition) {
      await markOwnerHasLearnM4PhaseFRecords(ctx, userId); nextRevision = row.revision + 1
      await ctx.db.patch(row._id, { workState: targetState, ...(nextActivityPinId !== null ? { originalActivityPinId: nextActivityPinId } : {}), ...(nextSubmissionPinId !== null ? { originalSubmissionPinId: nextSubmissionPinId } : {}), revision: nextRevision, updatedAt: Date.now() })
    }
    return { ok: true as const, enabled: true as const, decisionId: row._id, decisionKey: row.decisionKey, workState: isTransition ? targetState : row.workState, revision: nextRevision, originalActivityPinId: nextActivityPinId, originalSubmissionPinId: nextSubmissionPinId, replay, pointOfUse, awardsMastery: false as const }
  },
})

export const assignMilestoneSequencing = mutation({
  args: {
    learningVoidId: v.id('learningVoids'), blueprintRevisionId: v.optional(v.id('learnBlueprintRevisions')),
    milestoneId: v.id('learnMilestones'), milestoneRevisionId: v.string(), measurementObjectiveId: v.id('learnObjectives'),
    preregistrationId: v.string(), randomizationSalt: v.optional(v.string()), parentMilestoneRevisionId: v.optional(v.string()),
    sourceCanonicalUrls: v.optional(v.array(v.string())),
  },
  handler: async (ctx, args) => {
    if (!isPhaseFMilestoneSequencingExperimentEnabled()) return sequencingDisabledResp()
    const userId = await requireLearnV2MutationAccess(ctx)
    assertPhaseFPlannerStandard20Clean(args, 'Phase F milestone sequencing assignment args')
    const milestoneRevisionId = assertSafeStableId(args.milestoneRevisionId, 'milestoneRevisionId')
    const preregistrationId = assertSafeStableId(args.preregistrationId, 'preregistrationId')
    const parentMilestoneRevisionId = args.parentMilestoneRevisionId !== undefined ? assertSafeStableId(args.parentMilestoneRevisionId, 'parentMilestoneRevisionId') : undefined
    if (parentMilestoneRevisionId !== undefined && parentMilestoneRevisionId === milestoneRevisionId) throw new LearnInputValidationError('parentMilestoneRevisionId must differ from milestoneRevisionId')
    if (parentMilestoneRevisionId === undefined && (typeof args.randomizationSalt !== 'string' || args.randomizationSalt.length < 8 || args.randomizationSalt.length > 128 || args.randomizationSalt !== args.randomizationSalt.trim() || PROHIBITED_CONTROL_RE.test(args.randomizationSalt))) throw new LearnInputValidationError('randomizationSalt must be trimmed safe text (8-128 chars) for root milestone assignment')
    const sourceUrls = validateInputSourceUrls(args.sourceCanonicalUrls)
    const scope = await requireOwnedScopeInTx(ctx, userId, args.learningVoidId, args.blueprintRevisionId, args.measurementObjectiveId)
    if (scope.blueprintRevision.status !== 'accepted' && scope.blueprintRevision.status !== 'active') throw new LearnInputValidationError('Milestone sequencing requires an accepted or active Blueprint revision')
    const milestone = await ctx.db.get(args.milestoneId)
    if (!milestone || milestone.userId !== userId || milestone.blueprintRevisionId !== scope.blueprintRevision._id) throw new LearnAccessError('Milestone does not belong to owned Blueprint revision')
    if (scope.objective!.milestoneId !== milestone._id) throw new LearnInputValidationError('Pre-named measurementObjectiveId must belong to the target milestone before assignment')

    const analysisVersion = LEARN_M4_PHASE_F_EXPERIMENT_ANALYSIS_VERSION
    const existing = await findAssignmentByRevInTx(ctx, userId, milestoneRevisionId, analysisVersion)
    if (existing) {
      const storedParsed = phaseFMilestoneAssignmentSchema.safeParse(parseJsonPreDb(existing.assignmentJson, 'Stored Phase F assignment'))
      if (!storedParsed.success) throw new LearnInputValidationError('Stored Phase F milestone assignment is invalid')
      if (existing.learningVoidId !== scope.learningVoid._id || existing.blueprintRevisionId !== scope.blueprintRevision._id || existing.milestoneId !== milestone._id || existing.measurementObjectiveId !== scope.objective!._id || existing.parentMilestoneRevisionId !== parentMilestoneRevisionId || storedParsed.data.preregistrationId !== preregistrationId) throw new LearnInputValidationError('Milestone sequencing assignment is immutable for this (milestoneRevisionId, analysisVersion)')
      const chain = await loadAssignmentChainInTx(ctx, userId, scope.learningVoid._id, existing)
      if (!chain.complete) return failReason('source_withdrawn_suppressed')
      const { liveAuthorityByUrl, voidWithdrawnUrls } = await collectVoidWithdrawalContextInTx(ctx, userId, scope.learningVoid, chain.rows.flatMap(r => rowPinUrls(r)))
      if (chain.rows.some(r => isRowSuppressed(r, liveAuthorityByUrl, voidWithdrawnUrls))) return failReason('source_withdrawn_suppressed')
      return { ok: true as const, enabled: true as const, idempotentReplay: true as const, assignmentId: existing._id, assignmentKey: existing.assignmentKey, arm: existing.arm, rootAssignmentKey: existing.rootAssignmentKey, revision: existing.revision, awardsMastery: false as const, assignment: storedParsed.data }
    }

    const learnerKey = await deriveOpaqueLearnerKey(userId); const contractBlueprintRevId = toContractStableId(String(scope.blueprintRevision._id)); const contractObjectiveId = toContractStableId(String(scope.objective!._id)); const nowMs = Date.now()
    let assignment: PhaseFMilestoneAssignment; let rootAssignmentKey: string; let combinedUrls = sourceUrls; let liveAuthorityByUrl: Map<string, LiveCanonicalUrlAuthority>
    if (parentMilestoneRevisionId !== undefined) {
      const parentRow = await findAssignmentByRevInTx(ctx, userId, parentMilestoneRevisionId, analysisVersion)
      if (!parentRow || parentRow.learningVoidId !== scope.learningVoid._id) throw new LearnAccessError('parentMilestoneRevisionId does not reference an owned assignment in this void')
      const parentAssignment = phaseFMilestoneAssignmentSchema.parse(parseJsonPreDb(parentRow.assignmentJson, 'Parent Phase F assignment'))
      if (parentAssignment.preregistrationId !== preregistrationId) throw new LearnInputValidationError('Graph successor preregistrationId must match parent assignment')
      const parentChain = await loadAssignmentChainInTx(ctx, userId, scope.learningVoid._id, parentRow)
      if (!parentChain.complete) return failReason('source_withdrawn_suppressed')
      combinedUrls = normalizeUniqueUrls([...sourceUrls, ...parentChain.rows.flatMap(r => r.sourceCanonicalUrls)])
      const authorityCtx = await collectVoidWithdrawalContextInTx(ctx, userId, scope.learningVoid, [...parentChain.rows.flatMap(r => rowPinUrls(r)), ...sourceUrls])
      if (authorityCtx.voidWithdrawnUrls.size > 0 || parentChain.rows.some(r => isRowSuppressed(r, authorityCtx.liveAuthorityByUrl, authorityCtx.voidWithdrawnUrls))) return failReason('source_withdrawn_suppressed')
      liveAuthorityByUrl = authorityCtx.liveAuthorityByUrl
      assignment = linkGraphSuccessorAssignment(parentAssignment, { learnerKey, successorMilestoneRevisionId: milestoneRevisionId, successorBlueprintRevisionId: contractBlueprintRevId, measurementObjectiveId: contractObjectiveId, linkedAtMs: Math.max(nowMs, parentAssignment.assignedAtMs) })
      rootAssignmentKey = parentRow.rootAssignmentKey
    }
    else {
      const authorityCtx = await collectVoidWithdrawalContextInTx(ctx, userId, scope.learningVoid, combinedUrls)
      if (authorityCtx.voidWithdrawnUrls.size > 0) return failReason('source_withdrawn_suppressed')
      liveAuthorityByUrl = authorityCtx.liveAuthorityByUrl
      const assigned = assignMilestoneSequencingArm({ learnerKey, milestoneRevisionId, blueprintRevisionId: contractBlueprintRevId, measurementObjectiveId: contractObjectiveId, preregistrationId, assignedAtMs: nowMs, randomizationSalt: args.randomizationSalt!, analysisVersion }, { enabled: true })
      if (assigned.status !== 'assigned') return sequencingDisabledResp()
      assignment = assigned.assignment; rootAssignmentKey = assignment.assignmentId
    }

    const sourceAuthorityPins = buildSourceAuthorityPinsFromLive(combinedUrls, liveAuthorityByUrl)
    if (await isVoidAtCapInTx(ctx, 'learnM4PhaseFMilestoneAssignments', userId, scope.learningVoid._id, M4_PHASE_F_BOUNDED_LIMITS.maxAssignmentsPerVoid)) return failReason('void_assignment_cap_exceeded')
    await markOwnerHasLearnM4PhaseFRecords(ctx, userId)
    const rowId = await ctx.db.insert('learnM4PhaseFMilestoneAssignments', {
      userId, learningVoidId: scope.learningVoid._id, blueprintRevisionId: scope.blueprintRevision._id, milestoneId: milestone._id,
      milestoneRevisionId, analysisVersion, assignmentKey: assignment.assignmentId, arm: assignment.arm, measurementObjectiveId: scope.objective!._id,
      rootAssignmentKey, ...(parentMilestoneRevisionId !== undefined ? { parentMilestoneRevisionId } : {}),
      assignmentJson: serializeCanonicalPhaseFJson(assignment), rightsDependent: combinedUrls.length > 0,
      sourceCanonicalUrls: combinedUrls, sourceAuthorityPins, awardsMastery: false, revision: 1, createdAt: nowMs, updatedAt: nowMs,
    })
    return { ok: true as const, enabled: true as const, idempotentReplay: false as const, assignmentId: rowId, assignmentKey: assignment.assignmentId, arm: assignment.arm, rootAssignmentKey, revision: 1, awardsMastery: false as const, assignment }
  },
})

export const recordDeliveredExposure = mutation({
  args: {
    learningVoidId: v.id('learningVoids'), blueprintRevisionId: v.optional(v.id('learnBlueprintRevisions')),
    assignmentKey: v.string(), decisionKey: v.optional(v.string()), exposureKey: v.string(),
    exposureStatus: v.union(v.literal('delivered'), v.literal('partial'), v.literal('not_delivered'), v.literal('withdrawn_suppressed')),
    deliveredMove: v.union(nextMoveValidator, v.null()), recordedAtMs: v.number(), outcomeWindowClosedAtMs: v.union(v.number(), v.null()),
    sourceCanonicalUrls: v.optional(v.array(v.string())),
  },
  handler: async (ctx, args) => {
    if (!isPhaseFMilestoneSequencingExperimentEnabled()) return sequencingDisabledResp()
    const userId = await requireLearnV2MutationAccess(ctx)
    assertPhaseFPlannerStandard20Clean(args, 'Phase F delivered exposure args')
    const assignmentKey = assertSafeStableId(args.assignmentKey, 'assignmentKey')
    const exposureKey = assertSafeStableId(args.exposureKey, 'exposureKey')
    const decisionKey = args.decisionKey !== undefined ? assertSafeStableId(args.decisionKey, 'decisionKey') : undefined
    const exposureUrls = validateInputSourceUrls(args.sourceCanonicalUrls)
    if ((args.exposureStatus === 'not_delivered' || args.exposureStatus === 'withdrawn_suppressed') && args.deliveredMove !== null) throw new LearnInputValidationError(`deliveredMove must be null when exposureStatus is "${args.exposureStatus}"`)
    if (args.exposureStatus === 'delivered' && args.deliveredMove === null) throw new LearnInputValidationError('deliveredMove is required when exposureStatus is "delivered"')
    if (!Number.isSafeInteger(args.recordedAtMs) || args.recordedAtMs < 0 || args.recordedAtMs > PHASE_F_PLANNER_LIMITS.maxTimestampMs) throw new LearnInputValidationError('recordedAtMs must be a valid integer timestamp')
    if (args.outcomeWindowClosedAtMs !== null && (!Number.isSafeInteger(args.outcomeWindowClosedAtMs) || args.outcomeWindowClosedAtMs < args.recordedAtMs || args.outcomeWindowClosedAtMs > PHASE_F_PLANNER_LIMITS.maxTimestampMs)) throw new LearnInputValidationError('outcomeWindowClosedAtMs must be a valid timestamp >= recordedAtMs')

    const scope = await requireOwnedScopeInTx(ctx, userId, args.learningVoidId, args.blueprintRevisionId)
    const assignmentRow = await findAssignmentByKeyInTx(ctx, userId, scope.learningVoid._id, assignmentKey)
    if (!assignmentRow || assignmentRow.blueprintRevisionId !== scope.blueprintRevision._id) return failReason('assignment_not_found')
    const parsedAssignment = phaseFMilestoneAssignmentSchema.parse(parseJsonPreDb(assignmentRow.assignmentJson, 'Stored Phase F assignment'))
    const decisionRow = decisionKey !== undefined ? await findDecisionByKeyInTx(ctx, userId, scope.learningVoid._id, decisionKey) : null
    if (decisionKey !== undefined && (!decisionRow || decisionRow.blueprintRevisionId !== scope.blueprintRevision._id)) return failReason('decision_not_found')

    const requestedExposure = validatePhaseFDeliveredExposure({
      exposureId: exposureKey, assignmentId: parsedAssignment.assignmentId, assignmentDigest: parsedAssignment.assignmentDigest,
      learnerKey: parsedAssignment.learnerKey, milestoneRevisionId: parsedAssignment.milestoneRevisionId, analysisVersion: parsedAssignment.analysisVersion,
      exposureStatus: args.exposureStatus, deliveredMove: args.deliveredMove, recordedAtMs: args.recordedAtMs, outcomeWindowClosedAtMs: args.outcomeWindowClosedAtMs,
    })
    const existing = await findExposureByKeyInTx(ctx, userId, scope.learningVoid._id, exposureKey)
    if (existing && (existing.assignmentKey !== assignmentRow.assignmentKey || existing.blueprintRevisionId !== scope.blueprintRevision._id || existing.milestoneRevisionId !== assignmentRow.milestoneRevisionId || existing.decisionKey !== decisionKey)) throw new LearnInputValidationError('exposureKey already bound to a different assignment or scope')
    const assignmentChain = await loadAssignmentChainInTx(ctx, userId, scope.learningVoid._id, assignmentRow)
    const decisionParsed = decisionRow ? tryParseStoredDecisionRow(decisionRow) : null
    const combinedUrls = normalizeUniqueUrls([...exposureUrls, ...assignmentChain.rows.flatMap(r => rowPinUrls(r)), ...(decisionRow ? rowPinUrls(decisionRow, decisionParsed?.declaredUrls ?? []) : []), ...(existing ? rowPinUrls(existing) : [])])
    const { liveAuthorityByUrl, voidWithdrawnUrls } = await collectVoidWithdrawalContextInTx(ctx, userId, scope.learningVoid, combinedUrls)
    const decisionSnapWithdrawn = decisionRow !== null && (!decisionParsed?.snapshot || await hasWithdrawnSnapshotDepsInTx(ctx, userId, scope.learningVoid, decisionParsed.snapshot.sourceDependencies))
    const anySourceWithdrawn = voidWithdrawnUrls.size > 0 || decisionSnapWithdrawn || !assignmentChain.complete
      || assignmentChain.rows.some(r => isRowSuppressed(r, liveAuthorityByUrl, voidWithdrawnUrls))
      || (decisionRow !== null && isRowSuppressed(decisionRow, liveAuthorityByUrl, voidWithdrawnUrls, decisionParsed?.declaredUrls ?? []))

    const effectiveExposure = anySourceWithdrawn ? validatePhaseFDeliveredExposure({ ...requestedExposure, exposureStatus: 'withdrawn_suppressed', deliveredMove: null }) : requestedExposure
    const canonicalExposureJson = serializeCanonicalPhaseFJson(effectiveExposure)
    if (existing) {
      if (existing.exposureStatus !== 'withdrawn_suppressed' && (anySourceWithdrawn || isRowSuppressed(existing, liveAuthorityByUrl, voidWithdrawnUrls))) return failReason('source_withdrawn_suppressed')
      if (existing.exposureStatus === effectiveExposure.exposureStatus && existing.exposureJson === canonicalExposureJson) return { ok: true as const, enabled: true as const, idempotentReplay: true as const, exposureId: existing._id, exposureKey: existing.exposureKey, exposureStatus: existing.exposureStatus, sourceWithdrawnSuppressed: existing.exposureStatus === 'withdrawn_suppressed', revision: existing.revision, awardsMastery: false as const, exposure: effectiveExposure }
      throw new LearnInputValidationError('Delivered exposure record is immutable for this exposureKey')
    }
    if (await isVoidAtCapInTx(ctx, 'learnM4PhaseFDeliveredExposures', userId, scope.learningVoid._id, M4_PHASE_F_BOUNDED_LIMITS.maxExposuresPerVoid)) return failReason('void_exposure_cap_exceeded')
    const suppressPins = anySourceWithdrawn || effectiveExposure.exposureStatus === 'withdrawn_suppressed'
    const sourceAuthorityPins = suppressPins ? undefined : buildSourceAuthorityPinsFromLive(combinedUrls, liveAuthorityByUrl)
    await markOwnerHasLearnM4PhaseFRecords(ctx, userId)
    const nowMs = Date.now()
    const exposureId = await ctx.db.insert('learnM4PhaseFDeliveredExposures', {
      userId, learningVoidId: scope.learningVoid._id, blueprintRevisionId: scope.blueprintRevision._id,
      milestoneRevisionId: assignmentRow.milestoneRevisionId, assignmentKey: assignmentRow.assignmentKey,
      ...(decisionKey !== undefined ? { decisionKey } : {}), exposureKey: effectiveExposure.exposureId,
      exposureStatus: effectiveExposure.exposureStatus, exposureJson: canonicalExposureJson,
      rightsDependent: combinedUrls.length > 0 || suppressPins, sourceCanonicalUrls: combinedUrls,
      ...(sourceAuthorityPins !== undefined ? { sourceAuthorityPins } : {}), awardsMastery: false, revision: 1, createdAt: nowMs, updatedAt: nowMs,
    })
    return { ok: true as const, enabled: true as const, idempotentReplay: false as const, exposureId, exposureKey: effectiveExposure.exposureId, exposureStatus: effectiveExposure.exposureStatus, sourceWithdrawnSuppressed: suppressPins, revision: 1, awardsMastery: false as const, exposure: effectiveExposure }
  },
})

export async function deleteOwnerLearnM4PhaseFRecordsBatchInTx(ctx: MutationCtx, userId: string, batchSize = 8): Promise<number> {
  const limit = Math.max(1, Math.min(M4_PHASE_F_BOUNDED_LIMITS.maxCleanupBatchSize, Math.floor(batchSize)))
  let deleted = 0
  for (const table of LEARN_M4_PHASE_F_OWNER_COLLECTIONS) {
    const remaining = limit - deleted; if (remaining <= 0) break
    const rows = await ctx.db.query(table).withIndex('by_userId', q => q.eq('userId', userId)).take(remaining)
    for (const row of rows) { await ctx.db.delete(row._id); deleted += 1; if (deleted >= limit) return deleted }
  }
  return deleted
}

type PhaseFOwnerDoc = Doc<'learnM4PhaseFNextMoveDecisions'> | Doc<'learnM4PhaseFMilestoneAssignments'> | Doc<'learnM4PhaseFDeliveredExposures'>
async function isRowDirectlyWithdrawnForExportInTx(
  ctx: QueryCtx, userId: string, learningVoidId: Id<'learningVoids'>,
  row: { sourceCanonicalUrls: readonly string[], rightsDependent: boolean, sourceAuthorityPins?: readonly PhaseFSourceAuthorityPin[] }, snapshotJson?: string,
): Promise<boolean> {
  let snapDeps: readonly PhaseFSourceDependency[] = []
  if (snapshotJson !== undefined) {
    try { const parsed = phaseFPlannerSnapshotSchema.safeParse(JSON.parse(snapshotJson)); if (!parsed.success) return true; snapDeps = parsed.data.sourceDependencies }
    catch { return true }
  }
  const declaredUrls = snapDeps.map(d => d.canonicalUrl)
  const allUrls = normalizeUniqueUrls([...row.sourceCanonicalUrls, ...declaredUrls, ...(row.sourceAuthorityPins?.map(p => p.canonicalUrl) ?? [])])
  if (allUrls.length === 0 && snapDeps.length === 0) return row.rightsDependent
  const learningVoid = await ctx.db.get(learningVoidId)
  if (!learningVoid || learningVoid.userId !== userId) return true
  if (snapDeps.length > 0 && await hasWithdrawnSnapshotDepsInTx(ctx, userId, learningVoid, snapDeps)) return true
  const { liveAuthorityByUrl, voidWithdrawnUrls } = await collectVoidWithdrawalContextInTx(ctx, userId, learningVoid, allUrls)
  return evaluateRowWithdrawnUrls([...row.sourceCanonicalUrls, ...declaredUrls], row.sourceAuthorityPins, liveAuthorityByUrl, voidWithdrawnUrls).size > 0
}
export async function isPhaseFRowSourceWithdrawnForExportInTx(ctx: QueryCtx, userId: string, collection: LearnM4PhaseFOwnerCollection, row: PhaseFOwnerDoc): Promise<boolean> {
  if (collection === 'learnM4PhaseFNextMoveDecisions') return await isRowDirectlyWithdrawnForExportInTx(ctx, userId, row.learningVoidId, row, (row as Doc<'learnM4PhaseFNextMoveDecisions'>).snapshotJson)
  if (collection === 'learnM4PhaseFMilestoneAssignments') {
    const chain = await loadAssignmentChainInTx(ctx, userId, row.learningVoidId, row as Doc<'learnM4PhaseFMilestoneAssignments'>)
    if (!chain.complete) return true
    for (const node of chain.rows) if (await isRowDirectlyWithdrawnForExportInTx(ctx, userId, row.learningVoidId, node)) return true
    return false
  }
  const exp = row as Doc<'learnM4PhaseFDeliveredExposures'>
  if (exp.exposureStatus === 'withdrawn_suppressed' || await isRowDirectlyWithdrawnForExportInTx(ctx, userId, exp.learningVoidId, exp)) return true
  const assignRow = await findAssignmentByKeyInTx(ctx, userId, exp.learningVoidId, exp.assignmentKey)
  if (!assignRow || assignRow.learningVoidId !== exp.learningVoidId || await isPhaseFRowSourceWithdrawnForExportInTx(ctx, userId, 'learnM4PhaseFMilestoneAssignments', assignRow)) return true
  if (exp.decisionKey !== undefined) {
    const decRow = await findDecisionByKeyInTx(ctx, userId, exp.learningVoidId, exp.decisionKey)
    if (!decRow || decRow.learningVoidId !== exp.learningVoidId || await isPhaseFRowSourceWithdrawnForExportInTx(ctx, userId, 'learnM4PhaseFNextMoveDecisions', decRow)) return true
  }
  return false
}

export function projectLearnM4PhaseFRowForOwnerExport(collection: LearnM4PhaseFOwnerCollection, row: PhaseFOwnerDoc, opts: ExportOpts) {
  const isWithdrawn = opts.sourceWithdrawn || (collection === 'learnM4PhaseFDeliveredExposures' && (row as Doc<'learnM4PhaseFDeliveredExposures'>).exposureStatus === 'withdrawn_suppressed')
  const base = {
    _id: row._id, _creationTime: row._creationTime, learningVoidId: row.learningVoidId, blueprintRevisionId: row.blueprintRevisionId,
    rightsDependent: row.rightsDependent, awardsMastery: false as const,
    availability: isWithdrawn ? ('source_withdrawn_suppressed' as const) : ('available' as const),
    ...(opts.openAssessmentActive ? { contentRedactedForAssessment: true as const } : {}),
    revision: row.revision, createdAt: row.createdAt, updatedAt: row.updatedAt,
  }
  if (collection === 'learnM4PhaseFNextMoveDecisions') {
    const r = row as Doc<'learnM4PhaseFNextMoveDecisions'>
    return { ...base, objectiveId: r.objectiveId, decisionKey: r.decisionKey, policyVersion: r.policyVersion, snapshotDigest: r.snapshotDigest, workState: r.workState, plannedMove: opts.sourceWithdrawn || opts.openAssessmentActive ? null : r.plannedMove, reasonCode: opts.sourceWithdrawn || opts.openAssessmentActive ? null : r.reasonCode, ...(r.replacesDecisionKey !== undefined ? { replacesDecisionKey: r.replacesDecisionKey } : {}) }
  }
  if (collection === 'learnM4PhaseFMilestoneAssignments') {
    const r = row as Doc<'learnM4PhaseFMilestoneAssignments'>
    return { ...base, milestoneId: r.milestoneId, milestoneRevisionId: r.milestoneRevisionId, analysisVersion: r.analysisVersion, assignmentKey: r.assignmentKey, arm: r.arm, measurementObjectiveId: r.measurementObjectiveId, rootAssignmentKey: r.rootAssignmentKey, ...(r.parentMilestoneRevisionId !== undefined ? { parentMilestoneRevisionId: r.parentMilestoneRevisionId } : {}) }
  }
  const r = row as Doc<'learnM4PhaseFDeliveredExposures'>
  return { ...base, milestoneRevisionId: r.milestoneRevisionId, assignmentKey: r.assignmentKey, exposureKey: r.exposureKey, exposureStatus: opts.sourceWithdrawn ? ('withdrawn_suppressed' as const) : r.exposureStatus, ...(r.decisionKey !== undefined ? { decisionKey: r.decisionKey } : {}) }
}
