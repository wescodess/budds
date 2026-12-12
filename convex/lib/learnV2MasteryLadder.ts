import { isPublicEvidenceWithdrawn } from './learnPhaseGSourceAuthority'
import {
  HAS_PHASE_E_CAPABILITIES,
  LEARN_PHASE_E_CAPABILITIES,
  LEARN_V2_ASSESSMENT_V2_VERSION,
  LEARN_V2_MASTERY_LADDER_THRESHOLD_VERSION,
  LEARN_V2_MASTERY_LADDER_TRANSITION_VERSION,
} from '../../shared/learn-phase-e-capabilities'
import {
  validateLearnV2AssessmentContractV2,
  type LearnV2AssessmentContractV2,
} from '../../shared/learn-v2-blueprint'
import { isLearnAssessmentTestOnly } from '../../shared/learn-v2-delayed-check'
import {
  LEARN_V2_MASTERY_LADDER_LIMITS,
  evaluateMasteryLadderV1,
  type EvaluateMasteryLadderResult,
  type LearnMasteryLadderDecisionKind,
  type LearnMasteryLadderUnavailableReason,
  type MasteryLadderAssessmentKind,
  type MasteryLadderEventInput,
} from '../../shared/learn-v2-mastery-ladder'
import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../_generated/server'
import { masteryScopeKey } from './learnV2MasteryScope'
import {
  invalidateExistingAuditSlotOnFailClosedRecompute,
  syncMasteryLadderAuditSlotAfterRecompute,
} from './learnV2MasteryLadderAudit'
import type { LearnTeachingEpoch } from './learnV2TeachingEpochContract'
import { getFrozenLearnTeachingEpoch } from './learnV2TeachingEpochRegistry'
import {
  agreeingTeachingRef,
  toStoredLearnTeachingExecutionRef,
  type StoredLearnTeachingExecutionRef,
} from './learnV2TeachingExecution'

type ReadDbCtx = Pick<QueryCtx, 'db'> | Pick<MutationCtx, 'db'>
type WriteDbCtx = Pick<MutationCtx, 'db'>

const MAX_LADDER_DECISIONS_READ = 256
const MAX_LADDER_DEPENDENCIES_READ = 256
const MAX_LADDER_EXPOSURES_READ = 128
const MAX_INVALIDATION_AFFECTED_RECORDS = 64
const MAX_OBJECTIVE_SOURCES_READ = 16
const MAX_RESPONSE_EVIDENCE_LINKS_READ = 64

export type ResolvedPhaseEMasteryLadderEpoch =
  | {
    readonly active: true
    readonly ref: StoredLearnTeachingExecutionRef
    readonly epoch: LearnTeachingEpoch
  }
  | { readonly active: false }

/**
 * Checks whether the supplied teaching execution references agree on an approved
 * Phase E treatment epoch pinned to the Mastery Ladder v1 policies.
 * Short-circuits with zero DB reads when Phase E capabilities are off.
 */
export function resolvePhaseEMasteryLadderEpoch(
  rawRefs: readonly unknown[],
): ResolvedPhaseEMasteryLadderEpoch {
  if (!HAS_PHASE_E_CAPABILITIES || !LEARN_PHASE_E_CAPABILITIES.masteryLadder) {
    return { active: false }
  }
  const agreed = agreeingTeachingRef(rawRefs)
  if (agreed.kind !== 'present') return { active: false }
  const epoch = getFrozenLearnTeachingEpoch(agreed.ref.epochId, agreed.ref.digest)
  if (
    !epoch
    || epoch.arm !== 'treatment'
    || !epoch.phaseEPolicies
    || epoch.phaseEPolicies.masteryLadderTransition !== LEARN_V2_MASTERY_LADDER_TRANSITION_VERSION
    || epoch.phaseEPolicies.masteryLadderThreshold !== LEARN_V2_MASTERY_LADDER_THRESHOLD_VERSION
    || epoch.phaseEPolicies.assessment !== LEARN_V2_ASSESSMENT_V2_VERSION
  ) {
    return { active: false }
  }
  return {
    active: true,
    ref: toStoredLearnTeachingExecutionRef(agreed.ref),
    epoch,
  }
}

export function isPhaseEMasteryLadderEpochRef(rawRef: unknown): boolean {
  if (!HAS_PHASE_E_CAPABILITIES || !LEARN_PHASE_E_CAPABILITIES.masteryLadder) {
    return false
  }
  return resolvePhaseEMasteryLadderEpoch([rawRef]).active
}

export type MasteryLadderScopeStateResult =
  | { readonly status: 'disabled', readonly record: null, readonly scopeKey: null }
  | { readonly status: 'ok', readonly record: Doc<'learnMasteryLadderRecords'> | null, readonly scopeKey: string }

export async function getMasteryLadderStateForScope(
  ctx: ReadDbCtx,
  userId: string,
  blueprintRevisionId: Id<'learnBlueprintRevisions'>,
  objectiveId: Id<'learnObjectives'>,
): Promise<MasteryLadderScopeStateResult> {
  if (!HAS_PHASE_E_CAPABILITIES || !LEARN_PHASE_E_CAPABILITIES.masteryLadder) {
    return { status: 'disabled', record: null, scopeKey: null }
  }
  const scopeKey = await masteryScopeKey(userId, blueprintRevisionId, objectiveId)
  const record = await ctx.db.query('learnMasteryLadderRecords')
    .withIndex('by_userId_and_scopeKey', q => q.eq('userId', userId).eq('scopeKey', scopeKey))
    .unique()
  if (
    record
    && (
      record.userId !== userId
      || record.blueprintRevisionId !== blueprintRevisionId
      || record.objectiveId !== objectiveId
      || record.scopeKey !== scopeKey
    )
  ) {
    throw new Error('Mastery ladder scope identity is invalid')
  }
  return { status: 'ok', record: record ?? null, scopeKey }
}

export type RecordMasteryLadderEventInput =
  | {
    readonly kind: 'mastery_attempt_committed'
    readonly userId: string
    readonly learningVoidId: Id<'learningVoids'>
    readonly blueprintRevisionId: Id<'learnBlueprintRevisions'>
    readonly objectiveId: Id<'learnObjectives'>
    readonly submissionId?: Id<'learnResponses'>
    readonly attemptId: Id<'masteryAttempts'>
    readonly assessmentOpportunityId?: Id<'learnAssessmentOpportunities'>
    readonly caseId?: Id<'learnAssessmentCases'>
    readonly acceptedAtUtcMs: number
    readonly scoreCommittedAtUtcMs: number
    readonly passed: boolean
    readonly now?: number
  }
  | {
    readonly kind: 'assessment_submission_accepted'
    readonly userId: string
    readonly learningVoidId: Id<'learningVoids'>
    readonly blueprintRevisionId: Id<'learnBlueprintRevisions'>
    readonly objectiveId: Id<'learnObjectives'>
    readonly submissionId: Id<'learnResponses'>
    readonly assessmentOpportunityId?: Id<'learnAssessmentOpportunities'>
    readonly acceptedAtUtcMs: number
    readonly now?: number
  }
  | {
    readonly kind: 'practice_activity_accepted'
    readonly userId: string
    readonly learningVoidId: Id<'learningVoids'>
    readonly blueprintRevisionId: Id<'learnBlueprintRevisions'>
    readonly objectiveId: Id<'learnObjectives'>
    readonly submissionId: Id<'learnResponses'>
    readonly acceptedAtUtcMs: number
    readonly now?: number
  }

export type RecordMasteryLadderEventResult =
  | { readonly status: 'disabled', readonly updated: false }
  | { readonly status: 'inactive_epoch', readonly updated: false }
  | {
    readonly status: 'recorded'
    readonly updated: true
    readonly ladderRecordId: Id<'learnMasteryLadderRecords'>
    readonly decisionId: Id<'learnMasteryLadderDecisions'>
    readonly evaluation: EvaluateMasteryLadderResult
  }

export type RecomputeMasteryLadderInput = Readonly<{
  userId: string
  learningVoidId: Id<'learningVoids'>
  blueprintRevisionId: Id<'learnBlueprintRevisions'>
  objectiveId: Id<'learnObjectives'>
  reasonCode?: string
  triggerDecisionKind?: LearnMasteryLadderDecisionKind
  triggerMeta?: Readonly<{
    submissionId?: Id<'learnResponses'>
    attemptId?: Id<'masteryAttempts'>
    caseId?: Id<'learnAssessmentCases'>
    assessmentOpportunityId?: Id<'learnAssessmentOpportunities'>
    acceptedAtUtcMs?: number
    scoreCommittedAtUtcMs?: number
  }>
  now?: number
}>

export type RecomputeMasteryLadderResult =
  | { readonly status: 'disabled', readonly updated: false }
  | { readonly status: 'inactive_epoch', readonly updated: false }
  | {
    readonly status: 'recomputed'
    readonly updated: true
    readonly ladderRecordId: Id<'learnMasteryLadderRecords'>
    readonly decisionId: Id<'learnMasteryLadderDecisions'>
    readonly evaluation: EvaluateMasteryLadderResult
  }

export type InvalidateMasteryLadderEvidenceTarget =
  | { readonly kind: 'source_snapshot', readonly sourceSnapshotId: Id<'learnSourceSnapshots'> }
  | { readonly kind: 'source_excerpt', readonly sourceExcerptId: Id<'learnSourceExcerpts'> }
  | { readonly kind: 'case', readonly caseId: Id<'learnAssessmentCases'> }
  | { readonly kind: 'submission', readonly submissionId: Id<'learnResponses'> }

export type InvalidateMasteryLadderEvidenceInput = Readonly<{
  userId: string
  target: InvalidateMasteryLadderEvidenceTarget
  reason: string
  now?: number
}>

export type InvalidateMasteryLadderEvidenceResult =
  | {
    readonly status: 'disabled'
    readonly invalidatedDependencyCount: 0
    readonly recomputedRecordIds: readonly Id<'learnMasteryLadderRecords'>[]
    readonly hasMore: false
  }
  | {
    readonly status: 'ok'
    readonly invalidatedDependencyCount: number
    readonly recomputedRecordIds: readonly Id<'learnMasteryLadderRecords'>[]
    readonly hasMore: boolean
  }

