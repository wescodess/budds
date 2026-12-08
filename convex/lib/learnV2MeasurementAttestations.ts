import { v, type Infer } from 'convex/values'
import { internal } from '../_generated/api'
import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../_generated/server'
import { LEARN_V2_MEASUREMENT_REPORT_SOURCE_VERSION, learnReportSourceWatermarkSchema } from '../../shared/learn-v2-measurement-report'
import { LEARN_MEASUREMENT_STORAGE_VERSION } from '../../shared/learn-v2-measurement-storage-manifest'
import {
  learnCodeSchema,
  learnDigestSchema,
  learnSequenceSchema,
  learnSerializedBytes,
  learnTimestampSchema,
  learnVersionSchema,
} from '../../shared/learn-v2-responses'
import { hasAccountDeletionTombstone } from './accountDeletionTombstone'
import { invalidateMeasurementReportRowsBatch } from './learnV2MeasurementRetention'
import { privacyDigest } from './learnV2ResponsePrivacy'

export const LEARN_MEASUREMENT_ATTESTATION_CONTRACT_VERSION = 'learn-v2.measurement-attestation.v1' as const
export const LEARN_MEASUREMENT_ATTESTATION_MAX_AGE_MS = 24 * 60 * 60 * 1000
export const LEARN_MEASUREMENT_ATTESTATION_SCAN_LIMIT = 64
const MAX_ATTESTATION_INPUT_BYTES = 8 * 1024
// Printable non-whitespace ASCII (0x21..0x7e) excluding '|' (0x7c), and forbidding leading '/' or '\\' after https://.
const VERIFIED_PRINCIPAL_PATTERN = /^https:\/\/[\x21-\x2e\x30-\x5b\x5d-\x7b\x7d-\x7e][\x21-\x7b\x7d-\x7e]{0,199}\|[\x21-\x7b\x7d-\x7e]{1,200}$/
const DUE_WORK_OPEN_PHASES = ['preparing', 'ready', 'test_open'] as const

export type MeasurementAttestationOperator = {
  operatorPrincipal: string
  operatorRole: 'owner_operator' | 'designated_provisioning_operator'
  authorizationRef: string
}

// Server configuration only. No operator principal is provisioned here by default.
export const LEARN_MEASUREMENT_ATTESTATION_OPERATORS: MeasurementAttestationOperator[] = []

export const measurementAttestationOperatorRoleValidator = v.union(
  v.literal('owner_operator'),
  v.literal('designated_provisioning_operator'),
)

export const measurementAttestationAuthorityValidator = v.object({
  contractVersion: v.literal(LEARN_MEASUREMENT_ATTESTATION_CONTRACT_VERSION),
  operatorPrincipal: v.string(),
  operatorRole: measurementAttestationOperatorRoleValidator,
  authorizationRef: v.string(),
  attestedAt: v.number(),
})

export const catalogHistoryEvidenceValidator = v.object({
  scope: v.literal('owner_prospective_history'),
  instrumentationEpoch: v.string(),
  historyBasisVersion: v.string(),
  historyCoverageWatermark: v.string(),
  prospectiveCutoffAt: v.number(),
  evidenceDigest: v.string(),
  auditBasis: v.object({
    mode: v.literal('prospective_only'),
    backfillClaimed: v.literal(false),
    emptyCatalogAssumedClean: v.literal(false),
  }),
})

export const watermarkCoverageEvidenceValidator = v.object({
  scope: v.literal('owner_report_watermark_coverage'),
  expectedDueWorkThrough: v.number(),
  evidenceDigest: v.string(),
  auditBasis: v.object({
    mode: v.literal('prospective_source_verified'),
    backfillClaimed: v.literal(false),
  }),
})

export const catalogMutationResultValidator = v.object({
  contractVersion: v.literal(LEARN_MEASUREMENT_ATTESTATION_CONTRACT_VERSION),
  status: v.union(v.literal('created'), v.literal('updated'), v.literal('unchanged')),
  catalogId: v.id('learnAssessmentCatalogs'),
  catalogRevision: v.number(),
  instrumentationEpoch: v.string(),
  historyCompleteness: v.union(v.literal('unknown'), v.literal('prospective_complete')),
  historyBasisVersion: v.string(),
  historyCoverageWatermark: v.string(),
  measurementCapability: v.object({ enabled: v.boolean() }),
  createdAt: v.number(),
  evidenceDigest: v.union(v.string(), v.null()),
})

export const watermarkMutationResultValidator = v.object({
  contractVersion: v.literal(LEARN_MEASUREMENT_ATTESTATION_CONTRACT_VERSION),
  status: v.union(v.literal('updated'), v.literal('unchanged')),
  watermarkId: v.id('learnMeasurementSourceWatermarks'),
  sequence: v.number(),
  sourceVersion: v.literal(LEARN_V2_MEASUREMENT_REPORT_SOURCE_VERSION),
  dueWorkThrough: v.union(v.number(), v.null()),
  historyCoverage: v.union(v.literal('unknown'), v.literal('complete')),
  updatedAt: v.number(),
  evidenceDigest: v.union(v.string(), v.null()),
})

export const measurementAttestationStateValidator = v.object({
  contractVersion: v.literal(LEARN_MEASUREMENT_ATTESTATION_CONTRACT_VERSION),
  userExists: v.boolean(),
  deletionTombstonePresent: v.boolean(),
  learnV2EntitlementEnabled: v.boolean(),
  catalog: v.object({
    status: v.union(v.literal('missing'), v.literal('ambiguous'), v.literal('present')),
    catalogId: v.union(v.id('learnAssessmentCatalogs'), v.null()),
    catalogRevision: v.union(v.number(), v.null()),
    instrumentationEpoch: v.union(v.string(), v.null()),
    historyCompleteness: v.union(v.literal('unknown'), v.literal('prospective_complete'), v.null()),
    historyBasisVersion: v.union(v.string(), v.null()),
    historyCoverageWatermark: v.union(v.string(), v.null()),
    measurementCapabilityEnabled: v.union(v.boolean(), v.null()),
    createdAt: v.union(v.number(), v.null()),
    prospectiveAudit: v.union(
      v.object({
        eligibleForProspectiveComplete: v.boolean(),
        blockingReasons: v.array(v.string()),
        evidenceDigest: v.string(),
        observedCounts: v.object({
          exposures: v.number(),
          pilotStimulusExposures: v.number(),
          cases: v.number(),
          sessions: v.number(),
          threadActivities: v.number(),
          attempts: v.number(),
          responseSlots: v.number(),
          responses: v.number(),
          opportunities: v.number(),
        }),
        latestObservedAt: v.union(v.number(), v.null()),
        boundedOverflow: v.boolean(),
      }),
      v.null(),
    ),
  }),
  watermark: v.object({
    status: v.union(v.literal('missing'), v.literal('ambiguous'), v.literal('present')),
    watermarkId: v.union(v.id('learnMeasurementSourceWatermarks'), v.null()),
    sequence: v.union(v.number(), v.null()),
    sourceVersion: v.union(v.string(), v.null()),
    dueWorkThrough: v.union(v.number(), v.null()),
    historyCoverage: v.union(v.literal('unknown'), v.literal('complete'), v.null()),
    updatedAt: v.union(v.number(), v.null()),
    revoked: v.boolean(),
    hasRetiringPilot: v.boolean(),
    coverageAudit: v.union(
      v.object({
        eligibleForComplete: v.boolean(),
        blockingReasons: v.array(v.string()),
        evidenceDigest: v.string(),
        observedFactCount: v.number(),
        highestFactSequence: v.number(),
        retiredRangeCount: v.number(),
        boundedOverflow: v.boolean(),
      }),
      v.null(),
    ),
  }),
})

export type MeasurementAttestationAuthority = Infer<typeof measurementAttestationAuthorityValidator>
export type CatalogHistoryEvidence = Infer<typeof catalogHistoryEvidenceValidator>
export type WatermarkCoverageEvidence = Infer<typeof watermarkCoverageEvidenceValidator>
export type CatalogMutationResult = Infer<typeof catalogMutationResultValidator>
export type WatermarkMutationResult = Infer<typeof watermarkMutationResultValidator>
export type MeasurementAttestationState = Infer<typeof measurementAttestationStateValidator>

