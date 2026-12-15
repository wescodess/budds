import { v } from 'convex/values'
import type { Doc, Id, TableNames } from './_generated/dataModel'
import {
  internalMutation,
  internalQuery,
  type MutationCtx,
  type QueryCtx,
} from './lib/pilotSpaceFunctions'
import { getLiveFolder } from './lib/folderAncestry'
import {
  advanceReviewClock,
  FSRS7_GRADES,
  initializeReviewClock,
  type Fsrs7Grade,
  type Fsrs7ReviewClockState,
} from './lib/fsrs'
import { hasLearnV2Access } from './lib/learnV2Access'
import { hasLearnSessionReflowAuthority } from './lib/learnV2FixedChecks'
import { hasStoredPilotScope } from './lib/learnV2PilotBoundary'
import { getScopedMasteryRecord } from './lib/learnV2MasteryScope'
import {
  buildConceptCapabilityTargetKey,
  toFsrs7ClockState,
} from './lib/learnReviewClock'
import {
  LEARN_DELAYED_DELIVERY_VERSION,
  patchLearnSession,
  projectLearnSessionState,
  readLearnSessionFromOriginal,
} from './lib/learnV2SessionStates'
import {
  isDownstreamPublicSourceWithdrawn,
  verifySessionContentPublicSourcesLive,
} from './lib/learnPhaseGDownstreamAuthority'
import { markOwnerHasM2DailyLoopRecords } from './learnM2DailyLoop'
import {
  assertInternalNonTombstonedHarnessOwner,
  markUserHasM3HarnessRecords,
  M3HarnessAuthorityError,
  m3HarnessLaneValidator,
  readBoundedRows,
} from './learnM3HarnessFoundation'
import {
  LEARN_M2_DAILY_LOOP_STORAGE_VERSION,
} from '../shared/learn-m2-capabilities'
import { detectLearnStandard20Leak } from '../shared/learn-m2-tutor'
import { LEARN_REVIEW_CLOCK_STREAMS } from '../shared/learn-review-clock'
import {
  computeGuiltFreeMissedSessionReflow,
  evaluateSubjectFeasibility,
  localDateAtInstant,
  M2_DEFAULT_ACTIVE_WEEKLY_MINUTES,
  M2_DEFAULT_MAINTENANCE_WEEKLY_MINUTES,
  M2_DEFAULT_MIN_REST_MINUTES,
  parseLocalDate,
  resolveLocalInstant,
  validateWeeklyAvailabilityBudget,
  weekStartLocalDate,
  type M2DailyWindow,
  type M2ExistingSessionInterval,
  type M2PortfolioSubjectInput,
  type M2ReflowMissedSessionInput,
  type M2SubjectLifecycle,
  type M2SubjectPriority,
  type M2WeeklyAvailabilityBudget,
} from '../shared/learn-m2-timetable'
import { isLearnM3RemoteMcpEnabled } from '../shared/learn-m3-capabilities'
import { isLearnM3BillingEnabled } from '../shared/learn-m3-billing-capabilities'
import { isNonZeroSha256Hex } from '../shared/learn-m3-starter-tracks'
import {
  evaluateAuthoritativeHarnessLaneInTx,
  evaluateAuthoritativeSubjectEnrollmentInTx,
} from './learnM3Billing'
import {
  BUDDS_HARNESS_LANE_DESCRIPTORS,
  BUDDS_HARNESS_MCP_CONTRACT_VERSION,
  BUDDS_SEALED_TODAY_DEEP_LINK_BASE,
  isSafeHarnessText,
  M3_HARNESS_LIMITS,
  M3_HARNESS_SAFE_ID_RE,
  M3_HARNESS_T2_REQUIRED_LABEL,
  type BuddsHarnessLane,
  type BuddsHarnessMcpError,
  type BuddsHarnessMcpToolName,
  type BuddsHarnessMcpToolOutputMap,
  type M3HarnessEnergyMode,
  type M3HarnessErrorCode,
  type M3HarnessHintTierCode,
  type M3HarnessMasteryRung,
  type M3HarnessProvenanceTier,
  type M3HarnessSessionPhase,
  type M3HarnessSubjectAction,
  type M3HarnessSubjectLifecycle,
  type M3HarnessSubjectPriority,
  type M3HarnessT2TeachingUse,
} from '../shared/learn-m3-harness-mcp'
import { encodeBase64Url } from '../shared/learn-m3-oauth-mcp'
import {
  evaluateLearnV2AssessmentV2Pass,
  LEARN_V2_ASSESSMENT_V2_VERSION,
  LEARN_V2_ASSESSMENT_VERSION,
  validateLearnV2AssessmentContract,
  validateLearnV2AssessmentContractV2,
  type LearnV2StructuredAssessmentContract,
} from '../shared/learn-v2-blueprint'
import {
  LEARN_V2_MASTERY_THRESHOLD,
  scoreCriteria,
  type MasteryState,
} from '../shared/learn-v2-mastery'

export const M3_MCP_TOOL_BOUNDED_LIMITS = Object.freeze({
  maxOwnerVoids: M3_HARNESS_LIMITS.maxActiveSubjects,
  maxOwnerPortfolioProfiles: M3_HARNESS_LIMITS.maxActiveSubjects,
  maxSessionsPerStatus: 64,
  maxReviewClocks: 64,
  maxObjectivesPerBlueprint: 64,
  maxObjectiveSources: 32,
  maxExcerptsPerSnapshot: 8,
  maxSessionContentRows: 8,
  maxContentBlocks: 32,
  maxTutorTurnsScan: 64,
  maxOwnerReceipts: 64,
  maxOwnerApprovals: 32,
  maxAuditSlots: 32,
  maxLearnerPreferences: 32,
  maxMisconceptionResolutions: 32,
  maxCalendarProjectionsPerSession: 8,
  maxConceptMappingsPerLookup: 16,
} as const)

const RECEIPT_TTL_MS = 24 * 60 * 60 * 1000
const SUBJECT_CONFIRMATION_TTL_MS = 3 * 60 * 1000
const REFLOW_PREVIEW_TTL_MS = 15 * 60 * 1000
const MINUTE_MS = 60_000
const DAY_MS = 24 * 60 * 60 * 1000
const MAX_SESSION_DURATION_PADDING_MS = DAY_MS

const DEFAULT_DAILY_WINDOWS: readonly M2DailyWindow[] = Object.freeze([
  { weekday: 1, start: '18:00', end: '19:00' },
  { weekday: 2, start: '18:00', end: '19:00' },
  { weekday: 3, start: '18:00', end: '19:00' },
  { weekday: 4, start: '18:00', end: '19:00' },
  { weekday: 5, start: '18:00', end: '19:00' },
])

const SEALED_ASSESSMENT_PURPOSES = new Set<string>([
  'retained_transfer',
  'measurement_cold',
  'measurement_delayed',
])

const HELD_OUT_BLOCK_KINDS = new Set<string>([
  'assessment_prompt',
  'independent_application',
  'independent_application_prompt',
  'rubric',
  'answer_key',
  'grading_guide',
  'scoring_spec',
])

const HELD_OUT_SURFACE_ROLES = new Set<string>([
  'independent_application_prompt',
  'retrieval_guide',
  'prediction_guide',
  'practice_guide',
  'teach_back_guide',
])

const SAFE_TEACHING_BLOCK_KINDS = new Set<string>([
  'concept_explanation',
  'explanation',
  'core_concept',
  'example',
  'worked_example',
  'summary',
  'overview',
  'mental_model',
  'analogy',
  'prerequisite_bridge',
  'practice_prompt',
  'simulation',
  'interactive_simulation',
])

const HINT_CODE_TO_NUMBER: Readonly<Record<M3HarnessHintTierCode, 1 | 2 | 3 | 4>> = Object.freeze({
  H1_question: 1,
  H2_strategy: 2,
  H3_partial_example: 3,
  H4_worked_solution: 4,
})

const PROVENANCE_TIER_RANK: Readonly<Record<M3HarnessProvenanceTier, 0 | 1 | 2>> = Object.freeze({
  T0: 0,
  T1: 1,
  T2: 2,
})

const SAFE_MISCONCEPTION_TAG_STRIP_RE = /[^A-Za-z0-9._:/ -]+/gu
// eslint-disable-next-line no-control-regex
const PROHIBITED_CONTROL_STRIP_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u200E\u200F\u202A-\u202E\u2066-\u2069]/gu

const m3EnergyModeValidator = v.union(
  v.literal('full_45'),
  v.literal('standard_25'),
  v.literal('minimum_15'),
)

const m3HintTierCodeValidator = v.union(
  v.literal('H1_question'),
  v.literal('H2_strategy'),
  v.literal('H3_partial_example'),
  v.literal('H4_worked_solution'),
)

const m3ProvenanceTierValidator = v.union(
  v.literal('T0'),
  v.literal('T1'),
  v.literal('T2'),
)

const m3SessionPhaseValidator = v.union(
  v.literal('orient'),
  v.literal('guided_practice'),
  v.literal('independent_check'),
  v.literal('paused_partial'),
)

const m3SubjectActionValidator = v.union(
  v.literal('enroll_proposal'),
  v.literal('pause'),
  v.literal('resume'),
  v.literal('maintenance'),
  v.literal('archive'),
  v.literal('set_priority'),
)

const m3SubjectPriorityValidator = v.union(
  v.literal('high'),
  v.literal('medium'),
  v.literal('low'),
)

const m3LocalLabSummaryValidator = v.object({
  runner: v.union(
    v.literal('python'),
    v.literal('javascript'),
    v.literal('typescript'),
    v.literal('sql'),
    v.literal('git'),
  ),
  passedCount: v.number(),
  failedCount: v.number(),
  stdoutSha256: v.string(),
  diffStats: v.object({
    filesChanged: v.number(),
    insertions: v.number(),
    deletions: v.number(),
  }),
  signature: v.string(),
  signedAt: v.number(),
})

const m3SubmitAttemptInputValidator = v.object({
  idempotencyKey: v.string(),
  studySessionId: v.string(),
  expectedSessionRevision: v.number(),
  expectedAssessmentRevision: v.number(),
  response: v.string(),
  confidence: v.number(),
  provenanceBasis: v.optional(m3ProvenanceTierValidator),
  localLabSummary: v.optional(m3LocalLabSummaryValidator),
})

const m3AuthoritativeCriterionEvaluationValidator = v.object({
  rubricDigest: v.string(),
  scorerModel: v.string(),
  criterionResults: v.array(v.object({
    key: v.string(),
    awarded: v.boolean(),
  })),
})

type ToolOutcome<T extends BuddsHarnessMcpToolName> =
  | { readonly ok: true, readonly data: BuddsHarnessMcpToolOutputMap[T] }
  | { readonly ok: false, readonly error: BuddsHarnessMcpError }

function toolError(
  code: M3HarnessErrorCode,
  message: string,
  retryable: boolean,
): { readonly ok: false, readonly error: BuddsHarnessMcpError } {
  return {
    ok: false as const,
    error: { code, message, retryable },
  }
}

function bytesToHex(bytes: Uint8Array): string {
  let out = ''
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i]!.toString(16).padStart(2, '0')
  }
  return out
}

async function sha256Hex(value: string): Promise<string> {
  const bytes = new Uint8Array(
    await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)),
  )
  return bytesToHex(bytes)
}

function generateConfirmationToken(): string {
  const bytes = new Uint8Array(32)
  globalThis.crypto.getRandomValues(bytes)
  return `cnf_${encodeBase64Url(bytes)}`
}

function canonicalStableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value)
  }
  if (Array.isArray(value)) {
    return `[${value.map(item => canonicalStableStringify(item)).join(',')}]`
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, entry]) => entry !== undefined)
    .sort(([a], [b]) => a.localeCompare(b))
  return `{${entries.map(([k, val]) => `${JSON.stringify(k)}:${canonicalStableStringify(val)}`).join(',')}}`
}

function decodeBase64UrlToUtf8(encoded: string): string | null {
  if (!/^[A-Za-z0-9_-]{4,120}$/u.test(encoded)) return null
  try {
    const padded = encoded.replace(/-/gu, '+').replace(/_/gu, '/') + '='.repeat((4 - (encoded.length % 4)) % 4)
    const binary = atob(padded)
    const bytes = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i)
    }
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  }
  catch {
    return null
  }
}

/**
 * Bijective external ID encoder for `budds.harness-mcp.v1`:
 * - Production Convex IDs already match `M3_HARNESS_SAFE_ID_RE` and pass through unchanged.
 * - Synthetic test IDs containing non-URL-safe characters (e.g., `convex-test` semicolons)
 *   are encoded as `cxid_<base64url>` so every wire ID strictly obeys `M3_HARNESS_SAFE_ID_RE`.
 */
export function encodeM3ExternalId(rawId: string): string {
  if (M3_HARNESS_SAFE_ID_RE.test(rawId) && !rawId.startsWith('cxid_')) {
    return rawId
  }
  return `cxid_${encodeBase64Url(new TextEncoder().encode(rawId))}`
}

export function decodeM3ExternalId(externalId: string): string | null {
  if (externalId.startsWith('cxid_')) {
    return decodeBase64UrlToUtf8(externalId.slice(5))
  }
  return externalId
}

function normalizeExternalTableId<TableName extends TableNames>(
  ctx: QueryCtx | MutationCtx,
  tableName: TableName,
  externalId: string,
): Id<TableName> | null {
  const decoded = decodeM3ExternalId(externalId)
  if (!decoded) return null
  return ctx.db.normalizeId(tableName, decoded)
}

function sanitizeSafeText(raw: string | undefined | null, fallback: string, maxChars: number): string {
  const cleaned = (raw ?? '')
    .replace(PROHIBITED_CONTROL_STRIP_RE, ' ')
    .replace(/[\uD800-\uDFFF]/gu, '')
    .trim()
  const chosen = cleaned.length > 0 ? cleaned : fallback
  const sliced = chosen.length > maxChars ? chosen.slice(0, maxChars).trim() : chosen
  if (sliced.length === 0 || !isSafeHarnessText(sliced)) {
    return fallback.slice(0, maxChars)
  }
  return sliced
}

function buildSealedDeepLink(sessionId?: Id<'studySessions'>): string {
  if (!sessionId) return BUDDS_SEALED_TODAY_DEEP_LINK_BASE
  return `${BUDDS_SEALED_TODAY_DEEP_LINK_BASE}?sessionId=${encodeM3ExternalId(String(sessionId))}`
}

function isSealedSession(session: Doc<'studySessions'>): boolean {
  return session.placementKind === 'retained_review'
    || session.schedulerVersion === LEARN_DELAYED_DELIVERY_VERSION
    || (session.assessmentPurpose !== undefined && SEALED_ASSESSMENT_PURPOSES.has(session.assessmentPurpose))
    || session.canvasColdCheckId !== undefined
    || session.schedulingPriority === 'overdue_retained_review'
}

function isSchedulableVoidStatus(status: Doc<'learningVoids'>['status']): boolean {
  return status !== 'paused' && status !== 'archived' && status !== 'completed'
}

function defaultLifecycleFromVoidStatus(status: Doc<'learningVoids'>['status']): M2SubjectLifecycle {
  if (status === 'archived') return 'archived'
  if (status === 'paused') return 'paused'
  if (status === 'completed') return 'maintenance'
  return 'active'
}

function sessionDurationMinutes(session: Doc<'studySessions'>): number {
  if (session.effectiveDurationMinutes !== undefined && session.effectiveDurationMinutes >= 1) {
    return Math.round(session.effectiveDurationMinutes)
  }
  if (session.scheduledEndAt !== undefined && session.scheduledEndAt > session.scheduledStartAt) {
    return Math.max(1, Math.round((session.scheduledEndAt - session.scheduledStartAt) / MINUTE_MS))
  }
  return session.originalEstimatedMinutes ?? 25
}

function mapMasteryStateToRung(state: MasteryState | undefined): M3HarnessMasteryRung {
  switch (state) {
    case 'retained':
      return 'retained'
    case 'independent':
      return 'independent'
    case 'needs_review':
      return 'needs_review'
    case 'unseen':
      return 'unseen'
    case undefined:
      return 'unseen'
    default:
      return 'practising'
  }
}

async function requireVerifiedM3ToolOwner(
  ctx: QueryCtx | MutationCtx,
  ownerUserId: Id<'users'>,
  lane: BuddsHarnessLane,
): Promise<Doc<'users'>> {
  const owner = await assertInternalNonTombstonedHarnessOwner(ctx, ownerUserId)
  if (!(await hasLearnV2Access(ctx, owner.tokenIdentifier))) {
    throw new M3HarnessAuthorityError('resource_access_denied', 'Learn V2 access denied')
  }
  if (isLearnM3BillingEnabled()) {
    const laneCheck = await evaluateAuthoritativeHarnessLaneInTx(ctx, owner._id, lane)
    if (!laneCheck.allowed) {
      throw new M3HarnessAuthorityError(
        'resource_access_denied',
        `Harness Pro or Studio subscription is required for the ${lane} lane`,
      )
    }
  }
  return owner
}

function buildMisconceptionResolutionKey(
  tag: string,
  objectiveId?: string,
  conceptKey?: string,
): string {
  return `${tag.toLowerCase()}|${objectiveId ?? ''}|${(conceptKey ?? '').toLowerCase()}`
}

async function isSourceSnapshotCleanLiveInTx(
  ctx: QueryCtx | MutationCtx,
  userId: string,
  learningVoidId: Id<'learningVoids'>,
  snapshotId: Id<'learnSourceSnapshots'>,
  learningVoid?: Pick<Doc<'learningVoids'>, 'phaseGDownstreamAuditPending'> | null,
): Promise<
  | {
    readonly clean: true
    readonly snapshot: Doc<'learnSourceSnapshots'>
    readonly identity: Doc<'learnSourceIdentities'>
    readonly provenanceTier: 'T0' | 'T1'
  }
  | { readonly clean: false, readonly reason: string }
> {
  const snapshot = await ctx.db.get(snapshotId)
  if (!snapshot || snapshot.userId !== userId || snapshot.learningVoidId !== learningVoidId || hasStoredPilotScope(snapshot)) {
    return { clean: false, reason: 'snapshot_not_owned' }
  }
  const eff = snapshot.effectiveStatus ?? snapshot.status
  if (
    snapshot.rightsStatus !== 'permitted'
    || snapshot.evidencePurgedAt !== undefined
    || snapshot.conflictStatus === 'unresolved'
    || snapshot.status === 'candidate'
    || snapshot.status === 'rejected'
    || snapshot.status === 'unavailable'
    || eff === 'candidate'
    || eff === 'rejected'
    || eff === 'unavailable'
  ) {
    return { clean: false, reason: 'snapshot_unavailable_or_withdrawn' }
  }
  const identity = await ctx.db.get(snapshot.sourceIdentityId)
  if (
    !identity
    || identity._id !== snapshot.sourceIdentityId
    || identity.userId !== userId
    || identity.learningVoidId !== learningVoidId
    || hasStoredPilotScope(identity)
    || identity.tombstonedAt !== undefined
  ) {
    return { clean: false, reason: 'identity_missing_or_tombstoned' }
  }
  if (identity.origin === 'folder_document') {
    if (snapshot.publicAccess !== undefined) {
      return { clean: false, reason: 'folder_provenance_mismatch' }
    }
    if (snapshot.folderId !== undefined && !(await getLiveFolder(ctx, userId, snapshot.folderId))) {
      return { clean: false, reason: 'folder_deleted' }
    }
    if (identity.folderDocumentId !== undefined) {
      const doc = await ctx.db.get(identity.folderDocumentId)
      if (!doc || doc.userId !== userId || doc.status !== 'success' || hasStoredPilotScope(doc)) {
        return { clean: false, reason: 'document_unavailable' }
      }
      if (!(await getLiveFolder(ctx, userId, doc.folderId))) {
        return { clean: false, reason: 'document_folder_deleted' }
      }
    }
    const tier: 'T0' | 'T1' = snapshot.status === 'user_accepted'
      && eff === 'user_accepted'
      && (snapshot.conflictStatus === 'clear' || snapshot.conflictStatus === undefined)
      ? 'T0'
      : 'T1'
    return { clean: true, snapshot, identity, provenanceTier: tier }
  }

  const withdrawn = await isDownstreamPublicSourceWithdrawn(ctx, snapshot, identity, {
    forceCanonicalCheck: true,
    learningVoid,
  })
  if (withdrawn) {
    return { clean: false, reason: 'canonically_withdrawn' }
  }
  const isStarterTrackSource = identity.origin === 'open_database'
    && identity.externalKey.startsWith('starter-track:')
  const normalizedDigest = snapshot.contentHash?.trim().toLowerCase().replace(/^sha256:/u, '') ?? ''
  const hasVerifiedStarterAuthority = !isStarterTrackSource || (
    isNonZeroSha256Hex(normalizedDigest)
    && snapshot.publicAccess !== undefined
    && !snapshot.publicAccess.backfilled
  )
  const tier: 'T0' | 'T1' = snapshot.status === 'user_accepted'
    && eff === 'user_accepted'
    && (snapshot.conflictStatus === 'clear' || snapshot.conflictStatus === undefined)
    && hasVerifiedStarterAuthority
    ? 'T0'
    : 'T1'
  return { clean: true, snapshot, identity, provenanceTier: tier }
}