type ObjectiveContractV2Check =
  | { readonly ok: true, readonly contract: LearnV2AssessmentContractV2 }
  | { readonly ok: false, readonly reasonCode: 'assessment_contract_v2_missing' | 'assessment_contract_v2_invalid' }

function parseObjectiveAssessmentContractV2(
  objective: Doc<'learnObjectives'>,
): ObjectiveContractV2Check {
  if (!objective.assessmentContract || typeof objective.assessmentContract === 'string') {
    return { ok: false, reasonCode: 'assessment_contract_v2_missing' }
  }
  if (objective.assessmentContract.version !== LEARN_V2_ASSESSMENT_V2_VERSION) {
    return { ok: false, reasonCode: 'assessment_contract_v2_missing' }
  }
  try {
    return {
      ok: true,
      contract: validateLearnV2AssessmentContractV2(objective.assessmentContract, String(objective._id)),
    }
  }
  catch {
    return { ok: false, reasonCode: 'assessment_contract_v2_invalid' }
  }
}

function parseCriterionResultsJson(
  raw: string | undefined,
): Array<{ key: string, awarded: boolean }> | undefined {
  if (!raw) return undefined
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return undefined
    const rows: Array<{ key: string, awarded: boolean }> = []
    for (const item of parsed) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) return undefined
      const row = item as Record<string, unknown>
      if (typeof row.key !== 'string' || typeof row.awarded !== 'boolean') return undefined
      rows.push({ key: row.key, awarded: row.awarded })
    }
    return rows
  }
  catch {
    return undefined
  }
}

function isSourceSnapshotLive(snapshot: Doc<'learnSourceSnapshots'> | null, userId: string, learningVoidId: Id<'learningVoids'>): boolean {
  if (!snapshot || snapshot.userId !== userId || snapshot.learningVoidId !== learningVoidId) return false
  if (snapshot.evidencePurgedAt !== undefined) return false
  if (snapshot.conflictStatus !== 'clear') return false
  if (snapshot.rightsStatus === 'prohibited') return false
  const effectiveStatus = snapshot.effectiveStatus ?? snapshot.status
  return snapshot.status === 'user_accepted' && effectiveStatus === 'user_accepted'
}

function isSourceExcerptLive(excerpt: Doc<'learnSourceExcerpts'> | null, userId: string): boolean {
  if (!excerpt || excerpt.userId !== userId) return false
  if (excerpt.evidencePurgedAt !== undefined) return false
  return excerpt.rightsStatus !== 'prohibited'
}

function extractOpportunityCaseId(
  opportunity: Doc<'learnAssessmentOpportunities'> | null | undefined,
): Id<'learnAssessmentCases'> | undefined {
  if (!opportunity) return undefined
  if (opportunity.assessmentPins.kind === 'measurement') {
    return opportunity.assessmentPins.itemPins.caseId
  }
  if (opportunity.assessmentPins.kind === 'session_application') {
    return opportunity.assessmentPins.caseId
  }
  return undefined
}

function extractResponseCaseId(
  response: Extract<Doc<'learnResponses'>, { scopeKind: 'v2' }> | null | undefined,
): Id<'learnAssessmentCases'> | undefined {
  if (!response || !('assessmentPins' in response) || !response.assessmentPins) return undefined
  if (response.assessmentPins.kind === 'measurement') {
    return response.assessmentPins.itemPins.caseId
  }
  if (response.assessmentPins.kind === 'session_application') {
    return response.assessmentPins.caseId
  }
  return undefined
}

async function markOwnerAndVoidHasMasteryLadderRecords(
  ctx: WriteDbCtx,
  userId: string,
  learningVoid: Doc<'learningVoids'>,
) {
  if (learningVoid.hasMasteryLadderRecords !== true) {
    await ctx.db.patch(learningVoid._id, { hasMasteryLadderRecords: true })
  }
  const owner = await ctx.db.query('users')
    .withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', userId))
    .unique()
  if (owner && owner.hasMasteryLadderRecords !== true) {
    await ctx.db.patch(owner._id, { hasMasteryLadderRecords: true })
  }
}

type DependencySpec =
  | { dependencyKind: 'source_snapshot', sourceSnapshotId: Id<'learnSourceSnapshots'>, pinnedRevision: number }
  | { dependencyKind: 'source_excerpt', sourceExcerptId: Id<'learnSourceExcerpts'>, pinnedRevision: number }
  | { dependencyKind: 'case', caseId: Id<'learnAssessmentCases'>, pinnedRevision: number }
  | { dependencyKind: 'submission', submissionId: Id<'learnResponses'>, pinnedRevision: number }
  | { dependencyKind: 'attempt', attemptId: Id<'masteryAttempts'>, pinnedRevision: number }
  | { dependencyKind: 'assessment_opportunity', assessmentOpportunityId: Id<'learnAssessmentOpportunities'>, pinnedRevision: number }

function dependencyKey(spec: DependencySpec): string {
  switch (spec.dependencyKind) {
    case 'source_snapshot': return `source_snapshot:${String(spec.sourceSnapshotId)}`
    case 'source_excerpt': return `source_excerpt:${String(spec.sourceExcerptId)}`
    case 'case': return `case:${String(spec.caseId)}`
    case 'submission': return `submission:${String(spec.submissionId)}`
    case 'attempt': return `attempt:${String(spec.attemptId)}`
    case 'assessment_opportunity': return `assessment_opportunity:${String(spec.assessmentOpportunityId)}`
  }
}

function existingDependencyKey(row: Doc<'learnMasteryLadderDependencies'>): string {
  switch (row.dependencyKind) {
    case 'source_snapshot': return `source_snapshot:${String(row.sourceSnapshotId ?? '')}`
    case 'source_excerpt': return `source_excerpt:${String(row.sourceExcerptId ?? '')}`
    case 'case': return `case:${String(row.caseId ?? '')}`
    case 'submission': return `submission:${String(row.submissionId ?? '')}`
    case 'attempt': return `attempt:${String(row.attemptId ?? '')}`
    case 'assessment_opportunity': return `assessment_opportunity:${String(row.assessmentOpportunityId ?? '')}`
  }
}

async function stampPhaseEDependencyFlag(
  ctx: WriteDbCtx,
  userId: string,
  target:
    | { kind: 'source_snapshot', id: Id<'learnSourceSnapshots'> }
    | { kind: 'source_excerpt', id: Id<'learnSourceExcerpts'> }
    | { kind: 'response', id: Id<'learnResponses'> },
) {
  if (target.kind === 'source_snapshot') {
    const doc = await ctx.db.get(target.id)
    if (doc && doc.userId === userId && doc.hasPhaseEDependencies !== true) {
      await ctx.db.patch(doc._id, { hasPhaseEDependencies: true })
    }
    return
  }
  if (target.kind === 'source_excerpt') {
    const doc = await ctx.db.get(target.id)
    if (doc && doc.userId === userId && doc.hasPhaseEDependencies !== true) {
      await ctx.db.patch(doc._id, { hasPhaseEDependencies: true })
    }
    return
  }
  const doc = await ctx.db.get(target.id)
  if (doc && doc.userId === userId && doc.hasPhaseEDependencies !== true) {
    await ctx.db.patch(doc._id, { hasPhaseEDependencies: true })
  }
}

async function ensureDependenciesTracked(
  ctx: WriteDbCtx,
  params: {
    userId: string
    ladderRecordId: Id<'learnMasteryLadderRecords'>
    learningVoidId: Id<'learningVoids'>
    existingDependencies: readonly Doc<'learnMasteryLadderDependencies'>[]
    specs: readonly DependencySpec[]
    now: number
  },
) {
  const presentKeys = new Set(params.existingDependencies.map(existingDependencyKey))
  for (const spec of params.specs) {
    const key = dependencyKey(spec)
    if (presentKeys.has(key)) continue
    presentKeys.add(key)
    await ctx.db.insert('learnMasteryLadderDependencies', {
      userId: params.userId,
      ladderRecordId: params.ladderRecordId,
      learningVoidId: params.learningVoidId,
      dependencyKind: spec.dependencyKind,
      ...(spec.dependencyKind === 'source_snapshot' ? { sourceSnapshotId: spec.sourceSnapshotId } : {}),
      ...(spec.dependencyKind === 'source_excerpt' ? { sourceExcerptId: spec.sourceExcerptId } : {}),
      ...(spec.dependencyKind === 'case' ? { caseId: spec.caseId } : {}),
      ...(spec.dependencyKind === 'submission' ? { submissionId: spec.submissionId } : {}),
      ...(spec.dependencyKind === 'attempt' ? { attemptId: spec.attemptId } : {}),
      ...(spec.dependencyKind === 'assessment_opportunity' ? { assessmentOpportunityId: spec.assessmentOpportunityId } : {}),
      pinnedRevision: spec.pinnedRevision,
      createdAt: params.now,
    })
    if (spec.dependencyKind === 'source_snapshot') {
      await stampPhaseEDependencyFlag(ctx, params.userId, { kind: 'source_snapshot', id: spec.sourceSnapshotId })
    }
    else if (spec.dependencyKind === 'source_excerpt') {
      await stampPhaseEDependencyFlag(ctx, params.userId, { kind: 'source_excerpt', id: spec.sourceExcerptId })
    }
    else if (spec.dependencyKind === 'submission') {
      await stampPhaseEDependencyFlag(ctx, params.userId, { kind: 'response', id: spec.submissionId })
    }
  }
}

async function collectSubmissionDependencies(
  ctx: ReadDbCtx,
  userId: string,
  submissionId: Id<'learnResponses'>,
): Promise<{
  specs: DependencySpec[]
  sourceSnapshotIds: Id<'learnSourceSnapshots'>[]
  sourceExcerptIds: Id<'learnSourceExcerpts'>[]
  linksAvailable: boolean
}> {
  const links = await ctx.db.query('learnResponseEvidenceLinks')
    .withIndex('by_userId_and_submissionId', q => q.eq('userId', userId).eq('submissionId', submissionId))
    .take(MAX_RESPONSE_EVIDENCE_LINKS_READ + 1)

  const specs: DependencySpec[] = []
  const sourceSnapshotIds = new Set<Id<'learnSourceSnapshots'>>()
  const sourceExcerptIds = new Set<Id<'learnSourceExcerpts'>>()
  let linksAvailable = links.length > 0 && links.length <= MAX_RESPONSE_EVIDENCE_LINKS_READ

  for (const link of links.slice(0, MAX_RESPONSE_EVIDENCE_LINKS_READ)) {
    if (link.evidenceStatus !== 'available' || link.invalidatedAt !== undefined) {
      linksAvailable = false
    }
    if (link.dependency.kind === 'snapshot') {
      sourceSnapshotIds.add(link.dependency.sourceSnapshotId)
      specs.push({
        dependencyKind: 'source_snapshot',
        sourceSnapshotId: link.dependency.sourceSnapshotId,
        pinnedRevision: link.dependency.sourceRecordRevision,
      })
    }
  }

  return {
    specs,
    sourceSnapshotIds: [...sourceSnapshotIds],
    sourceExcerptIds: [...sourceExcerptIds],
    linksAvailable,
  }
}