export type MeasurementAttestationErrorCode =
  | 'account_deletion_active'
  | 'ambiguous_catalog_rows'
  | 'ambiguous_prior_exposure'
  | 'ambiguous_watermark_rows'
  | 'attempt_history_overflow'
  | 'attestation_stale'
  | 'attestation_timestamp_in_future'
  | 'case_inventory_overflow'
  | 'catalog_basis_mismatch'
  | 'catalog_not_found'
  | 'catalog_pilot_retiring'
  | 'catalog_revision_conflict'
  | 'catalog_revision_exhausted'
  | 'due_work_coverage_in_future'
  | 'due_work_coverage_mismatch'
  | 'due_work_coverage_missing'
  | 'due_work_coverage_stale'
  | 'due_work_fault_present'
  | 'evidence_basis_required'
  | 'evidence_digest_mismatch'
  | 'exposure_history_overflow'
  | 'invalid_attestation_contract'
  | 'invalid_attestation_payload'
  | 'invalid_attestation_timestamp'
  | 'invalid_authorization_ref'
  | 'invalid_catalog_created_at'
  | 'invalid_catalog_revision'
  | 'invalid_evidence_digest'
  | 'invalid_expected_sequence'
  | 'invalid_history_basis_version'
  | 'invalid_history_coverage_watermark'
  | 'invalid_instrumentation_epoch'
  | 'invalid_operator_principal'
  | 'invalid_prospective_cutoff'
  | 'invalid_reason_code'
  | 'invalid_retired_fact_range'
  | 'invalid_token_identifier'
  | 'invalid_watermark_state'
  | 'learn_v2_entitlement_required'
  | 'legacy_independent_attempt_present'
  | 'legacy_independent_claim_present'
  | 'legacy_prior_attempt_present'
  | 'legacy_prior_session_present'
  | 'operator_account_deleted'
  | 'operator_not_authorized'
  | 'opportunity_history_overflow'
  | 'pilot_stimulus_history_overflow'
  | 'pre_catalog_case_present'
  | 'pre_catalog_exposure_present'
  | 'pre_catalog_opportunity_present'
  | 'pre_catalog_pilot_stimulus_exposure_present'
  | 'pre_catalog_response_present'
  | 'pre_catalog_response_slot_present'
  | 'pre_catalog_thread_activity_present'
  | 'reason_code_required'
  | 'response_history_overflow'
  | 'response_slot_history_overflow'
  | 'retired_pilot_stimulus_exposure_present'
  | 'self_attestation_denied'
  | 'session_history_overflow'
  | 'thread_activity_history_overflow'
  | 'unapplied_due_opportunity_present'
  | 'unclassified_assessment_case'
  | 'unidentified_imported_exposure'
  | 'unidentified_prior_exposure'
  | 'uninstrumented_prior_session_present'
  | 'uninstrumented_prior_thread_activity_present'
  | 'unrecorded_independent_attempt_present'
  | 'unresolved_due_work_present'
  | 'user_not_found'
  | 'watermark_fact_after_attestation'
  | 'watermark_fact_sequence_gap'
  | 'watermark_fact_verification_overflow'
  | 'watermark_fact_version_mismatch'
  | 'watermark_not_found'
  | 'watermark_pilot_retiring'
  | 'watermark_revoked'
  | 'watermark_sequence_behind_facts'
  | 'watermark_sequence_conflict'
  | 'watermark_source_version_mismatch'

export class MeasurementAttestationError extends Error {
  readonly code: MeasurementAttestationErrorCode

  constructor(code: MeasurementAttestationErrorCode) {
    super(code)
    this.name = 'MeasurementAttestationError'
    this.code = code
  }
}

type ReadCtx = Pick<QueryCtx, 'db'>

function fail(code: MeasurementAttestationErrorCode): never {
  throw new MeasurementAttestationError(code)
}

function isVerifiedPrincipal(value: string): boolean {
  if (!VERIFIED_PRINCIPAL_PATTERN.test(value)) return false
  const separator = value.indexOf('|')
  const issuer = value.slice(0, separator)
  if (issuer.includes('\\') || issuer.includes('?') || issuer.includes('#')) return false
  const authorityEnd = issuer.indexOf('/', 'https://'.length)
  const authority = authorityEnd === -1
    ? issuer.slice('https://'.length)
    : issuer.slice('https://'.length, authorityEnd)
  if (authority.includes('@')) return false
  try {
    const parsed = new URL(issuer)
    return (
      parsed.protocol === 'https:'
      && parsed.hostname.length > 0
      && !parsed.username
      && !parsed.password
      && !parsed.search
      && !parsed.hash
    )
  } catch {
    return false
  }
}

function isValidProvenanceToken(value: string): boolean {
  return value.toLowerCase() !== 'unknown' && learnVersionSchema.safeParse(value).success
}

function maxTimestampOrNull(values: readonly number[]): number | null {
  let max: number | null = null
  for (const value of values) {
    if (max === null || value > max) max = value
  }
  return max
}

function assertBoundedInput(value: unknown): void {
  try {
    learnSerializedBytes(value, MAX_ATTESTATION_INPUT_BYTES)
  } catch {
    fail('invalid_attestation_payload')
  }
}

function assertValidTokenIdentifier(tokenIdentifier: string): void {
  if (!isVerifiedPrincipal(tokenIdentifier)) fail('invalid_token_identifier')
}

function assertValidAuthorityFields(
  authority: MeasurementAttestationAuthority,
  targetTokenIdentifier: string,
  now: number,
): void {
  if (authority.contractVersion !== LEARN_MEASUREMENT_ATTESTATION_CONTRACT_VERSION) {
    fail('invalid_attestation_contract')
  }
  if (!isVerifiedPrincipal(authority.operatorPrincipal)) {
    fail('invalid_operator_principal')
  }
  if (!isValidProvenanceToken(authority.authorizationRef)) {
    fail('invalid_authorization_ref')
  }
  if (!learnTimestampSchema.safeParse(authority.attestedAt).success) {
    fail('invalid_attestation_timestamp')
  }
  if (authority.attestedAt > now) {
    fail('attestation_timestamp_in_future')
  }
  if (now - authority.attestedAt > LEARN_MEASUREMENT_ATTESTATION_MAX_AGE_MS) {
    fail('attestation_stale')
  }
  const authorizedOperator = LEARN_MEASUREMENT_ATTESTATION_OPERATORS.some(entry =>
    entry.operatorPrincipal === authority.operatorPrincipal
    && entry.operatorRole === authority.operatorRole
    && entry.authorizationRef === authority.authorizationRef,
  )
  if (!authorizedOperator) {
    fail('operator_not_authorized')
  }
  if (
    authority.operatorRole !== 'owner_operator'
    && authority.operatorPrincipal === targetTokenIdentifier
  ) {
    fail('self_attestation_denied')
  }
}

async function requireLiveTargetUser(
  ctx: MutationCtx,
  tokenIdentifier: string,
  authority: MeasurementAttestationAuthority,
  now: number,
): Promise<Doc<'users'>> {
  assertValidAuthorityFields(authority, tokenIdentifier, now)
  assertValidTokenIdentifier(tokenIdentifier)
  if (await hasAccountDeletionTombstone(ctx, authority.operatorPrincipal)) {
    fail('operator_account_deleted')
  }
  if (await hasAccountDeletionTombstone(ctx, tokenIdentifier)) {
    fail('account_deletion_active')
  }
  const user = await ctx.db
    .query('users')
    .withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', tokenIdentifier))
    .unique()
  if (!user) fail('user_not_found')
  return user
}

async function readSingleCatalog(
  ctx: ReadCtx,
  userId: string,
): Promise<{ status: 'missing' } | { status: 'ambiguous' } | { status: 'present', row: Doc<'learnAssessmentCatalogs'> }> {
  const rows = await ctx.db
    .query('learnAssessmentCatalogs')
    .withIndex('by_userId', q => q.eq('userId', userId))
    .take(2)
  if (rows.length === 0) return { status: 'missing' }
  if (rows.length > 1) return { status: 'ambiguous' }
  return { status: 'present', row: rows[0]! }
}

