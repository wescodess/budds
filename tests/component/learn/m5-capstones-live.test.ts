import { defineComponent, h, nextTick, ref } from 'vue'
import { mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FunctionReference } from 'convex/server'
import type { Id } from '~~/convex/_generated/dataModel'
import {
  COMPETENCE_LINK_ISSUER,
  COMPETENCE_LINK_SCHEMA_VERSION,
  LEARN_M5_CAPSTONE_CONTRACT_VERSION,
  LEARN_M5_CAPSTONE_MODE,
  type PublicCompetenceVerificationProjection,
} from '~~/shared/learn-m5-capstones'
import CapstoneQuietVoidFolio from '~/components/learn-v2/capstones/CapstoneQuietVoidFolio.vue'
import {
  useLearnM5CapstonesLive,
  type CapstoneWorkspaceLiveStateDto,
  type LiveCapstoneConvexClientLike,
} from '~/composables/useLearnM5CapstonesLive'

const accessSpyState = vi.hoisted(() => ({
  calls: 0,
}))

vi.mock('~/composables/useLearnV2Access', () => ({
  useLearnV2Access: () => {
    accessSpyState.calls += 1
    return {
      allowed: ref(true),
      checkingAccess: ref(false),
    }
  },
}))

const m5LiveFlags = vi.hoisted(() => ({
  appliedCapstones: false,
  bridgeLocalVerification: false,
  verifiableCompetenceLinks: false,
}))

vi.mock('#shared/learn-m5-capstones', async (importOriginal) => {
  const actual = await importOriginal<typeof import('~~/shared/learn-m5-capstones')>()
  return {
    ...actual,
    get HAS_M5_CAPSTONE_CAPABILITIES() {
      return m5LiveFlags.appliedCapstones || m5LiveFlags.bridgeLocalVerification || m5LiveFlags.verifiableCompetenceLinks
    },
    get LEARN_M5_CAPSTONE_CAPABILITIES() {
      return Object.freeze({
        appliedCapstones: m5LiveFlags.appliedCapstones,
        bridgeLocalVerification: m5LiveFlags.bridgeLocalVerification,
        verifiableCompetenceLinks: m5LiveFlags.verifiableCompetenceLinks,
      })
    },
    isAppliedCapstonesEnabled: () => m5LiveFlags.appliedCapstones,
    isBridgeLocalVerificationEnabled: () => m5LiveFlags.appliedCapstones && m5LiveFlags.bridgeLocalVerification,
    isVerifiableCompetenceLinksEnabled: () => m5LiveFlags.appliedCapstones && m5LiveFlags.verifiableCompetenceLinks,
  }
})

const BASE_NOW_MS = 1_765_800_000_000
const COMMIT_SHA = '9f4c2a8e1b0d7c3f4a19e2d8b6c5a4f3e2d1c0b9'
const DELIVERABLE_SHA256 = '7d3a91c4e802f6b19a03d7e4c5128a6b0f9e4d3c2b1a0987654321fedcbab51f'
const RUBRIC_SHA256 = '3d06a4e1c923f7b5a0e4d6c8123f5a7b9c1e3d5f7a9b1c3e5d7f9a1b3c5e4f0a'
const COMMITMENT_SHA256 = '4e17b5f2da34a8c6b1f5e7d9234a6b8cad2f4e6a8b0c2d4f6e8a0b2c4d6f5a1b'
const SOURCE_URL = 'https://raft.github.io/raft.pdf'
const CREDENTIAL_REF = 'cred_9k7x2m4q8p1w6n3v8t5y1234'
const VOID_ID = 'void_m5_a' as Id<'learningVoids'>
const REV_ID = 'rev_m5_a' as Id<'learnBlueprintRevisions'>
const MS_ID = 'ms_m5_a' as Id<'learnMilestones'>
const OBJ_ID = 'obj_m5_a' as Id<'learnObjectives'>
const ARTIFACT_ID = 'art_m5_a' as Id<'learnM5CapstoneArtifacts'>
const DEFENSE_OPP_ID = 'opp_m5_a' as Id<'learnAssessmentOpportunities'>