async function collectSessionContentSourceDependencies(
  ctx: ReadDbCtx,
  userId: string,
  sessionContentId: Id<'sessionContent'>,
): Promise<{
  specs: DependencySpec[]
  sourceSnapshotIds: Id<'learnSourceSnapshots'>[]
  sourceExcerptIds: Id<'learnSourceExcerpts'>[]
  allLive: boolean
}> {
  const claims = await ctx.db.query('sessionContentClaims')
    .withIndex('by_userId_and_sessionContentId_and_order', q => q.eq('userId', userId).eq('sessionContentId', sessionContentId))
    .take(33)
  if (claims.length === 0 || claims.length > 32) {
    return { specs: [], sourceSnapshotIds: [], sourceExcerptIds: [], allLive: false }
  }
  const specs: DependencySpec[] = []
  const sourceSnapshotIds = new Set<Id<'learnSourceSnapshots'>>()
  const sourceExcerptIds = new Set<Id<'learnSourceExcerpts'>>()
  let allLive = true

  for (const claim of claims) {
    const supports = await ctx.db.query('learnClaimSupports')
      .withIndex('by_userId_and_sessionContentClaimId', q => q.eq('userId', userId).eq('sessionContentClaimId', claim._id))
      .take(9)
    if (supports.length === 0 || supports.length > 8) {
      allLive = false
      continue
    }
    for (const support of supports) {
      if (
        support.entailment !== 'entailed'
        || support.conflictStatus !== 'clear'
        || support.evidenceStatus !== 'evidence_available'
      ) {
        allLive = false
      }
      sourceExcerptIds.add(support.sourceExcerptId)
      specs.push({
        dependencyKind: 'source_excerpt',
        sourceExcerptId: support.sourceExcerptId,
        pinnedRevision: 1,
      })
      if (support.sourceSnapshotId) {
        sourceSnapshotIds.add(support.sourceSnapshotId)
        specs.push({
          dependencyKind: 'source_snapshot',
          sourceSnapshotId: support.sourceSnapshotId,
          pinnedRevision: 1,
        })
      }
    }
  }

  return {
    specs,
    sourceSnapshotIds: [...sourceSnapshotIds],
    sourceExcerptIds: [...sourceExcerptIds],
    allLive: allLive && (sourceSnapshotIds.size > 0 || sourceExcerptIds.size > 0),
  }
}

async function resolveScopeAuthorities(
  ctx: ReadDbCtx,
  userId: string,
  learningVoidId: Id<'learningVoids'>,
  blueprintRevisionId: Id<'learnBlueprintRevisions'>,
  objectiveId: Id<'learnObjectives'>,
) {
  const [learningVoid, blueprint, objective] = await Promise.all([
    ctx.db.get(learningVoidId),
    ctx.db.get(blueprintRevisionId),
    ctx.db.get(objectiveId),
  ])
  if (
    !learningVoid || learningVoid.userId !== userId
    || !blueprint || blueprint.userId !== userId || blueprint.learningVoidId !== learningVoidId
    || !objective || objective.userId !== userId || objective.blueprintRevisionId !== blueprintRevisionId
  ) {
    return null
  }
  const epoch = resolvePhaseEMasteryLadderEpoch([
    learningVoid.teachingExecutionRef,
    blueprint.teachingExecutionRef,
  ])
  if (!epoch.active) return null
  return { learningVoid, blueprint, objective, epoch }
}