async function readSingleWatermark(
  ctx: ReadCtx,
  userId: string,
): Promise<{ status: 'missing' } | { status: 'ambiguous' } | { status: 'present', row: Doc<'learnMeasurementSourceWatermarks'> }> {
  const rows = await ctx.db
    .query('learnMeasurementSourceWatermarks')
    .withIndex('by_userId', q => q.eq('userId', userId))
    .take(2)
  if (rows.length === 0) return { status: 'missing' }
  if (rows.length > 1) return { status: 'ambiguous' }
  return { status: 'present', row: rows[0]! }
}

type CatalogProspectiveAudit = {
  eligibleForProspectiveComplete: boolean
  blockingReasons: MeasurementAttestationErrorCode[]
  evidenceDigest: string
  observedCounts: {
    exposures: number
    pilotStimulusExposures: number
    cases: number
    sessions: number
    threadActivities: number
    attempts: number
    responseSlots: number
    responses: number
    opportunities: number
  }
  latestObservedAt: number | null
  boundedOverflow: boolean
}

export async function inspectCatalogProspectiveHistory(
  ctx: ReadCtx,
  userId: string,
  catalog: Doc<'learnAssessmentCatalogs'>,
  user?: Doc<'users'> | null,
): Promise<CatalogProspectiveAudit> {
  const reasons = new Set<MeasurementAttestationErrorCode>()
  const resolvedUser = user === undefined
    ? await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', userId)).unique()
    : user
  const hasRetiringPilot = resolvedUser?.hasRetiringPilot === true
  if (hasRetiringPilot) {
    reasons.add('catalog_pilot_retiring')
  }
  if (!learnSequenceSchema.safeParse(catalog.catalogRevision).success) {
    reasons.add('invalid_catalog_revision')
  }
  if (!isValidProvenanceToken(catalog.instrumentationEpoch)) {
    reasons.add('invalid_instrumentation_epoch')
  }
  if (!isValidProvenanceToken(catalog.historyBasisVersion)) {
    reasons.add('invalid_history_basis_version')
  }
  if (!isValidProvenanceToken(catalog.historyCoverageWatermark)) {
    reasons.add('invalid_history_coverage_watermark')
  }
  if (!learnTimestampSchema.safeParse(catalog.createdAt).success) {
    reasons.add('invalid_catalog_created_at')
  }

  const limit = LEARN_MEASUREMENT_ATTESTATION_SCAN_LIMIT
  const [
    exposures,
    pilotStimulusExposures,
    cases,
    sessions,
    threadActivities,
    attempts,
    responseSlots,
    responses,
    opportunities,
  ] = await Promise.all([
    ctx.db.query('learnAssessmentExposures').withIndex('by_userId', q => q.eq('userId', userId)).take(limit + 1),
    ctx.db.query('learnPilotStimulusExposures').withIndex('by_userId', q => q.eq('userId', userId)).take(limit + 1),
    ctx.db.query('learnAssessmentCases').withIndex('by_userId', q => q.eq('userId', userId)).take(limit + 1),
    ctx.db.query('studySessions').withIndex('by_userId', q => q.eq('userId', userId)).take(limit + 1),
    ctx.db.query('learningThreadActivities').withIndex('by_userId', q => q.eq('userId', userId)).take(limit + 1),
    ctx.db.query('masteryAttempts').withIndex('by_userId', q => q.eq('userId', userId)).take(limit + 1),
    ctx.db.query('learnResponseSlots').withIndex('by_userId', q => q.eq('userId', userId)).take(limit + 1),
    ctx.db.query('learnResponses').withIndex('by_userId', q => q.eq('userId', userId)).take(limit + 1),
    ctx.db.query('learnAssessmentOpportunities').withIndex('by_userId', q => q.eq('userId', userId)).take(limit + 1),
  ])

  let boundedOverflow = false
  if (exposures.length > limit) {
    boundedOverflow = true
    reasons.add('exposure_history_overflow')
  }
  if (pilotStimulusExposures.length > limit) {
    boundedOverflow = true
    reasons.add('pilot_stimulus_history_overflow')
  }
  if (cases.length > limit) {
    boundedOverflow = true
    reasons.add('case_inventory_overflow')
  }
  if (sessions.length > limit) {
    boundedOverflow = true
    reasons.add('session_history_overflow')
  }
  if (threadActivities.length > limit) {
    boundedOverflow = true
    reasons.add('thread_activity_history_overflow')
  }
  if (attempts.length > limit) {
    boundedOverflow = true
    reasons.add('attempt_history_overflow')
  }
  if (responseSlots.length > limit) {
    boundedOverflow = true
    reasons.add('response_slot_history_overflow')
  }
  if (responses.length > limit) {
    boundedOverflow = true
    reasons.add('response_history_overflow')
  }
  if (opportunities.length > limit) {
    boundedOverflow = true
    reasons.add('opportunity_history_overflow')
  }

  const boundedExposures = exposures.slice(0, limit)
  const boundedPilotStimulusExposures = pilotStimulusExposures.slice(0, limit)
  const boundedCases = cases.slice(0, limit)
  const boundedSessions = sessions.slice(0, limit)
  const boundedThreadActivities = threadActivities.slice(0, limit)
  const boundedAttempts = attempts.slice(0, limit)
  const boundedResponseSlots = responseSlots.slice(0, limit)
  const boundedResponses = responses.slice(0, limit)
  const boundedOpportunities = opportunities.slice(0, limit)

  const trackedExposureSessionIds = new Set<Id<'studySessions'>>()
  const trackedExposureActivityIds = new Set<Id<'learningThreadActivities'>>()
  const liveExposureStimulusHashes = new Set<string>()
  for (const row of boundedExposures) {
    if (row.status === 'unknown' || row.status === 'possible') {
      reasons.add('ambiguous_prior_exposure')
    }
    if (row.purpose === 'imported' && row.observedAt === undefined) {
      reasons.add('ambiguous_prior_exposure')
    }
    if (
      row._creationTime < catalog.createdAt
      || row.createdAt < catalog.createdAt
      || row.serverTime < catalog.createdAt
      || (row.observedAt !== undefined && row.observedAt < catalog.createdAt)
    ) {
      reasons.add('pre_catalog_exposure_present')
    }
    const isDeniedHelp = row.status === 'requested_denied' && row.purpose === 'assistance_requested_denied'
    if (!isDeniedHelp && row.caseId === undefined) {
      reasons.add(row.purpose === 'imported' ? 'unidentified_imported_exposure' : 'unidentified_prior_exposure')
    }
    if (
      !isDeniedHelp
      && (row.status === 'granted' || row.status === 'acknowledged' || row.status === 'known')
    ) {
      if (row.studySessionId !== undefined) {
        trackedExposureSessionIds.add(row.studySessionId)
      }
      if (row.activityId !== undefined) {
        trackedExposureActivityIds.add(row.activityId)
      }
      if (row.stimulusHash !== undefined) {
        liveExposureStimulusHashes.add(row.stimulusHash)
      }
    }
  }

  for (const row of boundedPilotStimulusExposures) {
    if (row._creationTime < catalog.createdAt) {
      reasons.add('pre_catalog_pilot_stimulus_exposure_present')
    }
    if (!liveExposureStimulusHashes.has(row.stimulusHash)) {
      reasons.add('retired_pilot_stimulus_exposure_present')
    }
  }

  for (const row of boundedCases) {
    if (row._creationTime < catalog.createdAt || row.createdAt < catalog.createdAt) {
      reasons.add('pre_catalog_case_present')
    }
    if (row.usageClass === 'unknown') {
      reasons.add('unclassified_assessment_case')
    }
  }

  for (const row of boundedSessions) {
    if (row._creationTime < catalog.createdAt) {
      reasons.add('legacy_prior_session_present')
    } else {
      const strictlyUngenerated =
        (row.status === 'planned' || row.status === 'generation_failed')
        && row.startedSessionContentId === undefined
        && row.substantiveHintUsedAt === undefined
        && row.answerRevealedAt === undefined
      if (!strictlyUngenerated && !trackedExposureSessionIds.has(row._id)) {
        reasons.add('uninstrumented_prior_session_present')
      }
    }
  }

  for (const row of boundedThreadActivities) {
    if (row.createdAt < catalog.createdAt || row._creationTime < catalog.createdAt) {
      reasons.add('pre_catalog_thread_activity_present')
    } else if (!trackedExposureActivityIds.has(row._id)) {
      reasons.add('uninstrumented_prior_thread_activity_present')
    }
  }

  for (const row of boundedAttempts) {
    if (
      row._creationTime < catalog.createdAt
      || row.attemptedAt < catalog.createdAt
      || (row.acceptedAt !== undefined && row.acceptedAt < catalog.createdAt)
      || row.submissionId === undefined
    ) {
      reasons.add('legacy_prior_attempt_present')
    }
  }

  for (const row of boundedResponseSlots) {
    if (row.createdAt < catalog.createdAt || row._creationTime < catalog.createdAt) {
      reasons.add('pre_catalog_response_slot_present')
    }
  }

  for (const row of boundedResponses) {
    if (
      row._creationTime < catalog.createdAt
      || row.createdAt < catalog.createdAt
      || row.acceptedAt < catalog.createdAt
    ) {
      reasons.add('pre_catalog_response_present')
    }
  }

  for (const row of boundedOpportunities) {
    if (row.createdAt < catalog.createdAt || row._creationTime < catalog.createdAt) {
      reasons.add('pre_catalog_opportunity_present')
    }
  }

  const blockingReasons = [...reasons].sort()
  const observedCounts = {
    exposures: boundedExposures.length,
    pilotStimulusExposures: boundedPilotStimulusExposures.length,
    cases: boundedCases.length,
    sessions: boundedSessions.length,
    threadActivities: boundedThreadActivities.length,
    attempts: boundedAttempts.length,
    responseSlots: boundedResponseSlots.length,
    responses: boundedResponses.length,
    opportunities: boundedOpportunities.length,
  }
  const latestObservedTimestamps = {
    // Convex _creationTime carries a sub-millisecond fractional suffix; floor to integer ms for cutoff/digest comparisons.
    exposureServerTime: maxTimestampOrNull(
      boundedExposures.flatMap(row => [
        Math.floor(row._creationTime),
        row.createdAt,
        row.serverTime,
        ...(row.observedAt !== undefined ? [row.observedAt] : []),
      ]),
    ),
    pilotStimulusExposureCreationTime: maxTimestampOrNull(boundedPilotStimulusExposures.map(row => Math.floor(row._creationTime))),
    caseCreatedAt: maxTimestampOrNull(boundedCases.flatMap(row => [Math.floor(row._creationTime), row.createdAt])),
    sessionCreationTime: maxTimestampOrNull(boundedSessions.map(row => Math.floor(row._creationTime))),
    threadActivityAt: maxTimestampOrNull(boundedThreadActivities.flatMap(row => [Math.floor(row._creationTime), row.createdAt, row.updatedAt])),
    attemptAt: maxTimestampOrNull(boundedAttempts.flatMap(row => [
      Math.floor(row._creationTime),
      row.attemptedAt,
      ...(row.acceptedAt !== undefined ? [row.acceptedAt] : []),
    ])),
    responseSlotCreatedAt: maxTimestampOrNull(boundedResponseSlots.flatMap(row => [Math.floor(row._creationTime), row.createdAt])),
    responseAcceptedAt: maxTimestampOrNull(boundedResponses.flatMap(row => [Math.floor(row._creationTime), row.createdAt, row.acceptedAt])),
    opportunityCreatedAt: maxTimestampOrNull(boundedOpportunities.flatMap(row => [Math.floor(row._creationTime), row.createdAt])),
  }
  const latestObservedAt = maxTimestampOrNull(
    Object.values(latestObservedTimestamps).filter((value): value is number => value !== null),
  )
  const evidenceDigest = await privacyDigest({
    contractVersion: LEARN_MEASUREMENT_ATTESTATION_CONTRACT_VERSION,
    scope: 'owner_prospective_history',
    userId,
    catalogCreatedAt: catalog.createdAt,
    instrumentationEpoch: catalog.instrumentationEpoch,
    historyBasisVersion: catalog.historyBasisVersion,
    historyCoverageWatermark: catalog.historyCoverageWatermark,
    hasRetiringPilot,
    boundedOverflow,
    blockingReasons,
    observedCounts,
    latestObservedTimestamps,
  })

  return {
    eligibleForProspectiveComplete: blockingReasons.length === 0,
    blockingReasons,
    evidenceDigest,
    observedCounts,
    latestObservedAt,
    boundedOverflow,
  }
}

