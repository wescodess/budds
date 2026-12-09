"use node"

import { v } from 'convex/values'
import { internal } from './_generated/api'
import type { Id } from './_generated/dataModel'
import { action, type ActionCtx } from './_generated/server'
import {
  HAS_PHASE_G_CAPABILITIES,
  LEARN_PHASE_G_CAPABILITIES,
  LEARN_PHASE_G_WATERFALL_POLICY_VERSION,
} from '../shared/learn-phase-g-capabilities'
import {
  createLabelledT2FallbackNotice,
  matchCuratedOerCatalog,
  PHASE_G_DISCOVERY_RUN_DEADLINE_MS,
  PHASE_G_MAX_PUBLISHER_FETCHES_PER_RUN,
  PHASE_G_MAX_PUBLISHER_FETCHES_PER_STAGE,
  runDiscoveryWaterfall,
  type CuratedOerSubjectArea,
  type DiscoveryCandidate,
  type DiscoveryWaterfallExecutors,
  type LabelledT2FallbackNotice,
  type VerifiedPublisherCoverage,
  type WaterfallStageExecutionResult,
  type WaterfallStageTrace,
} from '../shared/learn-phase-g-discovery'
import { assertNoModelContextOrInterestsInRestrictedPayload } from '../shared/learn-v2-learner-brief'
import { admitLearnV2PublicQuery } from '../server/utils/learn-v2-public-query'
import {
  CROSSREF_TIMEOUT_MS,
  EXA_LITE_TIMEOUT_MS,
  PhaseGAdapterError,
  PHASE_G_ADAPTER_MAX_RESULTS,
  readExaLiteConfig,
  searchCrossrefOpenDatabase,
  searchExaLite,
  searchWikimediaOpenDatabase,
  WIKIMEDIA_TIMEOUT_MS,
  type ExaLiteConfig,
  type FetchLike,
} from '../server/utils/learn-phase-g-adapters'
import {
  DEFAULT_DEADLINE_MS,
  SafeFetchError,
  safeFetchSource,
  type SafeFetchResult,
} from '../server/utils/learn-v2-safe-fetch'
import { admitActionHelp } from './lib/learnV2HelpActions'

export type PhaseGDiscoveryArgs = {
  learningVoidId: Id<'learningVoids'>
  blueprintRevisionId: Id<'learnBlueprintRevisions'>
  expectedVoidRevision: number
  expectedBlueprintRecordRevision: number
  query: string
  idempotencyKey: string
  coverageThreshold?: number
  subjectArea?: CuratedOerSubjectArea
}

export type PhaseGDiscoveryAdapters = {
  fetcher?: FetchLike
  env?: Record<string, string | undefined>
  readExaConfig?: () => ExaLiteConfig
  searchWikimedia?: typeof searchWikimediaOpenDatabase
  searchCrossref?: typeof searchCrossrefOpenDatabase
  searchExa?: typeof searchExaLite
  safeFetch?: (url: string, options?: { deadlineMs?: number, now?: () => number }) => Promise<SafeFetchResult>
  nowMs?: () => number
}

export type PhaseGDiscoveryActionResult = {
  ok: boolean
  enabled: boolean
  policyVersion: typeof LEARN_PHASE_G_WATERFALL_POLICY_VERSION
  coverageMet: boolean
  coverageThreshold: number
  verifiedCoverageCount: number
  stoppedAtStage: string
  candidates: DiscoveryCandidate[]
  totalCostMicroUsd: number
  traces: WaterfallStageTrace[]
  allowLabelledT2Teaching: boolean
  t2FallbackNotice: LabelledT2FallbackNotice | null
  reason?: string
}

export type PhaseGClientDiscoveryReason =
  | 'phase_g_disabled'
  | 'assessment_help_denied'
  | 'discovery_unavailable'
  | 'discovery_exhausted'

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
}

export type PhaseGClientDiscoveryResult = {
  ok: boolean
  enabled: boolean
  policyVersion: typeof LEARN_PHASE_G_WATERFALL_POLICY_VERSION
  coverageMet: boolean
  coverageThreshold: number
  verifiedCoverageCount: number
  candidates: PhaseGClientDiscoveryCandidate[]
  allowLabelledT2Teaching: boolean
  t2FallbackNotice: (Omit<LabelledT2FallbackNotice, 'reason'> & { reason: PhaseGClientDiscoveryReason }) | null
  reason?: PhaseGClientDiscoveryReason
}