function buildLiveWorkspaceDto(options: {
  readonly revoked?: boolean
  readonly withdrawn?: boolean
} = {}): CapstoneWorkspaceLiveStateDto {
  const verifiedProjection: PublicCompetenceVerificationProjection = options.revoked
    ? {
        schemaVersion: COMPETENCE_LINK_SCHEMA_VERSION,
        issuer: COMPETENCE_LINK_ISSUER,
        credentialRef: CREDENTIAL_REF,
        status: 'revoked',
        verified: false,
        reason: 'revoked',
        reissuanceRequired: true,
        verifiedAt: BASE_NOW_MS,
      }
    : {
        schemaVersion: COMPETENCE_LINK_SCHEMA_VERSION,
        issuer: COMPETENCE_LINK_ISSUER,
        credentialRef: CREDENTIAL_REF,
        keyId: 'budds-ed25519-2026-q4-v1',
        status: 'verified',
        verified: true,
        reason: 'verified',
        reissuanceRequired: false,
        capabilityLabel: 'Applied Distributed Storage · Raft Consensus & WAL Durability',
        milestoneTitle: 'Milestone 3 · Consensus & Crash Recovery',
        awardedAt: BASE_NOW_MS - 3_600_000,
        issuedAt: BASE_NOW_MS - 1_800_000,
        expiresAt: BASE_NOW_MS + 365 * 86_400_000,
        policyVersion: LEARN_M5_CAPSTONE_CONTRACT_VERSION,
        evidenceCommitmentDigest: COMMITMENT_SHA256,
        verifiedAt: BASE_NOW_MS,
      }

  return {
    enabled: true,
    contractVersion: LEARN_M5_CAPSTONE_CONTRACT_VERSION,
    capabilities: {
      appliedCapstones: true,
      bridgeLocalVerification: true,
      verifiableCompetenceLinks: true,
    },
    learningVoidId: VOID_ID,
    blueprintRevisionId: REV_ID,
    milestoneId: MS_ID,
    objectiveId: OBJ_ID,
    capstoneArtifactId: ARTIFACT_ID,
    defenseOpportunityId: DEFENSE_OPP_ID,
    lifecycleState: 'capstone_awarded',
    subjectTitle: 'Distributed Storage',
    milestoneTitle: 'Milestone 3 · Consensus & Crash Recovery',
    capstoneTitle: 'Fault-Tolerant Raft WAL Engine',
    capabilityLabel: 'Applied Distributed Storage · Raft Consensus & WAL Durability',
    deliverable: {
      mode: LEARN_M5_CAPSTONE_MODE,
      capstoneId: 'cap-raft-wal',
      ownerKey: 'owner_cap_0001',
      milestoneId: String(MS_ID),
      objectiveId: String(OBJ_ID),
      kind: 'github_repo',
      title: 'Fault-Tolerant Raft WAL Engine',
      summary: 'Implements leader append pipeline and CRC32 WAL segments across simulated partitions.',
      artifactUrl: 'https://github.com/learner-lab/raft-wal-engine',
      revisionPinKind: 'git_commit_sha',
      artifactRevision: COMMIT_SHA,
      deliverableSha256: DELIVERABLE_SHA256,
      attachedAtMs: BASE_NOW_MS - 7_200_000,
    },
    writeup: null,
    localLabSummary: null,
    localBridgeMeta: null,
    prerequisites: [
      { objectiveId: String(OBJ_ID), rung: 'retained', liveReadiness: true, evidenceAvailability: 'available', label: 'Raft Log Safety & Durability' },
    ],
    sealedDefense: {
      capstoneId: 'cap-raft-wal',
      objectiveId: String(OBJ_ID),
      artifactRevisionId: COMMIT_SHA,
      deliverableSha256: DELIVERABLE_SHA256,
      sealedAt: BASE_NOW_MS - 5_000_000,
      passed: true,
      authoritative: true,
      scoringStatus: 'scored',
      assistanceState: 'unassisted',
      provenanceTier: 'T0',
      t0EvidenceChainValid: true,
      scoredAtMs: BASE_NOW_MS - 4_000_000,
    },
    publicVerification: verifiedProjection,
    withdrawalAuthority: { status: 'complete', withdrawnCanonicalUrls: options.withdrawn ? [SOURCE_URL] : [] },
    backingSourceUrls: [SOURCE_URL],
    revocationState: options.revoked ? 'revoked' : 'active',
    previouslyRevokedOrWithdrawn: Boolean(options.revoked || options.withdrawn),
    linkConsentEnabled: !options.revoked && !options.withdrawn,
    activeCredentialRef: options.revoked ? null : CREDENTIAL_REF,
    awardsMastery: true,
    withdrawnSourceDetected: Boolean(options.withdrawn),
    evaluatedAtMs: BASE_NOW_MS,
  }
}