type WatermarkCoverageAudit = {
  eligibleForComplete: boolean
  blockingReasons: MeasurementAttestationErrorCode[]
  evidenceDigest: string
  observedFactCount: number
  highestFactSequence: number
  retiredRangeCount: number
  latestFactOccurredAt: number | null
  boundedOverflow: boolean
}

export async function inspectWatermarkCoverage(
  ctx: ReadCtx,
  userId: string,
  watermark: Doc<'learnMeasurementSourceWatermarks'>,
  user?: Doc<'users'> | null,
  now = Date.now(),
): Promise<WatermarkCoverageAudit> {
  const reasons = new Set<MeasurementAttestationErrorCode>()
  const resolvedUser = user === undefined
    ? await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', userId)).unique()
    : user
  const parsedWatermark = learnReportSourceWatermarkSchema.safeParse({
    sourceVersion: watermark.sourceVersion,
    sequence: watermark.sequence,
    dueWorkThrough: watermark.dueWorkThrough,
    historyCoverage: watermark.historyCoverage,
    updatedAt: watermark.updatedAt,
  })
  if (!parsedWatermark.success) {
    reasons.add('invalid_watermark_state')
  }
  if (watermark.sourceVersion !== LEARN_V2_MEASUREMENT_REPORT_SOURCE_VERSION) {
    reasons.add('watermark_source_version_mismatch')
  }
  if (watermark.reportRevokedAt !== undefined) {
    reasons.add('watermark_revoked')
  }
  const hasRetiringPilot = watermark.hasRetiringPilot === true || resolvedUser?.hasRetiringPilot === true
  if (hasRetiringPilot) {
    reasons.add('watermark_pilot_retiring')
  }
  if (watermark.dueWorkThrough === null) {
    reasons.add('due_work_coverage_missing')
  } else if (watermark.dueWorkThrough > now) {
    reasons.add('due_work_coverage_in_future')
  }

  const limit = LEARN_MEASUREMENT_ATTESTATION_SCAN_LIMIT
  const dueWorkCutoff = watermark.dueWorkThrough
  const [
    parkedWork,
    terminalWork,
    pendingWork,
    scheduledDueWork,
    legacyClaim,
    factBeyondWatermark,
    factsUpToWatermark,
    attempts,
  ] = await Promise.all([
    ctx.db.query('learnMeasurementDueWork').withIndex('by_userId_and_state_and_dueAt', q => q.eq('userId', userId).eq('state', 'parked')).first(),
    ctx.db.query('learnMeasurementDueWork').withIndex('by_userId_and_state_and_dueAt', q => q.eq('userId', userId).eq('state', 'terminal')).first(),
    ctx.db.query('learnMeasurementDueWork').withIndex('by_userId_and_state_and_dueAt', q => q.eq('userId', userId).eq('state', 'pending')).first(),
    dueWorkCutoff === null
      ? Promise.resolve(null)
      : ctx.db.query('learnMeasurementDueWork').withIndex('by_userId_and_state_and_dueAt', q =>
        q.eq('userId', userId).eq('state', 'scheduled').lte('dueAt', dueWorkCutoff)).first(),
    ctx.db.query('learnMeasurementReportFacts').withIndex('by_userId_and_fact_kind', q =>
      q.eq('userId', userId).eq('fact.kind', 'independent_claim')).first(),
    ctx.db.query('learnMeasurementReportFacts').withIndex('by_userId_and_sequence', q =>
      q.eq('userId', userId).gt('sequence', watermark.sequence)).first(),
    ctx.db.query('learnMeasurementReportFacts').withIndex('by_userId_and_sequence', q =>
      q.eq('userId', userId).lte('sequence', watermark.sequence)).take(limit + 1),
    ctx.db.query('masteryAttempts').withIndex('by_userId', q => q.eq('userId', userId)).take(limit + 1),
  ])

  if (parkedWork || terminalWork) {
    reasons.add('due_work_fault_present')
  }
  if (pendingWork || scheduledDueWork) {
    reasons.add('unresolved_due_work_present')
  }
  if (dueWorkCutoff !== null) {
    const unappliedOpening = await ctx.db
      .query('learnAssessmentOpportunities')
      .withIndex('by_userId_and_phase_and_openAt', q =>
        q.eq('userId', userId).eq('phase', 'preparing').lte('openAt', dueWorkCutoff))
      .first()
    if (unappliedOpening) {
      reasons.add('unapplied_due_opportunity_present')
    } else {
      for (const phase of DUE_WORK_OPEN_PHASES) {
        const unappliedClosing = await ctx.db
          .query('learnAssessmentOpportunities')
          .withIndex('by_userId_and_phase_and_closeAt', q =>
            q.eq('userId', userId).eq('phase', phase).lte('closeAt', dueWorkCutoff))
          .first()
        if (unappliedClosing) {
          reasons.add('unapplied_due_opportunity_present')
          break
        }
      }
    }
  }
  if (legacyClaim) {
    reasons.add('legacy_independent_claim_present')
  }
  if (factBeyondWatermark) {
    reasons.add('watermark_sequence_behind_facts')
  }

  let boundedOverflow = false
  if (factsUpToWatermark.length > limit) {
    boundedOverflow = true
    reasons.add('watermark_fact_verification_overflow')
  }
  if (attempts.length > limit) {
    boundedOverflow = true
    reasons.add('attempt_history_overflow')
  }

  const boundedFacts = factsUpToWatermark.slice(0, limit)
  const boundedAttempts = attempts.slice(0, limit)

  let expectedSeq = 1
  let highestFactSequence = 0
  let retiredRangeCount = 0
  let latestFactOccurredAt: number | null = null
  const recordedScoreSubmissionByAttemptId = new Map<Id<'masteryAttempts'>, Id<'learnResponses'>>()
  const recordedIndependentClaimScopes = new Set<string>()

  for (const row of boundedFacts) {
    if (row.factVersion !== watermark.sourceVersion) {
      reasons.add('watermark_fact_version_mismatch')
    }
    if (!Number.isSafeInteger(row.sequence) || row.sequence < 1 || row.sequence !== expectedSeq) {
      reasons.add('watermark_fact_sequence_gap')
    }
    if (row.fact.kind === 'scope_retired') {
      const retiredThrough = row.retiredThrough ?? row.sequence
      if (
        row.learningVoidId !== undefined
        || !Number.isSafeInteger(retiredThrough)
        || retiredThrough < row.sequence
        || retiredThrough > watermark.sequence
      ) {
        reasons.add('invalid_retired_fact_range')
      } else {
        retiredRangeCount++
        if (retiredThrough > highestFactSequence) highestFactSequence = retiredThrough
        expectedSeq = retiredThrough + 1
      }
    } else {
      if (row.retiredThrough !== undefined) {
        reasons.add('invalid_retired_fact_range')
      }
      if (row.fact.kind === 'score') {
        recordedScoreSubmissionByAttemptId.set(row.fact.attemptId, row.fact.submissionId)
      } else if (row.fact.kind === 'independent_claim_v2') {
        recordedIndependentClaimScopes.add(`${row.fact.blueprintRevisionId}:${row.fact.objectiveId}`)
      }
      if (row.sequence > highestFactSequence) highestFactSequence = row.sequence
      expectedSeq = row.sequence + 1
    }
    if (latestFactOccurredAt === null || row.occurredAt > latestFactOccurredAt) {
      latestFactOccurredAt = row.occurredAt
    }
  }

  for (const attempt of boundedAttempts) {
    const reachedIndependentOrRetained =
      attempt.masteryStateAfter === 'independent'
      || attempt.masteryStateAfter === 'retained'
      || attempt.result === 'independent'
      || attempt.result === 'retained'
    if (
      attempt.submissionId === undefined
      && (
        reachedIndependentOrRetained
        || attempt.kind === undefined
        || attempt.kind !== 'calibration'
      )
    ) {
      reasons.add('legacy_independent_attempt_present')
    } else if (
      attempt.submissionId !== undefined
      && attempt.kind !== 'calibration'
      && reachedIndependentOrRetained
    ) {
      const hasScoreFact = recordedScoreSubmissionByAttemptId.get(attempt._id) === attempt.submissionId
      const hasClaimFact =
        attempt.blueprintRevisionId !== undefined
        && recordedIndependentClaimScopes.has(`${attempt.blueprintRevisionId}:${attempt.objectiveId}`)
      if (!hasScoreFact || !hasClaimFact) {
        reasons.add('unrecorded_independent_attempt_present')
      }
    }
  }

  if (!boundedOverflow && expectedSeq !== watermark.sequence + 1) {
    reasons.add('watermark_fact_sequence_gap')
  }
  if (dueWorkCutoff !== null && latestFactOccurredAt !== null && dueWorkCutoff < latestFactOccurredAt) {
    reasons.add('due_work_coverage_stale')
  }
  if (latestFactOccurredAt !== null && latestFactOccurredAt > now) {
    reasons.add('watermark_fact_after_attestation')
  }

  const blockingReasons = [...reasons].sort()
  const evidenceDigest = await privacyDigest({
    contractVersion: LEARN_MEASUREMENT_ATTESTATION_CONTRACT_VERSION,
    scope: 'owner_report_watermark_coverage',
    userId,
    sequence: watermark.sequence,
    sourceVersion: watermark.sourceVersion,
    dueWorkThrough: watermark.dueWorkThrough,
    revoked: watermark.reportRevokedAt !== undefined,
    hasRetiringPilot,
    boundedOverflow,
    blockingReasons,
    observedFactCount: boundedFacts.length,
    highestFactSequence,
    retiredRangeCount,
    latestFactOccurredAt,
  })

  return {
    eligibleForComplete: blockingReasons.length === 0,
    blockingReasons,
    evidenceDigest,
    observedFactCount: boundedFacts.length,
    highestFactSequence,
    retiredRangeCount,
    latestFactOccurredAt,
    boundedOverflow,
  }
}