async function buildReplayEventsForScope(
  ctx: ReadDbCtx,
  params: {
    userId: string
    learningVoidId: Id<'learningVoids'>
    blueprintRevisionId: Id<'learnBlueprintRevisions'>
    objectiveId: Id<'learnObjectives'>
    objective: Doc<'learnObjectives'>
    ladderRecord: Doc<'learnMasteryLadderRecords'>
    dependencies: readonly Doc<'learnMasteryLadderDependencies'>[]
    decisions: readonly Doc<'learnMasteryLadderDecisions'>[]
    expectedEpochRef: StoredLearnTeachingExecutionRef
    extraSubmissionIds?: readonly Id<'learnResponses'>[]
    extraAttemptIds?: readonly Id<'masteryAttempts'>[]
  },
): Promise<{
  events: MasteryLadderEventInput[]
  contractCheck: ObjectiveContractV2Check
  exposureHistoryUnknown: boolean
  invalidatedSourceSnapshotIds: string[]
  invalidatedSourceExcerptIds: string[]
  invalidatedCaseIds: string[]
  invalidatedSubmissionIds: string[]
  invalidatedAttemptIds: string[]
  invalidatedOpportunityIds: string[]
  discoveredSpecs: DependencySpec[]
}> {
  const { userId, learningVoidId, blueprintRevisionId, objectiveId } = params
  const contractCheck = parseObjectiveAssessmentContractV2(params.objective)
  const contractV2 = contractCheck.ok ? contractCheck.contract : undefined

  const invalidatedSourceSnapshotIds = new Set<string>()
  const invalidatedSourceExcerptIds = new Set<string>()
  const invalidatedCaseIds = new Set<string>()
  const invalidatedSubmissionIds = new Set<string>()
  const invalidatedAttemptIds = new Set<string>()
  const invalidatedOpportunityIds = new Set<string>()

  const submissionIds = new Set<Id<'learnResponses'>>(params.extraSubmissionIds ?? [])
  const attemptIds = new Set<Id<'masteryAttempts'>>(params.extraAttemptIds ?? [])
  const submissionOrderByKey = new Map<string, number>()

  for (const dep of params.dependencies) {
    if (dep.submissionId) submissionIds.add(dep.submissionId)
    if (dep.attemptId) attemptIds.add(dep.attemptId)
    if (dep.invalidatedAt !== undefined) {
      if (dep.sourceSnapshotId) invalidatedSourceSnapshotIds.add(String(dep.sourceSnapshotId))
      if (dep.sourceExcerptId) invalidatedSourceExcerptIds.add(String(dep.sourceExcerptId))
      if (dep.caseId) invalidatedCaseIds.add(String(dep.caseId))
      if (dep.submissionId) invalidatedSubmissionIds.add(String(dep.submissionId))
      if (dep.attemptId) invalidatedAttemptIds.add(String(dep.attemptId))
      if (dep.assessmentOpportunityId) invalidatedOpportunityIds.add(String(dep.assessmentOpportunityId))
    }
  }

  for (const decision of params.decisions) {
    if (decision.submissionId) {
      submissionIds.add(decision.submissionId)
      const key = String(decision.submissionId)
      const existingSeq = submissionOrderByKey.get(key)
      if (existingSeq === undefined || decision.sequence < existingSeq) {
        submissionOrderByKey.set(key, decision.sequence)
      }
    }
    if (decision.attemptId) {
      attemptIds.add(decision.attemptId)
    }
  }

  for (const proof of [...params.ladderRecord.independentBasis, ...params.ladderRecord.retainedBasis]) {
    submissionIds.add(proof.submissionId)
    attemptIds.add(proof.attemptId)
    const key = String(proof.submissionId)
    const existingSeq = submissionOrderByKey.get(key)
    if (existingSeq === undefined || proof.sequence < existingSeq) {
      submissionOrderByKey.set(key, proof.sequence)
    }
  }
  if (params.ladderRecord.practisingEvidenceSubmissionId) {
    submissionIds.add(params.ladderRecord.practisingEvidenceSubmissionId)
  }

  // Load attempts and map them by submissionId so scored attempts merge with accepted responses.
  const attemptBySubmission = new Map<string, Doc<'masteryAttempts'>>()
  const standaloneAttempts: Doc<'masteryAttempts'>[] = []
  for (const attemptId of attemptIds) {
    const attempt = await ctx.db.get(attemptId)
    if (!attempt || attempt.userId !== userId) continue
    if (attempt.blueprintRevisionId !== blueprintRevisionId || attempt.objectiveId !== objectiveId) continue
    if (attempt.submissionId) {
      submissionIds.add(attempt.submissionId)
      attemptBySubmission.set(String(attempt.submissionId), attempt)
    }
    else {
      standaloneAttempts.push(attempt)
    }
  }

  const events: MasteryLadderEventInput[] = []
  const discoveredSpecs: DependencySpec[] = []
  const snapshotCache = new Map<string, Doc<'learnSourceSnapshots'> | null>()
  const excerptCache = new Map<string, Doc<'learnSourceExcerpts'> | null>()

  const checkSnapshotLive = async (snapshotId: Id<'learnSourceSnapshots'>): Promise<boolean> => {
    const key = String(snapshotId)
    if (!snapshotCache.has(key)) {
      const snapshot = await ctx.db.get(snapshotId)
      snapshotCache.set(key, snapshot && !await isPublicEvidenceWithdrawn(ctx, snapshot) ? snapshot : null)
    }
    const snap = snapshotCache.get(key) ?? null
    const live = isSourceSnapshotLive(snap, userId, learningVoidId)
    if (!live) invalidatedSourceSnapshotIds.add(key)
    return live
  }

  const checkExcerptLive = async (excerptId: Id<'learnSourceExcerpts'>): Promise<boolean> => {
    const key = String(excerptId)
    if (!excerptCache.has(key)) {
      excerptCache.set(key, await ctx.db.get(excerptId))
    }
    const excerpt = excerptCache.get(key) ?? null
    const live = isSourceExcerptLive(excerpt, userId)
    if (!live) invalidatedSourceExcerptIds.add(key)
    return live
  }

  // Reconstruct teaching/help exposures newest-first for the capability (24h gap enforcement).
  // Fail closed on overflow or any unresolved (`unknown` / `possible`) exposure row for this objective.
  const rawExposures = await ctx.db.query('learnAssessmentExposures')
    .withIndex('by_userId_and_learningVoidId', q =>
      q.eq('userId', userId).eq('learningVoidId', learningVoidId))
    .order('desc')
    .take(MAX_LADDER_EXPOSURES_READ + 1)

  let exposureHistoryUnknown = rawExposures.length > MAX_LADDER_EXPOSURES_READ
  const exposures = exposureHistoryUnknown ? rawExposures.slice(0, MAX_LADDER_EXPOSURES_READ) : rawExposures

  let exposureSeq = 0
  for (const exposure of exposures) {
    if (exposure.objectiveId !== objectiveId) continue
    if (exposure.status === 'unknown' || exposure.status === 'possible') {
      exposureHistoryUnknown = true
      continue
    }
    if (!['granted', 'acknowledged', 'known'].includes(exposure.status)) continue
    const isTeachingOrHelp = exposure.purpose === 'teaching'
      || exposure.purpose === 'feedback'
      || (exposure.purpose === 'practice' && (exposure.assessmentOpportunityId === undefined || exposure.practiceHelp !== undefined))
    if (!isTeachingOrHelp) continue
    const epochMatch = resolvePhaseEMasteryLadderEpoch([
      params.expectedEpochRef,
      exposure.teachingExecutionRef,
    ])
    if (!epochMatch.active) continue
    exposureSeq += 1
    events.push({
      kind: 'teaching_or_help',
      eventId: `exposure:${String(exposure._id)}`,
      sequence: exposureSeq,
      occurredAtUtcMs: exposure.serverTime,
      origin: 'phase_e',
      inScope: true,
      substantive: true,
    })
  }

  // Reconstruct canonical events for every tracked submission.
  let fallbackSequence = params.ladderRecord.lastDecisionSequence
  for (const submissionId of submissionIds) {
    const response = await ctx.db.get(submissionId)
    if (!response || response.userId !== userId || response.scopeKind !== 'v2') continue
    if (
      response.learningVoidId !== learningVoidId
      || response.blueprintRevisionId !== blueprintRevisionId
      || response.objectiveId !== objectiveId
    ) {
      continue
    }

    const epochMatch = resolvePhaseEMasteryLadderEpoch([
      params.expectedEpochRef,
      response.teachingExecutionRef,
    ])
    const origin = epochMatch.active ? 'phase_e' as const : 'phase_c' as const
    const seq = submissionOrderByKey.get(String(submissionId)) ?? (++fallbackSequence)

    discoveredSpecs.push({
      dependencyKind: 'submission',
      submissionId: response._id,
      pinnedRevision: 1,
    })

    const linkEvidence = await collectSubmissionDependencies(ctx, userId, response._id)
    discoveredSpecs.push(...linkEvidence.specs)
    const sourceSnapshotIds = new Set<string>(linkEvidence.sourceSnapshotIds.map(String))
    const sourceExcerptIds = new Set<string>(linkEvidence.sourceExcerptIds.map(String))

    let allSourcesLive = linkEvidence.linksAvailable
    for (const snapId of linkEvidence.sourceSnapshotIds) {
      if (!await checkSnapshotLive(snapId)) allSourcesLive = false
    }

    // Practice / formative response slot (non-assessment response)
    if ('responseSlotId' in response && response.responseSlotId !== undefined) {
      const rawSlot = await ctx.db.get(response.responseSlotId)
      const slot = rawSlot && rawSlot.userId === userId ? rawSlot : null
      const activityKind = slot?.stage === 'practice' || slot?.stage === 'teach_back'
        ? 'practice' as const
        : slot?.stage === 'diagnostic'
          ? 'formative' as const
          : 'application' as const
      const evidenceInvalidated = !slot
        || response.evidenceStatus !== 'available'
        || response.invalidatedAt !== undefined
        || !allSourcesLive
      events.push({
        kind: 'practice_response',
        eventId: `submission:${String(response._id)}`,
        sequence: seq,
        occurredAtUtcMs: response.acceptedAt,
        origin,
        inScope: true,
        submissionId: String(response._id),
        activityKind,
        accepted: true,
        substantive: true,
        rawBodyPurged: response.bodyAvailability === 'purged',
        evidenceInvalidated,
        sourceSnapshotIds: [...sourceSnapshotIds],
        sourceExcerptIds: [...sourceExcerptIds],
      })
      continue
    }

    // Sealed assessment submission
    const opportunity = 'assessmentOpportunityId' in response && response.assessmentOpportunityId
      ? await ctx.db.get(response.assessmentOpportunityId)
      : null
    let attempt = attemptBySubmission.get(String(response._id))
    if (!attempt && opportunity?.authoritativeAttemptId) {
      const loadedAttempt = await ctx.db.get(opportunity.authoritativeAttemptId)
      if (
        loadedAttempt
        && loadedAttempt.userId === userId
        && loadedAttempt.submissionId === response._id
      ) {
        attempt = loadedAttempt
      }
    }

    if (opportunity) {
      discoveredSpecs.push({
        dependencyKind: 'assessment_opportunity',
        assessmentOpportunityId: opportunity._id,
        pinnedRevision: opportunity.revision,
      })
    }

    const caseId = extractResponseCaseId(response) ?? extractOpportunityCaseId(opportunity)
    if (caseId) {
      discoveredSpecs.push({
        dependencyKind: 'case',
        caseId,
        pinnedRevision: 1,
      })
    }

    if (attempt) {
      discoveredSpecs.push({
        dependencyKind: 'attempt',
        attemptId: attempt._id,
        pinnedRevision: attempt.masteryRecordRevision ?? 1,
      })
    }

    // Also collect sessionContent claim/support excerpt dependencies when present.
    if (response.contextPins.kind === 'session') {
      const contentDeps = await collectSessionContentSourceDependencies(
        ctx,
        userId,
        response.contextPins.sessionContentId,
      )
      discoveredSpecs.push(...contentDeps.specs)
      for (const snapId of contentDeps.sourceSnapshotIds) {
        sourceSnapshotIds.add(String(snapId))
        if (!await checkSnapshotLive(snapId)) allSourcesLive = false
      }
      for (const excerptId of contentDeps.sourceExcerptIds) {
        sourceExcerptIds.add(String(excerptId))
        if (!await checkExcerptLive(excerptId)) allSourcesLive = false
      }
      if (!contentDeps.allLive && linkEvidence.sourceSnapshotIds.length === 0) {
        allSourcesLive = false
      }
    }

    const deliveryGrant = 'deliveryGrantId' in response && response.deliveryGrantId
      ? await ctx.db.get(response.deliveryGrantId)
      : opportunity?.deliveryGrantId
        ? await ctx.db.get(opportunity.deliveryGrantId)
        : null

    const session = response.contextPins.kind === 'session'
      ? await ctx.db.get(response.contextPins.studySessionId)
      : null

    const purposeKind = opportunity?.purpose.kind ?? attempt?.kind ?? 'independent_application'
    const assessmentKind: MasteryLadderAssessmentKind = purposeKind === 'retained_transfer'
      ? 'retained_transfer'
      : purposeKind === 'calibration'
        ? 'calibration'
        : purposeKind === 'measurement_cold'
          ? 'measurement_cold'
          : purposeKind === 'measurement_delayed'
            ? 'measurement_delayed'
            : 'independent_application'

    const separatelyDeliveredTestOnly = (
      opportunity !== null && isLearnAssessmentTestOnly(opportunity.purpose)
    ) || session?.placementKind === 'retained_review'

    const scoringStatus: 'scored' | 'pending' | 'failed' = attempt
      ? 'scored'
      : opportunity?.phase === 'retryable_failure' || opportunity?.phase === 'reconciliation_required' || opportunity?.phase === 'invalid'
        ? 'failed'
        : 'pending'

    const assistance: 'unassisted' | 'assisted' | 'unknown' = response.assistanceSnapshot.state === 'unassisted'
      && (attempt === undefined || (attempt.usedHint === false && attempt.usedReveal === false))
      ? 'unassisted'
      : response.assistanceSnapshot.state === 'assisted'
        || attempt?.usedHint === true
        || attempt?.usedReveal === true
        ? 'assisted'
        : 'unknown'

    const caseRow = caseId ? await ctx.db.get(caseId) : null
    const caseValidated = caseRow !== null
      && caseRow.userId === userId
      && (caseRow.identityValidationId !== undefined || caseRow.artifactIdentityValidationId !== undefined)
    const exclusionReasons = response.validitySnapshot.exclusionReasons
    const caseNovelty: 'unseen' | 'seen' | 'unknown' = !caseId || !caseValidated
      ? 'unknown'
      : exclusionReasons.some(code => code.includes('novel') || code.includes('exposed') || code.includes('repeated'))
        ? 'seen'
        : exclusionReasons.some(code => code.includes('unknown_history'))
          ? 'unknown'
          : 'unseen'

    // Raw body purge alone (`response.bodyAvailability === 'purged'`) does NOT invalidate proof
    // when permitted verdict, T0 sources, and pins remain intact.
    // Only exempt acceptance-time `currentEligibility === 'excluded'` when the response is already
    // non-qualifying by assistance or non-mastery assessment kind; all other non-eligible states
    // (`unknown`, post-acceptance exclusion, or unassisted mastery-grade acceptance exclusions like
    // `outside_window` / `pins_mismatch` / `not_delivered`) fail closed as `responseValid = false`.
    const acceptanceNonQualifyingExclusion = response.currentEligibility === 'excluded'
      && response.validitySnapshot.status === 'excluded'
      && (
        assistance === 'assisted'
        || assistance === 'unknown'
        || assessmentKind === 'calibration'
        || assessmentKind === 'measurement_cold'
        || assessmentKind === 'measurement_delayed'
      )
    const responseValid = response.evidenceStatus === 'available'
      && response.invalidatedAt === undefined
      && (response.currentEligibility === 'eligible' || acceptanceNonQualifyingExclusion)
    const opportunityValid = !opportunity
      || (opportunity.evidenceStatus === 'available' && opportunity.invalidatedAt === undefined && opportunity.phase !== 'invalid')

    const responseAssessmentPins = 'assessmentPins' in response ? response.assessmentPins : undefined
    const responseScoringBinding = 'scoringBinding' in response ? response.scoringBinding : undefined
    const isDeterministicOrMeasurement = responseScoringBinding?.kind === 'deterministic'
      || responseAssessmentPins?.kind === 'measurement'
    const malformedOrNonV2ModelRubric = !isDeterministicOrMeasurement && (
      responseAssessmentPins === undefined
      || responseScoringBinding === undefined
      || (responseAssessmentPins.kind === 'session_application' && responseAssessmentPins.rubricVersion !== LEARN_V2_ASSESSMENT_V2_VERSION)
    )
    const verdictValid = responseValid && opportunityValid && !malformedOrNonV2ModelRubric
    const t0Backed = allSourcesLive && sourceSnapshotIds.size > 0
    const criterionResults = attempt ? parseCriterionResultsJson(attempt.criterionResultsJson) : undefined

    events.push({
      kind: 'assessment_result',
      eventId: `submission:${String(response._id)}`,
      sequence: seq,
      occurredAtUtcMs: response.acceptedAt,
      origin,
      inScope: true,
      submissionId: String(response._id),
      ...(attempt ? { attemptId: String(attempt._id) } : {}),
      ...(opportunity ? { assessmentOpportunityId: String(opportunity._id) } : {}),
      caseId: caseId ? String(caseId) : `missing-case:${String(response._id)}`,
      route: response.contextPins.kind === 'session' && response.contextPins.canvas ? 'canvas' : 'today',
      assessmentKind,
      separatelyDeliveredTestOnly,
      scoringStatus,
      assistance,
      caseNovelty,
      t0Backed,
      verdictValid,
      rawBodyPurged: response.bodyAvailability === 'purged',
      evidenceInvalidated: !verdictValid || !allSourcesLive,
      sourceSnapshotIds: [...sourceSnapshotIds],
      sourceExcerptIds: [...sourceExcerptIds],
      ...(deliveryGrant ? { grantedAtUtcMs: deliveryGrant.serverTime } : {}),
      acceptedAtUtcMs: response.acceptedAt,
      ...(attempt?.scoreCommittedAt !== undefined ? { scoreCommittedAtUtcMs: attempt.scoreCommittedAt } : {}),
      ...(attempt?.serverScorePercent !== undefined ? { scorePercent: attempt.serverScorePercent } : {}),
      ...(criterionResults !== undefined ? { criterionResults } : {}),
      scoringMode: isDeterministicOrMeasurement ? 'deterministic' : 'rubric_v2',
      ...(!isDeterministicOrMeasurement && !malformedOrNonV2ModelRubric && contractV2 !== undefined ? { contract: contractV2 } : {}),
      pasteObserved: response.assistanceSnapshot.pasteObserved === true,
      focusLossObserved: response.assistanceSnapshot.focusLossObserved === true,
    })
  }

  // Standalone legacy attempts (no submissionId) never seed Phase E ladder.
  for (const attempt of standaloneAttempts) {
    events.push({
      kind: 'assessment_result',
      eventId: `legacy-attempt:${String(attempt._id)}`,
      sequence: ++fallbackSequence,
      occurredAtUtcMs: attempt.attemptedAt,
      origin: 'legacy',
      inScope: true,
      submissionId: `legacy:${String(attempt._id)}`,
      attemptId: String(attempt._id),
      caseId: `legacy-case:${String(attempt._id)}`,
      assessmentKind: 'independent_application',
      separatelyDeliveredTestOnly: false,
      scoringStatus: 'scored',
      assistance: attempt.usedHint || attempt.usedReveal ? 'assisted' : 'unassisted',
      caseNovelty: 'unknown',
      t0Backed: false,
      verdictValid: false,
      acceptedAtUtcMs: attempt.attemptedAt,
      scoreCommittedAtUtcMs: attempt.scoreCommittedAt ?? attempt.attemptedAt,
      scorePercent: attempt.serverScorePercent,
    })
  }

  return {
    events,
    contractCheck,
    exposureHistoryUnknown,
    invalidatedSourceSnapshotIds: [...invalidatedSourceSnapshotIds],
    invalidatedSourceExcerptIds: [...invalidatedSourceExcerptIds],
    invalidatedCaseIds: [...invalidatedCaseIds],
    invalidatedSubmissionIds: [...invalidatedSubmissionIds],
    invalidatedAttemptIds: [...invalidatedAttemptIds],
    invalidatedOpportunityIds: [...invalidatedOpportunityIds],
    discoveredSpecs,
  }
}

