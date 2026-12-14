import { hasStoredPilotScope, isRetiringPilot, pilotMarkerForMember, withStoredPilotMembership } from './lib/learnV2PilotBoundary'
import { patchLearnCheckProgress } from './lib/learnV2PilotCheckDisposition'
import { observePilotTodayRouteLoss } from './lib/learnV2PilotDeliveryWindow'
import { SEPARATION_VERIFICATION_INCOMPLETE } from './lib/learnV2SeparationPolicy'
import { isLegacyTeachingAllowed } from './lib/learnV2TeachingLegacyGuard'
import { HAS_APPROVED_LEARN_TEACHING_EPOCHS } from './lib/learnV2TeachingEpochFlag'
import { LearnTeachingUnavailableError, requireTreatmentTeachingRef, sameStoredTeachingRef } from './lib/learnV2TeachingErrors'
import type { StoredLearnTeachingExecutionRef } from './lib/learnV2TeachingExecution'
import type { AnyTeachingTxGuard, InternalTeachingContinuationGuard, VersionedTeachingTxGuard } from './lib/learnV2TeachingSlice5Guards'
import { makeFunctionReference } from 'convex/server'
import { getLiveFolder } from './lib/folderAncestry'
import { advanceLearnSessionBinding, getLearnSession, patchLearnSession } from './lib/learnV2SessionStates'
import { MeasurementItemBoundsError } from '../shared/learn-v2-measurement-item-limits'
import { detectPrivateRubricEcho } from '../shared/learn-v2-rubric-echo-guard'
import { isKnownAiGatewayFailure, classifyAiGatewayFailure, generateCompletion } from '../server/utils/ai-gateway'
import { LearnFolderEvidenceError, retrieveLearnV2FolderEvidence } from '../server/utils/learn-v2-folder-evidence'
import { LearnInputValidationError, LearnScoringProtocolError, LearnScoringInputError } from '../shared/learn-v2-errors'
import { measurementReadContext } from './lib/learnV2MeasurementReadContext'
import { budgetLearnMutation, isLearnReadIncomplete, learnReadContext } from './lib/learnV2AuthorityReads'
import { defineTeachingMutation } from './lib/learnV2TeachingReads'
import { queueTodayDeliveryInterruption, readTodayGateInterruptions, recordTodayDeliveryInterruption, recordTodayResponseRefusal, todayDeliveryAccessDenied } from './lib/learnV2TodayAdmission'
import { teachingReadScope } from './lib/learnV2TeachingReadScope'
import { ConvexError, v, type Infer } from 'convex/values'
import { internal } from './_generated/api'
import type { Doc, Id } from './_generated/dataModel'
import { action, internalMutation, internalQuery, pilotInternalMutation, pilotInternalQuery, pilotMutation, pilotQuery, type ActionCtx, type MutationCtx, type QueryCtx } from './lib/pilotSpaceFunctions'
import { action as pilotAction } from './_generated/server'
import { requireAuth } from './lib/auth'
import { requireOwnedSubmission, verifyTreatmentResponseScope } from './lib/learnV2PublicAccess'
import {
  acceptMasterySubmissionArgs, acceptMasterySubmissionSchema, parsePublicLearnRequest,
  responseReceiptValidator, retryableResponseReceipt, scoreMasterySubmissionArgs, scoreMasterySubmissionSchema, scoreMasterySubmissionValidator,
  type LearnV2AcceptMasterySubmission, type LearnV2ScoreMasterySubmission, type LearnV2SubmissionScore,
} from './lib/learnV2PublicContract'
import { acceptResponseForOwner } from './learnV2Responses'
import type { LearnResponseReceipt } from '../shared/learn-v2-responses'
import { hasLearnV2Access, observedTodayAdmission, requireLearnV2MutationAccess } from './lib/learnV2Access'
import { hasAdaptiveExperienceAccess } from './lib/adaptiveLearnAccess'
import { addCalendarDays, deriveMastery, LEARN_V2_MASTERY_SCORER_VERSION, LEARN_V2_MASTERY_THRESHOLD, masteryAttemptTime, scoreCriteria, deriveEligibleMeasurementMastery, localDateAt } from '../shared/learn-v2-mastery'
import { representativeNextAction } from '../shared/learn-adaptive-completion'
import { buildBaselineMasteryScoringPayload, buildBaselineMasteryScoringRequest, parseBaselineMasteryScoringResponse, scorerCanonicalJson } from '../server/utils/learn-v2-mastery-scorer'
import { requiresApprovedBaselineMasteryScorer, resolveLearnBaselineMasteryScorerModel, resolveLearnJobProviderModel } from '../server/utils/learn-model-router'
import {
  OPEN_WEIGHT_R5_SCORER_EPOCH,
  OPEN_WEIGHT_R5_SCORER_VERSION,
  getLearnModelFamily,
  isApprovedBaselineMasteryScorerModel,
  isLearnOpenWeightRoutingEnabled,
  LEARN_MODEL_ROUTING_VERSION,
  resolveCertifiedOpenWeightR5Pair,
  type CertifiedOpenWeightR5Pair,
} from '../shared/learn-model-routing'
import {
  evaluateEssentialMasteryPass,
  executeOpenWeightMasteryScoringCascade,
  isOpenWeightR5ScorerEnabled,
  toEssentialCriteriaSpecs,
} from '../server/utils/learn-open-weight-scorer'
import { requireActiveBlueprint } from './lib/learnV2BlueprintAuthority'
import { matchesLegacyFingerprint, privacyDigest } from './lib/learnV2ResponsePrivacy'
import { HAS_PHASE_G_CAPABILITIES } from '../shared/learn-phase-g-capabilities'
import {
  areContentManifestPublicSourcesLive,
  hasStoredDownstreamLessonProvenance,
  isContentPublicSourceAuthorityRequired,
  isDownstreamPublicSourceWithdrawn,
  isVoidDownstreamAuditPending,
  verifySessionContentPublicSourcesLive,
} from './lib/learnPhaseGDownstreamAuthority'
import {
  getScopedMasteryRecord,
  isQualifyingReadinessAttempt,
  readScopedCalibrationRevocationState,
  readScopedMasteryProofStatus,
  transitionScopedMasteryRecord,
} from './lib/learnV2MasteryScope'
import { isPhaseDProgressionEnabled } from './lib/learnV2RevisionReplacement'
import { LEARN_V2_ASSISTANCE_DELIVERY_VERSION } from '../shared/learn-v2-assistance'
import {
  deliverOpportunityAssistanceArgs,
  deliverOpportunityAssistanceResultValidator,
  getIndependentApplicationPromptArgs,
  getIndependentApplicationPromptResultValidator,
  openIndependentApplicationArgs,
  openIndependentApplicationResultValidator,
  terminalizeOpportunityAuthorityArgs,
  terminalizeOpportunityAuthorityResultValidator,
} from './lib/learnV2ApplicationRegistrationValidators'
import {
  buildPriorInstructionPin,
  buildTypedRemedialCause,
  defaultFollowUpWorkloadCapacityHook,
  deliverOpportunityAssistanceForOwner,
  deliverOpportunityAssistanceWithMeta,
  derivePhaseDScoredMasteryOutcome,
  evaluateCalibrationCreditRevocation,
  isProspectivePhaseDOpportunity,
  isProspectivePhaseDSession,
  isScoringCallbackFenced,
  openIndependentApplicationForOwner,
  readIndependentApplicationPromptForOwner,
  registerCalibrationScoringProtectedWork,
  registerSessionAdmittedProtectedWork,
  resolveOpportunityAssistancePolicyVersion,
  resolveOpportunityFlow,
  routeScoredFollowUpObligation,
  sealPhaseDSubmissionAuthority,
  settleCalibrationScoringProtectedWork,
  settleOpportunityProtectedWork,
  settleOpportunityProtectedWorkAndObligations,
  terminalizeOpportunityForOwner,
  type FollowUpPlacementCapacityDecision,
  type FollowUpPlacementCapacityRequest,
  type FollowUpWorkloadCapacityHook,
  type PhaseDFollowUpCapacityResolver,
} from './lib/learnV2ApplicationAuthority'
import { ADAPTIVE_V2_PILOT_MANIFEST, adaptiveV2PilotDecision, validateAdaptiveProviderPayload } from '../shared/adaptive-v2-pilot-policy'
import {
  ADAPTIVE_FEEDBACK_TEMPLATE_VERSION,
  ADAPTIVE_MISCONCEPTION_TAGS,
  ADAPTIVE_MISCONCEPTION_TAXONOMY_VERSION,
  projectControlledFeedback,
  renderControlledFeedbackTemplate,
  type AdaptiveMisconceptionTag,
  type ControlledFeedbackProjection,
} from '../shared/adaptive-controlled-feedback'
import { findCurrentAdaptiveActivityForSessionContent, writeLearnActivityEvent, writeLearnMeasurementEvent } from './lib/learnAdaptiveEvents'
import { ADAPTIVE_PROVIDER_OPERATIONAL_STORAGE_MANIFEST } from '../shared/adaptive-learn-storage-manifest'

import { LEARN_MEASUREMENT_CAPABILITIES } from '../shared/learn-v2-measurement-storage-manifest'
import {
  HAS_PHASE_E_CAPABILITIES,
  LEARN_PHASE_E_CAPABILITIES,
  LEARN_V2_ASSESSMENT_V2_VERSION,
} from '../shared/learn-phase-e-capabilities'
import { evaluateLearnV2AssessmentV2Pass } from '../shared/learn-v2-blueprint'
import { dispatchPhaseEMasteryAttemptPostCommit } from './lib/learnPhaseEPostCommit'
import { isPhaseEMasteryLadderEpochRef } from './lib/learnV2MasteryLadder'
import { schedulePhaseEMasteryLadderDelayedFollowUpInTx } from './lib/learnV2PhaseEDelayedCheck'
import { disabledLearnV2Result, LEARN_V2_PUBLIC_API_VERSION } from './lib/learnV2PublicContract'
import { LEARN_V2_RESPONSE_CONTRACT_VERSION, learnTimezoneSchema } from '../shared/learn-v2-responses'
import { isLearnRetainedPromotionTimeEligible } from '../shared/learn-v2-delayed-check'
import { isLearnScoringReceiptCommittable, learnMeasurementItemPinsSchema, deriveLearnScorerConfiguration, LEARN_V2_SCORER_IDENTITY_POLICY_VERSION } from '../shared/learn-v2-measurement'
import { canEmitLearnMeasurementOutcomeEvent, LEARN_MEASUREMENT_EVENT_TAXONOMY_VERSION } from '../shared/learn-adaptive-events'
import { freezeFirstIndependentClaimForOwner, writeMeasurementOpportunityFact } from './lib/learnV2Measurement'
import { materializeLearnMeasurementAssignment } from './lib/learnV2MeasurementDueWork'
import { resolveLearnRetainedShell } from './lib/learnV2DelayedDelivery'
import { readLearnSessionPlanAuthority, readLearnDedicatedCheckCapacity, requireLearnActiveWorkPlan } from './lib/learnV2FixedChecks'
import { isLiveLearnPlanWork } from './lib/learnV2PlanPins'
import { resolveStoredMeasurementWork, type StoredMeasurementWork } from './lib/learnV2StoredWork'
import { getFrozenLearnMeasurementProtocol } from './lib/learnV2MeasurementAssignment'
import { appendLearnMeasurementFact, writeLearnResponseAcceptanceFact } from './lib/learnV2MeasurementFacts'
import { stampPostSealTeachingAttempt } from './lib/learnV2PostSealStamp'
import { requireSavedLearnScoringInput, reserveSavedLearnScoring, readSavedLearnScoringState, prepareSavedLearnModelScoring,
  deterministicLearnScoringReceipt, saveLearnScoringExecution, saveLearnModelScoringResult, receiptFields, getLearnMeasurementScorer,
  verifyUncommittedLearnScoringReceipt } from './lib/learnV2MeasurementScoring'
import type { LearnScoringExecutionResult } from '../server/utils/learn-v2-mastery-scorer'

const MAX_RESPONSE = 12_000
const MAX_MISCONCEPTIONS = ADAPTIVE_MISCONCEPTION_TAGS.length
const MAX_SOURCES = 64
const SCORING_JOB_TYPE = 'mastery_scoring'
const SCORING_LEASE_MS = ADAPTIVE_V2_PILOT_MANIFEST.limits.leaseMs
export const LEARN_V2_MASTERY_SCORING_ADMISSION = {
  windowMs: ADAPTIVE_V2_PILOT_MANIFEST.limits.quotaWindowMs,
  maxProviderDispatches: ADAPTIVE_V2_PILOT_MANIFEST.limits.maxProviderDispatchesPerWindow,
} as const
const SCORING_RATE_EVENT_RETENTION_MS = ADAPTIVE_V2_PILOT_MANIFEST.limits.dailyQuotaWindowMs
const SCORING_RECOVERY_BATCH = 32
const RATE_EVENT_CLEANUP_BATCH = 128
const FOLLOW_UP_JOB_TYPE = 'session_content_generation'
const scorerVerdictValidator = v.object({
  scorerVersion: v.string(),
  scorerEpoch: v.optional(v.string()),
  allEssentialCriteriaMet: v.optional(v.boolean()),
  passed: v.optional(v.boolean()),
  criterionResults: v.array(v.object({ key: v.string(), awarded: v.boolean() })),
  misconceptionTags: v.array(v.string()),
  verifierVersions: v.array(v.string()),
})
export type MasteryAttemptRequest = { studySessionId: Id<'studySessions'>, expectedSessionRevision: number, expectedContentRevision: number, expectedPlanRecordRevision: number, expectedBlueprintRecordRevision: number, response: string, confidence: number, idempotencyKey: string }
type AdaptiveAdmissionContext = { threadId: Id<'learningThreads'>, activityId: string, manifestVersion: string }
type AttemptRequest = MasteryAttemptRequest
const PRODUCT_POLICY_VERSION = 'adaptive-v2-product-budget.utc-hour-day.v1'
const ROLLBACK_POLICY_VERSION = 'adaptive-v2-provider-rollback.v1'
const MAX_AMBIGUITY_PERCENT = 1
const MAX_BUDGET_DENIAL_PERCENT = 5
type ProductDenialCode = 'adaptive_product_hourly_quota' | 'adaptive_product_daily_quota' | 'adaptive_product_cost_budget' | 'adaptive_product_concurrency_cap' | 'adaptive_product_guardrail_review' | 'adaptive_product_ledger_unavailable'
type ProductAdmission = { kind: 'allowed' } | { kind: 'blocked', code: ProductDenialCode, retryable: boolean, retryAfterMs?: number }

async function productBudgetRow(ctx: QueryCtx | MutationCtx, scope: 'hour' | 'day' | 'guardrail', now: number) {
  const windowMs = scope === 'hour' ? 3_600_000 : 86_400_000
  const periodStart = scope === 'guardrail' ? 0 : Math.floor(now / windowMs) * windowMs
  return { periodStart, row: await ctx.db.query('learnAdaptiveProviderBudgets').withIndex('by_scope_and_periodStart', q => q.eq('scope', scope).eq('periodStart', periodStart)).unique() }
}

function productLedgerValid(row: Doc<'learnAdaptiveProviderBudgets'>): boolean {
  return row.policyVersion === PRODUCT_POLICY_VERSION && row.rollbackVersion === ROLLBACK_POLICY_VERSION
    && [row.dispatches, row.reservedMicroUsd, row.outstanding, row.eligibleStarts, row.ambiguousOutcomes, row.budgetDenials].every(value => Number.isSafeInteger(value) && value >= 0)
}

async function ensureProductBudgetRow(ctx: MutationCtx, scope: 'hour' | 'day' | 'guardrail', now: number) {
  const { periodStart, row } = await productBudgetRow(ctx, scope, now)
  if (row) return row
  const id = await ctx.db.insert('learnAdaptiveProviderBudgets', {
    scope, periodStart, policyVersion: PRODUCT_POLICY_VERSION, rollbackVersion: ROLLBACK_POLICY_VERSION,
    dispatches: 0, reservedMicroUsd: 0, outstanding: 0, eligibleStarts: 0, ambiguousOutcomes: 0, budgetDenials: 0,
    rollbackLatched: false, updatedAt: now,
    ...(scope === 'guardrail' ? {} : { expiresAt: periodStart + (scope === 'hour' ? 3_600_000 : 86_400_000) + ADAPTIVE_PROVIDER_OPERATIONAL_STORAGE_MANIFEST.windowRetentionMs }),
  })
  return (await ctx.db.get(id))!
}

function resolveJobDispatchModels(job: Doc<'learnJobs'>): string[] | null {
  if (job.scorerEpoch === OPEN_WEIGHT_R5_SCORER_EPOCH) {
    const primary = job.providerModel?.trim() ?? ''
    const guard = job.providerGuardModel?.trim() ?? ''
    const tieBreaker = job.providerTieBreakerModel?.trim() ?? ''
    const primaryFamily = getLearnModelFamily(primary)
    const guardFamily = getLearnModelFamily(guard)
    if (!primary || !guard || !primaryFamily || !guardFamily || primaryFamily === guardFamily) {
      return null
    }
    if (tieBreaker) {
      const tieBreakerFamily = getLearnModelFamily(tieBreaker)
      if (!tieBreakerFamily || tieBreakerFamily === primaryFamily || tieBreakerFamily === guardFamily) {
        return null
      }
      return [primary, guard, tieBreaker]
    }
    return [primary, guard]
  }
  const single = job.providerModel?.trim() ?? ''
  return single ? [single] : null
}

function r5JobCallCount(job: Doc<'learnJobs'>): number {
  if (job.scorerEpoch !== OPEN_WEIGHT_R5_SCORER_EPOCH) return 1
  return job.providerTieBreakerModel?.trim() ? 3 : 2
}

/** One atomic boundary owns quota, concurrency and conservative spend reservation. */
async function admitAdaptiveProductDispatch(ctx: MutationCtx, job: Doc<'learnJobs'>, reserve: boolean): Promise<ProductAdmission> {
  const now = Date.now()
  const policy = ADAPTIVE_V2_PILOT_MANIFEST.productControls
  const dispatchModels = resolveJobDispatchModels(job)
  const prices = dispatchModels
    ? dispatchModels.map(model => ADAPTIVE_V2_PILOT_MANIFEST.modelPolicies.find(row => row.model === model))
    : []
  if (job.providerProductPolicyVersion !== PRODUCT_POLICY_VERSION || job.providerRollbackPolicyVersion !== ROLLBACK_POLICY_VERSION
    || !dispatchModels || prices.length !== dispatchModels.length || prices.some(price => !price)
    || job.providerVersion !== 'openrouter-via-cloudflare-ai-gateway.v1' || job.providerPolicyVersion !== ADAPTIVE_V2_PILOT_MANIFEST.policyVersion
    || job.providerRequestVersion !== ADAPTIVE_V2_PILOT_MANIFEST.requestVersion || job.providerJobVersion !== ADAPTIVE_V2_PILOT_MANIFEST.jobVersion
    || job.providerQuotaPolicyVersion !== ADAPTIVE_V2_PILOT_MANIFEST.quotaVersion
    || job.providerRetentionPolicyVersion !== ADAPTIVE_V2_PILOT_MANIFEST.retention.provider
    || job.providerMaxRequestBytes !== ADAPTIVE_V2_PILOT_MANIFEST.limits.maxRequestBytes
    || job.providerMaxOutputTokens !== ADAPTIVE_V2_PILOT_MANIFEST.limits.maxOutputTokens
    || job.providerReservationStatus === 'outstanding' || job.providerReservationStatus === 'ambiguous') {
    return { kind: 'blocked', code: 'adaptive_product_ledger_unavailable', retryable: false }
  }
  // Every input byte is conservatively charged as a token, including the full
  // bounded provider envelope; output tokens use the hard completion ceiling.
  // For certified R5 dual-family jobs, reserve the sum of all parallel calls.
  const maxPerRequestMicroUsd = Math.floor(ADAPTIVE_V2_PILOT_MANIFEST.limits.costCeilingUsdPerRequest * 1_000_000)
  let reservedMicroUsd = 0
  for (const price of prices) {
    const legMicroUsd = Math.ceil(ADAPTIVE_V2_PILOT_MANIFEST.limits.maxRequestBytes * price!.inputUsdPerMillionTokens
      + ADAPTIVE_V2_PILOT_MANIFEST.limits.maxOutputTokens * price!.outputUsdPerMillionTokens)
    if (!Number.isSafeInteger(legMicroUsd) || legMicroUsd < 1 || legMicroUsd > maxPerRequestMicroUsd) {
      return { kind: 'blocked', code: 'adaptive_product_ledger_unavailable', retryable: false }
    }
    reservedMicroUsd += legMicroUsd
  }
  const callCount = dispatchModels.length
  const guardrail = await ensureProductBudgetRow(ctx, 'guardrail', now)
  const hour = await ensureProductBudgetRow(ctx, 'hour', now)
  const day = await ensureProductBudgetRow(ctx, 'day', now)
  if (![guardrail, hour, day].every(productLedgerValid)) return { kind: 'blocked', code: 'adaptive_product_ledger_unavailable', retryable: false }
  if (guardrail.rollbackLatched || guardrail.eligibleStarts >= 1_000_000) return { kind: 'blocked', code: 'adaptive_product_guardrail_review', retryable: false }
  const attempt = (job.attempts ?? 0) + 1
  const eligibleStarts = guardrail.eligibleStarts + (job.providerAdmissionCountedAttempt === attempt ? 0 : 1)
  let denial: Extract<ProductAdmission, { kind: 'blocked' }> | undefined
  if (guardrail.outstanding + callCount > policy.maxConcurrent) denial = { kind: 'blocked', code: 'adaptive_product_concurrency_cap', retryable: true }
  else if (hour.dispatches + callCount > policy.maxDispatchesPerHour) denial = { kind: 'blocked', code: 'adaptive_product_hourly_quota', retryable: true, retryAfterMs: hour.periodStart + 3_600_000 - now }
  else if (day.dispatches + callCount > policy.maxDispatchesPerDay) denial = { kind: 'blocked', code: 'adaptive_product_daily_quota', retryable: true, retryAfterMs: day.periodStart + 86_400_000 - now }
  else if (day.reservedMicroUsd + reservedMicroUsd > policy.maxReservedMicroUsdPerDay) denial = { kind: 'blocked', code: 'adaptive_product_cost_budget', retryable: true, retryAfterMs: day.periodStart + 86_400_000 - now }
  const budgetDenied = denial?.kind === 'blocked' && ['adaptive_product_hourly_quota', 'adaptive_product_daily_quota', 'adaptive_product_cost_budget'].includes(denial.code)
  const budgetDenials = guardrail.budgetDenials + (budgetDenied && job.providerBudgetDeniedAttempt !== attempt ? 1 : 0)
  const rollbackLatched = budgetDenials * 100 > eligibleStarts * MAX_BUDGET_DENIAL_PERCENT
  await ctx.db.patch(guardrail._id, { eligibleStarts, budgetDenials, rollbackLatched, updatedAt: now })
  await ctx.db.patch(job._id, { providerAdmissionCountedAttempt: attempt, ...(budgetDenied ? { providerBudgetDeniedAttempt: attempt } : {}),
    ...(denial ? { providerAdmissionDenialCode: denial.code, providerAdmissionDeniedAt: now } : {}) })
  if (denial) return rollbackLatched ? { ...denial, retryable: false } : denial
  if (reserve) {
    await ctx.db.patch(hour._id, { dispatches: hour.dispatches + callCount, reservedMicroUsd: hour.reservedMicroUsd + reservedMicroUsd, updatedAt: now })
    await ctx.db.patch(day._id, { dispatches: day.dispatches + callCount, reservedMicroUsd: day.reservedMicroUsd + reservedMicroUsd, updatedAt: now })
    await ctx.db.patch(guardrail._id, { dispatches: guardrail.dispatches + callCount, reservedMicroUsd: guardrail.reservedMicroUsd + reservedMicroUsd, outstanding: guardrail.outstanding + callCount, updatedAt: now })
    await ctx.db.patch(job._id, {
      providerReservationAttempt: attempt,
      providerReservedMicroUsd: (job.providerReservedMicroUsd ?? 0) + reservedMicroUsd,
      providerReservationStatus: 'outstanding',
      ...(job.scorerEpoch === OPEN_WEIGHT_R5_SCORER_EPOCH ? { providerReservedCallCount: callCount } : {}),
    })
  }
  return { kind: 'allowed' }
}

export async function settleAdaptiveProductReservation(ctx: MutationCtx, job: Doc<'learnJobs'>, ambiguous: boolean, now: number) {
  if (job.providerProductPolicyVersion !== PRODUCT_POLICY_VERSION || job.providerReservationStatus !== 'outstanding') return
  const callCount = job.providerReservedCallCount ?? 1
  const { row } = await productBudgetRow(ctx, 'guardrail', now)
  if (!row || !productLedgerValid(row) || row.outstanding < callCount) throw new Error('Adaptive product reservation is unavailable')
  const ambiguousOutcomes = row.ambiguousOutcomes + (ambiguous ? 1 : 0)
  await ctx.db.patch(row._id, { outstanding: row.outstanding - (ambiguous ? 0 : callCount), ambiguousOutcomes,
    rollbackLatched: row.rollbackLatched || ambiguousOutcomes * 100 > row.eligibleStarts * MAX_AMBIGUITY_PERCENT, updatedAt: now })
  await ctx.db.patch(job._id, { providerReservationStatus: ambiguous ? 'ambiguous' : 'settled' })
}

/** Owner deletion cannot establish that a dispatched provider request stopped. */
export async function preserveAdaptiveProductReservationOnDeletion(ctx: MutationCtx, job: Doc<'learnJobs'>) {
  await settleAdaptiveProductReservation(ctx, job, true, Date.now())
}
function requestFingerprintPayload(args: AttemptRequest) { return { command: 'submitMasteryAttempt', studySessionId: String(args.studySessionId), expectedSessionRevision: args.expectedSessionRevision, expectedContentRevision: args.expectedContentRevision, expectedPlanRecordRevision: args.expectedPlanRecordRevision, expectedBlueprintRecordRevision: args.expectedBlueprintRecordRevision, response: args.response, confidence: args.confidence } }
function legacyRequestFingerprint(args: AttemptRequest) { return JSON.stringify(requestFingerprintPayload(args)) }
async function requestFingerprints(args: AttemptRequest) { return { digest: await digest(requestFingerprintPayload(args)), legacy: legacyRequestFingerprint(args) } }
async function fingerprintMatches(stored: string | undefined, fingerprints: Awaited<ReturnType<typeof requestFingerprints>>) { return stored === fingerprints.digest || await matchesLegacyFingerprint(stored, fingerprints.legacy) }
function validText(value: string, label: string, max: number) { if (!value.trim() || value.length > max) throw new Error(`${label} is invalid`) }
function validateAttemptRequest(args: AttemptRequest) {
  validText(args.idempotencyKey, 'Idempotency key', 128); validText(args.response, 'Response', MAX_RESPONSE)
  if (!Number.isInteger(args.confidence) || args.confidence < 1 || args.confidence > 5) throw new Error('Confidence is invalid')
}
function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  if (value && typeof value === 'object') { const row = value as Record<string, unknown>; return `{${Object.keys(row).sort().map(key => `${JSON.stringify(key)}:${canonicalJson(row[key])}`).join(',')}}` }
  return JSON.stringify(value)
}
async function digest(value: unknown) {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(value))))
  return `sha256:${[...bytes].map(byte => byte.toString(16).padStart(2, '0')).join('')}`
}
function legacyFeedback(attempt: Doc<'masteryAttempts'>): ControlledFeedbackProjection {
  if (attempt.feedbackTemplateVersion === ADAPTIVE_FEEDBACK_TEMPLATE_VERSION
    && attempt.misconceptionTaxonomyVersion === ADAPTIVE_MISCONCEPTION_TAXONOMY_VERSION
    && attempt.feedbackProjectionJson) {
    const persisted = JSON.parse(attempt.feedbackProjectionJson) as ControlledFeedbackProjection
    if (persisted?.templateVersion !== attempt.feedbackTemplateVersion || persisted?.taxonomyVersion !== attempt.misconceptionTaxonomyVersion
      || !Array.isArray(persisted.criterionResults) || !Array.isArray(persisted.misconceptionTags) || !Array.isArray(persisted.misconceptionFeedback)) throw new Error('Committed feedback projection is invalid')
    return persisted
  }
  let criterionResults: Array<{ key: string, awarded: boolean }> = []
  let misconceptionTags: string[] = []
  let criteria: Array<{ key: string, description?: string }> = []
  try {
    const parsed = JSON.parse(attempt.criterionResultsJson ?? '[]') as unknown
    if (Array.isArray(parsed)) criterionResults = parsed.flatMap((row) => {
      if (!row || typeof row !== 'object' || Array.isArray(row)) return []
      const item = row as Record<string, unknown>
      return typeof item.key === 'string' && typeof item.awarded === 'boolean' ? [{ key: item.key, awarded: item.awarded }] : []
    })
  }
  catch (error) {
    if (LEARN_MEASUREMENT_CAPABILITIES.responses && !(error instanceof SyntaxError)) throw error
    /* persisted rows before feedback */
  }
  try { misconceptionTags = JSON.parse(attempt.misconceptionTagsJson ?? '[]') } catch (error) {
    if (LEARN_MEASUREMENT_CAPABILITIES.responses && !(error instanceof SyntaxError)) throw error
    /* persisted rows before feedback */
  }
  try {
    const rubric = JSON.parse(attempt.rubricSnapshot ?? 'null') as { criteria?: Array<{ key?: unknown, description?: unknown }> } | null
    if (rubric?.criteria && Array.isArray(rubric.criteria)) criteria = rubric.criteria.flatMap(row => typeof row.key === 'string' ? [{ key: row.key, ...(typeof row.description === 'string' ? { description: row.description } : {}) }] : [])
  }
  catch (error) {
    if (LEARN_MEASUREMENT_CAPABILITIES.responses && !(error instanceof SyntaxError)) throw error
    /* persisted rows before feedback */
  }
  const allowed = new Set<string>(ADAPTIVE_MISCONCEPTION_TAGS)
  const safeTags = [...new Set(misconceptionTags.filter(tag => typeof tag === 'string' && allowed.has(tag)))].slice(0, MAX_MISCONCEPTIONS)
  try {
    return projectControlledFeedback({
      criteria: criteria.map(row => ({ key: row.key, label: row.description?.trim() || row.key })),
      outcomes: criterionResults,
      misconceptionTags: safeTags,
    })
  }
  catch (error) {
    if (LEARN_MEASUREMENT_CAPABILITIES.responses && !(error instanceof LearnInputValidationError)) throw error
    return { templateVersion: ADAPTIVE_FEEDBACK_TEMPLATE_VERSION, taxonomyVersion: ADAPTIVE_MISCONCEPTION_TAXONOMY_VERSION, criterionResults: [], misconceptionTags: [], misconceptionFeedback: [] }
  }
}

function attemptUsesProtectedCriteria(attempt: Doc<'masteryAttempts'>): boolean {
  return attempt.submissionId !== undefined
    || attempt.rubricVersion === LEARN_V2_ASSESSMENT_V2_VERSION
    || (attempt.assessmentPins?.kind === 'session_application'
      && attempt.assessmentPins.rubricVersion === LEARN_V2_ASSESSMENT_V2_VERSION)
}

function storedFeedback(attempt: Doc<'masteryAttempts'>): ControlledFeedbackProjection {
  return LEARN_MEASUREMENT_CAPABILITIES.responses || attemptUsesProtectedCriteria(attempt)
    ? feedback(attempt)
    : legacyFeedback(attempt)
}

function feedback(attempt: Doc<'masteryAttempts'>): ControlledFeedbackProjection {
  if (!LEARN_MEASUREMENT_CAPABILITIES.responses) {
    const legacy = legacyFeedback(attempt)
    const allowed = new Set<string>(ADAPTIVE_MISCONCEPTION_TAGS)
    const allowedTags = legacy.misconceptionTags.filter(
      (tag): tag is AdaptiveMisconceptionTag => typeof tag === 'string' && allowed.has(tag),
    )
    return {
      templateVersion: ADAPTIVE_FEEDBACK_TEMPLATE_VERSION,
      taxonomyVersion: ADAPTIVE_MISCONCEPTION_TAXONOMY_VERSION,
      criterionResults: [],
      misconceptionTags: allowedTags,
      misconceptionFeedback: allowedTags.map(
        tag => projectControlledFeedback({ criteria: [], outcomes: [], misconceptionTags: [tag] }).misconceptionFeedback[0]!,
      ),
    }
  }
  let tags: unknown = []
  try {
    if (attempt.feedbackTemplateVersion === ADAPTIVE_FEEDBACK_TEMPLATE_VERSION
      && attempt.misconceptionTaxonomyVersion === ADAPTIVE_MISCONCEPTION_TAXONOMY_VERSION
      && attempt.feedbackProjectionJson) {
      const persisted = JSON.parse(attempt.feedbackProjectionJson) as { misconceptionTags?: unknown } | null
      tags = persisted?.misconceptionTags
    }
    else {
      tags = JSON.parse(attempt.misconceptionTagsJson ?? '[]')
    }
  }
  catch (error) {
    if (!(error instanceof SyntaxError)) throw error
    try {
      tags = JSON.parse(attempt.misconceptionTagsJson ?? '[]')
    }
    catch (fallbackError) {
      if (!(fallbackError instanceof SyntaxError)) throw fallbackError
      /* legacy feedback may be unavailable */
    }
  }
  const allowed = new Set<string>(ADAPTIVE_MISCONCEPTION_TAGS)
  const safeTags = Array.isArray(tags) ? [...new Set(tags.filter((tag): tag is string => typeof tag === 'string' && allowed.has(tag)))].slice(0, MAX_MISCONCEPTIONS) : []
  return projectControlledFeedback({ criteria: [], outcomes: [], misconceptionTags: safeTags })
}

async function sessionScope(
  ctx: MutationCtx | QueryCtx,
  userId: string,
  target: Id<'studySessions'> | Doc<'studySessions'> | null,
  teachingGuard?: AnyTeachingTxGuard,
) {
  const session = typeof target === 'string' ? await getLearnSession(ctx, target) : target
  if (!session || session.userId !== userId) {
    if (teachingGuard) throw new LearnTeachingUnavailableError()
    throw new Error('Study session not found')
  }
  if (!teachingGuard && !isLegacyTeachingAllowed([session.teachingExecutionRef])) throw new Error('Study session not found')
  const plan = await ctx.db.get(session.studyPlanRevisionId)
  const root = plan && await ctx.db.get(plan.studyPlanId)
  const content = session.startedSessionContentId && await ctx.db.get(session.startedSessionContentId)
  const blueprint = plan?.blueprintRevisionId && await ctx.db.get(plan.blueprintRevisionId)
  const objective = await ctx.db.get(session.primaryObjectiveId)
  const voidRow = plan && await ctx.db.get(plan.learningVoidId)
  const folder = voidRow && await getLiveFolder(ctx, userId, voidRow.folderId)
  if (!plan || !root || !content || !blueprint || !objective || !voidRow || !folder || plan.userId !== userId || root.userId !== userId || content.userId !== userId || blueprint.userId !== userId || objective.userId !== userId || voidRow.userId !== userId || folder.userId !== userId) {
    if (teachingGuard) throw new LearnTeachingUnavailableError()
    throw new Error('Started session pin is unavailable')
  }
  const rawRefs = [session.teachingExecutionRef, plan.teachingExecutionRef, root.teachingExecutionRef, content.teachingExecutionRef, blueprint.teachingExecutionRef, voidRow.teachingExecutionRef]
  let teachingRef: StoredLearnTeachingExecutionRef | undefined
  if (!teachingGuard) {
    if (!isLegacyTeachingAllowed(rawRefs)) throw new Error('Study session not found')
  } else {
    teachingRef = requireTreatmentTeachingRef(teachingGuard, {
      rawRefs,
      pilotAllows: !hasStoredPilotScope(session) && !hasStoredPilotScope(plan) && !hasStoredPilotScope(root)
        && !hasStoredPilotScope(content) && !hasStoredPilotScope(blueprint) && !hasStoredPilotScope(voidRow) && !hasStoredPilotScope(folder),
    })
  }
  await requireActiveBlueprint(ctx, userId, voidRow, blueprint._id)
  const authority = await readLearnSessionPlanAuthority(ctx, userId, session, plan, root)
  if (!authority
    || blueprint.status !== 'accepted' || plan.blueprintRecordRevision !== blueprint.recordRevision || objective.blueprintRevisionId !== blueprint._id
    || content.status !== 'published' || content.studySessionId !== session._id || content.blueprintRevisionId !== blueprint._id || content.objectiveId !== objective._id || content.studyPlanRevisionId !== plan._id
    || session.startedSessionContentRevision !== content.revision) throw new Error('Started session pin is no longer current')
  return { session, plan, root, content, blueprint, objective, voidRow,
    planRecordRevision: authority.recordRevision, teachingRef }
}

async function legacyScoringScope(
  ctx: MutationCtx | QueryCtx,
  userId: string,
  target: Id<'studySessions'> | Doc<'studySessions'> | null,
  teachingGuard?: AnyTeachingTxGuard,
) {
  const scope = await sessionScope(ctx, userId, target, teachingGuard)
  const work = await resolveStoredMeasurementWork(ctx, { userId, session: scope.session })
  if (work)
    throw new Error('Saved submission and verified execution receipt required')
  // Recheck either positive v2 pin at reservation, input, dispatch and commit, even after rollback.
  const objective = scope.objective.assessmentContract
  if ((typeof objective === 'object' && objective.version === LEARN_V2_ASSESSMENT_V2_VERSION)
    || snapshotPinsV2(scope.content.assessmentRubricSnapshot)) {
    if (teachingGuard) throw new LearnTeachingUnavailableError()
    throw new Error('Saved submission and verified execution receipt required')
  }
  return scope
}

function snapshotPinsV2(snapshot: string | undefined): boolean {
  if (!snapshot) return false
  try {
    const parsed: unknown = JSON.parse(snapshot)
    return !!parsed && typeof parsed === 'object' && 'version' in parsed && parsed.version === LEARN_V2_ASSESSMENT_V2_VERSION
  }
  catch (error) {
    // Legacy parse errors belong to scoring input, after the reservation is acquired.
    if (error instanceof SyntaxError) return false
    throw error
  }
}

function legacyRubric(snapshot: string | undefined) {
  const rubric = JSON.parse(snapshot ?? 'null') as {
    version: string
    essentialCriterionKeys?: string[]
    criteria: Array<{ key: string, description?: string, weightPercent: number, essential?: boolean }>
  } | null
  if (!rubric || rubric.version !== 'learn-v2.assessment.v1') throw new Error('Started session rubric is unavailable')
  return rubric
}

async function adaptiveScoringAuthority(
  ctx: MutationCtx | QueryCtx,
  userId: string,
  scope: Awaited<ReturnType<typeof sessionScope>>,
  admission: AdaptiveAdmissionContext,
  stagedInput?: { response: string, confidence: number },
  pinnedJob?: Doc<'learnJobs'>,
) {
  if (!(await hasAdaptiveExperienceAccess(ctx, userId))) return { allowed: false as const, kind: 'denied' as const, code: 'adaptive_gate_unavailable' as const }
  const thread = await ctx.db.get(admission.threadId)
  const activity = await ctx.db.query('learningThreadActivities')
    .withIndex('by_userId_and_activityId', q => q.eq('userId', userId).eq('activityId', admission.activityId))
    .unique()
  if (!thread || thread.userId !== userId || thread.deletionStartedAt !== undefined || !activity || activity.threadId !== thread._id
    || thread.currentActivityId !== activity._id || activity.activityClass !== 'factual'
    || thread.authorityKind !== 'v2_mission' || thread.learningVoidId !== scope.voidRow._id
    || activity.evaluationContract.kind !== 'server_scored'
    || !['submitted', 'scoring', 'reconciling', 'feedback'].includes(activity.status)
    || activity.learningVoidId !== scope.voidRow._id || activity.blueprintRevisionId !== scope.blueprint._id
    || activity.objectiveId !== scope.objective._id || activity.sessionContentId !== scope.content._id) {
    return { allowed: false as const, kind: 'denied' as const, code: 'adaptive_activity_authority_unavailable' as const }
  }
  const certifiedR5: CertifiedOpenWeightR5Pair | null = resolveCertifiedOpenWeightR5Pair()
  let modelsToAuthorize: string[]
  if (pinnedJob) {
    if (pinnedJob.scorerEpoch === OPEN_WEIGHT_R5_SCORER_EPOCH) {
      const pinnedModels = resolveJobDispatchModels(pinnedJob)
      if (!pinnedModels) {
        return { allowed: false as const, kind: 'blocked' as const, code: 'pilot_model_denied' as const }
      }
      modelsToAuthorize = pinnedModels
    }
    else {
      modelsToAuthorize = [pinnedJob.providerModel?.trim() ?? '']
    }
  }
  else if (certifiedR5) {
    modelsToAuthorize = [
      certifiedR5.primaryModel,
      certifiedR5.guardModel,
      ...(certifiedR5.tieBreakerModel ? [certifiedR5.tieBreakerModel] : []),
    ]
  }
  else {
    const baselineScorerModel = resolveLearnBaselineMasteryScorerModel(
      scope.content.providerModel,
      undefined,
      scope.content.modelRoutingVersion,
    )
    modelsToAuthorize = [baselineScorerModel?.trim() ?? '']
  }
  const learnerHash = await digest(['adaptive-v2-pilot-cohort.v1', userId])
  const now = Date.now()
  for (const model of modelsToAuthorize) {
    const pilot = adaptiveV2PilotDecision(admission.manifestVersion, {
      model,
      now,
      activityContractVersion: activity.contractVersion,
      evaluationContractVersion: activity.evaluationContract.version,
      learnerHash,
    })
    if (!pilot.allowed) return { allowed: false as const, kind: 'blocked' as const, code: pilot.code }
  }
  const { row: productGuardrail } = await productBudgetRow(ctx, 'guardrail', now)
  if (productGuardrail && (!productLedgerValid(productGuardrail) || productGuardrail.rollbackLatched)) {
    return { allowed: false as const, kind: 'blocked' as const, code: 'adaptive_product_guardrail_review' as const }
  }
  if (stagedInput && (activity.submittedResponse !== stagedInput.response || activity.submittedConfidence !== stagedInput.confidence)) {
    return { allowed: false as const, kind: 'denied' as const, code: 'adaptive_activity_authority_unavailable' as const }
  }
  return { allowed: true as const, activity, authorizedR5Pair: pinnedJob ? undefined : certifiedR5 }
}

async function adaptiveLinkedReplayAuthority(
  ctx: MutationCtx | QueryCtx,
  userId: string,
  admission: AdaptiveAdmissionContext,
  job: Doc<'learnJobs'>,
) {
  if (!(await hasAdaptiveExperienceAccess(ctx, userId))) return null
  const thread = await ctx.db.get(admission.threadId)
  const activity = await ctx.db.query('learningThreadActivities')
    .withIndex('by_userId_and_activityId', q => q.eq('userId', userId).eq('activityId', admission.activityId))
    .unique()
  if (!thread || thread.userId !== userId || thread.deletionStartedAt !== undefined || !activity || activity.userId !== userId || activity.threadId !== thread._id
    || job.userId !== userId || job.adaptiveThreadId !== thread._id || job.adaptiveActivityId !== activity._id
    || (activity.scoringJobId && activity.scoringJobId !== job._id)) return null
  return activity
}

async function projectAdaptiveReconciliation(ctx: MutationCtx, job: Doc<'learnJobs'>) {
  if (!job.adaptiveActivityId || !job.adaptiveThreadId) return
  try {
    const [activity, thread] = await Promise.all([ctx.db.get(job.adaptiveActivityId), ctx.db.get(job.adaptiveThreadId)])
    if (!activity || !thread || activity.userId !== job.userId || activity.threadId !== job.adaptiveThreadId || thread.userId !== job.userId
      || !sameStoredTeachingRef(job.teachingExecutionRef, activity.teachingExecutionRef)
      || !sameStoredTeachingRef(job.teachingExecutionRef, thread.teachingExecutionRef)
      || thread.currentActivityId !== activity._id || activity.status === 'ended' || activity.status === 'replaced'
      || (activity.scoringJobId && activity.scoringJobId !== job._id)) return
    if (activity.status === 'reconciling' && activity.scoringJobId === job._id && activity.reconciliationReason === 'provider_outcome_requires_reconciliation') return
    await ctx.db.patch(activity._id, {
      status: 'reconciling',
      scoringJobId: job._id,
      reconciliationReason: 'provider_outcome_requires_reconciliation',
      ...(activity.submittedResponse ? { recoveryFeedback: { templateVersion: ADAPTIVE_FEEDBACK_TEMPLATE_VERSION, template: 'provider_unavailable' as const, message: renderControlledFeedbackTemplate('provider_unavailable') } } : {}),
      updatedAt: Date.now(),
    })
  }
  catch (error) {
    if (LEARN_MEASUREMENT_CAPABILITIES.responses) throw error
    // The V2 job is the authority. A stale/missing adaptive projection cannot
    // keep an ambiguous provider outcome running or cause it to be replayed.
  }
}

async function blockAmbiguousMasteryJob(ctx: MutationCtx, job: Doc<'learnJobs'>, now: number) {
  await settleAdaptiveProductReservation(ctx, job, true, now)
  await ctx.db.patch(job._id, {
    status: 'blocked',
    leaseToken: undefined,
    leaseExpiresAt: undefined,
    checkpoint: undefined,
    terminalReason: 'provider_outcome_requires_reconciliation',
    revision: job.revision + 1,
    updatedAt: now,
  })
  await projectAdaptiveReconciliation(ctx, job)
  if (job.adaptiveActivityId && job.adaptiveThreadId) {
    const activity = await ctx.db.get(job.adaptiveActivityId)
    const thread = await ctx.db.get(job.adaptiveThreadId)
    if (activity && thread && activity.userId === job.userId && activity.threadId === thread._id && thread.userId === job.userId
      && sameStoredTeachingRef(job.teachingExecutionRef, activity.teachingExecutionRef)
      && sameStoredTeachingRef(job.teachingExecutionRef, thread.teachingExecutionRef)) {
      await writeLearnActivityEvent(ctx, {
        userId: job.userId,
        threadId: thread._id,
        activityId: activity._id,
        eventType: 'provider_ambiguity',
        eventVersion: 'provider_ambiguity.v1',
        sourceVersion: ADAPTIVE_V2_PILOT_MANIFEST.requestVersion,
        contractVersion: activity.contractVersion,
        semanticKey: `job:${String(job._id)}:provider_ambiguity`,
        occurredAt: now,
        reasonCode: 'provider_outcome_requires_reconciliation',
        outcomeCode: 'blocked',
        metadata: { providerStage: 'reconciliation' },
      })
    }
  }
}

async function projectAdaptiveFeedback(ctx: MutationCtx, job: Doc<'learnJobs'>, attemptId: Id<'masteryAttempts'>, projection: ControlledFeedbackProjection) {
  if (!job.adaptiveActivityId || !job.adaptiveThreadId) return
  const activity = await ctx.db.get(job.adaptiveActivityId)
  if (!activity || activity.userId !== job.userId || activity.threadId !== job.adaptiveThreadId || (activity.scoringJobId && activity.scoringJobId !== job._id)) throw new Error('Adaptive scoring projection is unavailable')
  if (activity.masteryAttemptId === attemptId && activity.scoringJobId === job._id
    && (!LEARN_MEASUREMENT_CAPABILITIES.responses || canonicalJson(activity.feedbackProjection ?? null) === canonicalJson(projection))) return
  await ctx.db.patch(activity._id, {
    status: 'feedback',
    scoringJobId: job._id,
    masteryAttemptId: attemptId,
    submittedResponse: undefined,
    submittedConfidence: undefined,
    reconciliationReason: undefined,
    recoveryFeedback: undefined,
    feedbackProjection: projection,
    updatedAt: Date.now(),
  })
}

async function emitAdaptiveAttemptEvents(ctx: MutationCtx, input: {
  job: Doc<'learnJobs'>
  attemptId: Id<'masteryAttempts'>
  now: number
  scorePercent: number
  passed?: boolean
  kind: 'independent_application' | 'retained_transfer'
  assistanceLevel: 'none' | 'hint' | 'reveal'
  outcome: { previousState: string, state: string, remediation: boolean }
  scorerVersion: string
}) {
  if (!input.job.adaptiveActivityId || !input.job.adaptiveThreadId) return
  const [activity, thread] = await Promise.all([ctx.db.get(input.job.adaptiveActivityId), ctx.db.get(input.job.adaptiveThreadId)])
  if (!activity || !thread || activity.userId !== input.job.userId || activity.threadId !== thread._id || thread.userId !== input.job.userId) throw new Error('Adaptive attempt event authority is unavailable')
  if (thread.authorityKind !== 'v2_mission' || thread.learningVoidId !== input.job.learningVoidId
    || activity.learningVoidId !== thread.learningVoidId) throw new Error('Adaptive attempt V2 anchor is unavailable')
  const common = {
    userId: input.job.userId,
    threadId: thread._id,
    activityId: activity._id,
    sourceVersion: input.scorerVersion,
    contractVersion: activity.contractVersion,
    occurredAt: input.now,
    metadata: {
      activityClass: activity.activityClass,
      boundaryOrdinal: activity.boundaryOrdinal,
      planRevision: activity.planRevision,
      assistanceLevel: input.assistanceLevel,
      attemptKind: input.kind,
      masteryState: input.outcome.state as 'unseen' | 'learning' | 'guided' | 'independent' | 'retained' | 'needs_review' | 'blocked' | 'provisionally_known',
    },
  }
  await writeLearnActivityEvent(ctx, { ...common, eventType: 'activity_completed', eventVersion: 'activity_completed.v1', semanticKey: `attempt:${String(input.attemptId)}:completed`, reasonCode: 'server_scored_attempt_committed', outcomeCode: 'completed' })
  const passed = input.passed ?? (input.scorePercent >= LEARN_V2_MASTERY_THRESHOLD)
  await writeLearnActivityEvent(ctx, { ...common, eventType: passed ? 'representative_pass' : 'representative_fail', eventVersion: passed ? 'representative_pass.v1' : 'representative_fail.v1', semanticKey: `attempt:${String(input.attemptId)}:representative`, reasonCode: 'server_scored_outcome', outcomeCode: passed ? 'pass' : 'fail' })
  if (thread.currentActivityId === activity._id) {
    await ctx.db.patch(thread._id, {
      unresolvedPoint: passed && input.assistanceLevel === 'none' ? thread.unresolvedPoint?.slice(0, 240)
        : (thread.unresolvedPoint ?? thread.originalNeed).slice(0, 240),
      nextAction: representativeNextAction(passed, activity.activityId),
      revision: thread.revision + 1,
      updatedAt: input.now,
    })
  }
  if (input.kind === 'retained_transfer') {
    if (input.assistanceLevel === 'none') {
      await writeLearnActivityEvent(ctx, { ...common, eventType: 'delayed_check_eligible', eventVersion: 'delayed_check_eligible.v1', semanticKey: `attempt:${String(input.attemptId)}:delayed_eligible`, reasonCode: 'seven_calendar_days_elapsed', outcomeCode: 'eligible' })
    }
    await writeLearnActivityEvent(ctx, { ...common, eventType: 'delayed_check_attempt', eventVersion: 'delayed_check_attempt.v1', semanticKey: `attempt:${String(input.attemptId)}:delayed_attempt`, reasonCode: input.assistanceLevel === 'none' ? 'eligible_delayed_check_committed' : 'assisted_delayed_check_committed', outcomeCode: passed ? 'pass' : 'fail' })
  }
  if (input.outcome.state === 'retained' && input.outcome.previousState !== 'retained') {
    await writeLearnActivityEvent(ctx, { ...common, eventType: 'retained', eventVersion: 'retained.v1', semanticKey: `attempt:${String(input.attemptId)}:retained`, reasonCode: 'eligible_delayed_pass', outcomeCode: 'retained' })
  }
  if (input.outcome.remediation) {
    await writeLearnActivityEvent(ctx, { ...common, eventType: 'remediation', eventVersion: 'remediation.v1', semanticKey: `attempt:${String(input.attemptId)}:remediation`, reasonCode: 'failed_check', outcomeCode: 'needs_review' })
  }
}

async function emitAdaptiveMeaningfulResponse(ctx: MutationCtx, input: { userId: string, threadId: Id<'learningThreads'>, activity: Doc<'learningThreadActivities'>, jobId: Id<'learnJobs'>, occurredAt: number }) {
  await writeLearnActivityEvent(ctx, {
    userId: input.userId,
    threadId: input.threadId,
    activityId: input.activity._id,
    eventType: 'meaningful_response',
    eventVersion: 'meaningful_response.v1',
    sourceVersion: input.activity.evaluationContract.version,
    contractVersion: input.activity.contractVersion,
    semanticKey: `job:${String(input.jobId)}:meaningful_response`,
    occurredAt: input.occurredAt,
    reasonCode: 'server_scoring_reserved',
    outcomeCode: 'response_saved',
    metadata: { activityClass: input.activity.activityClass, boundaryOrdinal: input.activity.boundaryOrdinal, planRevision: input.activity.planRevision },
  })
}

async function linkedAdaptiveActivityForSession(ctx: MutationCtx, userId: string, sessionContentId: Id<'sessionContent'>) {
  return await findCurrentAdaptiveActivityForSessionContent(ctx, userId, sessionContentId)
}

async function masteryScoringLedger(args: AttemptRequest, adaptiveAdmission?: AdaptiveAdmissionContext) {
  const admissionPayload = JSON.stringify({ response: args.response, confidence: args.confidence })
  const requestDigest = await digest(admissionPayload)
  return {
    inputDigest: requestDigest,
    providerVersion: ADAPTIVE_V2_PILOT_MANIFEST.allowedProviders[0],
    providerPolicyVersion: ADAPTIVE_V2_PILOT_MANIFEST.policyVersion,
    providerRequestVersion: ADAPTIVE_V2_PILOT_MANIFEST.requestVersion,
    providerJobVersion: ADAPTIVE_V2_PILOT_MANIFEST.jobVersion,
    providerPayloadPolicyVersion: 'learn-v2.mastery-minimized-payload.v1',
    providerLogPolicyVersion: 'metadata-only-no-payload.v1',
    providerRetentionPolicyVersion: ADAPTIVE_V2_PILOT_MANIFEST.retention.provider,
    providerDeletionPolicyVersion: ADAPTIVE_V2_PILOT_MANIFEST.retention.local,
    providerTimeoutPolicyVersion: 'learn-v2.mastery-timeout.v1',
    providerQuotaPolicyVersion: ADAPTIVE_V2_PILOT_MANIFEST.quotaVersion,
    providerPilotManifestVersion: adaptiveAdmission?.manifestVersion,
    ...(adaptiveAdmission ? { providerProductPolicyVersion: PRODUCT_POLICY_VERSION, providerRollbackPolicyVersion: ROLLBACK_POLICY_VERSION } : {}),
    providerRequestDigest: requestDigest,
    providerRequestBytes: new TextEncoder().encode(admissionPayload).byteLength,
    providerMaxRequestBytes: ADAPTIVE_V2_PILOT_MANIFEST.limits.maxRequestBytes,
    providerMaxResponseBytes: ADAPTIVE_V2_PILOT_MANIFEST.limits.maxResponseBytes,
    providerMaxOutputTokens: ADAPTIVE_V2_PILOT_MANIFEST.limits.maxOutputTokens,
    providerTimeoutMs: ADAPTIVE_V2_PILOT_MANIFEST.limits.timeoutMs,
    providerCostCeilingUsd: ADAPTIVE_V2_PILOT_MANIFEST.limits.costCeilingUsdPerRequest,
  }
}

async function exactContentEvidence(
  ctx: MutationCtx | QueryCtx,
  userId: string,
  content: Doc<'sessionContent'>,
  learningVoidId: Id<'learningVoids'>,
  blueprint?: Pick<Doc<'learnBlueprintRevisions'>, 'sourcePolicy'> | null,
  learningVoid?: Pick<Doc<'learningVoids'>, 'phaseGDownstreamAuditPending'> | null,
) {
  if (
    !await areContentManifestPublicSourcesLive(ctx, userId, content, learningVoidId, {
      blueprint,
      learningVoid,
    })
  ) {
    throw new Error('Started session evidence is unavailable')
  }
  const claims = await ctx.db.query('sessionContentClaims').withIndex('by_userId_and_sessionContentId_and_order', q => q.eq('userId', userId).eq('sessionContentId', content._id)).take(33)
  if (!claims.length || claims.length > 32) throw new Error('Started session evidence is unavailable')
  const sourceIds = new Map<string, Id<'learnSourceSnapshots'>>()
  const verifierVersions = new Set<string>()
  const contentRevisionPins: Array<{
    claimId: string
    supportId: string
    sourceExcerptId: string
    sourceSnapshotId: string
    sourceRevisionNumber: number
    sourceRecordRevision: number
    sourceRevision: string | null
    excerptLocator: string
    verifierVersion: string
  }> = []
  const items: Array<{
    alias: string
    claim: string
    excerpt?: string
    folderEvidence?: { documentId: string, contentHash: string, sourceRevision: string }
  }> = []
  for (const claim of claims) {
    const supports = await ctx.db.query('learnClaimSupports').withIndex('by_userId_and_sessionContentClaimId', q => q.eq('userId', userId).eq('sessionContentClaimId', claim._id)).take(9)
    if (!supports.length || supports.length > 8) throw new Error('Started session evidence is unavailable')
    for (const support of supports) {
      const excerpt = await ctx.db.get(support.sourceExcerptId)
      const sourceId = support.sourceSnapshotId ?? excerpt?.sourceSnapshotId
      const source = sourceId && await ctx.db.get(sourceId)
      if (!excerpt || excerpt.userId !== userId || excerpt.evidencePurgedAt !== undefined
        || !source || source.userId !== userId || source.evidencePurgedAt !== undefined || source.status !== 'user_accepted' || source.effectiveStatus !== 'user_accepted' || source.conflictStatus !== 'clear'
        || support.entailment !== 'entailed' || support.conflictStatus !== 'clear' || support.evidenceStatus !== 'evidence_available' || !support.verifierVersion?.trim() || (support.confidence ?? 0) < 0.8
        || await isDownstreamPublicSourceWithdrawn(ctx, source, undefined, { learningVoid })) throw new Error('Started session evidence is unavailable')
      sourceIds.set(String(source._id), source._id)
      verifierVersions.add(support.verifierVersion)
      contentRevisionPins.push({ claimId: String(claim._id), supportId: String(support._id), sourceExcerptId: String(excerpt._id), sourceSnapshotId: String(source._id), sourceRevisionNumber: source.revision, sourceRecordRevision: source.recordRevision ?? 1, sourceRevision: source.sourceRevision ?? null, excerptLocator: excerpt.locator, verifierVersion: support.verifierVersion })
      const alias = `source-${String(items.length + 1).padStart(3, '0')}`
      if (source.rightsStatus === 'permitted' && excerpt.rightsStatus === 'permitted' && excerpt.excerpt?.trim()) {
        items.push({ alias, claim: claim.claim, excerpt: excerpt.excerpt })
        continue
      }
      const identity = await ctx.db.get(source.sourceIdentityId)
      if (!identity || identity.userId !== userId || identity.origin !== 'folder_document' || !identity.folderDocumentId
        || typeof source.contentHash !== 'string' || typeof source.sourceRevision !== 'string') throw new Error('Started session evidence is unavailable')
      items.push({ alias, claim: claim.claim, folderEvidence: { documentId: String(identity.folderDocumentId), contentHash: source.contentHash, sourceRevision: source.sourceRevision } })
    }
  }
  if (!sourceIds.size || sourceIds.size > MAX_SOURCES) throw new Error('Started session evidence scope is unavailable')
  return { sourceIds: [...sourceIds.keys()].sort(), sourceSnapshotIds: [...sourceIds.values()].sort((a, b) => String(a).localeCompare(String(b))), verifierVersions: [...verifierVersions].sort(), contentRevisionPins: contentRevisionPins.sort((a, b) => a.supportId.localeCompare(b.supportId)), items }
}

/** A fixed mid-morning local instant avoids DST gaps while preserving calendar-day semantics. */
function localDayAtNineUtcMs(localDate: string, timezone: string) {
  const [year, month, day] = localDate.split('-').map(Number)
  const targetUtc = Date.UTC(year!, month! - 1, day!, 9)
  // Offset at the target local day is converged from Intl rather than assuming 24h days.
  const offset = (instant: number) => {
    const parts = new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23', minute: '2-digit' }).formatToParts(instant)
    const part = (kind: Intl.DateTimeFormatPartTypes) => Number(parts.find(row => row.type === kind)?.value)
    return Date.UTC(part('year'), part('month') - 1, part('day'), part('hour'), part('minute')) - instant
  }
  let instant = targetUtc
  for (let index = 0; index < 2; index++) instant = targetUtc - offset(instant)
  return instant
}

async function createFollowUp(ctx: MutationCtx, input: { userId: string, scope: Pick<Awaited<ReturnType<typeof sessionScope>>, 'plan' | 'objective' | 'voidRow' | 'blueprint'> & { content?: Pick<Doc<'sessionContent'>, 'publicSourceSnapshotIds' | 'publicSourceAuditStatus'> },
  work?: Doc<'studySessions'> | Doc<'learnAssessmentOpportunities'>, testOnly?: boolean, attemptId: Id<'masteryAttempts'>, outcome: { state: string, remediation: boolean, setFirstIndependent: boolean }, now: number, timezone: string, firstIndependentLocalDate?: string, sourceIds: Id<'learnSourceSnapshots'>[],
  teachingRef?: StoredLearnTeachingExecutionRef, teachingGuard?: AnyTeachingTxGuard }) {
  const kind = input.outcome.remediation ? 'review' as const : input.outcome.state === 'guided' ? 'review' as const : input.outcome.setFirstIndependent ? 'retained_review' as const : null
  if (!kind) return null
  const plan = await requireLearnActiveWorkPlan(ctx, input.userId, input.scope.plan, input.work)
  if (input.teachingGuard || input.teachingRef) {
    if (!input.teachingGuard || !input.teachingRef) throw new LearnTeachingUnavailableError()
    const reflowedStudyPlan = plan._id !== input.scope.plan._id ? await ctx.db.get(plan.studyPlanId) : null
    const folder = await getLiveFolder(ctx, input.userId, input.scope.voidRow.folderId)
    if (!folder
      || (plan._id !== input.scope.plan._id
        && (!reflowedStudyPlan || reflowedStudyPlan.userId !== input.userId || reflowedStudyPlan.learningVoidId !== input.scope.voidRow._id))) {
      throw new LearnTeachingUnavailableError()
    }
    requireTreatmentTeachingRef(input.teachingGuard, {
      rawRefs: [
        input.teachingRef,
        plan.teachingExecutionRef,
        ...(reflowedStudyPlan ? [reflowedStudyPlan.teachingExecutionRef] : []),
        input.scope.plan.teachingExecutionRef,
        input.scope.blueprint.teachingExecutionRef,
        input.scope.voidRow.teachingExecutionRef,
      ],
      pilotAllows: !hasStoredPilotScope(plan)
        && (!reflowedStudyPlan || !hasStoredPilotScope(reflowedStudyPlan))
        && !hasStoredPilotScope(folder)
        && !hasStoredPilotScope(input.scope.plan)
        && !hasStoredPilotScope(input.scope.blueprint)
        && !hasStoredPilotScope(input.scope.voidRow),
    })
  }
  const teachingPatch = input.teachingRef ? { teachingExecutionRef: input.teachingRef } : {}
  const priority = input.outcome.remediation ? 'prerequisite_remediation' : input.outcome.state === 'guided' ? 'due_review' : 'overdue_retained_review'
  const date = kind === 'retained_review' && input.firstIndependentLocalDate ? addCalendarDays(input.firstIndependentLocalDate, 7) : undefined
  const scheduledStartAt = date ? Math.max(input.now, localDayAtNineUtcMs(date, input.timezone)) : input.now
  const durationMinutes = Math.max(15, Math.min(60, input.scope.objective.estimatedMinutes ?? 30))
  if (kind === 'retained_review' && input.testOnly && await readLearnDedicatedCheckCapacity(ctx, input.userId, plan, plan) !== 'available')
    return await resolveLearnRetainedShell(ctx, input.userId, null, input.attemptId)
  const sessionId = await ctx.db.insert('studySessions', { userId: input.userId, studyPlanRevisionId: plan._id, primaryObjectiveId: input.scope.objective._id, status: 'planned', revision: 1, scheduledStartAt, scheduledEndAt: scheduledStartAt + durationMinutes * 60_000, timezone: input.timezone, placementKind: kind, schedulingPriority: priority, schedulerVersion: 'learn-v2.mastery-followup.v1', auditReasonCode: `mastery_followup:${input.attemptId}`,
    ...(LEARN_MEASUREMENT_CAPABILITIES.responses ? { placementId: `mastery-followup:${input.attemptId}` } : {}), ...teachingPatch })
  if (kind === 'retained_review' && input.testOnly) return await resolveLearnRetainedShell(ctx, input.userId, sessionId, input.attemptId)
  const inputDigest = await digest({ attemptId: String(input.attemptId), planRevisionId: String(plan._id), sessionId: String(sessionId), objectiveId: String(input.scope.objective._id), sourceIds: input.sourceIds.map(String).sort() })
  const followUpPublicSourceAuditStatus =
    (input.scope.content !== undefined && hasStoredDownstreamLessonProvenance(input.scope.content))
    || ((HAS_PHASE_G_CAPABILITIES || isVoidDownstreamAuditPending(input.scope.voidRow)) && input.scope.blueprint.sourcePolicy !== 'folder_only')
      ? ('web_tracked' as const)
      : HAS_PHASE_G_CAPABILITIES
        ? ('not_web' as const)
        : undefined
  const jobId = await ctx.db.insert('learnJobs', { userId: input.userId, learningVoidId: input.scope.voidRow._id, blueprintRevisionId: input.scope.blueprint._id, studyPlanRevisionId: plan._id, studySessionId: sessionId, type: FOLLOW_UP_JOB_TYPE, status: 'queued', revision: 1, idempotencyKey: `mastery-followup:${input.attemptId}`, requestFingerprint: inputDigest, inputDigest, expectedVoidRevision: input.scope.voidRow.revision, expectedBlueprintRecordRevision: input.scope.blueprint.recordRevision, expectedSessionRevision: 1, attempts: 0, dispatchSupportingSourceSnapshotIds: input.sourceIds, ...(followUpPublicSourceAuditStatus ? { publicSourceAuditStatus: followUpPublicSourceAuditStatus } : {}), providerEnabled: process.env.LEARN_V2_SESSION_CONTENT_PROVIDER_ENABLED === 'true', providerModel: isLearnOpenWeightRoutingEnabled() ? resolveLearnJobProviderModel('R2_session_content', process.env.LEARN_V2_SESSION_CONTENT_MODEL) : (process.env.LEARN_V2_SESSION_CONTENT_MODEL?.trim() || undefined), ...(isLearnOpenWeightRoutingEnabled() ? { modelRoutingVersion: LEARN_MODEL_ROUTING_VERSION } : {}), providerPolicyVersion: 'learn-v2.session-content-provider.v1', createdAt: input.now, updatedAt: input.now, ...teachingPatch })
  await ctx.scheduler.runAfter(
    0,
    input.teachingRef
      ? internal.learnV2Teaching.executeTreatmentSessionContentGeneration
      : internal.learnV2SessionContent.executeSessionContentGeneration,
    { tokenIdentifier: input.userId, jobId, expectedRevision: 1 },
  )
  return { sessionId, scheduledStartAt }
}

async function schedulePhaseDFollowUpContentGeneration(
  ctx: MutationCtx,
  input: {
    userId: string
    plan: Doc<'studyPlanRevisions'>
    objective: Doc<'learnObjectives'>
    blueprint: Doc<'learnBlueprintRevisions'>
    voidRow: Doc<'learningVoids'>
    attemptId: Id<'masteryAttempts'>
    sessionId: Id<'studySessions'>
    expectedSessionRevision?: number
    assessmentPurpose?: 'retained_transfer'
    idempotencyKey?: string
    sourceIds: Id<'learnSourceSnapshots'>[]
    now: number
    teachingRef?: StoredLearnTeachingExecutionRef
  },
) {
  const teachingPatch = input.teachingRef ? { teachingExecutionRef: input.teachingRef } : {}
  const inputDigest = await digest({
    attemptId: String(input.attemptId),
    planRevisionId: String(input.plan._id),
    sessionId: String(input.sessionId),
    objectiveId: String(input.objective._id),
    sourceIds: input.sourceIds.map(String).sort(),
    ...(input.assessmentPurpose ? { assessmentPurpose: input.assessmentPurpose } : {}),
  })
  const jobId = await ctx.db.insert('learnJobs', {
    userId: input.userId,
    learningVoidId: input.voidRow._id,
    blueprintRevisionId: input.blueprint._id,
    studyPlanRevisionId: input.plan._id,
    studySessionId: input.sessionId,
    ...(input.assessmentPurpose ? { assessmentPurpose: input.assessmentPurpose } : {}),
    type: FOLLOW_UP_JOB_TYPE,
    status: 'queued',
    revision: 1,
    idempotencyKey: input.idempotencyKey ?? `mastery-followup:${input.attemptId}`,
    requestFingerprint: inputDigest,
    inputDigest,
    expectedVoidRevision: input.voidRow.revision,
    expectedBlueprintRecordRevision: input.blueprint.recordRevision,
    expectedSessionRevision: input.expectedSessionRevision ?? 1,
    attempts: 0,
    dispatchSupportingSourceSnapshotIds: input.sourceIds,
    ...((HAS_PHASE_G_CAPABILITIES || isVoidDownstreamAuditPending(input.voidRow))
      ? { publicSourceAuditStatus: input.blueprint.sourcePolicy !== 'folder_only' ? ('web_tracked' as const) : (HAS_PHASE_G_CAPABILITIES ? ('not_web' as const) : undefined) }
      : {}),
    providerEnabled: process.env.LEARN_V2_SESSION_CONTENT_PROVIDER_ENABLED === 'true',
    providerModel: isLearnOpenWeightRoutingEnabled()
      ? resolveLearnJobProviderModel('R2_session_content', process.env.LEARN_V2_SESSION_CONTENT_MODEL)
      : (process.env.LEARN_V2_SESSION_CONTENT_MODEL?.trim() || undefined),
    ...(isLearnOpenWeightRoutingEnabled() ? { modelRoutingVersion: LEARN_MODEL_ROUTING_VERSION } : {}),
    providerPolicyVersion: 'learn-v2.session-content-provider.v1',
    createdAt: input.now,
    updatedAt: input.now,
    ...teachingPatch,
  })
  await ctx.scheduler.runAfter(
    0,
    input.teachingRef
      ? internal.learnV2Teaching.executeTreatmentSessionContentGeneration
      : internal.learnV2SessionContent.executeSessionContentGeneration,
    { tokenIdentifier: input.userId, jobId, expectedRevision: 1 },
  )
}

const assistanceDenied = (revision: number) => ({ status: 'denied' as const, revision, reasonCode: 'unavailable' as const })

const recordAssistanceUseResultValidator = v.union(
  v.object({
    status: v.literal('recorded'),
    revision: v.number(),
    replayed: v.boolean(),
    assistance: v.object({
      kind: v.union(v.literal('substantive_hint'), v.literal('answer_reveal')),
      content: v.string(),
    }),
  }),
  v.object({
    status: v.literal('denied'),
    revision: v.number(),
    reasonCode: v.literal('unavailable'),
  }),
)

async function rollbackAssistanceUnavailable(ctx: MutationCtx, work: StoredMeasurementWork | null, revision: number) {
  if (!work?.today || !work.session) return false
  try { return await recordTodayDeliveryInterruption(ctx, { sessionId: work.session._id, sessionRevision: revision, opportunityId: work.assessment._id }, true) }
  catch (error) {
    if (!isLearnReadIncomplete(error)) throw error
    return true
  }
}

const recordAssistanceUseTeaching = defineTeachingMutation({
  name: 'learnV2Mastery.recordAssistanceUse',
  scope: async (ctx, userId, args) => await teachingReadScope(ctx, userId, [{ kind: 'session', id: args.studySessionId }], true),
  args: { studySessionId: v.id('studySessions'), expectedSessionRevision: v.number(), kind: v.union(v.literal('substantive_hint'), v.literal('answer_reveal')) },
  returns: recordAssistanceUseResultValidator,
  subtransaction: async (ctx, args) => await ctx.runMutation(
    makeFunctionReference<'mutation', typeof args, Infer<typeof recordAssistanceUseResultValidator>>('learnV2Mastery:recordAssistanceUseTeachingSubtransaction'),
    args,
  ),
  handler: async (ctx, args) => {
    const userId = await requireLearnV2MutationAccess(ctx)
    const session = await getLearnSession(ctx, args.studySessionId)
    if (session && !isLegacyTeachingAllowed([session.teachingExecutionRef])) throw new Error('Study session not found')
    const work = session?.assessmentOpportunityId && await resolveStoredMeasurementWork(ctx, { userId, session }) || null
    if (work && !isLegacyTeachingAllowed([work.assessment.teachingExecutionRef])) throw new Error('Study session not found')
    if (!LEARN_MEASUREMENT_CAPABILITIES.responses && await rollbackAssistanceUnavailable(ctx, work, args.expectedSessionRevision))
      return assistanceDenied(args.expectedSessionRevision)
    const scope = await sessionScope(ctx, userId, session)
    const assessments = LEARN_MEASUREMENT_CAPABILITIES.responses
      ? await ctx.db.query('learnAssessmentOpportunities').withIndex('by_userId_and_contextPins_studySessionId', q =>
        q.eq('userId', userId).eq('contextPins.studySessionId', scope.session._id)).take(3)
      : work ? [work.assessment] : scope.session.assessmentOpportunityId ? [await ctx.db.get(scope.session.assessmentOpportunityId)] : []
    if (assessments.some(row => row && !isLegacyTeachingAllowed([row.teachingExecutionRef])))
      throw new Error('Study session not found')
    if (assessments.length > 2 || assessments.some(row => row?.userId !== userId
      || !row.submissionId && ['retained_transfer', 'measurement_cold', 'measurement_delayed'].includes(row.purpose.kind)))
      throw new Error('Assessment assistance is unavailable before sealing')
    if (
      isContentPublicSourceAuthorityRequired(scope.content, scope.blueprint, scope.voidRow)
      && !(await verifySessionContentPublicSourcesLive(ctx, userId, scope.content, scope.voidRow._id, {
        blueprint: scope.blueprint,
        learningVoid: scope.voidRow,
      })).ok
    ) {
      throw new Error('Requested assistance is unavailable')
    }
    const blockKind = args.kind === 'substantive_hint' ? 'faded_example' : 'worked_example'
    const blocks = await ctx.db.query('sessionContentBlocks').withIndex('by_userId_and_sessionContentId_and_order', q => q.eq('userId', userId).eq('sessionContentId', scope.content._id)).take(16)
    const matches = blocks.filter(block => block.kind === blockKind && block.content?.trim())
    if (matches.length !== 1) throw new Error('Requested assistance is unavailable')
    const assistance = { kind: args.kind, content: matches[0]!.content! }
    if (detectPrivateRubricEcho({
      rubrics: [scope.content.assessmentRubricSnapshot, scope.objective.assessmentContract],
      texts: [{ label: `assistance:${blockKind}`, text: assistance.content }],
    }).leaked) {
      return assistanceDenied(scope.session.revision)
    }
    if ((isPhaseDProgressionEnabled('today') || isPhaseDProgressionEnabled('canvas')) && isProspectivePhaseDSession(scope.session, scope.content)) {
      const openApp = assessments.find((row): row is Doc<'learnAssessmentOpportunities'> =>
        !!row && !row.submissionId && row.purpose.kind === 'independent_application' && row.phase === 'test_open' && isLiveLearnPlanWork(row))
      const linkedCanvas = await linkedAdaptiveActivityForSession(ctx, userId, scope.content._id)
      const effectiveFlow: 'today' | 'canvas' = (openApp && resolveOpportunityFlow(openApp, 'today') === 'canvas') || linkedCanvas !== null
        ? 'canvas'
        : 'today'
      if (isPhaseDProgressionEnabled(effectiveFlow)) {
        if (assessments.some(row => row?.submissionId && isLiveLearnPlanWork(row))) return assistanceDenied(scope.session.revision)
        if (effectiveFlow === 'canvas' && linkedCanvas && !isLegacyTeachingAllowed([linkedCanvas.thread.teachingExecutionRef, linkedCanvas.activity.teachingExecutionRef], { surface: 'canvas' })) {
          throw new Error('Study session not found')
        }
        if (
          effectiveFlow === 'canvas'
          && !openApp
          && (
            !linkedCanvas
            || linkedCanvas.thread.userId !== userId
            || linkedCanvas.thread.deletionStartedAt !== undefined
            || linkedCanvas.thread.lifecycle === 'ended'
            || linkedCanvas.thread.lifecycle === 'rollback'
            || linkedCanvas.thread.learningVoidId !== scope.voidRow._id
          )
        ) {
          return assistanceDenied(scope.session.revision)
        }
        const delivered = await deliverOpportunityAssistanceWithMeta(ctx, userId, {
          version: LEARN_V2_ASSISTANCE_DELIVERY_VERSION,
          studySessionId: scope.session._id,
          expectedSessionRevision: args.expectedSessionRevision,
          assessmentOpportunityId: openApp?._id,
          supportKind: args.kind === 'answer_reveal' ? 'answer_reveal' : 'faded_example',
          caseRef: matches[0]!.caseAlias ?? matches[0]!.surfaceId ?? undefined,
          idempotencyKey: `legacy-assistance:${scope.session._id}:${openApp?._id ?? 'teaching'}:${args.kind}:${args.expectedSessionRevision}`,
          flow: effectiveFlow,
        })
        if (delivered.result.status === 'delivered') {
          const latestSession = await getLearnSession(ctx, scope.session._id)
          return { status: 'recorded' as const, revision: latestSession?.revision ?? scope.session.revision, replayed: delivered.result.replayed, assistance }
        }
        if (delivered.result.status === 'teaching_exposure_only') {
          return { status: 'recorded' as const, revision: scope.session.revision, replayed: delivered.teachingExposureReplayed, assistance }
        }
        return assistanceDenied(scope.session.revision)
      }
    }
    const already = args.kind === 'substantive_hint' ? scope.session.substantiveHintUsedAt !== undefined : scope.session.answerRevealedAt !== undefined
    if (already) return { status: 'recorded' as const, revision: scope.session.revision, replayed: true, assistance }
    if (assessments.some(row => row?.submissionId && isLiveLearnPlanWork(row))) return assistanceDenied(scope.session.revision)
    if (scope.session.status !== 'in_progress' || scope.session.revision !== args.expectedSessionRevision) throw new Error('Study session revision conflict')
    const now = Date.now()
    const applications = assessments.filter((row): row is Doc<'learnAssessmentOpportunities'> =>
      !!row && !row.submissionId && row.purpose.kind === 'independent_application' && isLiveLearnPlanWork(row))
    const revision = await advanceLearnSessionBinding(ctx, scope.session, {
      ...(args.kind === 'substantive_hint' ? { substantiveHintUsedAt: now } : { answerRevealedAt: now }),
      assistanceRevision: (scope.session.assistanceRevision ?? 0) + 1,
    }, applications, true)
    const adaptive = await hasAdaptiveExperienceAccess(ctx, userId)
      ? await linkedAdaptiveActivityForSession(ctx, userId, scope.content._id)
      : null
    if (adaptive) await writeLearnActivityEvent(ctx, {
      userId,
      threadId: adaptive.thread._id,
      activityId: adaptive.activity._id,
      eventType: 'assistance',
      eventVersion: 'assistance.v1',
      sourceVersion: 'learn-v2.assistance.v1',
      contractVersion: adaptive.activity.contractVersion,
      semanticKey: `session:${String(scope.session._id)}:assistance:${args.kind}`,
      occurredAt: now,
      reasonCode: args.kind,
      outcomeCode: 'recorded',
      metadata: { activityClass: adaptive.activity.activityClass, boundaryOrdinal: adaptive.activity.boundaryOrdinal, planRevision: adaptive.activity.planRevision, assistanceLevel: args.kind === 'answer_reveal' ? 'reveal' : 'hint' },
    })
    return { status: 'recorded' as const, revision, replayed: false, assistance }
  },
})
export const recordAssistanceUseTeachingSubtransaction = pilotInternalMutation(recordAssistanceUseTeaching.internal)
export const recordAssistanceUse = pilotMutation({
  args: { ...recordAssistanceUseTeaching.args, assessmentOpportunityId: v.optional(v.id('learnAssessmentOpportunities')) },
  returns: recordAssistanceUseTeaching.returns,
  handler: async (ctx, { assessmentOpportunityId, ...args }) => {
    const target = { sessionId: args.studySessionId, sessionRevision: args.expectedSessionRevision, opportunityId: assessmentOpportunityId }
    if (HAS_APPROVED_LEARN_TEACHING_EPOCHS) {
      const session = await getLearnSession(ctx, args.studySessionId)
      const opportunity = assessmentOpportunityId ? await ctx.db.get(assessmentOpportunityId) : null
      if ((session && !isLegacyTeachingAllowed([session.teachingExecutionRef]))
        || (opportunity && !isLegacyTeachingAllowed([opportunity.teachingExecutionRef]))) {
        throw new Error('Study session not found')
      }
    }
    if (LEARN_MEASUREMENT_CAPABILITIES.responses && assessmentOpportunityId && await queueTodayDeliveryInterruption(ctx, target, undefined, true))
      return assistanceDenied(args.expectedSessionRevision)
    try { return await recordAssistanceUseTeaching.public.handler(ctx, args) }
    catch (error) {
      if (todayDeliveryAccessDenied(error) && await queueTodayDeliveryInterruption(ctx, target, error, true))
        return assistanceDenied(args.expectedSessionRevision)
      throw error
    }
  },
})

export const beginMasteryScoring = internalMutation({
  args: {
    tokenIdentifier: v.string(), studySessionId: v.id('studySessions'), expectedSessionRevision: v.number(), expectedContentRevision: v.number(), expectedPlanRecordRevision: v.number(), expectedBlueprintRecordRevision: v.number(),
    response: v.string(), confidence: v.number(), idempotencyKey: v.string(),
    adaptiveAdmission: v.optional(v.object({ threadId: v.id('learningThreads'), activityId: v.string(), manifestVersion: v.string() })),
  },
  handler: async (ctx, args) => {
    const adaptiveDenied = args.adaptiveAdmission && !await hasAdaptiveExperienceAccess(ctx, args.tokenIdentifier)
    const today = () => observedTodayAdmission(ctx, args.tokenIdentifier, args)?.opportunityId
    if (adaptiveDenied || !await hasLearnV2Access(ctx, args.tokenIdentifier)) {
      const refused = await reserveStoredTodayMastery(ctx, args, today())
      if (refused) return refused
      if (args.adaptiveAdmission) return { kind: 'denied' as const, code: 'adaptive_gate_unavailable' as const, message: 'Adaptive Learn is unavailable.', retryable: false }
      throw new Error('Learn V2 access denied')
    }
    validateAttemptRequest(args)
    if (LEARN_MEASUREMENT_CAPABILITIES.responses || LEARN_MEASUREMENT_CAPABILITIES.scoring) {
      const boundOpportunity = await ctx.db.query('learnAssessmentOpportunities').withIndex('by_userId_and_contextPins_studySessionId', q => q.eq('userId', args.tokenIdentifier).eq('contextPins.studySessionId', args.studySessionId)).first()
      if (boundOpportunity) {
        if (!isLegacyTeachingAllowed([boundOpportunity.teachingExecutionRef])) throw new Error('Study session not found')
        const refused = await reserveStoredTodayMastery(ctx, args, today())
        if (refused) return refused
        throw new Error('Saved submission and verified execution receipt required')
      }
      if (args.adaptiveAdmission && LEARN_MEASUREMENT_CAPABILITIES.responses) {
        const session = await getLearnSession(ctx, args.studySessionId)
        if (session?.userId === args.tokenIdentifier) {
          if (session.assessmentOpportunityId !== undefined || session.assessmentPurpose !== undefined || hasStoredPilotScope(session)) {
            throw new Error('Saved submission and verified execution receipt required')
          }
          const revision = await ctx.db.get(session.studyPlanRevisionId)
          if (revision?.userId === args.tokenIdentifier && revision.blueprintRevisionId) {
            const [learningVoid, blueprint, objective, family, assignment] = await Promise.all([
              ctx.db.get(revision.learningVoidId),
              ctx.db.get(revision.blueprintRevisionId),
              ctx.db.get(session.primaryObjectiveId),
              ctx.db.query('learnMeasurementFamilies')
                .withIndex('by_userId_and_blueprintRevisionId_and_objectiveId', q =>
                  q.eq('userId', args.tokenIdentifier).eq('blueprintRevisionId', revision.blueprintRevisionId!).eq('objectiveId', session.primaryObjectiveId))
                .first(),
              ctx.db.query('learnMeasurementAssignments')
                .withIndex('by_userId_and_blueprintRevisionId_and_objectiveId', q =>
                  q.eq('userId', args.tokenIdentifier).eq('blueprintRevisionId', revision.blueprintRevisionId!).eq('objectiveId', session.primaryObjectiveId))
                .first(),
            ])
            if (hasStoredPilotScope(learningVoid) || hasStoredPilotScope(blueprint)
              || (typeof objective?.assessmentContract === 'object' && objective.assessmentContract !== null && objective.assessmentContract.version === 'learn-v2.assessment.v2')
              || family || assignment) {
              throw new Error('Saved submission and verified execution receipt required')
            }
          }
        }
      }
    }
    const fingerprints = await requestFingerprints(args)
    const readReservationScope = async () => {
      const session = await getLearnSession(ctx, args.studySessionId)
      const opportunityId = session?.userId === args.tokenIdentifier && session.assessmentPurpose === 'measurement_delayed' ? session.assessmentOpportunityId : undefined
      return (await reserveStoredTodayMastery(ctx, args, opportunityId))
        ?? { kind: 'session' as const, scope: await legacyScoringScope(ctx, args.tokenIdentifier, session) }
    }
    let adaptiveActivity: Doc<'learningThreadActivities'> | undefined
    const attempt = await ctx.db.query('masteryAttempts').withIndex('by_userId_and_idempotencyKey', q => q.eq('userId', args.tokenIdentifier).eq('idempotencyKey', args.idempotencyKey)).unique()
    const existing = await ctx.db.query('learnJobs').withIndex('by_userId_and_idempotencyKey', q => q.eq('userId', args.tokenIdentifier).eq('idempotencyKey', args.idempotencyKey)).unique()
    if (attempt && !isLegacyTeachingAllowed([attempt.teachingExecutionRef])) throw new Error('Study session not found')
    if (existing && !isLegacyTeachingAllowed([existing.teachingExecutionRef])) throw new Error('Study session not found')
    if (attempt) {
      if (!await fingerprintMatches(attempt.requestFingerprint, fingerprints)) throw new Error('Idempotency key was already used for a different request')
      if (args.adaptiveAdmission) {
        const activity = existing && await adaptiveLinkedReplayAuthority(ctx, args.tokenIdentifier, args.adaptiveAdmission, existing)
        if (!activity || !existing || existing.type !== SCORING_JOB_TYPE
          || (activity.masteryAttemptId && activity.masteryAttemptId !== attempt._id)) {
          return { kind: 'denied' as const, code: 'adaptive_activity_authority_unavailable' as const, message: 'Adaptive scoring is unavailable.', retryable: false }
        }
        await projectAdaptiveFeedback(ctx, existing, attempt._id, storedFeedback(attempt))
      }
      const record = attempt.blueprintRevisionId ? (await getScopedMasteryRecord(ctx, args.tokenIdentifier, attempt.blueprintRevisionId, attempt.objectiveId)).record : null
      return { kind: 'replay' as const, attemptId: attempt._id, scorePercent: attempt.serverScorePercent, state: attempt.result, nextReviewAt: record?.lastAttemptId === attempt._id ? record.nextReviewAt ?? null : null, feedback: feedback(attempt) }
    }
    const now = Date.now()
    if (existing) {
      if (existing.type !== SCORING_JOB_TYPE || !await fingerprintMatches(existing.requestFingerprint, fingerprints)) throw new Error('Idempotency key was already used for a different request')
      if (args.adaptiveAdmission) {
        adaptiveActivity = await adaptiveLinkedReplayAuthority(ctx, args.tokenIdentifier, args.adaptiveAdmission, existing) ?? undefined
        if (!adaptiveActivity) return { kind: 'denied' as const, code: 'adaptive_activity_authority_unavailable' as const, message: 'Adaptive scoring is unavailable.', retryable: false }
      }
      if (existing.status === 'blocked') {
        await projectAdaptiveReconciliation(ctx, existing)
        return { kind: 'blocked' as const, code: 'provider_outcome_requires_reconciliation' as const, message: 'Scoring needs reconciliation. No mastery change was made.', retryable: false }
      }
      if (existing.status === 'running') {
        if ((existing.leaseExpiresAt ?? 0) > now) return { kind: 'pending' as const, status: 'in_progress' as const }
        await blockAmbiguousMasteryJob(ctx, existing, now)
        return { kind: 'blocked' as const, code: 'provider_outcome_requires_reconciliation' as const, message: 'Scoring needs reconciliation. No mastery change was made.', retryable: false }
      }
      if ((existing.status === 'leased' || existing.status === 'queued') && (existing.leaseExpiresAt ?? 0) > now) return { kind: 'pending' as const, status: 'in_progress' as const }
      // A public wrapper cannot downgrade a persisted adaptive scoring job by
      // omitting its admission context when acquiring a new dispatch lease.
      if (!args.adaptiveAdmission && (existing.adaptiveThreadId || existing.adaptiveActivityId
        || existing.providerPilotManifestVersion || existing.providerProductPolicyVersion || existing.providerRollbackPolicyVersion)) {
        return { kind: 'denied' as const, code: 'adaptive_activity_authority_unavailable' as const, message: 'Use the Adaptive Learn submission to continue this scoring request.', retryable: false }
      }
      const resolved = await readReservationScope()
      if (resolved.kind === 'stored_today') return resolved
      const { scope } = resolved
      if (scope.session.status !== 'in_progress' || scope.session.revision !== args.expectedSessionRevision || scope.content.revision !== args.expectedContentRevision || scope.planRecordRevision !== args.expectedPlanRecordRevision || scope.blueprint.recordRevision !== args.expectedBlueprintRecordRevision) throw new Error('Started session revision conflict')
      if (
        (isContentPublicSourceAuthorityRequired(scope.content, scope.blueprint, scope.voidRow) || existing.publicSourceAuditStatus === 'web_tracked')
        && !(await verifySessionContentPublicSourcesLive(ctx, args.tokenIdentifier, scope.content, scope.voidRow._id, {
          blueprint: scope.blueprint,
          learningVoid: scope.voidRow,
          forceCanonicalCheck: existing.publicSourceAuditStatus === 'web_tracked',
        })).ok
      ) {
        throw new Error('Started session evidence is unavailable')
      }
      if (args.adaptiveAdmission) {
        const authority = await adaptiveScoringAuthority(ctx, args.tokenIdentifier, scope, args.adaptiveAdmission, args)
        if (!authority.allowed) return { kind: authority.kind, code: authority.code, message: 'Adaptive scoring is unavailable.', retryable: false }
        if (authority.activity._id !== adaptiveActivity?._id) return { kind: 'denied' as const, code: 'adaptive_activity_authority_unavailable' as const, message: 'Adaptive scoring is unavailable.', retryable: false }
        const [runningJobs, leasedJobs] = await Promise.all([
          ctx.db.query('learnJobs').withIndex('by_userId_and_status_and_leaseExpiresAt', q => q.eq('userId', args.tokenIdentifier).eq('status', 'running').gt('leaseExpiresAt', now)).take(ADAPTIVE_V2_PILOT_MANIFEST.limits.maxConcurrentPerLearner + 1),
          ctx.db.query('learnJobs').withIndex('by_userId_and_status_and_leaseExpiresAt', q => q.eq('userId', args.tokenIdentifier).eq('status', 'leased').gt('leaseExpiresAt', now)).take(ADAPTIVE_V2_PILOT_MANIFEST.limits.maxConcurrentPerLearner + 1),
        ])
        if (runningJobs.length + leasedJobs.length >= ADAPTIVE_V2_PILOT_MANIFEST.limits.maxConcurrentPerLearner) return { kind: 'blocked' as const, code: 'adaptive_concurrency_cap', message: 'Adaptive scoring is at capacity.', retryable: true }
      }
      const leaseToken = crypto.randomUUID()
      const certifiedR5 = resolveCertifiedOpenWeightR5Pair()
      const retryScoringProviderModel = certifiedR5
        ? certifiedR5.primaryModel
        : resolveLearnBaselineMasteryScorerModel(scope.content.providerModel, undefined, scope.content.modelRoutingVersion)
      const shouldPatchRetryModel = certifiedR5 !== null
        || existing.scorerEpoch !== undefined
        || requiresApprovedBaselineMasteryScorer(scope.content.providerModel, undefined, scope.content.modelRoutingVersion)
        || existing.providerModel !== retryScoringProviderModel
      const retryR5Patch = certifiedR5
        ? {
            providerModel: certifiedR5.primaryModel,
            providerGuardModel: certifiedR5.guardModel,
            providerTieBreakerModel: certifiedR5.tieBreakerModel ?? undefined,
            scorerEpoch: certifiedR5.epoch,
            scorerVersion: certifiedR5.scorerVersion,
            modelRoutingVersion: LEARN_MODEL_ROUTING_VERSION,
          }
        : existing.scorerEpoch !== undefined
          ? {
              providerModel: retryScoringProviderModel,
              providerGuardModel: undefined,
              providerTieBreakerModel: undefined,
              scorerEpoch: undefined,
              scorerVersion: undefined,
              providerReservedCallCount: undefined,
            }
          : (shouldPatchRetryModel ? { providerModel: retryScoringProviderModel } : {})
      const clearStaleRetryResponseIds = existing.providerResponseId !== undefined
        || existing.guardResponseId !== undefined
        || existing.tieBreakerResponseId !== undefined
        ? {
            ...(existing.providerResponseId !== undefined ? { providerResponseId: undefined } : {}),
            ...(existing.guardResponseId !== undefined ? { guardResponseId: undefined } : {}),
            ...(existing.tieBreakerResponseId !== undefined ? { tieBreakerResponseId: undefined } : {}),
          }
        : {}
      const retryScoringPublicSourceAuditStatus =
        existing.publicSourceAuditStatus !== 'web_tracked'
        && (hasStoredDownstreamLessonProvenance(scope.content) || ((HAS_PHASE_G_CAPABILITIES || isVoidDownstreamAuditPending(scope.voidRow)) && scope.blueprint.sourcePolicy !== 'folder_only'))
          ? ('web_tracked' as const)
          : existing.publicSourceAuditStatus === undefined && HAS_PHASE_G_CAPABILITIES
            ? ('not_web' as const)
            : undefined
      await ctx.db.patch(existing._id, { ...await masteryScoringLedger(args, args.adaptiveAdmission), requestFingerprint: fingerprints.digest, ...retryR5Patch, ...clearStaleRetryResponseIds, ...(retryScoringPublicSourceAuditStatus ? { publicSourceAuditStatus: retryScoringPublicSourceAuditStatus } : {}), status: 'leased', leaseToken, leaseExpiresAt: now + SCORING_LEASE_MS, checkpoint: 'reserved', terminalReason: undefined, revision: existing.revision + 1, updatedAt: now })
      if (adaptiveActivity) {
        await ctx.db.patch(adaptiveActivity._id, { status: 'scoring', scoringJobId: existing._id, submittedResponse: args.response, reconciliationReason: undefined, recoveryFeedback: undefined, updatedAt: now })
        await emitAdaptiveMeaningfulResponse(ctx, { userId: args.tokenIdentifier, threadId: args.adaptiveAdmission!.threadId, activity: adaptiveActivity, jobId: existing._id, occurredAt: now })
      }
      const pinJobForInput = certifiedR5 !== null
        || isLearnOpenWeightRoutingEnabled()
        || requiresApprovedBaselineMasteryScorer(scope.content.providerModel, undefined, scope.content.modelRoutingVersion)
      return { kind: 'acquired' as const, jobId: existing._id, leaseToken, ...(pinJobForInput ? { pinJobForInput: true as const } : {}) }
    }
    const resolved = await readReservationScope()
    if (resolved.kind === 'stored_today') return resolved
    const { scope } = resolved
    if (scope.session.status !== 'in_progress' || scope.session.revision !== args.expectedSessionRevision || scope.content.revision !== args.expectedContentRevision || scope.planRecordRevision !== args.expectedPlanRecordRevision || scope.blueprint.recordRevision !== args.expectedBlueprintRecordRevision) throw new Error('Started session revision conflict')
    if (
      isContentPublicSourceAuthorityRequired(scope.content, scope.blueprint, scope.voidRow)
      && !(await verifySessionContentPublicSourcesLive(ctx, args.tokenIdentifier, scope.content, scope.voidRow._id, {
        blueprint: scope.blueprint,
        learningVoid: scope.voidRow,
      })).ok
    ) {
      throw new Error('Started session evidence is unavailable')
    }
    if (args.adaptiveAdmission) {
      const authority = await adaptiveScoringAuthority(ctx, args.tokenIdentifier, scope, args.adaptiveAdmission, args)
      if (!authority.allowed) return { kind: authority.kind, code: authority.code, message: authority.kind === 'denied' ? 'Adaptive scoring is unavailable.' : 'Adaptive pilot dispatch is not approved.', retryable: false }
      adaptiveActivity = authority.activity
      if (adaptiveActivity?.status !== 'submitted' || adaptiveActivity.scoringJobId || adaptiveActivity.masteryAttemptId) return { kind: 'denied' as const, code: 'adaptive_activity_authority_unavailable' as const, message: 'Adaptive scoring is unavailable.', retryable: false }
      const [runningJobs, leasedJobs] = await Promise.all([
        ctx.db.query('learnJobs').withIndex('by_userId_and_status_and_leaseExpiresAt', q => q.eq('userId', args.tokenIdentifier).eq('status', 'running').gt('leaseExpiresAt', now)).take(ADAPTIVE_V2_PILOT_MANIFEST.limits.maxConcurrentPerLearner + 1),
        ctx.db.query('learnJobs').withIndex('by_userId_and_status_and_leaseExpiresAt', q => q.eq('userId', args.tokenIdentifier).eq('status', 'leased').gt('leaseExpiresAt', now)).take(ADAPTIVE_V2_PILOT_MANIFEST.limits.maxConcurrentPerLearner + 1),
      ])
      if (runningJobs.length + leasedJobs.length >= ADAPTIVE_V2_PILOT_MANIFEST.limits.maxConcurrentPerLearner) return { kind: 'blocked' as const, code: 'adaptive_concurrency_cap', message: 'Adaptive scoring is at capacity.', retryable: true }
    }
    const leaseToken = crypto.randomUUID()
    const certifiedR5 = resolveCertifiedOpenWeightR5Pair()
    const scoringProviderModel = certifiedR5
      ? certifiedR5.primaryModel
      : resolveLearnBaselineMasteryScorerModel(scope.content.providerModel, undefined, scope.content.modelRoutingVersion)
    const r5JobFields = certifiedR5
      ? {
          providerGuardModel: certifiedR5.guardModel,
          ...(certifiedR5.tieBreakerModel ? { providerTieBreakerModel: certifiedR5.tieBreakerModel } : {}),
          scorerEpoch: certifiedR5.epoch,
          scorerVersion: certifiedR5.scorerVersion,
          modelRoutingVersion: LEARN_MODEL_ROUTING_VERSION,
        }
      : {}
    const scoringPublicSourceAuditStatus =
      hasStoredDownstreamLessonProvenance(scope.content)
      || ((HAS_PHASE_G_CAPABILITIES || isVoidDownstreamAuditPending(scope.voidRow)) && scope.blueprint.sourcePolicy !== 'folder_only')
        ? ('web_tracked' as const)
        : HAS_PHASE_G_CAPABILITIES
          ? ('not_web' as const)
          : undefined
    const jobId = await ctx.db.insert('learnJobs', { userId: args.tokenIdentifier, learningVoidId: scope.voidRow._id, blueprintRevisionId: scope.blueprint._id, studyPlanRevisionId: scope.plan._id, studySessionId: scope.session._id, ...(adaptiveActivity && args.adaptiveAdmission ? { adaptiveThreadId: args.adaptiveAdmission.threadId, adaptiveActivityId: adaptiveActivity._id } : {}), type: SCORING_JOB_TYPE, status: 'leased', revision: 1, idempotencyKey: args.idempotencyKey, requestFingerprint: fingerprints.digest, ...await masteryScoringLedger(args, args.adaptiveAdmission), expectedBlueprintRecordRevision: args.expectedBlueprintRecordRevision, expectedSessionRevision: args.expectedSessionRevision, attempts: 0, ...(scoringPublicSourceAuditStatus ? { publicSourceAuditStatus: scoringPublicSourceAuditStatus } : {}), providerModel: scoringProviderModel, ...r5JobFields, leaseToken, leaseExpiresAt: now + SCORING_LEASE_MS, checkpoint: 'reserved', createdAt: now, updatedAt: now })
    if (adaptiveActivity) {
      await ctx.db.patch(adaptiveActivity._id, { status: 'scoring', scoringJobId: jobId, submittedResponse: args.response, updatedAt: now })
      await emitAdaptiveMeaningfulResponse(ctx, { userId: args.tokenIdentifier, threadId: args.adaptiveAdmission!.threadId, activity: adaptiveActivity, jobId, occurredAt: now })
    }
    const pinJobForInput = certifiedR5 !== null
      || isLearnOpenWeightRoutingEnabled()
      || requiresApprovedBaselineMasteryScorer(scope.content.providerModel, undefined, scope.content.modelRoutingVersion)
    return { kind: 'acquired' as const, jobId, leaseToken, ...(pinJobForInput ? { pinJobForInput: true as const } : {}) }
  },
})

export const markMasteryScoringDispatched = internalMutation({
  args: { tokenIdentifier: v.string(), jobId: v.id('learnJobs'), leaseToken: v.string(), adaptiveAdmission: v.optional(v.object({ threadId: v.id('learningThreads'), activityId: v.string(), manifestVersion: v.string() })) },
  handler: async (ctx, args) => {
    const job = await ctx.db.get(args.jobId)
    if (!job || job.userId !== args.tokenIdentifier || job.type !== SCORING_JOB_TYPE || !isLegacyTeachingAllowed([job.teachingExecutionRef]) || job.status !== 'leased' || job.leaseToken !== args.leaseToken || (job.leaseExpiresAt ?? 0) <= Date.now()) throw new Error('Mastery scoring lease unavailable')
    if (!job.studySessionId || !job.blueprintRevisionId) throw new Error('Mastery scoring authority is unavailable')
    const scope = await legacyScoringScope(ctx, args.tokenIdentifier, job.studySessionId)
    if (scope.blueprint._id !== job.blueprintRevisionId) throw new Error('Active Blueprint pointer is unavailable')
    if (
      (isContentPublicSourceAuthorityRequired(scope.content, scope.blueprint, scope.voidRow) || job.publicSourceAuditStatus === 'web_tracked')
      && !(await verifySessionContentPublicSourcesLive(ctx, args.tokenIdentifier, scope.content, scope.voidRow._id, {
        blueprint: scope.blueprint,
        learningVoid: scope.voidRow,
        forceCanonicalCheck: job.publicSourceAuditStatus === 'web_tracked',
      })).ok
    ) {
      if (args.adaptiveAdmission) {
        return { kind: 'denied' as const, code: 'adaptive_evidence_unavailable' as const, retryable: false }
      }
      throw new Error('Started session evidence is unavailable')
    }
    if (!job.providerRequestDigest || !job.providerRequestBytes || !job.providerRequestVersion || !job.providerPolicyVersion || !job.providerJobVersion
      || !job.providerPayloadPolicyVersion || !job.providerLogPolicyVersion || !job.providerRetentionPolicyVersion || !job.providerDeletionPolicyVersion
      || !job.providerTimeoutPolicyVersion || !job.providerQuotaPolicyVersion || !job.providerMaxRequestBytes || !job.providerMaxResponseBytes
      || !job.providerMaxOutputTokens || !job.providerTimeoutMs || !job.providerCostCeilingUsd) {
      if (args.adaptiveAdmission) return { kind: 'blocked' as const, code: 'adaptive_request_ledger_unavailable', retryable: false }
      throw new Error('Mastery scoring request ledger is unavailable')
    }
    if ((job.attempts ?? 0) >= ADAPTIVE_V2_PILOT_MANIFEST.limits.maxDispatchAttemptsPerJob) {
      if (args.adaptiveAdmission) return { kind: 'blocked' as const, code: 'adaptive_dispatch_attempt_cap', retryable: false }
      throw new Error('Mastery scoring dispatch attempt cap reached')
    }
    if (args.adaptiveAdmission) {
      const authority = await adaptiveScoringAuthority(ctx, args.tokenIdentifier, scope, args.adaptiveAdmission, undefined, job)
      if (!authority.allowed) return { kind: authority.kind, code: authority.code, retryable: false }
      if (job.adaptiveThreadId !== args.adaptiveAdmission.threadId || job.adaptiveActivityId !== authority.activity._id || authority.activity.scoringJobId !== job._id) return { kind: 'denied' as const, code: 'adaptive_activity_authority_unavailable' as const, retryable: false }
    }
    const callCount = r5JobCallCount(job)
    const now = Date.now()
    const windowStart = now - LEARN_V2_MASTERY_SCORING_ADMISSION.windowMs
    const recent = await ctx.db.query('learnMasteryScoringRateEvents')
      .withIndex('by_userId_and_createdAt', q => q.eq('userId', args.tokenIdentifier).gt('createdAt', windowStart))
      .take(LEARN_V2_MASTERY_SCORING_ADMISSION.maxProviderDispatches + 1)
    if (recent.length + callCount > LEARN_V2_MASTERY_SCORING_ADMISSION.maxProviderDispatches) {
      const retryAfter = Math.max(1, (recent[0]?.createdAt ?? now) + LEARN_V2_MASTERY_SCORING_ADMISSION.windowMs - now)
      if (args.adaptiveAdmission) return { kind: 'blocked' as const, code: 'adaptive_hourly_quota', retryable: true, retryAfterMs: retryAfter }
      throw new Error(`Mastery scoring quota reached; retry after ${Math.ceil(retryAfter / 1000)} seconds`)
    }
    if (args.adaptiveAdmission) {
      const daily = await ctx.db.query('learnMasteryScoringRateEvents')
        .withIndex('by_userId_and_createdAt', q => q.eq('userId', args.tokenIdentifier).gt('createdAt', now - ADAPTIVE_V2_PILOT_MANIFEST.limits.dailyQuotaWindowMs))
        .take(ADAPTIVE_V2_PILOT_MANIFEST.limits.maxProviderDispatchesPerDay + 1)
      if (daily.length + callCount > ADAPTIVE_V2_PILOT_MANIFEST.limits.maxProviderDispatchesPerDay) return { kind: 'blocked' as const, code: 'adaptive_daily_quota', retryable: true }
      const productAdmission = await admitAdaptiveProductDispatch(ctx, job, true)
      if (productAdmission.kind !== 'allowed') return productAdmission
    }
    for (let index = 0; index < callCount; index += 1) {
      await ctx.db.insert('learnMasteryScoringRateEvents', { userId: args.tokenIdentifier, jobId: job._id, createdAt: now, expiresAt: now + SCORING_RATE_EVENT_RETENTION_MS })
    }
    await ctx.db.patch(job._id, { status: 'running', checkpoint: 'provider_dispatched', attempts: (job.attempts ?? 0) + 1, revision: job.revision + 1, updatedAt: now })
    return args.adaptiveAdmission ? { kind: 'allowed' as const } : null
  },
})

export const authorizeMasteryScoringIo = internalMutation({
  args: {
    tokenIdentifier: v.string(), jobId: v.id('learnJobs'), leaseToken: v.string(),
    stage: v.union(v.literal('evidence_retrieval'), v.literal('provider_dispatch')),
    adaptiveAdmission: v.optional(v.object({ threadId: v.id('learningThreads'), activityId: v.string(), manifestVersion: v.string() })),
  },
  handler: async (ctx, args) => {
    const job = await ctx.db.get(args.jobId)
    if (!job || job.userId !== args.tokenIdentifier || job.type !== SCORING_JOB_TYPE || !isLegacyTeachingAllowed([job.teachingExecutionRef]) || job.status !== 'leased' || job.leaseToken !== args.leaseToken || (job.leaseExpiresAt ?? 0) <= Date.now()) throw new Error('Mastery scoring lease unavailable')
    const checkPublicSources = HAS_PHASE_G_CAPABILITIES || job.publicSourceAuditStatus === 'web_tracked'
    if (!args.adaptiveAdmission && !checkPublicSources) {
      return { kind: 'allowed' as const }
    }
    if (!job.studySessionId) {
      return {
        kind: 'denied' as const,
        code: args.adaptiveAdmission ? 'adaptive_activity_authority_unavailable' as const : 'evidence_unavailable' as const,
        retryable: false,
      }
    }
    if (args.adaptiveAdmission && job.providerPilotManifestVersion !== args.adaptiveAdmission.manifestVersion) {
      return { kind: 'denied' as const, code: 'adaptive_activity_authority_unavailable' as const, retryable: false }
    }
    const scope = await legacyScoringScope(ctx, args.tokenIdentifier, job.studySessionId)
    if (checkPublicSources) {
      if (job.blueprintRevisionId && scope.blueprint._id !== job.blueprintRevisionId) {
        return {
          kind: 'denied' as const,
          code: args.adaptiveAdmission ? 'adaptive_activity_authority_unavailable' as const : 'evidence_unavailable' as const,
          retryable: false,
        }
      }
      if (
        (isContentPublicSourceAuthorityRequired(scope.content, scope.blueprint, scope.voidRow) || job.publicSourceAuditStatus === 'web_tracked')
        && !(await verifySessionContentPublicSourcesLive(ctx, args.tokenIdentifier, scope.content, scope.voidRow._id, {
          blueprint: scope.blueprint,
          learningVoid: scope.voidRow,
          forceCanonicalCheck: job.publicSourceAuditStatus === 'web_tracked',
        })).ok
      ) {
        return {
          kind: 'denied' as const,
          code: args.adaptiveAdmission ? 'adaptive_evidence_unavailable' as const : 'evidence_unavailable' as const,
          retryable: false,
        }
      }
    }
    if (!args.adaptiveAdmission) return { kind: 'allowed' as const }
    const authority = await adaptiveScoringAuthority(ctx, args.tokenIdentifier, scope, args.adaptiveAdmission, undefined, job)
    if (!authority.allowed) return { kind: authority.kind, code: authority.code, retryable: false }
    if (job.adaptiveThreadId !== args.adaptiveAdmission.threadId || job.adaptiveActivityId !== authority.activity._id || authority.activity.scoringJobId !== job._id) return { kind: 'denied' as const, code: 'adaptive_activity_authority_unavailable', retryable: false }
    const productAdmission = await admitAdaptiveProductDispatch(ctx, job, false)
    if (productAdmission.kind !== 'allowed') return productAdmission
    await ctx.db.patch(job._id, { checkpoint: `authorized:${args.stage}`, revision: job.revision + 1, updatedAt: Date.now() })
    return { kind: 'allowed' as const }
  },
})

export const recordMasteryScoringPayload = internalMutation({
  args: { tokenIdentifier: v.string(), jobId: v.id('learnJobs'), leaseToken: v.string(), requestDigest: v.string(), requestBytes: v.number() },
  handler: async (ctx, args) => {
    const job = await ctx.db.get(args.jobId)
    if (!job || job.userId !== args.tokenIdentifier || job.type !== SCORING_JOB_TYPE || !isLegacyTeachingAllowed([job.teachingExecutionRef]) || job.status !== 'leased' || job.leaseToken !== args.leaseToken) throw new Error('Mastery scoring lease unavailable')
    if (!/^sha256:[a-f0-9]{64}$/.test(args.requestDigest) || !Number.isSafeInteger(args.requestBytes) || args.requestBytes < 1 || args.requestBytes > (job.providerMaxRequestBytes ?? 0)) throw new Error('Mastery scoring payload is invalid')
    await ctx.db.patch(job._id, { providerRequestDigest: args.requestDigest, providerRequestBytes: args.requestBytes, checkpoint: 'payload_recorded', revision: job.revision + 1, updatedAt: Date.now() })
    return { kind: 'recorded' as const }
  },
})

/**
 * A provider call is only safe to retry before dispatch. Once a job reached
 * running, a provider may have accepted it even if this worker lost the reply.
 */
export const recoverExpiredMasteryScoringJobs = internalMutation({
  args: {
    statusIndex: v.optional(v.number()),
    cursor: v.optional(v.string()),
    passes: v.optional(v.number()),
    order: v.optional(v.union(v.literal('asc'), v.literal('desc'))),
  },
  handler: async (ctx, args) => {
    const now = Date.now()
    let recovered = 0
    let blocked = 0
    if (!HAS_APPROVED_LEARN_TEACHING_EPOCHS) {
      for (const status of ['leased', 'running'] as const) {
        const remaining = SCORING_RECOVERY_BATCH - recovered - blocked
        if (remaining <= 0) break
        const jobs = await ctx.db.query('learnJobs')
          .withIndex('by_type_and_status_and_leaseExpiresAt', q => q.eq('type', SCORING_JOB_TYPE).eq('status', status).lte('leaseExpiresAt', now))
          .take(remaining)
        for (const job of jobs) {
          if (!isLegacyTeachingAllowed([job.teachingExecutionRef])) continue
          if (hasStoredPilotScope(job) && await isRetiringPilot(ctx, { learningVoidId: job.learningVoidId }, job.userId)) continue
          if (status === 'running') {
            blocked += 1
            await blockAmbiguousMasteryJob(ctx, job, now)
          }
          else {
            recovered += 1
            await ctx.db.patch(job._id, { status: 'queued', leaseToken: undefined, leaseExpiresAt: undefined, checkpoint: undefined, terminalReason: 'provider_not_dispatched', revision: job.revision + 1, updatedAt: now })
          }
        }
        if (recovered + blocked >= SCORING_RECOVERY_BATCH) break
      }
      if (recovered + blocked >= SCORING_RECOVERY_BATCH) await ctx.scheduler.runAfter(0, internal.learnV2Mastery.recoverExpiredMasteryScoringJobs, {})
      return { recovered, blocked }
    }
    const MAX_RECOVERY_PASSES_PER_BUCKET = 16
    const scanTargets = [
      { type: SCORING_JOB_TYPE, status: 'leased' as const, legacy: true },
      { type: SCORING_JOB_TYPE, status: 'running' as const, legacy: true },
      { type: 'sealed_response_scoring' as const, status: 'leased' as const, legacy: false },
      { type: 'sealed_response_scoring' as const, status: 'running' as const, legacy: false },
      { type: 'calibration_scoring' as const, status: 'leased' as const, legacy: false },
      { type: 'calibration_scoring' as const, status: 'running' as const, legacy: false },
    ] as const
    let activeIndex: number
    let order: 'asc' | 'desc'
    let passes: number
    if (args.statusIndex === undefined) {
      const nonEmpty: number[] = []
      for (let idx = 0; idx < scanTargets.length; idx++) {
        const probe = scanTargets[idx]!
        const first = await ctx.db.query('learnJobs')
          .withIndex('by_type_and_status_and_leaseExpiresAt', q => q.eq('type', probe.type).eq('status', probe.status).lte('leaseExpiresAt', now))
          .first()
        if (first) nonEmpty.push(idx)
      }
      if (nonEmpty.length === 0) return { recovered, blocked }
      activeIndex = nonEmpty[0]!
      order = 'desc'
      passes = 0
      for (const idx of nonEmpty.slice(1)) {
        await ctx.scheduler.runAfter(0, internal.learnV2Mastery.recoverExpiredMasteryScoringJobs, {
          statusIndex: idx,
          passes: 0,
          order: 'desc',
        })
      }
    } else {
      if (args.statusIndex < 0 || args.statusIndex >= scanTargets.length) return { recovered, blocked }
      activeIndex = args.statusIndex
      order = args.order ?? 'desc'
      passes = args.passes ?? 0
    }
    const target = scanTargets[activeIndex]!
    const page = await ctx.db.query('learnJobs')
      .withIndex('by_type_and_status_and_leaseExpiresAt', q => q.eq('type', target.type).eq('status', target.status).lte('leaseExpiresAt', now))
      .order(order)
      .paginate({ cursor: args.cursor ?? null, numItems: SCORING_RECOVERY_BATCH })
    for (const job of page.page) {
      const preloadedSession = job.studySessionId ? await getLearnSession(ctx, job.studySessionId) : undefined
      const preloadedOpportunity = job.assessmentOpportunityId ? await ctx.db.get(job.assessmentOpportunityId) : undefined
      if (!isLegacyTeachingAllowed([job.teachingExecutionRef, preloadedSession?.teachingExecutionRef, preloadedOpportunity?.teachingExecutionRef])) {
        await ctx.scheduler.runAfter(0, internal.learnV2Teaching.recoverTreatmentMasteryScoringJob, {
          userId: job.userId,
          jobId: job._id,
        })
        continue
      }
      if (!target.legacy) continue
      if (hasStoredPilotScope(job) && await isRetiringPilot(ctx, { learningVoidId: job.learningVoidId }, job.userId)) continue
      if (target.status === 'running') {
        blocked += 1
        await blockAmbiguousMasteryJob(ctx, job, now)
      }
      else {
        recovered += 1
        await ctx.db.patch(job._id, { status: 'queued', leaseToken: undefined, leaseExpiresAt: undefined, checkpoint: undefined, terminalReason: 'provider_not_dispatched', revision: job.revision + 1, updatedAt: now })
      }
    }
    if (!page.isDone) {
      if (passes < MAX_RECOVERY_PASSES_PER_BUCKET) {
        await ctx.scheduler.runAfter(0, internal.learnV2Mastery.recoverExpiredMasteryScoringJobs, {
          statusIndex: activeIndex,
          cursor: page.continueCursor,
          passes: passes + 1,
          order,
        })
      } else if (order === 'desc') {
        await ctx.scheduler.runAfter(0, internal.learnV2Mastery.recoverExpiredMasteryScoringJobs, {
          statusIndex: activeIndex,
          passes: 0,
          order: 'asc',
        })
      }
    }
    return { recovered, blocked }
  },
})

export const cleanupExpiredMasteryScoringRateEvents = internalMutation({
  args: {},
  handler: async (ctx) => {
    const rows = await ctx.db.query('learnMasteryScoringRateEvents')
      .withIndex('by_expiresAt', q => q.lte('expiresAt', Date.now()))
      .take(RATE_EVENT_CLEANUP_BATCH)
    for (const row of rows) await ctx.db.delete(row._id)
    const productRows = await ctx.db.query('learnAdaptiveProviderBudgets')
      .withIndex('by_expiresAt', q => q.gt('expiresAt', 0).lte('expiresAt', Date.now()))
      .take(RATE_EVENT_CLEANUP_BATCH)
    for (const row of productRows) await ctx.db.delete(row._id)
    if (productRows.length >= RATE_EVENT_CLEANUP_BATCH) await ctx.scheduler.runAfter(0, internal.learnV2Mastery.cleanupExpiredMasteryScoringRateEvents, {})
    if (rows.length >= RATE_EVENT_CLEANUP_BATCH) await ctx.scheduler.runAfter(0, internal.learnV2Mastery.cleanupExpiredMasteryScoringRateEvents, {})
    return { deleted: rows.length }
  },
})

export const finishMasteryScoringFailure = internalMutation({
  args: {
    tokenIdentifier: v.string(),
    jobId: v.id('learnJobs'),
    leaseToken: v.string(),
    outcome: v.union(
      v.literal('not_dispatched'),
      v.literal('definitive_failure'),
      v.literal('ambiguous'),
      v.literal('tie_break_required'),
      v.literal('invalid_verdict'),
    ),
    providerResponseId: v.optional(v.string()),
    guardResponseId: v.optional(v.string()),
    tieBreakerResponseId: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const job = await ctx.db.get(args.jobId)
    if (!job || job.userId !== args.tokenIdentifier || job.type !== SCORING_JOB_TYPE || !isLegacyTeachingAllowed([job.teachingExecutionRef]) || job.leaseToken !== args.leaseToken || (job.status !== 'leased' && job.status !== 'running')) return
    if (args.outcome === 'ambiguous') {
      await blockAmbiguousMasteryJob(ctx, job, Date.now())
      return
    }
    const now = Date.now()
    const terminalReason = args.outcome === 'tie_break_required'
      ? 'r5_cascade_tie_break_required'
      : args.outcome === 'invalid_verdict'
        ? 'r5_cascade_invalid_verdict'
        : args.outcome === 'definitive_failure'
          ? 'provider_definitive_failure'
          : 'provider_not_dispatched'
    const providerStage = args.outcome === 'not_dispatched' ? 'reservation' : 'outcome'
    await settleAdaptiveProductReservation(ctx, job, false, now)
    await ctx.db.patch(job._id, {
      status: 'queued',
      leaseToken: undefined,
      leaseExpiresAt: undefined,
      checkpoint: undefined,
      terminalReason,
      ...(args.providerResponseId ? { providerResponseId: args.providerResponseId } : {}),
      ...(args.guardResponseId ? { guardResponseId: args.guardResponseId } : {}),
      ...(args.tieBreakerResponseId ? { tieBreakerResponseId: args.tieBreakerResponseId } : {}),
      revision: job.revision + 1,
      updatedAt: now,
    })
    if (job.adaptiveActivityId && job.adaptiveThreadId) {
      const [activity, thread] = await Promise.all([ctx.db.get(job.adaptiveActivityId), ctx.db.get(job.adaptiveThreadId)])
      if (activity && thread && activity.userId === job.userId && activity.threadId === thread._id && thread.userId === job.userId
        && (!HAS_APPROVED_LEARN_TEACHING_EPOCHS
          || (sameStoredTeachingRef(job.teachingExecutionRef, activity.teachingExecutionRef)
            && sameStoredTeachingRef(job.teachingExecutionRef, thread.teachingExecutionRef)))) await writeLearnActivityEvent(ctx, {
        userId: job.userId,
        threadId: thread._id,
        activityId: activity._id,
        eventType: 'provider_failure',
        eventVersion: 'provider_failure.v1',
        sourceVersion: ADAPTIVE_V2_PILOT_MANIFEST.requestVersion,
        contractVersion: activity.contractVersion,
        semanticKey: `job:${String(job._id)}:provider_failure:${job.revision + 1}`,
        occurredAt: now,
        reasonCode: terminalReason,
        outcomeCode: 'queued',
        metadata: { providerStage },
      })
    }
  },
})

function evaluateSessionVerdict(
  rubric: Parameters<typeof toEssentialCriteriaSpecs>[0] & { version: string },
  verdict: Infer<typeof scorerVerdictValidator>,
  scorePercent: number,
) {
  const isR5Verdict = verdict.scorerVersion === OPEN_WEIGHT_R5_SCORER_VERSION
  if (!isR5Verdict) {
    return { allEssentialCriteriaMet: undefined, effectiveScorePercent: scorePercent }
  }
  const evaluation = evaluateEssentialMasteryPass(toEssentialCriteriaSpecs(rubric), verdict.criterionResults, LEARN_V2_MASTERY_THRESHOLD)
  if (
    (verdict.allEssentialCriteriaMet !== undefined && verdict.allEssentialCriteriaMet !== evaluation.allEssentialCriteriaMet)
    || (verdict.passed !== undefined && verdict.passed !== evaluation.passed)
  ) throw new Error('Server scorer verdict is invalid')
  return {
    allEssentialCriteriaMet: evaluation.allEssentialCriteriaMet,
    effectiveScorePercent: evaluation.passed ? scorePercent : Math.min(scorePercent, LEARN_V2_MASTERY_THRESHOLD - 1),
  }
}

export const getMasteryScoringInput = internalQuery({
  args: {
    tokenIdentifier: v.string(), studySessionId: v.id('studySessions'), expectedSessionRevision: v.number(), expectedContentRevision: v.number(), expectedPlanRecordRevision: v.number(), expectedBlueprintRecordRevision: v.number(),
    response: v.string(), confidence: v.number(), idempotencyKey: v.string(),
    scoringJobId: v.optional(v.id('learnJobs')),
  },
  handler: async (ctx, args) => {
    if (!(await hasLearnV2Access(ctx, args.tokenIdentifier))) throw new Error('Learn V2 access denied')
    validateAttemptRequest(args)
    if (LEARN_MEASUREMENT_CAPABILITIES.responses || LEARN_MEASUREMENT_CAPABILITIES.scoring) {
      const boundOpportunity = await ctx.db.query('learnAssessmentOpportunities').withIndex('by_userId_and_contextPins_studySessionId', q => q.eq('userId', args.tokenIdentifier).eq('contextPins.studySessionId', args.studySessionId)).first()
      if (boundOpportunity) {
        if (!isLegacyTeachingAllowed([boundOpportunity.teachingExecutionRef])) throw new Error('Study session not found')
        throw new Error('Saved submission and verified execution receipt required')
      }
    }
    const fingerprints = await requestFingerprints(args)
    const prior = await ctx.db.query('masteryAttempts').withIndex('by_userId_and_idempotencyKey', q => q.eq('userId', args.tokenIdentifier).eq('idempotencyKey', args.idempotencyKey)).unique()
    if (prior) {
      if (!isLegacyTeachingAllowed([prior.teachingExecutionRef])) throw new Error('Study session not found')
      if (!await fingerprintMatches(prior.requestFingerprint, fingerprints)) throw new Error('Idempotency key was already used for a different request')
      const record = prior.blueprintRevisionId ? (await getScopedMasteryRecord(ctx, args.tokenIdentifier, prior.blueprintRevisionId, prior.objectiveId)).record : null
      return { kind: 'replay' as const, attemptId: prior._id, scorePercent: prior.serverScorePercent, state: prior.result, nextReviewAt: record?.lastAttemptId === prior._id ? record.nextReviewAt ?? null : null, feedback: feedback(prior) }
    }
    const scope = await legacyScoringScope(ctx, args.tokenIdentifier, args.studySessionId)
    if (scope.session.status !== 'in_progress' || scope.session.revision !== args.expectedSessionRevision || scope.content.revision !== args.expectedContentRevision || scope.planRecordRevision !== args.expectedPlanRecordRevision || scope.blueprint.recordRevision !== args.expectedBlueprintRecordRevision) throw new Error('Started session revision conflict')
    const rubric = legacyRubric(scope.content.assessmentRubricSnapshot)
    if (canonicalJson(rubric) !== canonicalJson(scope.objective.assessmentContract)) throw new Error('Started session rubric is unavailable')
    const blocks = await ctx.db.query('sessionContentBlocks').withIndex('by_userId_and_sessionContentId_and_order', q => q.eq('userId', args.tokenIdentifier).eq('sessionContentId', scope.content._id)).take(16)
    const challenges = blocks.filter(block => block.kind === 'independent_application' && block.content?.trim())
    if (challenges.length !== 1) throw new Error('Independent application is unavailable')
    const evidence = await exactContentEvidence(ctx, args.tokenIdentifier, scope.content, scope.voidRow._id, scope.blueprint, scope.voidRow)
    const certifiedR5 = resolveCertifiedOpenWeightR5Pair()
    const openWeightR5Mode = certifiedR5 !== null
    const requireApprovedBaseline = !openWeightR5Mode
      && requiresApprovedBaselineMasteryScorer(scope.content.providerModel, undefined, scope.content.modelRoutingVersion)
    const scoringJob = args.scoringJobId ? await ctx.db.get(args.scoringJobId) : null
    const ownedScoringJob = scoringJob
      && scoringJob.userId === args.tokenIdentifier
      && scoringJob.type === SCORING_JOB_TYPE
      && scoringJob.studySessionId === args.studySessionId
      ? scoringJob
      : null
    let scorerModel: string | undefined
    let openWeightR5Pair: { epoch: string, scorerVersion: string, primaryModel: string, guardModel: string, tieBreakerModel?: string } | undefined
    if (openWeightR5Mode) {
      if (ownedScoringJob) {
        if (
          ownedScoringJob.scorerEpoch !== OPEN_WEIGHT_R5_SCORER_EPOCH
          || ownedScoringJob.providerModel !== certifiedR5.primaryModel
          || ownedScoringJob.providerGuardModel !== certifiedR5.guardModel
          || (ownedScoringJob.providerTieBreakerModel ?? null) !== certifiedR5.tieBreakerModel
        ) {
          throw new Error('Mastery scorer is unavailable')
        }
      }
      scorerModel = certifiedR5.primaryModel
      openWeightR5Pair = {
        epoch: certifiedR5.epoch,
        scorerVersion: certifiedR5.scorerVersion,
        primaryModel: certifiedR5.primaryModel,
        guardModel: certifiedR5.guardModel,
        ...(certifiedR5.tieBreakerModel ? { tieBreakerModel: certifiedR5.tieBreakerModel } : {}),
      }
    }
    else {
      if (ownedScoringJob?.scorerEpoch === OPEN_WEIGHT_R5_SCORER_EPOCH) {
        throw new Error('Mastery scorer is unavailable')
      }
      const pinnedJobModel = ownedScoringJob?.providerModel?.trim() || undefined
      scorerModel = pinnedJobModel
        ?? resolveLearnBaselineMasteryScorerModel(scope.content.providerModel, undefined, scope.content.modelRoutingVersion)
      if (requireApprovedBaseline && (!scorerModel || !isApprovedBaselineMasteryScorerModel(scorerModel))) {
        scorerModel = undefined
      }
    }
    if (!scorerModel?.trim()) throw new Error('Mastery scorer is unavailable')
    return {
      kind: 'score' as const,
      model: scorerModel,
      ...(openWeightR5Mode ? { openWeightR5Mode: true as const, openWeightR5Pair } : {}),
      ...(requireApprovedBaseline ? { requireApprovedBaseline: true as const } : {}),
      rubric,
      challenge: challenges[0]!.content!,
      evidence: evidence.items,
      sourceSnapshotIds: evidence.sourceSnapshotIds,
      contentRevisionPins: evidence.contentRevisionPins,
      verifierVersions: evidence.verifierVersions,
    }
  },
})

type ProviderAdmissionMetadata = { version: 'adaptive-v2-provider-admission.v1', stage: 'reservation' | 'provider_dispatch', productPolicyVersion: typeof PRODUCT_POLICY_VERSION, rollbackPolicyVersion: typeof ROLLBACK_POLICY_VERSION, retryAfterMs?: number }
function providerAdmissionMetadata(stage: ProviderAdmissionMetadata['stage'], retryAfterMs?: number): ProviderAdmissionMetadata {
  return { version: 'adaptive-v2-provider-admission.v1', stage, productPolicyVersion: PRODUCT_POLICY_VERSION, rollbackPolicyVersion: ROLLBACK_POLICY_VERSION,
    ...(retryAfterMs !== undefined && Number.isSafeInteger(retryAfterMs) && retryAfterMs > 0 && retryAfterMs <= 86_400_000 ? { retryAfterMs } : {}) }
}
export type MasteryAttemptActionResult = { status: 'completed', attemptId: Id<'masteryAttempts'>, scorePercent?: number, state?: string, nextReviewAt?: number | null, feedback?: ControlledFeedbackProjection, replayed: boolean }
  | { status: 'in_progress', replayed: false }
  | { status: 'denied' | 'blocked' | 'invalid', code: string, message: string, retryable: boolean, admission?: ProviderAdmissionMetadata }

const controlledFeedbackValidator = v.object({
  templateVersion: v.literal(ADAPTIVE_FEEDBACK_TEMPLATE_VERSION), taxonomyVersion: v.literal(ADAPTIVE_MISCONCEPTION_TAXONOMY_VERSION),
  criterionResults: v.array(v.object({ key: v.string(), label: v.string(), awarded: v.boolean(),
    template: v.union(v.literal('criterion_met'), v.literal('criterion_not_met')), message: v.string() })),
  misconceptionTags: v.array(v.union(...ADAPTIVE_MISCONCEPTION_TAGS.map(tag => v.literal(tag)))),
  misconceptionFeedback: v.array(v.object({ tag: v.union(...ADAPTIVE_MISCONCEPTION_TAGS.map(tag => v.literal(tag))),
    template: v.union(v.literal('evidence_insufficient'), v.literal('response_incomplete')), message: v.string() })),
})
export const masteryAttemptReturnValidator = v.union(
  v.object({ status: v.literal('completed'), attemptId: v.id('masteryAttempts'), scorePercent: v.optional(v.number()), state: v.optional(v.string()),
    nextReviewAt: v.optional(v.union(v.number(), v.null())), feedback: v.optional(controlledFeedbackValidator), replayed: v.boolean() }),
  v.object({ status: v.literal('in_progress'), replayed: v.literal(false) }),
  v.object({ status: v.union(v.literal('denied'), v.literal('blocked'), v.literal('invalid')), code: v.string(), message: v.string(), retryable: v.boolean(),
    admission: v.optional(v.object({ version: v.literal('adaptive-v2-provider-admission.v1'), stage: v.union(v.literal('reservation'), v.literal('provider_dispatch')),
      productPolicyVersion: v.literal(PRODUCT_POLICY_VERSION), rollbackPolicyVersion: v.literal(ROLLBACK_POLICY_VERSION), retryAfterMs: v.optional(v.number()) })) }),
)

function isConvexMutationErrorMessage(error: unknown, expectedMessage: string): boolean {
  if (!(error instanceof Error)) return false
  if (error.message === expectedMessage) return true
  const marker = `Uncaught Error: ${expectedMessage}`
  const index = error.message.indexOf(marker)
  if (index === -1) return false
  const after = error.message[index + marker.length]
  return after === undefined || after === '\n' || after === '\r'
}

/** One orchestration helper owns reservation, evidence loading, provider I/O, and commit for both public wrappers. */
export async function submitMasteryAttemptForOwner(
  ctx: ActionCtx,
  tokenIdentifier: string,
  args: MasteryAttemptRequest,
  { adaptiveAdmission, assessmentOpportunityId }: {
    adaptiveAdmission?: AdaptiveAdmissionContext, assessmentOpportunityId?: Id<'learnAssessmentOpportunities'>
  } = {},
): Promise<MasteryAttemptActionResult> {
    const submission = { tokenIdentifier, ...args, ...(adaptiveAdmission ? { adaptiveAdmission } : {}) }
    const reservation = assessmentOpportunityId
      ? { kind: 'sealed' as const, receipt: await ctx.runMutation(internal.learnV2Mastery.acceptStoredTodayMasterySubmission,
        { ...submission, assessmentOpportunityId }) }
      : adaptiveAdmission && LEARN_MEASUREMENT_CAPABILITIES.responses
        ? await ctx.runMutation(internal.learnV2Mastery.beginMasteryScoring, submission)
        : LEARN_MEASUREMENT_CAPABILITIES.scoring
          ? await (async () => {
              try {
                return { kind: 'sealed' as const, receipt: await ctx.runMutation(internal.learnV2Mastery.acceptCompatibilityMasterySubmission, submission) }
              }
              catch (error) {
                if (!isConvexMutationErrorMessage(error, 'Learn assessment opportunity unavailable')) throw error
                return await ctx.runMutation(internal.learnV2Mastery.beginMasteryScoring, submission)
              }
            })()
          : await ctx.runMutation(internal.learnV2Mastery.beginMasteryScoring, submission)
    if (reservation.kind === 'sealed' || reservation.kind === 'stored_today') {
      const accepted = reservation.receipt
      if (accepted?.kind === 'retryable') return { status: 'blocked', code: accepted.reasonCode, message: 'The response could not be accepted.', retryable: true }
      if (accepted?.kind !== 'accepted') return { status: 'invalid', code: accepted?.reasonCode ?? 'unavailable', message: 'The response could not be accepted.', retryable: false }
      const result = await scoreMasterySubmissionForOwner(ctx, tokenIdentifier, { version: LEARN_V2_PUBLIC_API_VERSION, submissionId: accepted.submissionId,
        idempotencyKey: (await privacyDigest(args.idempotencyKey)).slice(7) })
      if (result.status !== 'scored') return { status: 'blocked', code: result.status, message: 'Scoring is pending.', retryable: result.status === 'retryable_failure' }
      const outcome = await ctx.runQuery(internal.learnV2Mastery.getSealedMasteryAttemptOutcome, { tokenIdentifier, attemptId: result.result.attemptId })
      return { status: 'completed', ...outcome, scorePercent: result.result.scorePercent, replayed: accepted.replayed ?? false }
    }
    if (reservation.kind === 'denied' || reservation.kind === 'blocked') return { status: reservation.kind, code: reservation.code, message: reservation.message, retryable: reservation.retryable,
      ...(adaptiveAdmission && reservation.code !== 'adaptive_gate_unavailable' ? { admission: providerAdmissionMetadata('reservation') } : {}) }
    if (reservation.kind === 'replay') return { status: 'completed', attemptId: reservation.attemptId, scorePercent: reservation.scorePercent, state: reservation.state, nextReviewAt: reservation.nextReviewAt, feedback: reservation.feedback, replayed: true }
    if (reservation.kind === 'pending') {
      return { status: 'in_progress', replayed: false }
    }
    if (reservation.kind !== 'acquired') throw new Error('Mastery scoring reservation is unavailable')
    const jobId = reservation.jobId
    const leaseToken = reservation.leaseToken
    if (!jobId || !leaseToken) throw new Error('Mastery scoring reservation is unavailable')
    const pinScoringJobId = ('pinJobForInput' in reservation && reservation.pinJobForInput === true)
      || isLearnOpenWeightRoutingEnabled()
      || isOpenWeightR5ScorerEnabled()
    const loadInput = () => ctx.runQuery(internal.learnV2Mastery.getMasteryScoringInput, {
      tokenIdentifier,
      ...args,
      ...(pinScoringJobId ? { scoringJobId: jobId } : {}),
    })
    let input: Awaited<ReturnType<typeof loadInput>>
    try { input = await loadInput() }
    catch (error) {
      await ctx.runMutation(internal.learnV2Mastery.finishMasteryScoringFailure, { tokenIdentifier, jobId, leaseToken, outcome: 'not_dispatched' })
      throw error
    }
    if (input.kind === 'replay') return { status: 'completed', attemptId: input.attemptId, scorePercent: input.scorePercent, state: input.state, nextReviewAt: input.nextReviewAt, feedback: input.feedback, replayed: true }
    if (!pinScoringJobId && (input.openWeightR5Mode === true || input.requireApprovedBaseline === true)) {
      await ctx.runMutation(internal.learnV2Mastery.finishMasteryScoringFailure, { tokenIdentifier, jobId, leaseToken, outcome: 'not_dispatched' })
      throw new Error('Mastery scorer is unavailable')
    }
    let scoringEvidence = input.evidence
    const folderSources = scoringEvidence.flatMap(item => item.folderEvidence ? [{ alias: item.alias, ...item.folderEvidence }] : [])
    if (folderSources.length > 0) {
      if (adaptiveAdmission) {
        await ctx.runMutation(internal.learnV2Mastery.finishMasteryScoringFailure, { tokenIdentifier, jobId, leaseToken, outcome: 'not_dispatched' })
        return { status: 'blocked', code: 'adaptive_private_retrieval_not_approved', message: 'This activity needs protected retrieval that is not approved for the pilot.', retryable: false }
      }
      const io = await ctx.runMutation(internal.learnV2Mastery.authorizeMasteryScoringIo, { tokenIdentifier, jobId, leaseToken, stage: 'evidence_retrieval' })
      if (io.kind !== 'allowed') return { status: io.kind, code: io.code, message: 'Scoring is unavailable.', retryable: io.retryable }
      try {
        const retrieved = await retrieveLearnV2FolderEvidence({ query: input.challenge, userId: tokenIdentifier, sources: folderSources })
        scoringEvidence = scoringEvidence.map(item => item.excerpt?.trim() ? item : { ...item, excerpt: retrieved.get(item.alias) })
      }
      catch (error) {
if (LEARN_MEASUREMENT_CAPABILITIES.responses && !(error instanceof LearnFolderEvidenceError)) throw error

        await ctx.runMutation(internal.learnV2Mastery.finishMasteryScoringFailure, { tokenIdentifier, jobId, leaseToken, outcome: 'not_dispatched' })
        throw new Error('Started session evidence is unavailable', { cause: error })
      }
    }
    if (scoringEvidence.some(item => !item.excerpt?.trim())) {
      await ctx.runMutation(internal.learnV2Mastery.finishMasteryScoringFailure, { tokenIdentifier, jobId, leaseToken, outcome: 'not_dispatched' })
      throw new Error('Started session evidence is unavailable')
    }
    const payloadDecision = validateAdaptiveProviderPayload({
      learnerResponse: args.response,
      challenge: input.challenge,
      evidence: scoringEvidence.map(item => `${item.alias}: ${item.claim}\n${item.excerpt ?? ''}`),
      rubric: input.rubric.criteria.map(row => `${row.key}: ${row.description ?? ''}`),
    })
    if (!payloadDecision.allowed) {
      await ctx.runMutation(internal.learnV2Mastery.finishMasteryScoringFailure, { tokenIdentifier, jobId, leaseToken, outcome: 'not_dispatched' })
      if (adaptiveAdmission) return { status: 'invalid', code: payloadDecision.code, message: 'The response cannot be sent under the pilot privacy policy.', retryable: false }
      throw new Error('Mastery scoring payload is invalid')
    }
    const providerPayloadJson = buildBaselineMasteryScoringPayload({ rubric: input.rubric, challenge: input.challenge, evidence: scoringEvidence, learnerResponse: args.response })
    const providerPayloadBytes = new TextEncoder().encode(providerPayloadJson).byteLength
    if (providerPayloadBytes > ADAPTIVE_V2_PILOT_MANIFEST.limits.maxRequestBytes) {
      await ctx.runMutation(internal.learnV2Mastery.finishMasteryScoringFailure, { tokenIdentifier, jobId, leaseToken, outcome: 'not_dispatched' })
      return { status: 'blocked', code: 'provider_request_cap', message: 'The scoring request exceeds the finite pilot cap.', retryable: false }
    }
    await ctx.runMutation(internal.learnV2Mastery.recordMasteryScoringPayload, { tokenIdentifier, jobId, leaseToken, requestDigest: await digest(providerPayloadJson), requestBytes: providerPayloadBytes })
    if (adaptiveAdmission) {
      const io = await ctx.runMutation(internal.learnV2Mastery.authorizeMasteryScoringIo, { tokenIdentifier, jobId, leaseToken, stage: 'provider_dispatch', adaptiveAdmission })
      if (io.kind !== 'allowed') {
        await ctx.runMutation(internal.learnV2Mastery.finishMasteryScoringFailure, { tokenIdentifier, jobId, leaseToken, outcome: 'not_dispatched' })
        return { status: io.kind, code: io.code, message: 'Adaptive scoring is unavailable.', retryable: io.retryable,
          admission: providerAdmissionMetadata('provider_dispatch', 'retryAfterMs' in io ? io.retryAfterMs : undefined) }
      }
    }
    const admittedOpenWeightR5 = input.openWeightR5Mode === true
    const certifiedR5AtDispatch = resolveCertifiedOpenWeightR5Pair()
    const useOpenWeightR5AtDispatch = certifiedR5AtDispatch !== null
    const r5PairMatches = (live: CertifiedOpenWeightR5Pair | null) => Boolean(
      live
      && input.openWeightR5Pair
      && live.epoch === input.openWeightR5Pair.epoch
      && live.scorerVersion === input.openWeightR5Pair.scorerVersion
      && live.primaryModel === input.openWeightR5Pair.primaryModel
      && live.guardModel === input.openWeightR5Pair.guardModel
      && (live.tieBreakerModel ?? undefined) === input.openWeightR5Pair.tieBreakerModel,
    )
    if (
      admittedOpenWeightR5 !== useOpenWeightR5AtDispatch
      || (admittedOpenWeightR5 && !r5PairMatches(certifiedR5AtDispatch))
      || (!useOpenWeightR5AtDispatch && (input.requireApprovedBaseline === true || isLearnOpenWeightRoutingEnabled()) && !isApprovedBaselineMasteryScorerModel(input.model))
    ) {
      await ctx.runMutation(internal.learnV2Mastery.finishMasteryScoringFailure, { tokenIdentifier, jobId, leaseToken, outcome: 'not_dispatched' })
      throw new Error('Mastery scorer is unavailable')
    }
    try {
      const dispatch = await ctx.runMutation(internal.learnV2Mastery.markMasteryScoringDispatched, { tokenIdentifier, jobId, leaseToken, ...(adaptiveAdmission ? { adaptiveAdmission } : {}) })
      if (adaptiveAdmission && dispatch?.kind !== 'allowed') {
        await ctx.runMutation(internal.learnV2Mastery.finishMasteryScoringFailure, { tokenIdentifier, jobId, leaseToken, outcome: 'not_dispatched' })
        if (!dispatch) throw new Error('Adaptive scoring admission is unavailable')
        return { status: dispatch.kind, code: dispatch.code, message: 'Adaptive scoring is temporarily unavailable.', retryable: dispatch.retryable,
          admission: providerAdmissionMetadata('provider_dispatch', 'retryAfterMs' in dispatch ? dispatch.retryAfterMs : undefined) }
      }
    }
    catch (error) {
      // Admission happens before the provider boundary. A quota refusal is
      // definitive non-dispatch and must remain retryable when its window ends.
      await ctx.runMutation(internal.learnV2Mastery.finishMasteryScoringFailure, { tokenIdentifier, jobId, leaseToken, outcome: 'not_dispatched' })
      throw error
    }
    try {
      let providerResponseId: string
      let guardResponseId: string | undefined
      let tieBreakerModel: string | undefined
      let tieBreakerResponseId: string | undefined
      let scorerVersion: string = LEARN_V2_MASTERY_SCORER_VERSION
      let scorerEpoch: string | undefined
      let allEssentialCriteriaMet: boolean | undefined
      let passed: boolean | undefined
      let result: { criterionResults: Array<{ key: string, awarded: boolean }>, misconceptionTags: string[] }
      const certifiedR5Now = resolveCertifiedOpenWeightR5Pair()
      const useOpenWeightR5Now = certifiedR5Now !== null
      if (admittedOpenWeightR5 !== useOpenWeightR5Now || (admittedOpenWeightR5 && !r5PairMatches(certifiedR5Now))) {
        throw Object.assign(new Error('Mastery scorer is unavailable'), { statusCode: 503, aiGatewayFailureKind: 'not_dispatched' as const })
      }
      if (admittedOpenWeightR5) {
        const cascade = await executeOpenWeightMasteryScoringCascade({
          providerPayloadJson,
          criteria: toEssentialCriteriaSpecs(input.rubric),
          passingScorePercent: LEARN_V2_MASTERY_THRESHOLD,
          timeoutMs: ADAPTIVE_V2_PILOT_MANIFEST.limits.timeoutMs,
          strictErrors: true,
          authorizedPair: input.openWeightR5Pair,
        })
        if (cascade.status === 'disabled') {
          throw Object.assign(new Error('Mastery scorer is unavailable'), { statusCode: 503, aiGatewayFailureKind: 'not_dispatched' as const })
        }
        if (cascade.status === 'escalate_tie_break' || cascade.status === 'invalid_verdict') {
          const failureOutcome = cascade.status === 'escalate_tie_break' ? 'tie_break_required' : 'invalid_verdict'
          const failureCode = cascade.status === 'escalate_tie_break' ? 'r5_cascade_tie_break_required' : 'r5_cascade_invalid_verdict'
          await ctx.runMutation(internal.learnV2Mastery.finishMasteryScoringFailure, {
            tokenIdentifier,
            jobId,
            leaseToken,
            outcome: failureOutcome,
            ...(cascade.primaryResponseId ? { providerResponseId: cascade.primaryResponseId } : {}),
            ...(cascade.guardResponseId ? { guardResponseId: cascade.guardResponseId } : {}),
            ...(cascade.status === 'escalate_tie_break' && cascade.tieBreakerResponseId ? { tieBreakerResponseId: cascade.tieBreakerResponseId } : {}),
          })
          return {
            status: 'blocked',
            code: failureCode,
            message: 'Mastery scoring requires a retry. No mastery change was made.',
            retryable: true,
          }
        }
        providerResponseId = cascade.primaryResponseId
        guardResponseId = cascade.guardResponseId
        tieBreakerModel = cascade.tieBreakerModel ?? undefined
        tieBreakerResponseId = cascade.tieBreakerResponseId ?? undefined
        scorerVersion = cascade.scorerVersion
        scorerEpoch = cascade.epoch
        allEssentialCriteriaMet = cascade.evaluation.allEssentialCriteriaMet
        passed = cascade.evaluation.passed
        result = { criterionResults: cascade.criterionResults, misconceptionTags: cascade.misconceptionTags }
      }
      else {
        if ((input.requireApprovedBaseline === true || isLearnOpenWeightRoutingEnabled()) && !isApprovedBaselineMasteryScorerModel(input.model)) {
          throw Object.assign(new Error('Mastery scorer is unavailable'), { statusCode: 503, aiGatewayFailureKind: 'not_dispatched' as const })
        }
        const completion = await generateCompletion({ ...buildBaselineMasteryScoringRequest(input.model, providerPayloadJson, AbortSignal.timeout(ADAPTIVE_V2_PILOT_MANIFEST.limits.timeoutMs)), strictErrors: LEARN_MEASUREMENT_CAPABILITIES.responses })
        providerResponseId = completion.id
        result = parseBaselineMasteryScoringResponse(completion.choices[0]!.message.content)
      }
      const recorded = await ctx.runMutation(internal.learnV2Mastery.recordMasteryAttempt, {
        tokenIdentifier, ...args, scoringJobId: jobId, scoringLeaseToken: leaseToken, providerResponseId,
        ...(guardResponseId ? { guardResponseId } : {}),
        ...(tieBreakerModel ? { tieBreakerModel } : {}),
        ...(tieBreakerResponseId ? { tieBreakerResponseId } : {}),
        scoredSourceSnapshotIds: input.sourceSnapshotIds, scoredContentRevisionPins: input.contentRevisionPins,
        scorerVerdict: {
          scorerVersion,
          ...(scorerEpoch ? { scorerEpoch } : {}),
          ...(allEssentialCriteriaMet !== undefined ? { allEssentialCriteriaMet } : {}),
          ...(passed !== undefined ? { passed } : {}),
          criterionResults: result.criterionResults,
          misconceptionTags: result.misconceptionTags,
          verifierVersions: input.verifierVersions,
        },
      })
      return { status: 'completed', ...recorded }
    }
    catch (error) {
if (LEARN_MEASUREMENT_CAPABILITIES.responses && !(error instanceof LearnScoringProtocolError || isKnownAiGatewayFailure(error))) throw error

      const failure = classifyAiGatewayFailure(error)
      await ctx.runMutation(internal.learnV2Mastery.finishMasteryScoringFailure, { tokenIdentifier, jobId, leaseToken, outcome: failure === 'not_dispatched' ? 'not_dispatched' : failure === 'definitive_failure' ? 'definitive_failure' : 'ambiguous' })
      if (adaptiveAdmission && failure !== 'not_dispatched' && failure !== 'definitive_failure') return { status: 'blocked', code: 'provider_outcome_requires_reconciliation', message: 'Scoring needs reconciliation. No mastery change was made.', retryable: false }
      throw error
    }
}

export const masteryAttemptArgs = {
  studySessionId: v.id('studySessions'), expectedSessionRevision: v.number(), expectedContentRevision: v.number(), expectedPlanRecordRevision: v.number(), expectedBlueprintRecordRevision: v.number(),
  response: v.string(), confidence: v.number(), idempotencyKey: v.string(),
}

async function acceptMasteryResponse(
  ctx: MutationCtx, tokenIdentifier: string, input: LearnV2AcceptMasterySubmission,
): Promise<LearnResponseReceipt> {
  const request = parsePublicLearnRequest(acceptMasterySubmissionSchema, input)
  if (!LEARN_MEASUREMENT_CAPABILITIES.responses) {
    try { return await acceptResponseForOwner(learnReadContext(ctx), tokenIdentifier, request.submission) }
    catch (error) {
      if (!isLearnReadIncomplete(error)) throw error
      return retryableResponseReceipt
    }
  }
  ctx = measurementReadContext(ctx, tokenIdentifier)
  const entry = 'response' in request.submission ? request.submission.response : request.submission.application
  const target = 'assessmentOpportunityId' in entry.target ? await ctx.db.get(entry.target.assessmentOpportunityId) : null
  const existed = target?.submissionId !== undefined
  const receipt = await acceptResponseForOwner(ctx, tokenIdentifier, request.submission)
  if (receipt.kind !== 'accepted') return receipt
  const response = await ctx.db.get(receipt.submissionId)
  if (!response || response.scopeKind !== 'v2' || !('assessmentOpportunityId' in response)) throw new Error('Learn submission unavailable')
  const opportunity = (await ctx.db.get(response.assessmentOpportunityId))!
  if (existed && !response.masteryAtAcceptance) return receipt
  if (!response.masteryAtAcceptance) {
    const { record } = await getScopedMasteryRecord(ctx, tokenIdentifier, response.blueprintRevisionId, response.objectiveId)
    const session = response.contextPins.kind === 'session' ? await getLearnSession(ctx, response.contextPins.studySessionId) : null
    const revision = response.contextPins.kind !== 'calibration' ? await ctx.db.get(response.contextPins.studyPlanRevisionId) : null
    const performanceTimezone = learnTimezoneSchema.parse('clock' in opportunity.purpose
      ? record?.firstIndependentTimezone ?? opportunity.purpose.clock.timezone : session?.timezone ?? revision?.timezone ?? 'UTC')
    await ctx.db.patch(response._id, { masteryAtAcceptance: { performanceTimezone, opportunityRevision: ('response' in request.submission ? request.submission.response : request.submission.application).expectedRevision, state: record?.state ?? 'unseen', recordRevision: record?.recordRevision ?? 0,
      firstIndependentLocalDate: record?.firstIndependentLocalDate ?? null, firstIndependentTimezone: record?.firstIndependentTimezone ?? null } })
  }
  const phaseDFlow = resolveOpportunityFlow(opportunity, 'today')
  if (!existed && isPhaseDProgressionEnabled(phaseDFlow)) {
    const [session, learningVoid] = await Promise.all([
      response.contextPins.kind === 'session' ? getLearnSession(ctx, response.contextPins.studySessionId) : Promise.resolve(null),
      ctx.db.get(response.learningVoidId),
    ])
    if (isProspectivePhaseDOpportunity(opportunity, response, session, learningVoid)) {
      const sealed = await sealPhaseDSubmissionAuthority(ctx, tokenIdentifier, {
        opportunity,
        response,
        session,
        now: response.acceptedAt,
      })
      response.assistanceSnapshot = sealed.assistanceSnapshot
      response.validitySnapshot = sealed.validitySnapshot
      response.currentEligibility = sealed.currentEligibility
    }
  }
  const protocol = getFrozenLearnMeasurementProtocol()
  if (!response.masteryAtAcceptance && !opportunity.assignmentId && protocol) await writeLearnResponseAcceptanceFact(ctx, tokenIdentifier, response, protocol.epoch)
  if ('clock' in opportunity.purpose) await writeLearnMeasurementEvent(ctx, tokenIdentifier, {
    taxonomyVersion: LEARN_MEASUREMENT_EVENT_TAXONOMY_VERSION, eventType: 'delayed_check_attempt', eventVersion: 'delayed_check_attempt.v2',
    sourceVersion: 'learn-v2.sealed-scoring.v1', contractVersion: opportunity.eligibilityPolicyVersion, occurredAt: response.acceptedAt,
    learningVoidId: response.learningVoidId, blueprintRevisionId: response.blueprintRevisionId, objectiveId: response.objectiveId,
    assessmentOpportunityId: opportunity._id, submissionId: response._id, horizonDays: opportunity.purpose.clock.horizonDays,
    measurementEligible: response.validitySnapshot.measurementEligible, masteryEligible: response.validitySnapshot.masteryEligible,
    metadata: { masteryState: response.masteryAtAcceptance?.state ?? (await getScopedMasteryRecord(ctx, tokenIdentifier, response.blueprintRevisionId, response.objectiveId)).record?.state ?? 'unseen' },
    ...(response.contextPins.kind === 'session' && response.contextPins.canvas ? { threadId: response.contextPins.canvas.threadId, activityId: response.contextPins.canvas.activityId } : {}),
  })
  if (opportunity.assignmentId && protocol) {
    const assignment = await ctx.db.get(opportunity.assignmentId)
    if (assignment?.status === 'admitted') await materializeLearnMeasurementAssignment(ctx, assignment, protocol, Date.now())
  }
  return receipt
}

const masterySubmission = budgetLearnMutation((ctx, args) => ctx.runMutation(makeFunctionReference<'mutation'>('learnV2Mastery:acceptMasteryWithinBudget'), args), {
  args: { tokenIdentifier: v.string(), ...acceptMasterySubmissionArgs.fields },
  handler: (ctx, { tokenIdentifier, submission }) => acceptMasteryResponse(ctx, tokenIdentifier, { submission }),
}, retryableResponseReceipt)
export const acceptMasteryWithinBudget = pilotInternalMutation({ ...masterySubmission.internal, returns: responseReceiptValidator })

export async function acceptMasterySubmissionForOwner(ctx: MutationCtx, tokenIdentifier: string, input: LearnV2AcceptMasterySubmission): Promise<LearnResponseReceipt> {
  return await masterySubmission.public.handler(ctx, { tokenIdentifier, ...input })
}

export const acceptMasterySubmission = pilotMutation({
  args: acceptMasterySubmissionArgs, returns: responseReceiptValidator,
  handler: async (ctx, args) => await acceptMasterySubmissionForOwner(ctx, await requireAuth(ctx), args),
})

export const getMasterySubmissionScoringState = pilotInternalQuery({
  args: scoreMasterySubmissionArgs, returns: scoreMasterySubmissionValidator,
  handler: async (ctx, args): Promise<LearnV2SubmissionScore> => {
    const request = parsePublicLearnRequest(scoreMasterySubmissionSchema, args)
    const owned = await requireOwnedSubmission(ctx, request.submissionId)
    if (!LEARN_MEASUREMENT_CAPABILITIES.scoring && !owned.opportunity.authoritativeAttemptId) return disabledLearnV2Result()
    return await readSavedLearnScoringState(ctx, owned.userId, request.submissionId, owned)
  },
})

export async function scoreMasterySubmissionForOwner(
  ctx: ActionCtx, tokenIdentifier: string, args: LearnV2ScoreMasterySubmission,
): Promise<LearnV2SubmissionScore> {
  if (await requireAuth(ctx) !== tokenIdentifier) throw new Error('Learn access denied')
  const request = parsePublicLearnRequest(scoreMasterySubmissionSchema, args)
  try {
    const reservation = await ctx.runMutation(internal.learnV2Mastery.beginSealedMasteryScoring, { tokenIdentifier, submissionId: request.submissionId })
    if (reservation.kind === 'receipt') {
      await ctx.runMutation(internal.learnV2Mastery.commitSealedMasteryAttempt, { tokenIdentifier, submissionId: request.submissionId, executionId: reservation.executionId })
    } else if (reservation.kind === 'acquired') {
      try {
        const input = await ctx.runQuery(internal.learnV2Mastery.getSealedMasteryScoringInput, { tokenIdentifier, submissionId: request.submissionId })
        const context = { dispatchedAt: Date.now(), dispatchOrdinal: (input.job.attempts ?? 0) + 1, leaseIdentityHash: await privacyDigest(reservation.leaseToken) }
        if (input.response.scoringBinding.kind === 'deterministic') {
          const receipt = await deterministicLearnScoringReceipt(input, context)
          const executionId = await ctx.runMutation(internal.learnV2Mastery.registerSealedMasteryScoring, { tokenIdentifier, submissionId: request.submissionId, receiptJson: JSON.stringify(receipt) })
          await ctx.runMutation(internal.learnV2Mastery.commitSealedMasteryAttempt, { tokenIdentifier, submissionId: request.submissionId, executionId })
        } else {
          const { service, prepared } = await prepareSavedLearnModelScoring(input, context)
          const executionId = await ctx.runMutation(internal.learnV2Mastery.registerSealedMasteryScoring, { tokenIdentifier, submissionId: request.submissionId, receiptJson: JSON.stringify(prepared.receipt) })
          const result = await service.dispatch(prepared)
          const verified = await ctx.runMutation(internal.learnV2Mastery.recordMasteryScoringReceipt, { tokenIdentifier, executionId, resultJson: JSON.stringify(result) })
          if (verified) await ctx.runMutation(internal.learnV2Mastery.commitSealedMasteryAttempt, { tokenIdentifier, submissionId: request.submissionId, executionId })
        }
      } catch (error) {
        if (error instanceof ConvexError && error.data === SEPARATION_VERIFICATION_INCOMPLETE) throw error
        if (LEARN_MEASUREMENT_CAPABILITIES.responses && !(error instanceof LearnScoringInputError || error instanceof LearnScoringProtocolError || error instanceof LearnInputValidationError || isKnownAiGatewayFailure(error) || error instanceof MeasurementItemBoundsError)) throw error
        await ctx.runMutation(internal.learnV2Mastery.failSealedMasteryScoring, { tokenIdentifier, submissionId: request.submissionId, leaseToken: reservation.leaseToken })
      }
    }
    const result = await ctx.runQuery(internal.learnV2Mastery.getMasterySubmissionScoringState, request)
    if (LEARN_MEASUREMENT_CAPABILITIES.responses && result.status === 'scored') {
      await ctx.runMutation(internal.learnV2PostSealTeaching.publishTeaching, { submissionId: request.submissionId })
    }
    return result
  } catch (error) {
    if (error instanceof ConvexError && error.data === SEPARATION_VERIFICATION_INCOMPLETE) return { version: LEARN_V2_PUBLIC_API_VERSION,
      status: 'retryable_failure', submissionId: request.submissionId, reasonCodes: [SEPARATION_VERIFICATION_INCOMPLETE] }
    throw error
  }
}

export const scoreMasterySubmission = pilotAction({
  args: scoreMasterySubmissionArgs, returns: scoreMasterySubmissionValidator,
  handler: async (ctx, args): Promise<LearnV2SubmissionScore> => await scoreMasterySubmissionForOwner(ctx, await requireAuth(ctx), args),
})

const sealedScoringArgs = { tokenIdentifier: v.string(), submissionId: v.id('learnResponses') }
export const beginSealedMasteryScoring = pilotInternalMutation({
  args: sealedScoringArgs,
  handler: async (ctx, args) => {
    if (isPhaseDProgressionEnabled('today') || isPhaseDProgressionEnabled('canvas')) {
      const preResponse = await ctx.db.get(args.submissionId)
      const preOpportunity = preResponse && preResponse.userId === args.tokenIdentifier && 'assessmentOpportunityId' in preResponse
        ? await ctx.db.get(preResponse.assessmentOpportunityId)
        : null
      if (preResponse && preOpportunity && preOpportunity.userId === args.tokenIdentifier && isPhaseDProgressionEnabled(resolveOpportunityFlow(preOpportunity, 'today'))) {
        const preJob = preOpportunity.scoringJobId ? await ctx.db.get(preOpportunity.scoringJobId) : null
        const ownedPreJob = preJob && preJob.userId === args.tokenIdentifier ? preJob : null
        if (
          isLegacyTeachingAllowed([preResponse.teachingExecutionRef, preOpportunity.teachingExecutionRef, ownedPreJob?.teachingExecutionRef])
          && isScoringCallbackFenced(preOpportunity, ownedPreJob)
        ) {
          return { kind: 'blocked' as const }
        }
      }
    }
    const result = await reserveSavedLearnScoring(ctx, args.tokenIdentifier, args.submissionId)
    if (result.kind === 'blocked') {
      const response = await ctx.db.get(args.submissionId)
      const opportunity = response && 'assessmentOpportunityId' in response ? await ctx.db.get(response.assessmentOpportunityId) : null
      const job = opportunity?.scoringJobId ? await ctx.db.get(opportunity.scoringJobId) : null
      const now = Date.now()
      if (job?.terminalReason === 'provider_outcome_requires_reconciliation') await settleAdaptiveProductReservation(ctx, job, true, now)
      if (
        job?.terminalReason === 'scoring_attempt_limit'
        && response
        && response.scopeKind === 'v2'
        && opportunity
        && opportunity.userId === args.tokenIdentifier
        && isPhaseDProgressionEnabled(resolveOpportunityFlow(opportunity, 'today'))
      ) {
        const [session, learningVoid] = await Promise.all([
          response.contextPins.kind === 'session' ? getLearnSession(ctx, response.contextPins.studySessionId) : Promise.resolve(null),
          ctx.db.get(opportunity.learningVoidId),
        ])
        if (isProspectivePhaseDOpportunity(opportunity, response, session, learningVoid)) {
          const settleCtx = await withStoredPilotMembership(ctx, opportunity)
          if (
            opportunity.submissionId !== undefined
            && opportunity.contextPins.kind === 'session'
            && opportunity.purpose.kind === 'independent_application'
            && session
            && session.userId === args.tokenIdentifier
            && session.status === 'in_progress'
            && isLegacyTeachingAllowed([session.teachingExecutionRef])
            && hasStoredPilotScope(session) === hasStoredPilotScope(opportunity)
          ) {
            await patchLearnSession(settleCtx, session._id, { status: 'cancelled', revision: session.revision + 1 })
          }
          await settleOpportunityProtectedWorkAndObligations(settleCtx, {
            userId: args.tokenIdentifier,
            opportunity,
            submissionId: response._id,
            sessionContentId: response.contextPins.kind === 'session' ? response.contextPins.sessionContentId : undefined,
            terminalDisposition: 'invalid',
            now,
          })
        }
      }
    }
    return result
  },
})
export const getSealedMasteryScoringInput = pilotInternalQuery({
  args: sealedScoringArgs,
  handler: async (ctx, args) => {
    if (!LEARN_MEASUREMENT_CAPABILITIES.scoring) throw new Error('Learn scoring disabled')
    return await requireSavedLearnScoringInput(ctx, args.tokenIdentifier, args.submissionId)
  },
})
export const registerSealedMasteryScoring = pilotInternalMutation({
  args: { ...sealedScoringArgs, receiptJson: v.string() },
  handler: async (ctx, args) => {
    if (!LEARN_MEASUREMENT_CAPABILITIES.scoring || args.receiptJson.length > 128_000) throw new Error('Learn scoring unavailable')
    const input = await requireSavedLearnScoringInput(ctx, args.tokenIdentifier, args.submissionId)
    const registerPhaseDFlow = resolveOpportunityFlow(input.opportunity, 'today')
    if (isPhaseDProgressionEnabled(registerPhaseDFlow) && isScoringCallbackFenced(input.opportunity, input.job)) {
      throw new Error('Learn scoring opportunity terminalized')
    }
    const pins = input.response.contextPins
    if (pins.kind === 'session' && pins.canvas && input.response.scoringBinding.kind === 'model') {
      const canvas = pins.canvas
      const activity = await ctx.db.get(canvas.activityId)
      if (!activity) throw new Error('Adaptive scoring authority unavailable')
      const isR5Sealed = input.response.scoringBinding.scorerVersion === OPEN_WEIGHT_R5_SCORER_VERSION
      const r5Pair = isR5Sealed ? resolveCertifiedOpenWeightR5Pair() : null
      if (isR5Sealed && !r5Pair) throw new Error('Adaptive scoring authority unavailable')
      const callCount = r5Pair ? (r5Pair.tieBreakerModel ? 3 : 2) : 1
      const admission = { threadId: canvas.threadId, activityId: activity.activityId, manifestVersion: canvas.pilotConfigurationVersion }
      const ledger = await masteryScoringLedger({ studySessionId: pins.studySessionId, expectedSessionRevision: pins.sessionRevision,
        expectedContentRevision: pins.contentRevision, expectedPlanRecordRevision: pins.planRecordRevision,
        expectedBlueprintRecordRevision: input.response.blueprintRecordRevision, response: input.scoringInput.learnerResponse,
        confidence: input.response.confidence ?? 1, idempotencyKey: `submission:${input.response._id}` }, admission)
      const daily = await ctx.db.query('learnMasteryScoringRateEvents').withIndex('by_userId_and_createdAt', q =>
        q.eq('userId', args.tokenIdentifier).gt('createdAt', Date.now() - ADAPTIVE_V2_PILOT_MANIFEST.limits.dailyQuotaWindowMs)).take(ADAPTIVE_V2_PILOT_MANIFEST.limits.maxProviderDispatchesPerDay + 1)
      if (daily.length + callCount > ADAPTIVE_V2_PILOT_MANIFEST.limits.maxProviderDispatchesPerDay) throw new Error('Adaptive daily scoring quota reached')
      const fields = {
        ...ledger,
        providerModel: r5Pair ? r5Pair.primaryModel : input.response.scoringBinding.requestedModel,
        ...(r5Pair
          ? {
              providerGuardModel: r5Pair.guardModel,
              ...(r5Pair.tieBreakerModel ? { providerTieBreakerModel: r5Pair.tieBreakerModel } : {}),
              scorerEpoch: r5Pair.epoch,
              scorerVersion: r5Pair.scorerVersion,
              modelRoutingVersion: LEARN_MODEL_ROUTING_VERSION,
            }
          : {}),
        adaptiveThreadId: canvas.threadId,
        adaptiveActivityId: canvas.activityId,
      }
      await ctx.db.patch(input.job._id, fields)
      const product = await admitAdaptiveProductDispatch(ctx, { ...input.job, ...fields }, true)
      if (product.kind !== 'allowed') throw new Error('Adaptive scoring budget unavailable')
    }
    return await saveLearnScoringExecution(ctx, args.tokenIdentifier, input, JSON.parse(args.receiptJson))
  },
})
export const recordMasteryScoringReceipt = pilotInternalMutation({
  args: { tokenIdentifier: v.string(), executionId: v.id('learnScoringExecutions'), resultJson: v.string() },
  handler: async (ctx, args) => {
    if (!LEARN_MEASUREMENT_CAPABILITIES.scoring || args.resultJson.length > 128_000) throw new Error('Learn scoring unavailable')
    if (isPhaseDProgressionEnabled('today') || isPhaseDProgressionEnabled('canvas')) {
      const pendingExecution = await ctx.db.get(args.executionId)
      if (pendingExecution && pendingExecution.userId === args.tokenIdentifier) {
        const [pendingResponse, pendingOpportunity, pendingJob] = await Promise.all([
          ctx.db.get(pendingExecution.submissionId),
          ctx.db.get(pendingExecution.assessmentOpportunityId),
          ctx.db.get(pendingExecution.jobId),
        ])
        const ownedPendingResponse = pendingResponse && pendingResponse.userId === args.tokenIdentifier ? pendingResponse : null
        const ownedPendingOpportunity = pendingOpportunity && pendingOpportunity.userId === args.tokenIdentifier ? pendingOpportunity : null
        const ownedPendingJob = pendingJob && pendingJob.userId === args.tokenIdentifier ? pendingJob : null
        if (
          ownedPendingOpportunity
          && isPhaseDProgressionEnabled(resolveOpportunityFlow(ownedPendingOpportunity, 'today'))
          && isLegacyTeachingAllowed([
            pendingExecution.teachingExecutionRef,
            ownedPendingResponse?.teachingExecutionRef,
            ownedPendingOpportunity.teachingExecutionRef,
            ownedPendingJob?.teachingExecutionRef,
          ])
          && isScoringCallbackFenced(ownedPendingOpportunity, ownedPendingJob)
        ) {
          throw new Error('Learn scoring opportunity terminalized')
        }
      }
    }
    const verified = await saveLearnModelScoringResult(ctx, args.tokenIdentifier, args.executionId, JSON.parse(args.resultJson) as LearnScoringExecutionResult)
    if (!verified) {
      const execution = (await ctx.db.get(args.executionId))!
      const job = (await ctx.db.get(execution.jobId))!
      await settleAdaptiveProductReservation(ctx, job, job.status === 'blocked', Date.now())
    }
    return verified
  },
})
export const failSealedMasteryScoring = pilotInternalMutation({
  args: { ...sealedScoringArgs, leaseToken: v.string() },
  handler: async (ctx, args) => {
    if (isPhaseDProgressionEnabled('today') || isPhaseDProgressionEnabled('canvas')) {
      const preResponse = await ctx.db.get(args.submissionId)
      const preOpportunity = preResponse && preResponse.userId === args.tokenIdentifier && 'assessmentOpportunityId' in preResponse
        ? await ctx.db.get(preResponse.assessmentOpportunityId)
        : null
      if (preResponse && preOpportunity && preOpportunity.userId === args.tokenIdentifier && isPhaseDProgressionEnabled(resolveOpportunityFlow(preOpportunity, 'today'))) {
        const preJob = preOpportunity.scoringJobId ? await ctx.db.get(preOpportunity.scoringJobId) : null
        const ownedPreJob = preJob && preJob.userId === args.tokenIdentifier ? preJob : null
        if (
          isLegacyTeachingAllowed([preResponse.teachingExecutionRef, preOpportunity.teachingExecutionRef, ownedPreJob?.teachingExecutionRef])
          && (TERMINAL_RECOVERY_OPPORTUNITY_PHASES.has(preOpportunity.phase) || isScoringCallbackFenced(preOpportunity, ownedPreJob))
        ) {
          return
        }
      }
    }
    const input = await requireSavedLearnScoringInput(ctx, args.tokenIdentifier, args.submissionId, undefined, undefined, { canvasR5AuthMode: 'settle' })
    const { job, opportunity } = input
    if (TERMINAL_RECOVERY_OPPORTUNITY_PHASES.has(opportunity.phase) || isScoringCallbackFenced(opportunity, job)) return
    if (job.leaseToken !== args.leaseToken || !['leased', 'running'].includes(job.status)) return
    if (opportunity.scoringBinding.kind === 'model' && await hasUncommittedValidatedScoringExecution(ctx, args.tokenIdentifier, job._id)) return
    const dispatched = job.status === 'running'
    await settleAdaptiveProductReservation(ctx, job, dispatched, Date.now())
    await ctx.db.patch(job._id, { status: dispatched ? 'blocked' : 'queued', leaseToken: undefined, leaseExpiresAt: undefined,
      terminalReason: dispatched ? 'provider_outcome_requires_reconciliation' : 'scorer_unavailable', revision: job.revision + 1, updatedAt: Date.now() })
    await patchLearnCheckProgress(ctx, opportunity, { phase: dispatched ? 'reconciliation_required' : 'retryable_failure',
      reasonCode: dispatched ? 'provider_outcome_requires_reconciliation' : 'scorer_unavailable', revision: opportunity.revision + 1 })
  },
})
export const getSealedMasteryAttemptOutcome = pilotInternalQuery({
  args: { tokenIdentifier: v.string(), attemptId: v.id('masteryAttempts') },
  handler: async (ctx, args) => {
    if (await requireAuth(ctx) !== args.tokenIdentifier || !await hasLearnV2Access(ctx, args.tokenIdentifier)) throw new Error('Learn access denied')
    const attempt = await ctx.db.get(args.attemptId)
    if (!attempt || attempt.userId !== args.tokenIdentifier || !isLegacyTeachingAllowed([attempt.teachingExecutionRef])) throw new Error('Learn attempt unavailable')
    if (hasStoredPilotScope(attempt)) {
      const marker = await pilotMarkerForMember(ctx, attempt.userId, { table: 'masteryAttempts', id: attempt._id })
      if (!marker || marker.retirement) throw new Error('Learn attempt unavailable')
    }
    return { attemptId: attempt._id, state: attempt.masteryStateAfter, nextReviewAt: null }
  },
})

const compatibilityMasteryArgs = { tokenIdentifier: v.string(), ...masteryAttemptArgs,
  adaptiveAdmission: v.optional(v.object({ threadId: v.id('learningThreads'), activityId: v.string(), manifestVersion: v.string() })) }

async function acceptCompatibilityResponse(ctx: MutationCtx, args: MasteryAttemptRequest & { tokenIdentifier: string, adaptiveAdmission?: AdaptiveAdmissionContext },
  opportunity: Doc<'learnAssessmentOpportunities'>) {
  if (!isLegacyTeachingAllowed([opportunity.teachingExecutionRef])) throw new Error('Learn assessment opportunity unavailable')
  const pins = opportunity.contextPins
  if (pins.kind !== 'session' || pins.studySessionId !== args.studySessionId || pins.sessionRevision !== args.expectedSessionRevision
    || pins.contentRevision !== args.expectedContentRevision || pins.planRecordRevision !== args.expectedPlanRecordRevision
    || opportunity.blueprintRecordRevision !== args.expectedBlueprintRecordRevision) throw new Error('Started session revision conflict')
  if (pins.canvas || args.adaptiveAdmission) {
    if (!pins.canvas || !args.adaptiveAdmission || pins.canvas.threadId !== args.adaptiveAdmission.threadId) throw new Error('Adaptive scoring authority unavailable')
    if (opportunity.todayAdmission === 'open') {
      const activity = await ctx.db.get(pins.canvas.activityId)
      if (activity?.userId !== args.tokenIdentifier || activity.threadId !== pins.canvas.threadId
        || activity.activityId !== args.adaptiveAdmission.activityId) throw new Error('Adaptive scoring authority unavailable')
      if ((await readTodayGateInterruptions(ctx, args.tokenIdentifier, opportunity._id)).length) {
        await recordTodayResponseRefusal(ctx, args.tokenIdentifier, opportunity, opportunity.revision, 'unavailable')
        return { kind: 'rejected' as const, version: LEARN_V2_RESPONSE_CONTRACT_VERSION, reasonCode: 'unavailable' as const }
      }
    }
    const scope = await sessionScope(ctx, args.tokenIdentifier, args.studySessionId)
    const isR5Binding = opportunity.scoringBinding.kind === 'model'
      && opportunity.scoringBinding.scorerVersion === OPEN_WEIGHT_R5_SCORER_VERSION
    const certifiedR5 = isR5Binding ? resolveCertifiedOpenWeightR5Pair() : null
    if (isR5Binding && (!certifiedR5 || opportunity.scoringBinding.kind !== 'model' || certifiedR5.primaryModel !== opportunity.scoringBinding.requestedModel)) {
      throw new Error('Adaptive scoring authority unavailable')
    }
    const sealedPinnedJob = isR5Binding
      ? undefined
      : ({ providerModel: opportunity.scoringBinding.kind === 'model' ? opportunity.scoringBinding.requestedModel : '' } as Doc<'learnJobs'>)
    const authority = await adaptiveScoringAuthority(ctx, args.tokenIdentifier,
      { ...scope, content: { ...scope.content, providerModel: opportunity.scoringBinding.kind === 'model' ? opportunity.scoringBinding.requestedModel : '' } }, args.adaptiveAdmission, undefined, sealedPinnedJob)
    if (!authority.allowed || authority.activity._id !== pins.canvas.activityId) throw new Error('Adaptive scoring authority unavailable')
  }
  const receipt = await acceptMasteryResponse(ctx, args.tokenIdentifier, { submission: { version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
    idempotencyKey: (await privacyDigest(args.idempotencyKey)).slice(7), response: { target: { assessmentOpportunityId: opportunity._id },
      expectedRevision: opportunity.submissionId ? (await ctx.db.get(opportunity.submissionId))?.masteryAtAcceptance?.opportunityRevision ?? opportunity.revision : opportunity.revision,
      payload: { kind: 'text', text: args.response }, ...(opportunity.deliveryPins?.confidenceRequested ? { confidence: args.confidence } : {}) } } })
  return { ...receipt, replayed: opportunity.submissionId !== undefined }
}

async function acceptCompatibilityAuthorized(ctx: MutationCtx, args: MasteryAttemptRequest & {
  tokenIdentifier: string
  adaptiveAdmission?: AdaptiveAdmissionContext
}) {
  validateAttemptRequest(args)
  const rows = await ctx.db.query('learnAssessmentOpportunities').withIndex('by_userId_and_contextPins_studySessionId', q =>
    q.eq('userId', args.tokenIdentifier).eq('contextPins.studySessionId', args.studySessionId)).take(3)
  if (rows.length !== 1) throw new Error('Learn assessment opportunity unavailable')
  return await acceptCompatibilityResponse(ctx, args, rows[0]!)
}

const compatibilityMasterySubmission = budgetLearnMutation((ctx, args) => ctx.runMutation(makeFunctionReference<'mutation'>('learnV2Mastery:acceptCompatibilityWithinBudget'), args), {
  args: compatibilityMasteryArgs,
  handler: async (ctx, args) => {
    if (await requireAuth(ctx) !== args.tokenIdentifier) throw new Error('Learn access denied')
    return await acceptCompatibilityAuthorized(ctx, args)
  },
}, retryableResponseReceipt)
export const acceptCompatibilityWithinBudget = pilotInternalMutation(compatibilityMasterySubmission.internal)
export const acceptCompatibilityMasterySubmission = internalMutation({
  args: compatibilityMasteryArgs,
  handler: async (ctx, args) => {
    if (await requireAuth(ctx) !== args.tokenIdentifier) throw new Error('Learn access denied')
    if (LEARN_MEASUREMENT_CAPABILITIES.responses) return await compatibilityMasterySubmission.public.handler(ctx, args)
    return await acceptCompatibilityAuthorized(ctx, args)
  },
})

const storedTodayMasterySubmission = budgetLearnMutation((ctx, args) => ctx.runMutation(makeFunctionReference<'mutation'>('learnV2Mastery:acceptStoredTodayWithinBudget'), args), {
  args: { ...compatibilityMasteryArgs, assessmentOpportunityId: v.id('learnAssessmentOpportunities') },
  handler: async (ctx, args) => {
    if (await requireAuth(ctx) !== args.tokenIdentifier) throw new Error('Learn access denied')
    ctx = learnReadContext(ctx)
    const opportunity = await ctx.db.get(args.assessmentOpportunityId)
    if (!opportunity || !isLegacyTeachingAllowed([opportunity.teachingExecutionRef]) || !await resolveStoredMeasurementWork(ctx, { userId: args.tokenIdentifier, assessment: opportunity })) return null
    validateAttemptRequest(args)
    return await acceptCompatibilityResponse(ctx, args, opportunity)
  },
}, retryableResponseReceipt, async (_ctx, _args, _result, error) => isLearnReadIncomplete(error))
export const acceptStoredTodayWithinBudget = pilotInternalMutation(storedTodayMasterySubmission.internal)
export const acceptStoredTodayMasterySubmission = internalMutation(storedTodayMasterySubmission.public)

async function reserveStoredTodayMastery(ctx: MutationCtx, args: MasteryAttemptRequest & { tokenIdentifier: string, adaptiveAdmission?: AdaptiveAdmissionContext },
  assessmentOpportunityId?: Id<'learnAssessmentOpportunities'>): Promise<{ kind: 'stored_today', receipt: LearnResponseReceipt & { replayed?: boolean } } | null> {
  if (LEARN_MEASUREMENT_CAPABILITIES.scoring || !assessmentOpportunityId) return null
  try {
    const receipt: LearnResponseReceipt & { replayed?: boolean } | null =
      await ctx.runMutation(internal.learnV2Mastery.acceptStoredTodayMasterySubmission, { ...args, assessmentOpportunityId })
    return receipt ? { kind: 'stored_today', receipt } : null
  } catch (error) {
    if (!isLearnReadIncomplete(error)) throw error
    return { kind: 'stored_today', receipt: retryableResponseReceipt }
  }
}

function assertSealedR5ExecutionProvenance(
  requestedModel: string,
  job: Doc<'learnJobs'>,
  execution: Doc<'learnScoringExecutions'>,
  receipt: ReturnType<typeof receiptFields>,
) {
  const primaryGenerationId = receipt.observedIdentity.status !== 'deterministic' ? receipt.observedIdentity.generationId : null
  const pinnedPrimaryModel = job.providerModel?.trim() || null
  const pinnedGuardModel = job.providerGuardModel?.trim() || null
  const pinnedTieBreakerModel = job.providerTieBreakerModel?.trim() || null
  const primaryFamily = pinnedPrimaryModel ? getLearnModelFamily(pinnedPrimaryModel) : null
  const guardFamily = pinnedGuardModel ? getLearnModelFamily(pinnedGuardModel) : null
  if (
    job.scorerEpoch !== OPEN_WEIGHT_R5_SCORER_EPOCH
    || job.scorerVersion !== OPEN_WEIGHT_R5_SCORER_VERSION
    || !pinnedPrimaryModel
    || !pinnedGuardModel
    || !primaryFamily
    || !guardFamily
    || primaryFamily === guardFamily
    || pinnedPrimaryModel !== requestedModel
    || execution.scorerEpoch !== OPEN_WEIGHT_R5_SCORER_EPOCH
    || execution.scorerPrimaryModel !== pinnedPrimaryModel
    || execution.scorerGuardModel !== pinnedGuardModel
    || !execution.guardResponseId?.trim()
    || (primaryGenerationId !== null && execution.guardResponseId.trim() === primaryGenerationId)
  ) {
    throw new Error('Learn verified receipt required')
  }
  if (execution.scorerTieBreakerModel !== undefined || execution.tieBreakerResponseId !== undefined) {
    const tieBreakerFamily = pinnedTieBreakerModel ? getLearnModelFamily(pinnedTieBreakerModel) : null
    if (
      !execution.scorerTieBreakerModel?.trim()
      || !pinnedTieBreakerModel
      || !tieBreakerFamily
      || tieBreakerFamily === primaryFamily
      || tieBreakerFamily === guardFamily
      || execution.scorerTieBreakerModel !== pinnedTieBreakerModel
      || !execution.tieBreakerResponseId?.trim()
      || execution.tieBreakerResponseId.trim() === execution.guardResponseId.trim()
      || (primaryGenerationId !== null && execution.tieBreakerResponseId.trim() === primaryGenerationId)
    ) {
      throw new Error('Learn verified receipt required')
    }
  }
}

export const commitSealedMasteryAttempt = pilotInternalMutation({
  args: { ...sealedScoringArgs, executionId: v.id('learnScoringExecutions') },
  handler: async (ctx, args) => {
    if (!LEARN_MEASUREMENT_CAPABILITIES.scoring) throw new Error('Learn scoring disabled')
    const input = await requireSavedLearnScoringInput(ctx, args.tokenIdentifier, args.submissionId, undefined, undefined, { canvasR5AuthMode: 'settle' })
    const { response, opportunity, job } = input
    const commitPhaseDFlow = resolveOpportunityFlow(opportunity, 'today')
    const phaseDEnabled = isPhaseDProgressionEnabled(commitPhaseDFlow)
    if (phaseDEnabled && isScoringCallbackFenced(opportunity, job)) {
      throw new Error('Learn scoring opportunity terminalized')
    }
    const execution = await ctx.db.get(args.executionId)
    if (!execution || execution.userId !== args.tokenIdentifier || !isLegacyTeachingAllowed([execution.teachingExecutionRef]) || execution.submissionId !== response._id
      || execution.assessmentOpportunityId !== opportunity._id || execution.jobId !== job._id
      || execution.responseDigest !== response.payloadDigest || execution.invalidatedAt !== undefined || execution.evidenceStatus !== 'available'
      || scorerCanonicalJson(execution.assessmentPins) !== scorerCanonicalJson(response.assessmentPins)
      || scorerCanonicalJson(execution.scoringBinding) !== scorerCanonicalJson(response.scoringBinding)) throw new Error('Learn execution receipt mismatch')
    if (opportunity.authoritativeAttemptId) {
      if (execution.authoritativeAttemptId !== opportunity.authoritativeAttemptId) throw new Error('Learn receipt already consumed')
      return opportunity.authoritativeAttemptId
    }
    if (phaseDEnabled) {
      const existingBySubmission = await ctx.db.query('masteryAttempts')
        .withIndex('by_userId_and_idempotencyKey', q => q.eq('userId', args.tokenIdentifier).eq('idempotencyKey', `submission:${response._id}`))
        .unique()
      if (existingBySubmission) {
        if (existingBySubmission.submissionId !== response._id || existingBySubmission.assessmentOpportunityId !== opportunity._id) {
          throw new Error('Learn submission attempt binding mismatch')
        }
        if (execution.authoritativeAttemptId && execution.authoritativeAttemptId !== existingBySubmission._id) {
          throw new Error('Learn receipt already consumed')
        }
        return existingBySubmission._id
      }
    }
    const isR5SealedCommit = response.scoringBinding.kind === 'model'
      && response.scoringBinding.scorerVersion === OPEN_WEIGHT_R5_SCORER_VERSION
    const policy = isR5SealedCommit
      ? { version: LEARN_V2_SCORER_IDENTITY_POLICY_VERSION, verifiedModelAliases: [] }
      : response.scoringBinding.kind === 'model'
        ? (await getLearnMeasurementScorer(response.scoringBinding)).registry.identityPolicy
        : { version: LEARN_V2_SCORER_IDENTITY_POLICY_VERSION, verifiedModelAliases: [] }
    const receipt = receiptFields(execution)
    if (!isLearnScoringReceiptCommittable(receipt, policy) || !receipt.verdict || job.status !== 'running'
      || !job.leaseToken || receipt.leaseIdentityHash !== await privacyDigest(job.leaseToken)) throw new Error('Learn verified receipt required')
    if (isR5SealedCommit && response.scoringBinding.kind === 'model') {
      assertSealedR5ExecutionProvenance(response.scoringBinding.requestedModel, job, execution, receipt)
    }
    if (!await verifyUncommittedLearnScoringReceipt({ input, execution })) {
      throw new Error('Learn verified receipt required')
    }
    const scorePercent = receipt.verdict.scorePercent
    let essentialEvaluation: ReturnType<typeof evaluateEssentialMasteryPass> | null = null
    if (response.scoringBinding.kind === 'deterministic') {
      const expected = await deterministicLearnScoringReceipt(input, receipt)
      if (scorerCanonicalJson(expected.verdict) !== scorerCanonicalJson(receipt.verdict)) throw new Error('Learn deterministic receipt mismatch')
    } else {
      if (scoreCriteria(input.scoringInput.rubric.criteria, receipt.verdict.criterionResults) !== scorePercent) throw new Error('Learn rubric receipt mismatch')
      const isV2Rubric = response.assessmentContractVersion === LEARN_V2_ASSESSMENT_V2_VERSION
        || (response.assessmentPins.kind === 'session_application'
          && response.assessmentPins.rubricVersion === LEARN_V2_ASSESSMENT_V2_VERSION)
      if (isR5SealedCommit || isV2Rubric) {
        const rubric = JSON.parse(input.rubricSnapshot) as Parameters<typeof toEssentialCriteriaSpecs>[0]
        const specs = toEssentialCriteriaSpecs(rubric)
        if (isV2Rubric && !specs.some(spec => spec.essential === true)) {
          throw new Error('Learn scoring rubric essential criteria unavailable')
        }
        essentialEvaluation = evaluateEssentialMasteryPass(specs, receipt.verdict.criterionResults, LEARN_V2_MASTERY_THRESHOLD)
        if (
          isR5SealedCommit
            ? execution.allEssentialCriteriaMet !== essentialEvaluation.allEssentialCriteriaMet
            : execution.allEssentialCriteriaMet !== undefined && execution.allEssentialCriteriaMet !== essentialEvaluation.allEssentialCriteriaMet
        ) {
          throw new Error('Learn verified receipt required')
        }
      }
    }
    const effectiveScorePercent = essentialEvaluation && !essentialEvaluation.passed
      ? Math.min(scorePercent, LEARN_V2_MASTERY_THRESHOLD - 1)
      : scorePercent
    const { record } = await getScopedMasteryRecord(ctx, args.tokenIdentifier, response.blueprintRevisionId, response.objectiveId)
    const previousState = record?.state ?? 'unseen'
    const kind = opportunity.purpose.kind
    if (kind === 'calibration') {
      const learningVoid = await ctx.db.get(response.learningVoidId)
      if (learningVoid?.status !== 'calibration') throw new Error('Blueprint is not in calibration')
      const attempts = await ctx.db.query('masteryAttempts').withIndex('by_userId_and_blueprintRevisionId_and_kind', q =>
        q.eq('userId', args.tokenIdentifier).eq('blueprintRevisionId', response.blueprintRevisionId).eq('kind', 'calibration')).take(8)
      if (!isLegacyTeachingAllowed(attempts.map(row => row.teachingExecutionRef))) throw new Error('Blueprint is not in calibration')
      if (attempts.length >= 7 || attempts.some(row => row.objectiveId === response.objectiveId)) throw new Error('Calibration objective already attempted or inventory exhausted')
    }
    const measured = kind === 'measurement_cold' || kind === 'measurement_delayed'
    const delayed = kind === 'measurement_delayed' || kind === 'retained_transfer'
    const attemptTimezone = response.masteryAtAcceptance!.performanceTimezone
    const attemptLocalDate = localDateAt(response.acceptedAt, attemptTimezone)
    const clean = response.validitySnapshot.status === 'valid' && response.currentEligibility === 'eligible'
    const retainedEligible = !delayed || response.masteryAtAcceptance !== undefined && isLearnRetainedPromotionTimeEligible({
      previousState: response.masteryAtAcceptance.state, acceptedAt: response.acceptedAt,
      firstIndependentLocalDate: response.masteryAtAcceptance.firstIndependentLocalDate,
      firstIndependentTimezone: response.masteryAtAcceptance.firstIndependentTimezone })
      && isLearnRetainedPromotionTimeEligible({ previousState, acceptedAt: response.acceptedAt,
        firstIndependentLocalDate: record?.firstIndependentLocalDate ?? null, firstIndependentTimezone: record?.firstIndependentTimezone ?? null })
    const masteryEligible = clean && response.validitySnapshot.masteryEligible && retainedEligible
    const pins = response.contextPins
    const [phaseDSession, phaseDVoid] = phaseDEnabled
      ? await Promise.all([
          pins.kind === 'session' ? getLearnSession(ctx, pins.studySessionId) : Promise.resolve(null),
          ctx.db.get(response.learningVoidId),
        ])
      : [null, null]
    const phaseDActive = phaseDEnabled && isProspectivePhaseDOpportunity(opportunity, response, phaseDSession, phaseDVoid)
    const phaseDOutcome = phaseDActive
      ? derivePhaseDScoredMasteryOutcome({
          kind,
          scorePercent: effectiveScorePercent,
          previousState,
          assistanceSnapshot: response.assistanceSnapshot,
          validitySnapshot: response.validitySnapshot,
          currentEligibility: response.currentEligibility,
          retainedTimeEligible: retainedEligible,
          firstIndependentLocalDate: record?.firstIndependentLocalDate,
          attemptLocalDate,
        })
      : null
    const legacyOutcome = phaseDActive
      ? null
      : (measured
          ? deriveEligibleMeasurementMastery({ kind, scorePercent: effectiveScorePercent, previousState,
              measurementEligible: clean && response.validitySnapshot.measurementEligible, masteryEligible,
              firstIndependentLocalDate: record?.firstIndependentLocalDate, attemptLocalDate })
          : masteryEligible
            ? deriveMastery({ kind, scorePercent: effectiveScorePercent, previousState,
                assisted: response.assistanceSnapshot.state !== 'unassisted', firstIndependentLocalDate: record?.firstIndependentLocalDate, attemptLocalDate })
            : null)
    const outcome = phaseDActive ? phaseDOutcome : legacyOutcome
    const now = Date.now()
    const masteryRecordRevision = outcome ? (record?.recordRevision ?? 0) + 1 : record?.recordRevision ?? 0
    const identity = receipt.observedIdentity
    const phaseDObjective = phaseDActive ? await ctx.db.get(response.objectiveId) : null
    const priorInstructionPin = phaseDActive && pins.kind === 'session'
      ? await buildPriorInstructionPin(ctx, args.tokenIdentifier, {
          studySessionId: pins.studySessionId,
          sessionContentId: pins.sessionContentId,
          contentRevision: pins.contentRevision,
          blueprintRevisionId: response.blueprintRevisionId,
          objectiveId: response.objectiveId,
          assessmentPins: response.assessmentPins,
          pinnedAt: now,
        })
      : undefined
    const calibrationRevocation = phaseDActive && phaseDOutcome
      ? evaluateCalibrationCreditRevocation({
          attemptKind: kind,
          previousState,
          priorSchedulingPriority: record?.schedulingPriority,
          assisted: response.assistanceSnapshot.state === 'assisted',
          remediationTriggered: Boolean(phaseDOutcome.remediation),
          session: phaseDSession,
          objectiveEstimatedMinutes: phaseDObjective?.estimatedMinutes,
        })
      : null
    const common = { userId: args.tokenIdentifier, blueprintRevisionId: response.blueprintRevisionId, objectiveId: response.objectiveId,
      attemptedAt: response.acceptedAt, acceptedAt: response.acceptedAt, scoreCommittedAt: now, attemptLocalDate, attemptTimezone,
      idempotencyKey: `submission:${response._id}`, requestFingerprint: response.payloadDigest, serverScorePercent: scorePercent,
      submissionId: response._id, assessmentOpportunityId: opportunity._id, scoringExecutionId: execution._id,
      scoringBinding: response.scoringBinding, assessmentPins: response.assessmentPins, assistanceSnapshot: response.assistanceSnapshot,
      validitySnapshot: response.validitySnapshot, usedHint: response.assistanceSnapshot.substantiveHintUsedAt !== null,
      usedReveal: response.assistanceSnapshot.answerRevealedAt !== null, confidence: response.confidence,
      requestedScorerModel: response.scoringBinding.kind === 'model' ? response.scoringBinding.requestedModel : null,
      returnedScorerModel: identity.status === 'deterministic' ? null : identity.returnedScorerModel,
      scorerVersion: response.scoringBinding.kind === 'model' ? response.scoringBinding.scorerVersion : response.scoringBinding.engineVersion,
      ...(isR5SealedCommit
        ? {
            scorerEpoch: execution.scorerEpoch!,
            scorerModel: execution.scorerPrimaryModel!,
            scorerGuardModel: execution.scorerGuardModel!,
            guardResponseId: execution.guardResponseId!.trim(),
            ...(execution.scorerTieBreakerModel ? { scorerTieBreakerModel: execution.scorerTieBreakerModel } : {}),
            ...(execution.tieBreakerResponseId ? { tieBreakerResponseId: execution.tieBreakerResponseId.trim() } : {}),
          }
        : {}),
      ...(essentialEvaluation ? { allEssentialCriteriaMet: essentialEvaluation.allEssentialCriteriaMet } : {}),
      criterionResultsJson: JSON.stringify(receipt.verdict.criterionResults), misconceptionTagsJson: JSON.stringify(receipt.verdict.misconceptionTags),
      masteryStateBefore: previousState, masteryStateAfter: outcome?.state ?? previousState,
      ...(phaseDActive
        ? {
            assistancePolicyVersion: resolveOpportunityAssistancePolicyVersion(response.assistanceSnapshot.policyVersion),
            ...(phaseDOutcome
              ? {
                  masteryTransitionV2: {
                    version: phaseDOutcome.transitionVersion,
                    event: phaseDOutcome.event,
                    reason: phaseDOutcome.reason,
                    readinessAttemptAction: phaseDOutcome.readinessAttemptAction,
                    revokesReadiness: phaseDOutcome.revokesReadiness,
                  },
                }
              : {}),
            ...(priorInstructionPin ? { priorInstructionPin } : {}),
          }
        : {
            masteryTransitionVersion: 'learn-v2.mastery-transition.v1' as const,
            masteryTransitionReason: legacyOutcome?.reason,
          }),
      masteryRecordRevision, result: outcome?.state ?? previousState,
      ...(pins.kind === 'session' ? { studySessionId: pins.studySessionId, sessionContentId: pins.sessionContentId, studyPlanRevisionId: pins.studyPlanRevisionId } : {}),
    }
    ctx = await withStoredPilotMembership(ctx, response)
    let attemptId: Id<'masteryAttempts'>
    if (measured && response.assessmentPins.kind === 'measurement') {
      attemptId = await ctx.db.insert('masteryAttempts', { ...common, ...(kind === 'measurement_delayed' ? { kind, horizonDays: opportunity.horizonDays! } : { kind }),
        measurementStorage: { version: 'learn-v2.measurement-storage.v1', scope: { scopeKind: 'v2', learningVoidId: response.learningVoidId,
          blueprintRevisionId: response.blueprintRevisionId, objectiveId: response.objectiveId, blueprintRecordRevision: response.blueprintRecordRevision,
          assessmentContractVersion: response.assessmentContractVersion, assessmentContractDigest: response.assessmentContractDigest, depth: response.depth, contextPins: pins },
          assessmentOpportunityId: opportunity._id, submissionId: response._id, executionId: execution._id, itemPins: response.assessmentPins.itemPins,
          scoringBinding: response.scoringBinding, assistanceSnapshot: response.assistanceSnapshot, validitySnapshot: response.validitySnapshot,
          acceptedAt: response.acceptedAt, scoreCommittedAt: now, requestedScorerModel: common.requestedScorerModel, returnedScorerModel: common.returnedScorerModel,
          ...(opportunity.firstCheckClaim ? { firstCheckClaim: opportunity.firstCheckClaim, checkSequence: opportunity.checkSequence } : {}) } })
    } else if (!measured) attemptId = await ctx.db.insert('masteryAttempts', { ...common, kind })
    else throw new Error('Learn measurement pins unavailable')
    const requiresPhaseDRemediation = Boolean(phaseDActive && (phaseDOutcome?.remediation || calibrationRevocation?.invalidated))
    const remedialCause = requiresPhaseDRemediation && phaseDOutcome
      ? buildTypedRemedialCause({
          kind: phaseDOutcome.remedialCauseKind ?? 'calibration_nonqualifying',
          attemptId,
          assessmentOpportunityId: opportunity._id,
          submissionId: response._id,
          scorePercent,
          assisted: response.assistanceSnapshot.state === 'assisted',
          criterionResults: receipt.verdict.criterionResults,
          misconceptionTags: receipt.verdict.misconceptionTags,
          recordedAt: now,
        })
      : undefined
    if (remedialCause) {
      await ctx.db.patch(attemptId, { remedialCause })
    }
    if (phaseDActive && phaseDOutcome && calibrationRevocation?.invalidated && pins.kind !== 'calibration') {
      await ctx.db.insert('learnPlanAuditEvents', {
        userId: args.tokenIdentifier,
        learningVoidId: response.learningVoidId,
        studyPlanRevisionId: pins.studyPlanRevisionId,
        ...(pins.kind === 'session' ? { studySessionId: pins.studySessionId } : {}),
        reasonCode: 'calibration_credit_invalidated',
        details: JSON.stringify({
          attemptId,
          objectiveId: response.objectiveId,
          reasonCode: calibrationRevocation.reasonCode,
          restoreMinutes: calibrationRevocation.restoreMinutes,
          previousState,
          nextState: phaseDOutcome.state,
        }),
        createdAt: now,
      })
    }
    await settleAdaptiveProductReservation(ctx, job, false, now)
    await ctx.db.patch(execution._id, {
      authoritativeAttemptId: attemptId,
      committedAt: now,
      ...(essentialEvaluation && execution.allEssentialCriteriaMet === undefined
        ? { allEssentialCriteriaMet: essentialEvaluation.allEssentialCriteriaMet }
        : {}),
    })
    await ctx.db.patch(job._id, { status: 'succeeded', leaseToken: undefined, leaseExpiresAt: undefined, revision: job.revision + 1, updatedAt: now })
    let opportunityPassed = essentialEvaluation ? essentialEvaluation.passed : scorePercent >= 80
    if (
      HAS_PHASE_E_CAPABILITIES
      && LEARN_PHASE_E_CAPABILITIES.masteryLadder
      && isPhaseEMasteryLadderEpochRef(opportunity.teachingExecutionRef)
      && response.assessmentPins.kind !== 'measurement'
      && response.scoringBinding.kind !== 'deterministic'
      && (response.assessmentPins.kind !== 'session_application' || response.assessmentPins.rubricVersion === LEARN_V2_ASSESSMENT_V2_VERSION)
    ) {
      const ladderObjective = phaseDObjective ?? await ctx.db.get(response.objectiveId)
      if (
        ladderObjective?.assessmentContract
        && typeof ladderObjective.assessmentContract !== 'string'
        && ladderObjective.assessmentContract.version === LEARN_V2_ASSESSMENT_V2_VERSION
      ) {
        opportunityPassed = evaluateLearnV2AssessmentV2Pass({
          contract: ladderObjective.assessmentContract,
          criterionResults: receipt.verdict.criterionResults,
          scorePercent,
        }).passed
      }
    }
    await ctx.db.patch(opportunity._id, { authoritativeAttemptId: attemptId, phase: opportunityPassed ? 'scored_pass' : 'scored_fail', revision: opportunity.revision + 1 })
    if (LEARN_MEASUREMENT_CAPABILITIES.responses) await stampPostSealTeachingAttempt(ctx, opportunity, attemptId)
    let followUp: { sessionId: Id<'studySessions'>, scheduledStartAt: number } | null = null
    if (outcome && kind !== 'calibration' && pins.kind !== 'calibration') {
      const plan = await ctx.db.get(pins.studyPlanRevisionId)
      const objective = phaseDObjective ?? await ctx.db.get(response.objectiveId)
      const blueprint = await ctx.db.get(response.blueprintRevisionId)
      const voidRow = await ctx.db.get(response.learningVoidId)
      const links = await ctx.db.query('learnResponseEvidenceLinks').withIndex('by_userId_and_submissionId', q => q.eq('userId', args.tokenIdentifier).eq('submissionId', response._id)).take(65)
      if (!plan || !objective || !blueprint || !voidRow || links.length > 64) throw new Error('Learn follow-up scope unavailable')
      const sourceIds = links.flatMap(row => row.dependency.kind === 'snapshot' ? [row.dependency.sourceSnapshotId] : [])
      if (phaseDActive && phaseDOutcome && calibrationRevocation) {
        const activePlan = await requireLearnActiveWorkPlan(ctx, args.tokenIdentifier, plan, opportunity)
        const routed = await routeScoredFollowUpObligation(ctx, {
          userId: args.tokenIdentifier,
          plan: activePlan,
          objective,
          blueprint,
          voidRow,
          attemptId,
          outcome: phaseDOutcome,
          calibrationRevocation,
          now,
          timezone: attemptTimezone,
          firstIndependentLocalDate: phaseDOutcome.setFirstIndependent ? attemptLocalDate : record?.firstIndependentLocalDate,
          scheduleContentGeneration: async (sessionId, idempotencyKey) => {
            await schedulePhaseDFollowUpContentGeneration(ctx, {
              userId: args.tokenIdentifier,
              plan: activePlan,
              objective,
              blueprint,
              voidRow,
              attemptId,
              sessionId,
              idempotencyKey,
              sourceIds,
              now,
            })
          },
        })
        if (routed.status === 'placed') {
          followUp = { sessionId: routed.sessionId, scheduledStartAt: routed.scheduledStartAt }
        }
      } else {
        followUp = await createFollowUp(ctx, { userId: args.tokenIdentifier, scope: { plan, objective, blueprint, voidRow }, work: opportunity, testOnly: true,
          attemptId, outcome, now, timezone: attemptTimezone, firstIndependentLocalDate: outcome.setFirstIndependent ? attemptLocalDate : record?.firstIndependentLocalDate,
          sourceIds })
      }
    }
    if (outcome) {
      await observePilotTodayRouteLoss(ctx, args.tokenIdentifier)
      await transitionScopedMasteryRecord(ctx, {
        userId: args.tokenIdentifier,
        blueprintRevisionId: response.blueprintRevisionId,
        objectiveId: response.objectiveId,
        historyAttemptId: attemptId,
        ...(phaseDActive && phaseDOutcome ? { readinessAttemptAction: phaseDOutcome.readinessAttemptAction } : {}),
        transition: {
          state: outcome.state,
          recordRevision: masteryRecordRevision,
          schedulingPriority: (outcome.remediation || Boolean(calibrationRevocation?.invalidated))
            ? 'remediation'
            : outcome.state === 'provisionally_known'
              ? 'deprioritized'
              : 'standard',
          nextReviewAt: followUp?.scheduledStartAt,
          remediationAttemptId: (outcome.remediation || Boolean(calibrationRevocation?.invalidated)) ? attemptId : undefined,
          ...(phaseDActive ? { remedialCause: requiresPhaseDRemediation ? remedialCause : undefined } : {}),
          ...(phaseDActive && priorInstructionPin ? { priorInstructionPin } : {}),
          lastAttemptAt: response.acceptedAt,
          lastAttemptId: attemptId,
          ...(outcome.setFirstIndependent ? { firstIndependentPassAt: response.acceptedAt, firstIndependentLocalDate: attemptLocalDate, firstIndependentTimezone: attemptTimezone } : {}),
          updatedAt: now,
        },
      })
      if (!measured && kind !== 'calibration' && pins.kind === 'session') {
        const session = phaseDSession ?? await getLearnSession(ctx, pins.studySessionId)
        if (session && session.status !== 'completed' && session.status !== 'cancelled' && session.status !== 'missed') {
          await patchLearnSession(ctx, session._id, { status: 'completed', revision: session.revision + 1 })
        }
      }
      await observePilotTodayRouteLoss(ctx, args.tokenIdentifier)
    }
    else if (phaseDActive && !measured && kind !== 'calibration' && pins.kind === 'session') {
      const session = phaseDSession ?? await getLearnSession(ctx, pins.studySessionId)
      if (session && session.status !== 'completed' && session.status !== 'cancelled' && session.status !== 'missed') {
        await patchLearnSession(ctx, session._id, { status: 'completed', revision: session.revision + 1 })
      }
    }
    if (phaseDActive) {
      await settleOpportunityProtectedWorkAndObligations(ctx, {
        userId: args.tokenIdentifier,
        opportunity,
        submissionId: response._id,
        sessionContentId: pins.kind === 'session' ? pins.sessionContentId : undefined,
        terminalDisposition: opportunityPassed ? 'scored_pass' : 'scored_fail',
        now,
      })
    }
    const protocol = getFrozenLearnMeasurementProtocol()
    const assignment = opportunity.assignmentId ? await ctx.db.get(opportunity.assignmentId) : null
    const epoch = assignment?.epoch ?? protocol?.epoch
    if (epoch && kind !== 'calibration') {
      const configuration = await deriveLearnScorerConfiguration(response.scoringBinding)
      const item = response.assessmentPins.kind === 'measurement' ? response.assessmentPins.itemPins : null
      await appendLearnMeasurementFact(ctx, args.tokenIdentifier, { epoch, learningVoidId: response.learningVoidId, occurredAt: now,
        fact: { kind: 'score', submissionId: response._id, attemptId, executionId: execution._id, scorePercent, scoreCommittedAt: now,
          snapshot: { submissionId: response._id, attemptId, executionId: execution._id, kind, acceptedAt: response.acceptedAt,
            scoreCommittedAt: now, scorePercent, thresholdPercent: 80, caseId: item?.caseId ?? (response.assessmentPins.kind !== 'measurement' ? response.assessmentPins.caseId : '' as Id<'learnAssessmentCases'>),
            itemId: item?.itemId ?? null, familyRevision: item?.familyRevision ?? null, formLabel: item ? learnMeasurementItemPinsSchema.parse(item).formLabel : null,
            ...configuration, observedModel: common.returnedScorerModel, observedUpstream: identity.status === 'deterministic' ? null : identity.servingProvider,
            identityVersion: LEARN_V2_SCORER_IDENTITY_POLICY_VERSION, identityStatus: identity.status, comparisonContractDigest: response.assessmentContractDigest,
            supportManifestDigest: item?.supportManifestDigest ?? (response.assessmentPins.kind !== 'measurement' ? response.assessmentPins.supportManifestDigest : ''),
            assistanceState: response.assistanceSnapshot.state, assistancePolicyVersion: response.assistanceSnapshot.policyVersion,
            validityStatus: clean ? response.validitySnapshot.status : 'excluded', exclusionReasons: clean ? response.validitySnapshot.exclusionReasons : [...new Set([...response.validitySnapshot.exclusionReasons, 'current_integrity_excluded'])],
            measurementEligible: clean && response.validitySnapshot.measurementEligible, masteryEligible,
            evidenceAvailable: true, pasteObserved: response.assistanceSnapshot.pasteObserved, focusLossObserved: response.assistanceSnapshot.focusLossObserved,
            instrumentationVersion: response.assistanceSnapshot.instrumentationVersion, masteryStateBefore: previousState, masteryStateAfter: outcome?.state ?? previousState } } })
      // freezeFirstIndependentClaimForOwner (learnV2Measurement.ts) and downstream
      // postSealSessionRevisionMatches (learnV2AssessmentDisclosure.ts) enforce v1-only basis pins
      // (masteryTransitionVersion === 'learn-v2.mastery-transition.v1' and session-wide assistance v1),
      // so prospective Phase D v2 attempts skip v1 claim freezing here.
      if (!phaseDActive && outcome?.setFirstIndependent && response.assistanceSnapshot.state === 'unassisted') await freezeFirstIndependentClaimForOwner(ctx, args.tokenIdentifier, { basisAttemptId: attemptId,
        ...(assignment?.status === 'admitted' ? { assignmentId: assignment._id } : {}) })
      await writeMeasurementOpportunityFact(ctx, { userId: args.tokenIdentifier, epoch, learningVoidId: response.learningVoidId }, (await ctx.db.get(opportunity._id))!)
    }
    const eventBasis = { kind, gradingStatus: 'scored' as const, scorePercent: effectiveScorePercent, assistanceSnapshot: response.assistanceSnapshot,
      validitySnapshot: response.validitySnapshot, masteryStateBefore: previousState, masteryStateAfter: outcome?.state ?? previousState }
    for (const eventType of ['representative_pass', 'representative_fail', 'retained'] as const) {
      if (!clean || !canEmitLearnMeasurementOutcomeEvent(eventType, eventBasis)) continue
      await writeLearnMeasurementEvent(ctx, args.tokenIdentifier, { taxonomyVersion: LEARN_MEASUREMENT_EVENT_TAXONOMY_VERSION,
        eventType, eventVersion: `${eventType}.v2`, sourceVersion: 'learn-v2.sealed-scoring.v1', contractVersion: opportunity.eligibilityPolicyVersion,
        occurredAt: now, learningVoidId: response.learningVoidId, blueprintRevisionId: response.blueprintRevisionId, objectiveId: response.objectiveId,
        assessmentOpportunityId: opportunity._id, submissionId: response._id, attemptId, measurementEligible: response.validitySnapshot.measurementEligible,
        masteryEligible, ...(opportunity.horizonDays ? { horizonDays: opportunity.horizonDays } : {}),
        ...(pins.kind === 'session' && pins.canvas ? { threadId: pins.canvas.threadId, activityId: pins.canvas.activityId } : {}),
        metadata: { masteryState: outcome?.state ?? previousState, ...(response.assistanceSnapshot.state === 'unknown' ? {} : { assistanceLevel: response.assistanceSnapshot.answerRevealedAt !== null ? 'reveal' as const
          : response.assistanceSnapshot.state === 'assisted' ? 'hint' as const : 'none' as const }) } })
    }
    if (HAS_PHASE_E_CAPABILITIES && (LEARN_PHASE_E_CAPABILITIES.fsrsReviewClock || LEARN_PHASE_E_CAPABILITIES.masteryLadder)) {
      await dispatchPhaseEMasteryAttemptPostCommit(ctx, {
        userId: args.tokenIdentifier,
        learningVoidId: response.learningVoidId,
        blueprintRevisionId: response.blueprintRevisionId,
        objectiveId: response.objectiveId,
        submissionId: response._id,
        attemptId,
        assessmentOpportunityId: opportunity._id,
        ...(response.assessmentPins.kind === 'measurement'
          ? { caseId: response.assessmentPins.itemPins.caseId }
          : response.assessmentPins.kind === 'session_application'
            ? { caseId: response.assessmentPins.caseId }
            : {}),
        acceptedAtUtcMs: response.acceptedAt,
        scoreCommittedAtUtcMs: now,
        passed: opportunityPassed,
        timezone: attemptTimezone,
      })
    }
    return attemptId
  },
})

export const submitMasteryAttempt = action({
  args: { ...masteryAttemptArgs, assessmentOpportunityId: v.optional(v.id('learnAssessmentOpportunities')) }, returns: masteryAttemptReturnValidator,
  handler: async (ctx, { assessmentOpportunityId, ...args }): Promise<MasteryAttemptActionResult> => {
    const identity = await ctx.auth.getUserIdentity()
    if (!identity) throw new Error('Learn V2 access denied')
    return await submitMasteryAttemptForOwner(ctx, identity.tokenIdentifier, args, { assessmentOpportunityId })
  },
})

export const legacyMasteryAttemptArgs = {
    tokenIdentifier: v.string(), studySessionId: v.id('studySessions'), expectedSessionRevision: v.number(), expectedContentRevision: v.number(), expectedPlanRecordRevision: v.number(), expectedBlueprintRecordRevision: v.number(),
    response: v.string(), confidence: v.number(), idempotencyKey: v.string(), scorerVerdict: scorerVerdictValidator,
    scoringJobId: v.optional(v.id('learnJobs')), scoringLeaseToken: v.optional(v.string()), providerResponseId: v.optional(v.string()),
    guardResponseId: v.optional(v.string()), tieBreakerModel: v.optional(v.string()), tieBreakerResponseId: v.optional(v.string()),
    scoredSourceSnapshotIds: v.optional(v.array(v.id('learnSourceSnapshots'))),
    scoredContentRevisionPins: v.optional(v.array(v.object({ claimId: v.string(), supportId: v.string(), sourceExcerptId: v.string(), sourceSnapshotId: v.string(), sourceRevisionNumber: v.number(), sourceRecordRevision: v.number(), sourceRevision: v.union(v.string(), v.null()), excerptLocator: v.string(), verifierVersion: v.string() }))),
  }
const legacyMasteryAttemptValidator = v.object(legacyMasteryAttemptArgs)

export async function recordLegacyMasteryAttemptForOwner(ctx: MutationCtx, args: Infer<typeof legacyMasteryAttemptValidator>) {
    if (!(await hasLearnV2Access(ctx, args.tokenIdentifier))) throw new Error('Learn V2 access denied')
    validateAttemptRequest(args)
    const isR5Verdict = args.scorerVerdict.scorerVersion === OPEN_WEIGHT_R5_SCORER_VERSION
    if (
      (args.scorerVerdict.scorerVersion !== LEARN_V2_MASTERY_SCORER_VERSION && !isR5Verdict)
      || args.scorerVerdict.misconceptionTags.length > MAX_MISCONCEPTIONS
      || args.scorerVerdict.verifierVersions.length > MAX_SOURCES
    ) throw new Error('Server scorer verdict is invalid')
    if (args.scorerVerdict.criterionResults.length < 1 || args.scorerVerdict.criterionResults.length > 8
      || args.scorerVerdict.criterionResults.some(row => !row.key.trim() || row.key.length > 64)
      || args.scorerVerdict.misconceptionTags.some(tag => !ADAPTIVE_MISCONCEPTION_TAGS.includes(tag as never))
      || new Set(args.scorerVerdict.misconceptionTags).size !== args.scorerVerdict.misconceptionTags.length
      || args.scorerVerdict.verifierVersions.some(version => !version.trim() || version.length > 200)
      || new Set(args.scorerVerdict.verifierVersions).size !== args.scorerVerdict.verifierVersions.length) throw new Error('Server scorer verdict is invalid')
    const requestFingerprintValue = await requestFingerprints(args)
    if ((args.scoringJobId === undefined) !== (args.scoringLeaseToken === undefined)) throw new Error('Mastery scoring command is invalid')
    const scoringJob = args.scoringJobId && await ctx.db.get(args.scoringJobId)
    if (args.scoringJobId && (!scoringJob || scoringJob.userId !== args.tokenIdentifier || scoringJob.type !== SCORING_JOB_TYPE || !isLegacyTeachingAllowed([scoringJob.teachingExecutionRef]) || scoringJob.status !== 'running' || scoringJob.leaseToken !== args.scoringLeaseToken || !await fingerprintMatches(scoringJob.requestFingerprint, requestFingerprintValue))) throw new Error('Mastery scoring command is invalid')
    if (scoringJob && (!args.scoredSourceSnapshotIds?.length || !args.scoredContentRevisionPins?.length)) throw new Error('Mastery scoring evidence pins are unavailable')
    const jobIsR5 = scoringJob?.scorerEpoch === OPEN_WEIGHT_R5_SCORER_EPOCH
    if (isR5Verdict !== jobIsR5) throw new Error('Server scorer verdict is invalid')
    if (isR5Verdict) {
      if (
        !scoringJob
        || args.scorerVerdict.scorerEpoch !== OPEN_WEIGHT_R5_SCORER_EPOCH
        || !scoringJob.providerModel?.trim()
        || !scoringJob.providerGuardModel?.trim()
        || !args.providerResponseId?.trim()
        || !args.guardResponseId?.trim()
        || args.guardResponseId.trim() === args.providerResponseId.trim()
      ) {
        throw new Error('Server scorer verdict is invalid')
      }
      if (args.tieBreakerModel !== undefined || args.tieBreakerResponseId !== undefined) {
        if (
          !args.tieBreakerModel?.trim()
          || args.tieBreakerModel !== scoringJob.providerTieBreakerModel
          || !args.tieBreakerResponseId?.trim()
          || args.tieBreakerResponseId.trim() === args.providerResponseId.trim()
          || args.tieBreakerResponseId.trim() === args.guardResponseId.trim()
        ) {
          throw new Error('Server scorer verdict is invalid')
        }
      }
    }
    const prior = await ctx.db.query('masteryAttempts').withIndex('by_userId_and_idempotencyKey', q => q.eq('userId', args.tokenIdentifier).eq('idempotencyKey', args.idempotencyKey)).unique()
    if (prior) {
      if (!isLegacyTeachingAllowed([prior.teachingExecutionRef])) throw new Error('Study session not found')
      if (!await fingerprintMatches(prior.requestFingerprint, requestFingerprintValue)) throw new Error('Idempotency key was already used for a different request')
      const currentRecord = prior.blueprintRevisionId ? (await getScopedMasteryRecord(ctx, args.tokenIdentifier, prior.blueprintRevisionId, prior.objectiveId)).record : null
      return { attemptId: prior._id, scorePercent: prior.serverScorePercent, state: prior.result, nextReviewAt: currentRecord?.lastAttemptId === prior._id ? currentRecord.nextReviewAt ?? null : null, feedback: feedback(prior), replayed: true }
    }
    const scope = await legacyScoringScope(ctx, args.tokenIdentifier, args.studySessionId)
    if (scoringJob?.providerProductPolicyVersion) {
      const activity = scoringJob.adaptiveActivityId && await ctx.db.get(scoringJob.adaptiveActivityId)
      if (!activity || !scoringJob.adaptiveThreadId || !scoringJob.providerPilotManifestVersion
        || process.env.LEARN_ADAPTIVE_V2_PILOT_MANIFEST !== scoringJob.providerPilotManifestVersion
        || scoringJob.providerReservationStatus !== 'outstanding' || (scoringJob.leaseExpiresAt ?? 0) <= Date.now()) throw new Error('Adaptive scoring reply requires reconciliation')
      const authority = await adaptiveScoringAuthority(ctx, args.tokenIdentifier, scope, {
        threadId: scoringJob.adaptiveThreadId, activityId: activity.activityId, manifestVersion: scoringJob.providerPilotManifestVersion,
      }, undefined, scoringJob)
      if (!authority.allowed || authority.activity.scoringJobId !== scoringJob._id) throw new Error('Adaptive scoring reply requires reconciliation')
    }
    if (scope.session.status !== 'in_progress' || scope.session.revision !== args.expectedSessionRevision || scope.content.revision !== args.expectedContentRevision || scope.session.startedSessionContentRevision !== scope.content.revision || scope.planRecordRevision !== args.expectedPlanRecordRevision || scope.blueprint.recordRevision !== args.expectedBlueprintRecordRevision) throw new Error('Started session revision conflict')
    const rubric = legacyRubric(scope.content.assessmentRubricSnapshot)
    if (canonicalJson(rubric) !== canonicalJson(scope.objective.assessmentContract)) throw new Error('Started session rubric is no longer pinned to the objective')
    const scorePercent = scoreCriteria(rubric.criteria, args.scorerVerdict.criterionResults)
    const { allEssentialCriteriaMet, effectiveScorePercent } = evaluateSessionVerdict(rubric, args.scorerVerdict, scorePercent)
    const storedControlledFeedback = projectControlledFeedback({
      criteria: LEARN_MEASUREMENT_CAPABILITIES.responses ? [] : rubric.criteria.map(row => ({ key: row.key, label: row.description?.trim() || row.key })),
      outcomes: LEARN_MEASUREMENT_CAPABILITIES.responses ? [] : args.scorerVerdict.criterionResults,
      misconceptionTags: args.scorerVerdict.misconceptionTags,
    })
    const publicFeedback = LEARN_MEASUREMENT_CAPABILITIES.responses
      ? storedControlledFeedback
      : projectControlledFeedback({ criteria: [], outcomes: [], misconceptionTags: args.scorerVerdict.misconceptionTags })
    const evidence = await exactContentEvidence(ctx, args.tokenIdentifier, scope.content, scope.voidRow._id, scope.blueprint, scope.voidRow)
    if (canonicalJson([...args.scorerVerdict.verifierVersions].sort()) !== canonicalJson(evidence.verifierVersions)) throw new Error('Server scorer verifier pins do not match the published content')
    const scoredSourceSnapshotIds = scoringJob ? args.scoredSourceSnapshotIds! : evidence.sourceSnapshotIds
    const scoredContentRevisionPins = scoringJob ? args.scoredContentRevisionPins! : evidence.contentRevisionPins
    if (canonicalJson(scoredSourceSnapshotIds.map(String).sort()) !== canonicalJson(evidence.sourceIds)
      || canonicalJson(scoredContentRevisionPins) !== canonicalJson(evidence.contentRevisionPins)) throw new Error('Mastery scoring evidence pins do not match the published content')
    const sessionTimezone = scope.session.timezone ?? scope.plan.timezone
    if (!sessionTimezone) throw new Error('Started session timezone pin is unavailable')
    const record = (await getScopedMasteryRecord(ctx, args.tokenIdentifier, scope.blueprint._id, scope.objective._id)).record
    const kind = scope.session.placementKind === 'retained_review' ? 'retained_transfer' as const : 'independent_application' as const
    const assisted = scope.session.substantiveHintUsedAt !== undefined || scope.session.answerRevealedAt !== undefined
    const attemptTimezone = kind === 'retained_transfer' && record?.firstIndependentTimezone ? record.firstIndependentTimezone : sessionTimezone
    const { attemptedAt: now, localDate: attemptLocalDate } = masteryAttemptTime(attemptTimezone)
    const outcome = deriveMastery({ scorePercent: effectiveScorePercent, assisted, kind, previousState: record?.state, firstIndependentLocalDate: record?.firstIndependentLocalDate, attemptLocalDate })
    const masteryRecordRevision = (record?.recordRevision ?? 0) + 1
    const recordedScorerModel = scoringJob?.providerModel
      ?? resolveLearnBaselineMasteryScorerModel(scope.content.providerModel, undefined, scope.content.modelRoutingVersion)
    const r5AttemptFields = isR5Verdict && scoringJob
      ? {
          scorerEpoch: OPEN_WEIGHT_R5_SCORER_EPOCH,
          scorerGuardModel: scoringJob.providerGuardModel!,
          guardResponseId: args.guardResponseId!.trim(),
          ...(args.tieBreakerModel ? { scorerTieBreakerModel: args.tieBreakerModel } : {}),
          ...(args.tieBreakerResponseId ? { tieBreakerResponseId: args.tieBreakerResponseId.trim() } : {}),
          allEssentialCriteriaMet,
        }
      : {}
    const attemptId = await ctx.db.insert('masteryAttempts', { userId: args.tokenIdentifier, blueprintRevisionId: scope.blueprint._id, objectiveId: scope.objective._id, studySessionId: scope.session._id, sessionContentId: scope.content._id, studyPlanRevisionId: scope.plan._id, kind, activityContractVersion: 'learn-v2.mastery-attempt.v1', providerVersion: 'openrouter-via-cloudflare-ai-gateway.v1', attemptedAt: now, attemptLocalDate, attemptTimezone, idempotencyKey: args.idempotencyKey, requestFingerprint: requestFingerprintValue.digest, serverScorePercent: scorePercent, response: args.response, criterionResultsJson: JSON.stringify(args.scorerVerdict.criterionResults), misconceptionTagsJson: JSON.stringify(args.scorerVerdict.misconceptionTags), feedbackTemplateVersion: ADAPTIVE_FEEDBACK_TEMPLATE_VERSION, misconceptionTaxonomyVersion: ADAPTIVE_MISCONCEPTION_TAXONOMY_VERSION, feedbackProjectionJson: JSON.stringify(storedControlledFeedback), usedHint: scope.session.substantiveHintUsedAt !== undefined, usedReveal: scope.session.answerRevealedAt !== undefined, confidence: args.confidence, rubricVersion: rubric.version, rubricSnapshot: scope.content.assessmentRubricSnapshot, scorerVersion: args.scorerVerdict.scorerVersion, scorerModel: recordedScorerModel, ...r5AttemptFields, verifierVersionsJson: JSON.stringify(evidence.verifierVersions), sourceSnapshotIdsJson: JSON.stringify(scoredSourceSnapshotIds.map(String).sort()), contentRevisionPinsJson: JSON.stringify(scoredContentRevisionPins), sessionRevision: scope.session.revision, contentRevision: scope.content.revision, planRevision: scope.plan.revision, planRecordRevision: scope.planRecordRevision, blueprintRecordRevision: scope.blueprint.recordRevision, masteryStateBefore: outcome.previousState, masteryStateAfter: outcome.state, masteryTransitionReason: outcome.reason, masteryTransitionVersion: outcome.transitionVersion, masteryRecordRevision, result: outcome.state })
    const followUp = await createFollowUp(ctx, { userId: args.tokenIdentifier, scope, work: scope.session, attemptId, outcome, now, timezone: attemptTimezone, firstIndependentLocalDate: outcome.setFirstIndependent ? attemptLocalDate : record?.firstIndependentLocalDate, sourceIds: evidence.sourceSnapshotIds })
    const patch = { state: outcome.state, schedulingPriority: outcome.remediation ? 'remediation' as const : 'standard' as const, recordRevision: masteryRecordRevision, lastAttemptAt: now, lastAttemptId: attemptId, nextReviewAt: followUp?.scheduledStartAt, remediationAttemptId: outcome.remediation ? attemptId : undefined, ...(outcome.setFirstIndependent ? { firstIndependentPassAt: now, firstIndependentLocalDate: attemptLocalDate, firstIndependentTimezone: attemptTimezone } : {}), updatedAt: now }
    await observePilotTodayRouteLoss(ctx, args.tokenIdentifier)
    await transitionScopedMasteryRecord(ctx, { userId: args.tokenIdentifier, blueprintRevisionId: scope.blueprint._id, objectiveId: scope.objective._id, historyAttemptId: attemptId, transition: patch })
    if (scoringJob) {
      await settleAdaptiveProductReservation(ctx, scoringJob, false, now)
      const jobR5ResponsePatch = isR5Verdict
        ? {
            guardResponseId: args.guardResponseId?.trim() || undefined,
            tieBreakerResponseId: args.tieBreakerResponseId?.trim() || undefined,
          }
        : {
            ...(scoringJob.guardResponseId !== undefined ? { guardResponseId: undefined } : {}),
            ...(scoringJob.tieBreakerResponseId !== undefined ? { tieBreakerResponseId: undefined } : {}),
          }
      await ctx.db.patch(scoringJob._id, {
        status: 'succeeded',
        providerResponseId: args.providerResponseId,
        ...jobR5ResponsePatch,
        leaseToken: undefined,
        leaseExpiresAt: undefined,
        checkpoint: `attempt:${String(attemptId)}`,
        terminalReason: undefined,
        revision: scoringJob.revision + 1,
        updatedAt: now,
      })
      await projectAdaptiveFeedback(ctx, scoringJob, attemptId, storedControlledFeedback)
      await emitAdaptiveAttemptEvents(ctx, { job: scoringJob, attemptId, now, scorePercent, passed: effectiveScorePercent >= LEARN_V2_MASTERY_THRESHOLD, kind, assistanceLevel: scope.session.answerRevealedAt !== undefined ? 'reveal' : scope.session.substantiveHintUsedAt !== undefined ? 'hint' : 'none', outcome, scorerVersion: args.scorerVerdict.scorerVersion })
    }
    await patchLearnSession(ctx, scope.session, { status: 'completed', revision: scope.session.revision + 1, auditReasonCode: 'mastery_attempt_recorded' })
    await observePilotTodayRouteLoss(ctx, args.tokenIdentifier)
    await ctx.db.insert('learnPlanAuditEvents', { userId: args.tokenIdentifier, learningVoidId: scope.voidRow._id, studyPlanRevisionId: scope.plan._id, studySessionId: scope.session._id, reasonCode: 'mastery_attempt_recorded', details: JSON.stringify({ attemptId, kind, scorePercent, state: outcome.state, assisted }), createdAt: now })
    return { attemptId, scorePercent, state: outcome.state, nextReviewAt: followUp?.scheduledStartAt ?? null, feedback: publicFeedback, replayed: false }
}

export const recordMasteryAttempt = internalMutation({
  args: legacyMasteryAttemptValidator.fields,
  handler: async (ctx, args) => {
    if (!args.scoringJobId || !args.scoringLeaseToken) throw new Error('Saved submission and verified execution receipt required')
    if ((LEARN_MEASUREMENT_CAPABILITIES.responses || LEARN_MEASUREMENT_CAPABILITIES.scoring) && await ctx.db.query('learnAssessmentOpportunities').withIndex('by_userId_and_contextPins_studySessionId', q => q.eq('userId', args.tokenIdentifier).eq('contextPins.studySessionId', args.studySessionId)).first()) throw new Error('Saved submission and verified execution receipt required')
    return await recordLegacyMasteryAttemptForOwner(ctx, args)
  },
})

export async function recordAssistanceUseInTx(
  ctx: MutationCtx,
  userId: string,
  args: {
    studySessionId: Id<'studySessions'>
    expectedSessionRevision: number
    kind: 'substantive_hint' | 'answer_reveal'
  },
  guard: VersionedTeachingTxGuard,
): Promise<Infer<typeof recordAssistanceUseResultValidator> | null> {
  if (!await hasLearnV2Access(ctx, userId)) return null
  try {
    const scope = await sessionScope(ctx, userId, args.studySessionId, guard)
    const teachingRef = scope.teachingRef
    if (!teachingRef) return null
    const assessments = LEARN_MEASUREMENT_CAPABILITIES.responses
      ? await ctx.db.query('learnAssessmentOpportunities').withIndex('by_userId_and_contextPins_studySessionId', q =>
          q.eq('userId', userId).eq('contextPins.studySessionId', scope.session._id)).take(3)
      : scope.session.assessmentOpportunityId ? [await ctx.db.get(scope.session.assessmentOpportunityId)] : []
    for (const row of assessments) {
      if (!row) continue
      requireTreatmentTeachingRef(guard, {
        rawRefs: [teachingRef, row.teachingExecutionRef],
        pilotAllows: !hasStoredPilotScope(row),
      })
    }
    if (assessments.length > 2 || assessments.some(row => row?.userId !== userId
      || !row.submissionId && ['retained_transfer', 'measurement_cold', 'measurement_delayed'].includes(row.purpose.kind))) {
      throw new Error('Assessment assistance is unavailable before sealing')
    }
    if (
      isContentPublicSourceAuthorityRequired(scope.content, scope.blueprint, scope.voidRow)
      && !(await verifySessionContentPublicSourcesLive(ctx, userId, scope.content, scope.voidRow._id, {
        blueprint: scope.blueprint,
        learningVoid: scope.voidRow,
      })).ok
    ) {
      throw new Error('Requested assistance is unavailable')
    }
    const blockKind = args.kind === 'substantive_hint' ? 'faded_example' : 'worked_example'
    const blocks = await ctx.db.query('sessionContentBlocks').withIndex('by_userId_and_sessionContentId_and_order', q => q.eq('userId', userId).eq('sessionContentId', scope.content._id)).take(16)
    const matches = blocks.filter(block => block.kind === blockKind && block.content?.trim())
    if (matches.length !== 1) throw new Error('Requested assistance is unavailable')
    const assistance = { kind: args.kind, content: matches[0]!.content! }
    if (detectPrivateRubricEcho({
      rubrics: [scope.content.assessmentRubricSnapshot, scope.objective.assessmentContract],
      texts: [{ label: `assistance:${blockKind}`, text: assistance.content }],
    }).leaked) {
      return assistanceDenied(scope.session.revision)
    }
    if ((isPhaseDProgressionEnabled('today') || isPhaseDProgressionEnabled('canvas')) && isProspectivePhaseDSession(scope.session, scope.content)) {
      const openApp = assessments.find((row): row is Doc<'learnAssessmentOpportunities'> =>
        !!row && !row.submissionId && row.purpose.kind === 'independent_application' && row.phase === 'test_open' && isLiveLearnPlanWork(row))
      const linkedCanvas = await linkedAdaptiveActivityForSession(ctx, userId, scope.content._id)
      const effectiveFlow: 'today' | 'canvas' = (openApp && resolveOpportunityFlow(openApp, 'today') === 'canvas') || linkedCanvas !== null
        ? 'canvas'
        : 'today'
      if (isPhaseDProgressionEnabled(effectiveFlow)) {
        if (assessments.some(row => row?.submissionId && isLiveLearnPlanWork(row))) return assistanceDenied(scope.session.revision)
        if (effectiveFlow === 'canvas' && linkedCanvas) {
          requireTreatmentTeachingRef(guard, {
            rawRefs: [teachingRef, linkedCanvas.thread.teachingExecutionRef, linkedCanvas.activity.teachingExecutionRef],
            pilotAllows: !hasStoredPilotScope(linkedCanvas.thread) && !hasStoredPilotScope(linkedCanvas.activity),
            surface: 'canvas',
          })
        }
        if (
          effectiveFlow === 'canvas'
          && !openApp
          && (
            !linkedCanvas
            || linkedCanvas.thread.userId !== userId
            || linkedCanvas.thread.deletionStartedAt !== undefined
            || linkedCanvas.thread.lifecycle === 'ended'
            || linkedCanvas.thread.lifecycle === 'rollback'
            || linkedCanvas.thread.learningVoidId !== scope.voidRow._id
          )
        ) {
          return assistanceDenied(scope.session.revision)
        }
        const delivered = await deliverOpportunityAssistanceWithMeta(ctx, userId, {
          version: LEARN_V2_ASSISTANCE_DELIVERY_VERSION,
          studySessionId: scope.session._id,
          expectedSessionRevision: args.expectedSessionRevision,
          assessmentOpportunityId: openApp?._id,
          supportKind: args.kind === 'answer_reveal' ? 'answer_reveal' : 'faded_example',
          caseRef: matches[0]!.caseAlias ?? matches[0]!.surfaceId ?? undefined,
          idempotencyKey: `legacy-assistance:${scope.session._id}:${openApp?._id ?? 'teaching'}:${args.kind}:${args.expectedSessionRevision}`,
          flow: effectiveFlow,
        }, guard)
        if (delivered.result.status === 'delivered') {
          const latestSession = await getLearnSession(ctx, scope.session._id)
          return { status: 'recorded' as const, revision: latestSession?.revision ?? scope.session.revision, replayed: delivered.result.replayed, assistance }
        }
        if (delivered.result.status === 'teaching_exposure_only') {
          return { status: 'recorded' as const, revision: scope.session.revision, replayed: delivered.teachingExposureReplayed, assistance }
        }
        return assistanceDenied(scope.session.revision)
      }
    }
    const already = args.kind === 'substantive_hint' ? scope.session.substantiveHintUsedAt !== undefined : scope.session.answerRevealedAt !== undefined
    if (already) return { status: 'recorded' as const, revision: scope.session.revision, replayed: true, assistance }
    if (assessments.some(row => row?.submissionId && isLiveLearnPlanWork(row))) return assistanceDenied(scope.session.revision)
    if (scope.session.status !== 'in_progress' || scope.session.revision !== args.expectedSessionRevision) throw new Error('Study session revision conflict')
    const now = Date.now()
    const applications = assessments.filter((row): row is Doc<'learnAssessmentOpportunities'> =>
      !!row && !row.submissionId && row.purpose.kind === 'independent_application' && isLiveLearnPlanWork(row))
    const revision = await advanceLearnSessionBinding(ctx, scope.session, {
      ...(args.kind === 'substantive_hint' ? { substantiveHintUsedAt: now } : { answerRevealedAt: now }),
      assistanceRevision: (scope.session.assistanceRevision ?? 0) + 1,
    }, applications, true)
    const adaptive = await hasAdaptiveExperienceAccess(ctx, userId)
      ? await linkedAdaptiveActivityForSession(ctx, userId, scope.content._id)
      : null
    if (adaptive) {
      requireTreatmentTeachingRef(guard, {
        rawRefs: [teachingRef, adaptive.thread.teachingExecutionRef, adaptive.activity.teachingExecutionRef],
        pilotAllows: !hasStoredPilotScope(adaptive.thread) && !hasStoredPilotScope(adaptive.activity),
        surface: 'canvas',
      })
      await writeLearnActivityEvent(ctx, {
        userId,
        threadId: adaptive.thread._id,
        activityId: adaptive.activity._id,
        eventType: 'assistance',
        eventVersion: 'assistance.v1',
        sourceVersion: 'learn-v2.assistance.v1',
        contractVersion: adaptive.activity.contractVersion,
        semanticKey: `session:${String(scope.session._id)}:assistance:${args.kind}`,
        occurredAt: now,
        reasonCode: args.kind,
        outcomeCode: 'recorded',
        metadata: { activityClass: adaptive.activity.activityClass, boundaryOrdinal: adaptive.activity.boundaryOrdinal, planRevision: adaptive.activity.planRevision, assistanceLevel: args.kind === 'answer_reveal' ? 'reveal' : 'hint' },
      })
    }
    return { status: 'recorded' as const, revision, replayed: false, assistance }
  }
  catch (error) {
    if (error instanceof LearnTeachingUnavailableError) return null
    throw error
  }
}

export async function resolveTreatmentSessionParentChain(
  ctx: MutationCtx | QueryCtx,
  userId: string,
  studySessionId: Id<'studySessions'>,
  guard: AnyTeachingTxGuard,
): Promise<StoredLearnTeachingExecutionRef> {
  const session = await getLearnSession(ctx, studySessionId)
  if (!session || session.userId !== userId) throw new LearnTeachingUnavailableError()
  const plan = await ctx.db.get(session.studyPlanRevisionId)
  const root = plan && await ctx.db.get(plan.studyPlanId)
  const blueprint = plan?.blueprintRevisionId && await ctx.db.get(plan.blueprintRevisionId)
  const voidRow = plan && await ctx.db.get(plan.learningVoidId)
  const folder = voidRow && await getLiveFolder(ctx, userId, voidRow.folderId)
  const content = session.startedSessionContentId && await ctx.db.get(session.startedSessionContentId)
  if (!plan || !root || !blueprint || !voidRow || !folder || !content
    || plan.userId !== userId || root.userId !== userId || blueprint.userId !== userId
    || voidRow.userId !== userId || folder.userId !== userId || content.userId !== userId) {
    throw new LearnTeachingUnavailableError()
  }
  return requireTreatmentTeachingRef(guard, {
    rawRefs: [session.teachingExecutionRef, plan.teachingExecutionRef, root.teachingExecutionRef, content.teachingExecutionRef, blueprint.teachingExecutionRef, voidRow.teachingExecutionRef],
    pilotAllows: !hasStoredPilotScope(session) && !hasStoredPilotScope(plan) && !hasStoredPilotScope(root)
      && !hasStoredPilotScope(content) && !hasStoredPilotScope(blueprint) && !hasStoredPilotScope(voidRow) && !hasStoredPilotScope(folder),
  })
}

export async function beginTreatmentMasteryScoringInTx(
  ctx: MutationCtx,
  args: MasteryAttemptRequest & { tokenIdentifier: string },
  guard: VersionedTeachingTxGuard,
) {
  if (!await hasLearnV2Access(ctx, args.tokenIdentifier)) return { kind: 'unavailable' as const }
  try {
    validateAttemptRequest(args)
    const fingerprints = await requestFingerprints(args)
    const attempt = await ctx.db.query('masteryAttempts').withIndex('by_userId_and_idempotencyKey', q => q.eq('userId', args.tokenIdentifier).eq('idempotencyKey', args.idempotencyKey)).unique()
    const existing = await ctx.db.query('learnJobs').withIndex('by_userId_and_idempotencyKey', q => q.eq('userId', args.tokenIdentifier).eq('idempotencyKey', args.idempotencyKey)).unique()
    const parentRef = await resolveTreatmentSessionParentChain(ctx, args.tokenIdentifier, args.studySessionId, guard)
    if (attempt) {
      requireTreatmentTeachingRef(guard, {
        rawRefs: [parentRef, attempt.teachingExecutionRef, ...(existing ? [existing.teachingExecutionRef] : [])],
        pilotAllows: !hasStoredPilotScope(attempt) && (!existing || !hasStoredPilotScope(existing)),
      })
      if (!await fingerprintMatches(attempt.requestFingerprint, fingerprints)) throw new Error('Idempotency key was already used for a different request')
      const record = attempt.blueprintRevisionId ? (await getScopedMasteryRecord(ctx, args.tokenIdentifier, attempt.blueprintRevisionId, attempt.objectiveId)).record : null
      return { kind: 'replay' as const, attemptId: attempt._id, scorePercent: attempt.serverScorePercent, state: attempt.result, nextReviewAt: record?.lastAttemptId === attempt._id ? record.nextReviewAt ?? null : null, feedback: feedback(attempt) }
    }
    const now = Date.now()
    if (existing) {
      const existingRef = requireTreatmentTeachingRef(guard, {
        rawRefs: [parentRef, existing.teachingExecutionRef],
        pilotAllows: !hasStoredPilotScope(existing),
      })
      if (existing.type !== SCORING_JOB_TYPE || !await fingerprintMatches(existing.requestFingerprint, fingerprints)) throw new Error('Idempotency key was already used for a different request')
      if (existing.status === 'blocked') {
        await validateTreatmentAdaptiveJobRefs(ctx, existing, existingRef, guard)
        await projectAdaptiveReconciliation(ctx, existing)
        return { kind: 'blocked' as const, code: 'provider_outcome_requires_reconciliation', message: 'Scoring needs reconciliation. No mastery change was made.', retryable: false }
      }
      if (existing.status === 'running') {
        if ((existing.leaseExpiresAt ?? 0) > now) return { kind: 'pending' as const, status: 'in_progress' as const }
        await validateTreatmentAdaptiveJobRefs(ctx, existing, existingRef, guard)
        await blockAmbiguousMasteryJob(ctx, existing, now)
        return { kind: 'blocked' as const, code: 'provider_outcome_requires_reconciliation', message: 'Scoring needs reconciliation. No mastery change was made.', retryable: false }
      }
      if ((existing.status === 'leased' || existing.status === 'queued') && (existing.leaseExpiresAt ?? 0) > now) return { kind: 'pending' as const, status: 'in_progress' as const }
      const scope = await legacyScoringScope(ctx, args.tokenIdentifier, args.studySessionId, guard)
      if (!scope.teachingRef) return { kind: 'unavailable' as const }
      requireTreatmentTeachingRef(guard, {
        rawRefs: [scope.teachingRef, existing.teachingExecutionRef],
        pilotAllows: !hasStoredPilotScope(existing),
      })
      if (scope.session.status !== 'in_progress' || scope.session.revision !== args.expectedSessionRevision || scope.content.revision !== args.expectedContentRevision || scope.planRecordRevision !== args.expectedPlanRecordRevision || scope.blueprint.recordRevision !== args.expectedBlueprintRecordRevision) throw new Error('Started session revision conflict')
      if (
        (isContentPublicSourceAuthorityRequired(scope.content, scope.blueprint, scope.voidRow) || existing.publicSourceAuditStatus === 'web_tracked')
        && !(await verifySessionContentPublicSourcesLive(ctx, args.tokenIdentifier, scope.content, scope.voidRow._id, {
          blueprint: scope.blueprint,
          learningVoid: scope.voidRow,
          forceCanonicalCheck: existing.publicSourceAuditStatus === 'web_tracked',
        })).ok
      ) {
        throw new Error('Started session evidence is unavailable')
      }
      const leaseToken = crypto.randomUUID()
      const certifiedR5 = resolveCertifiedOpenWeightR5Pair()
      const retryTreatmentScoringModel = certifiedR5
        ? certifiedR5.primaryModel
        : resolveLearnBaselineMasteryScorerModel(scope.content.providerModel, undefined, scope.content.modelRoutingVersion)
      const shouldPatchTreatmentRetryModel = certifiedR5 !== null
        || existing.scorerEpoch !== undefined
        || requiresApprovedBaselineMasteryScorer(scope.content.providerModel, undefined, scope.content.modelRoutingVersion)
      const retryTreatmentR5Patch = certifiedR5
        ? {
            providerModel: certifiedR5.primaryModel,
            providerGuardModel: certifiedR5.guardModel,
            providerTieBreakerModel: certifiedR5.tieBreakerModel ?? undefined,
            scorerEpoch: certifiedR5.epoch,
            scorerVersion: certifiedR5.scorerVersion,
            modelRoutingVersion: LEARN_MODEL_ROUTING_VERSION,
          }
        : existing.scorerEpoch !== undefined
          ? {
              providerModel: retryTreatmentScoringModel,
              providerGuardModel: undefined,
              providerTieBreakerModel: undefined,
              scorerEpoch: undefined,
              scorerVersion: undefined,
              providerReservedCallCount: undefined,
            }
          : (shouldPatchTreatmentRetryModel ? { providerModel: retryTreatmentScoringModel } : {})
      const clearStaleTreatmentRetryResponseIds = existing.providerResponseId !== undefined
        || existing.guardResponseId !== undefined
        || existing.tieBreakerResponseId !== undefined
        ? {
            ...(existing.providerResponseId !== undefined ? { providerResponseId: undefined } : {}),
            ...(existing.guardResponseId !== undefined ? { guardResponseId: undefined } : {}),
            ...(existing.tieBreakerResponseId !== undefined ? { tieBreakerResponseId: undefined } : {}),
          }
        : {}
      const retryTreatmentPublicSourceAuditStatus =
        existing.publicSourceAuditStatus !== 'web_tracked'
        && (hasStoredDownstreamLessonProvenance(scope.content) || ((HAS_PHASE_G_CAPABILITIES || isVoidDownstreamAuditPending(scope.voidRow)) && scope.blueprint.sourcePolicy !== 'folder_only'))
          ? ('web_tracked' as const)
          : existing.publicSourceAuditStatus === undefined && HAS_PHASE_G_CAPABILITIES
            ? ('not_web' as const)
            : undefined
      await ctx.db.patch(existing._id, { ...await masteryScoringLedger(args), requestFingerprint: fingerprints.digest, ...retryTreatmentR5Patch, ...clearStaleTreatmentRetryResponseIds, ...(retryTreatmentPublicSourceAuditStatus ? { publicSourceAuditStatus: retryTreatmentPublicSourceAuditStatus } : {}), status: 'leased', leaseToken, leaseExpiresAt: now + SCORING_LEASE_MS, checkpoint: 'reserved', terminalReason: undefined, revision: existing.revision + 1, updatedAt: now })
      return { kind: 'acquired' as const, jobId: existing._id, leaseToken }
    }
    const scope = await legacyScoringScope(ctx, args.tokenIdentifier, args.studySessionId, guard)
    const teachingRef = scope.teachingRef
    if (!teachingRef) return { kind: 'unavailable' as const }
    if (scope.session.status !== 'in_progress' || scope.session.revision !== args.expectedSessionRevision || scope.content.revision !== args.expectedContentRevision || scope.planRecordRevision !== args.expectedPlanRecordRevision || scope.blueprint.recordRevision !== args.expectedBlueprintRecordRevision) throw new Error('Started session revision conflict')
    if (
      isContentPublicSourceAuthorityRequired(scope.content, scope.blueprint, scope.voidRow)
      && !(await verifySessionContentPublicSourcesLive(ctx, args.tokenIdentifier, scope.content, scope.voidRow._id, {
        blueprint: scope.blueprint,
        learningVoid: scope.voidRow,
      })).ok
    ) {
      throw new Error('Started session evidence is unavailable')
    }
    const leaseToken = crypto.randomUUID()
    const certifiedR5 = resolveCertifiedOpenWeightR5Pair()
    const treatmentR5Fields = certifiedR5
      ? {
          providerGuardModel: certifiedR5.guardModel,
          ...(certifiedR5.tieBreakerModel ? { providerTieBreakerModel: certifiedR5.tieBreakerModel } : {}),
          scorerEpoch: certifiedR5.epoch,
          scorerVersion: certifiedR5.scorerVersion,
          modelRoutingVersion: LEARN_MODEL_ROUTING_VERSION,
        }
      : {}
    const treatmentScoringPublicSourceAuditStatus =
      hasStoredDownstreamLessonProvenance(scope.content)
      || ((HAS_PHASE_G_CAPABILITIES || isVoidDownstreamAuditPending(scope.voidRow)) && scope.blueprint.sourcePolicy !== 'folder_only')
        ? ('web_tracked' as const)
        : HAS_PHASE_G_CAPABILITIES
          ? ('not_web' as const)
          : undefined
    const jobId = await ctx.db.insert('learnJobs', {
      userId: args.tokenIdentifier, learningVoidId: scope.voidRow._id, blueprintRevisionId: scope.blueprint._id,
      studyPlanRevisionId: scope.plan._id, studySessionId: scope.session._id, type: SCORING_JOB_TYPE, status: 'leased',
      revision: 1, idempotencyKey: args.idempotencyKey, requestFingerprint: fingerprints.digest,
      ...await masteryScoringLedger(args), expectedBlueprintRecordRevision: args.expectedBlueprintRecordRevision,
      expectedSessionRevision: args.expectedSessionRevision, attempts: 0,
      ...(treatmentScoringPublicSourceAuditStatus ? { publicSourceAuditStatus: treatmentScoringPublicSourceAuditStatus } : {}),
      providerModel: certifiedR5 ? certifiedR5.primaryModel : resolveLearnBaselineMasteryScorerModel(scope.content.providerModel, undefined, scope.content.modelRoutingVersion),
      ...treatmentR5Fields,
      leaseToken, leaseExpiresAt: now + SCORING_LEASE_MS, checkpoint: 'reserved',
      teachingExecutionRef: teachingRef, createdAt: now, updatedAt: now,
    })
    return { kind: 'acquired' as const, jobId, leaseToken }
  }
  catch (error) {
    if (error instanceof LearnTeachingUnavailableError) return { kind: 'unavailable' as const }
    throw error
  }
}

export async function getTreatmentMasteryScoringInputInTx(
  ctx: QueryCtx,
  args: MasteryAttemptRequest & { tokenIdentifier: string, jobId: Id<'learnJobs'>, leaseToken: string },
  guard: InternalTeachingContinuationGuard,
) {
  if (!await hasLearnV2Access(ctx, args.tokenIdentifier)) return { kind: 'unavailable' as const }
  try {
    validateAttemptRequest(args)
    const job = await ctx.db.get(args.jobId)
    if (!job || job.userId !== args.tokenIdentifier || job.type !== SCORING_JOB_TYPE
      || job.studySessionId !== args.studySessionId || job.idempotencyKey !== args.idempotencyKey
      || job.leaseToken !== args.leaseToken || job.status !== 'leased' || (job.leaseExpiresAt ?? 0) <= Date.now()) {
      return { kind: 'unavailable' as const }
    }
    const fingerprints = await requestFingerprints(args)
    const prior = await ctx.db.query('masteryAttempts').withIndex('by_userId_and_idempotencyKey', q => q.eq('userId', args.tokenIdentifier).eq('idempotencyKey', args.idempotencyKey)).unique()
    const parentRef = await resolveTreatmentSessionParentChain(ctx, args.tokenIdentifier, args.studySessionId, guard)
    requireTreatmentTeachingRef(guard, {
      rawRefs: [parentRef, job.teachingExecutionRef, ...(prior ? [prior.teachingExecutionRef] : [])],
      pilotAllows: !hasStoredPilotScope(job) && (!prior || !hasStoredPilotScope(prior)),
    })
    if (prior) {
      if (!await fingerprintMatches(prior.requestFingerprint, fingerprints)) throw new Error('Idempotency key was already used for a different request')
      const record = prior.blueprintRevisionId ? (await getScopedMasteryRecord(ctx, args.tokenIdentifier, prior.blueprintRevisionId, prior.objectiveId)).record : null
      return { kind: 'replay' as const, attemptId: prior._id, scorePercent: prior.serverScorePercent, state: prior.result, nextReviewAt: record?.lastAttemptId === prior._id ? record.nextReviewAt ?? null : null, feedback: feedback(prior) }
    }
    const scope = await legacyScoringScope(ctx, args.tokenIdentifier, args.studySessionId, guard)
    if (!scope.teachingRef) return { kind: 'unavailable' as const }
    requireTreatmentTeachingRef(guard, {
      rawRefs: [scope.teachingRef, job.teachingExecutionRef],
      pilotAllows: !hasStoredPilotScope(job),
    })
    if (scope.session.status !== 'in_progress' || scope.session.revision !== args.expectedSessionRevision || scope.content.revision !== args.expectedContentRevision || scope.planRecordRevision !== args.expectedPlanRecordRevision || scope.blueprint.recordRevision !== args.expectedBlueprintRecordRevision) throw new Error('Started session revision conflict')
    const rubric = legacyRubric(scope.content.assessmentRubricSnapshot)
    if (canonicalJson(rubric) !== canonicalJson(scope.objective.assessmentContract)) throw new Error('Started session rubric is unavailable')
    const blocks = await ctx.db.query('sessionContentBlocks').withIndex('by_userId_and_sessionContentId_and_order', q => q.eq('userId', args.tokenIdentifier).eq('sessionContentId', scope.content._id)).take(16)
    const challenges = blocks.filter(block => block.kind === 'independent_application' && block.content?.trim())
    if (challenges.length !== 1) throw new Error('Independent application is unavailable')
    const evidence = await exactContentEvidence(ctx, args.tokenIdentifier, scope.content, scope.voidRow._id, scope.blueprint, scope.voidRow)
    const certifiedR5 = resolveCertifiedOpenWeightR5Pair()
    const openWeightR5Mode = certifiedR5 !== null
    const requireApprovedTreatmentBaseline = !openWeightR5Mode
      && requiresApprovedBaselineMasteryScorer(scope.content.providerModel, undefined, scope.content.modelRoutingVersion)
    let scorerModel: string | undefined
    let openWeightR5Pair: { epoch: string, scorerVersion: string, primaryModel: string, guardModel: string, tieBreakerModel?: string } | undefined
    if (openWeightR5Mode) {
      if (
        job.scorerEpoch !== OPEN_WEIGHT_R5_SCORER_EPOCH
        || job.providerModel !== certifiedR5.primaryModel
        || job.providerGuardModel !== certifiedR5.guardModel
        || (job.providerTieBreakerModel ?? null) !== certifiedR5.tieBreakerModel
      ) {
        throw new Error('Mastery scorer is unavailable')
      }
      scorerModel = certifiedR5.primaryModel
      openWeightR5Pair = {
        epoch: certifiedR5.epoch,
        scorerVersion: certifiedR5.scorerVersion,
        primaryModel: certifiedR5.primaryModel,
        guardModel: certifiedR5.guardModel,
        ...(certifiedR5.tieBreakerModel ? { tieBreakerModel: certifiedR5.tieBreakerModel } : {}),
      }
    }
    else {
      if (job.scorerEpoch === OPEN_WEIGHT_R5_SCORER_EPOCH) {
        throw new Error('Mastery scorer is unavailable')
      }
      const pinnedTreatmentJobModel = job.providerModel?.trim() || undefined
      scorerModel = pinnedTreatmentJobModel
        ?? resolveLearnBaselineMasteryScorerModel(scope.content.providerModel, undefined, scope.content.modelRoutingVersion)
      if (requireApprovedTreatmentBaseline && (!scorerModel || !isApprovedBaselineMasteryScorerModel(scorerModel))) {
        scorerModel = undefined
      }
    }
    if (!scorerModel?.trim()) throw new Error('Mastery scorer is unavailable')
    return {
      kind: 'score' as const,
      model: scorerModel,
      ...(openWeightR5Mode ? { openWeightR5Mode: true as const, openWeightR5Pair } : {}),
      ...(requireApprovedTreatmentBaseline ? { requireApprovedBaseline: true as const } : {}),
      rubric,
      challenge: challenges[0]!.content!,
      evidence: evidence.items,
      sourceSnapshotIds: evidence.sourceSnapshotIds,
      contentRevisionPins: evidence.contentRevisionPins,
      verifierVersions: evidence.verifierVersions,
    }
  }
  catch (error) {
    if (error instanceof LearnTeachingUnavailableError) return { kind: 'unavailable' as const }
    throw error
  }
}

export async function transitionTreatmentMasteryScoringJobInTx(
  ctx: MutationCtx,
  args: {
    action: 'authorize' | 'record_payload' | 'mark_dispatched' | 'fail'
    tokenIdentifier: string
    jobId: Id<'learnJobs'>
    leaseToken: string
    stage?: 'evidence_retrieval' | 'provider_dispatch'
    requestDigest?: string
    requestBytes?: number
    outcome?: 'not_dispatched' | 'definitive_failure' | 'ambiguous' | 'tie_break_required' | 'invalid_verdict'
    providerResponseId?: string
    guardResponseId?: string
    tieBreakerResponseId?: string
  },
  guard: InternalTeachingContinuationGuard,
) {
  try {
    const job = await ctx.db.get(args.jobId)
    if (!job || job.userId !== args.tokenIdentifier || job.type !== SCORING_JOB_TYPE || job.leaseToken !== args.leaseToken || !job.studySessionId) {
      return { kind: 'unavailable' as const }
    }
    const parentRef = await resolveTreatmentSessionParentChain(ctx, args.tokenIdentifier, job.studySessionId, guard)
    const jobRef = requireTreatmentTeachingRef(guard, {
      rawRefs: [parentRef, job.teachingExecutionRef],
      pilotAllows: !hasStoredPilotScope(job),
    })
    if (args.action === 'fail') {
      if (job.status !== 'leased' && job.status !== 'running') return { kind: 'ok' as const }
      if (args.outcome === 'ambiguous') {
        await validateTreatmentAdaptiveJobRefs(ctx, job, jobRef, guard)
        await blockAmbiguousMasteryJob(ctx, job, Date.now())
        return { kind: 'ok' as const }
      }
      const now = Date.now()
      const terminalReason = args.outcome === 'tie_break_required'
        ? 'r5_cascade_tie_break_required'
        : args.outcome === 'invalid_verdict'
          ? 'r5_cascade_invalid_verdict'
          : args.outcome === 'definitive_failure'
            ? 'provider_definitive_failure'
            : 'provider_not_dispatched'
      await settleAdaptiveProductReservation(ctx, job, false, now)
      await ctx.db.patch(job._id, {
        status: 'queued',
        leaseToken: undefined,
        leaseExpiresAt: undefined,
        checkpoint: undefined,
        terminalReason,
        ...(args.providerResponseId ? { providerResponseId: args.providerResponseId } : {}),
        ...(args.guardResponseId ? { guardResponseId: args.guardResponseId } : {}),
        ...(args.tieBreakerResponseId ? { tieBreakerResponseId: args.tieBreakerResponseId } : {}),
        revision: job.revision + 1,
        updatedAt: now,
      })
      return { kind: 'ok' as const }
    }
    if (job.status !== 'leased' || (job.leaseExpiresAt ?? 0) <= Date.now()) return { kind: 'unavailable' as const }
    if (args.action === 'authorize') {
      if (HAS_PHASE_G_CAPABILITIES || job.publicSourceAuditStatus === 'web_tracked') {
        const scope = await legacyScoringScope(ctx, args.tokenIdentifier, job.studySessionId, guard)
        if (scope.blueprint._id !== job.blueprintRevisionId) {
          return { kind: 'denied' as const, code: 'evidence_unavailable', retryable: false }
        }
        if (
          (isContentPublicSourceAuthorityRequired(scope.content, scope.blueprint) || job.publicSourceAuditStatus === 'web_tracked')
          && !(await verifySessionContentPublicSourcesLive(ctx, args.tokenIdentifier, scope.content, scope.voidRow._id, {
            blueprint: scope.blueprint,
            forceCanonicalCheck: job.publicSourceAuditStatus === 'web_tracked',
          })).ok
        ) {
          return { kind: 'denied' as const, code: 'evidence_unavailable', retryable: false }
        }
      }
      return { kind: 'allowed' as const }
    }
    if (args.action === 'record_payload') {
      if (!args.requestDigest || args.requestBytes === undefined
        || !/^sha256:[a-f0-9]{64}$/.test(args.requestDigest) || !Number.isSafeInteger(args.requestBytes)
        || args.requestBytes < 1 || args.requestBytes > (job.providerMaxRequestBytes ?? 0)) {
        throw new Error('Mastery scoring payload is invalid')
      }
      await ctx.db.patch(job._id, { providerRequestDigest: args.requestDigest, providerRequestBytes: args.requestBytes, checkpoint: 'payload_recorded', revision: job.revision + 1, updatedAt: Date.now() })
      return { kind: 'recorded' as const }
    }
    const scope = await legacyScoringScope(ctx, args.tokenIdentifier, job.studySessionId, guard)
    if (scope.blueprint._id !== job.blueprintRevisionId) throw new Error('Active Blueprint pointer is unavailable')
    if (
      (isContentPublicSourceAuthorityRequired(scope.content, scope.blueprint, scope.voidRow) || job.publicSourceAuditStatus === 'web_tracked')
      && !(await verifySessionContentPublicSourcesLive(ctx, args.tokenIdentifier, scope.content, scope.voidRow._id, {
        blueprint: scope.blueprint,
        learningVoid: scope.voidRow,
        forceCanonicalCheck: job.publicSourceAuditStatus === 'web_tracked',
      })).ok
    ) {
      throw new Error('Started session evidence is unavailable')
    }
    if (!job.providerRequestDigest || !job.providerRequestBytes || !job.providerRequestVersion || !job.providerPolicyVersion || !job.providerJobVersion
      || !job.providerPayloadPolicyVersion || !job.providerLogPolicyVersion || !job.providerRetentionPolicyVersion || !job.providerDeletionPolicyVersion
      || !job.providerTimeoutPolicyVersion || !job.providerQuotaPolicyVersion || !job.providerMaxRequestBytes || !job.providerMaxResponseBytes
      || !job.providerMaxOutputTokens || !job.providerTimeoutMs || !job.providerCostCeilingUsd) {
      throw new Error('Mastery scoring request ledger is unavailable')
    }
    if ((job.attempts ?? 0) >= ADAPTIVE_V2_PILOT_MANIFEST.limits.maxDispatchAttemptsPerJob) {
      throw new Error('Mastery scoring dispatch attempt cap reached')
    }
    const callCount = r5JobCallCount(job)
    const now = Date.now()
    const windowStart = now - LEARN_V2_MASTERY_SCORING_ADMISSION.windowMs
    const recent = await ctx.db.query('learnMasteryScoringRateEvents')
      .withIndex('by_userId_and_createdAt', q => q.eq('userId', args.tokenIdentifier).gt('createdAt', windowStart))
      .take(LEARN_V2_MASTERY_SCORING_ADMISSION.maxProviderDispatches + 1)
    if (recent.length + callCount > LEARN_V2_MASTERY_SCORING_ADMISSION.maxProviderDispatches) {
      const retryAfter = Math.max(1, (recent[0]?.createdAt ?? now) + LEARN_V2_MASTERY_SCORING_ADMISSION.windowMs - now)
      throw new Error(`Mastery scoring quota reached; retry after ${Math.ceil(retryAfter / 1000)} seconds`)
    }
    for (let index = 0; index < callCount; index += 1) {
      await ctx.db.insert('learnMasteryScoringRateEvents', { userId: args.tokenIdentifier, jobId: job._id, createdAt: now, expiresAt: now + SCORING_RATE_EVENT_RETENTION_MS })
    }
    await ctx.db.patch(job._id, { status: 'running', checkpoint: 'provider_dispatched', attempts: (job.attempts ?? 0) + 1, revision: job.revision + 1, updatedAt: now })
    return { kind: 'ok' as const }
  }
  catch (error) {
    if (error instanceof LearnTeachingUnavailableError) return { kind: 'unavailable' as const }
    throw error
  }
}

export async function recordTreatmentMasteryAttemptInTx(
  ctx: MutationCtx,
  args: Infer<typeof legacyMasteryAttemptValidator>,
  guard: InternalTeachingContinuationGuard,
) {
  if (!await hasLearnV2Access(ctx, args.tokenIdentifier)) return { kind: 'unavailable' as const }
  try {
    validateAttemptRequest(args)
    const isR5Verdict = args.scorerVerdict.scorerVersion === OPEN_WEIGHT_R5_SCORER_VERSION
    if (
      (args.scorerVerdict.scorerVersion !== LEARN_V2_MASTERY_SCORER_VERSION && !isR5Verdict)
      || args.scorerVerdict.misconceptionTags.length > MAX_MISCONCEPTIONS
      || args.scorerVerdict.verifierVersions.length > MAX_SOURCES
    ) throw new Error('Server scorer verdict is invalid')
    if (args.scorerVerdict.criterionResults.length < 1 || args.scorerVerdict.criterionResults.length > 8
      || args.scorerVerdict.criterionResults.some(row => !row.key.trim() || row.key.length > 64)
      || args.scorerVerdict.misconceptionTags.some(tag => !ADAPTIVE_MISCONCEPTION_TAGS.includes(tag as never))
      || new Set(args.scorerVerdict.misconceptionTags).size !== args.scorerVerdict.misconceptionTags.length
      || args.scorerVerdict.verifierVersions.some(version => !version.trim() || version.length > 200)
      || new Set(args.scorerVerdict.verifierVersions).size !== args.scorerVerdict.verifierVersions.length) throw new Error('Server scorer verdict is invalid')
    if (!args.scoringJobId || !args.scoringLeaseToken) return { kind: 'unavailable' as const }
    const requestFingerprintValue = await requestFingerprints(args)
    const scoringJob = await ctx.db.get(args.scoringJobId)
    if (!scoringJob || scoringJob.userId !== args.tokenIdentifier || scoringJob.type !== SCORING_JOB_TYPE || scoringJob.status !== 'running' || scoringJob.leaseToken !== args.scoringLeaseToken || !await fingerprintMatches(scoringJob.requestFingerprint, requestFingerprintValue)) {
      return { kind: 'unavailable' as const }
    }
    if (!args.scoredSourceSnapshotIds?.length || !args.scoredContentRevisionPins?.length) throw new Error('Mastery scoring evidence pins are unavailable')
    const jobIsR5 = scoringJob.scorerEpoch === OPEN_WEIGHT_R5_SCORER_EPOCH
    if (isR5Verdict !== jobIsR5) throw new Error('Server scorer verdict is invalid')
    if (isR5Verdict) {
      if (
        args.scorerVerdict.scorerEpoch !== OPEN_WEIGHT_R5_SCORER_EPOCH
        || !scoringJob.providerModel?.trim()
        || !scoringJob.providerGuardModel?.trim()
        || !args.providerResponseId?.trim()
        || !args.guardResponseId?.trim()
        || args.guardResponseId.trim() === args.providerResponseId.trim()
      ) {
        throw new Error('Server scorer verdict is invalid')
      }
      if (args.tieBreakerModel !== undefined || args.tieBreakerResponseId !== undefined) {
        if (
          !args.tieBreakerModel?.trim()
          || args.tieBreakerModel !== scoringJob.providerTieBreakerModel
          || !args.tieBreakerResponseId?.trim()
          || args.tieBreakerResponseId.trim() === args.providerResponseId.trim()
          || args.tieBreakerResponseId.trim() === args.guardResponseId.trim()
        ) {
          throw new Error('Server scorer verdict is invalid')
        }
      }
    }
    const prior = await ctx.db.query('masteryAttempts').withIndex('by_userId_and_idempotencyKey', q => q.eq('userId', args.tokenIdentifier).eq('idempotencyKey', args.idempotencyKey)).unique()
    const parentRef = await resolveTreatmentSessionParentChain(ctx, args.tokenIdentifier, args.studySessionId, guard)
    const teachingRef = requireTreatmentTeachingRef(guard, {
      rawRefs: [parentRef, scoringJob.teachingExecutionRef, ...(prior ? [prior.teachingExecutionRef] : [])],
      pilotAllows: !hasStoredPilotScope(scoringJob) && (!prior || !hasStoredPilotScope(prior)),
    })
    if (prior) {
      if (!await fingerprintMatches(prior.requestFingerprint, requestFingerprintValue)) throw new Error('Idempotency key was already used for a different request')
      const currentRecord = prior.blueprintRevisionId ? (await getScopedMasteryRecord(ctx, args.tokenIdentifier, prior.blueprintRevisionId, prior.objectiveId)).record : null
      return { kind: 'recorded' as const, attemptId: prior._id, scorePercent: prior.serverScorePercent, state: prior.result, nextReviewAt: currentRecord?.lastAttemptId === prior._id ? currentRecord.nextReviewAt ?? null : null, feedback: feedback(prior), replayed: true }
    }
    const scope = await legacyScoringScope(ctx, args.tokenIdentifier, args.studySessionId, guard)
    if (!scope.teachingRef) return { kind: 'unavailable' as const }
    requireTreatmentTeachingRef(guard, {
      rawRefs: [teachingRef, scope.teachingRef],
      pilotAllows: true,
    })
    if (scope.session.status !== 'in_progress' || scope.session.revision !== args.expectedSessionRevision || scope.content.revision !== args.expectedContentRevision || scope.session.startedSessionContentRevision !== scope.content.revision || scope.planRecordRevision !== args.expectedPlanRecordRevision || scope.blueprint.recordRevision !== args.expectedBlueprintRecordRevision) throw new Error('Started session revision conflict')
    const rubric = legacyRubric(scope.content.assessmentRubricSnapshot)
    if (canonicalJson(rubric) !== canonicalJson(scope.objective.assessmentContract)) throw new Error('Started session rubric is no longer pinned to the objective')
    const scorePercent = scoreCriteria(rubric.criteria, args.scorerVerdict.criterionResults)
    const { allEssentialCriteriaMet, effectiveScorePercent } = evaluateSessionVerdict(rubric, args.scorerVerdict, scorePercent)
    const storedControlledFeedback = projectControlledFeedback({
      criteria: LEARN_MEASUREMENT_CAPABILITIES.responses ? [] : rubric.criteria.map(row => ({ key: row.key, label: row.description?.trim() || row.key })),
      outcomes: LEARN_MEASUREMENT_CAPABILITIES.responses ? [] : args.scorerVerdict.criterionResults,
      misconceptionTags: args.scorerVerdict.misconceptionTags,
    })
    const publicFeedback = LEARN_MEASUREMENT_CAPABILITIES.responses
      ? storedControlledFeedback
      : projectControlledFeedback({ criteria: [], outcomes: [], misconceptionTags: args.scorerVerdict.misconceptionTags })
    const evidence = await exactContentEvidence(ctx, args.tokenIdentifier, scope.content, scope.voidRow._id, scope.blueprint, scope.voidRow)
    if (canonicalJson([...args.scorerVerdict.verifierVersions].sort()) !== canonicalJson(evidence.verifierVersions)) throw new Error('Server scorer verifier pins do not match the published content')
    const scoredSourceSnapshotIds = args.scoredSourceSnapshotIds
    const scoredContentRevisionPins = args.scoredContentRevisionPins
    if (canonicalJson(scoredSourceSnapshotIds.map(String).sort()) !== canonicalJson(evidence.sourceIds)
      || canonicalJson(scoredContentRevisionPins) !== canonicalJson(evidence.contentRevisionPins)) throw new Error('Mastery scoring evidence pins do not match the published content')
    const sessionTimezone = scope.session.timezone ?? scope.plan.timezone
    if (!sessionTimezone) throw new Error('Started session timezone pin is unavailable')
    const record = (await getScopedMasteryRecord(ctx, args.tokenIdentifier, scope.blueprint._id, scope.objective._id)).record
    const kind = scope.session.placementKind === 'retained_review' ? 'retained_transfer' as const : 'independent_application' as const
    const assisted = scope.session.substantiveHintUsedAt !== undefined || scope.session.answerRevealedAt !== undefined
    const attemptTimezone = kind === 'retained_transfer' && record?.firstIndependentTimezone ? record.firstIndependentTimezone : sessionTimezone
    const { attemptedAt: now, localDate: attemptLocalDate } = masteryAttemptTime(attemptTimezone)
    const outcome = deriveMastery({ scorePercent: effectiveScorePercent, assisted, kind, previousState: record?.state, firstIndependentLocalDate: record?.firstIndependentLocalDate, attemptLocalDate })
    const masteryRecordRevision = (record?.recordRevision ?? 0) + 1
    const recordedScorerModel = scoringJob.providerModel
      ?? resolveLearnBaselineMasteryScorerModel(scope.content.providerModel, undefined, scope.content.modelRoutingVersion)
    const r5AttemptFields = isR5Verdict
      ? {
          scorerEpoch: OPEN_WEIGHT_R5_SCORER_EPOCH,
          scorerGuardModel: scoringJob.providerGuardModel!,
          guardResponseId: args.guardResponseId!.trim(),
          ...(args.tieBreakerModel ? { scorerTieBreakerModel: args.tieBreakerModel } : {}),
          ...(args.tieBreakerResponseId ? { tieBreakerResponseId: args.tieBreakerResponseId.trim() } : {}),
          allEssentialCriteriaMet,
        }
      : {}
    const attemptId = await ctx.db.insert('masteryAttempts', {
      userId: args.tokenIdentifier, blueprintRevisionId: scope.blueprint._id, objectiveId: scope.objective._id,
      studySessionId: scope.session._id, sessionContentId: scope.content._id, studyPlanRevisionId: scope.plan._id, kind,
      activityContractVersion: 'learn-v2.mastery-attempt.v1', providerVersion: 'openrouter-via-cloudflare-ai-gateway.v1',
      attemptedAt: now, attemptLocalDate, attemptTimezone, idempotencyKey: args.idempotencyKey,
      requestFingerprint: requestFingerprintValue.digest, serverScorePercent: scorePercent, response: args.response,
      criterionResultsJson: JSON.stringify(args.scorerVerdict.criterionResults), misconceptionTagsJson: JSON.stringify(args.scorerVerdict.misconceptionTags),
      feedbackTemplateVersion: ADAPTIVE_FEEDBACK_TEMPLATE_VERSION, misconceptionTaxonomyVersion: ADAPTIVE_MISCONCEPTION_TAXONOMY_VERSION,
      feedbackProjectionJson: JSON.stringify(storedControlledFeedback), usedHint: scope.session.substantiveHintUsedAt !== undefined,
      usedReveal: scope.session.answerRevealedAt !== undefined, confidence: args.confidence, rubricVersion: rubric.version,
      rubricSnapshot: scope.content.assessmentRubricSnapshot, scorerVersion: args.scorerVerdict.scorerVersion,
      scorerModel: recordedScorerModel, ...r5AttemptFields, verifierVersionsJson: JSON.stringify(evidence.verifierVersions),
      sourceSnapshotIdsJson: JSON.stringify(scoredSourceSnapshotIds.map(String).sort()),
      contentRevisionPinsJson: JSON.stringify(scoredContentRevisionPins), sessionRevision: scope.session.revision,
      contentRevision: scope.content.revision, planRevision: scope.plan.revision, planRecordRevision: scope.planRecordRevision,
      blueprintRecordRevision: scope.blueprint.recordRevision, masteryStateBefore: outcome.previousState,
      masteryStateAfter: outcome.state, masteryTransitionReason: outcome.reason, masteryTransitionVersion: outcome.transitionVersion,
      masteryRecordRevision, result: outcome.state, teachingExecutionRef: teachingRef,
    })
    const followUp = await createFollowUp(ctx, {
      userId: args.tokenIdentifier, scope, work: scope.session, attemptId, outcome, now, timezone: attemptTimezone,
      firstIndependentLocalDate: outcome.setFirstIndependent ? attemptLocalDate : record?.firstIndependentLocalDate,
      sourceIds: evidence.sourceSnapshotIds, teachingRef, teachingGuard: guard,
    })
    const patch = { state: outcome.state, schedulingPriority: outcome.remediation ? 'remediation' as const : 'standard' as const, recordRevision: masteryRecordRevision, lastAttemptAt: now, lastAttemptId: attemptId, nextReviewAt: followUp?.scheduledStartAt, remediationAttemptId: outcome.remediation ? attemptId : undefined, ...(outcome.setFirstIndependent ? { firstIndependentPassAt: now, firstIndependentLocalDate: attemptLocalDate, firstIndependentTimezone: attemptTimezone } : {}), updatedAt: now }
    await transitionScopedMasteryRecord(ctx, { userId: args.tokenIdentifier, blueprintRevisionId: scope.blueprint._id, objectiveId: scope.objective._id, historyAttemptId: attemptId, transition: patch })
    await settleAdaptiveProductReservation(ctx, scoringJob, false, now)
    const treatmentJobR5ResponsePatch = isR5Verdict
      ? {
          guardResponseId: args.guardResponseId?.trim() || undefined,
          tieBreakerResponseId: args.tieBreakerResponseId?.trim() || undefined,
        }
      : {
          ...(scoringJob.guardResponseId !== undefined ? { guardResponseId: undefined } : {}),
          ...(scoringJob.tieBreakerResponseId !== undefined ? { tieBreakerResponseId: undefined } : {}),
        }
    await ctx.db.patch(scoringJob._id, {
      status: 'succeeded',
      providerResponseId: args.providerResponseId,
      ...treatmentJobR5ResponsePatch,
      leaseToken: undefined,
      leaseExpiresAt: undefined,
      checkpoint: `attempt:${String(attemptId)}`,
      terminalReason: undefined,
      revision: scoringJob.revision + 1,
      updatedAt: now,
    })
    await patchLearnSession(ctx, scope.session, { status: 'completed', revision: scope.session.revision + 1, auditReasonCode: 'mastery_attempt_recorded' })
    await ctx.db.insert('learnPlanAuditEvents', { userId: args.tokenIdentifier, learningVoidId: scope.voidRow._id, studyPlanRevisionId: scope.plan._id, studySessionId: scope.session._id, reasonCode: 'mastery_attempt_recorded', details: JSON.stringify({ attemptId, kind, scorePercent, state: outcome.state, assisted }), createdAt: now })
    return { kind: 'recorded' as const, attemptId, scorePercent, state: outcome.state, nextReviewAt: followUp?.scheduledStartAt ?? null, feedback: publicFeedback, replayed: false }
  }
  catch (error) {
    if (error instanceof LearnTeachingUnavailableError) return { kind: 'unavailable' as const }
    throw error
  }
}

const TERMINAL_RECOVERY_OPPORTUNITY_PHASES = new Set<Doc<'learnAssessmentOpportunities'>['phase']>([
  'invalid',
  'cancelled',
  'abandoned',
  'scored_pass',
  'scored_fail',
])

async function hasUncommittedValidatedScoringExecution(
  ctx: MutationCtx,
  userId: string,
  jobId: Id<'learnJobs'>,
) {
  const executions = await ctx.db.query('learnScoringExecutions')
    .withIndex('by_userId_and_jobId_and_dispatchOrdinal', q => q.eq('userId', userId).eq('jobId', jobId))
    .take(ADAPTIVE_V2_PILOT_MANIFEST.limits.maxDispatchAttemptsPerJob + 1)
  return executions.some(row => row.outcome === 'validated' && !row.authoritativeAttemptId)
}

async function validateTreatmentAdaptiveJobRefs(
  ctx: MutationCtx,
  job: Doc<'learnJobs'>,
  expectedRef: StoredLearnTeachingExecutionRef,
  guard: AnyTeachingTxGuard,
) {
  if (!job.adaptiveThreadId && !job.adaptiveActivityId) return
  const [thread, activity] = await Promise.all([
    job.adaptiveThreadId ? ctx.db.get(job.adaptiveThreadId) : null,
    job.adaptiveActivityId ? ctx.db.get(job.adaptiveActivityId) : null,
  ])
  if ((job.adaptiveThreadId && (!thread || thread.userId !== job.userId))
    || (job.adaptiveActivityId && (!activity || activity.userId !== job.userId || (job.adaptiveThreadId && activity.threadId !== job.adaptiveThreadId)))) {
    throw new LearnTeachingUnavailableError()
  }
  requireTreatmentTeachingRef(guard, {
    rawRefs: [
      expectedRef,
      ...(thread ? [thread.teachingExecutionRef] : []),
      ...(activity ? [activity.teachingExecutionRef] : []),
    ],
    pilotAllows: (!thread || !hasStoredPilotScope(thread)) && (!activity || !hasStoredPilotScope(activity)),
    surface: 'canvas',
  })
}

export async function recoverTreatmentMasteryScoringJobInTx(
  ctx: MutationCtx,
  args: { userId: string, jobId: Id<'learnJobs'> },
  guard: InternalTeachingContinuationGuard,
): Promise<{ status: 'recovered' | 'blocked' | 'skipped' }> {
  const now = Date.now()
  const job = await ctx.db.get(args.jobId)
  if (!job || job.userId !== args.userId || (job.leaseExpiresAt ?? Infinity) > now) return { status: 'skipped' }
  if (job.type !== SCORING_JOB_TYPE && job.type !== 'sealed_response_scoring' && job.type !== 'calibration_scoring') return { status: 'skipped' }
  if (job.status !== 'leased' && job.status !== 'running') return { status: 'skipped' }
  const learningVoid = job.learningVoidId ? await ctx.db.get(job.learningVoidId) : null
  const folder = learningVoid ? await getLiveFolder(ctx, args.userId, learningVoid.folderId) : null
  const blueprint = job.blueprintRevisionId ? await ctx.db.get(job.blueprintRevisionId) : null
  const plan = job.studyPlanRevisionId ? await ctx.db.get(job.studyPlanRevisionId) : null
  const studyPlan = plan ? await ctx.db.get(plan.studyPlanId) : null
  const session = job.studySessionId ? await getLearnSession(ctx, job.studySessionId) : null
  const opportunity = job.assessmentOpportunityId ? await ctx.db.get(job.assessmentOpportunityId) : null
  const response = job.submissionId ? await ctx.db.get(job.submissionId) : null
  const adaptiveThread = job.adaptiveThreadId ? await ctx.db.get(job.adaptiveThreadId) : null
  const adaptiveActivity = job.adaptiveActivityId ? await ctx.db.get(job.adaptiveActivityId) : null
  if (!learningVoid || learningVoid.userId !== args.userId || !folder
    || (job.blueprintRevisionId && (!blueprint || blueprint.userId !== args.userId))
    || (job.studyPlanRevisionId && (!plan || plan.userId !== args.userId || !studyPlan || studyPlan.userId !== args.userId))
    || (job.studySessionId && (!session || session.userId !== args.userId))
    || (job.assessmentOpportunityId && (!opportunity || opportunity.userId !== args.userId))
    || (job.submissionId && (!response || response.userId !== args.userId))
    || (job.adaptiveThreadId && (!adaptiveThread || adaptiveThread.userId !== args.userId))
    || (job.adaptiveActivityId && (!adaptiveActivity || adaptiveActivity.userId !== args.userId || (job.adaptiveThreadId && adaptiveActivity.threadId !== job.adaptiveThreadId)))) {
    return { status: 'skipped' }
  }
  const rawRefs: unknown[] = [
    job.teachingExecutionRef,
    learningVoid.teachingExecutionRef,
    ...(blueprint ? [blueprint.teachingExecutionRef] : []),
    ...(plan ? [plan.teachingExecutionRef] : []),
    ...(studyPlan ? [studyPlan.teachingExecutionRef] : []),
    ...(session ? [session.teachingExecutionRef] : []),
    ...(opportunity ? [opportunity.teachingExecutionRef] : []),
    ...(response ? [response.teachingExecutionRef] : []),
    ...(adaptiveThread ? [adaptiveThread.teachingExecutionRef] : []),
    ...(adaptiveActivity ? [adaptiveActivity.teachingExecutionRef] : []),
  ]
  const pilotAllows = !hasStoredPilotScope(job) && !hasStoredPilotScope(learningVoid) && !hasStoredPilotScope(folder)
    && (!blueprint || !hasStoredPilotScope(blueprint))
    && (!plan || !hasStoredPilotScope(plan))
    && (!studyPlan || !hasStoredPilotScope(studyPlan))
    && (!session || !hasStoredPilotScope(session))
    && (!opportunity || !hasStoredPilotScope(opportunity))
    && (!response || !hasStoredPilotScope(response))
    && (!adaptiveThread || !hasStoredPilotScope(adaptiveThread))
    && (!adaptiveActivity || !hasStoredPilotScope(adaptiveActivity))
  const decision = guard.resolveInternal({ rawRefs, pilotAllows })
  if (!decision.allowed) return { status: 'skipped' }
  if (job.type === 'sealed_response_scoring' && await hasUncommittedValidatedScoringExecution(ctx, args.userId, job._id)) {
    return { status: 'skipped' }
  }
  if (job.status === 'running') {
    await blockAmbiguousMasteryJob(ctx, job, now)
    if (job.type === 'sealed_response_scoring' && opportunity && !opportunity.authoritativeAttemptId && !TERMINAL_RECOVERY_OPPORTUNITY_PHASES.has(opportunity.phase)) {
      await patchLearnCheckProgress(ctx, opportunity, { phase: 'reconciliation_required', reasonCode: 'provider_outcome_requires_reconciliation', revision: opportunity.revision + 1 })
    }
    return { status: 'blocked' }
  }
  await ctx.db.patch(job._id, {
    status: 'queued', leaseToken: undefined, leaseExpiresAt: undefined, checkpoint: undefined,
    terminalReason: 'provider_not_dispatched', revision: job.revision + 1, updatedAt: now,
  })
  if (job.type === 'sealed_response_scoring' && opportunity && !opportunity.authoritativeAttemptId && !TERMINAL_RECOVERY_OPPORTUNITY_PHASES.has(opportunity.phase)) {
    await patchLearnCheckProgress(ctx, opportunity, { phase: 'retryable_failure', reasonCode: 'provider_not_dispatched', revision: opportunity.revision + 1 })
  }
  return { status: 'recovered' }
}

export async function acceptTreatmentMasterySubmissionInTx(
  ctx: MutationCtx,
  userId: string,
  input: LearnV2AcceptMasterySubmission,
  guard: VersionedTeachingTxGuard,
): Promise<LearnResponseReceipt | null> {
  try {
    const request = parsePublicLearnRequest(acceptMasterySubmissionSchema, input)
    if (!LEARN_MEASUREMENT_CAPABILITIES.responses) {
      return await acceptResponseForOwner(learnReadContext(ctx), userId, request.submission, guard)
    }
    ctx = measurementReadContext(ctx, userId)
    const entry = 'response' in request.submission ? request.submission.response : request.submission.application
    const target = 'assessmentOpportunityId' in entry.target ? await ctx.db.get(entry.target.assessmentOpportunityId) : null
    const existed = target?.submissionId !== undefined
    const receipt = await acceptResponseForOwner(ctx, userId, request.submission, guard)
    if (receipt.kind !== 'accepted') return receipt
    const response = await ctx.db.get(receipt.submissionId)
    if (!response || response.scopeKind !== 'v2' || !('assessmentOpportunityId' in response)) return null
    const opportunity = await ctx.db.get(response.assessmentOpportunityId)
    if (!opportunity) return null
    requireTreatmentTeachingRef(guard, {
      rawRefs: [response.teachingExecutionRef, opportunity.teachingExecutionRef],
      pilotAllows: !hasStoredPilotScope(response) && !hasStoredPilotScope(opportunity),
    })
    if (existed && !response.masteryAtAcceptance) return receipt
    if (!response.masteryAtAcceptance) {
      const { record } = await getScopedMasteryRecord(ctx, userId, response.blueprintRevisionId, response.objectiveId)
      const session = response.contextPins.kind === 'session' ? await getLearnSession(ctx, response.contextPins.studySessionId) : null
      const revision = response.contextPins.kind !== 'calibration' ? await ctx.db.get(response.contextPins.studyPlanRevisionId) : null
      const performanceTimezone = learnTimezoneSchema.parse('clock' in opportunity.purpose
        ? record?.firstIndependentTimezone ?? opportunity.purpose.clock.timezone : session?.timezone ?? revision?.timezone ?? 'UTC')
      await ctx.db.patch(response._id, {
        masteryAtAcceptance: {
          performanceTimezone,
          opportunityRevision: ('response' in request.submission ? request.submission.response : request.submission.application).expectedRevision,
          state: record?.state ?? 'unseen',
          recordRevision: record?.recordRevision ?? 0,
          firstIndependentLocalDate: record?.firstIndependentLocalDate ?? null,
          firstIndependentTimezone: record?.firstIndependentTimezone ?? null,
        },
      })
    }
    const treatmentPhaseDFlow = resolveOpportunityFlow(opportunity, 'today')
    if (!existed && isPhaseDProgressionEnabled(treatmentPhaseDFlow)) {
      const [session, learningVoid] = await Promise.all([
        response.contextPins.kind === 'session' ? getLearnSession(ctx, response.contextPins.studySessionId) : Promise.resolve(null),
        ctx.db.get(response.learningVoidId),
      ])
      if (isProspectivePhaseDOpportunity(opportunity, response, session, learningVoid)) {
        await sealPhaseDSubmissionAuthority(ctx, userId, {
          opportunity,
          response,
          session,
          now: response.acceptedAt,
        })
      }
    }
    return receipt
  }
  catch (error) {
    if (error instanceof LearnTeachingUnavailableError) return null
    throw error
  }
}

export async function getTreatmentSealedMasteryScoringInputInTx(
  ctx: QueryCtx,
  args: { tokenIdentifier: string, submissionId: Id<'learnResponses'> },
  guard: InternalTeachingContinuationGuard,
) {
  if (!LEARN_MEASUREMENT_CAPABILITIES.scoring) return { kind: 'unavailable' as const }
  try {
    const input = await requireSavedLearnScoringInput(ctx, args.tokenIdentifier, args.submissionId, undefined, guard)
    return { kind: 'ready' as const, payloadJson: JSON.stringify(input) }
  }
  catch (error) {
    if (error instanceof LearnTeachingUnavailableError) return { kind: 'unavailable' as const }
    throw error
  }
}

export async function getTreatmentMasterySubmissionScoringStateInTx(
  ctx: QueryCtx,
  args: { tokenIdentifier: string, submissionId: Id<'learnResponses'> },
  guard: AnyTeachingTxGuard,
) {
  if (!await hasLearnV2Access(ctx, args.tokenIdentifier)) return { kind: 'unavailable' as const }
  try {
    const response = await ctx.db.get(args.submissionId)
    if (!response || response.userId !== args.tokenIdentifier || !('assessmentOpportunityId' in response)) {
      return { kind: 'unavailable' as const }
    }
    const opportunity = await ctx.db.get(response.assessmentOpportunityId)
    if (!opportunity || opportunity.userId !== args.tokenIdentifier || opportunity.submissionId !== response._id) {
      return { kind: 'unavailable' as const }
    }
    if (!LEARN_MEASUREMENT_CAPABILITIES.scoring && !opportunity.authoritativeAttemptId) {
      const responseRef = await verifyTreatmentResponseScope(ctx, args.tokenIdentifier, response, guard)
      const opportunityRef = await verifyTreatmentResponseScope(ctx, args.tokenIdentifier, opportunity, guard)
      const surface = response.contextPins.kind === 'session' && response.contextPins.canvas ? 'canvas' as const : 'other' as const
      requireTreatmentTeachingRef(guard, {
        rawRefs: [responseRef, opportunityRef],
        pilotAllows: !hasStoredPilotScope(response) && !hasStoredPilotScope(opportunity),
        surface,
      })
      return { kind: 'ok' as const, scoring: disabledLearnV2Result() }
    }
    const scoring = await readSavedLearnScoringState(ctx, args.tokenIdentifier, args.submissionId, undefined, guard)
    return { kind: 'ok' as const, scoring }
  }
  catch (error) {
    if (error instanceof LearnTeachingUnavailableError) return { kind: 'unavailable' as const }
    throw error
  }
}

export async function transitionTreatmentSealedMasteryScoringInTx(
  ctx: MutationCtx,
  args: {
    action: 'begin' | 'register' | 'record_receipt' | 'commit' | 'fail'
    tokenIdentifier: string
    submissionId?: Id<'learnResponses'>
    executionId?: Id<'learnScoringExecutions'>
    receiptJson?: string
    resultJson?: string
    leaseToken?: string
  },
  guard: AnyTeachingTxGuard,
) {
  try {
    if (args.action === 'begin') {
      if (!args.submissionId) return { kind: 'unavailable' as const }
      if (isPhaseDProgressionEnabled('today') || isPhaseDProgressionEnabled('canvas')) {
        const preResponse = await ctx.db.get(args.submissionId)
        const preOpportunity = preResponse && preResponse.userId === args.tokenIdentifier && 'assessmentOpportunityId' in preResponse
          ? await ctx.db.get(preResponse.assessmentOpportunityId)
          : null
        if (preResponse && preOpportunity && preOpportunity.userId === args.tokenIdentifier && isPhaseDProgressionEnabled(resolveOpportunityFlow(preOpportunity, 'today'))) {
          const preJob = preOpportunity.scoringJobId ? await ctx.db.get(preOpportunity.scoringJobId) : null
          const ownedPreJob = preJob && preJob.userId === args.tokenIdentifier ? preJob : null
          const preSurface = resolveOpportunityFlow(preOpportunity, 'today') === 'canvas' ? 'canvas' : 'other'
          requireTreatmentTeachingRef(guard, {
            rawRefs: [preResponse.teachingExecutionRef, preOpportunity.teachingExecutionRef, ...(ownedPreJob ? [ownedPreJob.teachingExecutionRef] : [])],
            pilotAllows: !hasStoredPilotScope(preResponse) && !hasStoredPilotScope(preOpportunity) && (!ownedPreJob || !hasStoredPilotScope(ownedPreJob)),
            surface: preSurface,
          })
          if (isScoringCallbackFenced(preOpportunity, ownedPreJob)) {
            return { kind: 'blocked' as const, reasonCode: preOpportunity.reasonCode ?? 'blocked' }
          }
        }
      }
      const result = await reserveSavedLearnScoring(ctx, args.tokenIdentifier, args.submissionId, guard)
      if (result.kind === 'disabled') return { kind: 'unavailable' as const }
      if (result.kind === 'completed') {
        const response = await ctx.db.get(args.submissionId)
        const opportunity = response && 'assessmentOpportunityId' in response ? await ctx.db.get(response.assessmentOpportunityId) : null
        if (!opportunity?.authoritativeAttemptId) return { kind: 'unavailable' as const }
        return { kind: 'scored' as const, attemptId: opportunity.authoritativeAttemptId }
      }
      if (result.kind === 'receipt') return { kind: 'receipt' as const, executionId: result.executionId }
      if (result.kind === 'pending') return { kind: 'pending' as const }
      if (result.kind === 'blocked') {
        const response = await ctx.db.get(args.submissionId)
        const opportunity = response && 'assessmentOpportunityId' in response ? await ctx.db.get(response.assessmentOpportunityId) : null
        const job = opportunity?.scoringJobId ? await ctx.db.get(opportunity.scoringJobId) : null
        const now = Date.now()
        if (job?.terminalReason === 'provider_outcome_requires_reconciliation') await settleAdaptiveProductReservation(ctx, job, true, now)
        if (
          job?.terminalReason === 'scoring_attempt_limit'
          && response
          && response.scopeKind === 'v2'
          && opportunity
          && opportunity.userId === args.tokenIdentifier
          && isPhaseDProgressionEnabled(resolveOpportunityFlow(opportunity, 'today'))
        ) {
          const [session, learningVoid] = await Promise.all([
            response.contextPins.kind === 'session' ? getLearnSession(ctx, response.contextPins.studySessionId) : Promise.resolve(null),
            ctx.db.get(opportunity.learningVoidId),
          ])
          if (isProspectivePhaseDOpportunity(opportunity, response, session, learningVoid)) {
            const settleCtx = await withStoredPilotMembership(ctx, opportunity)
            if (
              opportunity.submissionId !== undefined
              && opportunity.contextPins.kind === 'session'
              && opportunity.purpose.kind === 'independent_application'
              && session
              && session.userId === args.tokenIdentifier
              && session.status === 'in_progress'
              && sameStoredTeachingRef(opportunity.teachingExecutionRef, session.teachingExecutionRef)
              && hasStoredPilotScope(session) === hasStoredPilotScope(opportunity)
            ) {
              await patchLearnSession(settleCtx, session._id, { status: 'cancelled', revision: session.revision + 1 })
            }
            await settleOpportunityProtectedWorkAndObligations(settleCtx, {
              userId: args.tokenIdentifier,
              opportunity,
              submissionId: response._id,
              sessionContentId: response.contextPins.kind === 'session' ? response.contextPins.sessionContentId : undefined,
              terminalDisposition: 'invalid',
              now,
            })
          }
        }
        return { kind: 'blocked' as const, reasonCode: opportunity?.reasonCode ?? 'blocked' }
      }
      const response = await ctx.db.get(args.submissionId)
      const opportunity = response && 'assessmentOpportunityId' in response ? await ctx.db.get(response.assessmentOpportunityId) : null
      if (!opportunity?.scoringJobId) return { kind: 'unavailable' as const }
      return { kind: 'acquired' as const, leaseToken: result.leaseToken, jobId: opportunity.scoringJobId }
    }
    if (args.action === 'register') {
      if (!LEARN_MEASUREMENT_CAPABILITIES.scoring || !args.submissionId || !args.receiptJson || args.receiptJson.length > 128_000) {
        return { kind: 'unavailable' as const }
      }
      const input = await requireSavedLearnScoringInput(ctx, args.tokenIdentifier, args.submissionId, undefined, guard)
      const txRegisterFlow = resolveOpportunityFlow(input.opportunity, 'today')
      if (isPhaseDProgressionEnabled(txRegisterFlow) && isScoringCallbackFenced(input.opportunity, input.job)) {
        throw new Error('Learn scoring opportunity terminalized')
      }
      const pins = input.response.contextPins
      if (pins.kind === 'session' && pins.canvas && input.response.scoringBinding.kind === 'model') {
        const canvas = pins.canvas
        const activity = await ctx.db.get(canvas.activityId)
        if (!activity || activity.userId !== args.tokenIdentifier || activity.threadId !== canvas.threadId) {
          throw new Error('Adaptive scoring authority unavailable')
        }
        requireTreatmentTeachingRef(guard, {
          rawRefs: [input.teachingRef, activity.teachingExecutionRef],
          pilotAllows: !hasStoredPilotScope(activity),
          surface: 'canvas',
        })
        const isR5Sealed = input.response.scoringBinding.scorerVersion === OPEN_WEIGHT_R5_SCORER_VERSION
        const r5Pair = isR5Sealed ? resolveCertifiedOpenWeightR5Pair() : null
        if (isR5Sealed && !r5Pair) throw new Error('Adaptive scoring authority unavailable')
        const callCount = r5Pair ? (r5Pair.tieBreakerModel ? 3 : 2) : 1
        const admission = { threadId: canvas.threadId, activityId: activity.activityId, manifestVersion: canvas.pilotConfigurationVersion }
        const ledger = await masteryScoringLedger({
          studySessionId: pins.studySessionId,
          expectedSessionRevision: pins.sessionRevision,
          expectedContentRevision: pins.contentRevision,
          expectedPlanRecordRevision: pins.planRecordRevision,
          expectedBlueprintRecordRevision: input.response.blueprintRecordRevision,
          response: input.scoringInput.learnerResponse,
          confidence: input.response.confidence ?? 1,
          idempotencyKey: `submission:${input.response._id}`,
        }, admission)
        const daily = await ctx.db.query('learnMasteryScoringRateEvents')
          .withIndex('by_userId_and_createdAt', q =>
            q.eq('userId', args.tokenIdentifier).gt('createdAt', Date.now() - ADAPTIVE_V2_PILOT_MANIFEST.limits.dailyQuotaWindowMs))
          .take(ADAPTIVE_V2_PILOT_MANIFEST.limits.maxProviderDispatchesPerDay + 1)
        if (daily.length + callCount > ADAPTIVE_V2_PILOT_MANIFEST.limits.maxProviderDispatchesPerDay) {
          throw new Error('Adaptive daily scoring quota reached')
        }
        const fields = {
          ...ledger,
          providerModel: r5Pair ? r5Pair.primaryModel : input.response.scoringBinding.requestedModel,
          ...(r5Pair
            ? {
                providerGuardModel: r5Pair.guardModel,
                ...(r5Pair.tieBreakerModel ? { providerTieBreakerModel: r5Pair.tieBreakerModel } : {}),
                scorerEpoch: r5Pair.epoch,
                scorerVersion: r5Pair.scorerVersion,
                modelRoutingVersion: LEARN_MODEL_ROUTING_VERSION,
              }
            : {}),
          adaptiveThreadId: canvas.threadId,
          adaptiveActivityId: canvas.activityId,
        }
        await ctx.db.patch(input.job._id, fields)
        const product = await admitAdaptiveProductDispatch(ctx, { ...input.job, ...fields }, true)
        if (product.kind !== 'allowed') throw new Error('Adaptive scoring budget unavailable')
      }
      const executionId = await saveLearnScoringExecution(ctx, args.tokenIdentifier, input, JSON.parse(args.receiptJson))
      return { kind: 'registered' as const, executionId }
    }
    if (args.action === 'record_receipt') {
      if (!LEARN_MEASUREMENT_CAPABILITIES.scoring || !args.executionId || !args.resultJson || args.resultJson.length > 128_000) {
        return { kind: 'unavailable' as const }
      }
      if (isPhaseDProgressionEnabled('today') || isPhaseDProgressionEnabled('canvas')) {
        const pendingExecution = await ctx.db.get(args.executionId)
        if (pendingExecution && pendingExecution.userId === args.tokenIdentifier) {
          const [pendingResponse, pendingOpportunity, pendingJob] = await Promise.all([
            ctx.db.get(pendingExecution.submissionId),
            ctx.db.get(pendingExecution.assessmentOpportunityId),
            ctx.db.get(pendingExecution.jobId),
          ])
          const ownedPendingResponse = pendingResponse && pendingResponse.userId === args.tokenIdentifier ? pendingResponse : null
          const ownedPendingOpportunity = pendingOpportunity && pendingOpportunity.userId === args.tokenIdentifier ? pendingOpportunity : null
          const ownedPendingJob = pendingJob && pendingJob.userId === args.tokenIdentifier ? pendingJob : null
          if (
            ownedPendingOpportunity
            && isPhaseDProgressionEnabled(resolveOpportunityFlow(ownedPendingOpportunity, 'today'))
          ) {
            const preSurface = resolveOpportunityFlow(ownedPendingOpportunity, 'today') === 'canvas' ? 'canvas' : 'other'
            requireTreatmentTeachingRef(guard, {
              rawRefs: [
                pendingExecution.teachingExecutionRef,
                ...(ownedPendingResponse ? [ownedPendingResponse.teachingExecutionRef] : []),
                ownedPendingOpportunity.teachingExecutionRef,
                ...(ownedPendingJob ? [ownedPendingJob.teachingExecutionRef] : []),
              ],
              pilotAllows: !hasStoredPilotScope(pendingExecution)
                && (!ownedPendingResponse || !hasStoredPilotScope(ownedPendingResponse))
                && !hasStoredPilotScope(ownedPendingOpportunity)
                && (!ownedPendingJob || !hasStoredPilotScope(ownedPendingJob)),
              surface: preSurface,
            })
            if (isScoringCallbackFenced(ownedPendingOpportunity, ownedPendingJob)) {
              throw new Error('Learn scoring opportunity terminalized')
            }
          }
        }
      }
      const verified = await saveLearnModelScoringResult(ctx, args.tokenIdentifier, args.executionId, JSON.parse(args.resultJson) as LearnScoringExecutionResult, guard)
      if (!verified) {
        const execution = (await ctx.db.get(args.executionId))!
        const job = (await ctx.db.get(execution.jobId))!
        await settleAdaptiveProductReservation(ctx, job, job.status === 'blocked', Date.now())
      }
      return { kind: 'recorded' as const, verified }
    }
    if (args.action === 'fail') {
      if (!args.submissionId || !args.leaseToken) return { kind: 'unavailable' as const }
      if (isPhaseDProgressionEnabled('today') || isPhaseDProgressionEnabled('canvas')) {
        const preResponse = await ctx.db.get(args.submissionId)
        const preOpportunity = preResponse && preResponse.userId === args.tokenIdentifier && 'assessmentOpportunityId' in preResponse
          ? await ctx.db.get(preResponse.assessmentOpportunityId)
          : null
        if (preResponse && preOpportunity && preOpportunity.userId === args.tokenIdentifier && isPhaseDProgressionEnabled(resolveOpportunityFlow(preOpportunity, 'today'))) {
          const preJob = preOpportunity.scoringJobId ? await ctx.db.get(preOpportunity.scoringJobId) : null
          const ownedPreJob = preJob && preJob.userId === args.tokenIdentifier ? preJob : null
          const preSurface = resolveOpportunityFlow(preOpportunity, 'today') === 'canvas' ? 'canvas' : 'other'
          requireTreatmentTeachingRef(guard, {
            rawRefs: [preResponse.teachingExecutionRef, preOpportunity.teachingExecutionRef, ...(ownedPreJob ? [ownedPreJob.teachingExecutionRef] : [])],
            pilotAllows: !hasStoredPilotScope(preResponse) && !hasStoredPilotScope(preOpportunity) && (!ownedPreJob || !hasStoredPilotScope(ownedPreJob)),
            surface: preSurface,
          })
          if (TERMINAL_RECOVERY_OPPORTUNITY_PHASES.has(preOpportunity.phase) || isScoringCallbackFenced(preOpportunity, ownedPreJob)) {
            return { kind: 'failed' as const }
          }
        }
      }
      const input = await requireSavedLearnScoringInput(ctx, args.tokenIdentifier, args.submissionId, undefined, guard, { canvasR5AuthMode: 'settle' })
      const { job, opportunity } = input
      if (TERMINAL_RECOVERY_OPPORTUNITY_PHASES.has(opportunity.phase) || isScoringCallbackFenced(opportunity, job)) {
        return { kind: 'failed' as const }
      }
      if (job.leaseToken !== args.leaseToken || !['leased', 'running'].includes(job.status)) return { kind: 'failed' as const }
      if (await hasUncommittedValidatedScoringExecution(ctx, args.tokenIdentifier, job._id)) {
        return { kind: 'failed' as const }
      }
      const dispatched = job.status === 'running'
      await settleAdaptiveProductReservation(ctx, job, dispatched, Date.now())
      await ctx.db.patch(job._id, {
        status: dispatched ? 'blocked' : 'queued', leaseToken: undefined, leaseExpiresAt: undefined,
        terminalReason: dispatched ? 'provider_outcome_requires_reconciliation' : 'scorer_unavailable',
        revision: job.revision + 1, updatedAt: Date.now(),
      })
      if (!TERMINAL_RECOVERY_OPPORTUNITY_PHASES.has(opportunity.phase)) {
        await patchLearnCheckProgress(ctx, opportunity, {
          phase: dispatched ? 'reconciliation_required' : 'retryable_failure',
          reasonCode: dispatched ? 'provider_outcome_requires_reconciliation' : 'scorer_unavailable',
          revision: opportunity.revision + 1,
        })
      }
      return { kind: 'failed' as const }
    }
    // action === 'commit'
    if (!LEARN_MEASUREMENT_CAPABILITIES.scoring || !args.submissionId || !args.executionId) {
      return { kind: 'unavailable' as const }
    }
    const input = await requireSavedLearnScoringInput(ctx, args.tokenIdentifier, args.submissionId, undefined, guard, { canvasR5AuthMode: 'settle' })
    const { response, opportunity, job, teachingRef } = input
    if (!teachingRef) return { kind: 'unavailable' as const }
    const txCommitPhaseDFlow = resolveOpportunityFlow(opportunity, 'today')
    const txPhaseDEnabled = isPhaseDProgressionEnabled(txCommitPhaseDFlow)
    if (txPhaseDEnabled && isScoringCallbackFenced(opportunity, job)) {
      throw new Error('Learn scoring opportunity terminalized')
    }
    const execution = await ctx.db.get(args.executionId)
    if (!execution || execution.userId !== args.tokenIdentifier) return { kind: 'unavailable' as const }
    requireTreatmentTeachingRef(guard, {
      rawRefs: [teachingRef, execution.teachingExecutionRef],
      pilotAllows: !hasStoredPilotScope(execution),
    })
    if (execution.submissionId !== response._id
      || execution.assessmentOpportunityId !== opportunity._id || execution.jobId !== job._id
      || execution.responseDigest !== response.payloadDigest || execution.invalidatedAt !== undefined || execution.evidenceStatus !== 'available'
      || scorerCanonicalJson(execution.assessmentPins) !== scorerCanonicalJson(response.assessmentPins)
      || scorerCanonicalJson(execution.scoringBinding) !== scorerCanonicalJson(response.scoringBinding)) {
      throw new Error('Learn execution receipt mismatch')
    }
    if (opportunity.authoritativeAttemptId) {
      const existingAttempt = await ctx.db.get(opportunity.authoritativeAttemptId)
      if (!existingAttempt) return { kind: 'unavailable' as const }
      requireTreatmentTeachingRef(guard, {
        rawRefs: [teachingRef, existingAttempt.teachingExecutionRef],
        pilotAllows: !hasStoredPilotScope(existingAttempt),
      })
      if (execution.authoritativeAttemptId !== opportunity.authoritativeAttemptId) throw new Error('Learn receipt already consumed')
      return { kind: 'committed' as const, attemptId: opportunity.authoritativeAttemptId }
    }
    if (txPhaseDEnabled) {
      const existingBySubmission = await ctx.db.query('masteryAttempts')
        .withIndex('by_userId_and_idempotencyKey', q => q.eq('userId', args.tokenIdentifier).eq('idempotencyKey', `submission:${response._id}`))
        .unique()
      if (existingBySubmission) {
        if (existingBySubmission.submissionId !== response._id || existingBySubmission.assessmentOpportunityId !== opportunity._id) {
          throw new Error('Learn submission attempt binding mismatch')
        }
        requireTreatmentTeachingRef(guard, {
          rawRefs: [teachingRef, existingBySubmission.teachingExecutionRef],
          pilotAllows: !hasStoredPilotScope(existingBySubmission),
        })
        if (execution.authoritativeAttemptId && execution.authoritativeAttemptId !== existingBySubmission._id) {
          throw new Error('Learn receipt already consumed')
        }
        return { kind: 'committed' as const, attemptId: existingBySubmission._id }
      }
    }
    const isR5SealedCommit = response.scoringBinding.kind === 'model'
      && response.scoringBinding.scorerVersion === OPEN_WEIGHT_R5_SCORER_VERSION
    const policy = isR5SealedCommit
      ? { version: LEARN_V2_SCORER_IDENTITY_POLICY_VERSION, verifiedModelAliases: [] }
      : response.scoringBinding.kind === 'model'
        ? (await getLearnMeasurementScorer(response.scoringBinding)).registry.identityPolicy
        : { version: LEARN_V2_SCORER_IDENTITY_POLICY_VERSION, verifiedModelAliases: [] }
    const receipt = receiptFields(execution)
    if (!isLearnScoringReceiptCommittable(receipt, policy) || !receipt.verdict || job.status !== 'running'
      || !job.leaseToken || receipt.leaseIdentityHash !== await privacyDigest(job.leaseToken)) throw new Error('Learn verified receipt required')
    if (isR5SealedCommit && response.scoringBinding.kind === 'model') {
      assertSealedR5ExecutionProvenance(response.scoringBinding.requestedModel, job, execution, receipt)
    }
    if (!await verifyUncommittedLearnScoringReceipt({ input, execution })) {
      throw new Error('Learn verified receipt required')
    }
    const scorePercent = receipt.verdict.scorePercent
    let essentialEvaluation: ReturnType<typeof evaluateEssentialMasteryPass> | null = null
    if (response.scoringBinding.kind === 'deterministic') {
      const expected = await deterministicLearnScoringReceipt(input, receipt)
      if (scorerCanonicalJson(expected.verdict) !== scorerCanonicalJson(receipt.verdict)) throw new Error('Learn deterministic receipt mismatch')
    } else {
      if (scoreCriteria(input.scoringInput.rubric.criteria, receipt.verdict.criterionResults) !== scorePercent) throw new Error('Learn rubric receipt mismatch')
      const isV2Rubric = response.assessmentContractVersion === LEARN_V2_ASSESSMENT_V2_VERSION
        || (response.assessmentPins.kind === 'session_application'
          && response.assessmentPins.rubricVersion === LEARN_V2_ASSESSMENT_V2_VERSION)
      if (isR5SealedCommit || isV2Rubric) {
        const rubric = JSON.parse(input.rubricSnapshot) as Parameters<typeof toEssentialCriteriaSpecs>[0]
        const specs = toEssentialCriteriaSpecs(rubric)
        if (isV2Rubric && !specs.some(spec => spec.essential === true)) {
          throw new Error('Learn scoring rubric essential criteria unavailable')
        }
        essentialEvaluation = evaluateEssentialMasteryPass(specs, receipt.verdict.criterionResults, LEARN_V2_MASTERY_THRESHOLD)
        if (
          isR5SealedCommit
            ? execution.allEssentialCriteriaMet !== essentialEvaluation.allEssentialCriteriaMet
            : execution.allEssentialCriteriaMet !== undefined && execution.allEssentialCriteriaMet !== essentialEvaluation.allEssentialCriteriaMet
        ) {
          throw new Error('Learn verified receipt required')
        }
      }
    }
    const effectiveScorePercent = essentialEvaluation && !essentialEvaluation.passed
      ? Math.min(scorePercent, LEARN_V2_MASTERY_THRESHOLD - 1)
      : scorePercent
    const { record } = await getScopedMasteryRecord(ctx, args.tokenIdentifier, response.blueprintRevisionId, response.objectiveId)
    const previousState = record?.state ?? 'unseen'
    const kind = opportunity.purpose.kind
    if (kind === 'calibration') {
      const learningVoid = await ctx.db.get(response.learningVoidId)
      if (learningVoid?.status !== 'calibration') throw new Error('Blueprint is not in calibration')
      const attempts = await ctx.db.query('masteryAttempts').withIndex('by_userId_and_blueprintRevisionId_and_kind', q =>
        q.eq('userId', args.tokenIdentifier).eq('blueprintRevisionId', response.blueprintRevisionId).eq('kind', 'calibration')).take(8)
      if (attempts.length > 0) {
        requireTreatmentTeachingRef(guard, {
          rawRefs: [teachingRef, ...attempts.map(row => row.teachingExecutionRef)],
          pilotAllows: attempts.every(row => !hasStoredPilotScope(row)),
        })
      }
      if (attempts.length >= 7 || attempts.some(row => row.objectiveId === response.objectiveId)) throw new Error('Calibration objective already attempted or inventory exhausted')
    }
    const measured = kind === 'measurement_cold' || kind === 'measurement_delayed'
    const delayed = kind === 'measurement_delayed' || kind === 'retained_transfer'
    const attemptTimezone = response.masteryAtAcceptance!.performanceTimezone
    const attemptLocalDate = localDateAt(response.acceptedAt, attemptTimezone)
    const clean = response.validitySnapshot.status === 'valid' && response.currentEligibility === 'eligible'
    const retainedEligible = !delayed || response.masteryAtAcceptance !== undefined && isLearnRetainedPromotionTimeEligible({
      previousState: response.masteryAtAcceptance.state, acceptedAt: response.acceptedAt,
      firstIndependentLocalDate: response.masteryAtAcceptance.firstIndependentLocalDate,
      firstIndependentTimezone: response.masteryAtAcceptance.firstIndependentTimezone })
      && isLearnRetainedPromotionTimeEligible({ previousState, acceptedAt: response.acceptedAt,
        firstIndependentLocalDate: record?.firstIndependentLocalDate ?? null, firstIndependentTimezone: record?.firstIndependentTimezone ?? null })
    const masteryEligible = clean && response.validitySnapshot.masteryEligible && retainedEligible
    const pins = response.contextPins
    const [txPhaseDSession, txPhaseDVoid] = txPhaseDEnabled
      ? await Promise.all([
          pins.kind === 'session' ? getLearnSession(ctx, pins.studySessionId) : Promise.resolve(null),
          ctx.db.get(response.learningVoidId),
        ])
      : [null, null]
    const txPhaseDActive = txPhaseDEnabled && isProspectivePhaseDOpportunity(opportunity, response, txPhaseDSession, txPhaseDVoid)
    const txPhaseDOutcome = txPhaseDActive
      ? derivePhaseDScoredMasteryOutcome({
          kind,
          scorePercent: effectiveScorePercent,
          previousState,
          assistanceSnapshot: response.assistanceSnapshot,
          validitySnapshot: response.validitySnapshot,
          currentEligibility: response.currentEligibility,
          retainedTimeEligible: retainedEligible,
          firstIndependentLocalDate: record?.firstIndependentLocalDate,
          attemptLocalDate,
        })
      : null
    const txLegacyOutcome = txPhaseDActive
      ? null
      : (measured
          ? deriveEligibleMeasurementMastery({ kind, scorePercent: effectiveScorePercent, previousState,
              measurementEligible: clean && response.validitySnapshot.measurementEligible, masteryEligible,
              firstIndependentLocalDate: record?.firstIndependentLocalDate, attemptLocalDate })
          : masteryEligible
            ? deriveMastery({ kind, scorePercent: effectiveScorePercent, previousState,
                assisted: response.assistanceSnapshot.state !== 'unassisted', firstIndependentLocalDate: record?.firstIndependentLocalDate, attemptLocalDate })
            : null)
    const outcome = txPhaseDActive ? txPhaseDOutcome : txLegacyOutcome
    const now = Date.now()
    const masteryRecordRevision = outcome ? (record?.recordRevision ?? 0) + 1 : record?.recordRevision ?? 0
    const identity = receipt.observedIdentity
    const txPhaseDObjective = txPhaseDActive ? await ctx.db.get(response.objectiveId) : null
    const txPriorInstructionPin = txPhaseDActive && pins.kind === 'session'
      ? await buildPriorInstructionPin(ctx, args.tokenIdentifier, {
          studySessionId: pins.studySessionId,
          sessionContentId: pins.sessionContentId,
          contentRevision: pins.contentRevision,
          blueprintRevisionId: response.blueprintRevisionId,
          objectiveId: response.objectiveId,
          assessmentPins: response.assessmentPins,
          pinnedAt: now,
        })
      : undefined
    const txCalibrationRevocation = txPhaseDActive && txPhaseDOutcome
      ? evaluateCalibrationCreditRevocation({
          attemptKind: kind,
          previousState,
          priorSchedulingPriority: record?.schedulingPriority,
          assisted: response.assistanceSnapshot.state === 'assisted',
          remediationTriggered: Boolean(txPhaseDOutcome.remediation),
          session: txPhaseDSession,
          objectiveEstimatedMinutes: txPhaseDObjective?.estimatedMinutes,
        })
      : null
    const common = {
      userId: args.tokenIdentifier, blueprintRevisionId: response.blueprintRevisionId, objectiveId: response.objectiveId,
      attemptedAt: response.acceptedAt, acceptedAt: response.acceptedAt, scoreCommittedAt: now, attemptLocalDate, attemptTimezone,
      idempotencyKey: `submission:${response._id}`, requestFingerprint: response.payloadDigest, serverScorePercent: scorePercent,
      submissionId: response._id, assessmentOpportunityId: opportunity._id, scoringExecutionId: execution._id,
      scoringBinding: response.scoringBinding, assessmentPins: response.assessmentPins, assistanceSnapshot: response.assistanceSnapshot,
      validitySnapshot: response.validitySnapshot, usedHint: response.assistanceSnapshot.substantiveHintUsedAt !== null,
      usedReveal: response.assistanceSnapshot.answerRevealedAt !== null, confidence: response.confidence,
      requestedScorerModel: response.scoringBinding.kind === 'model' ? response.scoringBinding.requestedModel : null,
      returnedScorerModel: identity.status === 'deterministic' ? null : identity.returnedScorerModel,
      scorerVersion: response.scoringBinding.kind === 'model' ? response.scoringBinding.scorerVersion : response.scoringBinding.engineVersion,
      ...(isR5SealedCommit
        ? {
            scorerEpoch: execution.scorerEpoch!,
            scorerModel: execution.scorerPrimaryModel!,
            scorerGuardModel: execution.scorerGuardModel!,
            guardResponseId: execution.guardResponseId!.trim(),
            ...(execution.scorerTieBreakerModel ? { scorerTieBreakerModel: execution.scorerTieBreakerModel } : {}),
            ...(execution.tieBreakerResponseId ? { tieBreakerResponseId: execution.tieBreakerResponseId.trim() } : {}),
          }
        : {}),
      ...(essentialEvaluation ? { allEssentialCriteriaMet: essentialEvaluation.allEssentialCriteriaMet } : {}),
      criterionResultsJson: JSON.stringify(receipt.verdict.criterionResults), misconceptionTagsJson: JSON.stringify(receipt.verdict.misconceptionTags),
      masteryStateBefore: previousState, masteryStateAfter: outcome?.state ?? previousState,
      ...(txPhaseDActive
        ? {
            assistancePolicyVersion: resolveOpportunityAssistancePolicyVersion(response.assistanceSnapshot.policyVersion),
            ...(txPhaseDOutcome
              ? {
                  masteryTransitionV2: {
                    version: txPhaseDOutcome.transitionVersion,
                    event: txPhaseDOutcome.event,
                    reason: txPhaseDOutcome.reason,
                    readinessAttemptAction: txPhaseDOutcome.readinessAttemptAction,
                    revokesReadiness: txPhaseDOutcome.revokesReadiness,
                  },
                }
              : {}),
            ...(txPriorInstructionPin ? { priorInstructionPin: txPriorInstructionPin } : {}),
          }
        : {
            masteryTransitionVersion: 'learn-v2.mastery-transition.v1' as const,
            masteryTransitionReason: txLegacyOutcome?.reason,
          }),
      masteryRecordRevision, result: outcome?.state ?? previousState, teachingExecutionRef: teachingRef,
      ...(pins.kind === 'session' ? { studySessionId: pins.studySessionId, sessionContentId: pins.sessionContentId, studyPlanRevisionId: pins.studyPlanRevisionId } : {}),
    }
    let attemptId: Id<'masteryAttempts'>
    if (measured && response.assessmentPins.kind === 'measurement') {
      attemptId = await ctx.db.insert('masteryAttempts', {
        ...common,
        ...(kind === 'measurement_delayed' ? { kind, horizonDays: opportunity.horizonDays! } : { kind }),
        measurementStorage: {
          version: 'learn-v2.measurement-storage.v1',
          scope: {
            scopeKind: 'v2', learningVoidId: response.learningVoidId, blueprintRevisionId: response.blueprintRevisionId,
            objectiveId: response.objectiveId, blueprintRecordRevision: response.blueprintRecordRevision,
            assessmentContractVersion: response.assessmentContractVersion, assessmentContractDigest: response.assessmentContractDigest,
            depth: response.depth, contextPins: pins,
          },
          assessmentOpportunityId: opportunity._id, submissionId: response._id, executionId: execution._id,
          itemPins: response.assessmentPins.itemPins, scoringBinding: response.scoringBinding,
          assistanceSnapshot: response.assistanceSnapshot, validitySnapshot: response.validitySnapshot,
          acceptedAt: response.acceptedAt, scoreCommittedAt: now, requestedScorerModel: common.requestedScorerModel,
          returnedScorerModel: common.returnedScorerModel,
          ...(opportunity.firstCheckClaim ? { firstCheckClaim: opportunity.firstCheckClaim, checkSequence: opportunity.checkSequence } : {}),
        },
      })
    } else if (!measured) {
      attemptId = await ctx.db.insert('masteryAttempts', { ...common, kind })
    } else {
      throw new Error('Learn measurement pins unavailable')
    }
    const txRequiresRemediation = Boolean(txPhaseDActive && (txPhaseDOutcome?.remediation || txCalibrationRevocation?.invalidated))
    const txRemedialCause = txRequiresRemediation && txPhaseDOutcome
      ? buildTypedRemedialCause({
          kind: txPhaseDOutcome.remedialCauseKind ?? 'calibration_nonqualifying',
          attemptId,
          assessmentOpportunityId: opportunity._id,
          submissionId: response._id,
          scorePercent,
          assisted: response.assistanceSnapshot.state === 'assisted',
          criterionResults: receipt.verdict.criterionResults,
          misconceptionTags: receipt.verdict.misconceptionTags,
          recordedAt: now,
        })
      : undefined
    if (txRemedialCause) {
      await ctx.db.patch(attemptId, { remedialCause: txRemedialCause })
    }
    if (txPhaseDActive && txPhaseDOutcome && txCalibrationRevocation?.invalidated && pins.kind !== 'calibration') {
      await ctx.db.insert('learnPlanAuditEvents', {
        userId: args.tokenIdentifier,
        learningVoidId: response.learningVoidId,
        studyPlanRevisionId: pins.studyPlanRevisionId,
        ...(pins.kind === 'session' ? { studySessionId: pins.studySessionId } : {}),
        reasonCode: 'calibration_credit_invalidated',
        details: JSON.stringify({
          attemptId,
          objectiveId: response.objectiveId,
          reasonCode: txCalibrationRevocation.reasonCode,
          restoreMinutes: txCalibrationRevocation.restoreMinutes,
          previousState,
          nextState: txPhaseDOutcome.state,
        }),
        createdAt: now,
      })
    }
    await settleAdaptiveProductReservation(ctx, job, false, now)
    await ctx.db.patch(execution._id, {
      authoritativeAttemptId: attemptId,
      committedAt: now,
      ...(essentialEvaluation && execution.allEssentialCriteriaMet === undefined
        ? { allEssentialCriteriaMet: essentialEvaluation.allEssentialCriteriaMet }
        : {}),
    })
    await ctx.db.patch(job._id, { status: 'succeeded', leaseToken: undefined, leaseExpiresAt: undefined, revision: job.revision + 1, updatedAt: now })
    let txOpportunityPassed = essentialEvaluation ? essentialEvaluation.passed : scorePercent >= 80
    if (
      HAS_PHASE_E_CAPABILITIES
      && LEARN_PHASE_E_CAPABILITIES.masteryLadder
      && isPhaseEMasteryLadderEpochRef(opportunity.teachingExecutionRef)
      && response.assessmentPins.kind !== 'measurement'
      && response.scoringBinding.kind !== 'deterministic'
      && (response.assessmentPins.kind !== 'session_application' || response.assessmentPins.rubricVersion === LEARN_V2_ASSESSMENT_V2_VERSION)
    ) {
      const txLadderObjective = txPhaseDObjective ?? await ctx.db.get(response.objectiveId)
      if (
        txLadderObjective?.assessmentContract
        && typeof txLadderObjective.assessmentContract !== 'string'
        && txLadderObjective.assessmentContract.version === LEARN_V2_ASSESSMENT_V2_VERSION
      ) {
        txOpportunityPassed = evaluateLearnV2AssessmentV2Pass({
          contract: txLadderObjective.assessmentContract,
          criterionResults: receipt.verdict.criterionResults,
          scorePercent,
        }).passed
      }
    }
    await ctx.db.patch(opportunity._id, { authoritativeAttemptId: attemptId, phase: txOpportunityPassed ? 'scored_pass' : 'scored_fail', revision: opportunity.revision + 1 })
    if (LEARN_MEASUREMENT_CAPABILITIES.responses) await stampPostSealTeachingAttempt(ctx, opportunity, attemptId, teachingRef)
    let followUp: { sessionId: Id<'studySessions'>, scheduledStartAt: number } | null = null
    let txFollowUpSourceIds: Id<'learnSourceSnapshots'>[] | null = null
    if (outcome && kind !== 'calibration' && pins.kind !== 'calibration') {
      const plan = await ctx.db.get(pins.studyPlanRevisionId)
      const objective = txPhaseDObjective ?? await ctx.db.get(response.objectiveId)
      const blueprint = await ctx.db.get(response.blueprintRevisionId)
      const voidRow = await ctx.db.get(response.learningVoidId)
      const links = await ctx.db.query('learnResponseEvidenceLinks').withIndex('by_userId_and_submissionId', q => q.eq('userId', args.tokenIdentifier).eq('submissionId', response._id)).take(65)
      if (!plan || !objective || !blueprint || !voidRow || links.length > 64) throw new Error('Learn follow-up scope unavailable')
      const sourceIds = links.flatMap(row => row.dependency.kind === 'snapshot' ? [row.dependency.sourceSnapshotId] : [])
      txFollowUpSourceIds = sourceIds
      if (txPhaseDActive && txPhaseDOutcome && txCalibrationRevocation) {
        const activePlan = await requireLearnActiveWorkPlan(ctx, args.tokenIdentifier, plan, opportunity)
        const reflowedStudyPlan = activePlan._id !== plan._id ? await ctx.db.get(activePlan.studyPlanId) : null
        const folder = await getLiveFolder(ctx, args.tokenIdentifier, voidRow.folderId)
        if (
          !folder
          || (activePlan._id !== plan._id
            && (!reflowedStudyPlan || reflowedStudyPlan.userId !== args.tokenIdentifier || reflowedStudyPlan.learningVoidId !== voidRow._id))
        ) {
          throw new LearnTeachingUnavailableError()
        }
        requireTreatmentTeachingRef(guard, {
          rawRefs: [
            teachingRef,
            activePlan.teachingExecutionRef,
            ...(reflowedStudyPlan ? [reflowedStudyPlan.teachingExecutionRef] : []),
            plan.teachingExecutionRef,
            blueprint.teachingExecutionRef,
            voidRow.teachingExecutionRef,
          ],
          pilotAllows: !hasStoredPilotScope(activePlan)
            && (!reflowedStudyPlan || !hasStoredPilotScope(reflowedStudyPlan))
            && !hasStoredPilotScope(folder)
            && !hasStoredPilotScope(plan)
            && !hasStoredPilotScope(blueprint)
            && !hasStoredPilotScope(voidRow),
        })
        const routed = await routeScoredFollowUpObligation(ctx, {
          userId: args.tokenIdentifier,
          plan: activePlan,
          objective,
          blueprint,
          voidRow,
          attemptId,
          outcome: txPhaseDOutcome,
          calibrationRevocation: txCalibrationRevocation,
          now,
          timezone: attemptTimezone,
          firstIndependentLocalDate: txPhaseDOutcome.setFirstIndependent ? attemptLocalDate : record?.firstIndependentLocalDate,
          scheduleContentGeneration: async (sessionId, idempotencyKey) => {
            await schedulePhaseDFollowUpContentGeneration(ctx, {
              userId: args.tokenIdentifier,
              plan: activePlan,
              objective,
              blueprint,
              voidRow,
              attemptId,
              sessionId,
              idempotencyKey,
              sourceIds,
              now,
              teachingRef,
            })
          },
          teachingRef,
        })
        if (routed.status === 'placed') {
          followUp = { sessionId: routed.sessionId, scheduledStartAt: routed.scheduledStartAt }
        }
      } else {
        followUp = await createFollowUp(ctx, {
          userId: args.tokenIdentifier, scope: { plan, objective, blueprint, voidRow }, work: opportunity, testOnly: true,
          attemptId, outcome, now, timezone: attemptTimezone,
          firstIndependentLocalDate: outcome.setFirstIndependent ? attemptLocalDate : record?.firstIndependentLocalDate,
          sourceIds,
          teachingRef, teachingGuard: guard,
        })
      }
    }
    if (outcome) {
      await transitionScopedMasteryRecord(ctx, {
        userId: args.tokenIdentifier, blueprintRevisionId: response.blueprintRevisionId,
        objectiveId: response.objectiveId, historyAttemptId: attemptId,
        ...(txPhaseDActive && txPhaseDOutcome ? { readinessAttemptAction: txPhaseDOutcome.readinessAttemptAction } : {}),
        transition: {
          state: outcome.state, recordRevision: masteryRecordRevision,
          schedulingPriority: (outcome.remediation || Boolean(txCalibrationRevocation?.invalidated))
            ? 'remediation'
            : outcome.state === 'provisionally_known'
              ? 'deprioritized'
              : 'standard',
          nextReviewAt: followUp?.scheduledStartAt,
          remediationAttemptId: (outcome.remediation || Boolean(txCalibrationRevocation?.invalidated)) ? attemptId : undefined,
          ...(txPhaseDActive ? { remedialCause: txRequiresRemediation ? txRemedialCause : undefined } : {}),
          ...(txPhaseDActive && txPriorInstructionPin ? { priorInstructionPin: txPriorInstructionPin } : {}),
          lastAttemptAt: response.acceptedAt, lastAttemptId: attemptId,
          ...(outcome.setFirstIndependent ? { firstIndependentPassAt: response.acceptedAt, firstIndependentLocalDate: attemptLocalDate, firstIndependentTimezone: attemptTimezone } : {}),
          updatedAt: now,
        },
      })
      if (!measured && kind !== 'calibration' && pins.kind === 'session') {
        const session = txPhaseDSession ?? await getLearnSession(ctx, pins.studySessionId)
        if (session && session.status !== 'completed' && session.status !== 'cancelled' && session.status !== 'missed') {
          await patchLearnSession(ctx, session._id, { status: 'completed', revision: session.revision + 1 })
        }
      }
    }
    else if (txPhaseDActive && !measured && kind !== 'calibration' && pins.kind === 'session') {
      const session = txPhaseDSession ?? await getLearnSession(ctx, pins.studySessionId)
      if (session && session.status !== 'completed' && session.status !== 'cancelled' && session.status !== 'missed') {
        await patchLearnSession(ctx, session._id, { status: 'completed', revision: session.revision + 1 })
      }
    }
    if (txPhaseDActive) {
      await settleOpportunityProtectedWorkAndObligations(ctx, {
        userId: args.tokenIdentifier,
        opportunity,
        submissionId: response._id,
        sessionContentId: pins.kind === 'session' ? pins.sessionContentId : undefined,
        terminalDisposition: txOpportunityPassed ? 'scored_pass' : 'scored_fail',
        now,
      })
    }
    if (HAS_PHASE_E_CAPABILITIES && (LEARN_PHASE_E_CAPABILITIES.fsrsReviewClock || LEARN_PHASE_E_CAPABILITIES.masteryLadder)) {
      await dispatchPhaseEMasteryAttemptPostCommit(ctx, {
        userId: args.tokenIdentifier,
        learningVoidId: response.learningVoidId,
        blueprintRevisionId: response.blueprintRevisionId,
        objectiveId: response.objectiveId,
        submissionId: response._id,
        attemptId,
        assessmentOpportunityId: opportunity._id,
        ...(response.assessmentPins.kind === 'measurement'
          ? { caseId: response.assessmentPins.itemPins.caseId }
          : response.assessmentPins.kind === 'session_application'
            ? { caseId: response.assessmentPins.caseId }
            : {}),
        acceptedAtUtcMs: response.acceptedAt,
        scoreCommittedAtUtcMs: now,
        passed: txOpportunityPassed,
        timezone: attemptTimezone,
      })
      if (
        LEARN_PHASE_E_CAPABILITIES.masteryLadder
        && txOpportunityPassed
        && kind !== 'calibration'
        && pins.kind !== 'calibration'
      ) {
        let ladderSourceIds = txFollowUpSourceIds
        if (!ladderSourceIds) {
          const links = await ctx.db.query('learnResponseEvidenceLinks')
            .withIndex('by_userId_and_submissionId', q => q.eq('userId', args.tokenIdentifier).eq('submissionId', response._id))
            .take(65)
          ladderSourceIds = links.length <= 64
            ? links.flatMap(row => row.dependency.kind === 'snapshot' ? [row.dependency.sourceSnapshotId] : [])
            : []
        }
        if (ladderSourceIds.length > 0) {
          await schedulePhaseEMasteryLadderDelayedFollowUpInTx(ctx, {
            userId: args.tokenIdentifier,
            learningVoidId: response.learningVoidId,
            blueprintRevisionId: response.blueprintRevisionId,
            objectiveId: response.objectiveId,
            studyPlanRevisionId: pins.studyPlanRevisionId,
            opportunity,
            attemptId,
            sourceIds: ladderSourceIds,
            now,
            timezone: attemptTimezone,
            teachingRef,
            scheduleContentGeneration: async ({ sessionId, expectedSessionRevision, idempotencyKey, plan, objective, blueprint, voidRow }) => {
              await schedulePhaseDFollowUpContentGeneration(ctx, {
                userId: args.tokenIdentifier,
                plan,
                objective,
                blueprint,
                voidRow,
                attemptId,
                sessionId,
                expectedSessionRevision,
                assessmentPurpose: 'retained_transfer',
                idempotencyKey,
                sourceIds: ladderSourceIds,
                now,
                teachingRef,
              })
            },
          })
        }
      }
    }
    return { kind: 'committed' as const, attemptId }
  }
  catch (error) {
    if (error instanceof LearnTeachingUnavailableError) return { kind: 'unavailable' as const }
    throw error
  }
}

export const openIndependentApplication = pilotMutation({
  args: openIndependentApplicationArgs,
  returns: openIndependentApplicationResultValidator,
  handler: async (ctx, args) => {
    if (!isPhaseDProgressionEnabled(args.flow)) {
      return {
        status: 'unavailable' as const,
        version: 'learn-v2.open-independent-application.v1' as const,
        studySessionId: args.studySessionId,
        code: 'phase_d_progression_disabled' as const,
        reasonCodes: ['phase_d_progression_disabled'],
      }
    }
    return await openIndependentApplicationForOwner(ctx, await requireAuth(ctx), args)
  },
})

export const deliverOpportunityAssistance = pilotMutation({
  args: deliverOpportunityAssistanceArgs,
  returns: deliverOpportunityAssistanceResultValidator,
  handler: async (ctx, args) => {
    if (!isPhaseDProgressionEnabled(args.flow)) {
      return {
        status: 'unavailable' as const,
        version: 'learn-v2.assistance-delivery.v1' as const,
        reasonCode: 'phase_d_progression_disabled' as const,
      }
    }
    return await deliverOpportunityAssistanceForOwner(ctx, await requireAuth(ctx), args)
  },
})

export const getIndependentApplicationPrompt = pilotQuery({
  args: getIndependentApplicationPromptArgs,
  returns: getIndependentApplicationPromptResultValidator,
  handler: async (ctx, args) => {
    if (!isPhaseDProgressionEnabled(args.flow)) {
      return {
        status: 'unavailable' as const,
        studySessionId: args.studySessionId,
        reasonCode: 'phase_d_progression_disabled' as const,
      }
    }
    return await readIndependentApplicationPromptForOwner(ctx, await requireAuth(ctx), args)
  },
})

export const terminalizeOpportunityAuthority = pilotMutation({
  args: terminalizeOpportunityAuthorityArgs,
  returns: terminalizeOpportunityAuthorityResultValidator,
  handler: async (ctx, args) => {
    if (!isPhaseDProgressionEnabled(args.flow)) {
      return {
        status: 'unavailable' as const,
        assessmentOpportunityId: args.assessmentOpportunityId,
        reasonCode: 'phase_d_progression_disabled' as const,
      }
    }
    return await terminalizeOpportunityForOwner(ctx, await requireAuth(ctx), args, undefined, {
      settleJobReservation: settleAdaptiveProductReservation,
    })
  },
})

// Named post-foundation seam exports for downstream Phase D consumers (#454, #455, #456, #457, #459, #460).
export {
  buildPriorInstructionPin,
  buildTypedRemedialCause,
  defaultFollowUpWorkloadCapacityHook,
  deliverOpportunityAssistanceForOwner,
  derivePhaseDScoredMasteryOutcome,
  evaluateCalibrationCreditRevocation,
  isProspectivePhaseDOpportunity,
  isProspectivePhaseDSession,
  isQualifyingReadinessAttempt,
  isScoringCallbackFenced,
  openIndependentApplicationForOwner,
  readIndependentApplicationPromptForOwner,
  readScopedCalibrationRevocationState,
  readScopedMasteryProofStatus,
  registerCalibrationScoringProtectedWork,
  registerSessionAdmittedProtectedWork,
  resolveOpportunityFlow,
  routeScoredFollowUpObligation,
  sealPhaseDSubmissionAuthority,
  settleCalibrationScoringProtectedWork,
  settleOpportunityProtectedWork,
  settleOpportunityProtectedWorkAndObligations,
  terminalizeOpportunityForOwner,
  type FollowUpPlacementCapacityDecision,
  type FollowUpPlacementCapacityRequest,
  type FollowUpWorkloadCapacityHook,
  type PhaseDFollowUpCapacityResolver,
}