export async function provisionAssessmentCatalogInTx(
  ctx: MutationCtx,
  args: {
    tokenIdentifier: string
    authority: MeasurementAttestationAuthority
    instrumentationEpoch: string
    historyBasisVersion: string
    historyCoverageWatermark: string
    measurementCapability: { enabled: boolean }
    expectedCatalogRevision?: number
  },
): Promise<CatalogMutationResult> {
  assertBoundedInput(args)
  const now = Date.now()
  if (!isValidProvenanceToken(args.instrumentationEpoch)) fail('invalid_instrumentation_epoch')
  if (!isValidProvenanceToken(args.historyBasisVersion)) fail('invalid_history_basis_version')
  if (!isValidProvenanceToken(args.historyCoverageWatermark)) fail('invalid_history_coverage_watermark')
  if (args.expectedCatalogRevision !== undefined && !learnSequenceSchema.safeParse(args.expectedCatalogRevision).success) {
    fail('invalid_catalog_revision')
  }

  const user = await requireLiveTargetUser(ctx, args.tokenIdentifier, args.authority, now)
  if (args.measurementCapability.enabled && user.learnV2Entitlement?.enabled !== true) {
    fail('learn_v2_entitlement_required')
  }

  const existing = await readSingleCatalog(ctx, args.tokenIdentifier)
  if (existing.status === 'ambiguous') fail('ambiguous_catalog_rows')

  if (existing.status === 'missing') {
    if (args.expectedCatalogRevision !== undefined) fail('catalog_revision_conflict')
    const catalogRevision = 1
    const catalogId = await ctx.db.insert('learnAssessmentCatalogs', {
      userId: args.tokenIdentifier,
      storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
      createdAt: now,
      catalogRevision,
      instrumentationEpoch: args.instrumentationEpoch,
      historyCompleteness: 'unknown',
      historyBasisVersion: args.historyBasisVersion,
      historyCoverageWatermark: args.historyCoverageWatermark,
      measurementCapability: { enabled: args.measurementCapability.enabled },
    })
    return {
      contractVersion: LEARN_MEASUREMENT_ATTESTATION_CONTRACT_VERSION,
      status: 'created',
      catalogId,
      catalogRevision,
      instrumentationEpoch: args.instrumentationEpoch,
      historyCompleteness: 'unknown',
      historyBasisVersion: args.historyBasisVersion,
      historyCoverageWatermark: args.historyCoverageWatermark,
      measurementCapability: { enabled: args.measurementCapability.enabled },
      createdAt: now,
      evidenceDigest: null,
    }
  }

  const catalog = existing.row
  if (!learnSequenceSchema.safeParse(catalog.catalogRevision).success) {
    fail('invalid_catalog_revision')
  }

  const sameProvenance =
    catalog.instrumentationEpoch === args.instrumentationEpoch
    && catalog.historyBasisVersion === args.historyBasisVersion
    && catalog.historyCoverageWatermark === args.historyCoverageWatermark
  const sameCapability =
    catalog.measurementCapability !== undefined
    && catalog.measurementCapability.enabled === args.measurementCapability.enabled

  if (args.expectedCatalogRevision === undefined) {
    if (
      catalog.catalogRevision === 1
      && catalog.historyCompleteness === 'unknown'
      && sameProvenance
      && sameCapability
    ) {
      return {
        contractVersion: LEARN_MEASUREMENT_ATTESTATION_CONTRACT_VERSION,
        status: 'unchanged',
        catalogId: catalog._id,
        catalogRevision: catalog.catalogRevision,
        instrumentationEpoch: catalog.instrumentationEpoch,
        historyCompleteness: catalog.historyCompleteness,
        historyBasisVersion: catalog.historyBasisVersion,
        historyCoverageWatermark: catalog.historyCoverageWatermark,
        measurementCapability: { enabled: args.measurementCapability.enabled },
        createdAt: catalog.createdAt,
        evidenceDigest: null,
      }
    }
    fail('catalog_revision_conflict')
  }

  if (args.expectedCatalogRevision !== catalog.catalogRevision) {
    fail('catalog_revision_conflict')
  }

  if (sameProvenance && sameCapability) {
    return {
      contractVersion: LEARN_MEASUREMENT_ATTESTATION_CONTRACT_VERSION,
      status: 'unchanged',
      catalogId: catalog._id,
      catalogRevision: catalog.catalogRevision,
      instrumentationEpoch: catalog.instrumentationEpoch,
      historyCompleteness: catalog.historyCompleteness,
      historyBasisVersion: catalog.historyBasisVersion,
      historyCoverageWatermark: catalog.historyCoverageWatermark,
      measurementCapability: { enabled: args.measurementCapability.enabled },
      createdAt: catalog.createdAt,
      evidenceDigest: null,
    }
  }

  const nextRevision = catalog.catalogRevision + 1
  if (!Number.isSafeInteger(nextRevision)) fail('catalog_revision_exhausted')

  // Rotating epoch, basis, or coverage watermark invalidates any prior
  // prospective_complete attestation; completeness must be re-attested explicitly.
  const nextHistoryCompleteness: 'unknown' | 'prospective_complete' =
    sameProvenance ? catalog.historyCompleteness : 'unknown'

  await ctx.db.patch(catalog._id, {
    catalogRevision: nextRevision,
    instrumentationEpoch: args.instrumentationEpoch,
    historyCompleteness: nextHistoryCompleteness,
    historyBasisVersion: args.historyBasisVersion,
    historyCoverageWatermark: args.historyCoverageWatermark,
    measurementCapability: { enabled: args.measurementCapability.enabled },
  })

  return {
    contractVersion: LEARN_MEASUREMENT_ATTESTATION_CONTRACT_VERSION,
    status: 'updated',
    catalogId: catalog._id,
    catalogRevision: nextRevision,
    instrumentationEpoch: args.instrumentationEpoch,
    historyCompleteness: nextHistoryCompleteness,
    historyBasisVersion: args.historyBasisVersion,
    historyCoverageWatermark: args.historyCoverageWatermark,
    measurementCapability: { enabled: args.measurementCapability.enabled },
    createdAt: catalog.createdAt,
    evidenceDigest: null,
  }
}

