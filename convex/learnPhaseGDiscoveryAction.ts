"use node"

import { v } from 'convex/values'
import { internal } from './_generated/api'
import type { Id } from './_generated/dataModel'
import { action, internalAction, type ActionCtx } from './_generated/server'
import {
  HAS_PHASE_G_CAPABILITIES,
  LEARN_PHASE_G_CAPABILITIES,
  LEARN_PHASE_G_PROVENANCE_POLICY_VERSION,
  LEARN_PHASE_G_WATERFALL_POLICY_VERSION,
} from '../shared/learn-phase-g-capabilities'
import {
  buildT2OrientationBlock,
  canonicalizeDiscoveryUrl,
  createLabelledT2FallbackNotice,
  deriveCanonicalRepresentationUrl,
  extractObjectiveGapTerms,
  matchCuratedOerCatalog,
  PHASE_G_DISCOVERY_RUN_DEADLINE_MS,
  PHASE_G_MAX_PUBLISHER_FETCHES_PER_RUN,
  PHASE_G_MAX_PUBLISHER_FETCHES_PER_STAGE,
  runDiscoveryWaterfall,
  validateT2TeachingBlock,
  type CuratedOerSubjectArea,
  type DiscoveryCandidate,
  type DiscoveryWaterfallExecutors,
  type DiscoveryWaterfallStage,
  type LabelledT2FallbackNotice,
  type ObjectiveGapSpec,
  type T2OrientationBlock,
  type T2OrientationBlockInput,
  type VerifiedPublisherCoverage,
  type WaterfallStageExecutionResult,
  type WaterfallStageTrace,
} from '../shared/learn-phase-g-discovery'
import { assertNoModelContextOrInterestsInRestrictedPayload } from '../shared/learn-v2-learner-brief'
import { admitLearnV2PublicQuery } from '../server/utils/learn-v2-public-query'
import {
  CROSSREF_TIMEOUT_MS,
  CROSSREF_WORKS_ENDPOINT,
  EXA_LITE_SEARCH_ENDPOINT,
  EXA_LITE_TIMEOUT_MS,
  FREE_WEB_SEARCH_TIMEOUT_MS,
  PhaseGAdapterError,
  PHASE_G_ADAPTER_MAX_RESULTS,
  readExaLiteConfig,
  readFreeWebSearchConfig,
  searchCrossrefOpenDatabase,
  searchExaLite,
  searchFreeWebTier,
  searchWikimediaOpenDatabase,
  WIKIMEDIA_SEARCH_ENDPOINT,
  WIKIMEDIA_TIMEOUT_MS,
  type ExaLiteConfig,
  type FetchLike,
  type FreeWebSearchConfig,
} from '../server/utils/learn-phase-g-adapters'
import {
  DEFAULT_DEADLINE_MS,
  SafeFetchError,
  safeFetchSource,
  safeFetchWithdrawalReason,
  type SafeFetchResult,
} from '../server/utils/learn-v2-safe-fetch'
import { admitActionHelp } from './lib/learnV2HelpActions'
import {
  computeKeyedQueryFingerprint,
  computeOpaquePublicSourceId,
  isProviderLaneEnabled,
  phaseGTeachingScopeValidator,
  type AcceptedSnapshotPin,
  type PhaseGTeachingScope,
} from './learnPhaseGSearch'

export type PhaseGDiscoveryArgs = {
  teachingScope?: PhaseGTeachingScope
  // M1: Optional legacy pinned-base fields for wire compatibility in off-mode & callers.
  learningVoidId?: Id<'learningVoids'>
  blueprintRevisionId?: Id<'learnBlueprintRevisions'>
  expectedVoidRevision?: number
  expectedBlueprintRecordRevision?: number
  objectiveId?: Id<'learnObjectives'>
  query?: string
  coverageThreshold?: number
  idempotencyKey: string
  subjectArea?: CuratedOerSubjectArea
}

export type PhaseGDiscoveryAdapters = {
  fetcher?: FetchLike
  env?: Record<string, string | undefined>
  readExaConfig?: () => ExaLiteConfig
  readFreeWebConfig?: () => FreeWebSearchConfig
  searchWikimedia?: typeof searchWikimediaOpenDatabase
  searchCrossref?: typeof searchCrossrefOpenDatabase
  searchFreeWeb?: typeof searchFreeWebTier
  searchExa?: typeof searchExaLite
  safeFetch?: (url: string, options?: Parameters<typeof safeFetchSource>[1]) => Promise<SafeFetchResult>
  nominateUrls?: (input: { query: string, gapTerms: readonly string[], limit: number }) => Promise<readonly { url: string, title?: string }[]> | readonly { url: string, title?: string }[]
  extractCitationUrls?: (candidate: DiscoveryCandidate) => readonly string[]
  nowMs?: () => number
}

export type PhaseGDiscoveryActionResult = {
  ok: boolean
  enabled: boolean
  policyVersion: typeof LEARN_PHASE_G_WATERFALL_POLICY_VERSION
  coverageMet: boolean
  coverageThreshold: number
  verifiedCoverageCount: number
  coveredGapIds?: string[]
  stoppedAtStage: string
  candidates: DiscoveryCandidate[]
  totalCostMicroUsd: number
  traces: WaterfallStageTrace[]
  allowLabelledT2Teaching: boolean
  t2FallbackNotice: LabelledT2FallbackNotice | null
  t2OrientationBlock?: T2OrientationBlock | null
  orientationTopicContext?: T2OrientationBlockInput
  reason?: string
}

export type PhaseGClientDiscoveryReason =
  | 'phase_g_disabled'
  | 'assessment_help_denied'
  | 'budget_exhausted'
  | 'deadline_exceeded'
  | 'waterfall_exhausted'
  | 'provider_unavailable'
  | 'discovery_unavailable'

export type PhaseGClientDiscoveryLane =
  | 'shared_packs'
  | 'open_oer'
  | 'citations'
  | 'web_search'

export type PhaseGClientDiscoveryLaneStatus =
  | 'matched'
  | 'empty'
  | 'skipped'
  | 'budget_exhausted'
  | 'unavailable'
  | 'deadline_exceeded'

export type PhaseGClientExecutedLane = {
  lane: PhaseGClientDiscoveryLane
  status: PhaseGClientDiscoveryLaneStatus
  matchedCount: number
}

export type PhaseGClientDiscoveryCandidate = {
  id: string
  title: string
  url: string
  snippet: string
  provenanceTier: 'T0' | 'T1'
  rightsStatus: DiscoveryCandidate['rightsStatus']
  license?: string
  licenseUrl?: string
  attribution: string
  publisher?: string
  doi?: string
  publisherFetchVerified?: boolean
  verifiedContentType?: DiscoveryCandidate['verifiedContentType']
  verifiedExcerpt?: string
  verifiedRightsProvenance?: DiscoveryCandidate['verifiedRightsProvenance']
  sourceRevision?: number
}

export type PhaseGClientDiscoveryResult = {
  ok: boolean
  enabled: boolean
  policyVersion: typeof LEARN_PHASE_G_WATERFALL_POLICY_VERSION
  coverageMet: boolean
  coverageThreshold: number
  verifiedCoverageCount: number
  candidates: PhaseGClientDiscoveryCandidate[]
  executedLanes: PhaseGClientExecutedLane[]
  allowLabelledT2Teaching: boolean
  t2FallbackNotice: (Omit<LabelledT2FallbackNotice, 'reason'> & { reason: PhaseGClientDiscoveryReason }) | null
  t2OrientationBlock: T2OrientationBlock | null
  reason?: PhaseGClientDiscoveryReason
}

const BUDGET_EXHAUSTED_REASONS = new Set([
  'budget_exhausted',
  'monthly_budget_exhausted',
  'owner_fair_use_limit_reached',
  'void_fair_use_limit_reached',
  'provider_window_exhausted',
  'provider_profile_underfunded',
  'ledger_carryover_limit_reached',
  'publisher_fetch_budget_exhausted',
  'provider_charge_exceeded',
])

const DEADLINE_EXCEEDED_REASONS = new Set([
  'deadline_exceeded',
  'run_deadline_exceeded',
  'provider_timeout',
])

const PROVIDER_UNAVAILABLE_REASONS = new Set([
  'provider_unavailable',
  'free_route_transient_error',
  'provider_network_error',
  'provider_server_error',
  'provider_rate_limited',
  'provider_cooldown_active',
  'provider_concurrency_limit_reached',
  'dispatch_lease_busy',
  'provider_rejected_unbilled',
  'provider_rejected_ambiguous',
  'provider_response_empty',
  'provider_response_oversized',
  'provider_response_invalid',
  'provider_outcome_unknown',
  'provider_review_required',
  'provider_window_paused',
  'provider_window_inactive',
  'provider_window_integrity_error',
  'provider_profile_unapproved',
  'provider_profile_corrupt',
  'provider_profile_revoked',
  'provider_profile_binding_mismatch',
  'config_invalid',
  'ledger_paused',
  'ledger_integrity_error',
  'kill_switch_active',
  'dispatch_ledger_unavailable',
  'settlement_unavailable',
  'stage_execution_error',
  'safe_fetch_error',
  'safe_fetch_failed',
  'network_failure',
  'dns_resolution_failed',
  'robots_unavailable',
  'legacy_search_review_required',
  'period_rolled_over',
  'permit_expired_before_dispatch',
])

const WATERFALL_EXHAUSTED_REASONS = new Set([
  'discovery_waterfall_exhausted',
  'waterfall_exhausted',
  'rights_prohibited',
])

function toLearnerSafeReason(reason: string | undefined): PhaseGClientDiscoveryReason {
  if (reason === 'phase_g_disabled') return 'phase_g_disabled'
  if (reason === 'assessment_help_denied' || reason === 'test_open') return 'assessment_help_denied'
  if (reason && BUDGET_EXHAUSTED_REASONS.has(reason)) return 'budget_exhausted'
  if (reason && DEADLINE_EXCEEDED_REASONS.has(reason)) return 'deadline_exceeded'
  if (reason && PROVIDER_UNAVAILABLE_REASONS.has(reason)) return 'provider_unavailable'
  if (reason && WATERFALL_EXHAUSTED_REASONS.has(reason)) return 'waterfall_exhausted'
  return 'discovery_unavailable'
}

function deriveEffectiveFallbackReason(
  waterfallReason: string | undefined,
  traces: readonly WaterfallStageTrace[],
): string {
  if (waterfallReason && waterfallReason !== 'discovery_waterfall_exhausted') {
    return waterfallReason
  }
  let sawDeadline = false
  let sawBudget = false
  let sawProviderUnavailable = false
  for (const trace of traces) {
    if (trace.stage === 'exhausted_t2_fallback') continue
    const code = trace.reasonCode
    if (code && DEADLINE_EXCEEDED_REASONS.has(code)) {
      sawDeadline = true
    }
    else if (code && BUDGET_EXHAUSTED_REASONS.has(code)) {
      sawBudget = true
    }
    else if (
      trace.status === 'unavailable'
      || trace.status === 'error'
      || trace.status === 'throttled'
      || (code && PROVIDER_UNAVAILABLE_REASONS.has(code))
    ) {
      sawProviderUnavailable = true
    }
  }
  if (sawDeadline) return 'run_deadline_exceeded'
  if (sawBudget) return 'budget_exhausted'
  if (sawProviderUnavailable) return 'provider_unavailable'
  return 'discovery_waterfall_exhausted'
}

function mapStageToClientLane(stage: DiscoveryWaterfallStage): PhaseGClientDiscoveryLane | null {
  switch (stage) {
    case 'existing_accepted':
    case 'shared_public_source':
      return 'shared_packs'
    case 'curated_oer_catalog':
    case 'open_database_wikimedia':
    case 'open_database_crossref':
      return 'open_oer'
    case 'nominated_url':
    case 'citation_hop':
      return 'citations'
    case 'free_web_search':
    case 'web_exa_lite':
      return 'web_search'
    case 'exhausted_t2_fallback':
      return null
  }
}