function createFakeConvexClient() {
  let onNextCb: ((value: unknown) => void) | null = null
  let onErrorCb: ((error: unknown) => void) | null = null
  const unsubscribeSpy = vi.fn()
  const onUpdateSpy = vi.fn((_ref: FunctionReference<'query'>, _args: Record<string, unknown>, onNext: (value: unknown) => void, onError?: (err: unknown) => void) => {
    onNextCb = onNext
    onErrorCb = onError ?? null
    return unsubscribeSpy
  })
  const mutationSpy = vi.fn()
  const client: LiveCapstoneConvexClientLike = {
    onUpdate: onUpdateSpy as LiveCapstoneConvexClientLike['onUpdate'],
    mutation: mutationSpy as LiveCapstoneConvexClientLike['mutation'],
  }
  return {
    client,
    onUpdateSpy,
    unsubscribeSpy,
    mutationSpy,
    emit: (value: unknown) => { onNextCb?.(value) },
    emitError: (error: unknown) => { onErrorCb?.(error) },
  }
}

describe('useLearnM5CapstonesLive', () => {
  beforeEach(() => {
    accessSpyState.calls = 0
    m5LiveFlags.appliedCapstones = false
    m5LiveFlags.bridgeLocalVerification = false
    m5LiveFlags.verifiableCompetenceLinks = false
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('keeps exact +0 Convex subscriptions, +0 useLearnV2Access calls, and +0 fetch calls while default-off (Fix #8)', async () => {
    const fake = createFakeConvexClient()
    const fetchSpy = vi.fn()
    // Omit allowed & checkingAccess to prove useLearnV2Access() is NEVER initialized while disabled
    const live = useLearnM5CapstonesLive({
      learningVoidId: VOID_ID,
      convexClient: fake.client,
      fetchImpl: fetchSpy as unknown as typeof fetch,
    })

    expect(accessSpyState.calls).toBe(0)
    expect(live.backendEnabled.value).toBe(false)
    expect(live.canSubscribe.value).toBe(false)
    expect(live.controller.isEnabled.value).toBe(false)
    expect(fake.onUpdateSpy).not.toHaveBeenCalled()

    const attachRes = await live.attachDeliverable({ capstoneId: 'cap-1' })
    expect(attachRes).toEqual({ ok: false, reason: 'm5_applied_capstones_disabled' })
    const verifyRes = await live.verifyPublicCredential(CREDENTIAL_REF)
    expect(verifyRes).toEqual({ ok: false, projection: null, reason: 'm5_verifiable_competence_links_disabled' })
    expect(fake.mutationSpy).not.toHaveBeenCalled()
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('keeps gated CTAs disabled while checkingAccess or initial subscription is pending and hydrates CapstoneQuietVoidFolio cleanly', async () => {
    m5LiveFlags.appliedCapstones = true
    m5LiveFlags.bridgeLocalVerification = true
    m5LiveFlags.verifiableCompetenceLinks = true
    const fake = createFakeConvexClient()
    const checkingAccess = ref(true)
    const allowed = ref(true)

    let liveApi!: ReturnType<typeof useLearnM5CapstonesLive>
    const Host = defineComponent({
      setup() {
        liveApi = useLearnM5CapstonesLive({
          learningVoidId: VOID_ID,
          allowed,
          checkingAccess,
          convexClient: fake.client,
          initialStation: 'verify',
        })
        return () => h(CapstoneQuietVoidFolio, { ...liveApi.folioProps.value })
      },
    })

    const wrapper = mount(Host)
    // While checkingAccess is true: 0 subscriptions, controls disabled, mutations blocked!
    expect(fake.onUpdateSpy).not.toHaveBeenCalled()
    expect(liveApi.effectiveCheckingAccess.value).toBe(true)
    expect(liveApi.controller.controlsDisabled.value).toBe(true)
    expect(await liveApi.openDefenseHandoff(ARTIFACT_ID, DEFENSE_OPP_ID)).toEqual({ ok: false, reason: 'access_pending_or_denied' })

    // Access resolves -> subscription starts -> still pending until first payload arrives
    checkingAccess.value = false
    await nextTick()
    expect(fake.onUpdateSpy).toHaveBeenCalledTimes(1)
    expect(liveApi.liveStatus.value).toBe('pending')
    expect(liveApi.effectiveCheckingAccess.value).toBe(true)
    expect(await liveApi.revokeLink(CREDENTIAL_REF)).toEqual({ ok: false, reason: 'access_pending_or_denied' })

    // Deliver awarded + verified payload -> Folio renders live state cleanly
    fake.emit(buildLiveWorkspaceDto())
    await nextTick()
    expect(liveApi.liveStatus.value).toBe('ready')
    expect(liveApi.effectiveCheckingAccess.value).toBe(false)
    expect(liveApi.controller.lifecycle.value).toBe('awarded_verified')
    expect(wrapper.find('[data-testid="capstone-quiet-void-folio"]').attributes('data-lifecycle')).toBe('awarded_verified')

    // Access revoked mid-session -> immediate subscription teardown and state wipe (G-01)
    allowed.value = false
    await nextTick()
    expect(fake.unsubscribeSpy).toHaveBeenCalledTimes(1)
    expect(liveApi.liveState.value).toBeNull()
    expect(liveApi.controller.isEnabled.value).toBe(false)

    wrapper.unmount()
  })

  it('wipes state immediately on { enabled: false }, null, error, or scope dispose and discards stale-epoch mutations', async () => {
    m5LiveFlags.appliedCapstones = true
    m5LiveFlags.bridgeLocalVerification = true
    m5LiveFlags.verifiableCompetenceLinks = true
    const fake = createFakeConvexClient()
    const allowed = ref(true)

    let resolveMutation!: (value: unknown) => void
    fake.mutationSpy.mockImplementation(() => new Promise(resolve => { resolveMutation = resolve }))

    let liveApi!: ReturnType<typeof useLearnM5CapstonesLive>
    const Host = defineComponent({
      setup() {
        liveApi = useLearnM5CapstonesLive({
          learningVoidId: VOID_ID,
          allowed,
          checkingAccess: false,
          convexClient: fake.client,
        })
        return () => h('div')
      },
    })

    const wrapper = mount(Host)
    fake.emit(buildLiveWorkspaceDto())
    await nextTick()
    expect(liveApi.liveState.value).not.toBeNull()

    // Start mutation, then revoke access before it resolves -> stale epoch discarded!
    const pendingMutation = liveApi.revokeLink(CREDENTIAL_REF)
    allowed.value = false
    await nextTick()
    resolveMutation({ ok: true })
    expect(await pendingMutation).toEqual({ ok: false, reason: 'stale_epoch_discarded' })

    // Re-enable, emit { enabled: false } -> immediate wipe
    allowed.value = true
    await nextTick()
    fake.emit({ enabled: false })
    await nextTick()
    expect(liveApi.liveState.value).toBeNull()

    // Emit valid state then sync error -> immediate wipe
    fake.emit(buildLiveWorkspaceDto())
    await nextTick()
    expect(liveApi.liveState.value).not.toBeNull()
    fake.emitError(new Error('Network lost'))
    await nextTick()
    expect(liveApi.liveState.value).toBeNull()
    expect(liveApi.liveStatus.value).toBe('error')

    wrapper.unmount()
    expect(fake.unsubscribeSpy).toHaveBeenCalled()
  })

  it('aborts in-flight verifyPublicCredential with AbortError DOMException on supersede/dispose and uses no-store + omit credentials', async () => {
    m5LiveFlags.appliedCapstones = true
    m5LiveFlags.verifiableCompetenceLinks = true
    const fake = createFakeConvexClient()
    const capturedSignals: AbortSignal[] = []
    const capturedInits: RequestInit[] = []

    let callIndex = 0
    const fetchImpl = vi.fn((_url: string | URL | Request, init?: RequestInit) => {
      callIndex += 1
      capturedInits.push(init ?? {})
      if (init?.signal) capturedSignals.push(init.signal)
      if (callIndex === 1) {
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(init.signal?.reason))
        })
      }
      return Promise.resolve({
        ok: true,
        json: async () => ({
          schemaVersion: COMPETENCE_LINK_SCHEMA_VERSION,
          issuer: COMPETENCE_LINK_ISSUER,
          credentialRef: CREDENTIAL_REF,
          keyId: 'budds-ed25519-2026-q4-v1',
          status: 'verified',
          verified: true,
          reason: 'verified',
          reissuanceRequired: false,
          capabilityLabel: 'Applied Distributed Storage',
          milestoneTitle: 'Milestone 3',
          awardedAt: BASE_NOW_MS - 3_600_000,
          issuedAt: BASE_NOW_MS - 1_800_000,
          expiresAt: BASE_NOW_MS + 365 * 86_400_000,
          policyVersion: LEARN_M5_CAPSTONE_CONTRACT_VERSION,
          evidenceCommitmentDigest: COMMITMENT_SHA256,
          verifiedAt: BASE_NOW_MS,
        }),
      } as unknown as Response)
    })

    const live = useLearnM5CapstonesLive({
      learningVoidId: VOID_ID,
      allowed: true,
      checkingAccess: false,
      convexClient: fake.client,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    })

    const firstPromise = live.verifyPublicCredential(CREDENTIAL_REF)
    const secondPromise = live.verifyPublicCredential(CREDENTIAL_REF)

    const [firstResult, secondResult] = await Promise.all([firstPromise, secondPromise])
    expect(firstResult).toEqual({ ok: false, projection: null, reason: 'aborted' })
    expect(capturedSignals[0]?.aborted).toBe(true)
    expect((capturedSignals[0]?.reason as DOMException)?.name).toBe('AbortError')
    expect(secondResult.ok).toBe(true)
    expect(secondResult.projection?.verified).toBe(true)
    expect(capturedInits[1]).toMatchObject({ method: 'GET', cache: 'no-store', credentials: 'omit' })
  })

  it('serializes overlapping mutations and wipes liveState + publicVerifyResult + aborts in-flight verify on { enabled: false }, thrown access refusal, and sync disable/error', async () => {
    m5LiveFlags.appliedCapstones = true
    m5LiveFlags.bridgeLocalVerification = true
    m5LiveFlags.verifiableCompetenceLinks = true
    const fake = createFakeConvexClient()
    const verifySignals: AbortSignal[] = []
    let verifyCall = 0
    const fetchImpl = vi.fn((_url: string | URL | Request, init?: RequestInit) => {
      verifyCall += 1
      if (init?.signal) verifySignals.push(init.signal)
      if (verifyCall === 1) {
        return Promise.resolve({
          ok: true,
          json: async () => buildLiveWorkspaceDto().publicVerification,
        } as unknown as Response)
      }
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason))
      })
    })

    let resolveFirstMutation!: (value: unknown) => void
    fake.mutationSpy
      .mockImplementationOnce(() => new Promise(resolve => { resolveFirstMutation = resolve }))
      .mockResolvedValueOnce({ ok: false, enabled: false, reason: 'm5_applied_capstones_disabled' })
      .mockRejectedValueOnce(Object.assign(new Error('Learn V2 access denied'), { name: 'LearnAccessError' }))

    let liveApi!: ReturnType<typeof useLearnM5CapstonesLive>
    const Host = defineComponent({
      setup() {
        liveApi = useLearnM5CapstonesLive({
          learningVoidId: VOID_ID,
          allowed: true,
          checkingAccess: false,
          convexClient: fake.client,
          fetchImpl: fetchImpl as unknown as typeof fetch,
        })
        return () => h('div')
      },
    })

    const wrapper = mount(Host)
    fake.emit(buildLiveWorkspaceDto())
    await nextTick()

    // 1. Overlapping mutations serialize cleanly (second call rejected with mutation_in_progress while first is in flight)
    const firstMut = liveApi.openDefenseHandoff(ARTIFACT_ID, DEFENSE_OPP_ID)
    expect(liveApi.submittingMutation.value).toBe(true)
    const overlappingMut = await liveApi.revokeLink(CREDENTIAL_REF)
    expect(overlappingMut).toEqual({ ok: false, reason: 'mutation_in_progress' })
    expect(fake.mutationSpy).toHaveBeenCalledTimes(1)
    expect(liveApi.submittingMutation.value).toBe(true)
    resolveFirstMutation({ ok: true, enabled: true, lifecycleState: 'defense_pending' })
    expect(await firstMut).toEqual({ ok: true, enabled: true, lifecycleState: 'defense_pending' })
    expect(liveApi.submittingMutation.value).toBe(false)

    // 2. Hydrate publicVerifyResult + start an in-flight verify, then mutation returns { ok: false, enabled: false } -> wipes everything & aborts verify!
    const verifiedRes = await liveApi.verifyPublicCredential(CREDENTIAL_REF)
    expect(verifiedRes.ok).toBe(true)
    expect(liveApi.publicVerifyResult.value?.verified).toBe(true)
    const inflightVerify1 = liveApi.verifyPublicCredential(CREDENTIAL_REF)
    const disabledMutRes = await liveApi.revokeLink(CREDENTIAL_REF)
    expect(disabledMutRes).toEqual({ ok: false, enabled: false, reason: 'm5_applied_capstones_disabled' })
    expect(liveApi.liveState.value).toBeNull()
    expect(liveApi.publicVerifyResult.value).toBeNull()
    expect(await inflightVerify1).toEqual({ ok: false, projection: null, reason: 'aborted' })
    expect((verifySignals[1]?.reason as DOMException)?.name).toBe('AbortError')

    // 3. Re-hydrate state + start in-flight verify, then mutation throws LearnAccessError -> wipes everything & aborts verify!
    fake.emit(buildLiveWorkspaceDto())
    await nextTick()
    const inflightVerify2 = liveApi.verifyPublicCredential(CREDENTIAL_REF)
    const refusedMutRes = await liveApi.revokeLink(CREDENTIAL_REF)
    expect(refusedMutRes).toEqual({ ok: false, reason: 'access_refused' })
    expect(liveApi.liveState.value).toBeNull()
    expect(liveApi.publicVerifyResult.value).toBeNull()
    expect(await inflightVerify2).toEqual({ ok: false, projection: null, reason: 'aborted' })
    expect((verifySignals[2]?.reason as DOMException)?.name).toBe('AbortError')

    // 4. applyServerState({ enabled: false }) and recordSyncError also wipe publicVerifyResult & abort in-flight verify
    fake.emit(buildLiveWorkspaceDto())
    await nextTick()
    const inflightVerify3 = liveApi.verifyPublicCredential(CREDENTIAL_REF)
    fake.emit({ enabled: false })
    await nextTick()
    expect(liveApi.liveState.value).toBeNull()
    expect(liveApi.publicVerifyResult.value).toBeNull()
    expect(await inflightVerify3).toEqual({ ok: false, projection: null, reason: 'aborted' })

    fake.emit(buildLiveWorkspaceDto())
    await nextTick()
    const inflightVerify4 = liveApi.verifyPublicCredential(CREDENTIAL_REF)
    fake.emitError(new Error('Sync refusal'))
    await nextTick()
    expect(liveApi.liveState.value).toBeNull()
    expect(liveApi.publicVerifyResult.value).toBeNull()
    expect(await inflightVerify4).toEqual({ ok: false, projection: null, reason: 'aborted' })

    wrapper.unmount()
  })

  it('rejects #20 prohibited scoring fields on live workspace state, allows fresh owner reissuance after revocation, and handles allowlisted 429 verify cleanly (Fix #2, #9, #10a)', async () => {
    m5LiveFlags.appliedCapstones = true
    m5LiveFlags.bridgeLocalVerification = true
    m5LiveFlags.verifiableCompetenceLinks = true
    const fake = createFakeConvexClient()
    fake.mutationSpy.mockResolvedValue({ ok: true, enabled: true, credentialRef: 'cred_fresh_reissued_0123456789' })

    const fetchImpl = vi.fn().mockResolvedValue({
      ok: false,
      status: 429,
      json: async () => ({
        schemaVersion: COMPETENCE_LINK_SCHEMA_VERSION,
        issuer: COMPETENCE_LINK_ISSUER,
        credentialRef: null,
        status: 'unavailable',
        verified: false,
        reason: 'withdrawal_authority_unavailable',
        reissuanceRequired: false,
        verifiedAt: BASE_NOW_MS,
      }),
    } as unknown as Response)

    let liveApi!: ReturnType<typeof useLearnM5CapstonesLive>
    const Host = defineComponent({
      setup() {
        liveApi = useLearnM5CapstonesLive({
          learningVoidId: VOID_ID,
          allowed: true,
          checkingAccess: false,
          convexClient: fake.client,
          fetchImpl: fetchImpl as unknown as typeof fetch,
          initialStation: 'verify',
        })
        return () => h(CapstoneQuietVoidFolio, { ...liveApi.folioProps.value })
      },
    })

    const wrapper = mount(Host)

    // 1. Fix #2: Live payload with forbidden #20 scoring fields (scorePercent / allEssentialCriteriaMet / rubricCommitHash) is rejected fail-closed
    const base = buildLiveWorkspaceDto()
    fake.emit({
      ...base,
      sealedDefense: {
        ...base.sealedDefense,
        scorePercent: 92,
        allEssentialCriteriaMet: true,
        rubricCommitHash: RUBRIC_SHA256,
      },
    })
    await nextTick()
    expect(liveApi.liveState.value).toBeNull()
    expect(liveApi.liveStatus.value).toBe('error')
    expect(liveApi.liveError.value).toContain('Learn Standard #20')

    // 2. Fix #9: Owner-revoked live DTO (revocationState: 'revoked', previouslyRevokedOrWithdrawn: true) allows fresh reissuance
    fake.emit(buildLiveWorkspaceDto({ revoked: true }))
    await nextTick()
    expect(liveApi.liveStatus.value).toBe('ready')
    expect(liveApi.controller.lifecycle.value).toBe('revoked_withdrawn')
    expect(liveApi.controller.canReissueLink.value).toBe(true)
    expect(liveApi.controller.requestReissueLink()).toBe(true)
    await nextTick()
    expect(fake.mutationSpy).toHaveBeenCalledTimes(1)

    // 3. Fix #10a: HTTP 429 allowlist-aligned verification envelope is handled cleanly without unallowlisted `error` key
    const limited = await liveApi.verifyPublicCredential(CREDENTIAL_REF)
    expect(limited.ok).toBe(false)
    expect(limited.reason).toBe('rate_limited')
    expect(limited.projection).toMatchObject({ status: 'unavailable', verified: false, reason: 'withdrawal_authority_unavailable', credentialRef: null })
    expect(liveApi.publicVerifyError.value).toContain('Too many verification requests')

    wrapper.unmount()
  })
})