export async function setLearnerMeasurementCapabilityInTx(
  ctx: MutationCtx,
  args: {
    tokenIdentifier: string
    authority: MeasurementAttestationAuthority
    enabled: boolean
    expectedCatalogRevision: number
    reasonCode?: string
  },
): Promise<CatalogMutationResult> {
  assertBoundedInput(args)
  const now = Date.now()
  if (!learnSequenceSchema.safeParse(args.expectedCatalogRevision).success) {
    fail('invalid_catalog_revision')
  }
  if (args.reasonCode !== undefined && !learnCodeSchema.safeParse(args.reasonCode).success) {
    fail('invalid_reason_code')
  }

  const user = await requireLiveTargetUser(ctx, args.tokenIdentifier, args.authority, now)
  if (args.enabled && user.learnV2Entitlement?.enabled !== true) {
    fail('learn_v2_entitlement_required')
  }

  const existing = await readSingleCatalog(ctx, args.tokenIdentifier)
  if (existing.status === 'missing') fail('catalog_not_found')
  if (existing.status === 'ambiguous') fail('ambiguous_catalog_rows')

  const catalog = existing.row
  if (!learnSequenceSchema.safeParse(catalog.catalogRevision).success) {
    fail('invalid_catalog_revision')
  }
  if (args.expectedCatalogRevision !== catalog.catalogRevision) {
    fail('catalog_revision_conflict')
  }
  if (args.enabled) {
    if (!isValidProvenanceToken(catalog.instrumentationEpoch)) fail('invalid_instrumentation_epoch')
    if (!isValidProvenanceToken(catalog.historyBasisVersion)) fail('invalid_history_basis_version')
    if (!isValidProvenanceToken(catalog.historyCoverageWatermark)) fail('invalid_history_coverage_watermark')
  }

  if (catalog.measurementCapability !== undefined && catalog.measurementCapability.enabled === args.enabled) {
    return {
      contractVersion: LEARN_MEASUREMENT_ATTESTATION_CONTRACT_VERSION,
      status: 'unchanged',
      catalogId: catalog._id,
      catalogRevision: catalog.catalogRevision,
      instrumentationEpoch: catalog.instrumentationEpoch,
      historyCompleteness: catalog.historyCompleteness,
      historyBasisVersion: catalog.historyBasisVersion,
      historyCoverageWatermark: catalog.historyCoverageWatermark,
      measurementCapability: { enabled: args.enabled },
      createdAt: catalog.createdAt,
      evidenceDigest: null,
    }
  }

  const nextRevision = catalog.catalogRevision + 1
  if (!Number.isSafeInteger(nextRevision)) fail('catalog_revision_exhausted')

  await ctx.db.patch(catalog._id, {
    catalogRevision: nextRevision,
    measurementCapability: { enabled: args.enabled },
  })

  return {
    contractVersion: LEARN_MEASUREMENT_ATTESTATION_CONTRACT_VERSION,
    status: 'updated',
    catalogId: catalog._id,
    catalogRevision: nextRevision,
    instrumentationEpoch: catalog.instrumentationEpoch,
    historyCompleteness: catalog.historyCompleteness,
    historyBasisVersion: catalog.historyBasisVersion,
    historyCoverageWatermark: catalog.historyCoverageWatermark,
    measurementCapability: { enabled: args.enabled },
    createdAt: catalog.createdAt,
    evidenceDigest: null,
  }
}