function buildFailClosedEvaluation(
  ladderRecord: Doc<'learnMasteryLadderRecords'>,
  evidenceAvailability: 'reconciliation_pending' | 'evidence_unavailable',
  availabilityReasonCode: string,
): EvaluateMasteryLadderResult {
  return Object.freeze({
    assessmentVersion: LEARN_V2_ASSESSMENT_V2_VERSION,
    thresholdPolicyVersion: LEARN_V2_MASTERY_LADDER_THRESHOLD_VERSION,
    transitionPolicyVersion: LEARN_V2_MASTERY_LADDER_TRANSITION_VERSION,
    rung: ladderRecord.rung,
    liveReadiness: false,
    evidenceAvailability,
    availabilityReasonCode,
    proofSequenceEpoch: ladderRecord.proofSequenceEpoch,
    practisingEvidenceSubmissionId: ladderRecord.practisingEvidenceSubmissionId ? String(ladderRecord.practisingEvidenceSubmissionId) : undefined,
    practisingAtUtcMs: ladderRecord.practisingAtUtcMs,
    independentBasis: Object.freeze(ladderRecord.independentBasis.map(entry => Object.freeze({
      submissionId: String(entry.submissionId),
      attemptId: String(entry.attemptId),
      caseId: String(entry.caseId),
      acceptedAtUtcMs: entry.acceptedAtUtcMs,
      scoreCommittedAtUtcMs: entry.scoreCommittedAtUtcMs,
      sequence: entry.sequence,
    }))),
    independentAttainedAtUtcMs: ladderRecord.independentAttainedAtUtcMs,
    retainedBasis: Object.freeze(ladderRecord.retainedBasis.map(entry => Object.freeze({
      submissionId: String(entry.submissionId),
      attemptId: String(entry.attemptId),
      caseId: String(entry.caseId),
      acceptedAtUtcMs: entry.acceptedAtUtcMs,
      scoreCommittedAtUtcMs: entry.scoreCommittedAtUtcMs,
      sequence: entry.sequence,
    }))),
    retainedAttainedAtUtcMs: ladderRecord.retainedAttainedAtUtcMs,
    lastVerifiedResultAtUtcMs: ladderRecord.lastVerifiedResultAtUtcMs,
    lastTeachingOrHelpAtUtcMs: ladderRecord.lastTeachingOrHelpAtUtcMs,
    revokedAtUtcMs: ladderRecord.revokedAtUtcMs,
    excludedEventIds: Object.freeze([]),
    decisions: Object.freeze([]),
  })
}

