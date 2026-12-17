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
  verifyLegacyAttemptLiveInTx,
  verifyMeasurementItemLiveInTx,
  verifySessionContentLiveInTx,
  verifySourceSnapshotLiveInTx,
  verifySubmissionEvidenceLiveInTx,
  type LiveWithdrawalCheckCache,
} from './lib/learnM4ObjectiveWithdrawal'
import { privacyDigest } from './lib/learnPrivacyDigest'
import { requireLearnV2MutationAccess, requireLearnV2QueryAccess } from './lib/learnV2Access'
import { withLearnReadBudget } from './lib/learnV2AuthorityReads'
import { hasStoredPilotScope } from './lib/learnV2PilotBoundary'
import { sanitizePublicSourceLocator } from './lib/learnV2SourceSanitization'
import { LEARN_M4_PHASE_F_OWNER_COLLECTIONS, type LearnM4PhaseFOwnerCollection } from './lib/learnV2PersonalExportCollections'
import { resolveLearnTeachingDispatch } from './lib/learnV2TeachingDispatch'
import { LEARN_TEACHING_CONTRACTS, learnTeachingCanonicalDigestSchema, learnTeachingExecutionRefSchema } from './lib/learnV2TeachingEpochContract'
import { getFrozenLearnTeachingEpoch } from './lib/learnV2TeachingEpochRegistry'
import { agreeingTeachingRef, observeRootTeachingAccount, parseStoredTeachingRef, sameTeachingExecutionRef, toStoredLearnTeachingExecutionRef, versionedTeachingRegistration, type StoredLearnTeachingExecutionRef } from './lib/learnV2TeachingExecution'
import { LearnAccessError } from './learnM2DailyLoop'
import {
  LEARN_M4_PHASE_F_EXPERIMENT_ANALYSIS_VERSION, LEARN_M4_PHASE_F_PLANNER_POLICY_VERSION, PHASE_F_MASTERY_LADDER_RUNGS, PHASE_F_PLANNER_LIMITS,
  assertPhaseFPlannerStandard20Clean, assignMilestoneSequencingArm, computePhaseFPlannerSnapshotDigest,
  derivePhaseFNextMove, evaluatePhaseFDecisionAtPointOfUse, isPhaseFMilestoneSequencingExperimentEnabled,
  isPhaseFNextMovePlannerEnabled, isValidPhaseFSourceHttpsUrl, linkGraphSuccessorAssignment, normalizePhaseFCanonicalUrl,
  phaseFMilestoneAssignmentSchema, phaseFPlannedMoveDecisionSchema, phaseFPlannerSnapshotSchema,
  replayPhaseFNextMoveDecision, serializeCanonicalPhaseFJson, validatePhaseFDeliveredExposure,
  type PhaseFDeliveredExposure, type PhaseFEvidenceAvailability, type PhaseFExposureStatus, type PhaseFMasteryLadderRung,
  type PhaseFMilestoneAssignment, type PhaseFNextMove,
  type PhaseFPlannedMoveDecision, type PhaseFPlannerSnapshot, type PhaseFPointOfUseResult, type PhaseFReplayResult,
  type PhaseFSequencingArm, type PhaseFSourceDependency, type PhaseFWorkState,
} from '../shared/learn-m4-phase-f-planner'
import { LearnInputValidationError } from '../shared/learn-v2-errors'

type ReadCtx = QueryCtx | MutationCtx
type ExportOpts = { readonly openAssessmentActive: boolean, readonly sourceWithdrawn: boolean }
export interface PhaseFSourceAuthorityPin { readonly canonicalUrl: string, readonly pathRightsRevision: number | null, readonly representationRightsRevision: number | null }
interface LiveCanonicalUrlAuthority { readonly canonicalUrl: string, readonly pathRightsRevision: number, readonly representationRightsRevision: number, readonly denied: boolean }
type ResolvedTeachingAuthority = { readonly status: 'baseline', readonly ref: undefined } | { readonly status: 'treatment', readonly ref: StoredLearnTeachingExecutionRef } | { readonly status: 'invalid' }
type VoidAuditRef = Pick<Doc<'learningVoids'>, '_id' | 'phaseGDownstreamAuditPending'>
type PhaseFOwnerDoc = Doc<'learnM4PhaseFNextMoveDecisions'> | Doc<'learnM4PhaseFMilestoneAssignments'> | Doc<'learnM4PhaseFDeliveredExposures'>

export interface PhaseFDecisionStateItem {
  readonly decisionId: Id<'learnM4PhaseFNextMoveDecisions'>
  readonly decisionKey: string
  readonly idempotencyKey: string
  readonly objectiveId: Id<'learnObjectives'>
  readonly policyVersion: string
  readonly snapshotDigest: string
  readonly workState: PhaseFWorkState
  readonly plannedMove: PhaseFNextMove | null
  readonly reasonCode: string
  readonly availability: 'available' | 'stale' | 'superseded' | 'evidence_unavailable' | 'source_withdrawn_suppressed'
  readonly decision: PhaseFPlannedMoveDecision | null
  readonly pointOfUse: PhaseFPointOfUseResult | null
  readonly replay: PhaseFReplayResult | null
  readonly originalActivityPinId: string | null
  readonly originalSubmissionPinId: string | null
  readonly replacesDecisionKey?: string
  readonly supersededByDecisionKey?: string
  readonly awardsMastery: false
  readonly revision: number
  readonly createdAt: number
  readonly updatedAt: number
}

export interface PhaseFMilestoneAssignmentStateItem {
  readonly assignmentId: Id<'learnM4PhaseFMilestoneAssignments'>
  readonly assignmentKey: string
  readonly milestoneId: Id<'learnMilestones'>
  readonly milestoneRevisionId: string
  readonly measurementObjectiveId: Id<'learnObjectives'>
  readonly analysisVersion: string
  readonly arm: PhaseFSequencingArm
  readonly rootAssignmentKey: string
  readonly parentMilestoneRevisionId?: string
  readonly availability: 'available' | 'source_withdrawn_suppressed'
  readonly assignment: PhaseFMilestoneAssignment | null
  readonly awardsMastery: false
  readonly revision: number
  readonly createdAt: number
  readonly updatedAt: number
}

export interface PhaseFDeliveredExposureStateItem {
  readonly exposureId: Id<'learnM4PhaseFDeliveredExposures'>
  readonly exposureKey: string
  readonly assignmentKey: string
  readonly milestoneRevisionId: string
  readonly decisionKey?: string
  readonly exposureStatus: PhaseFExposureStatus
  readonly deliveredMove: PhaseFNextMove | null
  readonly availability: 'available' | 'source_withdrawn_suppressed'
  readonly exposure: PhaseFDeliveredExposure | null
  readonly awardsMastery: false
  readonly revision: number
  readonly createdAt: number
  readonly updatedAt: number
}

export interface PhaseFBootstrapCandidate {
  readonly objectiveId: Id<'learnObjectives'>
  readonly milestoneId: Id<'learnMilestones'> | null
  readonly milestoneRevisionId: string | null
  readonly preregistrationId: string
  readonly sourceCanonicalUrls: string[]
  readonly sourceSnapshotIds: Id<'learnSourceSnapshots'>[]
  readonly evidenceDigest: string
  readonly availability: 'available' | 'evidence_unavailable' | 'source_withdrawn_suppressed'
  readonly snapshot: PhaseFPlannerSnapshot | null
  readonly snapshotJson: string | null
  readonly teachingEpochBinding?: StoredLearnTeachingExecutionRef
}

export interface PhaseFPlannerStateResult {
  readonly enabled: true
  readonly capabilities: { readonly nextMovePlanner: boolean, readonly milestoneSequencingExperiment: boolean }
  readonly policyVersion: typeof LEARN_M4_PHASE_F_PLANNER_POLICY_VERSION
  readonly analysisVersion: typeof LEARN_M4_PHASE_F_EXPERIMENT_ANALYSIS_VERSION
  readonly learningVoidId: Id<'learningVoids'>
  readonly blueprintRevisionId: Id<'learnBlueprintRevisions'>
  readonly withdrawnSourceDetected: boolean
  readonly awardsMastery: false
  readonly evaluatedAtMs: number
  readonly decisions: PhaseFDecisionStateItem[]
  readonly milestoneAssignments: PhaseFMilestoneAssignmentStateItem[]
  readonly deliveredExposures: PhaseFDeliveredExposureStateItem[]
  readonly bootstrapCandidates: PhaseFBootstrapCandidate[]
}

type NextMoveDisabledResult = { readonly ok: false, readonly enabled: false, readonly policyVersion: typeof LEARN_M4_PHASE_F_PLANNER_POLICY_VERSION, readonly reason: 'phase_f_next_move_planner_disabled' }
type SequencingDisabledResult = { readonly ok: false, readonly enabled: false, readonly analysisVersion: typeof LEARN_M4_PHASE_F_EXPERIMENT_ANALYSIS_VERSION, readonly reason: 'phase_f_milestone_sequencing_disabled' }

export type FreezeNextMoveDecisionResult =
  | NextMoveDisabledResult
  | { readonly ok: false, readonly enabled: true, readonly reason: string, readonly snapshotDigest?: string, readonly supersededByDecisionKey?: string, readonly awardsMastery: false }
  | { readonly ok: true, readonly enabled: true, readonly idempotentReplay: boolean, readonly decisionId: Id<'learnM4PhaseFNextMoveDecisions'>, readonly decisionKey: string, readonly snapshotDigest: string, readonly workState: PhaseFWorkState, readonly revision: number, readonly awardsMastery: false, readonly decision: PhaseFPlannedMoveDecision }

export type EvaluateOrAdvanceNextMoveResult =
  | NextMoveDisabledResult
  | { readonly ok: false, readonly enabled: true, readonly reason: string, readonly supersededByDecisionKey?: string, readonly requiresLinkedReplacementDecision?: boolean, readonly workState?: PhaseFWorkState, readonly replay?: PhaseFReplayResult | null, readonly pointOfUse?: PhaseFPointOfUseResult | null, readonly awardsMastery: false }
  | { readonly ok: true, readonly enabled: true, readonly decisionId: Id<'learnM4PhaseFNextMoveDecisions'>, readonly decisionKey: string, readonly workState: PhaseFWorkState, readonly revision: number, readonly originalActivityPinId: string | null, readonly originalSubmissionPinId: string | null, readonly replay: PhaseFReplayResult, readonly pointOfUse: PhaseFPointOfUseResult, readonly awardsMastery: false }

export type AssignMilestoneSequencingResult =
  | SequencingDisabledResult
  | { readonly ok: false, readonly enabled: true, readonly reason: string, readonly awardsMastery: false }
  | { readonly ok: true, readonly enabled: true, readonly idempotentReplay: boolean, readonly assignmentId: Id<'learnM4PhaseFMilestoneAssignments'>, readonly assignmentKey: string, readonly milestoneRevisionId: string, readonly arm: PhaseFSequencingArm, readonly rootAssignmentKey: string, readonly revision: number, readonly awardsMastery: false, readonly assignment: PhaseFMilestoneAssignment }

export type RecordDeliveredExposureResult =
  | SequencingDisabledResult
  | { readonly ok: false, readonly enabled: true, readonly reason: string, readonly awardsMastery: false }
  | { readonly ok: true, readonly enabled: true, readonly idempotentReplay: boolean, readonly exposureId: Id<'learnM4PhaseFDeliveredExposures'>, readonly exposureKey: string, readonly exposureStatus: PhaseFExposureStatus, readonly sourceWithdrawnSuppressed: boolean, readonly revision: number, readonly awardsMastery: false, readonly exposure: PhaseFDeliveredExposure }

export const M4_PHASE_F_BOUNDED_LIMITS = Object.freeze({ maxDecisionsPerVoid: 48, maxAssignmentsPerVoid: 32, maxExposuresPerVoid: 64, maxAncestorDepth: 8, maxSourceIdentitiesPerVoid: 128, maxSnapshotsPerIdentity: 8, maxPayloadJsonBytes: 64_000, maxCleanupBatchSize: 32 } as const)

const PHASE_F_BOOTSTRAP_LIMITS = Object.freeze({
  maxObjectivesPerRevision: 64,
  maxMilestonesPerRevision: 64,
  maxObjectiveSourcesPerObjective: PHASE_F_PLANNER_LIMITS.maxSourceDependencies,
} as const)
const BASELINE_BOOTSTRAP_TEACHING_EPOCH_ID = 'baseline-epoch-v1' as const
const PHASE_F_LADDER_RUNG_SET = new Set<string>(PHASE_F_MASTERY_LADDER_RUNGS)

const STABLE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u
const HEX_DIGEST_RE = /^[0-9a-f]{16,128}$/u
const SHA256_HEX_RE = /^[0-9a-f]{64}$/u
const PROHIBITED_CONTROL_RE = /[\p{Cc}\p{Cf}]/u
const AVAILABILITY_RANK = { available: 0, stale: 1, evidence_unavailable: 2, source_withdrawn_suppressed: 3 } as const
const nextMoveDisabledResp = () => ({ ok: false as const, enabled: false as const, policyVersion: LEARN_M4_PHASE_F_PLANNER_POLICY_VERSION, reason: 'phase_f_next_move_planner_disabled' as const })
const sequencingDisabledResp = () => ({ ok: false as const, enabled: false as const, analysisVersion: LEARN_M4_PHASE_F_EXPERIMENT_ANALYSIS_VERSION, reason: 'phase_f_milestone_sequencing_disabled' as const })
const failReason = <R extends string>(reason: R) => ({ ok: false as const, enabled: true as const, reason, awardsMastery: false as const })
const cmpUpdatedKey = (a: { updatedAt: number }, b: { updatedAt: number }, ka: string, kb: string) => (b.updatedAt - a.updatedAt) || (ka < kb ? -1 : ka > kb ? 1 : 0)
const nextMoveValidator = v.union(v.literal('guided_explanation'), v.literal('worked_example'), v.literal('interactive_microlab'), v.literal('independent_practice'), v.literal('spaced_retrieval_check'), v.literal('remediation_targeted'), v.literal('held_out_transfer_check'))
const singleOrThrow = <T>(rows: readonly T[], label: string): T | null => { if (rows.length > 1) throw new LearnAccessError(`Duplicate ${label} records detected`); return rows[0] ?? null }
const assertSafeHexDigest = (value: string, label: string, exactSha256 = false): string => { if (typeof value !== 'string' || !(exactSha256 ? SHA256_HEX_RE : HEX_DIGEST_RE).test(value)) throw new LearnInputValidationError(`${label} must be a lowercase hexadecimal digest`); return value }
const assertSafeStableId = (value: string, label: string): string => { if (typeof value !== 'string' || !STABLE_ID_RE.test(value) || PROHIBITED_CONTROL_RE.test(value)) throw new LearnInputValidationError(`${label} must match bounded stable identifier format`); assertPhaseFPlannerStandard20Clean(value, label); return value }
const parseJsonPreDb = (rawJson: string, label: string): unknown => {
  if (typeof rawJson !== 'string' || rawJson.length === 0 || rawJson.length > M4_PHASE_F_BOUNDED_LIMITS.maxPayloadJsonBytes) throw new LearnInputValidationError(`${label} JSON must be a non-empty string within size bounds`)
  let parsed: unknown
  try { parsed = JSON.parse(rawJson) } catch { throw new LearnInputValidationError(`${label} JSON is malformed`) }
  assertPhaseFPlannerStandard20Clean(parsed, label); return parsed
}
const normalizeUniqueUrls = (urls: readonly (string | null | undefined)[]): string[] => {
  const seen = new Set<string>(); const out: string[] = []
  for (const raw of urls) { if (typeof raw !== 'string' || !raw.trim()) continue; const normalized = normalizePhaseFCanonicalUrl(raw.trim()); if (!seen.has(normalized)) { seen.add(normalized); out.push(normalized) } }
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
    const parsed = new URL(trimmed); const queryless = `${parsed.protocol.toLowerCase()}//${parsed.host.toLowerCase()}${parsed.pathname.replace(/\/+$/u, '') || '/'}`
    if (!parsed.search) return { sorted: queryless, queryless, hasQuery: false }
    const params = new URLSearchParams(parsed.searchParams); params.sort(); const qs = params.toString()
    return { sorted: qs ? `${queryless}?${qs}` : queryless, queryless, hasQuery: qs.length > 0 }
  } catch { return { sorted: trimmed, queryless: null as string | null, hasQuery: false } }
}
const buildWithdrawnUrlMatcher = (withdrawnUrls: Iterable<string>) => {
  const exact = new Set<string>(); const queryless = new Set<string>()
  for (const raw of withdrawnUrls) {
    const t = raw.trim(); if (!t) continue
    const m = normalizeUrlForMatching(t); exact.add(normalizePhaseFCanonicalUrl(t)); exact.add(m.sorted); exact.add(t)
    if (!m.hasQuery && m.queryless) queryless.add(m.queryless)
  }
  return (candidate: string): boolean => { const t = candidate.trim(); if (!t) return false; const m = normalizeUrlForMatching(t); return exact.has(normalizePhaseFCanonicalUrl(t)) || exact.has(m.sorted) || exact.has(t) || (m.queryless !== null && queryless.has(m.queryless)) }
}