async function stampOwnerMarkersForM3Write(
  ctx: MutationCtx,
  owner: Doc<'users'>,
): Promise<void> {
  await markUserHasM3HarnessRecords(ctx, owner._id)
}

async function checkIdempotencyReceipt<T extends BuddsHarnessMcpToolName>(
  ctx: QueryCtx | MutationCtx,
  ownerId: Id<'users'>,
  grantId: string,
  tool: T,
  idempotencyKey: string,
  lane: BuddsHarnessLane,
  canonicalInput: unknown,
): Promise<
  | { readonly status: 'replay', readonly data: BuddsHarnessMcpToolOutputMap[T] }
  | { readonly status: 'conflict' }
  | { readonly status: 'miss', readonly requestDigest: string }
> {
  const requestDigest = await sha256Hex(
    canonicalStableStringify({ v: 1, tool, lane, payload: canonicalInput }),
  )
  const existingRows = await ctx.db
    .query('learnM3HarnessReceipts')
    .withIndex('by_owner_grant_tool_key', q =>
      q.eq('userId', ownerId).eq('grantId', grantId).eq('tool', tool).eq('idempotencyKey', idempotencyKey))
    .take(2)
  if (existingRows.length > 1) {
    throw new M3HarnessAuthorityError(
      'duplicate_authority_record',
      'Duplicate harness idempotency receipts detected',
    )
  }
  const existing = existingRows[0]
  if (!existing) {
    return { status: 'miss', requestDigest }
  }
  if (existing.requestDigest !== requestDigest) {
    return { status: 'conflict' }
  }
  const parsed = JSON.parse(existing.responseSummaryJson) as Record<string, unknown>
  return {
    status: 'replay',
    data: { ...parsed, idempotentReplay: true } as BuddsHarnessMcpToolOutputMap[T],
  }
}

async function persistIdempotencyReceipt<T extends BuddsHarnessMcpToolName>(
  ctx: MutationCtx,
  ownerId: Id<'users'>,
  grantId: string,
  tool: T,
  idempotencyKey: string,
  requestDigest: string,
  output: BuddsHarnessMcpToolOutputMap[T],
  now: number,
): Promise<void> {
  const ownerReceipts = await readBoundedRows(
    takeCount => ctx.db
      .query('learnM3HarnessReceipts')
      .withIndex('by_user', q => q.eq('userId', ownerId))
      .take(takeCount),
    M3_MCP_TOOL_BOUNDED_LIMITS.maxOwnerReceipts,
    'learnM3HarnessReceipts',
  )
  let remaining = ownerReceipts.length
  for (const row of ownerReceipts) {
    if (row.expiresAt <= now) {
      await ctx.db.delete(row._id)
      remaining -= 1
    }
  }
  if (remaining >= M3_MCP_TOOL_BOUNDED_LIMITS.maxOwnerReceipts) {
    throw new M3HarnessAuthorityError(
      'bounded_query_overflow',
      `bounded_query_overflow: learnM3HarnessReceipts reached limit ${M3_MCP_TOOL_BOUNDED_LIMITS.maxOwnerReceipts}`,
    )
  }
  await ctx.db.insert('learnM3HarnessReceipts', {
    userId: ownerId,
    grantId,
    tool,
    idempotencyKey,
    requestDigest,
    responseSummaryJson: JSON.stringify({ ...output, idempotentReplay: false }),
    expiresAt: now + RECEIPT_TTL_MS,
    createdAt: now,
  })
}

async function resolveOwnedBudgetBounded(
  ctx: QueryCtx | MutationCtx,
  userId: string,
): Promise<{
  readonly row: Doc<'learnWeeklyAvailabilityProfiles'> | null
  readonly budget: M2WeeklyAvailabilityBudget
}> {
  const rows = await ctx.db
    .query('learnWeeklyAvailabilityProfiles')
    .withIndex('by_userId', q => q.eq('userId', userId))
    .take(2)
  if (rows.length > 1) {
    throw new M3HarnessAuthorityError('duplicate_authority_record', 'Duplicate weekly availability profiles detected')
  }
  const row = rows[0] ?? null
  if (row) {
    return {
      row,
      budget: {
        timezone: row.timezone,
        weeklyMinutesCap: row.weeklyMinutesCap,
        dailyWindows: row.dailyWindows,
        minRestMinutes: row.minRestMinutes,
      },
    }
  }
  const learnProfiles = await ctx.db
    .query('learnProfile')
    .withIndex('by_userId', q => q.eq('userId', userId))
    .take(2)
  let timezone = 'UTC'
  const candidateTz = learnProfiles[0]?.timezone
  if (candidateTz) {
    try {
      validateWeeklyAvailabilityBudget({
        timezone: candidateTz,
        weeklyMinutesCap: 240,
        dailyWindows: [...DEFAULT_DAILY_WINDOWS],
        minRestMinutes: M2_DEFAULT_MIN_REST_MINUTES,
      })
      timezone = candidateTz
    }
    catch {
      timezone = 'UTC'
    }
  }
  return {
    row: null,
    budget: {
      timezone,
      weeklyMinutesCap: 240,
      dailyWindows: [...DEFAULT_DAILY_WINDOWS],
      minRestMinutes: M2_DEFAULT_MIN_REST_MINUTES,
    },
  }
}

async function loadOwnedPortfolioBounded(
  ctx: QueryCtx | MutationCtx,
  userId: string,
): Promise<{
  readonly subjects: M2PortfolioSubjectInput[]
  readonly voids: Doc<'learningVoids'>[]
  readonly voidById: Map<Id<'learningVoids'>, Doc<'learningVoids'>>
  readonly profileByVoidId: Map<Id<'learningVoids'>, Doc<'learnSubjectPortfolioProfiles'>>
}> {
  const [voidsRaw, profilesRaw] = await Promise.all([
    readBoundedRows(
      takeCount => ctx.db
        .query('learningVoids')
        .withIndex('by_owner_pilot', q => q.eq('userId', userId).eq('pilotScoped', undefined))
        .take(takeCount),
      M3_MCP_TOOL_BOUNDED_LIMITS.maxOwnerVoids,
      'learningVoids',
    ),
    readBoundedRows(
      takeCount => ctx.db
        .query('learnSubjectPortfolioProfiles')
        .withIndex('by_userId', q => q.eq('userId', userId))
        .take(takeCount),
      M3_MCP_TOOL_BOUNDED_LIMITS.maxOwnerPortfolioProfiles,
      'learnSubjectPortfolioProfiles',
    ),
  ])
  const voids = voidsRaw.filter(row => !hasStoredPilotScope(row))
  const voidById = new Map<Id<'learningVoids'>, Doc<'learningVoids'>>(voids.map(row => [row._id, row]))
  const profileByVoidId = new Map<Id<'learningVoids'>, Doc<'learnSubjectPortfolioProfiles'>>(
    profilesRaw.map(row => [row.learningVoidId, row]),
  )
  const subjects: M2PortfolioSubjectInput[] = voids.map((voidRow) => {
    const profile = profileByVoidId.get(voidRow._id)
    const lifecycle: M2SubjectLifecycle = voidRow.status === 'archived'
      ? 'archived'
      : !isSchedulableVoidStatus(voidRow.status)
        ? 'paused'
        : (profile?.lifecycle ?? defaultLifecycleFromVoidStatus(voidRow.status))
    const priority: M2SubjectPriority = profile?.priority ?? 'medium'
    return {
      learningVoidId: String(voidRow._id),
      title: voidRow.title,
      lifecycle,
      priority,
      ...(profile?.targetWeeklyMinutes !== undefined ? { targetWeeklyMinutes: profile.targetWeeklyMinutes } : {}),
    }
  })
  return { subjects, voids, voidById, profileByVoidId }
}

interface ResolvedOwnedSessionContext {
  readonly session: Doc<'studySessions'>
  readonly planRev: Doc<'studyPlanRevisions'>
  readonly learningVoid: Doc<'learningVoids'>
  readonly objective: Doc<'learnObjectives'>
}

async function resolveOwnedSessionContext(
  ctx: QueryCtx | MutationCtx,
  userId: string,
  externalSessionId: string,
): Promise<ResolvedOwnedSessionContext | null> {
  const sessionId = normalizeExternalTableId(ctx, 'studySessions', externalSessionId)
  if (!sessionId) return null
  const raw = await ctx.db.get(sessionId)
  if (!raw || raw.userId !== userId || hasStoredPilotScope(raw)) return null
  const session = await readLearnSessionFromOriginal(ctx, raw)
  if (!session || session.userId !== userId || hasStoredPilotScope(session)) return null

  const planRev = await ctx.db.get(session.studyPlanRevisionId)
  if (!planRev || planRev.userId !== userId || hasStoredPilotScope(planRev)) return null

  const learningVoid = await ctx.db.get(planRev.learningVoidId)
  if (!learningVoid || learningVoid.userId !== userId || hasStoredPilotScope(learningVoid)) return null

  const objective = await ctx.db.get(session.primaryObjectiveId)
  if (!objective || objective.userId !== userId || hasStoredPilotScope(objective)) return null

  return { session, planRev, learningVoid, objective }
}

async function resolveAssessmentRevision(
  ctx: QueryCtx | MutationCtx,
  userId: string,
  session: Doc<'studySessions'>,
): Promise<number> {
  if (session.assessmentOpportunityId !== undefined) {
    const opp = await ctx.db.get(session.assessmentOpportunityId)
    if (opp && opp.userId === userId && !hasStoredPilotScope(opp)) {
      return Math.max(1, opp.revision)
    }
  }
  return Math.max(1, session.startedSessionContentRevision ?? 1)
}

interface OwnedSessionEntry {
  readonly session: Doc<'studySessions'>
  readonly learningVoidId: Id<'learningVoids'>
  readonly subjectTitle: string
  readonly voidStatus: Doc<'learningVoids'>['status']
  readonly isCurrentPlan: boolean
}

interface SessionSliceSpec {
  readonly status: Doc<'studySessions'>['status']
  readonly minStartAt?: number
  readonly maxStartAt?: number
  readonly maxExclusive?: boolean
}

function sessionMatchesSlice(session: Doc<'studySessions'>, slice: SessionSliceSpec): boolean {
  if (session.status !== slice.status) return false
  if (slice.minStartAt !== undefined && session.scheduledStartAt < slice.minStartAt) return false
  if (slice.maxStartAt !== undefined) {
    if (slice.maxExclusive ? session.scheduledStartAt >= slice.maxStartAt : session.scheduledStartAt > slice.maxStartAt) {
      return false
    }
  }
  return true
}

async function loadOwnedSessionsByStatusesBounded(
  ctx: QueryCtx | MutationCtx,
  userId: string,
  voidById: ReadonlyMap<Id<'learningVoids'>, Doc<'learningVoids'>>,
  slices: readonly SessionSliceSpec[],
): Promise<OwnedSessionEntry[]> {
  type ScheduledStartRange<R> = {
    gte: (field: 'scheduledStartAt', value: number) => {
      lt: (field: 'scheduledStartAt', value: number) => R
      lte: (field: 'scheduledStartAt', value: number) => R
    } & R
    lt: (field: 'scheduledStartAt', value: number) => R
    lte: (field: 'scheduledStartAt', value: number) => R
  } & R
  const applySliceRange = <R>(
    base: ScheduledStartRange<R>,
    slice: SessionSliceSpec,
  ): R => {
    if (slice.minStartAt !== undefined && slice.maxStartAt !== undefined) {
      return slice.maxExclusive
        ? base.gte('scheduledStartAt', slice.minStartAt).lt('scheduledStartAt', slice.maxStartAt)
        : base.gte('scheduledStartAt', slice.minStartAt).lte('scheduledStartAt', slice.maxStartAt)
    }
    if (slice.minStartAt !== undefined) return base.gte('scheduledStartAt', slice.minStartAt)
    if (slice.maxStartAt !== undefined) {
      return slice.maxExclusive
        ? base.lt('scheduledStartAt', slice.maxStartAt)
        : base.lte('scheduledStartAt', slice.maxStartAt)
    }
    return base
  }

  const [sessionPages, compactPages] = await Promise.all([
    Promise.all(slices.map(slice =>
      readBoundedRows(
        takeCount => ctx.db
          .query('studySessions')
          .withIndex('by_userId_and_status_and_scheduledStartAt', q =>
            applySliceRange(q.eq('userId', userId).eq('status', slice.status), slice))
          .take(takeCount),
        M3_MCP_TOOL_BOUNDED_LIMITS.maxSessionsPerStatus,
        `studySessions.${slice.status}`,
      ),
    )),
    Promise.all(slices.map(slice =>
      readBoundedRows(
        takeCount => ctx.db
          .query('learnSessionStates')
          .withIndex('by_userId_and_status_and_scheduledStartAt', q =>
            applySliceRange(q.eq('userId', userId).eq('status', slice.status), slice))
          .take(takeCount),
        M3_MCP_TOOL_BOUNDED_LIMITS.maxSessionsPerStatus,
        `learnSessionStates.${slice.status}`,
      ),
    )),
  ])

  const compactBySessionId = new Map<Id<'studySessions'>, Doc<'studySessions'>>()
  for (const page of compactPages) {
    for (const row of page) {
      if (row.userId !== userId || hasStoredPilotScope(row)) continue
      const projected = projectLearnSessionState(row)
      compactBySessionId.set(projected._id, projected)
    }
  }

  const candidateById = new Map<Id<'studySessions'>, Doc<'studySessions'>>()
  for (const page of sessionPages) {
    for (const raw of page) {
      if (raw.userId !== userId || hasStoredPilotScope(raw) || candidateById.has(raw._id)) continue
      const resolved = raw.hasCompactState
        ? (compactBySessionId.get(raw._id) ?? await readLearnSessionFromOriginal(ctx, raw))
        : raw
      if (!resolved || resolved.userId !== userId || hasStoredPilotScope(resolved)) continue
      if (!slices.some(slice => sessionMatchesSlice(resolved, slice))) continue
      candidateById.set(resolved._id, resolved)
    }
  }
  for (const compact of compactBySessionId.values()) {
    if (candidateById.has(compact._id)) continue
    if (!slices.some(slice => sessionMatchesSlice(compact, slice))) continue
    candidateById.set(compact._id, compact)
  }

  const planRevCache = new Map<Id<'studyPlanRevisions'>, Doc<'studyPlanRevisions'> | null>()
  const studyPlanCache = new Map<Id<'studyPlans'>, Doc<'studyPlans'> | null>()
  const activeRevCache = new Map<Id<'studyPlans'>, Doc<'studyPlanRevisions'> | null>()
  const entries: OwnedSessionEntry[] = []

  for (const session of candidateById.values()) {
    let planRev = planRevCache.get(session.studyPlanRevisionId)
    if (planRev === undefined) {
      const loaded = await ctx.db.get(session.studyPlanRevisionId)
      planRev = loaded && loaded.userId === userId && !hasStoredPilotScope(loaded) ? loaded : null
      planRevCache.set(session.studyPlanRevisionId, planRev)
    }
    if (!planRev) continue

    let studyPlan = studyPlanCache.get(planRev.studyPlanId)
    if (studyPlan === undefined) {
      const loadedPlan = await ctx.db.get(planRev.studyPlanId)
      studyPlan = loadedPlan
        && loadedPlan.userId === userId
        && !hasStoredPilotScope(loadedPlan)
        && loadedPlan.learningVoidId === planRev.learningVoidId
        ? loadedPlan
        : null
      studyPlanCache.set(planRev.studyPlanId, studyPlan)
    }
    if (!studyPlan) continue

    let activeRev = activeRevCache.get(studyPlan._id)
    if (activeRev === undefined) {
      if (studyPlan.activeRevisionId) {
        const loadedActive = await ctx.db.get(studyPlan.activeRevisionId)
        activeRev = loadedActive
          && loadedActive.userId === userId
          && !hasStoredPilotScope(loadedActive)
          && loadedActive.studyPlanId === studyPlan._id
          && (loadedActive.status === 'active' || loadedActive.status === 'accepted')
          ? loadedActive
          : null
      }
      else {
        activeRev = null
      }
      activeRevCache.set(studyPlan._id, activeRev)
    }

    const voidRow = voidById.get(planRev.learningVoidId) ?? await ctx.db.get(planRev.learningVoidId)
    if (!voidRow || voidRow.userId !== userId || hasStoredPilotScope(voidRow)) continue

    const isBlueprintCurrent = activeRev !== null
      && (!activeRev.blueprintRevisionId
        || !voidRow.activeBlueprintRevisionId
        || activeRev.blueprintRevisionId === voidRow.activeBlueprintRevisionId)
    const isActivePlanDirect = activeRev !== null
      && isBlueprintCurrent
      && planRev._id === activeRev._id
      && (planRev.status === 'active' || planRev.status === 'accepted')
    const isValidCarried = activeRev !== null
      && isBlueprintCurrent
      && planRev.status !== 'draft'
      && session.carriedPlanRevisionId !== undefined
      && session.carriedPlanRevisionId === activeRev._id
      && await hasLearnSessionReflowAuthority(ctx, userId, session, planRev)
    const isFixedCarried = activeRev !== null
      && isBlueprintCurrent
      && isSealedSession(session)
      && await hasLearnSessionReflowAuthority(ctx, userId, session, planRev)
    const isCurrentPlan = isActivePlanDirect || isValidCarried || isFixedCarried

    entries.push({
      session,
      learningVoidId: voidRow._id,
      subjectTitle: voidRow.title,
      voidStatus: voidRow.status,
      isCurrentPlan,
    })
  }

  return entries
}

async function readWorkingStateUnique(
  ctx: QueryCtx | MutationCtx,
  userId: string,
  studySessionId: Id<'studySessions'>,
): Promise<Doc<'learnSessionWorkingState'> | null> {
  const rows = await ctx.db
    .query('learnSessionWorkingState')
    .withIndex('by_userId_and_studySessionId', q =>
      q.eq('userId', userId).eq('studySessionId', studySessionId))
    .take(2)
  if (rows.length > 1) {
    throw new M3HarnessAuthorityError(
      'duplicate_authority_record',
      'Duplicate session working state records detected',
    )
  }
  return rows[0] ?? null
}

function mapBlockKindToT2Use(kind: string): M3HarnessT2TeachingUse {
  if (kind.includes('analogy')) return 'analogy'
  if (kind.includes('prerequisite') || kind.includes('bridge')) return 'prerequisite_bridge'
  if (kind.includes('practice') || kind.includes('prompt')) return 'practice_prompt'
  if (kind.includes('simulation') || kind.includes('interactive')) return 'simulation'
  return 'example'
}

// ============================================================================
// Authoritative Server-Side Rubric Scoring & FSRS-7 Scheduling Helpers
// ============================================================================