export async function recomputeMasteryLadderRecord(
  ctx: WriteDbCtx,
  input: RecomputeMasteryLadderInput,
  extra?: Readonly<{
    extraSubmissionIds?: readonly Id<'learnResponses'>[]
    extraAttemptIds?: readonly Id<'masteryAttempts'>[]
  }>,
): Promise<RecomputeMasteryLadderResult> {
  if (!HAS_PHASE_E_CAPABILITIES || !LEARN_PHASE_E_CAPABILITIES.masteryLadder) {
    return { status: 'disabled', updated: false }
  }
  const authorities = await resolveScopeAuthorities(
    ctx,
    input.userId,
    input.learningVoidId,
    input.blueprintRevisionId,
    input.objectiveId,
  )
  if (!authorities) {
    return { status: 'inactive_epoch', updated: false }
  }

  const now = input.now ?? Date.now()
  const scopeKey = await masteryScopeKey(input.userId, input.blueprintRevisionId, input.objectiveId)
  let ladderRecord = await ctx.db.query('learnMasteryLadderRecords')
    .withIndex('by_userId_and_scopeKey', q => q.eq('userId', input.userId).eq('scopeKey', scopeKey))
    .unique()

  if (!ladderRecord) {
    const insertedId = await ctx.db.insert('learnMasteryLadderRecords', {
      userId: input.userId,
      scopeKey,
      learningVoidId: input.learningVoidId,
      blueprintRevisionId: input.blueprintRevisionId,
      objectiveId: input.objectiveId,
      assessmentVersion: LEARN_V2_ASSESSMENT_V2_VERSION,
      thresholdPolicyVersion: LEARN_V2_MASTERY_LADDER_THRESHOLD_VERSION,
      transitionPolicyVersion: LEARN_V2_MASTERY_LADDER_TRANSITION_VERSION,
      rung: 'unseen',
      liveReadiness: false,
      evidenceAvailability: 'available',
      proofSequenceEpoch: 0,
      recordRevision: 0,
      lastDecisionSequence: 0,
      independentBasis: [],
      retainedBasis: [],
      teachingEpochPin: authorities.epoch.ref,
      createdAt: now,
      updatedAt: now,
    })
    ladderRecord = (await ctx.db.get(insertedId))!
  }

  const [rawExistingDependencies, rawExistingDecisions] = await Promise.all([
    ctx.db.query('learnMasteryLadderDependencies')
      .withIndex('by_userId_and_ladderRecordId', q =>
        q.eq('userId', input.userId).eq('ladderRecordId', ladderRecord!._id))
      .take(MAX_LADDER_DEPENDENCIES_READ + 1),
    ctx.db.query('learnMasteryLadderDecisions')
      .withIndex('by_userId_and_ladderRecordId_and_sequence', q =>
        q.eq('userId', input.userId).eq('ladderRecordId', ladderRecord!._id))
      .take(MAX_LADDER_DECISIONS_READ + 1),
  ])

  const dependenciesOverflow = rawExistingDependencies.length > MAX_LADDER_DEPENDENCIES_READ
  const decisionsOverflow = rawExistingDecisions.length > MAX_LADDER_DECISIONS_READ
  const existingDependencies = dependenciesOverflow
    ? rawExistingDependencies.slice(0, MAX_LADDER_DEPENDENCIES_READ)
    : rawExistingDependencies
  const existingDecisions = decisionsOverflow
    ? rawExistingDecisions.slice(0, MAX_LADDER_DECISIONS_READ)
    : rawExistingDecisions

  const rungBefore = ladderRecord.rung
  const nextSequence = ladderRecord.lastDecisionSequence + 1
  const nextRevision = ladderRecord.recordRevision + 1

  if (dependenciesOverflow || decisionsOverflow) {
    const overflowReason = dependenciesOverflow ? 'dependency_history_overflow' : 'decision_history_overflow'
    await ctx.db.patch(ladderRecord._id, {
      liveReadiness: false,
      evidenceAvailability: 'reconciliation_pending',
      availabilityReasonCode: overflowReason,
      recordRevision: nextRevision,
      lastDecisionSequence: nextSequence,
      teachingEpochPin: authorities.epoch.ref,
      updatedAt: now,
    })

    const decisionId = await ctx.db.insert('learnMasteryLadderDecisions', {
      userId: input.userId,
      ladderRecordId: ladderRecord._id,
      scopeKey,
      learningVoidId: input.learningVoidId,
      blueprintRevisionId: input.blueprintRevisionId,
      objectiveId: input.objectiveId,
      sequence: nextSequence,
      proofSequenceEpoch: ladderRecord.proofSequenceEpoch,
      decisionKind: 'evidence_recomputed',
      thresholdPolicyVersion: LEARN_V2_MASTERY_LADDER_THRESHOLD_VERSION,
      transitionPolicyVersion: LEARN_V2_MASTERY_LADDER_TRANSITION_VERSION,
      rungBefore,
      rungAfter: rungBefore,
      liveReadinessAfter: false,
      reasonCode: overflowReason,
      ...(input.triggerMeta?.submissionId ? { submissionId: input.triggerMeta.submissionId } : {}),
      ...(input.triggerMeta?.attemptId ? { attemptId: input.triggerMeta.attemptId } : {}),
      ...(input.triggerMeta?.caseId ? { caseId: input.triggerMeta.caseId } : {}),
      ...(input.triggerMeta?.assessmentOpportunityId ? { assessmentOpportunityId: input.triggerMeta.assessmentOpportunityId } : {}),
      ...(input.triggerMeta?.acceptedAtUtcMs !== undefined ? { acceptedAtUtcMs: input.triggerMeta.acceptedAtUtcMs } : {}),
      ...(input.triggerMeta?.scoreCommittedAtUtcMs !== undefined ? { scoreCommittedAtUtcMs: input.triggerMeta.scoreCommittedAtUtcMs } : {}),
      teachingEpochPin: authorities.epoch.ref,
      createdAt: now,
    })

    if (input.triggerMeta?.submissionId) {
      await stampPhaseEDependencyFlag(ctx, input.userId, {
        kind: 'response',
        id: input.triggerMeta.submissionId,
      })
    }

    await markOwnerAndVoidHasMasteryLadderRecords(ctx, input.userId, authorities.learningVoid)
    await invalidateExistingAuditSlotOnFailClosedRecompute(ctx, {
      userId: input.userId,
      scopeKey,
      epochRef: authorities.epoch.ref,
      reasonCode: overflowReason,
      now,
    })

    return {
      status: 'recomputed',
      updated: true,
      ladderRecordId: ladderRecord._id,
      decisionId,
      evaluation: buildFailClosedEvaluation(ladderRecord, 'reconciliation_pending', overflowReason),
    }
  }

  const replay = await buildReplayEventsForScope(ctx, {
    userId: input.userId,
    learningVoidId: input.learningVoidId,
    blueprintRevisionId: input.blueprintRevisionId,
    objectiveId: input.objectiveId,
    objective: authorities.objective,
    ladderRecord,
    dependencies: existingDependencies,
    decisions: existingDecisions,
    expectedEpochRef: authorities.epoch.ref,
    extraSubmissionIds: extra?.extraSubmissionIds,
    extraAttemptIds: extra?.extraAttemptIds,
  })

  await ensureDependenciesTracked(ctx, {
    userId: input.userId,
    ladderRecordId: ladderRecord._id,
    learningVoidId: input.learningVoidId,
    existingDependencies,
    specs: replay.discoveredSpecs,
    now,
  })

  if (!replay.contractCheck.ok || replay.exposureHistoryUnknown) {
    const failClosedReason = !replay.contractCheck.ok ? replay.contractCheck.reasonCode : 'unknown_history'
    await ctx.db.patch(ladderRecord._id, {
      liveReadiness: false,
      evidenceAvailability: 'evidence_unavailable',
      availabilityReasonCode: failClosedReason,
      recordRevision: nextRevision,
      lastDecisionSequence: nextSequence,
      teachingEpochPin: authorities.epoch.ref,
      updatedAt: now,
    })

    const decisionId = await ctx.db.insert('learnMasteryLadderDecisions', {
      userId: input.userId,
      ladderRecordId: ladderRecord._id,
      scopeKey,
      learningVoidId: input.learningVoidId,
      blueprintRevisionId: input.blueprintRevisionId,
      objectiveId: input.objectiveId,
      sequence: nextSequence,
      proofSequenceEpoch: ladderRecord.proofSequenceEpoch,
      decisionKind: 'evidence_recomputed',
      thresholdPolicyVersion: LEARN_V2_MASTERY_LADDER_THRESHOLD_VERSION,
      transitionPolicyVersion: LEARN_V2_MASTERY_LADDER_TRANSITION_VERSION,
      rungBefore,
      rungAfter: rungBefore,
      liveReadinessAfter: false,
      reasonCode: failClosedReason,
      ...(input.triggerMeta?.submissionId ? { submissionId: input.triggerMeta.submissionId } : {}),
      ...(input.triggerMeta?.attemptId ? { attemptId: input.triggerMeta.attemptId } : {}),
      ...(input.triggerMeta?.caseId ? { caseId: input.triggerMeta.caseId } : {}),
      ...(input.triggerMeta?.assessmentOpportunityId ? { assessmentOpportunityId: input.triggerMeta.assessmentOpportunityId } : {}),
      ...(input.triggerMeta?.acceptedAtUtcMs !== undefined ? { acceptedAtUtcMs: input.triggerMeta.acceptedAtUtcMs } : {}),
      ...(input.triggerMeta?.scoreCommittedAtUtcMs !== undefined ? { scoreCommittedAtUtcMs: input.triggerMeta.scoreCommittedAtUtcMs } : {}),
      teachingEpochPin: authorities.epoch.ref,
      createdAt: now,
    })

    if (input.triggerMeta?.submissionId) {
      await stampPhaseEDependencyFlag(ctx, input.userId, {
        kind: 'response',
        id: input.triggerMeta.submissionId,
      })
    }

    await markOwnerAndVoidHasMasteryLadderRecords(ctx, input.userId, authorities.learningVoid)
    await invalidateExistingAuditSlotOnFailClosedRecompute(ctx, {
      userId: input.userId,
      scopeKey,
      epochRef: authorities.epoch.ref,
      reasonCode: failClosedReason,
      now,
    })

    return {
      status: 'recomputed',
      updated: true,
      ladderRecordId: ladderRecord._id,
      decisionId,
      evaluation: buildFailClosedEvaluation(ladderRecord, 'evidence_unavailable', failClosedReason),
    }
  }

  const evaluation = evaluateMasteryLadderV1({
    assessmentContract: replay.contractCheck.contract,
    events: replay.events,
    invalidatedSourceSnapshotIds: replay.invalidatedSourceSnapshotIds,
    invalidatedSourceExcerptIds: replay.invalidatedSourceExcerptIds,
    invalidatedCaseIds: replay.invalidatedCaseIds,
    invalidatedSubmissionIds: replay.invalidatedSubmissionIds,
    invalidatedAttemptIds: replay.invalidatedAttemptIds,
    invalidatedOpportunityIds: replay.invalidatedOpportunityIds,
  })

  const matchingDecision = input.triggerMeta?.submissionId
    ? [...evaluation.decisions].reverse().find(row => row.submissionId === String(input.triggerMeta!.submissionId))
    : evaluation.decisions.at(-1)

  const decisionKind: LearnMasteryLadderDecisionKind = input.triggerDecisionKind
    ?? matchingDecision?.decisionKind
    ?? 'evidence_recomputed'
  const reasonCode = input.reasonCode
    ?? matchingDecision?.reasonCode
    ?? 'recomputed'

  const toStoredBasis = (
    basis: EvaluateMasteryLadderResult['independentBasis'],
  ): Doc<'learnMasteryLadderRecords'>['independentBasis'] => basis.map(entry => ({
    submissionId: entry.submissionId as Id<'learnResponses'>,
    attemptId: entry.attemptId as Id<'masteryAttempts'>,
    caseId: entry.caseId as Id<'learnAssessmentCases'>,
    acceptedAtUtcMs: entry.acceptedAtUtcMs,
    scoreCommittedAtUtcMs: entry.scoreCommittedAtUtcMs,
    sequence: entry.sequence,
  }))

  await ctx.db.patch(ladderRecord._id, {
    rung: evaluation.rung,
    liveReadiness: evaluation.liveReadiness,
    evidenceAvailability: evaluation.evidenceAvailability,
    availabilityReasonCode: evaluation.availabilityReasonCode,
    proofSequenceEpoch: evaluation.proofSequenceEpoch,
    recordRevision: nextRevision,
    lastDecisionSequence: nextSequence,
    practisingEvidenceSubmissionId: evaluation.practisingEvidenceSubmissionId as Id<'learnResponses'> | undefined,
    practisingAtUtcMs: evaluation.practisingAtUtcMs,
    independentBasis: toStoredBasis(evaluation.independentBasis),
    independentAttainedAtUtcMs: evaluation.independentAttainedAtUtcMs,
    retainedBasis: toStoredBasis(evaluation.retainedBasis),
    retainedAttainedAtUtcMs: evaluation.retainedAttainedAtUtcMs,
    lastVerifiedResultAtUtcMs: evaluation.lastVerifiedResultAtUtcMs,
    lastTeachingOrHelpAtUtcMs: evaluation.lastTeachingOrHelpAtUtcMs,
    revokedAtUtcMs: evaluation.revokedAtUtcMs,
    teachingEpochPin: authorities.epoch.ref,
    updatedAt: now,
  })

  const decisionId = await ctx.db.insert('learnMasteryLadderDecisions', {
    userId: input.userId,
    ladderRecordId: ladderRecord._id,
    scopeKey,
    learningVoidId: input.learningVoidId,
    blueprintRevisionId: input.blueprintRevisionId,
    objectiveId: input.objectiveId,
    sequence: nextSequence,
    proofSequenceEpoch: evaluation.proofSequenceEpoch,
    decisionKind,
    thresholdPolicyVersion: LEARN_V2_MASTERY_LADDER_THRESHOLD_VERSION,
    transitionPolicyVersion: LEARN_V2_MASTERY_LADDER_TRANSITION_VERSION,
    rungBefore,
    rungAfter: evaluation.rung,
    liveReadinessAfter: evaluation.liveReadiness,
    reasonCode,
    ...(input.triggerMeta?.submissionId ? { submissionId: input.triggerMeta.submissionId } : {}),
    ...(input.triggerMeta?.attemptId ? { attemptId: input.triggerMeta.attemptId } : {}),
    ...(input.triggerMeta?.caseId ? { caseId: input.triggerMeta.caseId } : {}),
    ...(input.triggerMeta?.assessmentOpportunityId ? { assessmentOpportunityId: input.triggerMeta.assessmentOpportunityId } : {}),
    ...(input.triggerMeta?.acceptedAtUtcMs !== undefined ? { acceptedAtUtcMs: input.triggerMeta.acceptedAtUtcMs } : {}),
    ...(input.triggerMeta?.scoreCommittedAtUtcMs !== undefined ? { scoreCommittedAtUtcMs: input.triggerMeta.scoreCommittedAtUtcMs } : {}),
    teachingEpochPin: authorities.epoch.ref,
    createdAt: now,
  })

  if (input.triggerMeta?.submissionId) {
    await stampPhaseEDependencyFlag(ctx, input.userId, {
      kind: 'response',
      id: input.triggerMeta.submissionId,
    })
  }

  await markOwnerAndVoidHasMasteryLadderRecords(ctx, input.userId, authorities.learningVoid)

  await syncMasteryLadderAuditSlotAfterRecompute(ctx, {
    userId: input.userId,
    scopeKey,
    ladderRecordId: ladderRecord._id,
    learningVoidId: input.learningVoidId,
    blueprintRevisionId: input.blueprintRevisionId,
    objectiveId: input.objectiveId,
    objective: authorities.objective,
    contractV2: replay.contractCheck.contract,
    epochRef: authorities.epoch.ref,
    evaluation,
    replayEvents: replay.events,
    invalidatedSubmissionIds: replay.invalidatedSubmissionIds,
    invalidatedAttemptIds: replay.invalidatedAttemptIds,
    now,
  })

  return {
    status: 'recomputed',
    updated: true,
    ladderRecordId: ladderRecord._id,
    decisionId,
    evaluation,
  }
}