function toLearnerSafeReason(reason: string | undefined): PhaseGClientDiscoveryReason {
  if (reason === 'phase_g_disabled') return 'phase_g_disabled'
  if (reason === 'assessment_help_denied' || reason === 'test_open') return 'assessment_help_denied'
  if (reason === 'discovery_waterfall_exhausted' || reason === 'run_deadline_exceeded') return 'discovery_exhausted'
  return 'discovery_unavailable'
}

function toSafePublicLocator(candidate: DiscoveryCandidate): string {
  if (candidate.lane === 'existing_accepted') {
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
 * Learner-facing allowlisted projection (#642 Condition 3, #482 Item 7, Learn Standard #12):
 * Strictly strips provider lanes, provider request references, billing amounts,
 * diagnostic traces, scores, and global/cross-learner ledger reason codes.
 */
export async function projectPhaseGDiscoveryResultForClient(
  result: PhaseGDiscoveryActionResult,
): Promise<PhaseGClientDiscoveryResult> {
  const candidates: PhaseGClientDiscoveryCandidate[] = await Promise.all(
    result.candidates.map(async (candidate, index) => {
      const idHash = (await sha256Json({ id: candidate.id, url: candidate.url, index })).slice(7, 23)
      return {
        id: `cand:${idHash}`,
        title: candidate.title,
        url: toSafePublicLocator(candidate),
        snippet: candidate.snippet,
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
      }
    }),
  )

  const safeFallbackNotice = result.t2FallbackNotice
    ? {
        ...result.t2FallbackNotice,
        reason: toLearnerSafeReason(result.t2FallbackNotice.reason),
      }
    : null

  return {
    ok: result.ok,
    enabled: result.enabled,
    policyVersion: result.policyVersion,
    coverageMet: result.coverageMet,
    coverageThreshold: result.coverageThreshold,
    verifiedCoverageCount: result.verifiedCoverageCount,
    candidates,
    allowLabelledT2Teaching: result.allowLabelledT2Teaching,
    t2FallbackNotice: safeFallbackNotice,
    ...(result.reason !== undefined ? { reason: toLearnerSafeReason(result.reason) } : {}),
  }
}

const NO_T2_FALLBACK_REASONS = new Set([
  'assessment_help_denied',
  'account_deletion_active',
  'learn_v2_access_denied',
  'scope_changed_before_dispatch',
  'scope_changed_before_delivery',
  'dispatch_authorization_denied',
  'idempotency_conflict',
  'source_policy_folder_only',
])

function classifyReservationAuthorityError(error: unknown): string {
  const message = error instanceof Error ? error.message : ''
  if (message.includes('Idempotency key')) return 'idempotency_conflict'
  if (message.includes('Account deletion')) return 'account_deletion_active'
  if (message.includes('Learn V2 access denied')) return 'learn_v2_access_denied'
  if (message.includes('source policy')) return 'source_policy_folder_only'
  if (message.includes('revision conflict') || message.includes('not active') || message.includes('not found')) {
    return 'scope_changed_before_dispatch'
  }
  // ADR-0011: transient Convex/ledger RPC outage fails closed for external discovery
  // without revoking eligible labelled T2 teaching authority.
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

function clampCoverageThreshold(value: number | undefined): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 3
  return Math.max(1, Math.min(8, Math.floor(value)))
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
    providerRequestId?: string
    resultCount?: number
    outcomeCode?: string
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
 * Default-off Phase G discovery waterfall orchestrator (ADR-0011, ADR-0014):
 * - Short-circuits with ZERO DB reads/writes/egress when Phase G is disabled.
 * - Screens every query with `admitLearnV2PublicQuery` before any DB/network work.
 * - Enforces single-use dispatch permits, conservative settlement, and
 *   ambiguous hold retention for Wikimedia, Crossref, and paid Exa Lite.
 * - Requires verified publisher safe-fetch coverage (not candidate count alone)
 *   to satisfy `coverageMet`.
 */
export async function orchestratePhaseGDiscovery(
  ctx: Pick<ActionCtx, 'auth' | 'runQuery' | 'runMutation'>,
  args: PhaseGDiscoveryArgs,
  adapters: PhaseGDiscoveryAdapters = {},
): Promise<PhaseGDiscoveryActionResult> {
  const coverageThreshold = clampCoverageThreshold(args.coverageThreshold)

  if (!HAS_PHASE_G_CAPABILITIES || !LEARN_PHASE_G_CAPABILITIES.discoveryWaterfall) {
    return {
      ok: false,
      enabled: false,
      policyVersion: LEARN_PHASE_G_WATERFALL_POLICY_VERSION,
      coverageMet: false,
      coverageThreshold,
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

  const query = admitLearnV2PublicQuery(args.query)
  assertNoModelContextOrInterestsInRestrictedPayload('public_search', { query })
  validateIdempotencyKey(args.idempotencyKey)

  const resolveNow = () => adapters.nowMs?.()
  const getNowMs = () => adapters.nowMs?.() ?? Date.now()
  const runDeadlineAt = getNowMs() + PHASE_G_DISCOVERY_RUN_DEADLINE_MS
  const remainingRunMs = () => Math.max(0, runDeadlineAt - getNowMs())

  const authorizeHelp = (delivery = false) => admitActionHelp(
    ctx,
    { kind: 'search', scope: { references: [{ kind: 'learning_void', id: args.learningVoidId }] } },
    args.idempotencyKey,
    delivery,
  )

  const initialHelp = await authorizeHelp(false)
  if (initialHelp.status === 'denied') {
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
      reason: initialHelp.reasonCode,
    }
  }

  const context = await ctx.runQuery(internal.learnPhaseGSearch.prepareDiscoveryContext, {
    tokenIdentifier: identity.tokenIdentifier,
    learningVoidId: args.learningVoidId,
    blueprintRevisionId: args.blueprintRevisionId,
    expectedVoidRevision: args.expectedVoidRevision,
    expectedBlueprintRecordRevision: args.expectedBlueprintRecordRevision,
    ...(resolveNow() !== undefined ? { nowMs: resolveNow() } : {}),
  }) as {
    enabled: boolean
    admitted: boolean
    reason?: string
    ledgerUnavailableReason?: string
    existingAcceptedCandidates: DiscoveryCandidate[]
    existingAcceptedExcludeUrls?: string[]
  }

  if (!context.enabled) {
    return {
      ok: false,
      enabled: false,
      policyVersion: LEARN_PHASE_G_WATERFALL_POLICY_VERSION,
      coverageMet: false,
      coverageThreshold,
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

  const queryDigest = await sha256Json({ query })
  const runWikimedia = adapters.searchWikimedia ?? searchWikimediaOpenDatabase
  const runCrossref = adapters.searchCrossref ?? searchCrossrefOpenDatabase
  const runExa = adapters.searchExa ?? searchExaLite
  const getExaConfig = adapters.readExaConfig ?? (() => readExaLiteConfig(adapters.env))
  const runSafeFetch = adapters.safeFetch ?? ((url, options) => safeFetchSource(url, options))

  const verifyPublisherCandidate = async (candidate: DiscoveryCandidate): Promise<VerifiedPublisherCoverage> => {
    const remaining = remainingRunMs()
    if (remaining <= 0) {
      return { verified: false, reasonCode: 'run_deadline_exceeded' }
    }
    try {
      const fetched = await runSafeFetch(candidate.url, {
        deadlineMs: Math.min(DEFAULT_DEADLINE_MS, remaining),
        now: getNowMs,
      })
      if (fetched.rights.status === 'prohibited') {
        return { verified: false, reasonCode: 'rights_prohibited' }
      }
      return {
        verified: true,
        finalUrl: fetched.finalUrl,
        publicLocator: fetched.publicLocator,
        rightsStatus: fetched.rights.status,
        contentHash: fetched.contentHash,
        contentType: fetched.contentType,
        ...(fetched.excerpt ? { excerpt: fetched.excerpt } : {}),
        rightsProvenance: fetched.rights.provenance,
      }
    }
    catch (error) {
      return {
        verified: false,
        reasonCode: error instanceof SafeFetchError ? error.code : 'safe_fetch_failed',
        retryable: error instanceof SafeFetchError ? error.retryable : true,
      }
    }
  }

  const executeMeteredProviderStage = async (
    provider: 'open_database_wikimedia' | 'open_database_crossref' | 'web_exa_lite',
    limit: number,
  ): Promise<WaterfallStageExecutionResult> => {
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

    const stageIdempotencyKeyHash = await sha256Json({ idempotencyKey: args.idempotencyKey, provider })
    const requestFingerprint = await sha256Json({
      learningVoidId: String(args.learningVoidId),
      blueprintRevisionId: String(args.blueprintRevisionId),
      expectedVoidRevision: args.expectedVoidRevision,
      expectedBlueprintRecordRevision: args.expectedBlueprintRecordRevision,
      provider,
      queryDigest,
    })

    let admission: Record<string, unknown>
    try {
      admission = await ctx.runMutation(internal.learnPhaseGSearch.reserveAndSealDispatchPermit, {
        tokenIdentifier: identity.tokenIdentifier,
        learningVoidId: args.learningVoidId,
        blueprintRevisionId: args.blueprintRevisionId,
        expectedVoidRevision: args.expectedVoidRevision,
        expectedBlueprintRecordRevision: args.expectedBlueprintRecordRevision,
        provider,
        idempotencyKeyHash: stageIdempotencyKeyHash,
        requestFingerprint,
        queryDigest,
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
      if (!paidProvider && (reasonCode === 'provider_window_exhausted' || reasonCode === 'provider_window_paused')) {
        return {
          status: 'skipped',
          candidates: [],
          costMicroUsd: 0,
          reasonCode,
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

    const preDispatchHelp = await authorizeHelp(false)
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
      if (!paidProvider && (reasonCode === 'provider_window_exhausted' || reasonCode === 'provider_window_paused')) {
        return {
          status: 'skipped',
          candidates: [],
          costMicroUsd: 0,
          reasonCode,
        }
      }
      return {
        status: 'denied',
        candidates: [],
        costMicroUsd: 0,
        reasonCode,
      }
    }

    // Fixed 71-char SHA-256 settlement keys never exceed settleReservation's 128-char cap.
    const settlementKey = await sha256Json({ idempotencyKey: args.idempotencyKey, provider, phase: 'settle' })
    const fallbackSettlementKey = await sha256Json({ idempotencyKey: args.idempotencyKey, provider, phase: 'settle_fallback' })

    const remainingBeforeFetch = remainingRunMs()
    if (remainingBeforeFetch <= 0) {
      await bestEffortSettle(ctx, {
        tokenIdentifier: identity.tokenIdentifier,
        reservationId,
        permitToken,
        settlementIdempotencyKey: settlementKey,
        outcome: 'definitive_no_charge',
        outcomeCode: 'run_deadline_exceeded',
        ...(resolveNow() !== undefined ? { nowMs: resolveNow() } : {}),
      })
      return {
        status: 'denied',
        candidates: [],
        costMicroUsd: 0,
        reasonCode: 'run_deadline_exceeded',
      }
    }

    const fetchLimit = Math.min(PHASE_G_ADAPTER_MAX_RESULTS, Math.max(limit * 2, 5))
    try {
      let candidates: DiscoveryCandidate[]
      let actualChargeMicroUsd = 0
      let providerRequestId: string | undefined

      if (provider === 'open_database_wikimedia') {
        const result = await runWikimedia(query, {
          limit: fetchLimit,
          timeoutMs: Math.min(WIKIMEDIA_TIMEOUT_MS, remainingBeforeFetch),
          ...(adapters.fetcher ? { fetcher: adapters.fetcher } : {}),
        })
        candidates = result.candidates
      }
      else if (provider === 'open_database_crossref') {
        const result = await runCrossref(query, {
          limit: fetchLimit,
          timeoutMs: Math.min(CROSSREF_TIMEOUT_MS, remainingBeforeFetch),
          ...(adapters.env ? { env: adapters.env } : {}),
          ...(adapters.fetcher ? { fetcher: adapters.fetcher } : {}),
        })
        candidates = result.candidates
      }
      else {
        const result = await runExa(query, {
          config: exaConfig,
          limit: fetchLimit,
          timeoutMs: Math.min(EXA_LITE_TIMEOUT_MS, remainingBeforeFetch),
          ...(adapters.fetcher ? { fetcher: adapters.fetcher } : {}),
        })
        candidates = result.candidates
        actualChargeMicroUsd = result.actualChargeMicroUsd
        providerRequestId = result.requestId
      }

      const settled = await bestEffortSettle(ctx, {
        tokenIdentifier: identity.tokenIdentifier,
        reservationId,
        permitToken,
        settlementIdempotencyKey: settlementKey,
        outcome: 'charged',
        actualChargeMicroUsd,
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

      await bestEffortSettle(ctx, {
        tokenIdentifier: identity.tokenIdentifier,
        reservationId,
        permitToken,
        settlementIdempotencyKey: settlementKey,
        outcome,
        outcomeCode: code,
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
    ...(LEARN_PHASE_G_CAPABILITIES.openDatabaseWikimedia
      ? { open_database_wikimedia: ({ remainingNeeded }) => executeMeteredProviderStage('open_database_wikimedia', remainingNeeded) }
      : {}),
    ...(LEARN_PHASE_G_CAPABILITIES.openDatabaseCrossref
      ? { open_database_crossref: ({ remainingNeeded }) => executeMeteredProviderStage('open_database_crossref', remainingNeeded) }
      : {}),
    ...(LEARN_PHASE_G_CAPABILITIES.paidOverflowExaLite
      ? { web_exa_lite: ({ remainingNeeded }) => executeMeteredProviderStage('web_exa_lite', remainingNeeded) }
      : {}),
  }

  const waterfall = await runDiscoveryWaterfall(
    {
      query,
      coverageThreshold,
      subjectArea: args.subjectArea,
      verifyPublisherCandidate,
      initialExcludeUrls: context.existingAcceptedExcludeUrls,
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

  // Verify live delivery authority BEFORE committing deliverHelp exposure/intervening-learning state.
  const deliveryAuthority = await ctx.runQuery(internal.learnPhaseGSearch.verifyDiscoveryDeliveryAuthority, {
    tokenIdentifier: identity.tokenIdentifier,
    learningVoidId: args.learningVoidId,
    blueprintRevisionId: args.blueprintRevisionId,
    expectedVoidRevision: args.expectedVoidRevision,
    expectedBlueprintRecordRevision: args.expectedBlueprintRecordRevision,
    deadlineAt: runDeadlineAt,
    ...(resolveNow() !== undefined ? { nowMs: resolveNow() } : {}),
  }) as { admitted: boolean, reason?: string }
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
      reason: deliveryAuthority.reason ?? 'scope_changed_before_delivery',
    }
  }

  const deadlineExceededBeforeDelivery = deliveryAuthority.reason === 'run_deadline_exceeded' || remainingRunMs() <= 0
  const deliveryHelp = await authorizeHelp(!deadlineExceededBeforeDelivery && waterfall.candidates.length > 0)
  if (deliveryHelp.status === 'denied') {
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
      reason: deliveryHelp.reasonCode,
    }
  }

  if (deadlineExceededBeforeDelivery || remainingRunMs() <= 0) {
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
      reason: 'run_deadline_exceeded',
    }
  }

  return {
    ok: true,
    enabled: true,
    ...waterfall,
  }
}

export const discoverSources = action({
  args: {
    learningVoidId: v.id('learningVoids'),
    blueprintRevisionId: v.id('learnBlueprintRevisions'),
    expectedVoidRevision: v.number(),
    expectedBlueprintRecordRevision: v.number(),
    query: v.string(),
    idempotencyKey: v.string(),
    coverageThreshold: v.optional(v.number()),
    subjectArea: subjectAreaValidator,
  },
  handler: async (ctx, args) => await projectPhaseGDiscoveryResultForClient(await orchestratePhaseGDiscovery(ctx, args)),
})