const NON_ANSWER_EXACT_RE = /^(?:i\s+(?:do\s*n['’]?t|dont|do\s+not)\s+know|idk|dunno|no\s+idea|i\s+have\s+no\s+(?:idea|clue)|no\s+clue|not\s+sure|i['’]?m\s+not\s+sure|i\s+am\s+not\s+sure|skip|pass|next|none|nothing|n\/?a|help|hint|show\s+(?:me\s+)?(?:the\s+)?answer|give\s+me\s+the\s+answer|tell\s+me(?:\s+the\s+answer)?|can['’]?t\s+answer|cannot\s+answer|unable\s+to\s+answer|blank|todo|tbd|placeholder|test|testing|idk\s+man|no\s+answer|pass\s+for\s+now|i\s+give\s+up|give\s+up)(?:[\s.,!?;:-]*)$/iu
const NON_ANSWER_LEADING_RE = /^(?:i\s+(?:do\s*n['’]?t|dont|do\s+not)\s+know|idk|dunno|no\s+idea|i\s+have\s+no\s+(?:idea|clue)|no\s+clue|i\s+give\s+up|skip\s+this|pass\s+on\s+this)\b/iu
const CJK_SCRIPT_RE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/gu

function countDistinctResponseTerms(text: string): number {
  const terms = new Set<string>()
  const expanded = text
    .normalize('NFKC')
    .replace(/([\p{Ll}\p{N}])(\p{Lu})/gu, '$1 $2')
    .replace(/[-_]+/gu, ' ')
    .toLowerCase()

  const wordTokens = expanded.replace(/[^\p{L}\p{N}]+/gu, ' ').trim().split(/\s+/u).filter(Boolean)
  for (const token of wordTokens) {
    if (token.length >= 2) terms.add(token)
  }

  const cjkMatches = expanded.match(CJK_SCRIPT_RE)
  if (cjkMatches && cjkMatches.length >= 2) {
    for (let i = 0; i < cjkMatches.length - 1; i++) {
      terms.add(`${cjkMatches[i]}${cjkMatches[i + 1]}`)
    }
  }

  return terms.size
}

function normalizeEchoFingerprint(text: string): string {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '')
}

function isNonAnswerOrVerbatimEcho(input: {
  readonly response: string
  readonly objectiveTitle: string
  readonly objectiveCapability?: string
  readonly promptText?: string
}): boolean {
  const trimmed = input.response.trim()
  const compactChars = trimmed.replace(/\s+/gu, '').length
  const cjkCount = (trimmed.match(CJK_SCRIPT_RE) ?? []).length
  const responseFingerprint = normalizeEchoFingerprint(trimmed)
  const titleFingerprint = normalizeEchoFingerprint(input.objectiveTitle)
  const capabilityFingerprint = normalizeEchoFingerprint(input.objectiveCapability ?? '')
  const promptFingerprint = normalizeEchoFingerprint(input.promptText ?? '')
  const isVerbatimPromptEcho = responseFingerprint.length > 0 && (
    responseFingerprint === titleFingerprint
    || (capabilityFingerprint.length > 0 && responseFingerprint === capabilityFingerprint)
    || (promptFingerprint.length > 0 && responseFingerprint === promptFingerprint)
  )
  const failsSubstanceFloor = (compactChars < 12 && cjkCount < 6) || countDistinctResponseTerms(trimmed) < 3
  return NON_ANSWER_EXACT_RE.test(trimmed)
    || NON_ANSWER_LEADING_RE.test(trimmed)
    || isVerbatimPromptEcho
    || failsSubstanceFloor
}

interface ParsedAuthoritativeRubric {
  readonly contract: LearnV2StructuredAssessmentContract
  readonly extraEssentialKeys: ReadonlySet<string>
}

interface AuthoritativeCriterionEvaluationInput {
  readonly rubricDigest: string
  readonly scorerModel: string
  readonly criterionResults: ReadonlyArray<{ readonly key: string, readonly awarded: boolean }>
}

function parseAuthoritativeAssessmentContract(
  candidates: ReadonlyArray<unknown>,
): ParsedAuthoritativeRubric | null {
  for (const raw of candidates) {
    if (raw === undefined || raw === null) continue
    let parsed: unknown = raw
    if (typeof raw === 'string') {
      if (raw.trim().length === 0) continue
      try {
        parsed = JSON.parse(raw)
      }
      catch {
        continue
      }
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue
    const record = parsed as Record<string, unknown>
    const version = record.version
    try {
      if (version === LEARN_V2_ASSESSMENT_V2_VERSION) {
        return {
          contract: validateLearnV2AssessmentContractV2(record, 'm3_objective'),
          extraEssentialKeys: new Set<string>(),
        }
      }
      if (version === LEARN_V2_ASSESSMENT_VERSION) {
        const extraEssentialKeys = new Set<string>()
        const normalizedCriteria = Array.isArray(record.criteria)
          ? record.criteria.map((entry) => {
              if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return entry
              const crit = entry as Record<string, unknown>
              if (crit.essential === true && typeof crit.key === 'string') {
                extraEssentialKeys.add(crit.key)
              }
              if ('essential' in crit) {
                const { essential: _omit, ...rest } = crit
                return rest
              }
              return crit
            })
          : record.criteria
        return {
          contract: validateLearnV2AssessmentContract(
            { ...record, criteria: normalizedCriteria },
            'm3_objective',
          ),
          extraEssentialKeys,
        }
      }
    }
    catch {
      continue
    }
  }
  return null
}

async function computeAuthoritativeRubricPin(
  parsedRubric: ParsedAuthoritativeRubric,
): Promise<{
  readonly rubricJson: string
  readonly rubricDigest: string
}> {
  const { contract, extraEssentialKeys } = parsedRubric
  const essentialKeySet = contract.version === LEARN_V2_ASSESSMENT_V2_VERSION
    ? new Set<string>(contract.essentialCriterionKeys)
    : extraEssentialKeys
  const serialized = {
    version: contract.version,
    passingScorePercent: contract.passingScorePercent,
    criteria: contract.criteria.map(criterion => ({
      key: criterion.key,
      description: criterion.description,
      weightPercent: criterion.weightPercent,
      ...(essentialKeySet.has(criterion.key) ? { essential: true } : {}),
    })),
    ...(essentialKeySet.size > 0 ? { essentialCriterionKeys: [...essentialKeySet].sort() } : {}),
  }
  const rubricJson = canonicalStableStringify(serialized)
  const rubricDigest = await sha256Hex(`m3-rubric-pin.v1:${rubricJson}`)
  return { rubricJson, rubricDigest }
}

interface AuthoritativeRubricEvaluation {
  readonly hasAuthoritativeRubric: boolean
  readonly hasVerifiedScorerVerdict: boolean
  readonly contractVersion: LearnV2StructuredAssessmentContract['version'] | null
  readonly isNonAnswer: boolean
  readonly serverScorePercent: number
  readonly allEssentialCriteriaMet: boolean
  readonly passed: boolean
  readonly criterionResults: ReadonlyArray<{ readonly key: string, readonly awarded: boolean }>
}

/**
 * Strictly evaluates a learner attempt against the pinned authoritative rubric using
 * server-verified criterion-level correctness evidence ONLY. Keyword overlap is
 * strictly forbidden from awarding any criterion or promoting mastery; missing,
 * incomplete, or digest-mismatched verdicts always fail closed.
 */
function evaluateAuthoritativeRubricVerdict(input: {
  readonly response: string
  readonly parsedRubric: ParsedAuthoritativeRubric | null
  readonly pinnedRubricDigest: string | null
  readonly authoritativeCriterionEvaluation?: AuthoritativeCriterionEvaluationInput
  readonly objectiveTitle: string
  readonly objectiveCapability?: string
  readonly promptText?: string
}): AuthoritativeRubricEvaluation {
  if (!input.parsedRubric || !input.pinnedRubricDigest) {
    return {
      hasAuthoritativeRubric: false,
      hasVerifiedScorerVerdict: false,
      contractVersion: null,
      isNonAnswer: false,
      serverScorePercent: 0,
      allEssentialCriteriaMet: false,
      passed: false,
      criterionResults: [],
    }
  }
  const { contract, extraEssentialKeys } = input.parsedRubric

  const isNonAnswer = isNonAnswerOrVerbatimEcho({
    response: input.response,
    objectiveTitle: input.objectiveTitle,
    objectiveCapability: input.objectiveCapability,
    promptText: input.promptText,
  })
  if (isNonAnswer) {
    return {
      hasAuthoritativeRubric: true,
      hasVerifiedScorerVerdict: false,
      contractVersion: contract.version,
      isNonAnswer: true,
      serverScorePercent: 0,
      allEssentialCriteriaMet: false,
      passed: false,
      criterionResults: contract.criteria.map(criterion => ({ key: criterion.key, awarded: false })),
    }
  }

  const evidence = input.authoritativeCriterionEvaluation
  if (
    !evidence
    || evidence.rubricDigest !== input.pinnedRubricDigest
    || evidence.scorerModel.trim().length === 0
    || evidence.criterionResults.length !== contract.criteria.length
  ) {
    return {
      hasAuthoritativeRubric: true,
      hasVerifiedScorerVerdict: false,
      contractVersion: contract.version,
      isNonAnswer: false,
      serverScorePercent: 0,
      allEssentialCriteriaMet: false,
      passed: false,
      criterionResults: [],
    }
  }

  const declaredKeys = new Set(contract.criteria.map(criterion => criterion.key))
  const awardedByKey = new Map<string, boolean>()
  for (const row of evidence.criterionResults) {
    if (!declaredKeys.has(row.key) || awardedByKey.has(row.key) || typeof row.awarded !== 'boolean') {
      return {
        hasAuthoritativeRubric: true,
        hasVerifiedScorerVerdict: false,
        contractVersion: contract.version,
        isNonAnswer: false,
        serverScorePercent: 0,
        allEssentialCriteriaMet: false,
        passed: false,
        criterionResults: [],
      }
    }
    awardedByKey.set(row.key, row.awarded)
  }
  if (awardedByKey.size !== contract.criteria.length) {
    return {
      hasAuthoritativeRubric: true,
      hasVerifiedScorerVerdict: false,
      contractVersion: contract.version,
      isNonAnswer: false,
      serverScorePercent: 0,
      allEssentialCriteriaMet: false,
      passed: false,
      criterionResults: [],
    }
  }

  const orderedCriterionResults = contract.criteria.map(criterion => ({
    key: criterion.key,
    awarded: awardedByKey.get(criterion.key) === true,
  }))

  if (contract.version === LEARN_V2_ASSESSMENT_V2_VERSION) {
    const evaluated = evaluateLearnV2AssessmentV2Pass({
      contract,
      criterionResults: orderedCriterionResults,
    })
    return {
      hasAuthoritativeRubric: true,
      hasVerifiedScorerVerdict: true,
      contractVersion: contract.version,
      isNonAnswer: false,
      serverScorePercent: evaluated.scorePercent,
      allEssentialCriteriaMet: evaluated.missingEssentialCriterionKeys.length === 0,
      passed: evaluated.passed,
      criterionResults: orderedCriterionResults,
    }
  }

  const scorePercent = scoreCriteria(contract.criteria, orderedCriterionResults)
  const allV1EssentialMet = [...extraEssentialKeys].every(key => awardedByKey.get(key) === true)
  const passed = scorePercent >= contract.passingScorePercent && allV1EssentialMet
  return {
    hasAuthoritativeRubric: true,
    hasVerifiedScorerVerdict: true,
    contractVersion: contract.version,
    isNonAnswer: false,
    serverScorePercent: scorePercent,
    allEssentialCriteriaMet: allV1EssentialMet && passed,
    passed,
    criterionResults: orderedCriterionResults,
  }
}

async function computeFsrs7NextReviewForObjective(
  ctx: QueryCtx | MutationCtx,
  userId: string,
  objectiveId: Id<'learnObjectives'>,
  grade: Fsrs7Grade,
  now: number,
  timezone: string,
): Promise<{
  readonly nextReviewAt: number
  readonly nextFsrs7ReviewDate: string
}> {
  let existingClock: Doc<'learnReviewClocks'> | null = null

  const byObjective = await readBoundedRows(
    takeCount => ctx.db
      .query('learnConceptMappings')
      .withIndex('by_userId_and_objectiveId', q =>
        q.eq('userId', userId).eq('objectiveId', objectiveId))
      .take(takeCount),
    M3_MCP_TOOL_BOUNDED_LIMITS.maxConceptMappingsPerLookup,
    'learnConceptMappings.by_objectiveId',
  )
  let approvedMapping = byObjective.find(
    row => row.state === 'approved' && row.subjectKind !== 'cross_feature_contribution',
  ) ?? null

  if (!approvedMapping) {
    const bySubjectKey = await ctx.db
      .query('learnConceptMappings')
      .withIndex('by_userId_and_subjectKey_and_state', q =>
        q.eq('userId', userId).eq('subjectKey', `objective:${String(objectiveId)}`).eq('state', 'approved'))
      .take(2)
    approvedMapping = bySubjectKey.find(row => row.subjectKind !== 'cross_feature_contribution') ?? null
  }

  if (approvedMapping) {
    const targetKey = buildConceptCapabilityTargetKey(approvedMapping.conceptId, approvedMapping.capabilityId)
    const clockRow = await ctx.db
      .query('learnReviewClocks')
      .withIndex('by_userId_and_targetKey_and_evidenceKind', q =>
        q.eq('userId', userId).eq('targetKey', targetKey).eq('evidenceKind', 'concept_assessment'))
      .unique()
    if (clockRow && clockRow.userId === userId) {
      existingClock = clockRow
    }
  }

  let baseClock: Fsrs7ReviewClockState
  if (
    existingClock
    && existingClock.scheduleStatus === 'scheduled'
    && existingClock.lastReviewAtUtcMs !== null
    && existingClock.stability !== null
    && existingClock.stabilityFast !== null
    && existingClock.difficulty !== null
    && existingClock.dueAtUtcMs !== null
  ) {
    try {
      baseClock = toFsrs7ClockState(existingClock, now)
    }
    catch {
      baseClock = initializeReviewClock({ initializedAtUtcMs: now })
    }
  }
  else {
    baseClock = initializeReviewClock({ initializedAtUtcMs: now })
  }

  const reviewTimestamp = baseClock.lastReviewAtUtcMs !== null
    ? Math.max(now, baseClock.lastReviewAtUtcMs)
    : now
  const advanced = advanceReviewClock(baseClock, {
    grade,
    reviewedAtUtcMs: reviewTimestamp,
  })
  const nextReviewAt = advanced.nextClock.dueAtUtcMs
  return {
    nextReviewAt,
    nextFsrs7ReviewDate: localDateAtInstant(nextReviewAt, timezone),
  }
}

// ============================================================================
// Tool 1: `budds_start_day`
// ============================================================================

export const internalStartDay = internalQuery({
  args: {
    ownerUserId: v.id('users'),
    grantId: v.string(),
    lane: m3HarnessLaneValidator,
    input: v.object({
      energyMode: v.optional(m3EnergyModeValidator),
      timezone: v.optional(v.string()),
      localDate: v.optional(v.string()),
    }),
  },
  handler: async (ctx, args): Promise<ToolOutcome<'budds_start_day'>> => {
    if (!isLearnM3RemoteMcpEnabled()) {
      return toolError('capability_disabled', 'Remote MCP is disabled', false)
    }

    const owner = await requireVerifiedM3ToolOwner(ctx, args.ownerUserId, args.lane)
    const userId = owner.tokenIdentifier
    const now = Date.now()

    const [
      { row: weeklyProfile },
      { subjects, voidById },
      dueReviewClockPages,
      auditSlots,
    ] = await Promise.all([
      resolveOwnedBudgetBounded(ctx, userId),
      loadOwnedPortfolioBounded(ctx, userId),
      Promise.all(LEARN_REVIEW_CLOCK_STREAMS.map(evidenceKind =>
        readBoundedRows(
          takeCount => ctx.db
            .query('learnReviewClocks')
            .withIndex('by_userId_and_evidenceKind_and_scheduleStatus_and_dueAtUtcMs', q =>
              q
                .eq('userId', userId)
                .eq('evidenceKind', evidenceKind)
                .eq('scheduleStatus', 'scheduled')
                .gte('dueAtUtcMs', 0)
                .lte('dueAtUtcMs', now))
            .take(takeCount),
          M3_MCP_TOOL_BOUNDED_LIMITS.maxReviewClocks,
          `learnReviewClocks.${evidenceKind}`,
        ),
      )),
      readBoundedRows(
        takeCount => ctx.db
          .query('learnMasteryLadderAuditSlots')
          .withIndex('by_userId', q => q.eq('userId', userId))
          .take(takeCount),
        M3_MCP_TOOL_BOUNDED_LIMITS.maxAuditSlots,
        'learnMasteryLadderAuditSlots',
      ),
    ])
    const reviewClocks = dueReviewClockPages.flat()

    const energyMode: M3HarnessEnergyMode = args.input.energyMode
      ?? weeklyProfile?.dailyEnergySelection?.mode
      ?? weeklyProfile?.preferredEnergyMode
      ?? 'standard_25'
    const recommendedDurationMinutes = energyMode === 'full_45' ? 45 : energyMode === 'minimum_15' ? 15 : 25

    const ownedSessions = await loadOwnedSessionsByStatusesBounded(
      ctx,
      userId,
      voidById,
      [
        { status: 'in_progress' },
        { status: 'ready' },
        { status: 'planned' },
      ],
    )
    const currentSessions = ownedSessions.filter(entry => entry.isCurrentPlan)

    const lifecycleOrder: Record<M3HarnessSubjectLifecycle, number> = {
      active: 0,
      maintenance: 1,
      paused: 2,
      archived: 3,
    }
    const priorityOrder: Record<M3HarnessSubjectPriority, number> = {
      high: 0,
      medium: 1,
      low: 2,
    }

    const dueReviewClocks = reviewClocks.filter(
      clock => clock.scheduleStatus === 'scheduled' && clock.dueAtUtcMs !== null && clock.dueAtUtcMs <= now,
    )
    const overdueReviewClockCount = dueReviewClocks.length

    const activeSubjectEntries = subjects
      .filter(s => s.lifecycle === 'active' || s.lifecycle === 'maintenance')
      .sort((a, b) =>
        lifecycleOrder[a.lifecycle] - lifecycleOrder[b.lifecycle]
        || priorityOrder[a.priority] - priorityOrder[b.priority]
        || a.title.localeCompare(b.title)
        || a.learningVoidId.localeCompare(b.learningVoidId))

    const activeVoidSet = new Set(activeSubjectEntries.map(s => s.learningVoidId))
    const dueClocksByVoidId = new Map<string, number>()
    const blueprintVoidCache = new Map<Id<'learnBlueprintRevisions'>, Id<'learningVoids'> | null>()
    const objectiveVoidCache = new Map<Id<'learnObjectives'>, Id<'learningVoids'> | null>()

    const resolveObjectiveVoidId = async (objectiveId: Id<'learnObjectives'>): Promise<Id<'learningVoids'> | null> => {
      const cached = objectiveVoidCache.get(objectiveId)
      if (cached !== undefined) return cached
      const obj = await ctx.db.get(objectiveId)
      if (!obj || obj.userId !== userId || hasStoredPilotScope(obj)) {
        objectiveVoidCache.set(objectiveId, null)
        return null
      }
      let bpVoid = blueprintVoidCache.get(obj.blueprintRevisionId)
      if (bpVoid === undefined) {
        const bp = await ctx.db.get(obj.blueprintRevisionId)
        bpVoid = bp && bp.userId === userId && !hasStoredPilotScope(bp) ? bp.learningVoidId : null
        blueprintVoidCache.set(obj.blueprintRevisionId, bpVoid)
      }
      objectiveVoidCache.set(objectiveId, bpVoid)
      return bpVoid
    }

    for (const clock of dueReviewClocks) {
      if (!clock.conceptId || !clock.capabilityId) continue
      const conceptId = clock.conceptId
      const capabilityId = clock.capabilityId
      const mappings = await readBoundedRows(
        takeCount => ctx.db
          .query('learnConceptMappings')
          .withIndex('by_userId_and_conceptId_and_capabilityId_and_state', q =>
            q.eq('userId', userId).eq('conceptId', conceptId).eq('capabilityId', capabilityId).eq('state', 'approved'))
          .take(takeCount),
        M3_MCP_TOOL_BOUNDED_LIMITS.maxConceptMappingsPerLookup,
        'learnConceptMappings.by_concept_capability',
      )
      let matchedVoidKey: string | null = null
      for (const mapping of mappings) {
        if (mapping.subjectKind === 'cross_feature_contribution') continue
        let voidKey: string | null = mapping.learningVoidId ? String(mapping.learningVoidId) : null
        if (!voidKey && mapping.objectiveId) {
          const resolvedVoid = await resolveObjectiveVoidId(mapping.objectiveId)
          if (resolvedVoid) voidKey = String(resolvedVoid)
        }
        if (voidKey && activeVoidSet.has(voidKey)) {
          matchedVoidKey = voidKey
          break
        }
      }
      if (matchedVoidKey) {
        dueClocksByVoidId.set(matchedVoidKey, (dueClocksByVoidId.get(matchedVoidKey) ?? 0) + 1)
      }
    }

    const objectiveTitleCache = new Map<Id<'learnObjectives'>, string | null>()
    const readObjectiveTitleSafe = async (objectiveId: Id<'learnObjectives'>): Promise<string | null> => {
      const cached = objectiveTitleCache.get(objectiveId)
      if (cached !== undefined) return cached
      const obj = await ctx.db.get(objectiveId)
      // Learn Standard #20: read ONLY title — NEVER assessmentContract.
      const title = obj && obj.userId === userId && !hasStoredPilotScope(obj)
        ? sanitizeSafeText(obj.title, 'Learning objective', 200)
        : null
      objectiveTitleCache.set(objectiveId, title)
      return title
    }

    const activeSubjects: BuddsHarnessMcpToolOutputMap['budds_start_day']['activeSubjects'] = []
    let totalOverdueFromSessions = 0

    for (const subject of activeSubjectEntries) {
      const voidId = subject.learningVoidId as Id<'learningVoids'>
      const subjectSessions = currentSessions
        .filter(entry => entry.learningVoidId === voidId)
        .sort((a, b) =>
          a.session.scheduledStartAt - b.session.scheduledStartAt
          || String(a.session._id).localeCompare(String(b.session._id)))

      const overdueSessionReviews = subjectSessions.filter(entry =>
        (entry.session.placementKind === 'review' || entry.session.placementKind === 'retained_review')
        && entry.session.scheduledStartAt <= now,
      ).length
      totalOverdueFromSessions += overdueSessionReviews

      let nextObjectiveId: string | null = null
      let nextObjectiveTitle: string | null = null
      if (subjectSessions[0]) {
        nextObjectiveId = encodeM3ExternalId(String(subjectSessions[0].session.primaryObjectiveId))
        nextObjectiveTitle = await readObjectiveTitleSafe(subjectSessions[0].session.primaryObjectiveId)
      }
      else {
        const voidRow = voidById.get(voidId)
        if (voidRow?.activeBlueprintRevisionId) {
          const blueprintObjs = await readBoundedRows(
            takeCount => ctx.db
              .query('learnObjectives')
              .withIndex('by_userId_and_blueprintRevisionId_and_order', q =>
                q.eq('userId', userId).eq('blueprintRevisionId', voidRow.activeBlueprintRevisionId!))
              .take(takeCount),
            M3_MCP_TOOL_BOUNDED_LIMITS.maxObjectivesPerBlueprint,
            'learnObjectives',
          )
          const firstObj = blueprintObjs.find(obj => !hasStoredPilotScope(obj))
          if (firstObj) {
            nextObjectiveId = encodeM3ExternalId(String(firstObj._id))
            nextObjectiveTitle = sanitizeSafeText(firstObj.title, 'Learning objective', 200)
          }
        }
      }

      activeSubjects.push({
        learningVoidId: encodeM3ExternalId(subject.learningVoidId),
        title: sanitizeSafeText(subject.title, 'Subject', 160),
        lifecycle: subject.lifecycle,
        priority: subject.priority,
        overdueFsrs7ReviewsCount: Math.min(10_000, overdueSessionReviews + (dueClocksByVoidId.get(subject.learningVoidId) ?? 0)),
        nextObjectiveId,
        nextObjectiveTitle,
      })
    }

    const totalOverdueReviews = Math.min(10_000, overdueReviewClockCount + totalOverdueFromSessions)

    const priorityByVoid = new Map(activeSubjectEntries.map(s => [s.learningVoidId, priorityOrder[s.priority]]))

    const candidateSessions = currentSessions
      .filter(entry => activeVoidSet.has(String(entry.learningVoidId)))
      .sort((a, b) => {
        const aSealed = isSealedSession(a.session) ? 0 : 1
        const bSealed = isSealedSession(b.session) ? 0 : 1
        if (aSealed !== bSealed) return aSealed - bSealed
        const aPrio = priorityByVoid.get(String(a.learningVoidId)) ?? 1
        const bPrio = priorityByVoid.get(String(b.learningVoidId)) ?? 1
        if (aPrio !== bPrio) return aPrio - bPrio
        return a.session.scheduledStartAt - b.session.scheduledStartAt
          || String(a.session._id).localeCompare(String(b.session._id))
      })

    const sealedSessionEntry = candidateSessions.find(entry => isSealedSession(entry.session)) ?? null
    const dueAuditSlot = auditSlots.find(slot =>
      slot.status === 'planned'
      && slot.plannedWindowOpenAtUtcMs <= now
      && slot.plannedWindowCloseAtUtcMs >= now,
    ) ?? null

    const topSessionEntry = candidateSessions[0] ?? null
    let prioritySession: BuddsHarnessMcpToolOutputMap['budds_start_day']['prioritySession'] = null
    if (topSessionEntry) {
      const sealed = isSealedSession(topSessionEntry.session)
      const objTitle = await readObjectiveTitleSafe(topSessionEntry.session.primaryObjectiveId)
      const est = Math.min(120, Math.max(5, sessionDurationMinutes(topSessionEntry.session)))
      prioritySession = {
        studySessionId: encodeM3ExternalId(String(topSessionEntry.session._id)),
        learningVoidId: encodeM3ExternalId(String(topSessionEntry.learningVoidId)),
        objectiveId: encodeM3ExternalId(String(topSessionEntry.session.primaryObjectiveId)),
        objectiveTitle: objTitle ?? 'Study session objective',
        estimatedMinutes: est,
        assessmentMode: sealed ? 'sealed_in_app_preferred' : 'guided_or_practice',
        sealedDeepLinkUrl: sealed ? buildSealedDeepLink(topSessionEntry.session._id) : null,
      }
    }

    const hasHighStakesSealedCheck = Boolean(
      sealedSessionEntry
      || prioritySession?.assessmentMode === 'sealed_in_app_preferred'
      || dueAuditSlot,
    )

    const sealedSignalUrl = hasHighStakesSealedCheck
      ? buildSealedDeepLink(sealedSessionEntry?.session._id)
      : null

    const nonSealedEntry = candidateSessions.find(entry => !isSealedSession(entry.session)) ?? topSessionEntry
    const briefingSummary = hasHighStakesSealedCheck
      ? `Today has ${activeSubjects.length} active or maintenance subject${activeSubjects.length === 1 ? '' : 's'} and a delayed retention check ready inside Budds.`
      : `Today has ${activeSubjects.length} active or maintenance subject${activeSubjects.length === 1 ? '' : 's'} and ${totalOverdueReviews} due review${totalOverdueReviews === 1 ? '' : 's'}.`

    return {
      ok: true as const,
      data: {
        contractVersion: BUDDS_HARNESS_MCP_CONTRACT_VERSION,
        lane: args.lane,
        energyMode,
        recommendedDurationMinutes,
        briefingSummary,
        activeSubjects,
        overdueFsrs7ReviewsCount: totalOverdueReviews,
        prioritySession,
        minimumDayOption: {
          energyMode: 'minimum_15',
          durationMinutes: 15,
          studySessionId: nonSealedEntry ? encodeM3ExternalId(String(nonSealedEntry.session._id)) : null,
          summary: 'Complete a calm 15-minute minimum review block to keep momentum.',
        },
        hasHighStakesSealedCheck,
        sealedInAppPreferredSignal: {
          required: hasHighStakesSealedCheck,
          reason: hasHighStakesSealedCheck
            ? 'A delayed retention check is due and should be completed unassisted inside Budds.'
            : null,
          sealedDeepLinkUrl: sealedSignalUrl,
        },
      },
    }
  },
})

// ============================================================================
// Tool 2: `budds_get_session_context`
// ============================================================================

export const internalGetSessionContext = internalMutation({
  args: {
    ownerUserId: v.id('users'),
    grantId: v.string(),
    lane: m3HarnessLaneValidator,
    input: v.object({
      studySessionId: v.string(),
      idempotencyKey: v.optional(v.string()),
      includePriorDraft: v.optional(v.boolean()),
    }),
  },
  handler: async (ctx, args): Promise<ToolOutcome<'budds_get_session_context'>> => {
    if (!isLearnM3RemoteMcpEnabled()) {
      return toolError('capability_disabled', 'Remote MCP is disabled', false)
    }

    const owner = await requireVerifiedM3ToolOwner(ctx, args.ownerUserId, args.lane)
    const userId = owner.tokenIdentifier

    const resolved = await resolveOwnedSessionContext(ctx, userId, args.input.studySessionId)
    if (!resolved) {
      return toolError('not_found', 'Study session not found', false)
    }
    const { session, learningVoid, objective } = resolved
    const sealed = isSealedSession(session)

    const [
      workingState,
      initialAssessmentRevision,
      rawBlueprintRev,
      objectiveSources,
      sessionContentRows,
      scopedMastery,
      misconceptions,
      explicitPrefRows,
    ] = await Promise.all([
      readWorkingStateUnique(ctx, userId, session._id),
      resolveAssessmentRevision(ctx, userId, session),
      ctx.db.get(objective.blueprintRevisionId),
      readBoundedRows(
        takeCount => ctx.db
          .query('learnObjectiveSources')
          .withIndex('by_userId_and_objectiveId_and_sourceSnapshotId', q =>
            q.eq('userId', userId).eq('objectiveId', objective._id))
          .take(takeCount),
        M3_MCP_TOOL_BOUNDED_LIMITS.maxObjectiveSources,
        'learnObjectiveSources',
      ),
      readBoundedRows(
        takeCount => ctx.db
          .query('sessionContent')
          .withIndex('by_userId_and_studySessionId_and_revision', q =>
            q.eq('userId', userId).eq('studySessionId', session._id))
          .order('desc')
          .take(takeCount),
        M3_MCP_TOOL_BOUNDED_LIMITS.maxSessionContentRows,
        'sessionContent',
      ),
      getScopedMasteryRecord(ctx, userId, objective.blueprintRevisionId, objective._id),
      readBoundedRows(
        takeCount => ctx.db
          .query('learnMisconceptionResolutions')
          .withIndex('by_userId_and_objectiveId', q =>
            q.eq('userId', userId).eq('objectiveId', objective._id))
          .take(takeCount),
        M3_MCP_TOOL_BOUNDED_LIMITS.maxMisconceptionResolutions,
        'learnMisconceptionResolutions',
      ),
      readBoundedRows(
        takeCount => ctx.db
          .query('learnLearnerModelPreferences')
          .withIndex('by_userId', q => q.eq('userId', userId))
          .take(takeCount),
        M3_MCP_TOOL_BOUNDED_LIMITS.maxLearnerPreferences,
        'learnLearnerModelPreferences',
      ),
    ])
    const blueprintRev = rawBlueprintRev && rawBlueprintRev.userId === userId && !hasStoredPilotScope(rawBlueprintRev)
      ? rawBlueprintRev
      : null

    // Resolve pinned content (when already in_progress with startedSessionContentId) or latest published/ready content.
    let latestContent: Doc<'sessionContent'> | null = null
    if (session.status === 'in_progress' && session.startedSessionContentId !== undefined) {
      const pinnedFromScan = sessionContentRows.find(
        row => row._id === session.startedSessionContentId && row.userId === userId && !hasStoredPilotScope(row),
      )
      if (pinnedFromScan) {
        latestContent = pinnedFromScan
      }
      else {
        const directPinned = await ctx.db.get(session.startedSessionContentId)
        if (
          directPinned
          && directPinned.userId === userId
          && !hasStoredPilotScope(directPinned)
          && directPinned.studySessionId === session._id
        ) {
          latestContent = directPinned
        }
      }
    }
    if (!latestContent) {
      latestContent = sessionContentRows.find(row =>
        row.userId === userId
        && !hasStoredPilotScope(row)
        && (row.status === 'published' || row.status === 'ready'),
      ) ?? null
    }

    let latestContentPublicAuthorityOk = false
    if (latestContent) {
      const publicAuthority = await verifySessionContentPublicSourcesLive(
        ctx,
        userId,
        latestContent,
        learningVoid._id,
        {
          blueprint: blueprintRev,
          learningVoid,
          forceCanonicalCheck: true,
        },
      )
      latestContentPublicAuthorityOk = publicAuthority.ok
    }

    // Canonical session admission (`ready -> in_progress`):
    // ONLY admit when verified published sessionContent matches session/plan/blueprint/objective pins
    // and passes live canonical public-source authority (matches learnV2SessionContent.ts:11031-11145).
    let effectiveSessionStatus: Doc<'studySessions'>['status'] = session.status
    let effectiveSessionRevision = Math.max(1, session.revision)
    let assessmentRevision = initialAssessmentRevision

    const canAdmitReadySession = session.status === 'ready'
      && !sealed
      && latestContent !== null
      && latestContent.status === 'published'
      && latestContent.studyPlanRevisionId === session.studyPlanRevisionId
      && latestContent.objectiveId === session.primaryObjectiveId
      && blueprintRev !== null
      && latestContent.blueprintRevisionId === blueprintRev._id
      && latestContentPublicAuthorityOk

    if (canAdmitReadySession && latestContent) {
      const admittedRevision = effectiveSessionRevision + 1
      await stampOwnerMarkersForM3Write(ctx, owner)
      await patchLearnSession(ctx, session, {
        status: 'in_progress',
        startedSessionContentId: latestContent._id,
        startedSessionContentRevision: latestContent.revision,
        revision: admittedRevision,
      })
      effectiveSessionStatus = 'in_progress'
      effectiveSessionRevision = admittedRevision
      if (session.assessmentOpportunityId === undefined) {
        assessmentRevision = Math.max(1, latestContent.revision)
      }
    }

    // Live canonical rights-withdrawal check (`forceCanonicalCheck: true` via `isSourceSnapshotCleanLiveInTx`)
    // across all candidate snapshots bound to this objective (never trusting cached `permitted` flags!).
    const permittedExcerpts: BuddsHarnessMcpToolOutputMap['budds_get_session_context']['permittedExcerpts'] = []
    const seenSnapshotIds = new Set<Id<'learnSourceSnapshots'>>()

    for (const objSource of objectiveSources) {
      if (permittedExcerpts.length >= M3_HARNESS_LIMITS.maxExcerpts) break
      if (hasStoredPilotScope(objSource) || seenSnapshotIds.has(objSource.sourceSnapshotId)) continue
      seenSnapshotIds.add(objSource.sourceSnapshotId)

      const liveCheck = await isSourceSnapshotCleanLiveInTx(
        ctx,
        userId,
        learningVoid._id,
        objSource.sourceSnapshotId,
        learningVoid,
      )
      if (!liveCheck.clean) continue

      const excerpts = await readBoundedRows(
        takeCount => ctx.db
          .query('learnSourceExcerpts')
          .withIndex('by_userId_and_sourceSnapshotId_and_evidencePurgedAt', q =>
            q.eq('userId', userId).eq('sourceSnapshotId', liveCheck.snapshot._id).eq('evidencePurgedAt', undefined))
          .take(takeCount),
        M3_MCP_TOOL_BOUNDED_LIMITS.maxExcerptsPerSnapshot,
        'learnSourceExcerpts',
      )

      const safeSourceTitle = sanitizeSafeText(
        liveCheck.identity.title ?? liveCheck.snapshot.filename,
        'Accepted Source',
        240,
      )

      for (const excerpt of excerpts) {
        if (permittedExcerpts.length >= M3_HARNESS_LIMITS.maxExcerpts) break
        if (
          hasStoredPilotScope(excerpt)
          || excerpt.rightsStatus !== 'permitted'
          || excerpt.evidencePurgedAt !== undefined
          || typeof excerpt.excerpt !== 'string'
          || excerpt.excerpt.trim().length === 0
        ) {
          continue
        }
        const aliasDigest = await sha256Hex(`m3-citation-alias.v1:${String(liveCheck.snapshot._id)}:${String(excerpt._id)}`)
        permittedExcerpts.push({
          citationAlias: `src_${aliasDigest.slice(0, 12)}`,
          provenanceTier: liveCheck.provenanceTier,
          rightsStatus: 'permitted',
          sourceTitle: safeSourceTitle,
          excerptText: sanitizeSafeText(excerpt.excerpt, 'Source excerpt', M3_HARNESS_LIMITS.maxExcerptChars),
        })
      }
    }

    // Project strictly non-held-out T2 exploratory scaffolds with mandatory ADR-0009 labels
    // ONLY after verifying live canonical public-source authority on the sessionContent record (G-01).
    const heldOutPrompts: string[] = []
    const candidateT2Scaffolds: NonNullable<BuddsHarnessMcpToolOutputMap['budds_get_session_context']['t2ExploratoryScaffolds']> = []
    if (latestContent) {
      const blocks = await readBoundedRows(
        takeCount => ctx.db
          .query('sessionContentBlocks')
          .withIndex('by_userId_and_sessionContentId_and_order', q =>
            q.eq('userId', userId).eq('sessionContentId', latestContent._id))
          .take(takeCount),
        M3_MCP_TOOL_BOUNDED_LIMITS.maxContentBlocks,
        'sessionContentBlocks',
      )
      for (const block of blocks) {
        if (hasStoredPilotScope(block)) continue
        const text = block.content?.trim()
        if (!text) continue
        const isHeldOut = HELD_OUT_BLOCK_KINDS.has(block.kind)
          || block.caseRole === 'independent_application_b'
          || (block.releaseBoundary !== undefined && block.releaseBoundary !== 'immediate')
          || (block.surfaceRole !== undefined && HELD_OUT_SURFACE_ROLES.has(block.surfaceRole))
        if (isHeldOut) {
          heldOutPrompts.push(text)
          continue
        }
        if (
          latestContentPublicAuthorityOk
          && SAFE_TEACHING_BLOCK_KINDS.has(block.kind)
          && block.provenanceTier === 'T2_illustrative_synthesis'
          && candidateT2Scaffolds.length < M3_HARNESS_LIMITS.maxT2Scaffolds
        ) {
          candidateT2Scaffolds.push({
            provenanceTier: 'T2',
            provenanceLabel: M3_HARNESS_T2_REQUIRED_LABEL,
            t2TeachingUse: mapBlockKindToT2Use(block.kind),
            awardsMastery: false,
            countsAsT0Evidence: false,
            text: sanitizeSafeText(text, 'Exploratory analogy', M3_HARNESS_LIMITS.maxT2ScaffoldChars),
          })
        }
      }
    }

    const currentPhase: M3HarnessSessionPhase = workingState?.phase
      ?? (sealed ? 'independent_check' : effectiveSessionStatus === 'in_progress' ? 'guided_practice' : 'orient')

    const includePriorDraft = args.input.includePriorDraft ?? true
    const rawPriorDraft = includePriorDraft && workingState
      ? {
          phase: workingState.phase,
          draftText: sanitizeSafeText(workingState.draftText, '', M3_HARNESS_LIMITS.maxDraftChars),
          activeStudySeconds: Math.min(
            M3_HARNESS_LIMITS.maxActiveStudySeconds,
            Math.max(0, Math.floor(workingState.activeStudySeconds)),
          ),
          savedAt: Math.max(0, Math.floor(workingState.lastSavedAt)),
        }
      : null

    const activeMisconceptionTags = misconceptions
      .filter(row => row.status !== 'resolved')
      .slice(0, 3)
      .map(row => sanitizeSafeText(row.tag, 'concept_gap', 80))

    const currentRung = mapMasteryStateToRung(scopedMastery.record?.state)
    const rawObjectiveCapability = sanitizeSafeText(objective.capability ?? objective.title, 'Master this objective', 1_000)
    const rawKnowledgeSummary = sanitizeSafeText(
      `Current mastery rung for ${objective.title}: ${currentRung}.`,
      'Practising current learning objective.',
      M3_HARNESS_LIMITS.maxLearnerBriefSummaryChars,
    )
    const rawSupportSummary = sanitizeSafeText(
      activeMisconceptionTags.length > 0
        ? `Watch for recurring patterns: ${activeMisconceptionTags.join(', ')}.`
        : 'Use step-by-step checks grounded in accepted source evidence before independent verification.',
      'Step-by-step grounded tutoring support.',
      M3_HARNESS_LIMITS.maxLearnerBriefSummaryChars,
    )

    const rawExplicitPreferences: string[] = []
    for (const pref of explicitPrefRows) {
      if (rawExplicitPreferences.length >= M3_HARNESS_LIMITS.maxExplicitPreferences) break
      if (pref.state !== 'active') continue
      if (pref.paceValue) {
        rawExplicitPreferences.push(sanitizeSafeText(`Preferred pace: ${pref.paceValue}`, 'Standard pace', M3_HARNESS_LIMITS.maxExplicitPreferenceChars))
      }
      else if (pref.exampleInterests && pref.exampleInterests.length > 0) {
        rawExplicitPreferences.push(sanitizeSafeText(`Example interests: ${pref.exampleInterests.slice(0, 3).join(', ')}`, 'Practical examples', M3_HARNESS_LIMITS.maxExplicitPreferenceChars))
      }
      else if (pref.cataloguePreferenceId) {
        rawExplicitPreferences.push(sanitizeSafeText(`Preference: ${pref.cataloguePreferenceId}`, 'Concise explanations', M3_HARNESS_LIMITS.maxExplicitPreferenceChars))
      }
    }

    // Learn Standard #20 / G-03 isolation gate across ALL learner-visible projected text fields
    // (including held-out block prose, structured rubrics, CJK/symbol-only prompts, and cross-field concatenation).
    const rubrics: unknown[] = [objective.assessmentContract, latestContent?.assessmentRubricSnapshot]
    const hasStandard20Leak = (texts: ReadonlyArray<{ label: string, text: string }>): boolean =>
      detectLearnStandard20Leak({
        texts,
        rubrics,
        heldOutPrompts,
      }).leaked

    let objectiveCapability = hasStandard20Leak([{ label: 'context:objectiveCapability', text: rawObjectiveCapability }])
      ? 'Master this objective'
      : rawObjectiveCapability
    let knowledgeSummary = hasStandard20Leak([{ label: 'context:knowledgeSummary', text: rawKnowledgeSummary }])
      ? 'Practising current learning objective.'
      : rawKnowledgeSummary
    let supportSummary = hasStandard20Leak([{ label: 'context:supportSummary', text: rawSupportSummary }])
      ? 'Step-by-step grounded tutoring support.'
      : rawSupportSummary
    let explicitPreferences = rawExplicitPreferences.filter(
      pref => !hasStandard20Leak([{ label: 'context:explicitPreference', text: pref }]),
    )
    let safePermittedExcerpts = permittedExcerpts.filter(item =>
      !hasStandard20Leak([
        { label: 'context:excerptTitle', text: item.sourceTitle },
        { label: 'context:excerptText', text: item.excerptText },
        { label: 'context:excerptSpaced', text: `${item.sourceTitle} ${item.excerptText}` },
        { label: 'context:excerptCompact', text: `${item.sourceTitle}${item.excerptText}` },
      ]),
    )
    let t2ExploratoryScaffolds = candidateT2Scaffolds.filter(
      scaffold => !hasStandard20Leak([{ label: 'context:t2Scaffold', text: scaffold.text }]),
    )
    let priorDraft = rawPriorDraft
      && !hasStandard20Leak([{ label: 'context:priorDraft', text: rawPriorDraft.draftText }])
      ? rawPriorDraft
      : null

    const hasCombinedPayloadLeak = (): boolean => {
      const fragments: string[] = [
        objectiveCapability,
        knowledgeSummary,
        supportSummary,
        ...explicitPreferences,
        ...safePermittedExcerpts.flatMap(item => [item.sourceTitle, item.excerptText]),
        ...t2ExploratoryScaffolds.map(item => item.text),
        ...(priorDraft ? [priorDraft.draftText] : []),
      ].filter(text => text.trim().length > 0)
      if (fragments.length === 0) return false
      const reversed = [...fragments].reverse()
      return hasStandard20Leak([
        ...fragments.map((text, idx) => ({ label: `context:fragment_${idx}`, text })),
        ...(fragments.length > 1
          ? [
              { label: 'context:combined_spaced', text: fragments.join(' ') },
              { label: 'context:combined_compact', text: fragments.join('') },
              { label: 'context:combined_rev_spaced', text: reversed.join(' ') },
              { label: 'context:combined_rev_compact', text: reversed.join('') },
            ]
          : []),
      ])
    }

    if (hasCombinedPayloadLeak()) {
      t2ExploratoryScaffolds = []
    }
    if (hasCombinedPayloadLeak()) {
      priorDraft = null
      explicitPreferences = []
    }
    if (hasCombinedPayloadLeak()) {
      safePermittedExcerpts = []
      objectiveCapability = 'Master this objective'
      knowledgeSummary = 'Practising current learning objective.'
      supportSummary = 'Step-by-step grounded tutoring support.'
    }
    if (hasCombinedPayloadLeak()) {
      return toolError(
        'learn_standard_20_violation',
        'Session context blocked by Learn Standard #20 isolation policy',
        false,
      )
    }

    const output: BuddsHarnessMcpToolOutputMap['budds_get_session_context'] = {
      contractVersion: BUDDS_HARNESS_MCP_CONTRACT_VERSION,
      lane: args.lane,
      studySessionId: encodeM3ExternalId(String(session._id)),
      learningVoidId: encodeM3ExternalId(String(learningVoid._id)),
      sessionRevision: effectiveSessionRevision,
      assessmentRevision,
      objectiveId: encodeM3ExternalId(String(objective._id)),
      // Learn Standard #20: strictly project objective capability/title only — NEVER assessmentContract.
      objectiveCapability,
      currentPhase,
      assessmentMode: sealed ? 'sealed_in_app_preferred' : 'guided_or_practice',
      sealedDeepLinkUrl: sealed ? buildSealedDeepLink(session._id) : null,
      externalHintDeliveryAllowed: !sealed,
      permittedExcerpts: safePermittedExcerpts,
      ...(t2ExploratoryScaffolds.length > 0 ? { t2ExploratoryScaffolds } : {}),
      priorDraft,
      learnerBrief: {
        knowledgeSummary,
        supportSummary,
        explicitPreferences,
      },
    }

    return { ok: true as const, data: output }
  },
})

// ============================================================================
// Tool 3: `budds_record_hint`
// ============================================================================

export const internalRecordHint = internalMutation({
  args: {
    ownerUserId: v.id('users'),
    grantId: v.string(),
    lane: m3HarnessLaneValidator,
    input: v.object({
      idempotencyKey: v.string(),
      studySessionId: v.string(),
      expectedSessionRevision: v.number(),
      hintTierCode: m3HintTierCodeValidator,
      stepKey: v.optional(v.string()),
    }),
  },
  handler: async (ctx, args): Promise<ToolOutcome<'budds_record_hint'>> => {
    if (!isLearnM3RemoteMcpEnabled()) {
      return toolError('capability_disabled', 'Remote MCP is disabled', false)
    }

    const owner = await requireVerifiedM3ToolOwner(ctx, args.ownerUserId, args.lane)
    const userId = owner.tokenIdentifier
    const now = Date.now()

    const idem = await checkIdempotencyReceipt(
      ctx,
      owner._id,
      args.grantId,
      'budds_record_hint',
      args.input.idempotencyKey,
      args.lane,
      args.input,
    )
    if (idem.status === 'replay') return { ok: true as const, data: idem.data }
    if (idem.status === 'conflict') {
      return toolError(
        'idempotency_key_conflict',
        'idempotencyKey was already used with a different budds_record_hint payload',
        false,
      )
    }

    const resolved = await resolveOwnedSessionContext(ctx, userId, args.input.studySessionId)
    if (!resolved) {
      return toolError('not_found', 'Study session not found', false)
    }
    const { session, learningVoid, objective } = resolved

    if (isSealedSession(session)) {
      return toolError(
        'sealed_assessment_in_app_required',
        'External hint delivery is refused during a sealed in-app delayed retention check',
        false,
      )
    }

    const currentRevision = Math.max(1, session.revision)
    if (args.input.expectedSessionRevision !== currentRevision) {
      return toolError(
        'revision_conflict',
        `Expected sessionRevision ${currentRevision}, received ${args.input.expectedSessionRevision}`,
        true,
      )
    }

    const workingState = await readWorkingStateUnique(ctx, userId, session._id)
    let currentHintTier: 0 | 1 | 2 | 3 | 4 = workingState?.hintTierUsed ?? 0
    if (session.answerRevealedAt !== undefined && currentHintTier < 4) currentHintTier = 4
    else if (session.substantiveHintUsedAt !== undefined && currentHintTier < 2) currentHintTier = 2

    const requestedTier = HINT_CODE_TO_NUMBER[args.input.hintTierCode]
    if (requestedTier > currentHintTier + 1) {
      return toolError(
        'invalid_input',
        `Cannot skip hint tiers from ${currentHintTier} to ${args.input.hintTierCode}`,
        false,
      )
    }

    const nextHintTier = Math.max(currentHintTier, requestedTier) as 1 | 2 | 3 | 4
    const nextSessionRevision = currentRevision + 1

    const existingTurns = await readBoundedRows(
      takeCount => ctx.db
        .query('learnSessionTutorTurns')
        .withIndex('by_userId_and_studySessionId_and_turnSequence', q =>
          q.eq('userId', userId).eq('studySessionId', session._id))
        .take(takeCount),
      M3_MCP_TOOL_BOUNDED_LIMITS.maxTutorTurnsScan,
      'learnSessionTutorTurns',
    )
    const nextTurnSequence = existingTurns.length > 0
      ? Math.max(...existingTurns.map(t => t.turnSequence)) + 1
      : 1

    await stampOwnerMarkersForM3Write(ctx, owner)
    await markOwnerHasM2DailyLoopRecords(ctx, userId)

    await patchLearnSession(ctx, session, {
      revision: nextSessionRevision,
      assistanceRevision: (session.assistanceRevision ?? 0) + 1,
      ...(nextHintTier >= 2 && session.substantiveHintUsedAt === undefined ? { substantiveHintUsedAt: now } : {}),
      ...(nextHintTier === 4 && session.answerRevealedAt === undefined ? { answerRevealedAt: now } : {}),
    })

    if (workingState) {
      await ctx.db.patch(workingState._id, {
        hintTierUsed: nextHintTier,
        assistedHelpUsed: true,
        lastSavedAt: now,
        updatedAt: now,
      })
    }
    else {
      await ctx.db.insert('learnSessionWorkingState', {
        storageVersion: LEARN_M2_DAILY_LOOP_STORAGE_VERSION,
        userId,
        studySessionId: session._id,
        learningVoidId: learningVoid._id,
        phase: 'guided_practice',
        resumePhase: 'guided_practice',
        draftText: '',
        draftRevision: 1,
        activeStudySeconds: 0,
        activeStudyMinutes: 0,
        hintTierUsed: nextHintTier,
        assistedHelpUsed: true,
        timerState: 'running',
        lastSavedAt: now,
        createdAt: now,
        updatedAt: now,
      })
    }

    await ctx.db.insert('learnSessionTutorTurns', {
      storageVersion: LEARN_M2_DAILY_LOOP_STORAGE_VERSION,
      userId,
      studySessionId: session._id,
      learningVoidId: learningVoid._id,
      objectiveId: objective._id,
      stepKey: args.input.stepKey ?? 'step_1',
      attemptCycle: 1,
      turnSequence: nextTurnSequence,
      action: 'progressive_hint',
      hintTierDisclosed: nextHintTier,
      hintTierCode: args.input.hintTierCode,
      currentHintTierAfter: nextHintTier,
      assistedAttemptContaminated: true,
      provenanceTier: 'T2',
      provenanceLabel: M3_HARNESS_T2_REQUIRED_LABEL,
      awardsMastery: false,
      tutorResponse: `Recorded external harness hint tier ${args.input.hintTierCode}.`,
      citedSourceSnapshotIds: [],
      pinnedSourceSnapshotIds: [],
      createdAt: now,
    })

    const output: BuddsHarnessMcpToolOutputMap['budds_record_hint'] = {
      contractVersion: BUDDS_HARNESS_MCP_CONTRACT_VERSION,
      lane: args.lane,
      studySessionId: encodeM3ExternalId(String(session._id)),
      sessionRevision: nextSessionRevision,
      hintTierCode: args.input.hintTierCode,
      currentHintTier: nextHintTier,
      attemptMode: 'guided',
      awardsMastery: false,
      idempotentReplay: false,
    }

    await persistIdempotencyReceipt(
      ctx,
      owner._id,
      args.grantId,
      'budds_record_hint',
      args.input.idempotencyKey,
      idem.requestDigest,
      output,
      now,
    )

    return { ok: true as const, data: output }
  },
})

// ============================================================================
// Tool 4: `budds_submit_attempt` (Prepare Scoring Query + Authoritative Commit)
// ============================================================================

async function loadSubmitAttemptAuthorityState(
  ctx: QueryCtx | MutationCtx,
  userId: string,
  session: Doc<'studySessions'>,
  learningVoid: Doc<'learningVoids'>,
  objective: Doc<'learnObjectives'>,
  requestedProvenanceBasis: M3HarnessProvenanceTier | undefined,
  includeEvidence: boolean,
) {
  const [
    objectiveSources,
    workingState,
    rawBlueprintRev,
    rawPinnedById,
    sessionContentRows,
  ] = await Promise.all([
    readBoundedRows(
      takeCount => ctx.db
        .query('learnObjectiveSources')
        .withIndex('by_userId_and_objectiveId_and_sourceSnapshotId', q =>
          q.eq('userId', userId).eq('objectiveId', objective._id))
        .take(takeCount),
      M3_MCP_TOOL_BOUNDED_LIMITS.maxObjectiveSources,
      'learnObjectiveSources',
    ),
    readWorkingStateUnique(ctx, userId, session._id),
    ctx.db.get(objective.blueprintRevisionId),
    session.startedSessionContentId !== undefined
      ? ctx.db.get(session.startedSessionContentId)
      : Promise.resolve(null),
    session.startedSessionContentId === undefined
      ? readBoundedRows(
          takeCount => ctx.db
            .query('sessionContent')
            .withIndex('by_userId_and_studySessionId_and_revision', q =>
              q.eq('userId', userId).eq('studySessionId', session._id))
            .order('desc')
            .take(takeCount),
          M3_MCP_TOOL_BOUNDED_LIMITS.maxSessionContentRows,
          'sessionContent',
        )
      : Promise.resolve([] as Doc<'sessionContent'>[]),
  ])

  const blueprintRev = rawBlueprintRev && rawBlueprintRev.userId === userId && !hasStoredPilotScope(rawBlueprintRev)
    ? rawBlueprintRev
    : null

  let pinnedContent: Doc<'sessionContent'> | null = null
  let pinnedContentPublicAuthorityOk = false
  if (session.startedSessionContentId !== undefined) {
    if (
      rawPinnedById
      && rawPinnedById.userId === userId
      && !hasStoredPilotScope(rawPinnedById)
      && rawPinnedById.studySessionId === session._id
      && rawPinnedById.status === 'published'
    ) {
      pinnedContent = rawPinnedById
    }
  }
  else {
    pinnedContent = sessionContentRows.find(row =>
      row.userId === userId
      && !hasStoredPilotScope(row)
      && row.status === 'published',
    ) ?? null
  }

  if (pinnedContent) {
    const publicAuthority = await verifySessionContentPublicSourcesLive(
      ctx,
      userId,
      pinnedContent,
      learningVoid._id,
      {
        blueprint: blueprintRev,
        learningVoid,
        forceCanonicalCheck: true,
      },
    )
    pinnedContentPublicAuthorityOk = publicAuthority.ok
  }

  let hasLiveCleanT0 = false
  let hasLiveCleanT1 = false
  const liveCleanT0SnapshotIds: Id<'learnSourceSnapshots'>[] = []

  for (const objSource of objectiveSources) {
    if (hasStoredPilotScope(objSource)) continue
    const liveCheck = await isSourceSnapshotCleanLiveInTx(
      ctx,
      userId,
      learningVoid._id,
      objSource.sourceSnapshotId,
      learningVoid,
    )
    if (!liveCheck.clean) continue
    if (liveCheck.provenanceTier === 'T0') {
      hasLiveCleanT0 = true
      liveCleanT0SnapshotIds.push(liveCheck.snapshot._id)
    }
    else if (liveCheck.provenanceTier === 'T1') {
      hasLiveCleanT1 = true
    }
  }

  // ADR-0006 / ADR-0009 / G-01: if the session's pinned sessionContent fails live canonical
  // public-source authority (or is missing), the attempt CANNOT qualify as T0 evidence even if
  // another unrelated folder source remains permitted.
  const authoritativeBaseline: M3HarnessProvenanceTier = (hasLiveCleanT0 && pinnedContentPublicAuthorityOk)
    ? 'T0'
    : (hasLiveCleanT1 && pinnedContentPublicAuthorityOk)
        ? 'T1'
        : 'T2'

  // ADR-0006 / ADR-0009: callers may monotonically downgrade provenance (e.g. T0 -> T2),
  // but MUST NEVER upgrade authoritative provenance (e.g. T2 -> T0 or T1 -> T0).
  const requestedProvenance = requestedProvenanceBasis ?? authoritativeBaseline
  const effectiveProvenance: M3HarnessProvenanceTier =
    PROVENANCE_TIER_RANK[requestedProvenance] > PROVENANCE_TIER_RANK[authoritativeBaseline]
      ? requestedProvenance
      : authoritativeBaseline

  const assisted = Boolean(
    workingState?.assistedHelpUsed
    || (workingState?.hintTierUsed ?? 0) > 0
    || session.substantiveHintUsedAt !== undefined
    || session.answerRevealedAt !== undefined,
  )

  const authoritativeRubric = parseAuthoritativeAssessmentContract([
    pinnedContent?.assessmentRubricSnapshot,
    objective.assessmentContract,
  ])
  const rubricPin = authoritativeRubric
    ? await computeAuthoritativeRubricPin(authoritativeRubric)
    : null

  let promptText = objective.capability || objective.title
  const evidence: Array<{ readonly alias: string, readonly claim: string, readonly excerpt?: string }> = []

  if (pinnedContent) {
    const blocks = await readBoundedRows(
      takeCount => ctx.db
        .query('sessionContentBlocks')
        .withIndex('by_userId_and_sessionContentId_and_order', q =>
          q.eq('userId', userId).eq('sessionContentId', pinnedContent._id))
        .take(takeCount),
      M3_MCP_TOOL_BOUNDED_LIMITS.maxContentBlocks,
      'sessionContentBlocks',
    )
    const promptBlock = blocks.find(block =>
      !hasStoredPilotScope(block)
      && (
        block.kind === 'independent_application_prompt'
        || block.kind === 'independent_application'
        || block.kind === 'assessment_prompt'
        || block.caseRole === 'independent_application_b'
      ),
    )
    if (promptBlock && typeof promptBlock.content === 'string' && promptBlock.content.trim().length > 0) {
      promptText = promptBlock.content.trim().slice(0, 1_000)
    }
  }

  if (includeEvidence && pinnedContentPublicAuthorityOk && liveCleanT0SnapshotIds.length > 0) {
    for (const snapshotId of liveCleanT0SnapshotIds.slice(0, 4)) {
      if (evidence.length >= 6) break
      const excerpts = await readBoundedRows(
        takeCount => ctx.db
          .query('learnSourceExcerpts')
          .withIndex('by_userId_and_sourceSnapshotId', q =>
            q.eq('userId', userId).eq('sourceSnapshotId', snapshotId))
          .take(takeCount),
        M3_MCP_TOOL_BOUNDED_LIMITS.maxExcerptsPerSnapshot,
        'learnSourceExcerpts',
      )
      for (const row of excerpts) {
        if (evidence.length >= 6) break
        if (hasStoredPilotScope(row) || row.rightsStatus !== 'permitted') continue
        const snippet = (row.excerpt ?? '').trim().slice(0, 600)
        if (snippet.length === 0) continue
        evidence.push({
          alias: `S${evidence.length + 1}`,
          claim: objective.capability || objective.title,
          excerpt: snippet,
        })
      }
    }
  }

  return {
    pinnedContent,
    pinnedContentPublicAuthorityOk,
    liveCleanT0SnapshotIds,
    effectiveProvenance,
    assisted,
    authoritativeRubric,
    rubricPin,
    promptText,
    evidence,
  }
}

export type PrepareSubmitAttemptScoringOutcome =
  | { readonly status: 'replay' }
  | { readonly status: 'error', readonly error: BuddsHarnessMcpError }
  | {
    readonly status: 'ready'
    readonly rubricJson: string | null
    readonly rubricDigest: string | null
    readonly objectiveTitle: string
    readonly objectiveCapability: string
    readonly promptText: string
    readonly expectedSessionRevision: number
    readonly expectedAssessmentRevision: number
    readonly alreadyAssisted: boolean
    readonly pinnedContentPublicAuthorityOk: boolean
    readonly effectiveProvenance: M3HarnessProvenanceTier
    readonly isNonAnswer: boolean
    readonly labPassed: boolean
    readonly evidence: ReadonlyArray<{ readonly alias: string, readonly claim: string, readonly excerpt?: string }>
  }

export const internalPrepareSubmitAttemptScoring = internalQuery({
  args: {
    ownerUserId: v.id('users'),
    grantId: v.string(),
    lane: m3HarnessLaneValidator,
    input: m3SubmitAttemptInputValidator,
  },
  handler: async (ctx, args): Promise<PrepareSubmitAttemptScoringOutcome> => {
    if (!isLearnM3RemoteMcpEnabled()) {
      return {
        status: 'error',
        error: toolError('capability_disabled', 'Remote MCP is disabled', false).error,
      }
    }

    const owner = await requireVerifiedM3ToolOwner(ctx, args.ownerUserId, args.lane)
    const userId = owner.tokenIdentifier

    const idem = await checkIdempotencyReceipt(
      ctx,
      owner._id,
      args.grantId,
      'budds_submit_attempt',
      args.input.idempotencyKey,
      args.lane,
      args.input,
    )
    if (idem.status === 'replay') return { status: 'replay' }
    if (idem.status === 'conflict') {
      return {
        status: 'error',
        error: toolError(
          'idempotency_key_conflict',
          'idempotencyKey was already used with a different budds_submit_attempt payload',
          false,
        ).error,
      }
    }

    if (args.input.localLabSummary !== undefined && !BUDDS_HARNESS_LANE_DESCRIPTORS[args.lane].supportsLocalLabSummary) {
      return {
        status: 'error',
        error: toolError(
          'local_lab_lane_unsupported',
          `Lane ${args.lane} does not accept signed localLabSummary receipts (budds_bridge only)`,
          false,
        ).error,
      }
    }

    const resolved = await resolveOwnedSessionContext(ctx, userId, args.input.studySessionId)
    if (!resolved) {
      return { status: 'error', error: toolError('not_found', 'Study session not found', false).error }
    }
    const { session, learningVoid, objective } = resolved

    if (isSealedSession(session)) {
      return {
        status: 'error',
        error: toolError(
          'sealed_assessment_in_app_required',
          'Sealed delayed retention checks must be submitted inside Budds Web/Mobile',
          false,
        ).error,
      }
    }

    const currentSessionRevision = Math.max(1, session.revision)
    const currentAssessmentRevision = await resolveAssessmentRevision(ctx, userId, session)
    if (
      args.input.expectedSessionRevision !== currentSessionRevision
      || args.input.expectedAssessmentRevision !== currentAssessmentRevision
    ) {
      return {
        status: 'error',
        error: toolError(
          'revision_conflict',
          'Session or assessment revision conflict on budds_submit_attempt',
          true,
        ).error,
      }
    }

    const authority = await loadSubmitAttemptAuthorityState(
      ctx,
      userId,
      session,
      learningVoid,
      objective,
      args.input.provenanceBasis,
      true,
    )
    const isNonAnswer = isNonAnswerOrVerbatimEcho({
      response: args.input.response,
      objectiveTitle: objective.title,
      objectiveCapability: objective.capability ?? '',
      promptText: authority.promptText,
    })
    const labPassed = !args.input.localLabSummary
      || (args.input.localLabSummary.failedCount === 0 && args.input.localLabSummary.passedCount > 0)

    return {
      status: 'ready',
      rubricJson: authority.rubricPin?.rubricJson ?? null,
      rubricDigest: authority.rubricPin?.rubricDigest ?? null,
      objectiveTitle: objective.title,
      objectiveCapability: objective.capability ?? '',
      promptText: authority.promptText,
      expectedSessionRevision: currentSessionRevision,
      expectedAssessmentRevision: currentAssessmentRevision,
      alreadyAssisted: authority.assisted,
      pinnedContentPublicAuthorityOk: authority.pinnedContentPublicAuthorityOk,
      effectiveProvenance: authority.effectiveProvenance,
      isNonAnswer,
      labPassed,
      evidence: authority.evidence,
    }
  },
})

export const internalSubmitAttempt = internalMutation({
  args: {
    ownerUserId: v.id('users'),
    grantId: v.string(),
    lane: m3HarnessLaneValidator,
    input: m3SubmitAttemptInputValidator,
    authoritativeCriterionEvaluation: v.optional(m3AuthoritativeCriterionEvaluationValidator),
  },
  handler: async (ctx, args): Promise<ToolOutcome<'budds_submit_attempt'>> => {
    if (!isLearnM3RemoteMcpEnabled()) {
      return toolError('capability_disabled', 'Remote MCP is disabled', false)
    }

    const owner = await requireVerifiedM3ToolOwner(ctx, args.ownerUserId, args.lane)
    const userId = owner.tokenIdentifier
    const now = Date.now()

    const idem = await checkIdempotencyReceipt(
      ctx,
      owner._id,
      args.grantId,
      'budds_submit_attempt',
      args.input.idempotencyKey,
      args.lane,
      args.input,
    )
    if (idem.status === 'replay') return { ok: true as const, data: idem.data }
    if (idem.status === 'conflict') {
      return toolError(
        'idempotency_key_conflict',
        'idempotencyKey was already used with a different budds_submit_attempt payload',
        false,
      )
    }

    if (args.input.localLabSummary !== undefined && !BUDDS_HARNESS_LANE_DESCRIPTORS[args.lane].supportsLocalLabSummary) {
      return toolError(
        'local_lab_lane_unsupported',
        `Lane ${args.lane} does not accept signed localLabSummary receipts (budds_bridge only)`,
        false,
      )
    }

    const resolved = await resolveOwnedSessionContext(ctx, userId, args.input.studySessionId)
    if (!resolved) {
      return toolError('not_found', 'Study session not found', false)
    }
    const { session, learningVoid, objective } = resolved

    if (isSealedSession(session)) {
      return toolError(
        'sealed_assessment_in_app_required',
        'Sealed delayed retention checks must be submitted inside Budds Web/Mobile',
        false,
      )
    }

    const currentSessionRevision = Math.max(1, session.revision)
    const currentAssessmentRevision = await resolveAssessmentRevision(ctx, userId, session)
    if (
      args.input.expectedSessionRevision !== currentSessionRevision
      || args.input.expectedAssessmentRevision !== currentAssessmentRevision
    ) {
      return toolError(
        'revision_conflict',
        'Session or assessment revision conflict on budds_submit_attempt',
        true,
      )
    }

    // Live canonical source authority verification (forceCanonicalCheck: true via
    // isSourceSnapshotCleanLiveInTx AND verifySessionContentPublicSourcesLive on pinned sessionContent).
    const [authority, scopedMastery, { budget }] = await Promise.all([
      loadSubmitAttemptAuthorityState(
        ctx,
        userId,
        session,
        learningVoid,
        objective,
        args.input.provenanceBasis,
        false,
      ),
      getScopedMasteryRecord(ctx, userId, objective.blueprintRevisionId, objective._id),
      resolveOwnedBudgetBounded(ctx, userId),
    ])

    const {
      pinnedContent,
      pinnedContentPublicAuthorityOk,
      liveCleanT0SnapshotIds,
      effectiveProvenance,
      assisted,
      authoritativeRubric,
      rubricPin,
      promptText,
    } = authority
    const attemptMode: 'independent' | 'guided' = assisted ? 'guided' : 'independent'

    const rubricEvaluation = evaluateAuthoritativeRubricVerdict({
      response: args.input.response,
      parsedRubric: authoritativeRubric,
      pinnedRubricDigest: rubricPin?.rubricDigest ?? null,
      authoritativeCriterionEvaluation: args.authoritativeCriterionEvaluation,
      objectiveTitle: objective.title,
      objectiveCapability: objective.capability ?? '',
      promptText,
    })

    const labPassed = !args.input.localLabSummary
      || (args.input.localLabSummary.failedCount === 0 && args.input.localLabSummary.passedCount > 0)
    const passedCheck = rubricEvaluation.hasAuthoritativeRubric
      && rubricEvaluation.hasVerifiedScorerVerdict
      && !rubricEvaluation.isNonAnswer
      && rubricEvaluation.passed
      && labPassed
    const serverScorePercent = labPassed
      ? rubricEvaluation.serverScorePercent
      : Math.min(rubricEvaluation.serverScorePercent, LEARN_V2_MASTERY_THRESHOLD - 40)
    const allEssentialCriteriaMet = passedCheck && rubricEvaluation.allEssentialCriteriaMet
    const eligibleForT0MasteryCheck = effectiveProvenance === 'T0'
      && pinnedContentPublicAuthorityOk
      && attemptMode === 'independent'
    const awardsMastery = eligibleForT0MasteryCheck && passedCheck
    const satisfiesT0Mastery = awardsMastery
    const hasVerifiedLearnerFailure = !labPassed
      || rubricEvaluation.isNonAnswer
      || (rubricEvaluation.hasVerifiedScorerVerdict && !rubricEvaluation.passed)
    const scorerOrRubricUnavailable = !hasVerifiedLearnerFailure
      && (
        !rubricEvaluation.hasAuthoritativeRubric
        || (!rubricEvaluation.isNonAnswer && labPassed && !rubricEvaluation.hasVerifiedScorerVerdict)
      )

    const existingState: MasteryState = scopedMastery.record?.state ?? 'unseen'
    let nextMasteryState: MasteryState = existingState
    if (awardsMastery) {
      nextMasteryState = existingState === 'retained' ? 'retained' : 'independent'
    }
    else if (eligibleForT0MasteryCheck && hasVerifiedLearnerFailure) {
      nextMasteryState = 'needs_review'
    }
    else if (existingState === 'unseen') {
      nextMasteryState = attemptMode === 'guided' ? 'guided' : 'learning'
    }

    const timezone = session.timezone ?? budget.timezone ?? 'UTC'
    let nextReviewAt: number
    let nextFsrs7ReviewDate: string
    if (
      !awardsMastery
      && !hasVerifiedLearnerFailure
      && scorerOrRubricUnavailable
      && scopedMastery.record?.nextReviewAt !== undefined
    ) {
      nextReviewAt = scopedMastery.record.nextReviewAt
      nextFsrs7ReviewDate = localDateAtInstant(nextReviewAt, timezone)
    }
    else {
      const fsrsGrade: Fsrs7Grade = awardsMastery
        ? FSRS7_GRADES.Good
        : hasVerifiedLearnerFailure
          ? FSRS7_GRADES.Again
          : FSRS7_GRADES.Hard
      const computedReview = await computeFsrs7NextReviewForObjective(
        ctx,
        userId,
        objective._id,
        fsrsGrade,
        now,
        timezone,
      )
      nextReviewAt = computedReview.nextReviewAt
      nextFsrs7ReviewDate = computedReview.nextFsrs7ReviewDate
    }
    const attemptLocalDate = localDateAtInstant(now, timezone)

    const nextSessionRevision = currentSessionRevision + 1

    await stampOwnerMarkersForM3Write(ctx, owner)

    await patchLearnSession(ctx, session, {
      revision: nextSessionRevision,
    })

    const misconceptionTags: string[] = []
    if (!labPassed) {
      misconceptionTags.push('failing_local_lab_checks')
    }
    else if (rubricEvaluation.isNonAnswer) {
      misconceptionTags.push('incomplete_explanation')
    }
    else if (rubricEvaluation.hasVerifiedScorerVerdict && !rubricEvaluation.passed) {
      misconceptionTags.push('missing_essential_concepts')
    }
    else if (eligibleForT0MasteryCheck) {
      if (!rubricEvaluation.hasAuthoritativeRubric) {
        misconceptionTags.push('assessment_rubric_unavailable')
      }
      else if (!rubricEvaluation.hasVerifiedScorerVerdict) {
        misconceptionTags.push('authoritative_scorer_unavailable')
      }
    }
    if (attemptMode === 'guided') {
      misconceptionTags.push('requires_unassisted_check')
    }

    const attemptId = await ctx.db.insert('masteryAttempts', {
      userId,
      blueprintRevisionId: objective.blueprintRevisionId,
      objectiveId: objective._id,
      studySessionId: session._id,
      ...(pinnedContent ? { sessionContentId: pinnedContent._id, contentRevision: pinnedContent.revision } : {}),
      studyPlanRevisionId: session.studyPlanRevisionId,
      kind: 'independent_application',
      attemptedAt: now,
      attemptLocalDate,
      attemptTimezone: timezone,
      idempotencyKey: `m3:${args.grantId}:${args.input.idempotencyKey}`,
      serverScorePercent,
      response: args.input.response,
      ...(rubricEvaluation.criterionResults.length > 0
        ? { criterionResultsJson: JSON.stringify(rubricEvaluation.criterionResults) }
        : {}),
      ...(rubricEvaluation.contractVersion ? { rubricVersion: rubricEvaluation.contractVersion } : {}),
      misconceptionTagsJson: JSON.stringify(misconceptionTags),
      usedHint: assisted,
      usedReveal: session.answerRevealedAt !== undefined,
      confidence: args.input.confidence,
      allEssentialCriteriaMet,
      sourceSnapshotIdsJson: JSON.stringify(pinnedContentPublicAuthorityOk ? liveCleanT0SnapshotIds : []),
      sessionRevision: nextSessionRevision,
      masteryStateBefore: existingState,
      masteryStateAfter: nextMasteryState,
      result: awardsMastery ? 'passed' : 'practice_recorded',
    })

    const nextMasteryRevision = (scopedMastery.record?.recordRevision ?? 0) + 1
    if (scopedMastery.record) {
      const nextStateQualifies = nextMasteryState === 'independent' || nextMasteryState === 'retained'
      const readinessPatch = awardsMastery
        ? {
            readinessAttemptId: attemptId,
            ...(scopedMastery.record.firstIndependentPassAt === undefined
              ? {
                  firstIndependentPassAt: now,
                  firstIndependentLocalDate: attemptLocalDate,
                  firstIndependentTimezone: timezone,
                }
              : {}),
          }
        : (hasVerifiedLearnerFailure && !nextStateQualifies && scopedMastery.record.readinessAttemptId !== undefined)
            ? { readinessAttemptId: undefined }
            : {}

      await ctx.db.patch(scopedMastery.record._id, {
        state: nextMasteryState,
        recordRevision: nextMasteryRevision,
        lastAttemptAt: now,
        lastAttemptId: attemptId,
        ...readinessPatch,
        nextReviewAt,
        updatedAt: now,
      })
    }
    else {
      await ctx.db.insert('masteryRecords', {
        userId,
        blueprintRevisionId: objective.blueprintRevisionId,
        objectiveId: objective._id,
        scopeKey: scopedMastery.scopeKey,
        state: nextMasteryState,
        schedulingPriority: awardsMastery ? 'standard' : hasVerifiedLearnerFailure ? 'remediation' : 'standard',
        recordRevision: 1,
        ...(awardsMastery
          ? {
              firstIndependentPassAt: now,
              firstIndependentLocalDate: attemptLocalDate,
              firstIndependentTimezone: timezone,
              readinessAttemptId: attemptId,
            }
          : {}),
        lastAttemptAt: now,
        lastAttemptId: attemptId,
        nextReviewAt,
        updatedAt: now,
      })
    }

    // Learn Standard #20: strictly generic server-controlled feedback; NEVER echo rubric criteria verbatim.
    const disclosurePermittedFeedback = awardsMastery
      ? 'Independent response verified against accepted T0 source evidence.'
      : !pinnedContentPublicAuthorityOk
          ? 'Session source authority is unavailable or withdrawn. Refresh accepted T0 sources before earning mastery.'
          : effectiveProvenance === 'T2'
              ? 'Exploratory practice recorded (not source-checked). Complete an accepted T0 check to earn mastery.'
              : effectiveProvenance === 'T1'
                  ? 'Secondary-source practice recorded. Complete an accepted T0 check to earn mastery.'
                  : attemptMode === 'guided'
                      ? 'Guided attempt recorded. Try a fresh independent problem without hints to earn mastery.'
                      : !rubricEvaluation.hasAuthoritativeRubric
                          ? 'Attempt recorded. Authoritative assessment criteria are not available for this session yet.'
                          : !labPassed
                              ? 'Attempt recorded. Resolve the failing local lab checks and submit a complete independent explanation.'
                              : !rubricEvaluation.isNonAnswer && !rubricEvaluation.hasVerifiedScorerVerdict
                                  ? 'Attempt recorded. Authoritative mastery verification is temporarily unavailable; retry when verification is ready.'
                                  : 'Attempt recorded. Review the core concept steps and provide a complete independent explanation.'

    const output: BuddsHarnessMcpToolOutputMap['budds_submit_attempt'] = {
      contractVersion: BUDDS_HARNESS_MCP_CONTRACT_VERSION,
      lane: args.lane,
      studySessionId: encodeM3ExternalId(String(session._id)),
      submissionId: encodeM3ExternalId(String(attemptId)),
      sessionRevision: nextSessionRevision,
      attemptMode,
      provenanceTier: effectiveProvenance,
      awardsMastery,
      satisfiesT0Mastery,
      disclosurePermittedFeedback,
      updatedMasteryRung: mapMasteryStateToRung(nextMasteryState),
      misconceptionTags,
      nextFsrs7ReviewDate,
      idempotentReplay: false,
    }

    await persistIdempotencyReceipt(
      ctx,
      owner._id,
      args.grantId,
      'budds_submit_attempt',
      args.input.idempotencyKey,
      idem.requestDigest,
      output,
      now,
    )

    return { ok: true as const, data: output }
  },
})

// ============================================================================
// Tool 5: `budds_log_misconception`
// ============================================================================

export const internalLogMisconception = internalMutation({
  args: {
    ownerUserId: v.id('users'),
    grantId: v.string(),
    lane: m3HarnessLaneValidator,
    input: v.object({
      idempotencyKey: v.string(),
      studySessionId: v.string(),
      conceptId: v.string(),
      pattern: v.string(),
      triggerContext: v.string(),
    }),
  },
  handler: async (ctx, args): Promise<ToolOutcome<'budds_log_misconception'>> => {
    if (!isLearnM3RemoteMcpEnabled()) {
      return toolError('capability_disabled', 'Remote MCP is disabled', false)
    }

    const owner = await requireVerifiedM3ToolOwner(ctx, args.ownerUserId, args.lane)
    const userId = owner.tokenIdentifier
    const now = Date.now()

    const idem = await checkIdempotencyReceipt(
      ctx,
      owner._id,
      args.grantId,
      'budds_log_misconception',
      args.input.idempotencyKey,
      args.lane,
      args.input,
    )
    if (idem.status === 'replay') return { ok: true as const, data: idem.data }
    if (idem.status === 'conflict') {
      return toolError(
        'idempotency_key_conflict',
        'idempotencyKey was already used with a different budds_log_misconception payload',
        false,
      )
    }

    const resolved = await resolveOwnedSessionContext(ctx, userId, args.input.studySessionId)
    if (!resolved) {
      return toolError('not_found', 'Study session not found', false)
    }
    const { learningVoid, objective } = resolved

    const rawTag = args.input.pattern
      .normalize('NFKC')
      .replace(SAFE_MISCONCEPTION_TAG_STRIP_RE, ' ')
      .replace(/\s+/gu, ' ')
      .trim()
      .slice(0, 100)
    const safeTag = rawTag.length > 0 ? rawTag : 'misconception_observation'
    const conceptKey = args.input.conceptId.trim().slice(0, 128)
    const resolutionKey = buildMisconceptionResolutionKey(safeTag, String(objective._id), conceptKey)
    const learnerNote = sanitizeSafeText(args.input.triggerContext, 'Observed during tutoring', 1_000)

    const existingRows = await ctx.db
      .query('learnMisconceptionResolutions')
      .withIndex('by_userId_and_resolutionKey', q =>
        q.eq('userId', userId).eq('resolutionKey', resolutionKey))
      .take(2)
    if (existingRows.length > 1) {
      throw new M3HarnessAuthorityError(
        'duplicate_authority_record',
        'Duplicate misconception resolution records detected',
      )
    }

    // Advisory Layer 2 ONLY — NEVER mutates masteryRecords or knowledge authority.
    await stampOwnerMarkersForM3Write(ctx, owner)
    await markOwnerHasM2DailyLoopRecords(ctx, userId)

    let savedId: Id<'learnMisconceptionResolutions'>
    const existing = existingRows[0]
    if (existing) {
      await ctx.db.patch(existing._id, {
        tag: safeTag,
        learningVoidId: learningVoid._id,
        conceptKey,
        status: 'active',
        resolvedAt: undefined,
        learnerNote,
        revision: existing.revision + 1,
        updatedAt: now,
      })
      savedId = existing._id
    }
    else {
      savedId = await ctx.db.insert('learnMisconceptionResolutions', {
        storageVersion: LEARN_M2_DAILY_LOOP_STORAGE_VERSION,
        userId,
        tag: safeTag,
        objectiveId: objective._id,
        learningVoidId: learningVoid._id,
        conceptKey,
        resolutionKey,
        status: 'active',
        learnerNote,
        revision: 1,
        createdAt: now,
        updatedAt: now,
      })
    }

    const output: BuddsHarnessMcpToolOutputMap['budds_log_misconception'] = {
      contractVersion: BUDDS_HARNESS_MCP_CONTRACT_VERSION,
      lane: args.lane,
      observationId: encodeM3ExternalId(String(savedId)),
      conceptId: args.input.conceptId,
      layer: 'support_advisory',
      awardsMastery: false,
      mutatesKnowledgeLayer: false,
      idempotentReplay: false,
    }

    await persistIdempotencyReceipt(
      ctx,
      owner._id,
      args.grantId,
      'budds_log_misconception',
      args.input.idempotencyKey,
      idem.requestDigest,
      output,
      now,
    )

    return { ok: true as const, data: output }
  },
})

// ============================================================================
// Tool 6: `budds_save_session_draft`
// ============================================================================

export const internalSaveSessionDraft = internalMutation({
  args: {
    ownerUserId: v.id('users'),
    grantId: v.string(),
    lane: m3HarnessLaneValidator,
    input: v.object({
      idempotencyKey: v.string(),
      studySessionId: v.string(),
      expectedSessionRevision: v.number(),
      phase: m3SessionPhaseValidator,
      draftText: v.string(),
      activeStudySeconds: v.number(),
    }),
  },
  handler: async (ctx, args): Promise<ToolOutcome<'budds_save_session_draft'>> => {
    if (!isLearnM3RemoteMcpEnabled()) {
      return toolError('capability_disabled', 'Remote MCP is disabled', false)
    }

    const owner = await requireVerifiedM3ToolOwner(ctx, args.ownerUserId, args.lane)
    const userId = owner.tokenIdentifier
    const now = Date.now()

    const idem = await checkIdempotencyReceipt(
      ctx,
      owner._id,
      args.grantId,
      'budds_save_session_draft',
      args.input.idempotencyKey,
      args.lane,
      args.input,
    )
    if (idem.status === 'replay') return { ok: true as const, data: idem.data }
    if (idem.status === 'conflict') {
      return toolError(
        'idempotency_key_conflict',
        'idempotencyKey was already used with a different budds_save_session_draft payload',
        false,
      )
    }

    const resolved = await resolveOwnedSessionContext(ctx, userId, args.input.studySessionId)
    if (!resolved) {
      return toolError('not_found', 'Study session not found', false)
    }
    const { session, learningVoid } = resolved

    if (isSealedSession(session)) {
      return toolError(
        'sealed_assessment_in_app_required',
        'External session draft writes are refused during a sealed in-app delayed retention check',
        false,
      )
    }

    const currentRevision = Math.max(1, session.revision)
    if (args.input.expectedSessionRevision !== currentRevision) {
      return toolError(
        'revision_conflict',
        `Expected sessionRevision ${currentRevision}, received ${args.input.expectedSessionRevision}`,
        true,
      )
    }

    const existing = await readWorkingStateUnique(ctx, userId, session._id)
    const nextSessionRevision = currentRevision + 1
    const effectiveSeconds = Math.min(
      M3_HARNESS_LIMITS.maxActiveStudySeconds,
      Math.max(0, Math.floor(existing?.activeStudySeconds ?? 0), Math.floor(args.input.activeStudySeconds)),
    )
    const resumePhase = args.input.phase === 'paused_partial'
      ? (existing?.resumePhase ?? (existing?.phase === 'paused_partial' ? 'orient' : existing?.phase ?? 'orient'))
      : args.input.phase

    await stampOwnerMarkersForM3Write(ctx, owner)
    await markOwnerHasM2DailyLoopRecords(ctx, userId)

    await patchLearnSession(ctx, session, {
      revision: nextSessionRevision,
    })

    if (existing) {
      await ctx.db.patch(existing._id, {
        phase: args.input.phase,
        resumePhase,
        draftText: args.input.draftText,
        draftRevision: existing.draftRevision + 1,
        activeStudySeconds: effectiveSeconds,
        activeStudyMinutes: Math.floor(effectiveSeconds / 60),
        timerState: args.input.phase === 'paused_partial' ? 'paused' : 'running',
        lastSavedAt: now,
        ...(args.input.phase === 'paused_partial' ? { endedPartiallyAt: existing.endedPartiallyAt ?? now } : {}),
        updatedAt: now,
      })
    }
    else {
      await ctx.db.insert('learnSessionWorkingState', {
        storageVersion: LEARN_M2_DAILY_LOOP_STORAGE_VERSION,
        userId,
        studySessionId: session._id,
        learningVoidId: learningVoid._id,
        phase: args.input.phase,
        resumePhase,
        draftText: args.input.draftText,
        draftRevision: 1,
        activeStudySeconds: effectiveSeconds,
        activeStudyMinutes: Math.floor(effectiveSeconds / 60),
        hintTierUsed: 0,
        assistedHelpUsed: false,
        timerState: args.input.phase === 'paused_partial' ? 'paused' : 'running',
        lastSavedAt: now,
        ...(args.input.phase === 'paused_partial' ? { endedPartiallyAt: now } : {}),
        createdAt: now,
        updatedAt: now,
      })
    }

    const output: BuddsHarnessMcpToolOutputMap['budds_save_session_draft'] = {
      contractVersion: BUDDS_HARNESS_MCP_CONTRACT_VERSION,
      lane: args.lane,
      studySessionId: encodeM3ExternalId(String(session._id)),
      sessionRevision: nextSessionRevision,
      phase: args.input.phase,
      activeStudySeconds: effectiveSeconds,
      handoffReady: true,
      savedAt: now,
      idempotentReplay: false,
    }

    await persistIdempotencyReceipt(
      ctx,
      owner._id,
      args.grantId,
      'budds_save_session_draft',
      args.input.idempotencyKey,
      idem.requestDigest,
      output,
      now,
    )

    return { ok: true as const, data: output }
  },
})

// ============================================================================
// Tool 7: `budds_manage_subject`
// ============================================================================

function resolveTargetSubjectLifecycle(
  action: M3HarnessSubjectAction,
  currentLifecycle: M3HarnessSubjectLifecycle,
): M3HarnessSubjectLifecycle {
  switch (action) {
    case 'enroll_proposal':
    case 'resume':
      return 'active'
    case 'pause':
      return 'paused'
    case 'maintenance':
      return 'maintenance'
    case 'archive':
      return 'archived'
    case 'set_priority':
      return currentLifecycle
  }
}

export const internalManageSubject = internalMutation({
  args: {
    ownerUserId: v.id('users'),
    grantId: v.string(),
    lane: m3HarnessLaneValidator,
    input: v.object({
      idempotencyKey: v.string(),
      stage: v.union(v.literal('propose'), v.literal('confirm')),
      action: m3SubjectActionValidator,
      learningVoidId: v.optional(v.string()),
      subjectTitle: v.optional(v.string()),
      priority: v.optional(m3SubjectPriorityValidator),
      targetWeeklyMinutes: v.optional(v.number()),
      confirmationToken: v.optional(v.string()),
    }),
  },
  handler: async (ctx, args): Promise<ToolOutcome<'budds_manage_subject'>> => {
    if (!isLearnM3RemoteMcpEnabled()) {
      return toolError('capability_disabled', 'Remote MCP is disabled', false)
    }

    const owner = await requireVerifiedM3ToolOwner(ctx, args.ownerUserId, args.lane)
    const userId = owner.tokenIdentifier
    const now = Date.now()

    const idem = await checkIdempotencyReceipt(
      ctx,
      owner._id,
      args.grantId,
      'budds_manage_subject',
      args.input.idempotencyKey,
      args.lane,
      args.input,
    )
    if (idem.status === 'replay') return { ok: true as const, data: idem.data }
    if (idem.status === 'conflict') {
      return toolError(
        'idempotency_key_conflict',
        'idempotencyKey was already used with a different budds_manage_subject payload',
        false,
      )
    }

    const [{ budget }, { subjects, voidById, profileByVoidId }] = await Promise.all([
      resolveOwnedBudgetBounded(ctx, userId),
      loadOwnedPortfolioBounded(ctx, userId),
    ])

    let existingVoid: Doc<'learningVoids'> | null = null
    if (args.input.action !== 'enroll_proposal') {
      if (!args.input.learningVoidId) {
        return toolError('invalid_input', `learningVoidId is required for ${args.input.action}`, false)
      }
      const voidId = normalizeExternalTableId(ctx, 'learningVoids', args.input.learningVoidId)
      const found = voidId ? voidById.get(voidId) ?? null : null
      if (!found) {
        return toolError('not_found', 'Subject not found', false)
      }
      existingVoid = found
    }

    const canonicalProposalPayload = {
      action: args.input.action,
      learningVoidId: existingVoid ? String(existingVoid._id) : null,
      subjectTitle: args.input.subjectTitle ?? null,
      priority: args.input.priority ?? null,
      targetWeeklyMinutes: args.input.targetWeeklyMinutes ?? null,
    }
    const canonicalPayloadDigest = await sha256Hex(canonicalStableStringify(canonicalProposalPayload))

    if (args.input.stage === 'propose') {
      const existingProfile = existingVoid ? profileByVoidId.get(existingVoid._id) : undefined
      const currentLifecycle: M3HarnessSubjectLifecycle = existingVoid
        ? (existingProfile?.lifecycle ?? defaultLifecycleFromVoidStatus(existingVoid.status))
        : 'active'
      const candidateLifecycle = resolveTargetSubjectLifecycle(args.input.action, currentLifecycle)
      if (
        isLearnM3BillingEnabled()
        && (args.input.action === 'enroll_proposal' || (args.input.action === 'resume' && currentLifecycle !== 'active'))
      ) {
        const quotaCheck = await evaluateAuthoritativeSubjectEnrollmentInTx(ctx, userId, {
          owner,
          excludingLearningVoidId: existingVoid?._id,
          creatingNewSubject: args.input.action === 'enroll_proposal',
          nowMs: now,
        })
        if (quotaCheck.enforced && !quotaCheck.allowed) {
          const isPortfolioCeiling = quotaCheck.decision.reason === 'portfolio_subject_ceiling_reached'
          const limit = isPortfolioCeiling
            ? quotaCheck.decision.effectivePortfolioSubjectCeiling
            : (quotaCheck.decision.tierSubjectLimit ?? quotaCheck.decision.effectivePortfolioSubjectCeiling)
          const observedCount = isPortfolioCeiling
            ? (quotaCheck.decision.currentTotalSubjects ?? quotaCheck.decision.currentActiveSubjects)
            : quotaCheck.decision.currentActiveSubjects
          return toolError(
            'subject_quota_exceeded',
            `Active subject limit (${observedCount}/${limit}) reached for ${quotaCheck.decision.effectiveTier} tier (${quotaCheck.decision.reason})`,
            false,
          )
        }
      }
      const candidatePriority: M3HarnessSubjectPriority = args.input.priority ?? existingProfile?.priority ?? 'medium'
      const requestedWeeklyMinutes = args.input.targetWeeklyMinutes
        ?? existingProfile?.targetWeeklyMinutes
        ?? (candidateLifecycle === 'maintenance' ? M2_DEFAULT_MAINTENANCE_WEEKLY_MINUTES : M2_DEFAULT_ACTIVE_WEEKLY_MINUTES)

      const feasibility = evaluateSubjectFeasibility({
        budget,
        existingSubjects: subjects,
        candidate: {
          ...(existingVoid ? { learningVoidId: String(existingVoid._id) } : {}),
          title: args.input.subjectTitle ?? existingVoid?.title ?? 'New Subject',
          lifecycle: candidateLifecycle,
          priority: candidatePriority,
          requestedWeeklyMinutes,
        },
      })

      const ownerApprovals = await readBoundedRows(
        takeCount => ctx.db
          .query('learnM3HarnessApprovals')
          .withIndex('by_user', q => q.eq('userId', owner._id))
          .take(takeCount),
        M3_MCP_TOOL_BOUNDED_LIMITS.maxOwnerApprovals,
        'learnM3HarnessApprovals',
      )
      // Reflow previewRevision counters are persisted monotonically on learnM3OAuthGrants, so
      // all expired/consumed/revoked approval rows can be pruned cleanly without resetting counters.
      let remainingApprovals = ownerApprovals.length
      for (const row of ownerApprovals) {
        if (row.expiresAt <= now || row.status === 'consumed' || row.status === 'expired' || row.status === 'revoked') {
          await ctx.db.delete(row._id)
          remainingApprovals -= 1
        }
      }
      if (remainingApprovals >= M3_MCP_TOOL_BOUNDED_LIMITS.maxOwnerApprovals) {
        throw new M3HarnessAuthorityError(
          'bounded_query_overflow',
          `bounded_query_overflow: learnM3HarnessApprovals reached limit ${M3_MCP_TOOL_BOUNDED_LIMITS.maxOwnerApprovals}`,
        )
      }

      const confirmationToken = generateConfirmationToken()
      const approvalDigest = await sha256Hex(`m3-subject-confirm.v1:${confirmationToken}`)
      const expiresAt = now + SUBJECT_CONFIRMATION_TTL_MS

      await stampOwnerMarkersForM3Write(ctx, owner)

      await ctx.db.insert('learnM3HarnessApprovals', {
        userId: owner._id,
        grantId: args.grantId,
        kind: 'subject_confirmation',
        approvalDigest,
        lane: args.lane,
        action: args.input.action,
        canonicalPayloadDigest,
        status: 'pending',
        expiresAt,
        createdAt: now,
      })

      const impactedSubjectIds = subjects
        .slice(0, M3_HARNESS_LIMITS.maxActiveSubjects)
        .map(s => encodeM3ExternalId(s.learningVoidId))

      const isFeasible = feasibility.status === 'fits_within_budget'
      const output: BuddsHarnessMcpToolOutputMap['budds_manage_subject'] = {
        contractVersion: BUDDS_HARNESS_MCP_CONTRACT_VERSION,
        lane: args.lane,
        stage: 'propose',
        action: args.input.action,
        mutated: false,
        feasibilityPreview: {
          feasible: isFeasible,
          projectedWeeklyMinutes: Math.min(2_400, Math.max(0, Math.round(feasibility.totalRequestedMinutes))),
          availableWeeklyBudgetMinutes: Math.min(2_400, Math.max(0, Math.round(feasibility.effectiveWeeklyBudgetMinutes))),
          impactedSubjectIds,
          summary: sanitizeSafeText(
            isFeasible
              ? `Proposed ${args.input.action} stays within your ${feasibility.effectiveWeeklyBudgetMinutes}-minute weekly availability budget.`
              : `Proposed ${args.input.action} exceeds your weekly budget by ${feasibility.deficitMinutes} minutes.`,
            'Feasibility preview computed.',
            1_000,
          ),
        },
        confirmationToken,
        expiresAt,
        idempotentReplay: false,
      }

      await persistIdempotencyReceipt(
        ctx,
        owner._id,
        args.grantId,
        'budds_manage_subject',
        args.input.idempotencyKey,
        idem.requestDigest,
        output,
        now,
      )

      return { ok: true as const, data: output }
    }

    // stage === 'confirm'
    const rawToken = args.input.confirmationToken
    if (!rawToken || rawToken.trim().length === 0) {
      return toolError(
        'confirmation_token_required',
        'confirmationToken is required to confirm subject changes',
        false,
      )
    }

    const approvalDigest = await sha256Hex(`m3-subject-confirm.v1:${rawToken}`)
    const approvalRows = await ctx.db
      .query('learnM3HarnessApprovals')
      .withIndex('by_approval_digest', q => q.eq('approvalDigest', approvalDigest))
      .take(2)
    if (approvalRows.length !== 1) {
      return toolError(
        'confirmation_token_invalid',
        'confirmationToken is unknown or already consumed',
        false,
      )
    }

    const approval = approvalRows[0]!
    if (
      approval.userId !== owner._id
      || approval.grantId !== args.grantId
      || approval.kind !== 'subject_confirmation'
      || approval.lane !== args.lane
      || (approval.status !== 'pending' && approval.status !== 'learner_approved')
    ) {
      return toolError(
        'confirmation_token_invalid',
        'confirmationToken is unknown or already consumed',
        false,
      )
    }

    if (now > approval.expiresAt) {
      return toolError(
        'confirmation_token_expired',
        'confirmationToken has expired; run stage "propose" again',
        false,
      )
    }

    if (approval.action !== args.input.action || approval.canonicalPayloadDigest !== canonicalPayloadDigest) {
      return toolError(
        'confirmation_token_invalid',
        'confirmationToken does not match the proposed action, subject, or parameters',
        false,
      )
    }

    if (isLearnM3BillingEnabled()) {
      const existingConfirmProfile = existingVoid ? profileByVoidId.get(existingVoid._id) : undefined
      const currentConfirmLifecycle: M3HarnessSubjectLifecycle = existingVoid
        ? (existingConfirmProfile?.lifecycle ?? defaultLifecycleFromVoidStatus(existingVoid.status))
        : 'active'
      const requiresActiveSubjectSlot = args.input.action === 'enroll_proposal'
        || (args.input.action === 'resume' && currentConfirmLifecycle !== 'active')
      if (requiresActiveSubjectSlot) {
        const quotaCheck = await evaluateAuthoritativeSubjectEnrollmentInTx(ctx, userId, {
          owner,
          excludingLearningVoidId: existingVoid?._id,
          creatingNewSubject: args.input.action === 'enroll_proposal',
          nowMs: now,
        })
        if (quotaCheck.enforced && !quotaCheck.allowed) {
          const isPortfolioCeiling = quotaCheck.decision.reason === 'portfolio_subject_ceiling_reached'
          const limit = isPortfolioCeiling
            ? quotaCheck.decision.effectivePortfolioSubjectCeiling
            : (quotaCheck.decision.tierSubjectLimit ?? quotaCheck.decision.effectivePortfolioSubjectCeiling)
          const observedCount = isPortfolioCeiling
            ? (quotaCheck.decision.currentTotalSubjects ?? quotaCheck.decision.currentActiveSubjects)
            : quotaCheck.decision.currentActiveSubjects
          return toolError(
            'subject_quota_exceeded',
            `Active subject limit (${observedCount}/${limit}) reached for ${quotaCheck.decision.effectiveTier} tier (${quotaCheck.decision.reason})`,
            false,
          )
        }
      }
    }

    await stampOwnerMarkersForM3Write(ctx, owner)
    await markOwnerHasM2DailyLoopRecords(ctx, userId)

    await ctx.db.patch(approval._id, {
      status: 'consumed',
      consumedAt: now,
    })

    let targetVoidId: Id<'learningVoids'>
    let resultingLifecycle: M3HarnessSubjectLifecycle
    let resultingPriority: M3HarnessSubjectPriority

    if (args.input.action === 'enroll_proposal') {
      if (voidById.size >= M3_MCP_TOOL_BOUNDED_LIMITS.maxOwnerVoids) {
        return toolError(
          'invalid_input',
          `Active subject limit (${M3_MCP_TOOL_BOUNDED_LIMITS.maxOwnerVoids}) reached`,
          false,
        )
      }
      const ownedFolders = await readBoundedRows(
        takeCount => ctx.db
          .query('folders')
          .withIndex('by_userId', q => q.eq('userId', userId))
          .take(takeCount),
        64,
        'folders',
      )
      const existingFolder = ownedFolders.find(f => f.pilotSpaceId === undefined)
      const folderId = existingFolder
        ? existingFolder._id
        : await ctx.db.insert('folders', {
            userId,
            name: sanitizeSafeText(args.input.subjectTitle, 'Learning Subject', 120),
            documentCount: 0,
            updatedAt: now,
          })

      targetVoidId = await ctx.db.insert('learningVoids', {
        userId,
        folderId,
        title: sanitizeSafeText(args.input.subjectTitle, 'New Subject', 160),
        status: 'active',
        revision: 1,
        createdAt: now,
        updatedAt: now,
      })

      resultingLifecycle = 'active'
      resultingPriority = args.input.priority ?? 'medium'

      await ctx.db.insert('learnSubjectPortfolioProfiles', {
        storageVersion: LEARN_M2_DAILY_LOOP_STORAGE_VERSION,
        userId,
        learningVoidId: targetVoidId,
        lifecycle: resultingLifecycle,
        priority: resultingPriority,
        ...(args.input.targetWeeklyMinutes !== undefined ? { targetWeeklyMinutes: args.input.targetWeeklyMinutes } : {}),
        revision: 1,
        createdAt: now,
        updatedAt: now,
      })
    }
    else {
      const voidRow = existingVoid!
      targetVoidId = voidRow._id
      const existingProfile = profileByVoidId.get(voidRow._id)
      const currentLifecycle: M3HarnessSubjectLifecycle = existingProfile?.lifecycle ?? defaultLifecycleFromVoidStatus(voidRow.status)
      resultingLifecycle = resolveTargetSubjectLifecycle(args.input.action, currentLifecycle)
      resultingPriority = args.input.priority ?? existingProfile?.priority ?? 'medium'

      const nextVoidStatus = args.input.action === 'pause'
        ? 'paused'
        : args.input.action === 'archive'
          ? 'archived'
          : args.input.action === 'resume'
            ? 'active'
            : voidRow.status

      if (nextVoidStatus !== voidRow.status) {
        await ctx.db.patch(voidRow._id, {
          status: nextVoidStatus,
          revision: voidRow.revision + 1,
          updatedAt: now,
        })
      }

      if (existingProfile) {
        await ctx.db.patch(existingProfile._id, {
          lifecycle: resultingLifecycle,
          priority: resultingPriority,
          ...(args.input.targetWeeklyMinutes !== undefined ? { targetWeeklyMinutes: args.input.targetWeeklyMinutes } : {}),
          revision: existingProfile.revision + 1,
          updatedAt: now,
        })
      }
      else {
        await ctx.db.insert('learnSubjectPortfolioProfiles', {
          storageVersion: LEARN_M2_DAILY_LOOP_STORAGE_VERSION,
          userId,
          learningVoidId: voidRow._id,
          lifecycle: resultingLifecycle,
          priority: resultingPriority,
          ...(args.input.targetWeeklyMinutes !== undefined ? { targetWeeklyMinutes: args.input.targetWeeklyMinutes } : {}),
          revision: 1,
          createdAt: now,
          updatedAt: now,
        })
      }
    }

    const output: BuddsHarnessMcpToolOutputMap['budds_manage_subject'] = {
      contractVersion: BUDDS_HARNESS_MCP_CONTRACT_VERSION,
      lane: args.lane,
      stage: 'confirm',
      action: args.input.action,
      mutated: true,
      learningVoidId: encodeM3ExternalId(String(targetVoidId)),
      resultingLifecycle,
      resultingPriority,
      confirmedAt: now,
      idempotentReplay: false,
    }

    await persistIdempotencyReceipt(
      ctx,
      owner._id,
      args.grantId,
      'budds_manage_subject',
      args.input.idempotencyKey,
      idem.requestDigest,
      output,
      now,
    )

    return { ok: true as const, data: output }
  },
})

// ============================================================================
// Tool 8: `budds_reflow_week`
// ============================================================================

interface ComputedReflowPlan {
  readonly weekStartLocalDate: string
  readonly changes: Extract<BuddsHarnessMcpToolOutputMap['budds_reflow_week'], { mode: 'preview' }>['changes']
  readonly patches: Array<{
    readonly session: Doc<'studySessions'>
    readonly newStartAt: number
    readonly newEndAt: number
    readonly offsetMinutes: number
  }>
  readonly digest: string
}

async function computeDeterministicReflowPlan(
  ctx: QueryCtx | MutationCtx,
  userId: string,
  budget: M2WeeklyAvailabilityBudget,
  subjects: readonly M2PortfolioSubjectInput[],
  voidById: ReadonlyMap<Id<'learningVoids'>, Doc<'learningVoids'>>,
  requestedWeekStartLocalDate: string | undefined,
  now: number,
): Promise<ComputedReflowPlan> {
  const validatedBudget = validateWeeklyAvailabilityBudget(budget)
  const resolvedWeekStart = requestedWeekStartLocalDate
    ?? weekStartLocalDate(localDateAtInstant(now, validatedBudget.timezone))

  const weekStartCal = parseLocalDate(resolvedWeekStart, 'weekStartLocalDate')
  const weekEndCal = weekStartCal.add({ days: 7 })
  const weekStartMs = resolveLocalInstant(weekStartCal, { hour: 0, minute: 0 }, validatedBudget.timezone).instantMs
  const weekEndMs = resolveLocalInstant(weekEndCal, { hour: 0, minute: 0 }, validatedBudget.timezone).instantMs
  const reflowStartCal = parseLocalDate(localDateAtInstant(now, validatedBudget.timezone), 'nowLocalDate')
  const reflowEndCal = reflowStartCal.add({ days: 6 })
  const reflowRangeStartMs = resolveLocalInstant(
    parseLocalDate(weekStartLocalDate(reflowStartCal.toString()), 'reflowWeekStart'),
    { hour: 0, minute: 0 },
    validatedBudget.timezone,
  ).instantMs
  const reflowRangeEndMs = resolveLocalInstant(
    parseLocalDate(weekStartLocalDate(reflowEndCal.toString()), 'reflowWeekEnd').add({ days: 7 }),
    { hour: 0, minute: 0 },
    validatedBudget.timezone,
  ).instantMs
  const scanStartMs = Math.min(weekStartMs, reflowRangeStartMs)
  const scanEndMs = Math.max(weekEndMs, reflowRangeEndMs)

  const ownedSessions = await loadOwnedSessionsByStatusesBounded(
    ctx,
    userId,
    voidById,
    [
      { status: 'missed' },
      { status: 'needs_reschedule' },
      { status: 'planned', maxStartAt: scanEndMs, maxExclusive: true },
      { status: 'ready', maxStartAt: scanEndMs, maxExclusive: true },
      { status: 'in_progress', maxStartAt: scanEndMs, maxExclusive: true },
      {
        status: 'completed',
        minStartAt: scanStartMs - MAX_SESSION_DURATION_PADDING_MS,
        maxStartAt: scanEndMs,
        maxExclusive: true,
      },
    ],
  )

  const priorityByVoid = new Map<string, M2SubjectPriority>(subjects.map(s => [s.learningVoidId, s.priority]))
  const lifecycleByVoid = new Map<string, M2SubjectLifecycle>(subjects.map(s => [s.learningVoidId, s.lifecycle]))

  const missedInputs: M2ReflowMissedSessionInput[] = []
  const missedSessionById = new Map<string, Doc<'studySessions'>>()
  const occupiedIntervals: M2ExistingSessionInterval[] = []
  const preservedRetentionChanges: Extract<BuddsHarnessMcpToolOutputMap['budds_reflow_week'], { mode: 'preview' }>['changes'] = []
  const stateFingerprintItems: Array<{ id: string, rev: number, start: number, status: string }> = []

  for (const entry of ownedSessions) {
    const s = entry.session
    stateFingerprintItems.push({
      id: String(s._id),
      rev: s.revision,
      start: s.scheduledStartAt,
      status: s.status,
    })

    const durationMinutes = sessionDurationMinutes(s)
    const endAt = s.scheduledEndAt !== undefined && s.scheduledEndAt > s.scheduledStartAt
      ? s.scheduledEndAt
      : s.scheduledStartAt + durationMinutes * MINUTE_MS
    const interval: M2ExistingSessionInterval = {
      studySessionId: String(s._id),
      learningVoidId: String(entry.learningVoidId),
      subjectTitle: entry.subjectTitle,
      status: s.status,
      startAt: s.scheduledStartAt,
      endAt,
      placementKind: s.placementKind,
      primaryObjectiveId: String(s.primaryObjectiveId),
      isRetentionCritical: isSealedSession(s) || s.placementKind === 'review',
    }

    if (!entry.isCurrentPlan) {
      if (s.status === 'completed' && s.scheduledStartAt >= scanStartMs - MAX_SESSION_DURATION_PADDING_MS && s.scheduledStartAt < scanEndMs) {
        occupiedIntervals.push(interval)
      }
      continue
    }

    const subjectLifecycle = lifecycleByVoid.get(String(entry.learningVoidId))
    const isSubjectActive = (subjectLifecycle === 'active' || subjectLifecycle === 'maintenance')
      && isSchedulableVoidStatus(entry.voidStatus)
    const sealed = isSealedSession(s)

    if (sealed && (s.status === 'planned' || s.status === 'ready' || s.status === 'in_progress')) {
      occupiedIntervals.push(interval)
      if (s.scheduledStartAt >= weekStartMs && s.scheduledStartAt < weekEndMs) {
        const localDay = localDateAtInstant(s.scheduledStartAt, validatedBudget.timezone)
        preservedRetentionChanges.push({
          studySessionId: encodeM3ExternalId(String(s._id)),
          learningVoidId: encodeM3ExternalId(String(entry.learningVoidId)),
          fromLocalDate: localDay,
          toLocalDate: localDay,
          durationMinutes: Math.min(120, Math.max(15, durationMinutes)),
          changeKind: 'preserved_retention',
        })
      }
      continue
    }

    const isOverdueUnstarted = (s.status === 'planned' || s.status === 'ready') && endAt <= now
    const isReflowCandidate = !sealed && (s.status === 'missed' || s.status === 'needs_reschedule' || isOverdueUnstarted)

    if (isReflowCandidate) {
      if (!isSubjectActive) continue
      missedInputs.push({
        studySessionId: String(s._id),
        learningVoidId: String(entry.learningVoidId),
        subjectTitle: entry.subjectTitle,
        originalStartAt: s.scheduledStartAt,
        durationMinutes,
        placementKind: s.placementKind,
        isRetentionCritical: interval.isRetentionCritical,
      })
      missedSessionById.set(String(s._id), s)
    }
    else if (s.status === 'completed' || isSubjectActive) {
      occupiedIntervals.push(interval)
    }
  }

  const reflow = computeGuiltFreeMissedSessionReflow({
    nowUtcMs: now,
    horizonDays: 7,
    budget: validatedBudget,
    missedSessions: missedInputs,
    occupiedSessions: occupiedIntervals,
    subjectPriorities: priorityByVoid,
    inventoryTruncated: false,
  })

  // Pair every moved change 1-to-1 with its session patch BEFORE deterministic sorting and capping
  // so `accept` NEVER mutates any session omitted from `preview.changes` (bounds parity).
  const movedEntries: Array<{
    readonly change: Extract<BuddsHarnessMcpToolOutputMap['budds_reflow_week'], { mode: 'preview' }>['changes'][number]
    readonly patch: ComputedReflowPlan['patches'][number]
  }> = []

  for (const item of reflow.reflowedSessions) {
    const session = missedSessionById.get(item.studySessionId)
    if (!session) continue
    const fromLocalDate = localDateAtInstant(session.scheduledStartAt, validatedBudget.timezone)
    const toLocalDate = localDateAtInstant(item.newStartAt, validatedBudget.timezone)
    const clampedDuration = Math.min(120, Math.max(15, item.durationMinutes))
    movedEntries.push({
      change: {
        studySessionId: encodeM3ExternalId(String(session._id)),
        learningVoidId: encodeM3ExternalId(item.learningVoidId),
        fromLocalDate,
        toLocalDate,
        durationMinutes: clampedDuration,
        changeKind: 'moved',
      },
      patch: {
        session,
        newStartAt: item.newStartAt,
        newEndAt: item.newEndAt,
        offsetMinutes: item.offsetMinutes,
      },
    })
  }

  movedEntries.sort((a, b) => a.change.studySessionId.localeCompare(b.change.studySessionId))
  const boundedMovedEntries = movedEntries.slice(0, M3_HARNESS_LIMITS.maxReflowChanges)

  const boundedChanges: Extract<BuddsHarnessMcpToolOutputMap['budds_reflow_week'], { mode: 'preview' }>['changes'] =
    boundedMovedEntries.map(entry => entry.change)
  const boundedPatches: ComputedReflowPlan['patches'] = boundedMovedEntries.map(entry => entry.patch)

  const sortedPreserved = [...preservedRetentionChanges].sort((a, b) =>
    a.studySessionId.localeCompare(b.studySessionId),
  )
  for (const preserved of sortedPreserved) {
    if (boundedChanges.length >= M3_HARNESS_LIMITS.maxReflowChanges) break
    boundedChanges.push(preserved)
  }

  boundedChanges.sort((a, b) => a.studySessionId.localeCompare(b.studySessionId))
  stateFingerprintItems.sort((a, b) => a.id.localeCompare(b.id))

  // Bind `accept` strictly to the exact reviewed plan: week, timezone, session state fingerprints,
  // preview changes, AND exact scheduled patch intervals (newStartAt/newEndAt/offsetMinutes).
  const patchIntervals = boundedPatches.map(p => ({
    id: String(p.session._id),
    rev: p.session.revision,
    newStartAt: p.newStartAt,
    newEndAt: p.newEndAt,
    offsetMinutes: p.offsetMinutes,
  }))
  const digest = await sha256Hex(
    canonicalStableStringify({
      weekStart: resolvedWeekStart,
      timezone: validatedBudget.timezone,
      stateFingerprintItems,
      changes: boundedChanges,
      patchIntervals,
    }),
  )

  return {
    weekStartLocalDate: resolvedWeekStart,
    changes: boundedChanges,
    patches: boundedPatches,
    digest,
  }
}

export const internalReflowWeek = internalMutation({
  args: {
    ownerUserId: v.id('users'),
    grantId: v.string(),
    lane: m3HarnessLaneValidator,
    input: v.object({
      mode: v.union(v.literal('preview'), v.literal('accept')),
      idempotencyKey: v.optional(v.string()),
      previewRevision: v.optional(v.number()),
      weekStartLocalDate: v.optional(v.string()),
      reason: v.optional(v.string()),
    }),
  },
  handler: async (ctx, args): Promise<ToolOutcome<'budds_reflow_week'>> => {
    if (!isLearnM3RemoteMcpEnabled()) {
      return toolError('capability_disabled', 'Remote MCP is disabled', false)
    }

    const owner = await requireVerifiedM3ToolOwner(ctx, args.ownerUserId, args.lane)
    const userId = owner.tokenIdentifier
    const now = Date.now()

    if (args.input.mode === 'accept') {
      if (!args.input.idempotencyKey || args.input.previewRevision === undefined) {
        return toolError(
          'invalid_input',
          'idempotencyKey and previewRevision are required when mode is accept',
          false,
        )
      }
      const idem = await checkIdempotencyReceipt(
        ctx,
        owner._id,
        args.grantId,
        'budds_reflow_week',
        args.input.idempotencyKey,
        args.lane,
        args.input,
      )
      if (idem.status === 'replay') return { ok: true as const, data: idem.data }
      if (idem.status === 'conflict') {
        return toolError(
          'idempotency_key_conflict',
          'idempotencyKey was already used with a different budds_reflow_week accept payload',
          false,
        )
      }

      const [{ budget }, { subjects, voidById }, existingPreviews] = await Promise.all([
        resolveOwnedBudgetBounded(ctx, userId),
        loadOwnedPortfolioBounded(ctx, userId),
        readBoundedRows(
          takeCount => ctx.db
            .query('learnM3HarnessApprovals')
            .withIndex('by_user_grant_kind', q =>
              q.eq('userId', owner._id).eq('grantId', args.grantId).eq('kind', 'reflow_preview'))
            .take(takeCount),
          M3_MCP_TOOL_BOUNDED_LIMITS.maxOwnerApprovals,
          'learnM3HarnessApprovals.reflow_preview',
        ),
      ])

      const matchingPreview = existingPreviews.find(row =>
        row.status === 'pending'
        && row.previewRevision === args.input.previewRevision
        && row.lane === args.lane
        && row.expiresAt > now,
      )
      if (!matchingPreview) {
        return toolError(
          'preview_revision_mismatch',
          'Reflow accept does not match the active preview revision and week',
          true,
        )
      }

      const storedWeekStart = matchingPreview.action.startsWith('reflow_week:')
        ? matchingPreview.action.slice('reflow_week:'.length)
        : undefined
      if (
        !storedWeekStart
        || (args.input.weekStartLocalDate !== undefined && args.input.weekStartLocalDate !== storedWeekStart)
      ) {
        return toolError(
          'preview_revision_mismatch',
          'Reflow accept does not match the active preview revision and week',
          true,
        )
      }

      const livePlan = await computeDeterministicReflowPlan(
        ctx,
        userId,
        budget,
        subjects,
        voidById,
        storedWeekStart,
        now,
      )
      if (livePlan.digest !== matchingPreview.canonicalPayloadDigest) {
        return toolError(
          'preview_revision_mismatch',
          'Schedule moved since preview was generated; re-run mode "preview" before accepting',
          true,
        )
      }

      await stampOwnerMarkersForM3Write(ctx, owner)

      await ctx.db.patch(matchingPreview._id, {
        status: 'consumed',
        consumedAt: now,
      })

      let updatedProjectionCount = 0
      for (const patch of livePlan.patches) {
        await patchLearnSession(ctx, patch.session, {
          status: 'planned',
          scheduledStartAt: patch.newStartAt,
          scheduledEndAt: patch.newEndAt,
          timezone: budget.timezone,
          offsetMinutes: patch.offsetMinutes,
          missedAt: undefined,
          revision: patch.session.revision + 1,
          auditReasonCode: 'm3_mcp_reflow_week',
        })

        const projections = await readBoundedRows(
          takeCount => ctx.db
            .query('calendarProjections')
            .withIndex('by_userId_and_studySessionId', q =>
              q.eq('userId', userId).eq('studySessionId', patch.session._id))
            .take(takeCount),
          M3_MCP_TOOL_BOUNDED_LIMITS.maxCalendarProjectionsPerSession,
          'calendarProjections',
        )
        for (const projection of projections) {
          if (projection.status !== 'disconnecting') {
            await ctx.db.patch(projection._id, {
              status: 'pending_projection',
              pinnedSessionRevision: patch.session.revision + 1,
              updatedAt: now,
            })
            updatedProjectionCount += 1
          }
        }
      }

      const output: BuddsHarnessMcpToolOutputMap['budds_reflow_week'] = {
        contractVersion: BUDDS_HARNESS_MCP_CONTRACT_VERSION,
        lane: args.lane,
        mode: 'accept',
        committed: true,
        acceptedPreviewRevision: matchingPreview.previewRevision!,
        weekStartLocalDate: storedWeekStart,
        appliedChangeCount: livePlan.changes.length,
        calendarProjectionUpdated: updatedProjectionCount > 0 || livePlan.patches.length > 0,
        idempotentReplay: false,
      }

      await persistIdempotencyReceipt(
        ctx,
        owner._id,
        args.grantId,
        'budds_reflow_week',
        args.input.idempotencyKey,
        idem.requestDigest,
        output,
        now,
      )

      return { ok: true as const, data: output }
    }

    // mode === 'preview' (ZERO session or calendar mutations!)
    const grantRow = await ctx.db
      .query('learnM3OAuthGrants')
      .withIndex('by_grant_id', q => q.eq('grantId', args.grantId))
      .unique()
    if (
      !grantRow
      || grantRow.userId !== owner._id
      || grantRow.status !== 'active'
      || grantRow.expiresAt <= now
    ) {
      return toolError(
        'invalid_input',
        'Active OAuth grant is required to issue a reflow preview',
        false,
      )
    }

    const [{ budget }, { subjects, voidById }, ownerApprovals] = await Promise.all([
      resolveOwnedBudgetBounded(ctx, userId),
      loadOwnedPortfolioBounded(ctx, userId),
      readBoundedRows(
        takeCount => ctx.db
          .query('learnM3HarnessApprovals')
          .withIndex('by_user', q => q.eq('userId', owner._id))
          .take(takeCount),
        M3_MCP_TOOL_BOUNDED_LIMITS.maxOwnerApprovals,
        'learnM3HarnessApprovals',
      ),
    ])

    const plan = await computeDeterministicReflowPlan(
      ctx,
      userId,
      budget,
      subjects,
      voidById,
      args.input.weekStartLocalDate,
      now,
    )

    // Strictly monotonic non-reused previewRevision persisted atomically on the active
    // learnM3OAuthGrants row so preview expiry and cross-grant approval pruning NEVER reset
    // any live grant's previewRevision counter (NEVER reuse revision 1 -> 1!).
    let highestSeenApprovalRevision = 0
    for (const row of ownerApprovals) {
      if (
        row.grantId === args.grantId
        && row.kind === 'reflow_preview'
        && row.previewRevision !== undefined
        && row.previewRevision > highestSeenApprovalRevision
      ) {
        highestSeenApprovalRevision = row.previewRevision
      }
    }
    const nextPreviewRevision = Math.max(grantRow.reflowPreviewRevision ?? 0, highestSeenApprovalRevision) + 1

    // Prune superseded pending previews for this grant (replaced atomically by nextPreviewRevision
    // in this same mutation) and ALL expired/consumed/revoked rows across grants cleanly.
    let remainingApprovals = ownerApprovals.length
    for (const row of ownerApprovals) {
      const isCurrentGrantReflowPreview = row.grantId === args.grantId && row.kind === 'reflow_preview'
      const isTerminalOrExpired = row.expiresAt <= now
        || row.status === 'expired'
        || row.status === 'revoked'
        || row.status === 'consumed'
      if (isCurrentGrantReflowPreview || isTerminalOrExpired) {
        await ctx.db.delete(row._id)
        remainingApprovals -= 1
      }
    }
    if (remainingApprovals >= M3_MCP_TOOL_BOUNDED_LIMITS.maxOwnerApprovals) {
      throw new M3HarnessAuthorityError(
        'bounded_query_overflow',
        `bounded_query_overflow: learnM3HarnessApprovals reached limit ${M3_MCP_TOOL_BOUNDED_LIMITS.maxOwnerApprovals}`,
      )
    }

    const approvalDigest = await sha256Hex(
      `m3-reflow-preview.v1:${args.grantId}:${nextPreviewRevision}:${plan.weekStartLocalDate}:${plan.digest}`,
    )

    await stampOwnerMarkersForM3Write(ctx, owner)

    await ctx.db.patch(grantRow._id, {
      reflowPreviewRevision: nextPreviewRevision,
    })

    await ctx.db.insert('learnM3HarnessApprovals', {
      userId: owner._id,
      grantId: args.grantId,
      kind: 'reflow_preview',
      approvalDigest,
      previewRevision: nextPreviewRevision,
      lane: args.lane,
      action: `reflow_week:${plan.weekStartLocalDate}`,
      canonicalPayloadDigest: plan.digest,
      status: 'pending',
      expiresAt: now + REFLOW_PREVIEW_TTL_MS,
      createdAt: now,
    })

    return {
      ok: true as const,
      data: {
        contractVersion: BUDDS_HARNESS_MCP_CONTRACT_VERSION,
        lane: args.lane,
        mode: 'preview',
        committed: false,
        previewRevision: nextPreviewRevision,
        weekStartLocalDate: plan.weekStartLocalDate,
        changes: plan.changes,
        calendarProjectionUpdated: false,
      },
    }
  },
})