export async function attestCatalogHistoryCompletenessInTx(
  ctx: MutationCtx,
  args: {
    tokenIdentifier: string
    authority: MeasurementAttestationAuthority
    historyCompleteness: 'unknown' | 'prospective_complete'
    expectedCatalogRevision: number
    evidence?: CatalogHistoryEvidence
    reasonCode?: string
  },
): Promise<CatalogMutationResult> {
  assertBoundedInput(args)
  const now = Date.now()
  if (!learnSequenceSchema.safeParse(args.expectedCatalogRevision).success) {
    fail('invalid_catalog_revision')
  }
  if (args.reasonCode !== undefined && !learnCodeSchema.safeParse(args.reasonCode).success) {
    fail('invalid_reason_code')
  }

  const user = await requireLiveTargetUser(ctx, args.tokenIdentifier, args.authority, now)

  const existing = await readSingleCatalog(ctx, args.tokenIdentifier)
  if (existing.status === 'missing') fail('catalog_not_found')
  if (existing.status === 'ambiguous') fail('ambiguous_catalog_rows')

  const catalog = existing.row
  if (!learnSequenceSchema.safeParse(catalog.catalogRevision).success) {
    fail('invalid_catalog_revision')
  }
  if (args.expectedCatalogRevision !== catalog.catalogRevision) {
    fail('catalog_revision_conflict')
  }

  if (args.historyCompleteness === 'unknown') {
    if (!args.reasonCode) fail('reason_code_required')
    if (catalog.historyCompleteness === 'unknown') {
      return {
        contractVersion: LEARN_MEASUREMENT_ATTESTATION_CONTRACT_VERSION,
        status: 'unchanged',
        catalogId: catalog._id,
        catalogRevision: catalog.catalogRevision,
        instrumentationEpoch: catalog.instrumentationEpoch,
        historyCompleteness: 'unknown',
        historyBasisVersion: catalog.historyBasisVersion,
        historyCoverageWatermark: catalog.historyCoverageWatermark,
        measurementCapability: { enabled: catalog.measurementCapability?.enabled === true },
        createdAt: catalog.createdAt,
        evidenceDigest: null,
      }
    }

    const nextRevision = catalog.catalogRevision + 1
    if (!Number.isSafeInteger(nextRevision)) fail('catalog_revision_exhausted')

    await ctx.db.patch(catalog._id, {
      catalogRevision: nextRevision,
      historyCompleteness: 'unknown',
    })

    return {
      contractVersion: LEARN_MEASUREMENT_ATTESTATION_CONTRACT_VERSION,
      status: 'updated',
      catalogId: catalog._id,
      catalogRevision: nextRevision,
      instrumentationEpoch: catalog.instrumentationEpoch,
      historyCompleteness: 'unknown',
      historyBasisVersion: catalog.historyBasisVersion,
      historyCoverageWatermark: catalog.historyCoverageWatermark,
      measurementCapability: { enabled: catalog.measurementCapability?.enabled === true },
      createdAt: catalog.createdAt,
      evidenceDigest: null,
    }
  }

  // Elevating to prospective_complete requires explicit verified evidence pinned
  // to live owner records and matching the catalog's provenance basis.
  const evidence = args.evidence
  if (!evidence) fail('evidence_basis_required')
  if (!isValidProvenanceToken(evidence.instrumentationEpoch)) fail('invalid_instrumentation_epoch')
  if (!isValidProvenanceToken(evidence.historyBasisVersion)) fail('invalid_history_basis_version')
  if (!isValidProvenanceToken(evidence.historyCoverageWatermark)) fail('invalid_history_coverage_watermark')
  if (!learnDigestSchema.safeParse(evidence.evidenceDigest).success || !evidence.evidenceDigest.startsWith('sha256:')) {
    fail('invalid_evidence_digest')
  }
  if (
    !learnTimestampSchema.safeParse(evidence.prospectiveCutoffAt).success
    || evidence.prospectiveCutoffAt < catalog.createdAt
    || evidence.prospectiveCutoffAt > args.authority.attestedAt
  ) {
    fail('invalid_prospective_cutoff')
  }
  if (
    evidence.instrumentationEpoch !== catalog.instrumentationEpoch
    || evidence.historyBasisVersion !== catalog.historyBasisVersion
    || evidence.historyCoverageWatermark !== catalog.historyCoverageWatermark
  ) {
    fail('catalog_basis_mismatch')
  }

  const audit = await inspectCatalogProspectiveHistory(ctx, args.tokenIdentifier, catalog, user)
  if (!audit.eligibleForProspectiveComplete) {
    fail(audit.blockingReasons[0]!)
  }
  if (audit.latestObservedAt !== null && audit.latestObservedAt > evidence.prospectiveCutoffAt) {
    fail('invalid_prospective_cutoff')
  }
  if (evidence.evidenceDigest !== audit.evidenceDigest) {
    fail('evidence_digest_mismatch')
  }

  if (catalog.historyCompleteness === 'prospective_complete') {
    return {
      contractVersion: LEARN_MEASUREMENT_ATTESTATION_CONTRACT_VERSION,
      status: 'unchanged',
      catalogId: catalog._id,
      catalogRevision: catalog.catalogRevision,
      instrumentationEpoch: catalog.instrumentationEpoch,
      historyCompleteness: 'prospective_complete',
      historyBasisVersion: catalog.historyBasisVersion,
      historyCoverageWatermark: catalog.historyCoverageWatermark,
      measurementCapability: { enabled: catalog.measurementCapability?.enabled === true },
      createdAt: catalog.createdAt,
      evidenceDigest: audit.evidenceDigest,
    }
  }

  const nextRevision = catalog.catalogRevision + 1
  if (!Number.isSafeInteger(nextRevision)) fail('catalog_revision_exhausted')

  await ctx.db.patch(catalog._id, {
    catalogRevision: nextRevision,
    historyCompleteness: 'prospective_complete',
  })

  return {
    contractVersion: LEARN_MEASUREMENT_ATTESTATION_CONTRACT_VERSION,
    status: 'updated',
    catalogId: catalog._id,
    catalogRevision: nextRevision,
    instrumentationEpoch: catalog.instrumentationEpoch,
    historyCompleteness: 'prospective_complete',
    historyBasisVersion: catalog.historyBasisVersion,
    historyCoverageWatermark: catalog.historyCoverageWatermark,
    measurementCapability: { enabled: catalog.measurementCapability?.enabled === true },
    createdAt: catalog.createdAt,
    evidenceDigest: audit.evidenceDigest,
  }
}