function classifyTraceLaneStatus(trace: WaterfallStageTrace): Exclude<PhaseGClientDiscoveryLaneStatus, 'matched'> {
  const code = trace.reasonCode
  if (code && DEADLINE_EXCEEDED_REASONS.has(code)) return 'deadline_exceeded'
  if (code && BUDGET_EXHAUSTED_REASONS.has(code)) return 'budget_exhausted'
  if (
    trace.status === 'unavailable'
    || trace.status === 'error'
    || trace.status === 'throttled'
    || (trace.status === 'denied' && code !== 'free_route_transient_error')
    || (code && PROVIDER_UNAVAILABLE_REASONS.has(code) && code !== 'free_route_transient_error')
  ) {
    return 'unavailable'
  }
  if (!trace.attempted || trace.status === 'skipped') return 'skipped'
  return 'empty'
}

const LANE_STATUS_PRIORITY: Readonly<Record<PhaseGClientDiscoveryLaneStatus, number>> = Object.freeze({
  matched: 6,
  deadline_exceeded: 5,
  budget_exhausted: 4,
  unavailable: 3,
  empty: 2,
  skipped: 1,
})

function projectExecutedLanes(
  result: PhaseGDiscoveryActionResult,
  safeReason: PhaseGClientDiscoveryReason | undefined,
): PhaseGClientExecutedLane[] {
  if (
    !result.enabled
    || safeReason === 'phase_g_disabled'
    || safeReason === 'assessment_help_denied'
    || result.traces.length === 0
  ) {
    return []
  }

  const committedMatchesByLane = new Map<PhaseGClientDiscoveryLane, number>()
  for (const candidate of result.candidates) {
    const lane = mapStageToClientLane(candidate.lane)
    if (!lane) continue
    committedMatchesByLane.set(lane, (committedMatchesByLane.get(lane) ?? 0) + 1)
  }

  const orderedLanes: PhaseGClientDiscoveryLane[] = []
  const statusByLane = new Map<PhaseGClientDiscoveryLane, PhaseGClientDiscoveryLaneStatus>()

  for (const trace of result.traces) {
    const lane = mapStageToClientLane(trace.stage)
    if (!lane) continue
    if (!statusByLane.has(lane)) {
      orderedLanes.push(lane)
    }
    const candidateStatus: PhaseGClientDiscoveryLaneStatus = (committedMatchesByLane.get(lane) ?? 0) > 0
      ? 'matched'
      : classifyTraceLaneStatus(trace)
    const prev = statusByLane.get(lane)
    if (!prev || LANE_STATUS_PRIORITY[candidateStatus] > LANE_STATUS_PRIORITY[prev]) {
      statusByLane.set(lane, candidateStatus)
    }
  }

  return orderedLanes.map((lane) => {
    const matchedCount = committedMatchesByLane.get(lane) ?? 0
    return {
      lane,
      status: matchedCount > 0 ? 'matched' : (statusByLane.get(lane) ?? 'skipped'),
      matchedCount,
    }
  })
}

function toSafePublicLocator(candidate: DiscoveryCandidate): string {
  if (candidate.lane === 'existing_accepted' && candidate.sourceKind === 'folder_document') {
    return candidate.url
  }
  const source = candidate.publicLocator ?? candidate.url
  try {
    return `${new URL(source).origin}/`
  }
  catch {
    return source
  }
}

/**
 * Learner-facing allowlisted projection (#642 Condition 3, #482 Item 7, Learn Standard #12, A9):
 * Strictly strips provider lanes, provider request references, billing amounts,
 * diagnostic traces, scores, and global/cross-learner ledger reason codes.
 * Emits ONE stable opaque `cand:...` handle consistent across discovery and
 * folderless workspace reloads, server-confirmed learner-safe `executedLanes`,
 * and an ADR-0009 validated `t2OrientationBlock` whenever labelled T2 applies.
 */
export async function projectPhaseGDiscoveryResultForClient(
  result: PhaseGDiscoveryActionResult,
): Promise<PhaseGClientDiscoveryResult> {
  const candidates: PhaseGClientDiscoveryCandidate[] = await Promise.all(
    result.candidates.map(async (candidate) => {
      const canonical = canonicalizeDiscoveryUrl(candidate.url) ?? candidate.url
      const opaqueId = candidate.publicSourceId
        ?? (candidate.verifiedContentHash?.trim()
          ? await computeOpaquePublicSourceId(canonical, candidate.verifiedContentHash)
          : `cand:${(await sha256Json({ url: canonical, title: candidate.title })).slice(7, 23)}`)
      return {
        id: opaqueId,
        title: candidate.verifiedTitle ?? candidate.title,
        url: toSafePublicLocator(candidate),
        snippet: candidate.verifiedExcerpt ?? candidate.snippet,
        provenanceTier: candidate.provenanceTier,
        rightsStatus: candidate.rightsStatus,
        ...(candidate.license ? { license: candidate.license } : {}),
        ...(candidate.licenseUrl ? { licenseUrl: candidate.licenseUrl } : {}),
        attribution: candidate.attribution,
        ...(candidate.publisher ? { publisher: candidate.publisher } : {}),
        ...(candidate.doi ? { doi: candidate.doi } : {}),
        ...(candidate.publisherFetchVerified !== undefined ? { publisherFetchVerified: candidate.publisherFetchVerified } : {}),
        ...(candidate.verifiedContentType ? { verifiedContentType: candidate.verifiedContentType } : {}),
        ...(candidate.verifiedExcerpt ? { verifiedExcerpt: candidate.verifiedExcerpt } : {}),
        ...(candidate.verifiedRightsProvenance ? { verifiedRightsProvenance: candidate.verifiedRightsProvenance } : {}),
        ...(candidate.sourceRevision !== undefined ? { sourceRevision: candidate.sourceRevision } : {}),
      }
    }),
  )

  const safeReason = result.reason !== undefined ? toLearnerSafeReason(result.reason) : undefined
  const safeFallbackNotice = result.t2FallbackNotice
    ? {
        ...result.t2FallbackNotice,
        reason: toLearnerSafeReason(result.t2FallbackNotice.reason),
      }
    : null
  const executedLanes = projectExecutedLanes(result, safeReason)

  const canProjectT2Orientation = result.enabled
    && result.allowLabelledT2Teaching === true
    && safeReason !== 'phase_g_disabled'
    && safeReason !== 'assessment_help_denied'
    && safeFallbackNotice?.reason !== 'assessment_help_denied'
    && safeFallbackNotice?.reason !== 'phase_g_disabled'

  let t2OrientationBlock: T2OrientationBlock | null = null
  if (canProjectT2Orientation) {
    const candidateBlock = result.t2OrientationBlock
      ?? (result.orientationTopicContext ? buildT2OrientationBlock(result.orientationTopicContext) : buildT2OrientationBlock({}))
    const validation = validateT2TeachingBlock({
      tier: candidateBlock.tier,
      useKind: candidateBlock.useKind,
      label: candidateBlock.label,
      awardsMastery: candidateBlock.awardsMastery,
      countsAsEvidence: candidateBlock.countsAsEvidence,
    })
    t2OrientationBlock = validation.ok ? candidateBlock : null
  }

  return {
    ok: result.ok,
    enabled: result.enabled,
    policyVersion: result.policyVersion,
    coverageMet: result.coverageMet,
    coverageThreshold: result.coverageThreshold,
    verifiedCoverageCount: result.verifiedCoverageCount,
    candidates,
    executedLanes,
    allowLabelledT2Teaching: result.allowLabelledT2Teaching,
    t2FallbackNotice: safeFallbackNotice,
    t2OrientationBlock,
    ...(safeReason !== undefined ? { reason: safeReason } : {}),
  }
}

const NO_T2_FALLBACK_REASONS = new Set([
  'assessment_help_denied',
  'suppression_failed',
  'phase_g_disabled',
  'provenance_backfill_required',
  'downstream_provenance_backfill_required',
  'account_deletion_active',
  'learn_v2_access_denied',
  'privacy_screen_rejected',
  'scope_changed_before_dispatch',
  'scope_changed_before_delivery',
  'accepted_source_revoked_before_delivery',
  'dispatch_authorization_denied',
  'idempotency_conflict',
  'source_policy_folder_only',
  'test_open',
])

const FATAL_PUBLISHER_DENIAL_REASONS = new Set([
  ...NO_T2_FALLBACK_REASONS,
  'kill_switch_active',
  'ledger_paused',
  'ledger_integrity_error',
  'provider_profile_revoked',
  'provider_profile_unapproved',
  'provider_profile_binding_mismatch',
  'publisher_fetch_budget_exhausted',
])

type ServerNominatedDirectoryEntry = {
  readonly url: string
  readonly subjectAreas: readonly CuratedOerSubjectArea[]
  readonly topics: readonly string[]
}

/**
 * A10: Bounded deterministic server-side nominated publisher directory
 * (distinct from CURATED_OER_CATALOG). Candidates emitted here start at
 * `rightsStatus: 'unknown'` and MUST pass a $0 single-use `publisher_safe_fetch`
 * permit + live publisher fetch before counting toward coverage.
 */
const SERVER_NOMINATED_DIRECTORY: readonly ServerNominatedDirectoryEntry[] = Object.freeze([
  {
    url: 'https://www.postgresql.org/docs/current/tutorial-sql.html',
    subjectAreas: ['cs_js_sql_git'],
    topics: ['sql', 'relational', 'database', 'joins', 'indexing', 'transactions', 'acid', 'postgresql'],
  },
  {
    url: 'https://git-scm.com/book/en/v2',
    subjectAreas: ['cs_js_sql_git'],
    topics: ['git', 'branching', 'merging', 'rebasing', 'commit', 'version', 'control', 'worktree'],
  },
  {
    url: 'https://developer.mozilla.org/en-US/docs/Web/JavaScript/Closures',
    subjectAreas: ['cs_js_sql_git'],
    topics: ['javascript', 'closures', 'scope', 'lexical', 'functions', 'async', 'promises'],
  },
  {
    url: 'https://dlmf.nist.gov/1',
    subjectAreas: ['math_linear_algebra_stats'],
    topics: ['linear', 'algebra', 'eigenvalues', 'eigenvectors', 'matrix', 'matrices', 'calculus', 'probability', 'statistics'],
  },
  {
    url: 'https://math.libretexts.org/Bookshelves/Linear_Algebra',
    subjectAreas: ['math_linear_algebra_stats'],
    topics: ['linear', 'algebra', 'eigenvalues', 'eigenvectors', 'orthogonality', 'determinant', 'svd', 'vector'],
  },
  {
    url: 'https://www.openintro.org/book/os',
    subjectAreas: ['math_linear_algebra_stats'],
    topics: ['statistics', 'probability', 'hypothesis', 'confidence', 'regression', 'bayesian', 'variance'],
  },
  {
    url: 'https://www.core-econ.org/the-economy',
    subjectAreas: ['economics'],
    topics: ['economics', 'supply', 'demand', 'elasticity', 'microeconomics', 'macroeconomics', 'inflation', 'monetary', 'gdp'],
  },
  {
    url: 'https://developers.google.com/style',
    subjectAreas: ['technical_writing'],
    topics: ['technical', 'writing', 'documentation', 'clarity', 'prose', 'editing', 'api', 'specification'],
  },
  {
    url: 'https://bio.libretexts.org/Bookshelves/Introductory_and_General_Biology',
    subjectAreas: ['biology_systems'],
    topics: ['biology', 'photosynthesis', 'cellular', 'respiration', 'genetics', 'enzymes', 'atp', 'homeostasis', 'feedback'],
  },
])

