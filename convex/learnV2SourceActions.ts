"use node"

import { v } from 'convex/values'
import { internal } from './_generated/api'
import type { Id } from './_generated/dataModel'
import { action, type ActionCtx } from './_generated/server'
import {
  LEARN_V2_FETCH_POLICY_VERSION,
  SafeFetchError,
  safeFetchDefinitiveFailureCode,
  safeFetchSource,
  safeFetchWithdrawalReason,
  type SafeFetchResult,
} from '../server/utils/learn-v2-safe-fetch'
import { deterministicLearnV2Source } from '../server/utils/learn-v2-e2e-fixtures'
import { HAS_PHASE_G_CAPABILITIES } from '../shared/learn-phase-g-capabilities'
import { admitActionHelp } from './lib/learnV2HelpActions'

type FetchSourceArgs = {
  sourceSnapshotId: Id<'learnSourceSnapshots'>
  expectedRevision: number
  idempotencyKey: string
}

export async function orchestrateSourceFetch(
  ctx: Pick<ActionCtx, 'auth' | 'runMutation'>,
  args: FetchSourceArgs,
  fetcher: (url: string, options?: {
    onSourceUrl?: (url: string) => void
    onRobotsDenied?: (url: string) => void
    phaseGWithdrawalClassification?: boolean
  }) => Promise<SafeFetchResult> = safeFetchSource,
): Promise<Record<string, unknown>> {
    const identity = await ctx.auth.getUserIdentity()
    if (!identity) throw new Error('Learn V2 access denied')
    const authorizeHelp = () => admitActionHelp(ctx, { kind: 'source', scope: { references: [{ kind: 'source_snapshot', id: args.sourceSnapshotId }] } }, args.idempotencyKey)
    const help = await authorizeHelp()
    if (help.status === 'denied') return { ok: false, ...help }
    const admission: Record<string, unknown> = await ctx.runMutation(
      internal.learnV2Sources.replayOrAcquireFetch,
      { tokenIdentifier: identity.tokenIdentifier, ...args },
    )
    if (admission.kind === 'replayed') return admission.response as Record<string, unknown>
    if (admission.kind === 'retryable_denial') {
      return { ok: false, retryable: true, reason: admission.reason }
    }
    const leaseId = admission.leaseId as never
    const leaseToken = String(admission.leaseToken)
    const trackPublicAccess = HAS_PHASE_G_CAPABILITIES
      || (typeof admission.observationVersion === 'number' && admission.observationVersion >= 0)
    let leaseSettled = false
    let deferredReleaseWithdrawal:
      | { reason: 'rights_prohibited' | 'robots_denied' | 'rights_unknown' | 'resource_gone' | 'authentication_required', urls: string[] }
      | undefined
    const observedUrls = new Set<string>([String(admission.url)])
    const observeUrl = (url: string) => { observedUrls.add(url) }
    const persistObservedWithdrawal = async (
      reason: 'rights_prohibited' | 'rights_unknown' | 'robots_denied',
      urlsOverride?: readonly string[],
    ) => {
      if (!trackPublicAccess && !HAS_PHASE_G_CAPABILITIES) return
      const result = await ctx.runMutation(internal.learnPhaseGSearch.invalidateSharedPublicSourceRights, {
        urls: urlsOverride?.length ? [...urlsOverride] : [...observedUrls],
        tokenIdentifier: identity.tokenIdentifier,
        fetchLeaseId: leaseId,
        fetchLeaseToken: leaseToken,
        reason,
      }) as { kind?: string } | null
      if (result?.kind !== 'invalidated') {
        throw new Error('Failed to record canonical source rights withdrawal')
      }
    }
    const persistObservedPermittedCorrection = async (fetched: SafeFetchResult) => {
      if (!trackPublicAccess && !HAS_PHASE_G_CAPABILITIES) return
      if (fetched.rights.status !== 'permitted'
        || (fetched.rights.provenance !== 'link_license' && fetched.rights.provenance !== 'html_license')) {
        return
      }
      await ctx.runMutation(internal.learnPhaseGSearch.storeVerifiedSharedPublicSource, {
        canonicalUrl: fetched.finalUrl,
        submittedUrl: String(admission.url),
        publicLocator: fetched.publicLocator,
        title: '',
        attribution: '',
        ...(fetched.license ? { license: fetched.license } : {}),
        ...(fetched.licenseUrl ? { licenseUrl: fetched.licenseUrl } : {}),
        rightsProvenance: fetched.rights.provenance,
        rightsPolicyVersion: fetched.rights.policyVersion,
        contentHash: fetched.contentHash,
        contentType: fetched.contentType,
        verifiedExcerpt: '',
        tokenIdentifier: identity.tokenIdentifier,
        fetchLeaseId: leaseId,
        fetchLeaseToken: leaseToken,
        fetch: {
          observationVersion: typeof admission.observationVersion === 'number' && admission.observationVersion >= 0
            ? admission.observationVersion
            : 0,
          urls: [...observedUrls],
        },
      })
    }
    try {
      const beforeFetch = await authorizeHelp()
      if (beforeFetch.status === 'denied') return { ok: false, ...beforeFetch }
      const fetched = await fetcher(String(admission.url), {
        onSourceUrl: observeUrl,
        onRobotsDenied: observeUrl,
        ...(trackPublicAccess ? { phaseGWithdrawalClassification: true } : {}),
      })
      for (const url of fetched.observedUrls ?? []) observeUrl(url)
      observeUrl(fetched.finalUrl)
      // If Phase G became enabled mid-fetch after an earlier redirect hop carried
      // X-Robots-Tag: noarchive, enforce the same definitive rights_prohibited
      // withdrawal without over-withdrawing downstream redirect targets.
      if ((trackPublicAccess || HAS_PHASE_G_CAPABILITIES) && fetched.redirectNoarchiveObservedUrls?.length) {
        deferredReleaseWithdrawal = {
          reason: 'rights_prohibited',
          urls: [...fetched.redirectNoarchiveObservedUrls],
        }
        await persistObservedWithdrawal('rights_prohibited', fetched.redirectNoarchiveObservedUrls)
        const committed = await ctx.runMutation(internal.learnV2Sources.commitFetchResult, {
          tokenIdentifier: identity.tokenIdentifier,
          ...args,
          leaseId,
          leaseToken,
          requestFingerprint: String(admission.requestFingerprint),
          result: {
            kind: 'failure',
            reason: 'rights_prohibited',
            observedUrls: [...fetched.redirectNoarchiveObservedUrls],
            deferredWithdrawal: deferredReleaseWithdrawal,
            fetchPolicyVersion: LEARN_V2_FETCH_POLICY_VERSION,
          },
        })
        leaseSettled = true
        return committed
      }
      // Persist definitive publisher withdrawals BEFORE commitFetchResult so a
      // concurrent candidate revision/status refusal can never roll back the tombstone.
      // When Phase G is active (including OFF -> ON during fetch), align prohibited
      // noarchive responses (e.g. plain-text noarchive) with the continuously enabled
      // unavailable/rights_prohibited outcome while keeping steady OFF unchanged.
      if (fetched.rights.status === 'prohibited' && (trackPublicAccess || HAS_PHASE_G_CAPABILITIES)) {
        deferredReleaseWithdrawal = {
          reason: 'rights_prohibited',
          urls: [...observedUrls],
        }
        await persistObservedWithdrawal('rights_prohibited')
        const committed = await ctx.runMutation(internal.learnV2Sources.commitFetchResult, {
          tokenIdentifier: identity.tokenIdentifier,
          ...args,
          leaseId,
          leaseToken,
          requestFingerprint: String(admission.requestFingerprint),
          result: {
            kind: 'failure',
            reason: 'rights_prohibited',
            observedUrls: [...observedUrls],
            deferredWithdrawal: deferredReleaseWithdrawal,
            fetchPolicyVersion: LEARN_V2_FETCH_POLICY_VERSION,
          },
        })
        leaseSettled = true
        return committed
      }
      if (fetched.rights.status === 'unknown') {
        deferredReleaseWithdrawal = {
          reason: 'rights_unknown',
          urls: [...observedUrls],
        }
        await persistObservedWithdrawal('rights_unknown')
      }
      const deferredSuccessWithdrawal = fetched.redirectNoarchiveObservedUrls?.length
        ? { reason: 'rights_prohibited' as const, urls: [...fetched.redirectNoarchiveObservedUrls] }
        : fetched.rights.status === 'prohibited'
          ? { reason: 'rights_prohibited' as const, urls: [...observedUrls] }
          : undefined
      if (deferredSuccessWithdrawal) {
        deferredReleaseWithdrawal = deferredSuccessWithdrawal
      }
      try {
        const committed = await ctx.runMutation(internal.learnV2Sources.commitFetchResult, {
          tokenIdentifier: identity.tokenIdentifier,
          ...args,
          leaseId,
          leaseToken,
          requestFingerprint: String(admission.requestFingerprint),
          result: {
            kind: 'success',
            finalUrl: fetched.finalUrl,
            observedUrls: [...observedUrls],
            publicLocator: fetched.publicLocator,
            ...(fetched.license ? { license: fetched.license } : {}),
            ...(fetched.licenseUrl ? { licenseUrl: fetched.licenseUrl } : {}),
            contentHash: fetched.contentHash,
            contentType: fetched.contentType,
            wireBytes: fetched.wireBytes,
            decodedBytes: fetched.decodedBytes,
            excerpt: fetched.excerpt,
            trustClassification: fetched.trustClassification,
            rightsStatus: fetched.rights.status,
            rightsProvenance: fetched.rights.provenance,
            rightsPolicyVersion: fetched.rights.policyVersion,
            fetchPolicyVersion: fetched.fetchPolicyVersion,
            ...(deferredSuccessWithdrawal ? { deferredWithdrawal: deferredSuccessWithdrawal } : {}),
          },
        })
        leaseSettled = true
        return committed
      }
      catch (commitError) {
        // Persist authenticated permitted publisher corrections even when a
        // concurrent candidate removal, revision conflict, or mid-fetch owner
        // entitlement withdrawal refuses commitFetchResult (whose throw rolls
        // back its transaction while leaving the server-issued lease intact).
        const commitMessage = commitError instanceof Error ? commitError.message : ''
        if (fetched.rights.status === 'permitted'
          && commitMessage !== 'Source evidence unavailable'
          && commitMessage !== 'Fetch lease unavailable'
          && commitMessage !== 'Fetch lease expired'
          && commitMessage !== 'provenance_backfill_required'
          && commitMessage !== 'downstream_provenance_backfill_required') {
          try {
            await persistObservedPermittedCorrection(fetched)
          }
          catch {
            // Never mask the authoritative candidate refusal error.
          }
        }
        throw commitError
      }
    }
    catch (error) {
      if (error instanceof SafeFetchError && !error.retryable) {
        for (const url of error.observedUrls ?? []) observeUrl(url)
        const rawDefinitiveCode = safeFetchDefinitiveFailureCode(error)
        const rawWithdrawalReason = rawDefinitiveCode ? safeFetchWithdrawalReason(rawDefinitiveCode) : null
        const withdrawalUrls = error.definitiveWithdrawalUrls?.length
          ? [...error.definitiveWithdrawalUrls]
          : [...observedUrls]
        const deferredFailureWithdrawal = rawDefinitiveCode && rawWithdrawalReason
          ? { reason: rawDefinitiveCode, urls: withdrawalUrls }
          : undefined
        if (deferredFailureWithdrawal) {
          deferredReleaseWithdrawal = deferredFailureWithdrawal
        }
        const trackWithdrawalNow = trackPublicAccess || HAS_PHASE_G_CAPABILITIES
        const effectiveReason = trackWithdrawalNow ? (rawDefinitiveCode ?? error.code) : error.code
        if (trackWithdrawalNow && rawWithdrawalReason) {
          await persistObservedWithdrawal(rawWithdrawalReason, withdrawalUrls)
        }
        const committed = await ctx.runMutation(internal.learnV2Sources.commitFetchResult, {
          tokenIdentifier: identity.tokenIdentifier,
          ...args,
          leaseId,
          leaseToken,
          requestFingerprint: String(admission.requestFingerprint),
          result: {
            kind: 'failure',
            reason: effectiveReason,
            observedUrls: rawWithdrawalReason ? withdrawalUrls : [...observedUrls],
            ...(deferredFailureWithdrawal ? { deferredWithdrawal: deferredFailureWithdrawal } : {}),
            fetchPolicyVersion: LEARN_V2_FETCH_POLICY_VERSION,
          },
        })
        leaseSettled = true
        return committed
      }
      if (error instanceof SafeFetchError) {
        for (const url of error.observedUrls ?? []) observeUrl(url)
        const rawDefinitiveCode = safeFetchDefinitiveFailureCode(error)
        const rawWithdrawalReason = rawDefinitiveCode ? safeFetchWithdrawalReason(rawDefinitiveCode) : null
        if (rawDefinitiveCode && rawWithdrawalReason) {
          const withdrawalUrls = error.definitiveWithdrawalUrls?.length
            ? [...error.definitiveWithdrawalUrls]
            : [...observedUrls]
          deferredReleaseWithdrawal = { reason: rawDefinitiveCode, urls: withdrawalUrls }
          if (trackPublicAccess || HAS_PHASE_G_CAPABILITIES) {
            await persistObservedWithdrawal(rawWithdrawalReason, withdrawalUrls)
          }
        }
        return { ok: false, retryable: true, reason: error.code, infrastructureFailure: true }
      }
      throw error
    }
    finally {
      if (!leaseSettled) {
        try {
          await ctx.runMutation(internal.learnV2Sources.releaseFetchLease, {
            tokenIdentifier: identity.tokenIdentifier,
            leaseId,
            leaseToken,
            ...(deferredReleaseWithdrawal ? { deferredWithdrawal: deferredReleaseWithdrawal } : {}),
          })
        }
        catch {
          // Lease expiry is the fail-safe. Cleanup failure must never replace
          // the already-determined structured fetch result/error.
        }
      }
    }
}