export async function attestWatermarkHistoryCoverageInTx(
  ctx: MutationCtx,
  args: {
    tokenIdentifier: string
    authority: MeasurementAttestationAuthority
    historyCoverage: 'unknown' | 'complete'
    expectedSequence: number
    expectedSourceVersion: string
    evidence?: WatermarkCoverageEvidence
    reasonCode?: string
  },
): Promise<WatermarkMutationResult> {
  assertBoundedInput(args)
  const now = Date.now()
  if (!learnSequenceSchema.safeParse(args.expectedSequence).success) {
    fail('invalid_expected_sequence')
  }
  if (args.expectedSourceVersion !== LEARN_V2_MEASUREMENT_REPORT_SOURCE_VERSION) {
    fail('watermark_source_version_mismatch')
  }
  if (args.reasonCode !== undefined && !learnCodeSchema.safeParse(args.reasonCode).success) {
    fail('invalid_reason_code')
  }

  const user = await requireLiveTargetUser(ctx, args.tokenIdentifier, args.authority, now)

  const existing = await readSingleWatermark(ctx, args.tokenIdentifier)
  if (existing.status === 'missing') fail('watermark_not_found')
  if (existing.status === 'ambiguous') fail('ambiguous_watermark_rows')

  const watermark = existing.row
  if (watermark.sourceVersion !== args.expectedSourceVersion) {
    fail('watermark_source_version_mismatch')
  }
  if (watermark.sequence !== args.expectedSequence) {
    fail('watermark_sequence_conflict')
  }

  if (args.historyCoverage === 'unknown') {
    if (!args.reasonCode) fail('reason_code_required')
    if (watermark.historyCoverage === 'unknown') {
      return {
        contractVersion: LEARN_MEASUREMENT_ATTESTATION_CONTRACT_VERSION,
        status: 'unchanged',
        watermarkId: watermark._id,
        sequence: watermark.sequence,
        sourceVersion: watermark.sourceVersion,
        dueWorkThrough: watermark.dueWorkThrough,
        historyCoverage: 'unknown',
        updatedAt: watermark.updatedAt,
        evidenceDigest: null,
      }
    }

    await ctx.db.patch(watermark._id, {
      historyCoverage: 'unknown',
      updatedAt: now,
    })

    // Durably invalidate pre-downgrade report rows/runs without setting reportRevokedAt
    // so previously sealed runs cannot resurrect on a later unknown -> complete re-attestation.
    if (await invalidateMeasurementReportRowsBatch(ctx, args.tokenIdentifier, now)) {
      const remaining = await ctx.db
        .query('learnMeasurementReportRows')
        .withIndex('by_userId_and_invalidatedAt_and_createdAt', q =>
          q.eq('userId', args.tokenIdentifier).eq('invalidatedAt', undefined).lte('createdAt', now),
        )
        .first()
      if (remaining) {
        await ctx.scheduler.runAfter(0, internal.learnV2Retention.invalidateReportRows, {
          userId: args.tokenIdentifier,
          revokedAt: now,
        })
      }
    }

    return {
      contractVersion: LEARN_MEASUREMENT_ATTESTATION_CONTRACT_VERSION,
      status: 'updated',
      watermarkId: watermark._id,
      sequence: watermark.sequence,
      sourceVersion: watermark.sourceVersion,
      dueWorkThrough: watermark.dueWorkThrough,
      historyCoverage: 'unknown',
      updatedAt: now,
      evidenceDigest: null,
    }
  }

  // Elevating report watermark coverage to 'complete' requires non-revoked
  // watermark state, contiguous source facts, complete due-work coverage, and
  // an exact canonical evidence digest match. Never mutates learnAssessmentCatalogs.
  const evidence = args.evidence
  if (!evidence) fail('evidence_basis_required')
  if (!learnDigestSchema.safeParse(evidence.evidenceDigest).success || !evidence.evidenceDigest.startsWith('sha256:')) {
    fail('invalid_evidence_digest')
  }
  if (!learnTimestampSchema.safeParse(evidence.expectedDueWorkThrough).success) {
    fail('due_work_coverage_mismatch')
  }
  if (evidence.expectedDueWorkThrough > args.authority.attestedAt) {
    fail('due_work_coverage_in_future')
  }

  const audit = await inspectWatermarkCoverage(ctx, args.tokenIdentifier, watermark, user, now)
  if (!audit.eligibleForComplete) {
    fail(audit.blockingReasons[0]!)
  }
  if (watermark.dueWorkThrough !== evidence.expectedDueWorkThrough) {
    fail('due_work_coverage_mismatch')
  }
  if (audit.latestFactOccurredAt !== null && audit.latestFactOccurredAt > args.authority.attestedAt) {
    fail('watermark_fact_after_attestation')
  }
  if (evidence.evidenceDigest !== audit.evidenceDigest) {
    fail('evidence_digest_mismatch')
  }

  if (watermark.historyCoverage === 'complete') {
    return {
      contractVersion: LEARN_MEASUREMENT_ATTESTATION_CONTRACT_VERSION,
      status: 'unchanged',
      watermarkId: watermark._id,
      sequence: watermark.sequence,
      sourceVersion: watermark.sourceVersion,
      dueWorkThrough: watermark.dueWorkThrough,
      historyCoverage: 'complete',
      updatedAt: watermark.updatedAt,
      evidenceDigest: audit.evidenceDigest,
    }
  }

  await ctx.db.patch(watermark._id, {
    historyCoverage: 'complete',
    updatedAt: now,
  })

  return {
    contractVersion: LEARN_MEASUREMENT_ATTESTATION_CONTRACT_VERSION,
    status: 'updated',
    watermarkId: watermark._id,
    sequence: watermark.sequence,
    sourceVersion: watermark.sourceVersion,
    dueWorkThrough: watermark.dueWorkThrough,
    historyCoverage: 'complete',
    updatedAt: now,
    evidenceDigest: audit.evidenceDigest,
  }
}

export async function readMeasurementAttestationStateInTx(
  ctx: QueryCtx,
  args: { tokenIdentifier: string },
): Promise<MeasurementAttestationState> {
  assertBoundedInput(args)
  assertValidTokenIdentifier(args.tokenIdentifier)

  const [deletionTombstonePresent, user, catalogResult, watermarkResult] = await Promise.all([
    hasAccountDeletionTombstone(ctx, args.tokenIdentifier),
    ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', args.tokenIdentifier)).unique(),
    readSingleCatalog(ctx, args.tokenIdentifier),
    readSingleWatermark(ctx, args.tokenIdentifier),
  ])

  const now = Date.now()
  const catalogAudit = catalogResult.status === 'present'
    ? await inspectCatalogProspectiveHistory(ctx, args.tokenIdentifier, catalogResult.row, user)
    : null
  const watermarkAudit = watermarkResult.status === 'present'
    ? await inspectWatermarkCoverage(ctx, args.tokenIdentifier, watermarkResult.row, user, now)
    : null

  return {
    contractVersion: LEARN_MEASUREMENT_ATTESTATION_CONTRACT_VERSION,
    userExists: user !== null,
    deletionTombstonePresent,
    learnV2EntitlementEnabled: user?.learnV2Entitlement?.enabled === true,
    catalog: catalogResult.status === 'present'
      ? {
          status: 'present',
          catalogId: catalogResult.row._id,
          catalogRevision: catalogResult.row.catalogRevision,
          instrumentationEpoch: catalogResult.row.instrumentationEpoch,
          historyCompleteness: catalogResult.row.historyCompleteness,
          historyBasisVersion: catalogResult.row.historyBasisVersion,
          historyCoverageWatermark: catalogResult.row.historyCoverageWatermark,
          measurementCapabilityEnabled: catalogResult.row.measurementCapability?.enabled ?? null,
          createdAt: catalogResult.row.createdAt,
          prospectiveAudit: catalogAudit
            ? {
                eligibleForProspectiveComplete: catalogAudit.eligibleForProspectiveComplete,
                blockingReasons: catalogAudit.blockingReasons,
                evidenceDigest: catalogAudit.evidenceDigest,
                observedCounts: catalogAudit.observedCounts,
                latestObservedAt: catalogAudit.latestObservedAt,
                boundedOverflow: catalogAudit.boundedOverflow,
              }
            : null,
        }
      : {
          status: catalogResult.status,
          catalogId: null,
          catalogRevision: null,
          instrumentationEpoch: null,
          historyCompleteness: null,
          historyBasisVersion: null,
          historyCoverageWatermark: null,
          measurementCapabilityEnabled: null,
          createdAt: null,
          prospectiveAudit: null,
        },
    watermark: watermarkResult.status === 'present'
      ? {
          status: 'present',
          watermarkId: watermarkResult.row._id,
          sequence: watermarkResult.row.sequence,
          sourceVersion: watermarkResult.row.sourceVersion,
          dueWorkThrough: watermarkResult.row.dueWorkThrough,
          historyCoverage: watermarkResult.row.historyCoverage,
          updatedAt: watermarkResult.row.updatedAt,
          revoked: watermarkResult.row.reportRevokedAt !== undefined,
          hasRetiringPilot: watermarkResult.row.hasRetiringPilot === true || user?.hasRetiringPilot === true,
          coverageAudit: watermarkAudit
            ? {
                eligibleForComplete: watermarkAudit.eligibleForComplete,
                blockingReasons: watermarkAudit.blockingReasons,
                evidenceDigest: watermarkAudit.evidenceDigest,
                observedFactCount: watermarkAudit.observedFactCount,
                highestFactSequence: watermarkAudit.highestFactSequence,
                retiredRangeCount: watermarkAudit.retiredRangeCount,
                boundedOverflow: watermarkAudit.boundedOverflow,
              }
            : null,
        }
      : {
          status: watermarkResult.status,
          watermarkId: null,
          sequence: null,
          sourceVersion: null,
          dueWorkThrough: null,
          historyCoverage: null,
          updatedAt: null,
          revoked: false,
          hasRetiringPilot: user?.hasRetiringPilot === true,
          coverageAudit: null,
        },
  }
}