const toContractStableId = (rawConvexId: string) => assertSafeStableId(String(rawConvexId).replace(/;/gu, ':'), 'contract identifier')
export const deriveCanonicalMilestoneRevisionId = (blueprintRevisionId: Id<'learnBlueprintRevisions'> | string, milestoneId: Id<'learnMilestones'> | string): string => assertSafeStableId(`mrev:${toContractStableId(String(blueprintRevisionId))}:${toContractStableId(String(milestoneId))}`, 'milestoneRevisionId')
const deriveOpaqueLearnerKey = async (userId: string) => `lrn_${(await privacyDigest(['phase-f-learner-key:v1', userId])).slice(7, 39)}`
const rowPinUrls = (row: { sourceCanonicalUrls: readonly string[], sourceAuthorityPins?: readonly PhaseFSourceAuthorityPin[] }, extra: readonly string[] = []) => normalizeUniqueUrls([...row.sourceCanonicalUrls, ...extra, ...(row.sourceAuthorityPins?.map(p => p.canonicalUrl) ?? [])])
const sameOptionalTeachingRef = (a: StoredLearnTeachingExecutionRef | undefined, b: StoredLearnTeachingExecutionRef | undefined) => (a === undefined && b === undefined) || (a !== undefined && b !== undefined && sameTeachingExecutionRef(a, b))
const isApprovedTreatmentRef = (ref: StoredLearnTeachingExecutionRef): boolean => {
  if (!learnTeachingCanonicalDigestSchema.safeParse(ref.digest).success) return false
  const epoch = getFrozenLearnTeachingEpoch(ref.epochId, ref.digest)
  return Boolean(epoch && epoch.arm === 'treatment' && resolveLearnTeachingDispatch({ target: { kind: 'existing', operation: 'continue', surface: 'other', ref }, registration: versionedTeachingRegistration(LEARN_TEACHING_CONTRACTS[0]), pilotAllows: true, storedWorkAllows: true }).kind === 'treatment')
}
function resolveAuthoritativeTeachingExecution(owner: Doc<'users'>, learningVoid: Doc<'learningVoids'>, blueprintRevision: Doc<'learnBlueprintRevisions'>): ResolvedTeachingAuthority {
  const account = observeRootTeachingAccount(owner)
  if (account === 'invalid' || account.kind !== 'observed') return { status: 'invalid' }
  const scopeRef = agreeingTeachingRef([learningVoid.teachingExecutionRef, blueprintRevision.teachingExecutionRef])
  if (scopeRef.kind === 'invalid') return { status: 'invalid' }
  const ownerRef = account.membership?.arm === 'treatment' ? account.membership.ref : undefined
  if (scopeRef.kind === 'present') {
    if (!ownerRef || !sameTeachingExecutionRef(ownerRef, scopeRef.ref)) return { status: 'invalid' }
    const stored = toStoredLearnTeachingExecutionRef(scopeRef.ref)
    return isApprovedTreatmentRef(stored) ? { status: 'treatment', ref: stored } : { status: 'invalid' }
  }
  if (!ownerRef) return { status: 'baseline', ref: undefined }
  const stored = toStoredLearnTeachingExecutionRef(ownerRef)
  return isApprovedTreatmentRef(stored) ? { status: 'treatment', ref: stored } : { status: 'invalid' }
}

const isVoidAtCapInTx = async (ctx: ReadCtx, table: LearnM4PhaseFOwnerCollection, userId: string, learningVoidId: Id<'learningVoids'>, cap: number) => (await ctx.db.query(table).withIndex('by_userId_and_learningVoidId_and_blueprintRevisionId', q => q.eq('userId', userId).eq('learningVoidId', learningVoidId)).take(cap + 1)).length >= cap
const findDecisionByKeyInTx = async (ctx: ReadCtx, userId: string, learningVoidId: Id<'learningVoids'>, decisionKey: string) => singleOrThrow(await ctx.db.query('learnM4PhaseFNextMoveDecisions').withIndex('by_userId_and_learningVoidId_and_decisionKey', q => q.eq('userId', userId).eq('learningVoidId', learningVoidId).eq('decisionKey', decisionKey)).take(2), 'Phase F next-move decision')
const findDecisionByIdemInTx = async (ctx: ReadCtx, userId: string, learningVoidId: Id<'learningVoids'>, idempotencyKey: string) => singleOrThrow(await ctx.db.query('learnM4PhaseFNextMoveDecisions').withIndex('by_userId_and_learningVoidId_and_idempotencyKey', q => q.eq('userId', userId).eq('learningVoidId', learningVoidId).eq('idempotencyKey', idempotencyKey)).take(2), 'Phase F next-move decision')
const findAssignmentByRevInTx = async (ctx: ReadCtx, userId: string, milestoneRevisionId: string, analysisVersion: string) => singleOrThrow(await ctx.db.query('learnM4PhaseFMilestoneAssignments').withIndex('by_userId_and_milestoneRevisionId_and_analysisVersion', q => q.eq('userId', userId).eq('milestoneRevisionId', milestoneRevisionId).eq('analysisVersion', analysisVersion)).take(2), 'Phase F milestone assignment')
const findAssignmentByMilestoneInTx = async (ctx: ReadCtx, userId: string, blueprintRevisionId: Id<'learnBlueprintRevisions'>, milestoneId: Id<'learnMilestones'>, analysisVersion: string) => singleOrThrow(await ctx.db.query('learnM4PhaseFMilestoneAssignments').withIndex('by_userId_and_bpRevId_and_milestoneId_and_analysisVersion', q => q.eq('userId', userId).eq('blueprintRevisionId', blueprintRevisionId).eq('milestoneId', milestoneId).eq('analysisVersion', analysisVersion)).take(2), 'Phase F milestone assignment')
const findAssignmentByKeyInTx = async (ctx: ReadCtx, userId: string, learningVoidId: Id<'learningVoids'>, assignmentKey: string) => singleOrThrow(await ctx.db.query('learnM4PhaseFMilestoneAssignments').withIndex('by_userId_and_learningVoidId_and_assignmentKey', q => q.eq('userId', userId).eq('learningVoidId', learningVoidId).eq('assignmentKey', assignmentKey)).take(2), 'Phase F milestone assignment')
const findExposureByKeyInTx = async (ctx: ReadCtx, userId: string, learningVoidId: Id<'learningVoids'>, exposureKey: string) => singleOrThrow(await ctx.db.query('learnM4PhaseFDeliveredExposures').withIndex('by_userId_and_learningVoidId_and_exposureKey', q => q.eq('userId', userId).eq('learningVoidId', learningVoidId).eq('exposureKey', exposureKey)).take(2), 'Phase F delivered exposure')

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
async function resolveOwnedPhaseFScopeInTx(ctx: ReadCtx, userId: string, learningVoidId: Id<'learningVoids'>, blueprintRevisionId?: Id<'learnBlueprintRevisions'>, objectiveId?: Id<'learnObjectives'>) {
  const ownerRow = await resolveOwnerUserRowInTx(ctx, userId)
  const learningVoid = await ctx.db.get(learningVoidId)
  if (!learningVoid || learningVoid.userId !== userId || hasStoredPilotScope(learningVoid) || learningVoid.status === 'archived' || !(await getLiveFolder(ctx, userId, learningVoid.folderId))) return null
  const targetRevisionId = blueprintRevisionId ?? learningVoid.activeBlueprintRevisionId; if (!targetRevisionId) return null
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
  return { ownerRow, learningVoid, blueprintRevision, blueprint, objective }
}
async function requireOwnedScopeInTx(ctx: ReadCtx, userId: string, learningVoidId: Id<'learningVoids'>, blueprintRevisionId?: Id<'learnBlueprintRevisions'>, objectiveId?: Id<'learnObjectives'>) {
  const scope = await resolveOwnedPhaseFScopeInTx(ctx, userId, learningVoidId, blueprintRevisionId, objectiveId)
  if (!scope || (objectiveId !== undefined && !scope.objective)) throw new LearnAccessError('Phase F Planner resource access denied')
  return scope
}