export async function recordMasteryLadderEvent(
  ctx: WriteDbCtx,
  input: RecordMasteryLadderEventInput,
): Promise<RecordMasteryLadderEventResult> {
  if (!HAS_PHASE_E_CAPABILITIES || !LEARN_PHASE_E_CAPABILITIES.masteryLadder) {
    return { status: 'disabled', updated: false }
  }

  const extraSubmissionIds: Id<'learnResponses'>[] = []
  const extraAttemptIds: Id<'masteryAttempts'>[] = []
  let triggerMeta: RecomputeMasteryLadderInput['triggerMeta']

  if (input.kind === 'mastery_attempt_committed') {
    if (input.submissionId) extraSubmissionIds.push(input.submissionId)
    extraAttemptIds.push(input.attemptId)
    triggerMeta = {
      ...(input.submissionId ? { submissionId: input.submissionId } : {}),
      attemptId: input.attemptId,
      ...(input.caseId ? { caseId: input.caseId } : {}),
      ...(input.assessmentOpportunityId ? { assessmentOpportunityId: input.assessmentOpportunityId } : {}),
      acceptedAtUtcMs: input.acceptedAtUtcMs,
      scoreCommittedAtUtcMs: input.scoreCommittedAtUtcMs,
    }
  }
  else if (input.kind === 'assessment_submission_accepted') {
    extraSubmissionIds.push(input.submissionId)
    triggerMeta = {
      submissionId: input.submissionId,
      ...(input.assessmentOpportunityId ? { assessmentOpportunityId: input.assessmentOpportunityId } : {}),
      acceptedAtUtcMs: input.acceptedAtUtcMs,
    }
  }
  else {
    extraSubmissionIds.push(input.submissionId)
    triggerMeta = {
      submissionId: input.submissionId,
      acceptedAtUtcMs: input.acceptedAtUtcMs,
    }
  }

  const recomputed = await recomputeMasteryLadderRecord(
    ctx,
    {
      userId: input.userId,
      learningVoidId: input.learningVoidId,
      blueprintRevisionId: input.blueprintRevisionId,
      objectiveId: input.objectiveId,
      triggerMeta,
      now: input.now,
    },
    { extraSubmissionIds, extraAttemptIds },
  )

  if (recomputed.status === 'disabled') return { status: 'disabled', updated: false }
  if (recomputed.status === 'inactive_epoch') return { status: 'inactive_epoch', updated: false }
  return {
    status: 'recorded',
    updated: true,
    ladderRecordId: recomputed.ladderRecordId,
    decisionId: recomputed.decisionId,
    evaluation: recomputed.evaluation,
  }
}

export async function invalidateMasteryLadderEvidence(
  ctx: WriteDbCtx,
  input: InvalidateMasteryLadderEvidenceInput,
): Promise<InvalidateMasteryLadderEvidenceResult> {
  if (!HAS_PHASE_E_CAPABILITIES || !LEARN_PHASE_E_CAPABILITIES.masteryLadder) {
    return { status: 'disabled', invalidatedDependencyCount: 0, recomputedRecordIds: [], hasMore: false }
  }

  const now = input.now ?? Date.now()
  let rawMatchingDeps: Doc<'learnMasteryLadderDependencies'>[]

  switch (input.target.kind) {
    case 'source_snapshot': {
      const targetId = input.target.sourceSnapshotId
      rawMatchingDeps = await ctx.db.query('learnMasteryLadderDependencies')
        .withIndex('by_userId_and_sourceSnapshotId_and_invalidatedAt', q =>
          q.eq('userId', input.userId).eq('sourceSnapshotId', targetId).eq('invalidatedAt', undefined))
        .take(MAX_INVALIDATION_AFFECTED_RECORDS + 1)
      break
    }
    case 'source_excerpt': {
      const targetId = input.target.sourceExcerptId
      rawMatchingDeps = await ctx.db.query('learnMasteryLadderDependencies')
        .withIndex('by_userId_and_sourceExcerptId_and_invalidatedAt', q =>
          q.eq('userId', input.userId).eq('sourceExcerptId', targetId).eq('invalidatedAt', undefined))
        .take(MAX_INVALIDATION_AFFECTED_RECORDS + 1)
      break
    }
    case 'case': {
      const targetId = input.target.caseId
      rawMatchingDeps = await ctx.db.query('learnMasteryLadderDependencies')
        .withIndex('by_userId_and_caseId_and_invalidatedAt', q =>
          q.eq('userId', input.userId).eq('caseId', targetId).eq('invalidatedAt', undefined))
        .take(MAX_INVALIDATION_AFFECTED_RECORDS + 1)
      break
    }
    case 'submission': {
      const targetId = input.target.submissionId
      rawMatchingDeps = await ctx.db.query('learnMasteryLadderDependencies')
        .withIndex('by_userId_and_submissionId_and_invalidatedAt', q =>
          q.eq('userId', input.userId).eq('submissionId', targetId).eq('invalidatedAt', undefined))
        .take(MAX_INVALIDATION_AFFECTED_RECORDS + 1)
      break
    }
  }

  const hasMore = rawMatchingDeps.length > MAX_INVALIDATION_AFFECTED_RECORDS
  const matchingDeps = hasMore ? rawMatchingDeps.slice(0, MAX_INVALIDATION_AFFECTED_RECORDS) : rawMatchingDeps

  const affectedLadderIds = new Set<Id<'learnMasteryLadderRecords'>>()
  for (const dep of matchingDeps) {
    await ctx.db.patch(dep._id, {
      invalidatedAt: now,
      invalidationReason: input.reason,
    })
    affectedLadderIds.add(dep.ladderRecordId)
  }

  const recomputedRecordIds: Id<'learnMasteryLadderRecords'>[] = []
  for (const ladderRecordId of affectedLadderIds) {
    const record = await ctx.db.get(ladderRecordId)
    if (!record || record.userId !== input.userId) continue
    const recomputed = await recomputeMasteryLadderRecord(ctx, {
      userId: input.userId,
      learningVoidId: record.learningVoidId,
      blueprintRevisionId: record.blueprintRevisionId,
      objectiveId: record.objectiveId,
      triggerDecisionKind: 'evidence_recomputed',
      reasonCode: input.reason,
      now,
    })
    if (recomputed.status === 'recomputed') {
      recomputedRecordIds.push(recomputed.ladderRecordId)
    }
  }

  return {
    status: 'ok',
    invalidatedDependencyCount: matchingDeps.length,
    recomputedRecordIds,
    hasMore,
  }
}

export type PhaseEMasteryLadderDeliveryGateResult =
  | { readonly active: false }
  | { readonly active: true, readonly allowed: true, readonly ref: StoredLearnTeachingExecutionRef }
  | {
    readonly active: true
    readonly allowed: false
    readonly reasonCode: LearnMasteryLadderUnavailableReason
    readonly ref: StoredLearnTeachingExecutionRef
  }

/**
 * Enforces Phase E Mastery Ladder delivery & sealed-acceptance invariants:
 * - Unseen-case novelty across routes (Today/Canvas) and missing inventory checks
 * - Supporting accepted T0 evidence presence
 * - Exposure history completeness for test-only checks
 * - 24h elapsed UTC post-teaching/practice/help gap at both grant and sealed acceptance
 * - 24h delay before 3rd Independent check and 7d/7d/30d UTC spacing for Retained checks
 *
 * Short-circuits with zero DB reads when Phase E capabilities are off.
 */
