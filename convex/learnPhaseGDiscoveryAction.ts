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
  canonicalizeDiscoveryUrl,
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
  FREE_WEB_SEARCH_TIMEOUT_MS,
  PhaseGAdapterError,
  PHASE_G_ADAPTER_MAX_RESULTS,
  readExaLiteConfig,
  readFreeWebSearchConfig,
  searchCrossrefOpenDatabase,
  searchExaLite,
  searchFreeWebTier,
  searchWikimediaOpenDatabase,
  WIKIMEDIA_TIMEOUT_MS,
  type ExaLiteConfig,
  type FetchLike,
  type FreeWebSearchConfig,
} from '../server/utils/learn-phase-g-adapters'
import {
  DEFAULT_DEADLINE_MS,
  SafeFetchError,
  safeFetchSource,
  type SafeFetchResult,
} from '../server/utils/learn-v2-safe-fetch'
import { admitActionHelp } from './lib/learnV2HelpActions'
import {
  computeKeyedQueryFingerprint,
  phaseGTeachingScopeValidator,
  type AcceptedSnapshotPin,
  type PhaseGTeachingScope,
} from './learnPhaseGSearch'

export type PhaseGDiscoveryArgs = {
  teachingScope: PhaseGTeachingScope
  idempotencyKey: string
  subjectArea?: CuratedOerSubjectArea
  nominatedUrls?: readonly string[]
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
  safeFetch?: (url: string, options?: { deadlineMs?: number, now?: () => number }) => Promise<SafeFetchResult>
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
  'publisher_fetch_budget_exhausted',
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
  if (!HAS_PHASE_G_CAPABILITIES || !LEARN_PHASE_G_CAPABILITIES.discoveryWaterfall) {
    return {
      ok: false,
      enabled: false,
      policyVersion: LEARN_PHASE_G_WATERFALL_POLICY_VERSION,
      coverageMet: false,
      coverageThreshold: 3,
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
  const scope = args.teachingScope

  const authorizePreFlightHelp = async () => {
    if (scope.kind !== 'blueprint') {
      return { status: 'ordinary' as const }
    }
    return await admitActionHelp(
      ctx,
      { kind: 'search', scope: { references: [{ kind: 'learning_void', id: scope.learningVoidId }] } },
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
    derivedSearchQuery: string
    gapTerms: string[]
    coverageThreshold: number
    existingAcceptedCandidates: DiscoveryCandidate[]
    existingAcceptedExcludeUrls?: string[]
    acceptedSnapshotPins?: AcceptedSnapshotPin[]
    sharedPublicCandidates?: DiscoveryCandidate[]
  }

  if (!context.enabled) {
    return {
      ok: false,
      enabled: false,
      policyVersion: LEARN_PHASE_G_WATERFALL_POLICY_VERSION,
      coverageMet: false,
      coverageThreshold: 3,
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

  const coverageThreshold = Math.max(1, Math.min(8, Math.floor(context.coverageThreshold || 3)))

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

  // Defense-in-depth screen on server-derived search terms (#830 Req 4).
  const query = admitLearnV2PublicQuery(context.derivedSearchQuery)
  assertNoModelContextOrInterestsInRestrictedPayload('public_search', { query })
  const gapTerms = context.gapTerms
  const scopeKey = scopeKeyForTeachingScope(scope)
  const discoveryRunKey = await sha256Json({ idempotencyKey: args.idempotencyKey, scopeKey })

  const runWikimedia = adapters.searchWikimedia ?? searchWikimediaOpenDatabase
  const runCrossref = adapters.searchCrossref ?? searchCrossrefOpenDatabase
  const runFreeWeb = adapters.searchFreeWeb ?? searchFreeWebTier
  const runExa = adapters.searchExa ?? searchExaLite
  const getExaConfig = adapters.readExaConfig ?? (() => readExaLiteConfig(adapters.env))
  const getFreeWebConfig = adapters.readFreeWebConfig ?? (() => readFreeWebSearchConfig(adapters.env))
  const runSafeFetch = adapters.safeFetch ?? ((url, options) => safeFetchSource(url, options))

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
    const requestFingerprint = await sha256Json({
      scope,
      provider: 'publisher_safe_fetch',
      url: candidate.url,
      queryFingerprint,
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

    try {
      const fetched = await runSafeFetch(candidate.url, {
        deadlineMs: Math.min(DEFAULT_DEADLINE_MS, remainingForFetch),
        now: getNowMs,
      })

      await bestEffortSettle(ctx, {
        tokenIdentifier: identity.tokenIdentifier,
        reservationId,
        permitToken,
        settlementIdempotencyKey: settlementKey,
        outcome: fetched.rights.status === 'prohibited' ? 'definitive_no_charge' : 'charged',
        actualChargeMicroUsd: 0,
        resultCount: fetched.rights.status === 'prohibited' ? 0 : 1,
        outcomeCode: fetched.rights.status === 'prohibited' ? 'rights_prohibited' : 'publisher_fetch_verified',
        ...(resolveNow() !== undefined ? { nowMs: resolveNow() } : {}),
      })

      if (fetched.rights.status === 'prohibited') {
        return { verified: false, reasonCode: 'rights_prohibited' }
      }

      const citationUrls = extractInlineCitationUrlsFromExcerpt(fetched.excerpt)

      // ADR-0011: Optionally store Budds' own verified `permitted` public publisher
      // fetch in the shared public source cache when explicitly enabled.
      if (
        LEARN_PHASE_G_CAPABILITIES.sharedPublicSourceCache
        && fetched.rights.status === 'permitted'
        && (fetched.rights.provenance === 'link_license' || fetched.rights.provenance === 'html_license')
        && fetched.excerpt?.trim()
      ) {
        try {
          await ctx.runMutation(internal.learnPhaseGSearch.storeVerifiedSharedPublicSource, {
            canonicalUrl: fetched.finalUrl,
            publicLocator: fetched.publicLocator,
            title: candidate.title,
            ...(candidate.publisher ? { publisher: candidate.publisher } : {}),
            attribution: candidate.attribution,
            ...(candidate.license ? { license: candidate.license } : {}),
            ...(candidate.licenseUrl ? { licenseUrl: candidate.licenseUrl } : {}),
            rightsProvenance: fetched.rights.provenance,
            contentHash: fetched.contentHash,
            contentType: fetched.contentType,
            verifiedExcerpt: fetched.excerpt,
            ...(candidate.doi ? { doi: candidate.doi } : {}),
            ...(citationUrls.length > 0 ? { citationUrls } : {}),
            ...(resolveNow() !== undefined ? { nowMs: resolveNow() } : {}),
          })
        }
        catch {
          // Shared cache writes are best-effort and never block verified delivery.
        }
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
        ...(citationUrls.length > 0 ? { citationUrls } : {}),
      }
    }
    catch (error) {
      const code = error instanceof SafeFetchError ? error.code : 'safe_fetch_failed'
      const retryable = error instanceof SafeFetchError ? error.retryable : true
      await bestEffortSettle(ctx, {
        tokenIdentifier: identity.tokenIdentifier,
        reservationId,
        permitToken,
        settlementIdempotencyKey: settlementKey,
        outcome: retryable ? 'ambiguous_timeout' : 'definitive_no_charge',
        outcomeCode: code,
        ...(resolveNow() !== undefined ? { nowMs: resolveNow() } : {}),
      })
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
        return {
          status: 'unavailable',
          candidates: [],
          costMicroUsd: 0,
          reasonCode: error instanceof PhaseGAdapterError ? error.code : 'config_invalid',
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
    const requestFingerprint = await sha256Json({
      scope,
      provider,
      queryFingerprint,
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
      if (
        !paidProvider
        && (reasonCode === 'provider_window_exhausted'
          || reasonCode === 'provider_window_paused'
          || reasonCode === 'provider_cooldown_active'
          || reasonCode === 'provider_rate_limited'
          || reasonCode === 'provider_concurrency_limit_reached'
          || reasonCode === 'provider_profile_unapproved')
      ) {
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
    const admittedNoChargeStatuses = Array.isArray(admission.verifiedNoChargeHttpStatuses)
      ? admission.verifiedNoChargeHttpStatuses.filter((value): value is number => typeof value === 'number')
      : []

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
      if (
        !paidProvider
        && (reasonCode === 'provider_window_exhausted'
          || reasonCode === 'provider_window_paused'
          || reasonCode === 'provider_cooldown_active'
          || reasonCode === 'provider_rate_limited'
          || reasonCode === 'provider_concurrency_limit_reached')
      ) {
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

    const verifiedNoChargeHttpStatuses = Array.isArray(dispatch.verifiedNoChargeHttpStatuses)
      ? dispatch.verifiedNoChargeHttpStatuses.filter((value): value is number => typeof value === 'number')
      : admittedNoChargeStatuses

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
          nominated_url: async ({ query: stageQuery, gapTerms: stageGapTerms, remainingNeeded, existingUrls }) => {
            const rawNominations: Array<{ url: string, title?: string }> = [
              ...(args.nominatedUrls ?? []).map(url => ({ url })),
              ...(adapters.nominateUrls ? await adapters.nominateUrls({ query: stageQuery, gapTerms: stageGapTerms, limit: Math.min(6, Math.max(remainingNeeded * 2, 3)) }) : []),
            ]
            const candidates: DiscoveryCandidate[] = []
            for (let index = 0; index < rawNominations.length; index++) {
              const entry = rawNominations[index]!
              const canonical = canonicalizeDiscoveryUrl(entry.url)
              if (!canonical || existingUrls.has(canonical)) continue
              const host = new URL(canonical).hostname
              const title = entry.title?.trim() || `${stageQuery} (${host})`
              candidates.push({
                id: `nominated:${index}:${host}`,
                title,
                url: canonical,
                snippet: title,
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
          citation_hop: ({ verifiedCandidates, existingUrls, query: stageQuery }) => {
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
              return {
                id: `citation:${index}:${host}`,
                title: `${stageQuery} reference (${host})`,
                url: canonical,
                snippet: `${stageQuery} reference (${host})`,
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
      requireObjectiveGapRelevance: true,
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

  // #830 Req 5: Atomic delivery revalidation & `deliverHelp` commitment in ONE mutation
  // transaction with server-only accepted-snapshot revision pins.
  const deadlineExceededBeforeCommit = remainingRunMs() <= 0
  const deliveryAuthority = await ctx.runMutation(internal.learnPhaseGSearch.commitDiscoveryDeliveryAuthority, {
    tokenIdentifier: identity.tokenIdentifier,
    teachingScope: scope,
    idempotencyKey: args.idempotencyKey,
    acceptedSnapshotPins: context.acceptedSnapshotPins ?? [],
    deliverHelp: !deadlineExceededBeforeCommit && waterfall.candidates.length > 0,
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
      reason: 'run_deadline_exceeded',
    }
  }

  // For folderless first-lesson Voids, persist verified T1 candidates so #831 UI
  // can inspect, promote to T0, and reload them reliably.
  if (scope.kind === 'folderless_first_lesson') {
    const persistableT1 = waterfall.candidates
      .filter(candidate =>
        candidate.provenanceTier === 'T1'
        && candidate.publisherFetchVerified === true
        && candidate.rightsStatus !== 'prohibited'
        && Boolean(candidate.verifiedContentHash?.trim())
        && Boolean(candidate.verifiedExcerpt?.trim())
        && candidate.verifiedContentType !== undefined)
      .map(candidate => ({
        sourceKey: candidate.id,
        title: candidate.title,
        publicLocator: candidate.publicLocator ?? candidate.url,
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

    await ctx.runMutation(internal.learnPhaseGEmptyKb.recordFolderlessDiscoveredCandidates, {
      tokenIdentifier: identity.tokenIdentifier,
      folderlessVoidId: scope.folderlessVoidId,
      expectedVoidRevision: scope.expectedVoidRevision,
      stage: waterfall.verifiedCoverageCount > 0 ? 'lesson' : 'not-measurable',
      candidates: persistableT1,
      ...(resolveNow() !== undefined ? { nowMs: resolveNow() } : {}),
    })
  }

  return {
    ok: true,
    enabled: true,
    ...waterfall,
  }
}

export const discoverSources = action({
  args: {
    teachingScope: phaseGTeachingScopeValidator,
    idempotencyKey: v.string(),
    subjectArea: subjectAreaValidator,
    nominatedUrls: v.optional(v.array(v.string())),
  },
  handler: async (ctx, args) => await projectPhaseGDiscoveryResultForClient(await orchestratePhaseGDiscovery(ctx, args)),
})