export function nominateServerDiscoveryUrls(input: {
  query: string
  gapTerms: readonly string[]
  subjectArea?: CuratedOerSubjectArea
  limit: number
}): Array<{ url: string, title?: string }> {
  const maxItems = Math.max(1, Math.min(4, Math.floor(input.limit)))
  const tokens = new Set(extractObjectiveGapTerms([input.query, ...input.gapTerms]))
  if (tokens.size === 0) return []

  const scored: Array<{ url: string, score: number }> = []
  for (const entry of SERVER_NOMINATED_DIRECTORY) {
    if (input.subjectArea && !entry.subjectAreas.includes(input.subjectArea)) continue
    let overlap = 0
    for (const topic of entry.topics) {
      if (tokens.has(topic)) overlap++
    }
    if (overlap > 0) {
      scored.push({ url: entry.url, score: overlap })
    }
  }
  scored.sort((a, b) => (b.score - a.score) || a.url.localeCompare(b.url))
  return scored.slice(0, maxItems).map(entry => ({ url: entry.url }))
}

function clampCoverageThreshold(value: number | undefined): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 3
  return Math.max(1, Math.min(8, Math.floor(value)))
}

function normalizeActionTeachingScope(args: PhaseGDiscoveryArgs): PhaseGTeachingScope {
  if (args.teachingScope) return args.teachingScope
  if (
    args.learningVoidId
    && args.blueprintRevisionId
    && args.expectedVoidRevision !== undefined
    && args.expectedBlueprintRecordRevision !== undefined
  ) {
    return {
      kind: 'blueprint',
      learningVoidId: args.learningVoidId,
      blueprintRevisionId: args.blueprintRevisionId,
      expectedVoidRevision: args.expectedVoidRevision,
      expectedBlueprintRecordRevision: args.expectedBlueprintRecordRevision,
      ...(args.objectiveId ? { objectiveId: args.objectiveId } : {}),
    }
  }
  throw new Error('Learning Void and Blueprint scope pins are required')
}

function deriveNeutralPublisherTitleFromUrl(canonicalUrl: string): string {
  const parsed = new URL(canonicalUrl)
  const slug = decodeURIComponent(parsed.pathname)
    .split('/')
    .filter(Boolean)
    .slice(-1)[0]
    ?.replace(/[-_]+/gu, ' ')
    .replace(/\.[a-z0-9]{1,8}$/iu, '')
    .trim()
  return slug && slug.length >= 2 ? `${slug} (${parsed.hostname})`.slice(0, 300) : parsed.hostname
}

function classifyReservationAuthorityError(error: unknown): string {
  const message = error instanceof Error ? error.message : ''
  if (message.includes('Idempotency key')) return 'idempotency_conflict'
  if (message.includes('Account deletion')) return 'account_deletion_active'
  if (message.includes('Learn V2 access denied')) return 'learn_v2_access_denied'
  if (message.includes('source policy')) return 'source_policy_folder_only'
  if (message.includes('revision conflict') || message.includes('not active') || message.includes('not found')) {
    return 'scope_changed_before_dispatch'
  }
  return 'dispatch_ledger_unavailable'
}

const subjectAreaValidator = v.optional(v.union(
  v.literal('cs_js_sql_git'),
  v.literal('math_linear_algebra_stats'),
  v.literal('economics'),
  v.literal('technical_writing'),
  v.literal('biology_systems'),
))

async function sha256Json(value: unknown): Promise<string> {
  const encoded = new TextEncoder().encode(JSON.stringify(value))
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', encoded))
  return `sha256:${[...bytes].map(byte => byte.toString(16).padStart(2, '0')).join('')}`
}

function validateIdempotencyKey(value: string): void {
  const containsControl = [...value].some((character) => {
    const code = character.codePointAt(0)!
    return code <= 31 || code === 127
  })
  if (!value.trim() || value.length > 128 || containsControl) {
    throw new Error('Invalid idempotency key')
  }
}

function scopeKeyForTeachingScope(scope: PhaseGTeachingScope): string {
  return scope.kind === 'blueprint'
    ? `blueprint:${String(scope.learningVoidId)}:${String(scope.blueprintRevisionId)}`
    : `folderless:${String(scope.folderlessVoidId)}`
}