async function readLiveCanonicalAuthorityMapInTx(ctx: ReadCtx, urls: readonly string[]): Promise<Map<string, LiveCanonicalUrlAuthority>> {
  const liveMap = new Map<string, LiveCanonicalUrlAuthority>()
  for (const url of normalizeUniqueUrls(urls)) {
    const pathAuth = await readAuthority(ctx, url); const reprAuth = await readRepresentationAuthority(ctx, url, pathAuth?.cache ?? null)
    liveMap.set(url, !pathAuth || !reprAuth ? { canonicalUrl: url, pathRightsRevision: 0, representationRightsRevision: 0, denied: true } : { canonicalUrl: url, pathRightsRevision: pathAuth.revision, representationRightsRevision: reprAuth.revision, denied: pathAuth.denied || reprAuth.denied })
  }
  return liveMap
}
const isSnapWithdrawnStatus = (snap: Doc<'learnSourceSnapshots'>) => { const eff = snap.effectiveStatus ?? snap.status; return snap.evidencePurgedAt !== undefined || snap.rightsStatus === 'prohibited' || snap.status === 'unavailable' || snap.status === 'rejected' || eff === 'unavailable' || eff === 'rejected' }
async function collectVoidWithdrawalContextInTx(ctx: ReadCtx, userId: string, learningVoid: VoidAuditRef, candidateUrls: readonly string[]): Promise<{ readonly liveAuthorityByUrl: Map<string, LiveCanonicalUrlAuthority>, readonly voidWithdrawnUrls: ReadonlySet<string> }> {
  const uniqueUrls = normalizeUniqueUrls(candidateUrls); const liveAuthorityByUrl = await readLiveCanonicalAuthorityMapInTx(ctx, uniqueUrls); const withdrawn = new Set<string>()
  if (uniqueUrls.length === 0) return { liveAuthorityByUrl, voidWithdrawnUrls: withdrawn }
  for (const url of uniqueUrls) if (!liveAuthorityByUrl.get(url) || liveAuthorityByUrl.get(url)!.denied) withdrawn.add(url)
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
function evaluateRowWithdrawnUrls(rowUrls: readonly string[], sourceAuthorityPins: readonly PhaseFSourceAuthorityPin[] | undefined, liveAuthorityByUrl: ReadonlyMap<string, LiveCanonicalUrlAuthority>, voidWithdrawnUrls: ReadonlySet<string>): ReadonlySet<string> {
  const allUrls = normalizeUniqueUrls([...rowUrls, ...(sourceAuthorityPins?.map(p => p.canonicalUrl) ?? [])]); const rowWithdrawn = new Set<string>()
  if (allUrls.length === 0) return rowWithdrawn
  const isVoidWithdrawn = buildWithdrawnUrlMatcher(voidWithdrawnUrls); const pinsByKey = new Map<string, PhaseFSourceAuthorityPin>()
  for (const pin of sourceAuthorityPins ?? []) { const key = normalizePhaseFCanonicalUrl(pin.canonicalUrl); if (pinsByKey.has(key)) rowWithdrawn.add(key); else pinsByKey.set(key, pin) }
  for (const url of allUrls) {
    if (isVoidWithdrawn(url)) { rowWithdrawn.add(url); continue }
    const live = liveAuthorityByUrl.get(url); if (!live || live.denied || sourceAuthorityPins === undefined) { rowWithdrawn.add(url); continue }
    const pin = pinsByKey.get(url)
    if (!pin || pin.pathRightsRevision === null || pin.representationRightsRevision === null || live.pathRightsRevision !== pin.pathRightsRevision || live.representationRightsRevision !== pin.representationRightsRevision) rowWithdrawn.add(url)
  }
  return rowWithdrawn
}
const buildSourceAuthorityPinsFromLive = (urls: readonly string[], liveAuthorityByUrl: ReadonlyMap<string, LiveCanonicalUrlAuthority>): PhaseFSourceAuthorityPin[] =>
  normalizeUniqueUrls(urls).map((url) => { const live = liveAuthorityByUrl.get(url); if (!live || live.denied) throw new LearnAccessError('Cannot pin denied or unresolved canonical source authority'); return { canonicalUrl: url, pathRightsRevision: live.pathRightsRevision, representationRightsRevision: live.representationRightsRevision } })
async function hasWithdrawnSnapshotDepsInTx(
  ctx: ReadCtx,
  userId: string,
  learningVoid: VoidAuditRef,
  deps: readonly PhaseFSourceDependency[],
  checkCache: LiveWithdrawalCheckCache = createLiveWithdrawalCheckCache(),
): Promise<boolean> {
  for (const dep of deps) {
    if (!dep.sourceSnapshotId) continue
    const snapId = ctx.db.normalizeId('learnSourceSnapshots', dep.sourceSnapshotId)
    if (!snapId) return true
    const status = await verifySourceSnapshotLiveInTx(ctx, userId, learningVoid, snapId, checkCache)
    if (!status.ok) return true
  }
  return false
}

async function hasWithdrawnObjectiveSourcesInTx(
  ctx: ReadCtx,
  userId: string,
  learningVoid: VoidAuditRef,
  objectiveId: Id<'learnObjectives'>,
  checkCache: LiveWithdrawalCheckCache = createLiveWithdrawalCheckCache(),
): Promise<boolean> {
  const links = await ctx.db
    .query('learnObjectiveSources')
    .withIndex('by_userId_and_objectiveId_and_sourceSnapshotId', q => q.eq('userId', userId).eq('objectiveId', objectiveId))
    .take(PHASE_F_BOOTSTRAP_LIMITS.maxObjectiveSourcesPerObjective + 1)
  if (links.length > PHASE_F_BOOTSTRAP_LIMITS.maxObjectiveSourcesPerObjective) return true
  for (const link of links) {
    if (hasStoredPilotScope(link)) continue
    const status = await verifySourceSnapshotLiveInTx(ctx, userId, learningVoid, link.sourceSnapshotId, checkCache)
    if (!status.ok) return true
  }
  return false
}

function firstValidPublicSourceHttpsUrl(candidates: readonly (string | undefined)[]): string | null {
  for (const raw of candidates) {
    if (typeof raw !== 'string') continue
    const trimmed = raw.trim()
    if (trimmed && isValidPhaseFSourceHttpsUrl(trimmed)) {
      return normalizePhaseFCanonicalUrl(trimmed)
    }
  }
  return null
}

function stripQueryFromPublicHttpsUrl(raw: string | undefined): string | undefined {
  if (typeof raw !== 'string') return undefined
  const trimmed = raw.trim()
  if (!trimmed || !isValidPhaseFSourceHttpsUrl(trimmed)) return undefined
  try {
    const parsed = new URL(trimmed)
    return parsed.search ? sanitizePublicSourceLocator(trimmed) : trimmed
  }
  catch {
    return undefined
  }
}

function resolveBootstrapPublicSourceUrl(
  identity: Doc<'learnSourceIdentities'>,
  snap: Doc<'learnSourceSnapshots'>,
): string | null {
  if (identity.origin === 'folder_document') return null
  if (identity.origin === 'user_url') {
    return firstValidPublicSourceHttpsUrl([
      sanitizePublicSourceLocator(identity.publicLocator),
      sanitizePublicSourceLocator(snap.publicLocator),
    ])
  }
  return firstValidPublicSourceHttpsUrl([
    stripQueryFromPublicHttpsUrl(identity.publicLocator),
    stripQueryFromPublicHttpsUrl(snap.publicLocator),
    stripQueryFromPublicHttpsUrl(identity.canonicalUrl),
  ])
}

async function buildPhaseFBootstrapCandidatesInTx(
  ctx: ReadCtx,
  userId: string,
  scope: { readonly learningVoid: Doc<'learningVoids'>, readonly blueprintRevision: Doc<'learnBlueprintRevisions'> },
  teachingAuth: ResolvedTeachingAuthority,
  evaluatedAtMs: number,
  liveAuthorityByUrl: Map<string, LiveCanonicalUrlAuthority>,
  voidWithdrawnUrls: ReadonlySet<string>,
  ladderCache: Map<string, Doc<'learnMasteryLadderRecords'>[] | null>,
  checkCache: LiveWithdrawalCheckCache,
): Promise<{ readonly bootstrapCandidates: PhaseFBootstrapCandidate[], readonly bootstrapWithdrawnDetected: boolean }> {
  if (
    teachingAuth.status === 'invalid'
    || (scope.blueprintRevision.status !== 'accepted' && scope.blueprintRevision.status !== 'active')
  ) {
    return { bootstrapCandidates: [], bootstrapWithdrawnDetected: false }
  }

  const revId = scope.blueprintRevision._id
  const [objectivesRaw, milestonesRaw] = await Promise.all([
    ctx.db
      .query('learnObjectives')
      .withIndex('by_userId_and_blueprintRevisionId_and_order', q => q.eq('userId', userId).eq('blueprintRevisionId', revId))
      .take(PHASE_F_BOOTSTRAP_LIMITS.maxObjectivesPerRevision + 1),
    ctx.db
      .query('learnMilestones')
      .withIndex('by_userId_and_blueprintRevisionId_and_order', q => q.eq('userId', userId).eq('blueprintRevisionId', revId))
      .take(PHASE_F_BOOTSTRAP_LIMITS.maxMilestonesPerRevision + 1),
  ])
  if (
    objectivesRaw.length > PHASE_F_BOOTSTRAP_LIMITS.maxObjectivesPerRevision
    || milestonesRaw.length > PHASE_F_BOOTSTRAP_LIMITS.maxMilestonesPerRevision
  ) {
    return { bootstrapCandidates: [], bootstrapWithdrawnDetected: false }
  }

  const milestoneById = new Map<string, Doc<'learnMilestones'>>()
  for (const milestone of milestonesRaw) {
    milestoneById.set(String(milestone._id), milestone)
  }

  const contractRevId = toContractStableId(String(revId))
  const preregistrationId = assertSafeStableId(`prereg:${contractRevId.slice(0, 64)}`, 'preregistrationId')
  const isVoidUrlWithdrawn = buildWithdrawnUrlMatcher(voidWithdrawnUrls)
  const teachingEpochId = teachingAuth.status === 'treatment' ? teachingAuth.ref.epochId : BASELINE_BOOTSTRAP_TEACHING_EPOCH_ID

  const bootstrapCandidates: PhaseFBootstrapCandidate[] = []
  let bootstrapWithdrawnDetected = false

  for (const objective of objectivesRaw) {
    if (hasStoredPilotScope(objective)) continue
    const milestone = objective.milestoneId !== undefined ? (milestoneById.get(String(objective.milestoneId)) ?? null) : null
    const milestoneId = milestone ? milestone._id : null
    const milestoneRevisionId = milestone ? deriveCanonicalMilestoneRevisionId(revId, milestone._id) : null

    let availability: PhaseFBootstrapCandidate['availability'] = 'available'
    const ladderInspection = await inspectObjectiveLadderWithdrawalInTx(
      ctx,
      userId,
      scope.learningVoid,
      revId,
      objective._id,
      { ladderCache, checkCache },
    )
    const ladder = ladderInspection.ladder
    if (ladderInspection.withdrawn || ladderInspection.overflow) {
      availability = 'source_withdrawn_suppressed'
      bootstrapWithdrawnDetected = true
    }
    else if (
      ladderInspection.duplicateLadder
      || ladderInspection.scopeMismatch
      || (ladder !== null && (
        ladder.evidenceAvailability !== 'available'
        || ladder.revokedAtUtcMs !== undefined
        || (ladder.teachingEpochPin !== undefined && teachingAuth.status === 'treatment' && (
          ladder.teachingEpochPin.epochId !== teachingAuth.ref.epochId
          || ladder.teachingEpochPin.digest !== teachingAuth.ref.digest
        ))
      ))
    ) {
      availability = 'evidence_unavailable'
    }

    const objectiveSourceLinks = await ctx.db
      .query('learnObjectiveSources')
      .withIndex('by_userId_and_objectiveId_and_sourceSnapshotId', q => q.eq('userId', userId).eq('objectiveId', objective._id))
      .take(PHASE_F_BOOTSTRAP_LIMITS.maxObjectiveSourcesPerObjective + 1)
    const sourceDependencies: PhaseFSourceDependency[] = []
    const sourceCanonicalUrls: string[] = []
    const sourceSnapshotIds: Id<'learnSourceSnapshots'>[] = []
    const seenUrls = new Set<string>()
    const seenSnapIds = new Set<string>()

    if (objectiveSourceLinks.length > PHASE_F_BOOTSTRAP_LIMITS.maxObjectiveSourcesPerObjective) {
      availability = 'source_withdrawn_suppressed'
      bootstrapWithdrawnDetected = true
    }
    else {
      for (const link of objectiveSourceLinks) {
        if (hasStoredPilotScope(link)) continue
        const snapStatus = await verifySourceSnapshotLiveInTx(ctx, userId, scope.learningVoid, link.sourceSnapshotId, checkCache)
        if (!snapStatus.ok) {
          availability = 'source_withdrawn_suppressed'
          bootstrapWithdrawnDetected = true
          break
        }
        const snap = await ctx.db.get(link.sourceSnapshotId)
        if (!snap || snap.userId !== userId || snap.learningVoidId !== scope.learningVoid._id || hasStoredPilotScope(snap)) {
          availability = 'source_withdrawn_suppressed'
          bootstrapWithdrawnDetected = true
          break
        }
        const identity = await ctx.db.get(snap.sourceIdentityId)
        if (!identity || identity.userId !== userId || identity.learningVoidId !== scope.learningVoid._id || hasStoredPilotScope(identity)) {
          availability = 'source_withdrawn_suppressed'
          bootstrapWithdrawnDetected = true
          break
        }
        const snapKey = String(snap._id)
        if (!seenSnapIds.has(snapKey)) {
          seenSnapIds.add(snapKey)
          sourceSnapshotIds.push(snap._id)
        }
        const publicUrl = resolveBootstrapPublicSourceUrl(identity, snap)
        if (publicUrl !== null) {
          let liveAuth = liveAuthorityByUrl.get(publicUrl)
          if (!liveAuth) {
            const pathAuth = await readAuthority(ctx, publicUrl)
            const reprAuth = await readRepresentationAuthority(ctx, publicUrl, pathAuth?.cache ?? null)
            liveAuth = !pathAuth || !reprAuth
              ? { canonicalUrl: publicUrl, pathRightsRevision: 0, representationRightsRevision: 0, denied: true }
              : { canonicalUrl: publicUrl, pathRightsRevision: pathAuth.revision, representationRightsRevision: reprAuth.revision, denied: pathAuth.denied || reprAuth.denied }
            liveAuthorityByUrl.set(publicUrl, liveAuth)
          }
          if (liveAuth.denied || isVoidUrlWithdrawn(publicUrl)) {
            availability = 'source_withdrawn_suppressed'
            bootstrapWithdrawnDetected = true
            break
          }
          if (!seenUrls.has(publicUrl) && sourceDependencies.length < PHASE_F_PLANNER_LIMITS.maxSourceDependencies) {
            seenUrls.add(publicUrl)
            sourceCanonicalUrls.push(publicUrl)
            sourceDependencies.push({
              canonicalUrl: publicUrl,
              sourceSnapshotId: toContractStableId(snapKey),
            })
          }
        }
      }
    }

    const masteryRung: PhaseFMasteryLadderRung = ladder !== null && PHASE_F_LADDER_RUNG_SET.has(ladder.rung)
      ? (ladder.rung as PhaseFMasteryLadderRung)
      : 'unseen'
    const recentUnassistedAttempts = ladder !== null
      ? Math.min(PHASE_F_PLANNER_LIMITS.maxRecentAttempts, ladder.independentBasis.length + ladder.retainedBasis.length)
      : 0
    const recentAssistedAttempts = ladder !== null && ladder.practisingEvidenceSubmissionId !== undefined ? 1 : 0
    const lastPracticeAtMs = ladder !== null
      ? (ladder.lastVerifiedResultAtUtcMs ?? ladder.practisingAtUtcMs ?? ladder.lastTeachingOrHelpAtUtcMs ?? null)
      : null
    const daysSinceLastPractice = lastPracticeAtMs !== null && evaluatedAtMs >= lastPracticeAtMs
      ? Math.min(PHASE_F_PLANNER_LIMITS.maxDaysSinceLastPractice, Math.max(0, Math.floor((evaluatedAtMs - lastPracticeAtMs) / 86_400_000)))
      : null
    const hasActiveMisconception = masteryRung === 'needs_review'
    const capturedAtMs = Math.max(evaluatedAtMs, ladder?.updatedAt ?? 0)
    const evidenceDigest = (await privacyDigest([
      'phase-f-bootstrap-evidence:v1',
      String(scope.learningVoid._id),
      String(revId),
      String(objective._id),
      milestoneRevisionId ?? 'none',
      masteryRung,
      teachingEpochId,
      ...sourceSnapshotIds.map(String).sort(),
      ...sourceCanonicalUrls.slice().sort(),
    ])).slice(7)

    if (availability !== 'available') {
      bootstrapCandidates.push({
        objectiveId: objective._id,
        milestoneId,
        milestoneRevisionId,
        preregistrationId,
        sourceCanonicalUrls: [],
        sourceSnapshotIds: [],
        evidenceDigest,
        availability,
        snapshot: null,
        snapshotJson: null,
      })
      continue
    }

    const contractObjId = toContractStableId(String(objective._id))
    const candidateSnapshot: PhaseFPlannerSnapshot = phaseFPlannerSnapshotSchema.parse({
      policyVersion: LEARN_M4_PHASE_F_PLANNER_POLICY_VERSION,
      teachingEpochId,
      opportunityId: assertSafeStableId(`boot:${contractRevId.slice(0, 48)}:${contractObjId.slice(0, 48)}`, 'opportunityId'),
      conceptId: assertSafeStableId(`obj:${contractObjId.slice(0, 110)}`, 'conceptId'),
      masteryRung,
      evidenceAvailability: 'available',
      recentUnassistedAttempts,
      recentAssistedAttempts,
      daysSinceLastPractice,
      hasActiveMisconception,
      activeInteractiveLabAvailable: false,
      evidenceDigest,
      capturedAtMs,
      sourceDependencies,
    })
    const previewDecision = derivePhaseFNextMove(candidateSnapshot, { enabled: true })
    if (previewDecision.status !== 'planned') {
      bootstrapCandidates.push({
        objectiveId: objective._id,
        milestoneId,
        milestoneRevisionId,
        preregistrationId,
        sourceCanonicalUrls: [],
        sourceSnapshotIds: [],
        evidenceDigest,
        availability: 'evidence_unavailable',
        snapshot: null,
        snapshotJson: null,
      })
      continue
    }

    bootstrapCandidates.push({
      objectiveId: objective._id,
      milestoneId,
      milestoneRevisionId,
      preregistrationId,
      sourceCanonicalUrls,
      sourceSnapshotIds,
      evidenceDigest,
      availability: 'available',
      snapshot: candidateSnapshot,
      snapshotJson: serializeCanonicalPhaseFJson(candidateSnapshot),
      ...(teachingAuth.status === 'treatment' ? { teachingEpochBinding: teachingAuth.ref } : {}),
    })
  }

  return { bootstrapCandidates, bootstrapWithdrawnDetected }
}

const INVALID_OPPORTUNITY_PHASES = new Set<string>(['invalid', 'cancelled', 'abandoned'])
const INVALID_STUDY_SESSION_STATUSES = new Set<string>(['missed', 'cancelled', 'blocked', 'generation_failed', 'needs_reschedule'])
const INVALID_THREAD_ACTIVITY_STATUSES = new Set<string>(['blocked', 'replaced', 'reconciling'])

const pinStatusFromLive = (status: { readonly ok: boolean, readonly overflow: boolean }): { readonly status: 'withdrawn' | 'overflow' } =>
  status.overflow ? { status: 'overflow' } : { status: 'withdrawn' }

async function verifyPhaseFDecisionPinsInTx(
  ctx: ReadCtx,
  userId: string,
  scope: {
    readonly learningVoid: VoidAuditRef
    readonly blueprintRevisionId: Id<'learnBlueprintRevisions'>
    readonly objectiveId: Id<'learnObjectives'>
  },
  pins: {
    readonly activityPinId?: string
    readonly submissionPinId?: string
  },
  checkCache: LiveWithdrawalCheckCache = createLiveWithdrawalCheckCache(),
): Promise<{ readonly status: 'ok' } | { readonly status: 'invalid', readonly reason: string } | { readonly status: 'withdrawn' } | { readonly status: 'overflow' }> {
  if (pins.activityPinId === undefined && pins.submissionPinId === undefined) {
    return { status: 'ok' }
  }

  type MatchedActivity =
    | { readonly kind: 'opportunity', readonly opp: Doc<'learnAssessmentOpportunities'> }
    | { readonly kind: 'session', readonly session: Doc<'studySessions'> }
    | { readonly kind: 'thread_activity', readonly act: Doc<'learningThreadActivities'> }

  let matchedActivity: MatchedActivity | null = null
  let deferredActivityInvalidReason: string | null = null

  if (pins.activityPinId !== undefined) {
    const oppId = ctx.db.normalizeId('learnAssessmentOpportunities', pins.activityPinId)
    if (oppId) {
      const opp = await ctx.db.get(oppId)
      if (
        !opp
        || opp.userId !== userId
        || hasStoredPilotScope(opp)
        || opp.learningVoidId !== scope.learningVoid._id
        || opp.blueprintRevisionId !== scope.blueprintRevisionId
        || opp.objectiveId !== scope.objectiveId
      ) {
        return { status: 'invalid', reason: 'originalActivityPinId does not reference a valid owned assessment opportunity in this objective scope' }
      }
      if (opp.assessmentPins.kind === 'measurement') {
        const itemStatus = await verifyMeasurementItemLiveInTx(
          ctx,
          userId,
          scope.learningVoid,
          opp.assessmentPins.itemPins.itemId,
          checkCache,
          { requireMatchingVoid: true },
        )
        if (!itemStatus.ok) return pinStatusFromLive(itemStatus)
      }
      if (opp.contextPins.kind === 'session') {
        const contentStatus = await verifySessionContentLiveInTx(ctx, userId, scope.learningVoid, opp.contextPins.sessionContentId, checkCache)
        if (!contentStatus.ok) return pinStatusFromLive(contentStatus)
      }
      if (opp.submissionId !== undefined) {
        const subStatus = await verifySubmissionEvidenceLiveInTx(ctx, userId, scope.learningVoid, opp.submissionId, checkCache, { ignoreSelfInvalidation: true })
        if (!subStatus.ok) return pinStatusFromLive(subStatus)
        const linkedResp = await ctx.db.get(opp.submissionId)
        if (linkedResp && (linkedResp.evidenceStatus !== 'available' || linkedResp.invalidatedAt !== undefined)) {
          deferredActivityInvalidReason ??= 'originalActivityPinId does not reference a valid owned assessment opportunity in this objective scope'
        }
      }
      if (opp.authoritativeAttemptId !== undefined) {
        const attStatus = await verifyLegacyAttemptLiveInTx(ctx, userId, scope.learningVoid, opp.authoritativeAttemptId, checkCache)
        if (!attStatus.ok) return pinStatusFromLive(attStatus)
      }
      if (
        opp.evidenceStatus !== 'available'
        || opp.invalidatedAt !== undefined
        || INVALID_OPPORTUNITY_PHASES.has(opp.phase)
      ) {
        deferredActivityInvalidReason ??= 'originalActivityPinId does not reference a valid owned assessment opportunity in this objective scope'
      }
      matchedActivity = { kind: 'opportunity', opp }
    }
    else {
      const sessionId = ctx.db.normalizeId('studySessions', pins.activityPinId)
      if (sessionId) {
        const session = await ctx.db.get(sessionId)
        const planRev = session ? await ctx.db.get(session.studyPlanRevisionId) : null
        if (
          !session
          || !planRev
          || session.userId !== userId
          || planRev.userId !== userId
          || hasStoredPilotScope(session)
          || hasStoredPilotScope(planRev)
          || planRev.learningVoidId !== scope.learningVoid._id
          || planRev.blueprintRevisionId !== scope.blueprintRevisionId
          || session.primaryObjectiveId !== scope.objectiveId
          || INVALID_STUDY_SESSION_STATUSES.has(session.status)
        ) {
          return { status: 'invalid', reason: 'originalActivityPinId does not reference a valid owned study session in this objective scope' }
        }
        if (session.startedSessionContentId !== undefined) {
          const contentStatus = await verifySessionContentLiveInTx(ctx, userId, scope.learningVoid, session.startedSessionContentId, checkCache)
          if (!contentStatus.ok) return pinStatusFromLive(contentStatus)
        }
        if (session.assessmentOpportunityId !== undefined) {
          const linkedOpp = await ctx.db.get(session.assessmentOpportunityId)
          if (
            !linkedOpp
            || linkedOpp.userId !== userId
            || hasStoredPilotScope(linkedOpp)
            || linkedOpp.learningVoidId !== scope.learningVoid._id
            || linkedOpp.blueprintRevisionId !== scope.blueprintRevisionId
            || linkedOpp.objectiveId !== scope.objectiveId
          ) {
            return { status: 'invalid', reason: 'Study session assessment opportunity binding is invalid' }
          }
          if (linkedOpp.assessmentPins.kind === 'measurement') {
            const itemStatus = await verifyMeasurementItemLiveInTx(
              ctx,
              userId,
              scope.learningVoid,
              linkedOpp.assessmentPins.itemPins.itemId,
              checkCache,
              { requireMatchingVoid: true },
            )
            if (!itemStatus.ok) return pinStatusFromLive(itemStatus)
          }
          if (linkedOpp.contextPins.kind === 'session') {
            const contentStatus = await verifySessionContentLiveInTx(ctx, userId, scope.learningVoid, linkedOpp.contextPins.sessionContentId, checkCache)
            if (!contentStatus.ok) return pinStatusFromLive(contentStatus)
          }
          if (linkedOpp.submissionId !== undefined) {
            const subStatus = await verifySubmissionEvidenceLiveInTx(ctx, userId, scope.learningVoid, linkedOpp.submissionId, checkCache, { ignoreSelfInvalidation: true })
            if (!subStatus.ok) return pinStatusFromLive(subStatus)
            const linkedResp = await ctx.db.get(linkedOpp.submissionId)
            if (linkedResp && (linkedResp.evidenceStatus !== 'available' || linkedResp.invalidatedAt !== undefined)) {
              deferredActivityInvalidReason ??= 'Study session assessment opportunity binding is invalid'
            }
          }
          if (linkedOpp.authoritativeAttemptId !== undefined) {
            const attStatus = await verifyLegacyAttemptLiveInTx(ctx, userId, scope.learningVoid, linkedOpp.authoritativeAttemptId, checkCache)
            if (!attStatus.ok) return pinStatusFromLive(attStatus)
          }
          if (
            linkedOpp.evidenceStatus !== 'available'
            || linkedOpp.invalidatedAt !== undefined
            || INVALID_OPPORTUNITY_PHASES.has(linkedOpp.phase)
          ) {
            deferredActivityInvalidReason ??= 'Study session assessment opportunity binding is invalid'
          }
        }
        matchedActivity = { kind: 'session', session }
      }
      else {
        const actId = ctx.db.normalizeId('learningThreadActivities', pins.activityPinId)
        if (!actId) {
          return { status: 'invalid', reason: 'originalActivityPinId must reference an authoritative server activity record' }
        }
        const act = await ctx.db.get(actId)
        if (
          !act
          || act.userId !== userId
          || hasStoredPilotScope(act)
          || act.learningVoidId !== scope.learningVoid._id
          || act.blueprintRevisionId !== scope.blueprintRevisionId
          || act.objectiveId !== scope.objectiveId
          || INVALID_THREAD_ACTIVITY_STATUSES.has(act.status)
        ) {
          return { status: 'invalid', reason: 'originalActivityPinId does not reference a valid owned learning activity in this objective scope' }
        }
        if (act.sessionContentId !== null) {
          const contentStatus = await verifySessionContentLiveInTx(ctx, userId, scope.learningVoid, act.sessionContentId, checkCache)
          if (!contentStatus.ok) return pinStatusFromLive(contentStatus)
        }
        matchedActivity = { kind: 'thread_activity', act }
      }
    }
  }

  if (pins.submissionPinId !== undefined) {
    const respId = ctx.db.normalizeId('learnResponses', pins.submissionPinId)
    if (respId) {
      const resp = await ctx.db.get(respId)
      if (
        !resp
        || resp.userId !== userId
        || hasStoredPilotScope(resp)
        || resp.scopeKind !== 'v2'
        || resp.learningVoidId !== scope.learningVoid._id
        || resp.blueprintRevisionId !== scope.blueprintRevisionId
        || resp.objectiveId !== scope.objectiveId
      ) {
        return { status: 'invalid', reason: 'originalSubmissionPinId does not reference a valid owned submission in this objective scope' }
      }
      if (matchedActivity) {
        if (matchedActivity.kind === 'opportunity') {
          if (!('assessmentOpportunityId' in resp) || resp.assessmentOpportunityId !== matchedActivity.opp._id) {
            return { status: 'invalid', reason: 'originalSubmissionPinId is not associated with the pinned assessment opportunity' }
          }
        }
        else if (matchedActivity.kind === 'session') {
          const matchesSession = 'contextPins' in resp && resp.contextPins.kind === 'session' && resp.contextPins.studySessionId === matchedActivity.session._id
          const matchesSessionOpp = matchedActivity.session.assessmentOpportunityId !== undefined
            && 'assessmentOpportunityId' in resp
            && resp.assessmentOpportunityId === matchedActivity.session.assessmentOpportunityId
          if (!matchesSession && !matchesSessionOpp) {
            return { status: 'invalid', reason: 'originalSubmissionPinId is not associated with the pinned study session' }
          }
        }
        else {
          const matchesCanvas = 'contextPins' in resp && resp.contextPins.kind === 'session' && resp.contextPins.canvas?.activityId === matchedActivity.act._id
          if (!matchesCanvas) {
            return { status: 'invalid', reason: 'originalSubmissionPinId is not associated with the pinned learning activity' }
          }
        }
      }
      if ('assessmentPins' in resp && resp.assessmentPins.kind === 'measurement') {
        const itemStatus = await verifyMeasurementItemLiveInTx(
          ctx,
          userId,
          scope.learningVoid,
          resp.assessmentPins.itemPins.itemId,
          checkCache,
          { requireMatchingVoid: true },
        )
        if (!itemStatus.ok) return pinStatusFromLive(itemStatus)
      }
      const subStatus = await verifySubmissionEvidenceLiveInTx(ctx, userId, scope.learningVoid, resp._id, checkCache, { ignoreSelfInvalidation: true })
      if (!subStatus.ok) return pinStatusFromLive(subStatus)
      if (resp.evidenceStatus !== 'available' || resp.invalidatedAt !== undefined) {
        return { status: 'invalid', reason: 'originalSubmissionPinId does not reference a valid owned submission in this objective scope' }
      }
    }
    else {
      const attId = ctx.db.normalizeId('masteryAttempts', pins.submissionPinId)
      if (!attId) {
        return { status: 'invalid', reason: 'originalSubmissionPinId must reference an authoritative server submission record' }
      }
      const att = await ctx.db.get(attId)
      if (
        !att
        || att.userId !== userId
        || hasStoredPilotScope(att)
        || att.blueprintRevisionId !== scope.blueprintRevisionId
        || att.objectiveId !== scope.objectiveId
      ) {
        return { status: 'invalid', reason: 'originalSubmissionPinId does not reference a valid owned mastery attempt in this objective scope' }
      }
      if (matchedActivity) {
        if (matchedActivity.kind === 'opportunity') {
          const matchesOpp = matchedActivity.opp.authoritativeAttemptId === att._id
            || (att.submissionId !== undefined && matchedActivity.opp.submissionId === att.submissionId)
          if (!matchesOpp) {
            return { status: 'invalid', reason: 'originalSubmissionPinId is not associated with the pinned assessment opportunity' }
          }
        }
        else if (matchedActivity.kind === 'session') {
          if (att.studySessionId !== matchedActivity.session._id) {
            return { status: 'invalid', reason: 'originalSubmissionPinId is not associated with the pinned study session' }
          }
        }
        else {
          if (att.sessionContentId === undefined || att.sessionContentId !== matchedActivity.act.sessionContentId) {
            return { status: 'invalid', reason: 'originalSubmissionPinId is not associated with the pinned learning activity' }
          }
        }
      }
      const attStatus = await verifyLegacyAttemptLiveInTx(ctx, userId, scope.learningVoid, att._id, checkCache)
      if (!attStatus.ok) return pinStatusFromLive(attStatus)
    }
  }

  if (deferredActivityInvalidReason !== null) {
    return { status: 'invalid', reason: deferredActivityInvalidReason }
  }

  return { status: 'ok' }
}

async function evaluateObjectiveLadderAvailabilityInTx(
  ctx: ReadCtx,
  userId: string,
  learningVoid: VoidAuditRef,
  blueprintRevisionId: Id<'learnBlueprintRevisions'>,
  objectiveId: Id<'learnObjectives'>,
  snapshot?: PhaseFPlannerSnapshot,
  teachingAuth?: ResolvedTeachingAuthority,
  ladderCache?: Map<string, Doc<'learnMasteryLadderRecords'>[] | null>,
  checkCache?: LiveWithdrawalCheckCache,
): Promise<{ readonly availability: PhaseFEvidenceAvailability, readonly suppressed: boolean }> {
  const inspection = await inspectObjectiveLadderWithdrawalInTx(
    ctx,
    userId,
    learningVoid,
    blueprintRevisionId,
    objectiveId,
    { ladderCache, checkCache },
  )
  if (inspection.duplicateLadder || inspection.scopeMismatch) {
    return { availability: 'evidence_unavailable', suppressed: false }
  }
  if (!inspection.ladder) return { availability: 'available', suppressed: false }
  const ladder = inspection.ladder
  if (inspection.withdrawn || inspection.overflow) {
    return { availability: 'source_withdrawn_suppressed', suppressed: true }
  }
  if (
    ladder.evidenceAvailability === 'evidence_unavailable'
    || ladder.evidenceAvailability === 'inventory_unavailable'
    || ladder.evidenceAvailability === 'reconciliation_pending'
  ) {
    return { availability: 'evidence_unavailable', suppressed: false }
  }
  if (snapshot && (
    ladder.evidenceAvailability === 'stale'
    || ladder.revokedAtUtcMs !== undefined
    || ladder.rung !== snapshot.masteryRung
    || ladder.updatedAt > snapshot.capturedAtMs
    || (ladder.teachingEpochPin !== undefined && teachingAuth?.status === 'treatment' && (
      ladder.teachingEpochPin.epochId !== teachingAuth.ref.epochId
      || ladder.teachingEpochPin.digest !== teachingAuth.ref.digest
    ))
  )) {
    return { availability: 'stale', suppressed: false }
  }
  return { availability: 'available', suppressed: false }
}
async function isAnyObjectiveLadderSuppressedInTx(
  ctx: ReadCtx,
  userId: string,
  learningVoid: VoidAuditRef,
  targets: readonly { readonly blueprintRevisionId: Id<'learnBlueprintRevisions'>, readonly objectiveId: Id<'learnObjectives'> }[],
  checkCache: LiveWithdrawalCheckCache = createLiveWithdrawalCheckCache(),
): Promise<boolean> {
  for (const target of targets) {
    const ladderEval = await evaluateObjectiveLadderAvailabilityInTx(
      ctx,
      userId,
      learningVoid,
      target.blueprintRevisionId,
      target.objectiveId,
      undefined,
      undefined,
      undefined,
      checkCache,
    )
    if (ladderEval.suppressed) return true
  }
  return false
}

function safeParseStoredDecisionRow(row: Doc<'learnM4PhaseFNextMoveDecisions'>) {
  const snapshotRaw = parseJsonPreDb(row.snapshotJson, 'Stored Phase F snapshot'); const decisionRaw = parseJsonPreDb(row.decisionJson, 'Stored Phase F decision')
  const snapParsed = phaseFPlannerSnapshotSchema.safeParse(snapshotRaw); const decParsed = phaseFPlannedMoveDecisionSchema.safeParse(decisionRaw)
  return { snapshotRaw, decisionRaw, snapshot: snapParsed.success ? (snapParsed.data as PhaseFPlannerSnapshot) : null, decision: decParsed.success ? (decParsed.data as PhaseFPlannedMoveDecision) : null, declaredUrls: normalizeUniqueUrls([...(snapParsed.success ? snapParsed.data.sourceDependencies.map(d => d.canonicalUrl) : []), ...(decParsed.success ? decParsed.data.sourceDependencies.map(d => d.canonicalUrl) : [])]) }
}
const tryParseStoredDecisionRow = (row: Doc<'learnM4PhaseFNextMoveDecisions'>) => { try { return safeParseStoredDecisionRow(row) } catch { return null } }
const getCached = async <T>(cache: Map<string, T | null> | undefined, key: string, load: () => Promise<T | null>): Promise<T | null> => { const hit = cache?.get(key); if (hit !== undefined) return hit; const val = await load(); cache?.set(key, val); return val }
const isRowSuppressed = (row: { sourceCanonicalUrls: readonly string[], sourceAuthorityPins?: readonly PhaseFSourceAuthorityPin[], rightsDependent: boolean }, live: ReadonlyMap<string, LiveCanonicalUrlAuthority>, withdrawn: ReadonlySet<string>, extraUrls: readonly string[] = []) => {
  const urls = extraUrls.length > 0 ? normalizeUniqueUrls([...row.sourceCanonicalUrls, ...extraUrls]) : row.sourceCanonicalUrls
  return evaluateRowWithdrawnUrls(urls, row.sourceAuthorityPins, live, withdrawn).size > 0 || (row.rightsDependent && urls.length === 0)
}
async function loadAssignmentChainInTx(ctx: ReadCtx, userId: string, learningVoidId: Id<'learningVoids'>, startRow: Doc<'learnM4PhaseFMilestoneAssignments'>, cache?: Map<string, Doc<'learnM4PhaseFMilestoneAssignments'> | null>): Promise<{ readonly complete: boolean, readonly rows: Doc<'learnM4PhaseFMilestoneAssignments'>[] }> {
  const rows: Doc<'learnM4PhaseFMilestoneAssignments'>[] = [startRow]; const seen = new Set<string>([startRow.milestoneRevisionId]); let cur = startRow; let depth = 0
  while (cur.parentMilestoneRevisionId !== undefined) {
    if (depth >= M4_PHASE_F_BOUNDED_LIMITS.maxAncestorDepth || seen.has(cur.parentMilestoneRevisionId)) return { complete: false, rows }
    const parent = await getCached(cache, `${cur.analysisVersion}:${cur.parentMilestoneRevisionId}`, () => findAssignmentByRevInTx(ctx, userId, cur.parentMilestoneRevisionId!, cur.analysisVersion))
    if (!parent || parent.learningVoidId !== learningVoidId) return { complete: false, rows }
    seen.add(parent.milestoneRevisionId); rows.push(parent); cur = parent; depth += 1
  }
  return { complete: true, rows }
}
async function evaluateStoredDecisionLiveInTx(
  ctx: ReadCtx,
  userId: string,
  learningVoid: VoidAuditRef,
  row: Doc<'learnM4PhaseFNextMoveDecisions'>,
  parsed: ReturnType<typeof safeParseStoredDecisionRow>,
  rowUrls: readonly string[],
  liveAuthorityByUrl: ReadonlyMap<string, LiveCanonicalUrlAuthority>,
  voidWithdrawnUrls: ReadonlySet<string>,
  ladderCache?: Map<string, Doc<'learnMasteryLadderRecords'>[] | null>,
  checkCache: LiveWithdrawalCheckCache = createLiveWithdrawalCheckCache(),
) {
  const rowWithdrawn = evaluateRowWithdrawnUrls(rowUrls, row.sourceAuthorityPins, liveAuthorityByUrl, voidWithdrawnUrls)
  const snapDepsWithdrawn = parsed.snapshot ? await hasWithdrawnSnapshotDepsInTx(ctx, userId, learningVoid, parsed.snapshot.sourceDependencies, checkCache) : false
  const objSourcesWithdrawn = await hasWithdrawnObjectiveSourcesInTx(ctx, userId, learningVoid, row.objectiveId, checkCache)
  const ladderSuppressed = (await evaluateObjectiveLadderAvailabilityInTx(ctx, userId, learningVoid, row.blueprintRevisionId, row.objectiveId, undefined, undefined, ladderCache, checkCache)).suppressed
  const pinCheck = await verifyPhaseFDecisionPinsInTx(
    ctx,
    userId,
    { learningVoid, blueprintRevisionId: row.blueprintRevisionId, objectiveId: row.objectiveId },
    { activityPinId: row.originalActivityPinId, submissionPinId: row.originalSubmissionPinId },
    checkCache,
  )
  const pinsWithdrawn = pinCheck.status === 'withdrawn'
  const pinsOverflow = pinCheck.status === 'overflow'
  const pinsInvalid = pinCheck.status === 'invalid'
  const isSuppressed = rowWithdrawn.size > 0 || snapDepsWithdrawn || objSourcesWithdrawn || ladderSuppressed || pinsWithdrawn || pinsOverflow || (row.rightsDependent && rowUrls.length === 0)
  const effectiveWithdrawn = isSuppressed ? new Set([...rowWithdrawn, ...rowUrls]) : rowWithdrawn
  let replay: PhaseFReplayResult | null = null
  if (!isSuppressed) { try { replay = replayPhaseFNextMoveDecision(parsed.snapshotRaw, parsed.decisionRaw, { withdrawnCanonicalUrls: effectiveWithdrawn }) } catch { replay = null } }
  return { isSuppressed, pinsWithdrawn, pinsOverflow, pinsInvalid, effectiveWithdrawn, replay }
}
async function resolveLiveDecisionAuthorityAndEvidenceInTx(
  ctx: ReadCtx, userId: string, scope: { learningVoid: Doc<'learningVoids'>, blueprintRevision: Doc<'learnBlueprintRevisions'> },
  row: Doc<'learnM4PhaseFNextMoveDecisions'>, snapshot: PhaseFPlannerSnapshot, isSuppressed: boolean, teachingAuth: ResolvedTeachingAuthority,
  opts?: { readonly liveEvidenceAvailability?: PhaseFEvidenceAvailability, readonly liveTeachingEpochId?: string, readonly objCache?: Map<string, Doc<'learnObjectives'> | null>, readonly ladderCache?: Map<string, Doc<'learnMasteryLadderRecords'>[] | null>, readonly checkCache?: LiveWithdrawalCheckCache, readonly pinsInvalid?: boolean },
): Promise<{ readonly liveAuthorityValid: boolean, readonly liveEvidenceAvailability: PhaseFEvidenceAvailability, readonly liveTeachingEpochId: string, readonly ladderSuppressed: boolean }> {
  const fallbackEpoch = teachingAuth.status === 'treatment' ? teachingAuth.ref.epochId : snapshot.teachingEpochId
  if (isSuppressed) return { liveAuthorityValid: false, liveEvidenceAvailability: 'source_withdrawn_suppressed', liveTeachingEpochId: fallbackEpoch, ladderSuppressed: false }
  const rowBinding = parseStoredTeachingRef(row.teachingEpochBinding)
  const rowRef = rowBinding.kind === 'present' ? toStoredLearnTeachingExecutionRef(rowBinding.ref) : undefined
  let liveAuthorityValid = !opts?.pinsInvalid && teachingAuth.status !== 'invalid' && (rowBinding.kind === 'absent' || (rowRef !== undefined && rowRef.epochId === snapshot.teachingEpochId && isApprovedTreatmentRef(rowRef)))
  let liveTeachingEpochId = opts?.liveTeachingEpochId ?? fallbackEpoch
  if (liveAuthorityValid && teachingAuth.status !== 'invalid' && !sameOptionalTeachingRef(rowRef, teachingAuth.ref)) {
    if (row.workState !== 'unstarted' || (rowRef !== undefined && (teachingAuth.status === 'baseline' || teachingAuth.ref.epochId === rowRef.epochId)) || (rowRef === undefined && teachingAuth.status === 'treatment' && teachingAuth.ref.epochId === snapshot.teachingEpochId)) liveAuthorityValid = false
    else if (teachingAuth.status === 'treatment') liveTeachingEpochId = teachingAuth.ref.epochId
  }
  const objective = await getCached(opts?.objCache, String(row.objectiveId), () => ctx.db.get(row.objectiveId))
  if (!objective || objective.userId !== userId || objective.blueprintRevisionId !== row.blueprintRevisionId || hasStoredPilotScope(objective)) return { liveAuthorityValid: false, liveEvidenceAvailability: 'evidence_unavailable', liveTeachingEpochId, ladderSuppressed: false }
  const ladderEval = await evaluateObjectiveLadderAvailabilityInTx(ctx, userId, scope.learningVoid, row.blueprintRevisionId, row.objectiveId, snapshot, teachingAuth, opts?.ladderCache, opts?.checkCache)
  let serverAvail: PhaseFEvidenceAvailability = ladderEval.availability
  if (serverAvail === 'available' && (scope.blueprintRevision.status === 'superseded' || (scope.learningVoid.activeBlueprintRevisionId !== undefined && scope.learningVoid.activeBlueprintRevisionId !== row.blueprintRevisionId) || (row.workState === 'unstarted' && row.invalidatedReason !== undefined))) serverAvail = 'stale'
  const liveEvidenceAvailability: PhaseFEvidenceAvailability = opts?.liveEvidenceAvailability && AVAILABILITY_RANK[opts.liveEvidenceAvailability] > AVAILABILITY_RANK[serverAvail] ? opts.liveEvidenceAvailability : serverAvail
  return { liveAuthorityValid: liveAuthorityValid && !ladderEval.suppressed, liveEvidenceAvailability, liveTeachingEpochId, ladderSuppressed: ladderEval.suppressed }
}

export const getPhaseFPlannerState = query({
  args: { learningVoidId: v.id('learningVoids'), blueprintRevisionId: v.optional(v.id('learnBlueprintRevisions')) },
  handler: async (ctx, args): Promise<PhaseFPlannerStateResult | null> => {
    const nextMoveEnabled = isPhaseFNextMovePlannerEnabled(); const sequencingEnabled = isPhaseFMilestoneSequencingExperimentEnabled()
    if (!nextMoveEnabled && !sequencingEnabled) return null
    const userId = await requireLearnV2QueryAccess(ctx)
    return await withLearnReadBudget(ctx, async (budgetCtx) => {
      const scope = await resolveOwnedPhaseFScopeInTx(budgetCtx, userId, args.learningVoidId, args.blueprintRevisionId); if (!scope) return null
      const vid = scope.learningVoid._id; const revId = scope.blueprintRevision._id
      const teachingAuth = resolveAuthoritativeTeachingExecution(scope.ownerRow, scope.learningVoid, scope.blueprintRevision)
      const [decisionsRaw, assignmentsRaw, exposuresRaw] = await Promise.all([
        nextMoveEnabled ? budgetCtx.db.query('learnM4PhaseFNextMoveDecisions').withIndex('by_userId_and_learningVoidId_and_blueprintRevisionId', q => q.eq('userId', userId).eq('learningVoidId', vid).eq('blueprintRevisionId', revId)).take(M4_PHASE_F_BOUNDED_LIMITS.maxDecisionsPerVoid + 1) : Promise.resolve([] as Doc<'learnM4PhaseFNextMoveDecisions'>[]),
        sequencingEnabled ? budgetCtx.db.query('learnM4PhaseFMilestoneAssignments').withIndex('by_userId_and_learningVoidId_and_blueprintRevisionId', q => q.eq('userId', userId).eq('learningVoidId', vid).eq('blueprintRevisionId', revId)).take(M4_PHASE_F_BOUNDED_LIMITS.maxAssignmentsPerVoid + 1) : Promise.resolve([] as Doc<'learnM4PhaseFMilestoneAssignments'>[]),
        sequencingEnabled ? budgetCtx.db.query('learnM4PhaseFDeliveredExposures').withIndex('by_userId_and_learningVoidId_and_blueprintRevisionId', q => q.eq('userId', userId).eq('learningVoidId', vid).eq('blueprintRevisionId', revId)).take(M4_PHASE_F_BOUNDED_LIMITS.maxExposuresPerVoid + 1) : Promise.resolve([] as Doc<'learnM4PhaseFDeliveredExposures'>[]),
      ])
      if (decisionsRaw.length > M4_PHASE_F_BOUNDED_LIMITS.maxDecisionsPerVoid || assignmentsRaw.length > M4_PHASE_F_BOUNDED_LIMITS.maxAssignmentsPerVoid || exposuresRaw.length > M4_PHASE_F_BOUNDED_LIMITS.maxExposuresPerVoid) return null

      const candidateUrls: string[] = []
      const parsedDecisions = [...decisionsRaw].sort((a, b) => cmpUpdatedKey(a, b, a.decisionKey, b.decisionKey)).map((row) => {
        const parsed = safeParseStoredDecisionRow(row); const rowUrls = normalizeUniqueUrls([...row.sourceCanonicalUrls, ...parsed.declaredUrls]); candidateUrls.push(...rowPinUrls(row, parsed.declaredUrls)); return { row, parsed, rowUrls }
      })
      const assignmentRevCache = new Map<string, Doc<'learnM4PhaseFMilestoneAssignments'> | null>(assignmentsRaw.map(r => [`${r.analysisVersion}:${r.milestoneRevisionId}`, r]))
      const assignmentKeyCache = new Map<string, Doc<'learnM4PhaseFMilestoneAssignments'> | null>(assignmentsRaw.map(r => [r.assignmentKey, r]))
      const decisionKeyCache = new Map<string, Doc<'learnM4PhaseFNextMoveDecisions'> | null>(decisionsRaw.map(r => [r.decisionKey, r]))
      const objCache = new Map<string, Doc<'learnObjectives'> | null>(); const ladderCache = new Map<string, Doc<'learnMasteryLadderRecords'>[] | null>()
      const parsedAssignments = await Promise.all([...assignmentsRaw].sort((a, b) => cmpUpdatedKey(a, b, a.assignmentKey, b.assignmentKey)).map(async (row) => {
        const chain = await loadAssignmentChainInTx(budgetCtx, userId, vid, row, assignmentRevCache); for (const anc of chain.rows) candidateUrls.push(...rowPinUrls(anc))
        return { row, chain, assignment: phaseFMilestoneAssignmentSchema.parse(parseJsonPreDb(row.assignmentJson, 'Stored Phase F assignment')) }
      }))
      const parsedExposures = await Promise.all([...exposuresRaw].sort((a, b) => cmpUpdatedKey(a, b, a.exposureKey, b.exposureKey)).map(async (row) => {
        candidateUrls.push(...rowPinUrls(row))
        const parentAssign = await getCached(assignmentKeyCache, row.assignmentKey, () => findAssignmentByKeyInTx(budgetCtx, userId, vid, row.assignmentKey))
        const parentAssignChain = parentAssign && parentAssign.learningVoidId === vid ? await loadAssignmentChainInTx(budgetCtx, userId, vid, parentAssign, assignmentRevCache) : null
        if (parentAssignChain) for (const anc of parentAssignChain.rows) candidateUrls.push(...rowPinUrls(anc))
        const cachedDec = row.decisionKey !== undefined ? await getCached(decisionKeyCache, row.decisionKey, () => findDecisionByKeyInTx(budgetCtx, userId, vid, row.decisionKey!)) : null
        const linkedDecRow = cachedDec && cachedDec.learningVoidId === vid ? cachedDec : null; const linkedDecParsed = linkedDecRow ? tryParseStoredDecisionRow(linkedDecRow) : null
        if (linkedDecRow) candidateUrls.push(...rowPinUrls(linkedDecRow, linkedDecParsed?.declaredUrls ?? []))
        return { row, parentAssignChain, linkedDecRow, linkedDecParsed, exposure: validatePhaseFDeliveredExposure(parseJsonPreDb(row.exposureJson, 'Stored Phase F exposure')) }
      }))

      const { liveAuthorityByUrl, voidWithdrawnUrls } = await collectVoidWithdrawalContextInTx(budgetCtx, userId, scope.learningVoid, candidateUrls)
      const checkCache = createLiveWithdrawalCheckCache()
      let withdrawnSourceDetected = voidWithdrawnUrls.size > 0; const decisionSuppressedByKey = new Map<string, boolean>()
      const decisions = await Promise.all(parsedDecisions.map(async ({ row, parsed, rowUrls }) => {
        const { isSuppressed, pinsOverflow, pinsInvalid, effectiveWithdrawn, replay } = await evaluateStoredDecisionLiveInTx(budgetCtx, userId, scope.learningVoid, row, parsed, rowUrls, liveAuthorityByUrl, voidWithdrawnUrls, ladderCache, checkCache)
        const isSuperseded = row.supersededByDecisionKey !== undefined
        const liveEval = parsed.snapshot ? await resolveLiveDecisionAuthorityAndEvidenceInTx(budgetCtx, userId, scope, row, parsed.snapshot, isSuppressed, teachingAuth, { objCache, ladderCache, checkCache, pinsInvalid }) : null
        const effectiveSuppressed = isSuppressed || pinsOverflow || Boolean(liveEval?.ladderSuppressed)
        decisionSuppressedByKey.set(row.decisionKey, effectiveSuppressed || pinsInvalid || !parsed.snapshot)
        if (effectiveSuppressed) withdrawnSourceDetected = true
        let pointOfUse: PhaseFPointOfUseResult | null = null
        if (!isSuperseded && parsed.decision && parsed.snapshot && liveEval) {
          try {
            pointOfUse = evaluatePhaseFDecisionAtPointOfUse({
              decision: parsed.decision, frozenSnapshot: parsed.snapshot, workState: row.workState, liveAuthorityValid: !effectiveSuppressed && !pinsInvalid && replay?.status === 'verified' && liveEval.liveAuthorityValid,
              liveEvidenceAvailability: liveEval.liveEvidenceAvailability, liveEvidenceDigest: parsed.snapshot.evidenceDigest, liveSnapshotDigest: row.snapshotDigest, liveTeachingEpochId: liveEval.liveTeachingEpochId,
              sourceDependencies: parsed.snapshot.sourceDependencies, originalActivityPinId: row.originalActivityPinId ?? null, originalSubmissionPinId: row.originalSubmissionPinId ?? null,
            }, { withdrawnCanonicalUrls: effectiveWithdrawn })
          } catch { pointOfUse = null }
        }
        const isStale = !effectiveSuppressed && !pinsInvalid && !isSuperseded && pointOfUse?.action === 'invalidate_and_replan'
        const withheld = effectiveSuppressed || pinsInvalid || isSuperseded || isStale || replay?.status !== 'verified' || !pointOfUse || pointOfUse.action === 'withhold_unavailable'
        const availability = effectiveSuppressed || pointOfUse?.reasonCode === 'source_withdrawn_suppressed' ? ('source_withdrawn_suppressed' as const) : isSuperseded ? ('superseded' as const) : isStale ? ('stale' as const) : (withheld ? ('evidence_unavailable' as const) : ('available' as const))
        const replayFailReason = replay?.status === 'unavailable' ? replay.reasonCode : undefined
        return {
          decisionId: row._id, decisionKey: row.decisionKey, idempotencyKey: row.idempotencyKey, objectiveId: row.objectiveId, policyVersion: row.policyVersion, snapshotDigest: row.snapshotDigest, workState: row.workState,
          plannedMove: withheld ? null : (row.plannedMove as PhaseFNextMove), reasonCode: effectiveSuppressed ? 'source_withdrawn_suppressed' : isSuperseded ? 'decision_superseded' : (withheld ? (row.invalidatedReason ?? replayFailReason ?? pointOfUse?.reasonCode ?? 'evidence_unavailable') : row.reasonCode),
          availability, decision: withheld ? null : parsed.decision, pointOfUse, replay: effectiveSuppressed ? null : replay,
          originalActivityPinId: withheld ? null : (row.originalActivityPinId ?? null), originalSubmissionPinId: withheld ? null : (row.originalSubmissionPinId ?? null),
          ...(row.replacesDecisionKey !== undefined ? { replacesDecisionKey: row.replacesDecisionKey } : {}), ...(row.supersededByDecisionKey !== undefined ? { supersededByDecisionKey: row.supersededByDecisionKey } : {}),
          awardsMastery: false as const, revision: row.revision, createdAt: row.createdAt, updatedAt: row.updatedAt,
        }
      }))
      const isAssignmentChainSuppressed = async (chain: { readonly complete: boolean, readonly rows: Doc<'learnM4PhaseFMilestoneAssignments'>[] }) => {
        if (!chain.complete || chain.rows.some(r => isRowSuppressed(r, liveAuthorityByUrl, voidWithdrawnUrls))) return true
        for (const node of chain.rows) {
          if (await hasWithdrawnObjectiveSourcesInTx(budgetCtx, userId, scope.learningVoid, node.measurementObjectiveId, checkCache)) return true
          const objLadder = await evaluateObjectiveLadderAvailabilityInTx(budgetCtx, userId, scope.learningVoid, node.blueprintRevisionId, node.measurementObjectiveId, undefined, undefined, ladderCache, checkCache)
          if (objLadder.suppressed) return true
        }
        return false
      }
      const milestoneAssignments = await Promise.all(parsedAssignments.map(async ({ row, chain, assignment }) => {
        const isSuppressed = await isAssignmentChainSuppressed(chain)
        if (isSuppressed) withdrawnSourceDetected = true
        return {
          assignmentId: row._id, assignmentKey: row.assignmentKey, milestoneId: row.milestoneId, milestoneRevisionId: row.milestoneRevisionId, measurementObjectiveId: row.measurementObjectiveId, analysisVersion: row.analysisVersion, arm: row.arm, rootAssignmentKey: row.rootAssignmentKey,
          ...(row.parentMilestoneRevisionId !== undefined ? { parentMilestoneRevisionId: row.parentMilestoneRevisionId } : {}),
          availability: isSuppressed ? ('source_withdrawn_suppressed' as const) : ('available' as const), assignment: isSuppressed ? null : (assignment as PhaseFMilestoneAssignment), awardsMastery: false as const, revision: row.revision, createdAt: row.createdAt, updatedAt: row.updatedAt,
        }
      }))
      const deliveredExposures = await Promise.all(parsedExposures.map(async ({ row, parentAssignChain, linkedDecRow, linkedDecParsed, exposure }) => {
        const selfWithdrawn = isRowSuppressed(row, liveAuthorityByUrl, voidWithdrawnUrls)
        const parentAssignSuppressed = !parentAssignChain || await isAssignmentChainSuppressed(parentAssignChain)
        let linkedDecSuppressed = false
        if (row.decisionKey !== undefined) {
          if (!linkedDecRow || !linkedDecParsed?.snapshot) linkedDecSuppressed = true
          else if (decisionSuppressedByKey.has(row.decisionKey)) linkedDecSuppressed = decisionSuppressedByKey.get(row.decisionKey)!
          else { const evalRes = await evaluateStoredDecisionLiveInTx(budgetCtx, userId, scope.learningVoid, linkedDecRow, linkedDecParsed, normalizeUniqueUrls([...linkedDecRow.sourceCanonicalUrls, ...linkedDecParsed.declaredUrls]), liveAuthorityByUrl, voidWithdrawnUrls, ladderCache, checkCache); linkedDecSuppressed = evalRes.isSuppressed || evalRes.pinsInvalid || evalRes.pinsOverflow; decisionSuppressedByKey.set(row.decisionKey, linkedDecSuppressed) }
        }
        const liveWithdrawn = selfWithdrawn || parentAssignSuppressed || linkedDecSuppressed; const isSuppressed = liveWithdrawn || row.exposureStatus === 'withdrawn_suppressed'
        if (liveWithdrawn) withdrawnSourceDetected = true
        return {
          exposureId: row._id, exposureKey: row.exposureKey, assignmentKey: row.assignmentKey, milestoneRevisionId: row.milestoneRevisionId, ...(row.decisionKey !== undefined ? { decisionKey: row.decisionKey } : {}),
          exposureStatus: isSuppressed ? ('withdrawn_suppressed' as const) : row.exposureStatus, deliveredMove: isSuppressed ? null : exposure.deliveredMove, availability: isSuppressed ? ('source_withdrawn_suppressed' as const) : ('available' as const), exposure: isSuppressed ? null : (exposure as PhaseFDeliveredExposure),
          awardsMastery: false as const, revision: row.revision, createdAt: row.createdAt, updatedAt: row.updatedAt,
        }
      }))
      const evaluatedAtMs = Date.now()
      const { bootstrapCandidates, bootstrapWithdrawnDetected } = await buildPhaseFBootstrapCandidatesInTx(
        budgetCtx,
        userId,
        scope,
        teachingAuth,
        evaluatedAtMs,
        liveAuthorityByUrl,
        voidWithdrawnUrls,
        ladderCache,
        checkCache,
      )
      if (bootstrapWithdrawnDetected) withdrawnSourceDetected = true
      const response = { enabled: true as const, capabilities: { nextMovePlanner: nextMoveEnabled, milestoneSequencingExperiment: sequencingEnabled }, policyVersion: LEARN_M4_PHASE_F_PLANNER_POLICY_VERSION, analysisVersion: LEARN_M4_PHASE_F_EXPERIMENT_ANALYSIS_VERSION, learningVoidId: vid, blueprintRevisionId: revId, withdrawnSourceDetected, awardsMastery: false as const, evaluatedAtMs, decisions, milestoneAssignments, deliveredExposures, bootstrapCandidates }
      assertPhaseFPlannerStandard20Clean(response, 'Phase F planner state response'); return response
    }, null)
  },
})

export const freezeNextMoveDecision = mutation({
  args: {
    learningVoidId: v.id('learningVoids'), blueprintRevisionId: v.optional(v.id('learnBlueprintRevisions')), objectiveId: v.id('learnObjectives'),
    idempotencyKey: v.string(), snapshotJson: v.string(), replacesDecisionKey: v.optional(v.string()),
    teachingEpochBinding: v.optional(v.object({ version: v.literal('learn-v2.teaching-execution.v1'), kind: v.literal('treatment'), epochId: v.string(), digest: v.string() })),
  },
  handler: async (ctx, args): Promise<FreezeNextMoveDecisionResult> => {
    if (!isPhaseFNextMovePlannerEnabled()) return nextMoveDisabledResp()
    const userId = await requireLearnV2MutationAccess(ctx)
    const idempotencyKey = assertSafeStableId(args.idempotencyKey, 'idempotencyKey')
    const replacesDecisionKey = args.replacesDecisionKey !== undefined ? assertSafeStableId(args.replacesDecisionKey, 'replacesDecisionKey') : undefined
    let callerBinding: StoredLearnTeachingExecutionRef | undefined
    if (args.teachingEpochBinding !== undefined) {
      const parsedRef = learnTeachingExecutionRefSchema.safeParse(args.teachingEpochBinding)
      if (!parsedRef.success || !learnTeachingCanonicalDigestSchema.safeParse(args.teachingEpochBinding.digest).success) throw new LearnInputValidationError('teachingEpochBinding must use a canonical teaching execution reference with sha256:<64-hex> digest')
      const storedRef = toStoredLearnTeachingExecutionRef(parsedRef.data)
      if (!isApprovedTreatmentRef(storedRef)) throw new LearnInputValidationError('teachingEpochBinding must reference an approved frozen teaching epoch')
      callerBinding = storedRef
    }
    const rawSnapshot = parseJsonPreDb(args.snapshotJson, 'Phase F planner snapshot')
    assertPhaseFPlannerStandard20Clean([rawSnapshot, idempotencyKey, replacesDecisionKey ?? '', callerBinding?.epochId ?? ''], 'Phase F freezeNextMoveDecision args')
    const parsedSnap = phaseFPlannerSnapshotSchema.safeParse(rawSnapshot)
    if (!parsedSnap.success) throw new LearnInputValidationError(`Phase F planner snapshot validation failed: ${parsedSnap.error.issues[0]?.message ?? 'Invalid snapshot'}`)
    const snapshot = parsedSnap.data
    if (callerBinding && callerBinding.epochId !== snapshot.teachingEpochId) throw new LearnInputValidationError('teachingEpochBinding.epochId must match snapshot.teachingEpochId')
    const snapshotDigest = computePhaseFPlannerSnapshotDigest(snapshot)
    if (snapshot.evidenceAvailability === 'source_withdrawn_suppressed' || snapshot.evidenceAvailability === 'evidence_unavailable') return { ok: false as const, enabled: true as const, reason: snapshot.evidenceAvailability, snapshotDigest, awardsMastery: false as const }

    const scope = await requireOwnedScopeInTx(ctx, userId, args.learningVoidId, args.blueprintRevisionId, args.objectiveId)
    const teachingAuth = resolveAuthoritativeTeachingExecution(scope.ownerRow, scope.learningVoid, scope.blueprintRevision)
    if (teachingAuth.status === 'invalid') throw new LearnAccessError('Teaching epoch authority is invalid or unapproved')
    const effectiveBinding = teachingAuth.ref
    if (callerBinding !== undefined && (!effectiveBinding || !sameTeachingExecutionRef(callerBinding, effectiveBinding))) throw new LearnInputValidationError('teachingEpochBinding does not match authoritative teaching execution reference')
    if (effectiveBinding !== undefined && snapshot.teachingEpochId !== effectiveBinding.epochId) throw new LearnInputValidationError('snapshot.teachingEpochId must match authoritative teaching epoch')

    const existing = await findDecisionByIdemInTx(ctx, userId, scope.learningVoid._id, idempotencyKey)
    if (existing) {
      if (existing.blueprintRevisionId !== scope.blueprintRevision._id || existing.objectiveId !== scope.objective!._id || existing.snapshotDigest !== snapshotDigest || existing.replacesDecisionKey !== replacesDecisionKey || !sameOptionalTeachingRef(existing.teachingEpochBinding, effectiveBinding)) throw new LearnInputValidationError('idempotencyKey already bound to a different Phase F decision')
      if (existing.supersededByDecisionKey !== undefined) return { ok: false as const, enabled: true as const, reason: 'decision_superseded' as const, supersededByDecisionKey: existing.supersededByDecisionKey, awardsMastery: false as const }
      const existingParsed = safeParseStoredDecisionRow(existing); const existingUrls = normalizeUniqueUrls([...existing.sourceCanonicalUrls, ...existingParsed.declaredUrls])
      const { liveAuthorityByUrl, voidWithdrawnUrls } = await collectVoidWithdrawalContextInTx(ctx, userId, scope.learningVoid, rowPinUrls(existing, existingParsed.declaredUrls))
      const liveEval = await evaluateStoredDecisionLiveInTx(ctx, userId, scope.learningVoid, existing, existingParsed, existingUrls, liveAuthorityByUrl, voidWithdrawnUrls)
      if (liveEval.isSuppressed || liveEval.pinsOverflow || liveEval.replay?.status !== 'verified' || !existingParsed.decision) return failReason('source_withdrawn_suppressed')
      if (liveEval.pinsInvalid) return failReason('evidence_unavailable')
      return { ok: true as const, enabled: true as const, idempotentReplay: true as const, decisionId: existing._id, decisionKey: existing.decisionKey, snapshotDigest: existing.snapshotDigest, workState: existing.workState, revision: existing.revision, awardsMastery: false as const, decision: existingParsed.decision }
    }
    let priorDecision: Doc<'learnM4PhaseFNextMoveDecisions'> | null = null
    if (replacesDecisionKey !== undefined) {
      priorDecision = await findDecisionByKeyInTx(ctx, userId, scope.learningVoid._id, replacesDecisionKey)
      if (!priorDecision || priorDecision.blueprintRevisionId !== scope.blueprintRevision._id || priorDecision.objectiveId !== scope.objective!._id) throw new LearnAccessError('replacesDecisionKey does not reference an owned decision in this objective scope')
      if (priorDecision.workState !== 'unstarted') throw new LearnInputValidationError('Only unstarted Phase F decisions may be replaced by a linked replacement decision')
      if (priorDecision.supersededByDecisionKey !== undefined) throw new LearnInputValidationError('Phase F decision has already been superseded by a linked replacement decision')
    }
    const ladderEval = await evaluateObjectiveLadderAvailabilityInTx(ctx, userId, scope.learningVoid, scope.blueprintRevision._id, scope.objective!._id)
    if (ladderEval.suppressed) return failReason('source_withdrawn_suppressed')
    if (ladderEval.availability === 'evidence_unavailable') return failReason('evidence_unavailable')
    const sourceUrls = normalizeUniqueUrls(snapshot.sourceDependencies.map(d => d.canonicalUrl))
    if (await hasWithdrawnObjectiveSourcesInTx(ctx, userId, scope.learningVoid, scope.objective!._id)) return failReason('source_withdrawn_suppressed')
    if (await hasWithdrawnSnapshotDepsInTx(ctx, userId, scope.learningVoid, snapshot.sourceDependencies)) return failReason('source_withdrawn_suppressed')
    const { liveAuthorityByUrl, voidWithdrawnUrls } = await collectVoidWithdrawalContextInTx(ctx, userId, scope.learningVoid, sourceUrls)
    const derived = derivePhaseFNextMove(snapshot, { enabled: true, withdrawnCanonicalUrls: voidWithdrawnUrls })
    if (derived.status !== 'planned' || voidWithdrawnUrls.size > 0) return { ok: false as const, enabled: true as const, reason: voidWithdrawnUrls.size > 0 ? ('source_withdrawn_suppressed' as const) : derived.reasonCode, snapshotDigest: derived.snapshotDigest ?? snapshotDigest, awardsMastery: false as const }
    const sourceAuthorityPins = buildSourceAuthorityPinsFromLive(sourceUrls, liveAuthorityByUrl)
    if (await isVoidAtCapInTx(ctx, 'learnM4PhaseFNextMoveDecisions', userId, scope.learningVoid._id, M4_PHASE_F_BOUNDED_LIMITS.maxDecisionsPerVoid)) return failReason('void_decision_cap_exceeded')

    const decisionKey = `pfd_${snapshotDigest.slice(0, 16)}_${(await privacyDigest(['phase-f-decision-key:v1', userId, String(scope.learningVoid._id), idempotencyKey, snapshotDigest])).slice(7, 23)}`
    await markOwnerHasLearnM4PhaseFRecords(ctx, userId); const nowMs = Date.now()
    const decisionId = await ctx.db.insert('learnM4PhaseFNextMoveDecisions', {
      userId, learningVoidId: scope.learningVoid._id, blueprintRevisionId: scope.blueprintRevision._id, objectiveId: scope.objective!._id,
      decisionKey, policyVersion: derived.policyVersion, ...(effectiveBinding !== undefined ? { teachingEpochBinding: effectiveBinding } : {}),
      snapshotDigest, snapshotJson: serializeCanonicalPhaseFJson(snapshot), decisionJson: serializeCanonicalPhaseFJson(derived),
      plannedMove: derived.move, reasonCode: derived.reasonCode, workState: 'unstarted', ...(replacesDecisionKey !== undefined ? { replacesDecisionKey } : {}),
      rightsDependent: sourceUrls.length > 0, sourceCanonicalUrls: sourceUrls, sourceAuthorityPins, idempotencyKey, awardsMastery: false, revision: 1, createdAt: nowMs, updatedAt: nowMs,
    })
    if (priorDecision) await ctx.db.patch(priorDecision._id, { supersededByDecisionKey: decisionKey, revision: priorDecision.revision + 1, updatedAt: nowMs })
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
  handler: async (ctx, args): Promise<EvaluateOrAdvanceNextMoveResult> => {
    if (!isPhaseFNextMovePlannerEnabled()) return nextMoveDisabledResp()
    const userId = await requireLearnV2MutationAccess(ctx); assertPhaseFPlannerStandard20Clean(args, 'Phase F evaluateOrAdvanceNextMoveDecision args')
    const decisionKey = assertSafeStableId(args.decisionKey, 'decisionKey')
    const liveTeachingEpochArg = args.liveTeachingEpochId !== undefined ? assertSafeStableId(args.liveTeachingEpochId, 'liveTeachingEpochId') : undefined
    const activityPinArg = args.originalActivityPinId !== undefined ? assertSafeStableId(args.originalActivityPinId, 'originalActivityPinId') : undefined
    const submissionPinArg = args.originalSubmissionPinId !== undefined ? assertSafeStableId(args.originalSubmissionPinId, 'originalSubmissionPinId') : undefined
    if (args.liveEvidenceDigest !== undefined) assertSafeHexDigest(args.liveEvidenceDigest, 'liveEvidenceDigest')
    if (args.liveSnapshotDigest !== undefined) assertSafeHexDigest(args.liveSnapshotDigest, 'liveSnapshotDigest', true)

    const scope = await requireOwnedScopeInTx(ctx, userId, args.learningVoidId, args.blueprintRevisionId)
    const row = await findDecisionByKeyInTx(ctx, userId, scope.learningVoid._id, decisionKey)
    if (!row || row.blueprintRevisionId !== scope.blueprintRevision._id) return failReason('decision_not_found')
    if (row.supersededByDecisionKey !== undefined) return { ok: false as const, enabled: true as const, reason: 'decision_superseded' as const, supersededByDecisionKey: row.supersededByDecisionKey, workState: row.workState, awardsMastery: false as const }

    const targetState: PhaseFWorkState = args.targetWorkState ?? row.workState; const isTransition = targetState !== row.workState
    if (isTransition && !(row.workState === 'unstarted' && targetState === 'admitted') && !(row.workState === 'admitted' && targetState === 'submitted')) return { ok: false as const, enabled: true as const, reason: 'invalid_work_state_transition' as const, workState: row.workState, awardsMastery: false as const }
    const parsed = safeParseStoredDecisionRow(row); const rowUrls = normalizeUniqueUrls([...row.sourceCanonicalUrls, ...parsed.declaredUrls])
    const checkCache = createLiveWithdrawalCheckCache()
    const { liveAuthorityByUrl, voidWithdrawnUrls } = await collectVoidWithdrawalContextInTx(ctx, userId, scope.learningVoid, rowPinUrls(row, parsed.declaredUrls))
    const { isSuppressed, pinsInvalid, effectiveWithdrawn, replay } = await evaluateStoredDecisionLiveInTx(ctx, userId, scope.learningVoid, row, parsed, rowUrls, liveAuthorityByUrl, voidWithdrawnUrls, undefined, checkCache)
    if (!replay || replay.status !== 'verified' || isSuppressed || !parsed.decision || !parsed.snapshot) return { ok: false as const, enabled: true as const, reason: isSuppressed ? ('source_withdrawn_suppressed' as const) : (replay?.status === 'unavailable' ? replay.reasonCode : ('replay_divergence' as const)), workState: row.workState, replay, pointOfUse: null, awardsMastery: false as const }
    if (row.workState !== 'unstarted' && activityPinArg !== undefined && row.originalActivityPinId !== undefined && activityPinArg !== row.originalActivityPinId) throw new LearnInputValidationError('originalActivityPinId cannot be modified after admission')
    if (row.workState === 'submitted' && submissionPinArg !== undefined && row.originalSubmissionPinId !== undefined && submissionPinArg !== row.originalSubmissionPinId) throw new LearnInputValidationError('originalSubmissionPinId cannot be modified after submission')
    if (targetState === 'admitted' && (row.originalActivityPinId ?? activityPinArg) === undefined) throw new LearnInputValidationError('originalActivityPinId is required to admit a Phase F decision')
    if (targetState === 'submitted' && (row.originalSubmissionPinId ?? submissionPinArg) === undefined) throw new LearnInputValidationError('originalSubmissionPinId is required to submit a Phase F decision')

    const teachingAuth = resolveAuthoritativeTeachingExecution(scope.ownerRow, scope.learningVoid, scope.blueprintRevision)
    const liveEval = await resolveLiveDecisionAuthorityAndEvidenceInTx(ctx, userId, scope, row, parsed.snapshot, false, teachingAuth, { liveEvidenceAvailability: args.liveEvidenceAvailability, liveTeachingEpochId: liveTeachingEpochArg, checkCache, pinsInvalid })
    const pointOfUse = evaluatePhaseFDecisionAtPointOfUse({
      decision: parsed.decision, frozenSnapshot: parsed.snapshot, workState: row.workState, liveAuthorityValid: liveEval.liveAuthorityValid,
      liveEvidenceAvailability: liveEval.liveEvidenceAvailability, liveEvidenceDigest: args.liveEvidenceDigest ?? parsed.snapshot.evidenceDigest,
      liveSnapshotDigest: args.liveSnapshotDigest ?? row.snapshotDigest, liveTeachingEpochId: liveEval.liveTeachingEpochId,
      sourceDependencies: parsed.snapshot.sourceDependencies, originalActivityPinId: row.originalActivityPinId ?? activityPinArg ?? null, originalSubmissionPinId: row.originalSubmissionPinId ?? submissionPinArg ?? null,
    }, { withdrawnCanonicalUrls: effectiveWithdrawn })

    if (pointOfUse.action === 'withhold_unavailable' || pointOfUse.action === 'invalidate_and_replan') {
      if (pointOfUse.action === 'invalidate_and_replan' && row.workState === 'unstarted' && row.invalidatedReason === undefined) {
        await markOwnerHasLearnM4PhaseFRecords(ctx, userId); await ctx.db.patch(row._id, { invalidatedReason: pointOfUse.reasonCode, revision: row.revision + 1, updatedAt: Date.now() })
      }
      return { ok: false as const, enabled: true as const, reason: pointOfUse.action === 'invalidate_and_replan' ? (row.invalidatedReason ?? pointOfUse.reasonCode) : pointOfUse.reasonCode, requiresLinkedReplacementDecision: pointOfUse.requiresLinkedReplacementDecision, workState: row.workState, replay, pointOfUse, awardsMastery: false as const }
    }
    const nextActivityPinId = row.originalActivityPinId ?? activityPinArg ?? null
    const nextSubmissionPinId = row.originalSubmissionPinId ?? (targetState === 'submitted' ? submissionPinArg : undefined) ?? null
    const nextPinCheck = await verifyPhaseFDecisionPinsInTx(
      ctx,
      userId,
      { learningVoid: scope.learningVoid, blueprintRevisionId: row.blueprintRevisionId, objectiveId: row.objectiveId },
      { activityPinId: nextActivityPinId ?? undefined, submissionPinId: nextSubmissionPinId ?? undefined },
      checkCache,
    )
    if (nextPinCheck.status === 'withdrawn' || nextPinCheck.status === 'overflow') {
      return { ok: false as const, enabled: true as const, reason: 'source_withdrawn_suppressed' as const, workState: row.workState, replay: null, pointOfUse: null, awardsMastery: false as const }
    }
    if (nextPinCheck.status === 'invalid') {
      throw new LearnAccessError(nextPinCheck.reason)
    }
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
    milestoneId: v.id('learnMilestones'), milestoneRevisionId: v.optional(v.string()), measurementObjectiveId: v.id('learnObjectives'),
    preregistrationId: v.string(), parentMilestoneRevisionId: v.optional(v.string()), sourceCanonicalUrls: v.optional(v.array(v.string())),
  },
  handler: async (ctx, args): Promise<AssignMilestoneSequencingResult> => {
    if (!isPhaseFMilestoneSequencingExperimentEnabled()) return sequencingDisabledResp()
    const userId = await requireLearnV2MutationAccess(ctx); assertPhaseFPlannerStandard20Clean(args, 'Phase F milestone sequencing assignment args')
    const callerMilestoneRevisionId = args.milestoneRevisionId !== undefined ? assertSafeStableId(args.milestoneRevisionId, 'milestoneRevisionId') : undefined
    const preregistrationId = assertSafeStableId(args.preregistrationId, 'preregistrationId')
    const parentMilestoneRevisionId = args.parentMilestoneRevisionId !== undefined ? assertSafeStableId(args.parentMilestoneRevisionId, 'parentMilestoneRevisionId') : undefined
    if (parentMilestoneRevisionId !== undefined && callerMilestoneRevisionId !== undefined && parentMilestoneRevisionId === callerMilestoneRevisionId) throw new LearnInputValidationError('parentMilestoneRevisionId must differ from milestoneRevisionId')
    const sourceUrls = validateInputSourceUrls(args.sourceCanonicalUrls)
    const scope = await requireOwnedScopeInTx(ctx, userId, args.learningVoidId, args.blueprintRevisionId, args.measurementObjectiveId)
    const teachingAuth = resolveAuthoritativeTeachingExecution(scope.ownerRow, scope.learningVoid, scope.blueprintRevision)
    if (teachingAuth.status === 'invalid') throw new LearnAccessError('Teaching epoch authority is invalid or unapproved')
    if (scope.blueprintRevision.status !== 'accepted' && scope.blueprintRevision.status !== 'active') throw new LearnInputValidationError('Milestone sequencing requires an accepted or active Blueprint revision')
    const milestone = await ctx.db.get(args.milestoneId)
    if (!milestone || milestone.userId !== userId || milestone.blueprintRevisionId !== scope.blueprintRevision._id) throw new LearnAccessError('Milestone does not belong to owned Blueprint revision')
    if (scope.objective!.milestoneId !== milestone._id) throw new LearnInputValidationError('Pre-named measurementObjectiveId must belong to the target milestone before assignment')

    const milestoneRevisionId = deriveCanonicalMilestoneRevisionId(scope.blueprintRevision._id, milestone._id)
    if (callerMilestoneRevisionId !== undefined && callerMilestoneRevisionId !== milestoneRevisionId) throw new LearnInputValidationError('milestoneRevisionId must match the canonical server-derived milestone revision identifier')
    if (parentMilestoneRevisionId !== undefined && parentMilestoneRevisionId === milestoneRevisionId) throw new LearnInputValidationError('parentMilestoneRevisionId must differ from milestoneRevisionId')

    const analysisVersion = LEARN_M4_PHASE_F_EXPERIMENT_ANALYSIS_VERSION
    const [existingByMilestone, existingByRev] = await Promise.all([findAssignmentByMilestoneInTx(ctx, userId, scope.blueprintRevision._id, milestone._id, analysisVersion), findAssignmentByRevInTx(ctx, userId, milestoneRevisionId, analysisVersion)])
    if (existingByMilestone && existingByRev && existingByMilestone._id !== existingByRev._id) throw new LearnAccessError('Duplicate Phase F milestone assignment records detected')
    const existing = existingByMilestone ?? existingByRev
    if (existing) {
      const storedParsed = phaseFMilestoneAssignmentSchema.safeParse(parseJsonPreDb(existing.assignmentJson, 'Stored Phase F assignment'))
      if (!storedParsed.success) throw new LearnInputValidationError('Stored Phase F milestone assignment is invalid')
      if (existing.learningVoidId !== scope.learningVoid._id || existing.blueprintRevisionId !== scope.blueprintRevision._id || existing.milestoneId !== milestone._id || existing.milestoneRevisionId !== milestoneRevisionId || existing.measurementObjectiveId !== scope.objective!._id || existing.parentMilestoneRevisionId !== parentMilestoneRevisionId || storedParsed.data.preregistrationId !== preregistrationId) throw new LearnInputValidationError('Milestone sequencing assignment is immutable for this (blueprintRevisionId, milestoneId, analysisVersion)')
      const chain = await loadAssignmentChainInTx(ctx, userId, scope.learningVoid._id, existing); if (!chain.complete) return failReason('source_withdrawn_suppressed')
      const { liveAuthorityByUrl, voidWithdrawnUrls } = await collectVoidWithdrawalContextInTx(ctx, userId, scope.learningVoid, chain.rows.flatMap(r => rowPinUrls(r)))
      if (chain.rows.some(r => isRowSuppressed(r, liveAuthorityByUrl, voidWithdrawnUrls))) return failReason('source_withdrawn_suppressed')
      const replayCheckCache = createLiveWithdrawalCheckCache()
      for (const node of chain.rows) {
        if (await hasWithdrawnObjectiveSourcesInTx(ctx, userId, scope.learningVoid, node.measurementObjectiveId, replayCheckCache)) return failReason('source_withdrawn_suppressed')
      }
      if (await isAnyObjectiveLadderSuppressedInTx(ctx, userId, scope.learningVoid, chain.rows.map(r => ({ blueprintRevisionId: r.blueprintRevisionId, objectiveId: r.measurementObjectiveId })))) return failReason('source_withdrawn_suppressed')
      return { ok: true as const, enabled: true as const, idempotentReplay: true as const, assignmentId: existing._id, assignmentKey: existing.assignmentKey, milestoneRevisionId: existing.milestoneRevisionId, arm: existing.arm, rootAssignmentKey: existing.rootAssignmentKey, revision: existing.revision, awardsMastery: false as const, assignment: storedParsed.data }
    }

    const learnerKey = await deriveOpaqueLearnerKey(userId); const contractBlueprintRevId = toContractStableId(String(scope.blueprintRevision._id)); const contractObjectiveId = toContractStableId(String(scope.objective!._id)); const nowMs = Date.now()
    let assignment: PhaseFMilestoneAssignment; let rootAssignmentKey: string; let combinedUrls = sourceUrls; let liveAuthorityByUrl: Map<string, LiveCanonicalUrlAuthority>
    if (parentMilestoneRevisionId !== undefined) {
      const parentRow = await findAssignmentByRevInTx(ctx, userId, parentMilestoneRevisionId, analysisVersion)
      if (!parentRow || parentRow.learningVoidId !== scope.learningVoid._id) throw new LearnAccessError('parentMilestoneRevisionId does not reference an owned assignment in this void')
      const parentAssignment = phaseFMilestoneAssignmentSchema.parse(parseJsonPreDb(parentRow.assignmentJson, 'Parent Phase F assignment'))
      if (parentAssignment.preregistrationId !== preregistrationId) throw new LearnInputValidationError('Graph successor preregistrationId must match parent assignment')
      const parentChain = await loadAssignmentChainInTx(ctx, userId, scope.learningVoid._id, parentRow); if (!parentChain.complete) return failReason('source_withdrawn_suppressed')
      combinedUrls = normalizeUniqueUrls([...sourceUrls, ...parentChain.rows.flatMap(r => r.sourceCanonicalUrls)])
      const authorityCtx = await collectVoidWithdrawalContextInTx(ctx, userId, scope.learningVoid, [...parentChain.rows.flatMap(r => rowPinUrls(r)), ...sourceUrls])
      if (authorityCtx.voidWithdrawnUrls.size > 0 || parentChain.rows.some(r => isRowSuppressed(r, authorityCtx.liveAuthorityByUrl, authorityCtx.voidWithdrawnUrls))) return failReason('source_withdrawn_suppressed')
      const parentCheckCache = createLiveWithdrawalCheckCache()
      for (const node of parentChain.rows) {
        if (await hasWithdrawnObjectiveSourcesInTx(ctx, userId, scope.learningVoid, node.measurementObjectiveId, parentCheckCache)) return failReason('source_withdrawn_suppressed')
      }
      if (await hasWithdrawnObjectiveSourcesInTx(ctx, userId, scope.learningVoid, scope.objective!._id, parentCheckCache)) return failReason('source_withdrawn_suppressed')
      if (await isAnyObjectiveLadderSuppressedInTx(ctx, userId, scope.learningVoid, [...parentChain.rows.map(r => ({ blueprintRevisionId: r.blueprintRevisionId, objectiveId: r.measurementObjectiveId })), { blueprintRevisionId: scope.blueprintRevision._id, objectiveId: scope.objective!._id }])) return failReason('source_withdrawn_suppressed')
      liveAuthorityByUrl = authorityCtx.liveAuthorityByUrl
      assignment = linkGraphSuccessorAssignment(parentAssignment, { learnerKey, successorMilestoneRevisionId: milestoneRevisionId, successorBlueprintRevisionId: contractBlueprintRevId, measurementObjectiveId: contractObjectiveId, linkedAtMs: Math.max(nowMs, parentAssignment.assignedAtMs) })
      rootAssignmentKey = parentRow.rootAssignmentKey
    } else {
      const authorityCtx = await collectVoidWithdrawalContextInTx(ctx, userId, scope.learningVoid, combinedUrls); if (authorityCtx.voidWithdrawnUrls.size > 0) return failReason('source_withdrawn_suppressed')
      if (await hasWithdrawnObjectiveSourcesInTx(ctx, userId, scope.learningVoid, scope.objective!._id)) return failReason('source_withdrawn_suppressed')
      if (await isAnyObjectiveLadderSuppressedInTx(ctx, userId, scope.learningVoid, [{ blueprintRevisionId: scope.blueprintRevision._id, objectiveId: scope.objective!._id }])) return failReason('source_withdrawn_suppressed')
      liveAuthorityByUrl = authorityCtx.liveAuthorityByUrl
      const serverRandomizationSalt = `srv_salt_${(await privacyDigest(['phase-f-server-randomization-salt:v1', analysisVersion, preregistrationId, String(scope.learningVoid._id), String(scope.blueprintRevision._id), String(milestone._id), teachingAuth.ref?.digest ?? 'baseline'])).slice(7, 55)}`
      const assigned = assignMilestoneSequencingArm({ learnerKey, milestoneRevisionId, blueprintRevisionId: contractBlueprintRevId, measurementObjectiveId: contractObjectiveId, preregistrationId, assignedAtMs: nowMs, randomizationSalt: serverRandomizationSalt, analysisVersion }, { enabled: true })
      if (assigned.status !== 'assigned') return sequencingDisabledResp()
      assignment = assigned.assignment; rootAssignmentKey = assignment.assignmentId
    }

    const sourceAuthorityPins = buildSourceAuthorityPinsFromLive(combinedUrls, liveAuthorityByUrl)
    if (await isVoidAtCapInTx(ctx, 'learnM4PhaseFMilestoneAssignments', userId, scope.learningVoid._id, M4_PHASE_F_BOUNDED_LIMITS.maxAssignmentsPerVoid)) return failReason('void_assignment_cap_exceeded')
    await markOwnerHasLearnM4PhaseFRecords(ctx, userId)
    const rowId = await ctx.db.insert('learnM4PhaseFMilestoneAssignments', {
      userId, learningVoidId: scope.learningVoid._id, blueprintRevisionId: scope.blueprintRevision._id, milestoneId: milestone._id, milestoneRevisionId, analysisVersion, assignmentKey: assignment.assignmentId, arm: assignment.arm, measurementObjectiveId: scope.objective!._id,
      rootAssignmentKey, ...(parentMilestoneRevisionId !== undefined ? { parentMilestoneRevisionId } : {}), assignmentJson: serializeCanonicalPhaseFJson(assignment), rightsDependent: combinedUrls.length > 0, sourceCanonicalUrls: combinedUrls, sourceAuthorityPins, awardsMastery: false, revision: 1, createdAt: nowMs, updatedAt: nowMs,
    })
    return { ok: true as const, enabled: true as const, idempotentReplay: false as const, assignmentId: rowId, assignmentKey: assignment.assignmentId, milestoneRevisionId, arm: assignment.arm, rootAssignmentKey, revision: 1, awardsMastery: false as const, assignment }
  },
})

export const recordDeliveredExposure = mutation({
  args: {
    learningVoidId: v.id('learningVoids'), blueprintRevisionId: v.optional(v.id('learnBlueprintRevisions')), assignmentKey: v.string(), decisionKey: v.optional(v.string()), exposureKey: v.string(),
    exposureStatus: v.union(v.literal('delivered'), v.literal('partial'), v.literal('not_delivered'), v.literal('withdrawn_suppressed')),
    deliveredMove: v.union(nextMoveValidator, v.null()), recordedAtMs: v.number(), outcomeWindowClosedAtMs: v.union(v.number(), v.null()), sourceCanonicalUrls: v.optional(v.array(v.string())),
  },
  handler: async (ctx, args): Promise<RecordDeliveredExposureResult> => {
    if (!isPhaseFMilestoneSequencingExperimentEnabled()) return sequencingDisabledResp()
    const userId = await requireLearnV2MutationAccess(ctx); assertPhaseFPlannerStandard20Clean(args, 'Phase F delivered exposure args')
    const assignmentKey = assertSafeStableId(args.assignmentKey, 'assignmentKey'); const exposureKey = assertSafeStableId(args.exposureKey, 'exposureKey')
    const decisionKey = args.decisionKey !== undefined ? assertSafeStableId(args.decisionKey, 'decisionKey') : undefined; const exposureUrls = validateInputSourceUrls(args.sourceCanonicalUrls)
    if ((args.exposureStatus === 'not_delivered' || args.exposureStatus === 'withdrawn_suppressed') && args.deliveredMove !== null) throw new LearnInputValidationError(`deliveredMove must be null when exposureStatus is "${args.exposureStatus}"`)
    if (args.exposureStatus === 'delivered' && args.deliveredMove === null) throw new LearnInputValidationError('deliveredMove is required when exposureStatus is "delivered"')
    if (!Number.isSafeInteger(args.recordedAtMs) || args.recordedAtMs < 0 || args.recordedAtMs > PHASE_F_PLANNER_LIMITS.maxTimestampMs) throw new LearnInputValidationError('recordedAtMs must be a valid integer timestamp')
    if (args.outcomeWindowClosedAtMs !== null && (!Number.isSafeInteger(args.outcomeWindowClosedAtMs) || args.outcomeWindowClosedAtMs < args.recordedAtMs || args.outcomeWindowClosedAtMs > PHASE_F_PLANNER_LIMITS.maxTimestampMs)) throw new LearnInputValidationError('outcomeWindowClosedAtMs must be a valid timestamp >= recordedAtMs')

    const scope = await requireOwnedScopeInTx(ctx, userId, args.learningVoidId, args.blueprintRevisionId)
    const checkCache = createLiveWithdrawalCheckCache()
    const assignmentRow = await findAssignmentByKeyInTx(ctx, userId, scope.learningVoid._id, assignmentKey)
    if (!assignmentRow || assignmentRow.blueprintRevisionId !== scope.blueprintRevision._id) return failReason('assignment_not_found')
    const [assignmentMilestone, assignmentObjective] = await Promise.all([
      ctx.db.get(assignmentRow.milestoneId),
      ctx.db.get(assignmentRow.measurementObjectiveId),
    ])
    if (
      !assignmentMilestone
      || assignmentMilestone.userId !== userId
      || hasStoredPilotScope(assignmentMilestone)
      || assignmentMilestone.blueprintRevisionId !== scope.blueprintRevision._id
      || !assignmentObjective
      || assignmentObjective.userId !== userId
      || hasStoredPilotScope(assignmentObjective)
      || assignmentObjective.blueprintRevisionId !== scope.blueprintRevision._id
      || assignmentObjective.milestoneId !== assignmentRow.milestoneId
    ) {
      throw new LearnAccessError('Phase F milestone assignment does not match owned Blueprint milestone scope')
    }
    const parsedAssignment = phaseFMilestoneAssignmentSchema.parse(parseJsonPreDb(assignmentRow.assignmentJson, 'Stored Phase F assignment'))
    const decisionRow = decisionKey !== undefined ? await findDecisionByKeyInTx(ctx, userId, scope.learningVoid._id, decisionKey) : null
    if (decisionKey !== undefined && (!decisionRow || decisionRow.blueprintRevisionId !== scope.blueprintRevision._id)) return failReason('decision_not_found')
    let decisionPinsWithdrawn = false
    if (decisionRow !== null) {
      if (decisionRow.supersededByDecisionKey !== undefined) return failReason('decision_superseded')
      const decisionObjective = await ctx.db.get(decisionRow.objectiveId)
      if (
        !decisionObjective
        || decisionObjective.userId !== userId
        || hasStoredPilotScope(decisionObjective)
        || decisionObjective.blueprintRevisionId !== scope.blueprintRevision._id
        || decisionObjective.milestoneId !== assignmentRow.milestoneId
      ) {
        throw new LearnAccessError('Phase F decision objective does not belong to the assigned milestone on this Blueprint revision')
      }
      if (decisionRow.workState === 'admitted' && decisionRow.originalActivityPinId === undefined) {
        throw new LearnAccessError('Admitted Phase F decision is missing an authoritative activity pin')
      }
      if (decisionRow.workState === 'submitted' && (decisionRow.originalActivityPinId === undefined || decisionRow.originalSubmissionPinId === undefined)) {
        throw new LearnAccessError('Submitted Phase F decision is missing authoritative activity or submission pins')
      }
      const pinCheck = await verifyPhaseFDecisionPinsInTx(
        ctx,
        userId,
        { learningVoid: scope.learningVoid, blueprintRevisionId: decisionRow.blueprintRevisionId, objectiveId: decisionRow.objectiveId },
        { activityPinId: decisionRow.originalActivityPinId, submissionPinId: decisionRow.originalSubmissionPinId },
        checkCache,
      )
      if (pinCheck.status === 'invalid') throw new LearnAccessError(pinCheck.reason)
      if (pinCheck.status === 'withdrawn' || pinCheck.status === 'overflow') decisionPinsWithdrawn = true
    }

    const requestedExposure = validatePhaseFDeliveredExposure({ exposureId: exposureKey, assignmentId: parsedAssignment.assignmentId, assignmentDigest: parsedAssignment.assignmentDigest, learnerKey: parsedAssignment.learnerKey, milestoneRevisionId: parsedAssignment.milestoneRevisionId, analysisVersion: parsedAssignment.analysisVersion, exposureStatus: args.exposureStatus, deliveredMove: args.deliveredMove, recordedAtMs: args.recordedAtMs, outcomeWindowClosedAtMs: args.outcomeWindowClosedAtMs })
    const existing = await findExposureByKeyInTx(ctx, userId, scope.learningVoid._id, exposureKey)
    if (existing && (existing.assignmentKey !== assignmentRow.assignmentKey || existing.blueprintRevisionId !== scope.blueprintRevision._id || existing.milestoneRevisionId !== assignmentRow.milestoneRevisionId || existing.decisionKey !== decisionKey)) throw new LearnInputValidationError('exposureKey already bound to a different assignment or scope')
    const assignmentChain = await loadAssignmentChainInTx(ctx, userId, scope.learningVoid._id, assignmentRow); const decisionParsed = decisionRow ? tryParseStoredDecisionRow(decisionRow) : null
    const combinedUrls = normalizeUniqueUrls([...exposureUrls, ...assignmentChain.rows.flatMap(r => rowPinUrls(r)), ...(decisionRow ? rowPinUrls(decisionRow, decisionParsed?.declaredUrls ?? []) : []), ...(existing ? rowPinUrls(existing) : [])])
    const { liveAuthorityByUrl, voidWithdrawnUrls } = await collectVoidWithdrawalContextInTx(ctx, userId, scope.learningVoid, combinedUrls)
    let assignmentLadderWithdrawn = false
    for (const node of assignmentChain.rows) {
      if (
        await hasWithdrawnObjectiveSourcesInTx(ctx, userId, scope.learningVoid, node.measurementObjectiveId, checkCache)
        || (await evaluateObjectiveLadderAvailabilityInTx(ctx, userId, scope.learningVoid, node.blueprintRevisionId, node.measurementObjectiveId, undefined, undefined, undefined, checkCache)).suppressed
      ) {
        assignmentLadderWithdrawn = true
        break
      }
    }
    const decisionSnapWithdrawn = decisionRow !== null && (
      !decisionParsed?.snapshot
      || await hasWithdrawnSnapshotDepsInTx(ctx, userId, scope.learningVoid, decisionParsed.snapshot.sourceDependencies, checkCache)
      || await hasWithdrawnObjectiveSourcesInTx(ctx, userId, scope.learningVoid, decisionRow.objectiveId, checkCache)
      || (await evaluateObjectiveLadderAvailabilityInTx(ctx, userId, scope.learningVoid, decisionRow.blueprintRevisionId, decisionRow.objectiveId, undefined, undefined, undefined, checkCache)).suppressed
    )
    const anySourceWithdrawn = voidWithdrawnUrls.size > 0 || decisionPinsWithdrawn || assignmentLadderWithdrawn || decisionSnapWithdrawn || !assignmentChain.complete || assignmentChain.rows.some(r => isRowSuppressed(r, liveAuthorityByUrl, voidWithdrawnUrls)) || (decisionRow !== null && isRowSuppressed(decisionRow, liveAuthorityByUrl, voidWithdrawnUrls, decisionParsed?.declaredUrls ?? []))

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
    await markOwnerHasLearnM4PhaseFRecords(ctx, userId); const nowMs = Date.now()
    const exposureId = await ctx.db.insert('learnM4PhaseFDeliveredExposures', {
      userId, learningVoidId: scope.learningVoid._id, blueprintRevisionId: scope.blueprintRevision._id, milestoneRevisionId: assignmentRow.milestoneRevisionId, assignmentKey: assignmentRow.assignmentKey,
      ...(decisionKey !== undefined ? { decisionKey } : {}), exposureKey: effectiveExposure.exposureId, exposureStatus: effectiveExposure.exposureStatus, exposureJson: canonicalExposureJson,
      rightsDependent: combinedUrls.length > 0 || suppressPins, sourceCanonicalUrls: combinedUrls, ...(sourceAuthorityPins !== undefined ? { sourceAuthorityPins } : {}), awardsMastery: false, revision: 1, createdAt: nowMs, updatedAt: nowMs,
    })
    return { ok: true as const, enabled: true as const, idempotentReplay: false as const, exposureId, exposureKey: effectiveExposure.exposureId, exposureStatus: effectiveExposure.exposureStatus, sourceWithdrawnSuppressed: suppressPins, revision: 1, awardsMastery: false as const, exposure: effectiveExposure }
  },
})

export async function deleteOwnerLearnM4PhaseFRecordsBatchInTx(ctx: MutationCtx, userId: string, batchSize = 8): Promise<number> {
  const limit = Math.max(1, Math.min(M4_PHASE_F_BOUNDED_LIMITS.maxCleanupBatchSize, Math.floor(batchSize))); let deleted = 0
  for (const table of LEARN_M4_PHASE_F_OWNER_COLLECTIONS) {
    const remaining = limit - deleted; if (remaining <= 0) break
    const rows = await ctx.db.query(table).withIndex('by_userId', q => q.eq('userId', userId)).take(remaining)
    for (const row of rows) { await ctx.db.delete(row._id); deleted += 1; if (deleted >= limit) return deleted }
  }
  return deleted
}
async function isRowDirectlyWithdrawnForExportInTx(ctx: QueryCtx, userId: string, learningVoidId: Id<'learningVoids'>, row: { sourceCanonicalUrls: readonly string[], rightsDependent: boolean, sourceAuthorityPins?: readonly PhaseFSourceAuthorityPin[] }, snapshotJson?: string): Promise<boolean> {
  let snapDeps: readonly PhaseFSourceDependency[] = []
  if (snapshotJson !== undefined) { try { const parsed = phaseFPlannerSnapshotSchema.safeParse(JSON.parse(snapshotJson)); if (!parsed.success) return true; snapDeps = parsed.data.sourceDependencies } catch { return true } }
  const declaredUrls = snapDeps.map(d => d.canonicalUrl); const allUrls = normalizeUniqueUrls([...row.sourceCanonicalUrls, ...declaredUrls, ...(row.sourceAuthorityPins?.map(p => p.canonicalUrl) ?? [])])
  if (allUrls.length === 0 && snapDeps.length === 0) return row.rightsDependent
  const learningVoid = await ctx.db.get(learningVoidId); if (!learningVoid || learningVoid.userId !== userId) return true
  if (snapDeps.length > 0 && await hasWithdrawnSnapshotDepsInTx(ctx, userId, learningVoid, snapDeps)) return true
  const { liveAuthorityByUrl, voidWithdrawnUrls } = await collectVoidWithdrawalContextInTx(ctx, userId, learningVoid, allUrls)
  return evaluateRowWithdrawnUrls([...row.sourceCanonicalUrls, ...declaredUrls], row.sourceAuthorityPins, liveAuthorityByUrl, voidWithdrawnUrls).size > 0
}
export async function isPhaseFRowSourceWithdrawnForExportInTx(ctx: QueryCtx, userId: string, collection: LearnM4PhaseFOwnerCollection, row: PhaseFOwnerDoc): Promise<boolean> {
  const checkCache = createLiveWithdrawalCheckCache()
  if (collection === 'learnM4PhaseFNextMoveDecisions') {
    const dec = row as Doc<'learnM4PhaseFNextMoveDecisions'>
    if (await isRowDirectlyWithdrawnForExportInTx(ctx, userId, dec.learningVoidId, dec, dec.snapshotJson)) return true
    const learningVoid = await ctx.db.get(dec.learningVoidId)
    if (!learningVoid || learningVoid.userId !== userId || hasStoredPilotScope(learningVoid)) return true
    if (
      await hasWithdrawnObjectiveSourcesInTx(ctx, userId, learningVoid, dec.objectiveId, checkCache)
      || (await evaluateObjectiveLadderAvailabilityInTx(ctx, userId, learningVoid, dec.blueprintRevisionId, dec.objectiveId, undefined, undefined, undefined, checkCache)).suppressed
    ) {
      return true
    }
    const pinCheck = await verifyPhaseFDecisionPinsInTx(
      ctx,
      userId,
      { learningVoid, blueprintRevisionId: dec.blueprintRevisionId, objectiveId: dec.objectiveId },
      { activityPinId: dec.originalActivityPinId, submissionPinId: dec.originalSubmissionPinId },
      checkCache,
    )
    return pinCheck.status !== 'ok'
  }
  if (collection === 'learnM4PhaseFMilestoneAssignments') {
    const chain = await loadAssignmentChainInTx(ctx, userId, row.learningVoidId, row as Doc<'learnM4PhaseFMilestoneAssignments'>); if (!chain.complete) return true
    const learningVoid = await ctx.db.get(row.learningVoidId)
    if (!learningVoid || learningVoid.userId !== userId || hasStoredPilotScope(learningVoid)) return true
    for (const node of chain.rows) {
      if (await isRowDirectlyWithdrawnForExportInTx(ctx, userId, row.learningVoidId, node)) return true
      if (
        await hasWithdrawnObjectiveSourcesInTx(ctx, userId, learningVoid, node.measurementObjectiveId, checkCache)
        || (await evaluateObjectiveLadderAvailabilityInTx(ctx, userId, learningVoid, node.blueprintRevisionId, node.measurementObjectiveId, undefined, undefined, undefined, checkCache)).suppressed
      ) {
        return true
      }
    }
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
  const base = { _id: row._id, _creationTime: row._creationTime, learningVoidId: row.learningVoidId, blueprintRevisionId: row.blueprintRevisionId, rightsDependent: row.rightsDependent, awardsMastery: false as const, availability: isWithdrawn ? ('source_withdrawn_suppressed' as const) : ('available' as const), ...(opts.openAssessmentActive ? { contentRedactedForAssessment: true as const } : {}), revision: row.revision, createdAt: row.createdAt, updatedAt: row.updatedAt }
  if (collection === 'learnM4PhaseFNextMoveDecisions') { const r = row as Doc<'learnM4PhaseFNextMoveDecisions'>; return { ...base, objectiveId: r.objectiveId, decisionKey: r.decisionKey, policyVersion: r.policyVersion, snapshotDigest: r.snapshotDigest, workState: r.workState, plannedMove: opts.sourceWithdrawn || opts.openAssessmentActive ? null : r.plannedMove, reasonCode: opts.sourceWithdrawn || opts.openAssessmentActive ? null : r.reasonCode, ...(r.replacesDecisionKey !== undefined ? { replacesDecisionKey: r.replacesDecisionKey } : {}), ...(r.supersededByDecisionKey !== undefined ? { supersededByDecisionKey: r.supersededByDecisionKey } : {}) } }
  if (collection === 'learnM4PhaseFMilestoneAssignments') { const r = row as Doc<'learnM4PhaseFMilestoneAssignments'>; return { ...base, milestoneId: r.milestoneId, milestoneRevisionId: r.milestoneRevisionId, analysisVersion: r.analysisVersion, assignmentKey: r.assignmentKey, arm: r.arm, measurementObjectiveId: r.measurementObjectiveId, rootAssignmentKey: r.rootAssignmentKey, ...(r.parentMilestoneRevisionId !== undefined ? { parentMilestoneRevisionId: r.parentMilestoneRevisionId } : {}) } }
  const r = row as Doc<'learnM4PhaseFDeliveredExposures'>; return { ...base, milestoneRevisionId: r.milestoneRevisionId, assignmentKey: r.assignmentKey, exposureKey: r.exposureKey, exposureStatus: opts.sourceWithdrawn ? ('withdrawn_suppressed' as const) : r.exposureStatus, ...(r.decisionKey !== undefined ? { decisionKey: r.decisionKey } : {}) }
}