export async function evaluatePhaseEMasteryLadderDeliveryGate(
  ctx: ReadDbCtx,
  userId: string,
  opportunity: Doc<'learnAssessmentOpportunities'>,
  now: number,
  stage: 'grant' | 'acceptance',
): Promise<PhaseEMasteryLadderDeliveryGateResult> {
  if (!HAS_PHASE_E_CAPABILITIES || !LEARN_PHASE_E_CAPABILITIES.masteryLadder) {
    return { active: false }
  }
  const epoch = resolvePhaseEMasteryLadderEpoch([opportunity.teachingExecutionRef])
  if (!epoch.active) {
    return { active: false }
  }
  if (
    opportunity.purpose.kind === 'calibration'
    || opportunity.purpose.kind === 'measurement_cold'
    || opportunity.purpose.kind === 'measurement_delayed'
  ) {
    return { active: true, allowed: true, ref: epoch.ref }
  }

  const deny = (reasonCode: LearnMasteryLadderUnavailableReason): PhaseEMasteryLadderDeliveryGateResult => ({
    active: true,
    allowed: false,
    reasonCode,
    ref: epoch.ref,
  })

  // 1. Inventory & case identity validation.
  const caseId = extractOpportunityCaseId(opportunity)
  if (!caseId) return deny('inventory_unavailable')
  const caseRow = await ctx.db.get(caseId)
  if (
    !caseRow
    || caseRow.userId !== userId
    || (caseRow.identityValidationId === undefined && caseRow.artifactIdentityValidationId === undefined)
  ) {
    return deny('inventory_unavailable')
  }

  // 2. Cross-route unseen-case novelty check against prior ladder decisions & exposures.
  const priorCaseDecisions = await ctx.db.query('learnMasteryLadderDecisions')
    .withIndex('by_userId_and_caseId', q => q.eq('userId', userId).eq('caseId', caseId))
    .take(9)
  if (
    priorCaseDecisions.length > 8
    || priorCaseDecisions.some(row => row.assessmentOpportunityId !== opportunity._id)
  ) {
    return deny('novel_item_unavailable')
  }

  const priorCaseExposures = await ctx.db.query('learnAssessmentExposures')
    .withIndex('by_userId_and_caseId_and_serverTime', q =>
      q.eq('userId', userId).eq('caseId', caseId))
    .take(65)
  if (
    priorCaseExposures.length > 64
    || priorCaseExposures.some(row =>
      row.status !== 'requested_denied'
      && row.assessmentOpportunityId !== opportunity._id,
    )
  ) {
    return deny('novel_item_unavailable')
  }

  // Check if case was invalidated due to collision in ladder dependencies.
  const caseDependencies = await ctx.db.query('learnMasteryLadderDependencies')
    .withIndex('by_userId_and_caseId_and_invalidatedAt', q =>
      q.eq('userId', userId).eq('caseId', caseId).gt('invalidatedAt', 0))
    .take(1)
  if (caseDependencies.length > 0) {
    return deny('novel_item_unavailable')
  }

  // 3. Supporting T0 source evidence check.
  const objectiveSources = await ctx.db.query('learnObjectiveSources')
    .withIndex('by_userId_and_objectiveId_and_sourceSnapshotId', q =>
      q.eq('userId', userId).eq('objectiveId', opportunity.objectiveId))
    .take(MAX_OBJECTIVE_SOURCES_READ)
  let hasLiveT0Support = false
  for (const link of objectiveSources) {
    if (link.coverage === 'gap') continue
    const snap = await ctx.db.get(link.sourceSnapshotId)
    if (snap && isSourceSnapshotLive(snap, userId, opportunity.learningVoidId) && !await isPublicEvidenceWithdrawn(ctx, snap)) {
      hasLiveT0Support = true
      break
    }
  }
  if (!hasLiveT0Support) {
    return deny('evidence_unavailable')
  }

  // 4. Determine whether this check requires test-only spacing & 24h teaching/help gap.
  const session = opportunity.contextPins.kind === 'session'
    ? await ctx.db.get(opportunity.contextPins.studySessionId)
    : null
  const isTestOnlyCheck = isLearnAssessmentTestOnly(opportunity.purpose)
    || session?.placementKind === 'retained_review'

  const scopeState = await getMasteryLadderStateForScope(
    ctx,
    userId,
    opportunity.blueprintRevisionId,
    opportunity.objectiveId,
  )
  const ladderRecord = scopeState.record

  if (!isTestOnlyCheck) {
    return { active: true, allowed: true, ref: epoch.ref }
  }

  // 5. Exposure history completeness required for test-only checks.
  const catalog = await ctx.db.query('learnAssessmentCatalogs')
    .withIndex('by_userId', q => q.eq('userId', userId))
    .unique()
  if (!catalog || catalog.historyCompleteness !== 'prospective_complete' || !catalog.historyCoverageWatermark) {
    return deny('unknown_history')
  }

  // 6. Compute latest substantive teaching/practice/help timestamp for this capability (newest-first, fail-closed).
  let latestTeachingOrHelpAt: number | undefined = ladderRecord?.lastTeachingOrHelpAtUtcMs
  const exposures = await ctx.db.query('learnAssessmentExposures')
    .withIndex('by_userId_and_learningVoidId', q =>
      q.eq('userId', userId).eq('learningVoidId', opportunity.learningVoidId))
    .order('desc')
    .take(MAX_LADDER_EXPOSURES_READ + 1)
  if (exposures.length > MAX_LADDER_EXPOSURES_READ) {
    return deny('unknown_history')
  }

  for (const exposure of exposures) {
    if (exposure.objectiveId !== opportunity.objectiveId) continue
    if (exposure.serverTime > now) continue
    if (exposure.status === 'unknown' || exposure.status === 'possible') {
      return deny('unknown_history')
    }
    if (!['granted', 'acknowledged', 'known'].includes(exposure.status)) continue
    const isTeachingOrHelp = exposure.purpose === 'teaching'
      || exposure.purpose === 'feedback'
      || (exposure.purpose === 'practice' && (exposure.assessmentOpportunityId === undefined || exposure.practiceHelp !== undefined))
    if (!isTeachingOrHelp) continue
    latestTeachingOrHelpAt = latestTeachingOrHelpAt === undefined
      ? exposure.serverTime
      : Math.max(latestTeachingOrHelpAt, exposure.serverTime)
  }

  if (
    latestTeachingOrHelpAt !== undefined
    && now - latestTeachingOrHelpAt < LEARN_V2_MASTERY_LADDER_LIMITS.teachingGapMs
  ) {
    return deny('teaching_gap_not_met')
  }

  // At sealed acceptance, also confirm the original delivery grant exists and satisfied the 24h teaching gap
  // and spacing windows.
  let grantTimeMs = now
  if (stage === 'acceptance') {
    if (!opportunity.deliveryGrantId) {
      return deny('unknown_history')
    }
    const grant = await ctx.db.get(opportunity.deliveryGrantId)
    if (!grant || grant.userId !== userId) {
      return deny('unknown_history')
    }
    grantTimeMs = grant.serverTime
    if (
      latestTeachingOrHelpAt !== undefined
      && grant.serverTime - latestTeachingOrHelpAt < LEARN_V2_MASTERY_LADDER_LIMITS.teachingGapMs
    ) {
      return deny('teaching_gap_not_met')
    }
  }

  // 7. Enforce Independent 3rd-pass 24h delay or Retained 7d/7d/30d UTC spacing.
  const effectiveEarliestCheckMs = Math.min(grantTimeMs, now)
  const isRetainedStage = ladderRecord !== null
    && (ladderRecord.rung === 'independent' || ladderRecord.rung === 'retained')
    && ladderRecord.liveReadiness === true

  if (opportunity.purpose.kind === 'retained_transfer') {
    if (isRetainedStage && ladderRecord.independentAttainedAtUtcMs !== undefined) {
      if (ladderRecord.retainedBasis.length === 0) {
        if (effectiveEarliestCheckMs - ladderRecord.independentAttainedAtUtcMs < LEARN_V2_MASTERY_LADDER_LIMITS.retainedStepMinGapMs) {
          return deny('retained_spacing_not_met')
        }
      }
      else if (ladderRecord.retainedBasis.length === 1) {
        const firstRetainedAt = ladderRecord.retainedBasis[0]!.acceptedAtUtcMs
        if (effectiveEarliestCheckMs - firstRetainedAt < LEARN_V2_MASTERY_LADDER_LIMITS.retainedStepMinGapMs) {
          return deny('retained_spacing_not_met')
        }
      }
      else if (ladderRecord.retainedBasis.length === 2) {
        const firstRetainedAt = ladderRecord.retainedBasis[0]!.acceptedAtUtcMs
        const secondRetainedAt = ladderRecord.retainedBasis[1]!.acceptedAtUtcMs
        if (
          effectiveEarliestCheckMs - secondRetainedAt < LEARN_V2_MASTERY_LADDER_LIMITS.retainedStepMinGapMs
          || effectiveEarliestCheckMs - firstRetainedAt < LEARN_V2_MASTERY_LADDER_LIMITS.retainedTotalSpanMinMs
        ) {
          return deny('retained_spacing_not_met')
        }
      }
      return { active: true, allowed: true, ref: epoch.ref }
    }

    // If not yet Independent, a separately delivered test-only check may only serve as the 3rd Independent pass
    // once 2 prior distinct passes exist and >= 24 elapsed UTC hours have passed since the 2nd pass.
    if (ladderRecord && ladderRecord.independentBasis.length === 2) {
      const secondPassAt = ladderRecord.independentBasis[1]!.acceptedAtUtcMs
      if (effectiveEarliestCheckMs - secondPassAt < LEARN_V2_MASTERY_LADDER_LIMITS.independentDelayMs) {
        return deny('independent_delay_not_met')
      }
      return { active: true, allowed: true, ref: epoch.ref }
    }

    return deny('retained_promotion_ineligible')
  }

  if (ladderRecord && !isRetainedStage && ladderRecord.independentBasis.length === 2) {
    const secondPassAt = ladderRecord.independentBasis[1]!.acceptedAtUtcMs
    if (effectiveEarliestCheckMs - secondPassAt < LEARN_V2_MASTERY_LADDER_LIMITS.independentDelayMs) {
      return deny('independent_delay_not_met')
    }
  }

  return { active: true, allowed: true, ref: epoch.ref }
}