function extractInlineCitationUrlsFromExcerpt(text: string | undefined): string[] {
  if (!text) return []
  const matches = text.match(/https:\/\/[^\s<>()[\]"']+/gu) ?? []
  const out: string[] = []
  const seen = new Set<string>()
  for (const raw of matches) {
    const cleaned = raw.replace(/[.,;!?]+$/u, '')
    const canonical = canonicalizeDiscoveryUrl(cleaned)
    if (canonical && !seen.has(canonical)) {
      seen.add(canonical)
      out.push(canonical)
      if (out.length >= 6) break
    }
  }
  return out
}

async function bestEffortCancelUndispatched(
  ctx: Pick<ActionCtx, 'runMutation'>,
  args: {
    tokenIdentifier: string
    reservationId: Id<'phaseGSearchReservations'>
    permitToken: string
    reasonCode: string
    nowMs?: number
  },
): Promise<void> {
  try {
    await ctx.runMutation(internal.learnPhaseGSearch.cancelUndispatchedReservation, args)
  }
  catch {
    // Dispatched reservations strictly refuse cancellation; expiry is the fail-safe.
  }
}

async function bestEffortSettle(
  ctx: Pick<ActionCtx, 'runMutation'>,
  args: {
    tokenIdentifier: string
    reservationId: Id<'phaseGSearchReservations'>
    permitToken: string
    settlementIdempotencyKey: string
    outcome: 'charged' | 'definitive_no_charge' | 'ambiguous_timeout' | 'malformed_reply'
    actualChargeMicroUsd?: number
    estimatedChargeMicroUsd?: number
    providerRequestId?: string
    resultCount?: number
    outcomeCode?: string
    retryAfterMs?: number
    nowMs?: number
  },
): Promise<Record<string, unknown> | null> {
  try {
    return await ctx.runMutation(internal.learnPhaseGSearch.settleReservation, args) as Record<string, unknown>
  }
  catch {
    return null
  }
}

/**
 * Default-off Phase G discovery waterfall orchestrator (ADR-0011, ADR-0014, #830):
 * - Short-circuits with ZERO DB reads/writes/egress when Phase G is disabled.
 * - Derives outbound public search terms, gap terms, and coverage threshold
 *   strictly server-side from the authorized objective/gap or folderless Void.
 * - Gates EVERY publisher `safeFetchSource` egress through a transactional $0
 *   single-use dispatch permit (`provider: 'publisher_safe_fetch'`).
 * - Enforces owner-approved provider profiles, single-use permits, keyed
 *   expiring query fingerprints, objective-gap relevance, and atomic delivery
 *   revalidation committing `deliverHelp` in the same transaction.
 */
export async function orchestratePhaseGDiscovery(
  ctx: Pick<ActionCtx, 'auth' | 'runQuery' | 'runMutation'>,
  args: PhaseGDiscoveryArgs,
  adapters: PhaseGDiscoveryAdapters = {},
): Promise<PhaseGDiscoveryActionResult> {
  // M1: Preserve exact pinned-base disabled envelope (including caller's coverageThreshold!)
  // with ZERO DB reads/writes/egress when Phase G is off.
  if (!HAS_PHASE_G_CAPABILITIES || !LEARN_PHASE_G_CAPABILITIES.discoveryWaterfall) {
    return {
      ok: false,
      enabled: false,
      policyVersion: LEARN_PHASE_G_WATERFALL_POLICY_VERSION,
      coverageMet: false,
      coverageThreshold: clampCoverageThreshold(args.coverageThreshold),
      verifiedCoverageCount: 0,
      stoppedAtStage: 'exhausted_t2_fallback',
      candidates: [],
      totalCostMicroUsd: 0,
      traces: [],
      allowLabelledT2Teaching: true,
      t2FallbackNotice: createLabelledT2FallbackNotice('phase_g_disabled'),
      reason: 'phase_g_disabled',
    }
  }

  const identity = await ctx.auth.getUserIdentity()
  if (!identity) throw new Error('Learn V2 access denied')

  validateIdempotencyKey(args.idempotencyKey)

  const resolveNow = () => adapters.nowMs?.()
  const getNowMs = () => adapters.nowMs?.() ?? Date.now()
  const runDeadlineAt = getNowMs() + PHASE_G_DISCOVERY_RUN_DEADLINE_MS
  const remainingRunMs = () => Math.max(0, runDeadlineAt - getNowMs())
  const scope = normalizeActionTeachingScope(args)

  const authorizePreFlightHelp = async () => {
    return await admitActionHelp(
      ctx,
      {
        kind: 'search',
        scope: scope.kind === 'blueprint'
          ? { references: [{ kind: 'learning_void', id: scope.learningVoidId }] }
          : null,
      },
      args.idempotencyKey,
      false,
    )
  }

  const initialHelp = await authorizePreFlightHelp()
  if (initialHelp.status === 'denied') {
    return {
      ok: false,
      enabled: true,
      policyVersion: LEARN_PHASE_G_WATERFALL_POLICY_VERSION,
      coverageMet: false,
      coverageThreshold: 3,
      verifiedCoverageCount: 0,
      stoppedAtStage: 'exhausted_t2_fallback',
      candidates: [],
      totalCostMicroUsd: 0,
      traces: [],
      allowLabelledT2Teaching: false,
      t2FallbackNotice: null,
      reason: initialHelp.reasonCode,
    }
  }

  const context = await ctx.runQuery(internal.learnPhaseGSearch.prepareDiscoveryContext, {
    tokenIdentifier: identity.tokenIdentifier,
    teachingScope: scope,
    ...(resolveNow() !== undefined ? { nowMs: resolveNow() } : {}),
  }) as {
    enabled: boolean
    admitted: boolean
    reason?: string
    ledgerUnavailableReason?: string
    derivedSearchQuery?: string
    gapTerms?: string[]
    gapSpecs?: ObjectiveGapSpec[]
    coverageThreshold?: number
    orientationTopicContext?: { topicTitle: string, focus?: string, familiarity?: string }
    existingAcceptedCandidates: DiscoveryCandidate[]
    existingAcceptedExcludeUrls?: string[]
    existingAcceptedExcludeRepresentationKeys?: string[]
    acceptedSnapshotPins?: AcceptedSnapshotPin[]
    sharedPublicCandidates?: DiscoveryCandidate[]
  }

  if (!context.enabled) {
    return {
      ok: false,
      enabled: false,
      policyVersion: LEARN_PHASE_G_WATERFALL_POLICY_VERSION,
      coverageMet: false,
      coverageThreshold: clampCoverageThreshold(args.coverageThreshold),
      verifiedCoverageCount: 0,
      stoppedAtStage: 'exhausted_t2_fallback',
      candidates: [],
      totalCostMicroUsd: 0,
      traces: [],
      allowLabelledT2Teaching: true,
      t2FallbackNotice: createLabelledT2FallbackNotice('phase_g_disabled'),
      reason: 'phase_g_disabled',
    }
  }

  const coverageThreshold = context.coverageThreshold === 0
    ? 0
    : Math.max(1, Math.min(8, Math.floor(context.coverageThreshold ?? 3)))

  if (!context.admitted) {
    return {
      ok: false,
      enabled: true,
      policyVersion: LEARN_PHASE_G_WATERFALL_POLICY_VERSION,
      coverageMet: false,
      coverageThreshold,
      verifiedCoverageCount: 0,
      stoppedAtStage: 'exhausted_t2_fallback',
      candidates: [],
      totalCostMicroUsd: 0,
      traces: [],
      allowLabelledT2Teaching: false,
      t2FallbackNotice: null,
      reason: context.reason ?? 'assessment_help_denied',
    }
  }

  // A6: When no material uncovered gaps exist (`coverageThreshold === 0`),
  // stop immediately with zero outbound search / publisher fetches.
  if (coverageThreshold === 0) {
    return {
      ok: true,
      enabled: true,
      policyVersion: LEARN_PHASE_G_WATERFALL_POLICY_VERSION,
      coverageMet: true,
      coverageThreshold: 0,
      verifiedCoverageCount: 0,
      stoppedAtStage: 'existing_accepted',
      candidates: [],
      totalCostMicroUsd: 0,
      traces: [],
      allowLabelledT2Teaching: false,
      t2FallbackNotice: null,
    }
  }

  // Defense-in-depth screen on server-derived search terms (#830 Req 4, M8).
  const query = admitLearnV2PublicQuery(context.derivedSearchQuery ?? '')
  assertNoModelContextOrInterestsInRestrictedPayload('public_search', { query })
  const orientationTopicContext: T2OrientationBlockInput = {
    topicTitle: context.orientationTopicContext?.topicTitle ?? query,
    query,
    ...(context.orientationTopicContext?.focus ? { focus: context.orientationTopicContext.focus } : {}),
    ...(context.orientationTopicContext?.familiarity ? { familiarity: context.orientationTopicContext.familiarity } : {}),
    ...(args.subjectArea ? { subjectArea: args.subjectArea } : {}),
  }
  const gapTerms = context.gapTerms ?? []
  const gapSpecs = context.gapSpecs && context.gapSpecs.length > 0 ? context.gapSpecs : undefined
  const scopeKey = scopeKeyForTeachingScope(scope)
  const discoveryRunKey = await sha256Json({ idempotencyKey: args.idempotencyKey, scopeKey })

  const runWikimedia = adapters.searchWikimedia ?? searchWikimediaOpenDatabase
  const runCrossref = adapters.searchCrossref ?? searchCrossrefOpenDatabase
  const runFreeWeb = adapters.searchFreeWeb ?? searchFreeWebTier
  const runExa = adapters.searchExa ?? searchExaLite
  const getExaConfig = adapters.readExaConfig ?? (() => readExaLiteConfig(adapters.env))
  const getFreeWebConfig = adapters.readFreeWebConfig ?? (() => readFreeWebSearchConfig(adapters.env))

  let publisherFetchSeq = 0

  /**
   * #830 Req 3: Gates EVERY publisher `safeFetchSource` attempt through a
   * transactional $0 single-use permit (`provider: 'publisher_safe_fetch'`)
   * that re-verifies live scope, entitlement, account-deletion tombstone,
   * live open-assessment state, ledger status, and run budget before egress.
   */
  const verifyPublisherCandidate = async (candidate: DiscoveryCandidate): Promise<VerifiedPublisherCoverage> => {
    const remaining = remainingRunMs()
    if (remaining <= 0) {
      return { verified: false, reasonCode: 'run_deadline_exceeded' }
    }

    const fetchIndex = ++publisherFetchSeq
    const permitIdempotencyKeyHash = await sha256Json({
      idempotencyKey: args.idempotencyKey,
      provider: 'publisher_safe_fetch',
      fetchIndex,
      url: candidate.url,
    })
    const queryFingerprint = await computeKeyedQueryFingerprint({
      tokenIdentifier: identity.tokenIdentifier,
      scopeKey,
      provider: 'publisher_safe_fetch',
      normalizedQuery: query,
    })
    // A11: Durable requestFingerprint is decoupled from expiring queryFingerprint
    // so idempotency equality does not depend on expired fingerprint retention.
    const requestFingerprint = await sha256Json({
      scope,
      provider: 'publisher_safe_fetch',
      discoveryRunKey,
      url: candidate.url,
    })

    let admission: Record<string, unknown>
    try {
      admission = await ctx.runMutation(internal.learnPhaseGSearch.reserveAndSealDispatchPermit, {
        tokenIdentifier: identity.tokenIdentifier,
        teachingScope: scope,
        discoveryRunKey,
        provider: 'publisher_safe_fetch',
        idempotencyKeyHash: permitIdempotencyKeyHash,
        requestFingerprint,
        queryFingerprint,
        ...(resolveNow() !== undefined ? { nowMs: resolveNow() } : {}),
      }) as Record<string, unknown>
    }
    catch (error) {
      const reasonCode = classifyReservationAuthorityError(error)
      return {
        verified: false,
        reasonCode,
        fatalDenial: FATAL_PUBLISHER_DENIAL_REASONS.has(reasonCode),
      }
    }

    if (admission.kind !== 'admitted') {
      const reasonCode = typeof admission.reason === 'string' ? admission.reason : 'publisher_fetch_denied'
      return {
        verified: false,
        reasonCode,
        fatalDenial: FATAL_PUBLISHER_DENIAL_REASONS.has(reasonCode),
      }
    }

    const reservationId = admission.reservationId as Id<'phaseGSearchReservations'>
    const permitToken = String(admission.permitToken)
    const reservationRevision = Number(admission.revision)

    const preFetchHelp = await authorizePreFlightHelp()
    if (preFetchHelp.status === 'denied') {
      await bestEffortCancelUndispatched(ctx, {
        tokenIdentifier: identity.tokenIdentifier,
        reservationId,
        permitToken,
        reasonCode: 'assessment_help_denied',
        ...(resolveNow() !== undefined ? { nowMs: resolveNow() } : {}),
      })
      return { verified: false, reasonCode: 'assessment_help_denied', fatalDenial: true }
    }

    let dispatch: Record<string, unknown>
    try {
      dispatch = await ctx.runMutation(internal.learnPhaseGSearch.markPermitDispatched, {
        tokenIdentifier: identity.tokenIdentifier,
        reservationId,
        permitToken,
        expectedRevision: reservationRevision,
        publisherUrl: candidate.url,
        ...(resolveNow() !== undefined ? { nowMs: resolveNow() } : {}),
      }) as Record<string, unknown>
    }
    catch {
      await bestEffortCancelUndispatched(ctx, {
        tokenIdentifier: identity.tokenIdentifier,
        reservationId,
        permitToken,
        reasonCode: 'dispatch_ledger_unavailable',
        ...(resolveNow() !== undefined ? { nowMs: resolveNow() } : {}),
      })
      return { verified: false, reasonCode: 'dispatch_ledger_unavailable', fatalDenial: true }
    }

    if (dispatch.kind !== 'dispatched') {
      const reasonCode = typeof dispatch.reason === 'string' ? dispatch.reason : String(dispatch.kind)
      if (reasonCode === 'phase_g_disabled') {
        await bestEffortCancelUndispatched(ctx, {
          tokenIdentifier: identity.tokenIdentifier, reservationId, permitToken, reasonCode,
        })
      }
      return {
        verified: false,
        reasonCode,
        fatalDenial: FATAL_PUBLISHER_DENIAL_REASONS.has(reasonCode),
      }
    }

    const settlementKey = await sha256Json({
      idempotencyKey: args.idempotencyKey,
      provider: 'publisher_safe_fetch',
      fetchIndex,
      phase: 'settle',
    })

    const remainingForFetch = remainingRunMs()
    if (remainingForFetch <= 0) {
      await bestEffortSettle(ctx, {
        tokenIdentifier: identity.tokenIdentifier,
        reservationId,
        permitToken,
        settlementIdempotencyKey: settlementKey,
        outcome: 'definitive_no_charge',
        outcomeCode: 'run_deadline_exceeded',
        ...(resolveNow() !== undefined ? { nowMs: resolveNow() } : {}),
      })
      return { verified: false, reasonCode: 'run_deadline_exceeded' }
    }

    const observedUrls = new Set([candidate.url])
    const suppress = async (reason: 'rights_prohibited' | 'rights_unknown' | 'robots_denied') => {
      try {
        const result = await ctx.runMutation(internal.learnPhaseGSearch.invalidateSharedPublicSourceRights, {
          urls: [...observedUrls],
          publisherReservationId: reservationId,
          tokenIdentifier: identity.tokenIdentifier,
          reason,
          ...(scope.kind === 'folderless_first_lesson' ? { folderlessVoidId: scope.folderlessVoidId } : {}),
          ...(resolveNow() !== undefined ? { nowMs: resolveNow() } : {}),
        })
        return result.kind === 'invalidated'
      }
      catch {
        return false
      }
    }
    try {
      const observe = (url: string) => { observedUrls.add(url) }
      const fetched = await (adapters.safeFetch ?? safeFetchSource)(candidate.url, {
        deadlineMs: Math.min(DEFAULT_DEADLINE_MS, remainingForFetch), now: getNowMs,
        onSourceUrl: observe, onRobotsDenied: observe,
        phaseGWithdrawalClassification: true,
      })
      for (const url of fetched.observedUrls ?? []) observe(url)
      observe(fetched.finalUrl)

      const rightsBlocked = fetched.rights.status === 'prohibited' || fetched.rights.status === 'unknown'
      const invalidationReason = fetched.rights.status === 'prohibited'
        ? 'rights_prohibited' as const
        : 'rights_unknown' as const
      if (rightsBlocked) {
        const suppressed = await suppress(invalidationReason)
        await bestEffortSettle(ctx, {
          tokenIdentifier: identity.tokenIdentifier,
          reservationId,
          permitToken,
          settlementIdempotencyKey: settlementKey,
          outcome: 'definitive_no_charge',
          actualChargeMicroUsd: 0,
          resultCount: 0,
          outcomeCode: invalidationReason,
          ...(resolveNow() !== undefined ? { nowMs: resolveNow() } : {}),
        })
        return suppressed
          ? { verified: false, reasonCode: invalidationReason }
          : { verified: false, reasonCode: 'suppression_failed', fatalDenial: true }
      }

      // Record definitive publisher observations (including excerptless replacements
      // like permitted PDFs and mid-flight rollback corrections) against the live
      // dispatched reservation BEFORE settling or deciding cache/candidate eligibility.
      const hasExcerpt = Boolean(fetched.excerpt?.trim())
      const citationUrls = hasExcerpt ? extractInlineCitationUrlsFromExcerpt(fetched.excerpt!) : []
      let stored:
        | { kind: 'disabled' | 'rejected' | 'withdrawn' | 'observed' }
        | { kind: 'stored' | 'updated', sourceId: string, rightsRevision: number, representationKey?: string, grants: Array<{ id: string, key: string, revision: number, pathOnly?: true }> }
        | null = null
      if (typeof dispatch.observationVersion === 'number'
        && (fetched.rights.provenance === 'link_license' || fetched.rights.provenance === 'html_license')) {
        const publisher = new URL(fetched.finalUrl).hostname
        stored = await ctx.runMutation(internal.learnPhaseGSearch.storeVerifiedSharedPublicSource, {
          canonicalUrl: fetched.finalUrl,
          fetch: { observationVersion: dispatch.observationVersion, urls: [...observedUrls] },
          publisherReservationId: reservationId,
          tokenIdentifier: identity.tokenIdentifier,
          publicLocator: fetched.publicLocator,
          title: fetched.title?.trim() || deriveNeutralPublisherTitleFromUrl(fetched.finalUrl),
          publisher,
          attribution: fetched.license ? `${publisher} (${fetched.license})` : publisher,
          license: fetched.license, licenseUrl: fetched.licenseUrl,
          rightsProvenance: fetched.rights.provenance,
          rightsPolicyVersion: fetched.rights.policyVersion,
          contentHash: fetched.contentHash, contentType: fetched.contentType, verifiedExcerpt: fetched.excerpt ?? '',
          citationUrls, nowMs: resolveNow(),
        })
      }

      const storedRightsRevision = stored && 'rightsRevision' in stored ? stored.rightsRevision : undefined
      const storedRepresentationKey = stored && 'representationKey' in stored ? stored.representationKey : undefined
      const storedGrants = stored && 'grants' in stored ? stored.grants : undefined
      const eligibleCandidate = hasExcerpt && storedRightsRevision !== undefined

      await bestEffortSettle(ctx, {
        tokenIdentifier: identity.tokenIdentifier,
        reservationId,
        permitToken,
        settlementIdempotencyKey: settlementKey,
        outcome: 'charged',
        actualChargeMicroUsd: 0,
        resultCount: eligibleCandidate ? 1 : 0,
        outcomeCode: eligibleCandidate ? 'publisher_fetch_verified' : 'publisher_unverified',
        ...(resolveNow() !== undefined ? { nowMs: resolveNow() } : {}),
      })

      if (typeof dispatch.observationVersion !== 'number' || !hasExcerpt
        || (fetched.rights.provenance !== 'link_license' && fetched.rights.provenance !== 'html_license')) {
        return { verified: false, reasonCode: 'publisher_unverified' }
      }
      if (storedRightsRevision === undefined) {
        return { verified: false, reasonCode: stored?.kind === 'disabled' ? 'phase_g_disabled' : 'rights_prohibited' }
      }

      return {
        verified: true,
        finalUrl: fetched.finalUrl,
        ...(storedRepresentationKey ? { representationKey: storedRepresentationKey } : {}),
        rightsRevision: storedRightsRevision,
        grants: storedGrants,
        publicLocator: fetched.publicLocator,
        ...(fetched.title ? { title: fetched.title } : {}),
        ...(fetched.license ? { license: fetched.license } : {}),
        ...(fetched.licenseUrl ? { licenseUrl: fetched.licenseUrl } : {}),
        rightsStatus: fetched.rights.status,
        contentHash: fetched.contentHash,
        contentType: fetched.contentType,
        ...(fetched.excerpt ? { excerpt: fetched.excerpt } : {}),
        rightsProvenance: fetched.rights.provenance,
        ...(citationUrls.length > 0 ? { citationUrls } : {}),
      }
    }
    catch (error) {
      if (error instanceof SafeFetchError) {
        for (const url of error.observedUrls ?? []) observedUrls.add(url)
      }
      const code = error instanceof SafeFetchError ? error.code : 'safe_fetch_failed'
      const retryable = error instanceof SafeFetchError ? error.retryable : true
      const withdrawalReason = error instanceof SafeFetchError ? safeFetchWithdrawalReason(error.code) : null
      const suppressionFailed = withdrawalReason !== null && !await suppress(withdrawalReason)
      await bestEffortSettle(ctx, {
        tokenIdentifier: identity.tokenIdentifier,
        reservationId,
        permitToken,
        settlementIdempotencyKey: settlementKey,
        outcome: retryable ? 'ambiguous_timeout' : 'definitive_no_charge',
        outcomeCode: code,
        ...(resolveNow() !== undefined ? { nowMs: resolveNow() } : {}),
      })
      if (suppressionFailed) return { verified: false, reasonCode: 'suppression_failed', fatalDenial: true }
      return {
        verified: false,
        reasonCode: code,
        retryable,
      }
    }
  }

  const executeMeteredProviderStage = async (
    provider: 'open_database_wikimedia' | 'open_database_crossref' | 'free_web_search' | 'web_exa_lite',
    limit: number,
  ): Promise<WaterfallStageExecutionResult> => {
    // Re-read live lane capability switch right before reserving/dispatching
    // so mid-flight rollback of paidOverflowExaLite (or any lane) halts before egress.
    if (!isProviderLaneEnabled(provider)) {
      return {
        status: 'skipped',
        candidates: [],
        costMicroUsd: 0,
        reasonCode: 'provider_lane_disabled',
      }
    }
    if (remainingRunMs() <= 0) {
      return {
        status: 'denied',
        candidates: [],
        costMicroUsd: 0,
        reasonCode: 'run_deadline_exceeded',
      }
    }
    const paidProvider = provider === 'web_exa_lite'
    let exaConfig: ExaLiteConfig | undefined
    let freeWebConfig: FreeWebSearchConfig | undefined
    if (paidProvider) {
      try {
        exaConfig = getExaConfig()
      }
      catch (error) {
        return {
          status: 'unavailable',
          candidates: [],
          costMicroUsd: 0,
          reasonCode: error instanceof PhaseGAdapterError ? error.code : 'config_invalid',
        }
      }
    }
    if (provider === 'free_web_search') {
      try {
        freeWebConfig = getFreeWebConfig()
      }
      catch (error) {
        // A2: Unconfigured optional free adapter is classified as `skipped`
        // (`free_web_search_not_configured`) so eligible paid overflow is not
        // wrongly suppressed, unlike transient runtime throttles/errors.
        return {
          status: 'skipped',
          candidates: [],
          costMicroUsd: 0,
          reasonCode: error instanceof PhaseGAdapterError && error.code === 'config_invalid'
            ? 'free_web_search_not_configured'
            : (error instanceof PhaseGAdapterError ? error.code : 'config_invalid'),
        }
      }
    }

    const stageIdempotencyKeyHash = await sha256Json({ idempotencyKey: args.idempotencyKey, provider })
    const queryFingerprint = await computeKeyedQueryFingerprint({
      tokenIdentifier: identity.tokenIdentifier,
      scopeKey,
      provider,
      normalizedQuery: query,
    })
    // A11: Separate durable idempotency requestFingerprint from expiring queryFingerprint.
    const requestFingerprint = await sha256Json({
      scope,
      provider,
      discoveryRunKey,
    })

    let admission: Record<string, unknown>
    try {
      admission = await ctx.runMutation(internal.learnPhaseGSearch.reserveAndSealDispatchPermit, {
        tokenIdentifier: identity.tokenIdentifier,
        teachingScope: scope,
        discoveryRunKey,
        provider,
        idempotencyKeyHash: stageIdempotencyKeyHash,
        requestFingerprint,
        queryFingerprint,
        ...(resolveNow() !== undefined ? { nowMs: resolveNow() } : {}),
      }) as Record<string, unknown>
    }
    catch (error) {
      return {
        status: 'denied',
        candidates: [],
        costMicroUsd: 0,
        reasonCode: classifyReservationAuthorityError(error),
      }
    }

    if (admission.kind !== 'admitted') {
      const reasonCode = typeof admission.reason === 'string'
        ? admission.reason
        : admission.kind === 'replayed'
          ? 'idempotency_replayed'
          : 'reservation_denied'
      if (!paidProvider) {
        // A2: Transient free-provider throttles (cooldown / rate / concurrency / lease)
        // MUST suppress paid Exa overflow!
        if (
          reasonCode === 'provider_cooldown_active'
          || reasonCode === 'provider_rate_limited'
          || reasonCode === 'provider_concurrency_limit_reached'
          || reasonCode === 'dispatch_lease_busy'
        ) {
          return {
            status: 'throttled',
            candidates: [],
            costMicroUsd: 0,
            reasonCode,
          }
        }
        // Normal window exhaustion or unconfigured profile allows waterfall to move on.
        if (
          reasonCode === 'provider_window_exhausted'
          || reasonCode === 'provider_window_paused'
          || reasonCode === 'provider_profile_unapproved'
        ) {
          return {
            status: 'skipped',
            candidates: [],
            costMicroUsd: 0,
            reasonCode,
          }
        }
      }
      return {
        status: 'denied',
        candidates: [],
        costMicroUsd: 0,
        reasonCode,
      }
    }

    const reservationId = admission.reservationId as Id<'phaseGSearchReservations'>
    const permitToken = String(admission.permitToken)
    const reservationRevision = Number(admission.revision)
    const maxChargeMicroUsd = Number(admission.maxChargeMicroUsd ?? 0)
    const permitEndpointOrigin = typeof admission.providerEndpointOrigin === 'string'
      ? admission.providerEndpointOrigin
      : undefined
    const permitCredentialRef = typeof admission.providerCredentialRef === 'string'
      ? admission.providerCredentialRef
      : undefined
    const admittedNoChargeStatuses = Array.isArray(admission.verifiedNoChargeHttpStatuses)
      ? admission.verifiedNoChargeHttpStatuses.filter((value): value is number => typeof value === 'number')
      : []

    // M9: Verify adapter runtime endpoint origin & credential reference match the sealed permit!
    const runtimeEndpointOrigin = provider === 'web_exa_lite'
      ? (exaConfig?.endpointOrigin ?? new URL(EXA_LITE_SEARCH_ENDPOINT).origin)
      : provider === 'free_web_search'
        ? (freeWebConfig?.endpointOrigin ?? (freeWebConfig?.endpoint ? new URL(freeWebConfig.endpoint).origin : undefined))
        : provider === 'open_database_wikimedia'
          ? new URL(WIKIMEDIA_SEARCH_ENDPOINT).origin
          : new URL(CROSSREF_WORKS_ENDPOINT).origin
    const runtimeCredentialRef = provider === 'web_exa_lite'
      ? (exaConfig?.credentialRef ?? 'env:EXA_API_KEY')
      : provider === 'free_web_search'
        ? (freeWebConfig?.credentialRef ?? (freeWebConfig?.apiKey ? 'env:PHASE_G_FREE_WEB_SEARCH_API_KEY' : 'keyless'))
        : 'keyless'

    const endpointMatches = permitEndpointOrigin === undefined
      || (provider === 'free_web_search' && permitEndpointOrigin === 'https://public-search')
      || permitEndpointOrigin === runtimeEndpointOrigin
    const credentialMatches = permitCredentialRef === undefined || permitCredentialRef === runtimeCredentialRef
    if (!endpointMatches || !credentialMatches) {
      await bestEffortCancelUndispatched(ctx, {
        tokenIdentifier: identity.tokenIdentifier,
        reservationId,
        permitToken,
        reasonCode: 'provider_profile_binding_mismatch',
        ...(resolveNow() !== undefined ? { nowMs: resolveNow() } : {}),
      })
      return {
        status: 'denied',
        candidates: [],
        costMicroUsd: 0,
        reasonCode: 'provider_profile_binding_mismatch',
      }
    }

    const preDispatchHelp = await authorizePreFlightHelp()
    if (preDispatchHelp.status === 'denied') {
      await bestEffortCancelUndispatched(ctx, {
        tokenIdentifier: identity.tokenIdentifier,
        reservationId,
        permitToken,
        reasonCode: 'assessment_help_denied',
        ...(resolveNow() !== undefined ? { nowMs: resolveNow() } : {}),
      })
      return {
        status: 'denied',
        candidates: [],
        costMicroUsd: 0,
        reasonCode: 'assessment_help_denied',
      }
    }

    if (remainingRunMs() <= 0) {
      await bestEffortCancelUndispatched(ctx, {
        tokenIdentifier: identity.tokenIdentifier,
        reservationId,
        permitToken,
        reasonCode: 'run_deadline_exceeded',
        ...(resolveNow() !== undefined ? { nowMs: resolveNow() } : {}),
      })
      return {
        status: 'denied',
        candidates: [],
        costMicroUsd: 0,
        reasonCode: 'run_deadline_exceeded',
      }
    }

    if (!isProviderLaneEnabled(provider)) {
      await bestEffortCancelUndispatched(ctx, {
        tokenIdentifier: identity.tokenIdentifier,
        reservationId,
        permitToken,
        reasonCode: 'provider_lane_disabled',
        ...(resolveNow() !== undefined ? { nowMs: resolveNow() } : {}),
      })
      return {
        status: 'skipped',
        candidates: [],
        costMicroUsd: 0,
        reasonCode: 'provider_lane_disabled',
      }
    }

    let dispatch: Record<string, unknown>
    try {
      dispatch = await ctx.runMutation(internal.learnPhaseGSearch.markPermitDispatched, {
        tokenIdentifier: identity.tokenIdentifier,
        reservationId,
        permitToken,
        expectedRevision: reservationRevision,
        ...(resolveNow() !== undefined ? { nowMs: resolveNow() } : {}),
      }) as Record<string, unknown>
    }
    catch {
      await bestEffortCancelUndispatched(ctx, {
        tokenIdentifier: identity.tokenIdentifier,
        reservationId,
        permitToken,
        reasonCode: 'dispatch_ledger_unavailable',
        ...(resolveNow() !== undefined ? { nowMs: resolveNow() } : {}),
      })
      return {
        status: 'denied',
        candidates: [],
        costMicroUsd: 0,
        reasonCode: 'dispatch_ledger_unavailable',
      }
    }

    if (dispatch.kind !== 'dispatched') {
      const reasonCode = typeof dispatch.reason === 'string' ? dispatch.reason : String(dispatch.kind)
      if (reasonCode === 'phase_g_disabled') {
        await bestEffortCancelUndispatched(ctx, {
          tokenIdentifier: identity.tokenIdentifier, reservationId, permitToken, reasonCode,
        })
      }
      if (!paidProvider) {
        if (
          reasonCode === 'provider_cooldown_active'
          || reasonCode === 'provider_rate_limited'
          || reasonCode === 'provider_concurrency_limit_reached'
          || reasonCode === 'dispatch_lease_busy'
        ) {
          return {
            status: 'throttled',
            candidates: [],
            costMicroUsd: 0,
            reasonCode,
          }
        }
        if (reasonCode === 'provider_window_exhausted' || reasonCode === 'provider_window_paused') {
          return {
            status: 'skipped',
            candidates: [],
            costMicroUsd: 0,
            reasonCode,
          }
        }
      }
      return {
        status: 'denied',
        candidates: [],
        costMicroUsd: 0,
        reasonCode,
      }
    }

    const dispatchedMaxChargeMicroUsd = typeof dispatch.maxChargeMicroUsd === 'number'
      ? dispatch.maxChargeMicroUsd
      : maxChargeMicroUsd

    const verifiedNoChargeHttpStatuses = Array.isArray(dispatch.verifiedNoChargeHttpStatuses)
      ? dispatch.verifiedNoChargeHttpStatuses.filter((value): value is number => typeof value === 'number')
      : admittedNoChargeStatuses

    const settlementKey = await sha256Json({ idempotencyKey: args.idempotencyKey, provider, phase: 'settle' })
    const fallbackSettlementKey = await sha256Json({ idempotencyKey: args.idempotencyKey, provider, phase: 'settle_fallback' })

    const remainingBeforeFetch = remainingRunMs()
    if (remainingBeforeFetch <= 0 || !isProviderLaneEnabled(provider)) {
      const reasonCode = remainingBeforeFetch <= 0 ? 'run_deadline_exceeded' : 'provider_lane_disabled'
      await bestEffortSettle(ctx, {
        tokenIdentifier: identity.tokenIdentifier,
        reservationId,
        permitToken,
        settlementIdempotencyKey: settlementKey,
        outcome: 'definitive_no_charge',
        outcomeCode: reasonCode,
        ...(resolveNow() !== undefined ? { nowMs: resolveNow() } : {}),
      })
      return {
        status: 'denied',
        candidates: [],
        costMicroUsd: 0,
        reasonCode,
      }
    }

    const fetchLimit = Math.min(PHASE_G_ADAPTER_MAX_RESULTS, Math.max(limit * 2, 5))
    try {
      let candidates: DiscoveryCandidate[]
      let actualChargeMicroUsd = 0
      let estimatedChargeMicroUsd: number | undefined
      let providerRequestId: string | undefined

      if (provider === 'open_database_wikimedia') {
        const result = await runWikimedia(query, {
          limit: fetchLimit,
          timeoutMs: Math.min(WIKIMEDIA_TIMEOUT_MS, remainingBeforeFetch),
          nowMs: getNowMs(),
          ...(adapters.fetcher ? { fetcher: adapters.fetcher } : {}),
        })
        candidates = result.candidates
      }
      else if (provider === 'open_database_crossref') {
        const result = await runCrossref(query, {
          limit: fetchLimit,
          timeoutMs: Math.min(CROSSREF_TIMEOUT_MS, remainingBeforeFetch),
          nowMs: getNowMs(),
          ...(adapters.env ? { env: adapters.env } : {}),
          ...(adapters.fetcher ? { fetcher: adapters.fetcher } : {}),
        })
        candidates = result.candidates
      }
      else if (provider === 'free_web_search') {
        const result = await runFreeWeb(query, {
          config: freeWebConfig,
          limit: fetchLimit,
          timeoutMs: Math.min(FREE_WEB_SEARCH_TIMEOUT_MS, remainingBeforeFetch),
          nowMs: getNowMs(),
          ...(adapters.fetcher ? { fetcher: adapters.fetcher } : {}),
        })
        candidates = result.candidates
      }
      else {
        const result = await runExa(query, {
          config: exaConfig,
          limit: fetchLimit,
          timeoutMs: Math.min(EXA_LITE_TIMEOUT_MS, remainingBeforeFetch),
          maxChargeMicroUsd: dispatchedMaxChargeMicroUsd,
          verifiedNoChargeHttpStatuses,
          nowMs: getNowMs(),
          ...(adapters.fetcher ? { fetcher: adapters.fetcher } : {}),
        })
        candidates = result.candidates
        actualChargeMicroUsd = result.actualChargeMicroUsd
        estimatedChargeMicroUsd = result.estimatedChargeMicroUsd
        providerRequestId = result.requestId
      }

      const settled = await bestEffortSettle(ctx, {
        tokenIdentifier: identity.tokenIdentifier,
        reservationId,
        permitToken,
        settlementIdempotencyKey: settlementKey,
        outcome: 'charged',
        actualChargeMicroUsd,
        ...(estimatedChargeMicroUsd !== undefined ? { estimatedChargeMicroUsd } : {}),
        ...(providerRequestId ? { providerRequestId } : {}),
        resultCount: candidates.length,
        ...(resolveNow() !== undefined ? { nowMs: resolveNow() } : {}),
      })

      if (!settled) {
        await bestEffortSettle(ctx, {
          tokenIdentifier: identity.tokenIdentifier,
          reservationId,
          permitToken,
          settlementIdempotencyKey: fallbackSettlementKey,
          outcome: 'ambiguous_timeout',
          outcomeCode: 'settlement_unavailable',
          ...(resolveNow() !== undefined ? { nowMs: resolveNow() } : {}),
        })
        return {
          status: 'denied',
          candidates: [],
          costMicroUsd: maxChargeMicroUsd,
          reasonCode: 'settlement_unavailable',
        }
      }

      return {
        status: 'ok',
        candidates,
        costMicroUsd: Number(settled.settledMicroUsd ?? actualChargeMicroUsd),
      }
    }
    catch (error) {
      const outcome = error instanceof PhaseGAdapterError ? error.outcomeKind : 'ambiguous_timeout'
      const code = error instanceof PhaseGAdapterError ? error.code : 'provider_outcome_unknown'
      const retryAfterMs = error instanceof PhaseGAdapterError ? error.retryAfterMs : undefined

      await bestEffortSettle(ctx, {
        tokenIdentifier: identity.tokenIdentifier,
        reservationId,
        permitToken,
        settlementIdempotencyKey: settlementKey,
        outcome,
        outcomeCode: code,
        ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
        ...(resolveNow() !== undefined ? { nowMs: resolveNow() } : {}),
      })

      if (paidProvider) {
        return {
          status: 'denied',
          candidates: [],
          costMicroUsd: outcome === 'definitive_no_charge' ? 0 : maxChargeMicroUsd,
          reasonCode: code,
        }
      }

      return {
        status: 'unavailable',
        candidates: [],
        costMicroUsd: 0,
        reasonCode: code,
      }
    }
  }

  const executors: DiscoveryWaterfallExecutors = {
    existing_accepted: () => ({
      status: 'ok',
      candidates: context.existingAcceptedCandidates,
      costMicroUsd: 0,
    }),
    shared_public_source: context.ledgerUnavailableReason
      ? () => ({
          status: 'denied',
          candidates: [],
          costMicroUsd: 0,
          reasonCode: context.ledgerUnavailableReason,
        })
      : LEARN_PHASE_G_CAPABILITIES.sharedPublicSourceCache
        ? () => ({
            status: 'ok',
            candidates: context.sharedPublicCandidates ?? [],
            costMicroUsd: 0,
          })
        : () => ({ status: 'skipped', candidates: [], costMicroUsd: 0, reasonCode: 'shared_public_source_disabled' }),
    curated_oer_catalog: context.ledgerUnavailableReason
      ? () => ({
          status: 'denied',
          candidates: [],
          costMicroUsd: 0,
          reasonCode: context.ledgerUnavailableReason,
        })
      : LEARN_PHASE_G_CAPABILITIES.curatedOerCatalog
        ? ({ query: stageQuery, remainingNeeded, existingUrls }) => ({
            status: 'ok',
            candidates: matchCuratedOerCatalog(stageQuery, {
              maxResults: Math.min(12, Math.max(remainingNeeded * 2, 5)),
              subjectArea: args.subjectArea,
              excludeUrls: existingUrls,
            }),
            costMicroUsd: 0,
          })
        : () => ({ status: 'skipped', candidates: [], costMicroUsd: 0, reasonCode: 'curated_oer_disabled' }),
    ...(LEARN_PHASE_G_CAPABILITIES.nominatedUrlDiscovery
      ? {
          // A10 & M4: Strictly server-side deterministic URL nomination (never trusts raw
          // client URLs) with neutral host-based placeholder titles (never query-derived text!).
          // Every nominated candidate MUST pass the $0 single-use `publisher_safe_fetch` permit.
          nominated_url: async ({ query: stageQuery, gapTerms: stageGapTerms, remainingNeeded, existingUrls }) => {
            const limit = Math.min(4, Math.max(remainingNeeded * 2, 2))
            const rawNominations = adapters.nominateUrls
              ? await adapters.nominateUrls({ query: stageQuery, gapTerms: stageGapTerms, limit })
              : nominateServerDiscoveryUrls({
                  query: stageQuery,
                  gapTerms: stageGapTerms,
                  subjectArea: args.subjectArea,
                  limit,
                })
            const candidates: DiscoveryCandidate[] = []
            for (let index = 0; index < rawNominations.length; index++) {
              const entry = rawNominations[index]!
              const canonical = canonicalizeDiscoveryUrl(entry.url)
              if (!canonical || existingUrls.has(canonical)) continue
              const host = new URL(canonical).hostname
              const neutralTitle = entry.title?.trim() || deriveNeutralPublisherTitleFromUrl(canonical)
              candidates.push({
                id: `nominated:${index}:${host}`,
                title: neutralTitle,
                url: canonical,
                snippet: neutralTitle,
                lane: 'nominated_url',
                provenanceTier: 'T1',
                rightsStatus: 'unknown',
                attribution: host,
                publisher: host,
                costMicroUsd: 0,
              })
            }
            return {
              status: 'ok',
              candidates,
              costMicroUsd: 0,
            }
          },
        }
      : {}),
    ...(LEARN_PHASE_G_CAPABILITIES.citationHopDiscovery
      ? {
          citation_hop: ({ verifiedCandidates, existingUrls }) => {
            const hopUrls: string[] = []
            const seen = new Set<string>(existingUrls)
            for (const verified of verifiedCandidates) {
              const extracted = [
                ...(verified.citationUrls ?? []),
                ...(adapters.extractCitationUrls ? adapters.extractCitationUrls(verified) : []),
              ]
              for (const rawUrl of extracted) {
                const canonical = canonicalizeDiscoveryUrl(rawUrl)
                if (!canonical || seen.has(canonical)) continue
                seen.add(canonical)
                hopUrls.push(canonical)
                if (hopUrls.length >= 4) break
              }
              if (hopUrls.length >= 4) break
            }
            const candidates: DiscoveryCandidate[] = hopUrls.map((canonical, index) => {
              const host = new URL(canonical).hostname
              // M4: Never synthesize query-derived titles for citation-hop candidates.
              const neutralTitle = deriveNeutralPublisherTitleFromUrl(canonical)
              return {
                id: `citation:${index}:${host}`,
                title: neutralTitle,
                url: canonical,
                snippet: neutralTitle,
                lane: 'citation_hop',
                provenanceTier: 'T1',
                rightsStatus: 'unknown',
                attribution: host,
                publisher: host,
                costMicroUsd: 0,
              }
            })
            return {
              status: 'ok',
              candidates,
              costMicroUsd: 0,
            }
          },
        }
      : {}),
    ...(LEARN_PHASE_G_CAPABILITIES.openDatabaseWikimedia
      ? { open_database_wikimedia: ({ remainingNeeded }) => executeMeteredProviderStage('open_database_wikimedia', remainingNeeded) }
      : {}),
    ...(LEARN_PHASE_G_CAPABILITIES.openDatabaseCrossref
      ? { open_database_crossref: ({ remainingNeeded }) => executeMeteredProviderStage('open_database_crossref', remainingNeeded) }
      : {}),
    ...(LEARN_PHASE_G_CAPABILITIES.freeWebSearch
      ? { free_web_search: ({ remainingNeeded }) => executeMeteredProviderStage('free_web_search', remainingNeeded) }
      : {}),
    ...(LEARN_PHASE_G_CAPABILITIES.paidOverflowExaLite
      ? { web_exa_lite: ({ remainingNeeded }) => executeMeteredProviderStage('web_exa_lite', remainingNeeded) }
      : {}),
  }

  const waterfall = await runDiscoveryWaterfall(
    {
      query,
      gapTerms,
      ...(gapSpecs ? { gapSpecs } : {}),
      requireObjectiveGapRelevance: true,
      coverageThreshold,
      subjectArea: args.subjectArea,
      verifyPublisherCandidate,
      initialExcludeUrls: context.existingAcceptedExcludeUrls,
      initialExcludeRepresentationKeys: context.existingAcceptedExcludeRepresentationKeys,
      maxPublisherFetchesPerStage: PHASE_G_MAX_PUBLISHER_FETCHES_PER_STAGE,
      maxPublisherFetchAttempts: PHASE_G_MAX_PUBLISHER_FETCHES_PER_RUN,
      runDeadlineAt,
      nowMs: getNowMs,
    },
    executors,
  )

  const denialReason = waterfall.t2FallbackNotice?.reason
  if (denialReason && NO_T2_FALLBACK_REASONS.has(denialReason)) {
    return {
      ok: false,
      enabled: true,
      policyVersion: waterfall.policyVersion,
      coverageMet: false,
      coverageThreshold: waterfall.coverageThreshold,
      verifiedCoverageCount: 0,
      stoppedAtStage: waterfall.stoppedAtStage,
      candidates: [],
      totalCostMicroUsd: waterfall.totalCostMicroUsd,
      traces: waterfall.traces,
      allowLabelledT2Teaching: false,
      t2FallbackNotice: null,
      reason: denialReason,
    }
  }

  // #830 Req 5 & A4: Atomic delivery revalidation, `deliverHelp`, AND folderless T1
  // candidate persistence in ONE Convex mutation transaction!
  const deadlineExceededBeforeCommit = remainingRunMs() <= 0
  const persistableFolderlessT1 = scope.kind === 'folderless_first_lesson' && !deadlineExceededBeforeCommit
    ? waterfall.candidates
        .filter(candidate =>
          candidate.provenanceTier === 'T1'
          && candidate.publisherFetchVerified === true
          && candidate.rightsStatus === 'permitted'
          && Boolean(candidate.verifiedContentHash?.trim())
          && Boolean(candidate.verifiedExcerpt?.trim())
          && candidate.verifiedContentType !== undefined)
        .map(candidate => ({
          canonicalUrl: candidate.url,
          ...(candidate.representationKey ? { representationKey: candidate.representationKey } : {}),
          rightsRevision: candidate.rightsRevision,
          grants: candidate.grants, cachePin: candidate.cachePin,
          publicLocator: candidate.publicLocator ?? candidate.url,
          title: candidate.verifiedTitle ?? candidate.title,
          attribution: candidate.attribution,
          ...(candidate.publisher ? { publisher: candidate.publisher } : {}),
          ...(candidate.license ? { license: candidate.license } : {}),
          ...(candidate.licenseUrl ? { licenseUrl: candidate.licenseUrl } : {}),
          rightsStatus: candidate.rightsStatus as 'permitted' | 'unknown',
          ...(candidate.verifiedRightsProvenance && candidate.verifiedRightsProvenance !== 'noarchive'
            ? { rightsProvenance: candidate.verifiedRightsProvenance }
            : {}),
          verifiedContentHash: candidate.verifiedContentHash!,
          verifiedContentType: candidate.verifiedContentType!,
          verifiedExcerpt: candidate.verifiedExcerpt!,
        }))
    : undefined

  // Check every web candidate not already covered by a snapshot or a pending write.
  const pendingReprKeys = new Set(
    persistableFolderlessT1
      ?.map(row => row.representationKey)
      .filter((key): key is string => typeof key === 'string'),
  )
  const pendingUrls = new Set(persistableFolderlessT1?.map(row => row.canonicalUrl))
  const candidatePins = waterfall.candidates
    .filter(candidate => candidate.sourceKind !== 'folder_document'
      && !(scope.kind === 'blueprint' && candidate.lane === 'existing_accepted')
      && (candidate.folderlessSourceId !== undefined
        || (candidate.representationKey ? !pendingReprKeys.has(candidate.representationKey) : !pendingUrls.has(candidate.url))))
    .map(candidate => ({
      canonicalUrl: candidate.url,
      ...(candidate.representationKey ? { representationKey: candidate.representationKey } : {}),
      rightsRevision: candidate.rightsRevision,
      verifiedContentHash: candidate.verifiedContentHash,
      grants: candidate.grants,
      cachePin: candidate.cachePin,
      ...(candidate.folderlessSourceId
        ? { folderlessSourceId: candidate.folderlessSourceId as Id<'phaseGFolderlessSources'> }
        : {}),
    }))
  const deliveredSnapshots = new Set(waterfall.candidates.map(candidate => candidate.sourceSnapshotId))

  const deliveryAuthority = await ctx.runMutation(internal.learnPhaseGSearch.commitDiscoveryDeliveryAuthority, {
    tokenIdentifier: identity.tokenIdentifier,
    teachingScope: scope,
    idempotencyKey: args.idempotencyKey,
    acceptedSnapshotPins: (context.acceptedSnapshotPins ?? []).filter(pin => deliveredSnapshots.has(pin.sourceSnapshotId)),
    ...(candidatePins.length > 0 ? { candidatePins } : {}),
    deliverHelp: !deadlineExceededBeforeCommit && waterfall.candidates.length > 0,
    ...(scope.kind === 'folderless_first_lesson' && !deadlineExceededBeforeCommit
      ? {
          folderlessDelivery: {
            stage: waterfall.verifiedCoverageCount > 0 ? 'lesson' as const : 'not-measurable' as const,
            candidates: persistableFolderlessT1 ?? [],
          },
        }
      : {}),
    deadlineAt: runDeadlineAt,
    ...(resolveNow() !== undefined ? { nowMs: resolveNow() } : {}),
  }) as {
    admitted: boolean
    reason?: string
    persistedFolderlessSources?: Array<{
      canonicalUrl: string
      representationKey?: string
      publicSourceId: string
      sourceId: Id<'phaseGFolderlessSources'>
      revision: number
    }>
    suppressedCanonicalUrls?: string[]
    suppressedRepresentationKeys?: string[]
    suppressedFolderlessSourceIds?: string[]
  }

  if (!deliveryAuthority.admitted && deliveryAuthority.reason !== 'run_deadline_exceeded') {
    return {
      ok: false,
      enabled: true,
      policyVersion: waterfall.policyVersion,
      coverageMet: false,
      coverageThreshold: waterfall.coverageThreshold,
      verifiedCoverageCount: 0,
      stoppedAtStage: 'exhausted_t2_fallback',
      candidates: [],
      totalCostMicroUsd: waterfall.totalCostMicroUsd,
      traces: waterfall.traces,
      allowLabelledT2Teaching: false,
      t2FallbackNotice: null,
      t2OrientationBlock: null,
      reason: deliveryAuthority.reason ?? 'scope_changed_before_delivery',
    }
  }

  const deadlineExceededBeforeDelivery = deliveryAuthority.reason === 'run_deadline_exceeded' || remainingRunMs() <= 0
  if (deadlineExceededBeforeDelivery) {
    const notice = createLabelledT2FallbackNotice('run_deadline_exceeded')
    return {
      ok: true,
      enabled: true,
      policyVersion: waterfall.policyVersion,
      coverageMet: false,
      coverageThreshold: waterfall.coverageThreshold,
      verifiedCoverageCount: 0,
      stoppedAtStage: 'exhausted_t2_fallback',
      candidates: [],
      totalCostMicroUsd: waterfall.totalCostMicroUsd,
      traces: waterfall.traces,
      allowLabelledT2Teaching: true,
      t2FallbackNotice: notice,
      t2OrientationBlock: buildT2OrientationBlock(orientationTopicContext),
      orientationTopicContext,
      reason: 'run_deadline_exceeded',
    }
  }

  // A withdrawal can land after verification but before the delivery transaction.
  const suppressedUrls = new Set(deliveryAuthority.suppressedCanonicalUrls ?? [])
  const suppressedReprKeys = new Set(deliveryAuthority.suppressedRepresentationKeys ?? [])
  const suppressedFolderlessIds = new Set(deliveryAuthority.suppressedFolderlessSourceIds ?? [])
  const hasSuppressions = suppressedUrls.size > 0 || suppressedReprKeys.size > 0 || suppressedFolderlessIds.size > 0
  const allowed = !hasSuppressions ? waterfall.candidates : waterfall.candidates.filter((candidate) => {
    if (candidate.sourceKind === 'folder_document') return true
    if (candidate.folderlessSourceId && suppressedFolderlessIds.has(candidate.folderlessSourceId)) return false
    if (candidate.representationKey) return !suppressedReprKeys.has(candidate.representationKey)
    const url = deriveCanonicalRepresentationUrl(candidate.url)
    return !url || !suppressedUrls.has(url)
  })

  // #845 Item #6: For folderless first-lesson scope, returned candidates MUST come
  // strictly from committed source handles (`persistedFolderlessSources` plus
  // already-persisted non-suppressed `existing_accepted` folderless sources).
  // Never return unpersisted T1 candidates dropped by the 12-source cap,
  // duplicate content hash, or rights suppression.
  let finalCandidates: DiscoveryCandidate[]
  if (scope.kind === 'folderless_first_lesson') {
    type PersistedEntry = NonNullable<typeof deliveryAuthority.persistedFolderlessSources>[number]
    const persistedByReprKey = new Map<string, PersistedEntry>()
    const persistedByUrl = new Map<string, PersistedEntry>()
    for (const row of deliveryAuthority.persistedFolderlessSources ?? []) {
      if (typeof row.representationKey === 'string') {
        persistedByReprKey.set(row.representationKey, row)
      }
      persistedByUrl.set(row.canonicalUrl, row)
    }
    const seenCommittedSourceIds = new Set<string>()
    finalCandidates = []
    for (const candidate of allowed) {
      if (candidate.folderlessSourceId !== undefined) {
        if (seenCommittedSourceIds.has(candidate.folderlessSourceId)) continue
        seenCommittedSourceIds.add(candidate.folderlessSourceId)
        finalCandidates.push(candidate)
        continue
      }
      const persisted = (candidate.representationKey ? persistedByReprKey.get(candidate.representationKey) : undefined)
        ?? persistedByUrl.get(candidate.url)
      if (!persisted) continue
      const committedId = String(persisted.sourceId)
      if (seenCommittedSourceIds.has(committedId)) continue
      seenCommittedSourceIds.add(committedId)
      finalCandidates.push({
        ...candidate,
        publicSourceId: persisted.publicSourceId,
        folderlessSourceId: committedId,
        sourceRevision: persisted.revision,
      })
    }
  }
  else {
    finalCandidates = allowed
  }

  const coveredGapIds = [...new Set(finalCandidates.flatMap(candidate => candidate.coveredGapIds ?? []))]
  const verifiedCoverageCount = finalCandidates.length
  const coverageMet = verifiedCoverageCount >= waterfall.coverageThreshold
    && (!gapSpecs || coveredGapIds.length >= Math.min(gapSpecs.length, waterfall.coverageThreshold))
  const allowLabelledT2Teaching = !coverageMet

  let effectiveFallbackReason: string | undefined
  let t2FallbackNotice: LabelledT2FallbackNotice | null = null
  if (!coverageMet) {
    if (waterfall.t2FallbackNotice) {
      effectiveFallbackReason = deriveEffectiveFallbackReason(waterfall.t2FallbackNotice.reason, waterfall.traces)
      t2FallbackNotice = effectiveFallbackReason === waterfall.t2FallbackNotice.reason
        ? waterfall.t2FallbackNotice
        : createLabelledT2FallbackNotice(effectiveFallbackReason)
    }
    else if (hasSuppressions) {
      effectiveFallbackReason = 'rights_prohibited'
      t2FallbackNotice = createLabelledT2FallbackNotice(effectiveFallbackReason)
    }
    else {
      effectiveFallbackReason = deriveEffectiveFallbackReason('discovery_waterfall_exhausted', waterfall.traces)
      t2FallbackNotice = createLabelledT2FallbackNotice(effectiveFallbackReason)
    }
  }

  return {
    ok: true,
    enabled: true,
    ...waterfall,
    coverageMet,
    verifiedCoverageCount,
    ...(gapSpecs ? { coveredGapIds } : {}),
    allowLabelledT2Teaching,
    t2FallbackNotice,
    t2OrientationBlock: allowLabelledT2Teaching ? buildT2OrientationBlock(orientationTopicContext) : null,
    orientationTopicContext,
    ...(effectiveFallbackReason !== undefined ? { reason: effectiveFallbackReason } : {}),
    candidates: finalCandidates,
  }
}

export const discoverSources = action({
  args: {
    teachingScope: v.optional(phaseGTeachingScopeValidator),
    // M1: Retained optional pinned-base legacy args for exact off-mode compatibility.
    learningVoidId: v.optional(v.id('learningVoids')),
    blueprintRevisionId: v.optional(v.id('learnBlueprintRevisions')),
    expectedVoidRevision: v.optional(v.number()),
    expectedBlueprintRecordRevision: v.optional(v.number()),
    objectiveId: v.optional(v.id('learnObjectives')),
    query: v.optional(v.string()),
    coverageThreshold: v.optional(v.number()),
    idempotencyKey: v.string(),
    subjectArea: subjectAreaValidator,
  },
  handler: async (ctx, args) => await projectPhaseGDiscoveryResultForClient(await orchestratePhaseGDiscovery(ctx, args)),
})

const VERIFIED_BLOCK_ID_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/u
const SHA256_RECEIPT_PATTERN = /^sha256:[a-f0-9]{64}$/u

function tokenizeForEntailment(text: string): string[] {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, ' ')
    .trim()
    .split(/\s+/u)
    .filter(token => token.length >= 2)
}

function extractEntailedGroundingClaims(verifiedExcerpt: string): string[] {
  const normalized = verifiedExcerpt.normalize('NFKC').replace(/\s+/gu, ' ').trim()
  if (normalized.length < 12) return []
  const excerptTokens = new Set(tokenizeForEntailment(normalized))
  if (excerptTokens.size < 3) return []

  const rawSegments = normalized
    .split(/(?<=[.!?])\s+|\n+/u)
    .map(segment => segment.trim())
    .filter(segment => segment.length >= 12)
  const candidates = rawSegments.length > 0 ? rawSegments : [normalized]

  const verifiedClaims: string[] = []
  for (const segment of candidates) {
    const claimTokens = tokenizeForEntailment(segment)
    if (claimTokens.length < 3) continue
    if (claimTokens.every(token => excerptTokens.has(token))) {
      verifiedClaims.push(segment.slice(0, 320))
      if (verifiedClaims.length >= 3) break
    }
  }
  if (verifiedClaims.length === 0) {
    verifiedClaims.push(normalized.slice(0, 320))
  }
  return verifiedClaims
}

export async function verifyFolderlessSourceEntailment(input: {
  canonicalUrl: string
  publicSourceId: string
  verifiedContentHash: string
  verifiedExcerpt: string
}): Promise<
  | {
      ok: true
      verifiedTeachingBlockId: string
      entailmentReceiptHash: string
      verifiedClaims: string[]
    }
  | {
      ok: false
      reason: string
    }
> {
  const normalizedHash = input.verifiedContentHash.trim()
  const normalizedExcerpt = input.verifiedExcerpt.normalize('NFKC').replace(/\s+/gu, ' ').trim()
  if (!normalizedHash || !normalizedExcerpt) {
    return { ok: false, reason: 'missing_verified_evidence' }
  }
  const verifiedClaims = extractEntailedGroundingClaims(normalizedExcerpt)
  if (verifiedClaims.length === 0) {
    return { ok: false, reason: 'insufficient_entailable_claims' }
  }

  const excerptDigest = await sha256Json({ excerpt: normalizedExcerpt })
  const entailmentReceiptHash = await sha256Json({
    policyVersion: LEARN_PHASE_G_PROVENANCE_POLICY_VERSION,
    canonicalUrl: input.canonicalUrl,
    verifiedContentHash: normalizedHash,
    excerptDigest,
    verifiedClaims,
  })
  const handleSuffix = input.publicSourceId.replace(/^cand:/u, '').replace(/[^A-Za-z0-9_-]/gu, '').slice(0, 24) || 'src'
  const verifiedTeachingBlockId = `t0-block-${handleSuffix}-${entailmentReceiptHash.slice(7, 23)}`
  if (!VERIFIED_BLOCK_ID_PATTERN.test(verifiedTeachingBlockId) || !SHA256_RECEIPT_PATTERN.test(entailmentReceiptHash)) {
    return { ok: false, reason: 'invalid_entailment_receipt' }
  }
  return {
    ok: true,
    verifiedTeachingBlockId,
    entailmentReceiptHash,
    verifiedClaims,
  }
}

/**
 * #845 Item #3: Server-side T0 block entailment verification scheduled by
 * `promoteDiscoveredSourceToT0`. Re-checks live authority, revision, content
 * hash, rights withdrawal, open assessment, and account deletion before
 * publishing `hasEntailmentVerifiedT0Block: true` via `markFolderlessSourceBlockVerified`.
 * Short-circuits with ZERO DB reads when `HAS_PHASE_G_CAPABILITIES === false`.
 */
export const verifyPromotedFolderlessSourceBlock = internalAction({
  args: {
    tokenIdentifier: v.string(),
    folderlessVoidId: v.id('phaseGFolderlessVoids'),
    sourceId: v.id('phaseGFolderlessSources'),
    publicSourceId: v.string(),
    expectedSourceRevision: v.number(),
    expectedContentHash: v.string(),
    nowMs: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    if (!HAS_PHASE_G_CAPABILITIES || !LEARN_PHASE_G_CAPABILITIES.discoveryWaterfall) {
      return {
        ok: false as const,
        enabled: false as const,
        verified: false as const,
        reason: 'phase_g_disabled' as const,
      }
    }

    const input = await ctx.runQuery(internal.learnPhaseGEmptyKb.getFolderlessSourceVerificationInput, {
      tokenIdentifier: args.tokenIdentifier,
      folderlessVoidId: args.folderlessVoidId,
      sourceId: args.sourceId,
      publicSourceId: args.publicSourceId,
      expectedSourceRevision: args.expectedSourceRevision,
      expectedContentHash: args.expectedContentHash,
      ...(args.nowMs !== undefined ? { nowMs: args.nowMs } : {}),
    }) as
      | { ok: false, enabled: boolean, reason: string }
      | {
          ok: true
          enabled: true
          folderlessVoidId: Id<'phaseGFolderlessVoids'>
          sourceId: Id<'phaseGFolderlessSources'>
          publicSourceId: string
          expectedSourceRevision: number
          canonicalUrl: string
          title: string
          attribution: string
          verifiedContentHash: string
          verifiedExcerpt: string
          voidTitle: string
          voidFocus: string
        }

    if (!input.ok) {
      return {
        ok: false as const,
        enabled: input.enabled,
        verified: false as const,
        reason: input.reason,
      }
    }

    const entailment = await verifyFolderlessSourceEntailment({
      canonicalUrl: input.canonicalUrl,
      publicSourceId: input.publicSourceId,
      verifiedContentHash: input.verifiedContentHash,
      verifiedExcerpt: input.verifiedExcerpt,
    })
    if (!entailment.ok) {
      return {
        ok: false as const,
        enabled: true as const,
        verified: false as const,
        reason: entailment.reason,
      }
    }

    try {
      const committed = await ctx.runMutation(internal.learnPhaseGEmptyKb.markFolderlessSourceBlockVerified, {
        tokenIdentifier: args.tokenIdentifier,
        folderlessVoidId: input.folderlessVoidId,
        sourceId: input.sourceId,
        publicSourceId: input.publicSourceId,
        expectedSourceRevision: input.expectedSourceRevision,
        expectedContentHash: input.verifiedContentHash,
        verifiedTeachingBlockId: entailment.verifiedTeachingBlockId,
        entailmentReceiptHash: entailment.entailmentReceiptHash,
        ...(args.nowMs !== undefined ? { nowMs: args.nowMs } : {}),
      }) as {
        enabled: boolean
        verified: boolean
        reason?: string
        sourceRevision?: number
        voidRevision?: number
        verifiedTeachingBlockId?: string
      }

      if (!committed.enabled || !committed.verified) {
        return {
          ok: false as const,
          enabled: committed.enabled,
          verified: false as const,
          reason: committed.reason ?? 'verification_not_committed',
        }
      }
      return {
        ok: true as const,
        enabled: true as const,
        verified: true as const,
        sourceId: input.sourceId,
        publicSourceId: input.publicSourceId,
        sourceRevision: committed.sourceRevision,
        voidRevision: committed.voidRevision,
        verifiedTeachingBlockId: committed.verifiedTeachingBlockId,
      }
    }
    catch (error) {
      const message = error instanceof Error ? error.message.toLowerCase() : ''
      const reason = message.includes('assessment')
        ? 'assessment_help_denied'
        : message.includes('account deletion')
          ? 'account_deletion_active'
          : message.includes('revision conflict')
            ? 'revision_mismatch'
            : message.includes('content hash conflict')
              ? 'content_hash_mismatch'
              : message.includes('only accepted t0')
                ? 'source_not_t0'
                : message.includes('active verified evidence')
                  ? 'rights_withdrawn'
                  : 'verification_commit_denied'
      return {
        ok: false as const,
        enabled: true as const,
        verified: false as const,
        reason,
      }
    }
  },
})