export const fetchSource = action({
  args: {
    sourceSnapshotId: v.id('learnSourceSnapshots'),
    expectedRevision: v.number(),
    idempotencyKey: v.string(),
  },
  handler: (ctx, args) => orchestrateSourceFetch(ctx, args, async (url, options) => deterministicLearnV2Source(url) ?? await safeFetchSource(url, options)),
})

/** Public, bounded URL-admission continuation. A URL is never reviewable
 * merely because it was registered: fetch policy and source evaluation must
 * both finish before the learner can accept it as evidence. */
export const fetchAndPrepareSourceForReview = action({
  args: {
    sourceSnapshotId: v.id('learnSourceSnapshots'),
    expectedRevision: v.number(),
    idempotencyKey: v.string(),
  },
  handler: async (ctx, args): Promise<Record<string, unknown>> => {
    const fetched = await orchestrateSourceFetch(ctx, args, async (url, options) => deterministicLearnV2Source(url) ?? await safeFetchSource(url, options))
    if (fetched.ok === false || fetched.status !== 'fetched') return fetched
    const identity = await ctx.auth.getUserIdentity()
    if (!identity) throw new Error('Learn V2 access denied')
    return await ctx.runMutation(internal.learnV2Sources.recordEvaluation, {
      tokenIdentifier: identity.tokenIdentifier,
      sourceSnapshotId: args.sourceSnapshotId,
      expectedRevision: fetched.recordRevision as number,
      idempotencyKey: `${args.idempotencyKey}:evaluate`,
      conflictStatus: 'clear',
    })
  },
})
