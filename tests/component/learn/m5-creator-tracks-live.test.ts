import { defineComponent, h, nextTick, ref } from 'vue'
import { mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FunctionReference } from 'convex/server'
import { getFunctionName } from 'convex/server'
import {
  BUDDS_CREATOR_TRACK_SCHEMA_VERSION,
  CREATOR_TRACK_WITHDRAWN_SUPPRESSED_TITLE,
  CREATOR_TRACK_WITHDRAWN_SUPPRESSION_NOTICE,
  LEARN_M5_CREATOR_TRACK_POLICY_VERSION,
  computeCreatorTrackCanonicalDigest,
  deriveForkedTrackDraft,
  publishCreatorTrackDraft,
  type CreatorTrackDraft,
  type CreatorTrackManifest,
  type PublishedCreatorTrackRevision,
} from '~~/shared/learn-m5-creator-tracks'
import CreatorTrackMonograph from '~/components/learn-v2/creator-tracks/CreatorTrackMonograph.vue'
import { useLearnM5CreatorTracks } from '~/composables/useLearnM5CreatorTracks'
import {
  useLearnM5CreatorTracksLive,
  type CreatorTrackStudioLiveStateDto,
  type LiveCreatorTrackConvexClientLike,
} from '~/composables/useLearnM5CreatorTracksLive'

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

const m5CreatorFlags = vi.hoisted(() => ({
  openTrackSchema: false,
  trackForkAndPublish: false,
  paidCreatorCommerce: false,
}))

vi.mock('#shared/learn-m5-creator-tracks', async (importOriginal) => {
  const actual = await importOriginal<typeof import('~~/shared/learn-m5-creator-tracks')>()
  return {
    ...actual,
    get HAS_M5_CREATOR_TRACK_CAPABILITIES() {
      return m5CreatorFlags.openTrackSchema || m5CreatorFlags.trackForkAndPublish || m5CreatorFlags.paidCreatorCommerce
    },
    get LEARN_M5_CREATOR_TRACK_CAPABILITIES() {
      return Object.freeze({
        openTrackSchema: m5CreatorFlags.openTrackSchema,
        trackForkAndPublish: m5CreatorFlags.trackForkAndPublish,
        paidCreatorCommerce: m5CreatorFlags.paidCreatorCommerce,
      })
    },
    isLearnM5OpenTrackSchemaEnabled: () => m5CreatorFlags.openTrackSchema,
    isLearnM5TrackForkAndPublishEnabled: () => m5CreatorFlags.openTrackSchema && m5CreatorFlags.trackForkAndPublish,
    isLearnM5PaidCreatorCommerceEnabled: () => m5CreatorFlags.openTrackSchema && m5CreatorFlags.paidCreatorCommerce,
    hasAnyLearnM5CreatorTrackCapability: () =>
      m5CreatorFlags.openTrackSchema || m5CreatorFlags.trackForkAndPublish || m5CreatorFlags.paidCreatorCommerce,
  }
})

const BASE_NOW_MS = 1_765_800_000_000
const DIGEST_A = 'a'.repeat(64)
const DIGEST_B = 'b'.repeat(64)
const OER_URL = 'https://oer.example.org/linear-algebra/foundations'

function buildCleanManifest(trackId = 'creator_track_0001', slug = 'linear-algebra-foundations'): CreatorTrackManifest {
  return {
    schemaVersion: BUDDS_CREATOR_TRACK_SCHEMA_VERSION,
    trackId,
    slug,
    title: 'Linear Algebra Foundations',
    subtitle: 'Open-licensed vector spaces, linear maps, and eigen-decomposition.',
    summary: 'A verified open educational curriculum covering core linear algebra concepts with traceable CC-BY-4.0 sources.',
    discipline: 'data_and_math',
    language: 'en',
    creatorDisplayName: 'Ada Reviewer',
    creatorHandle: 'ada-reviewer',
    tags: ['linear-algebra', 'open-oer'],
    learningOutcomes: [
      'Construct bases and compute dimension for finite-dimensional vector spaces.',
      'Analyze linear transformations using matrix representations and eigenvalues.',
    ],
    cadence: { estimatedWeeks: 6, weeklyMinutes: 180, minimumDayMinutes: 15 },
    pricing: { model: 'free', currency: null, priceCents: 0 },
    milestones: [
      { key: 'ms-vectors', order: 0, title: 'Vector Spaces', description: 'Span, linear independence, basis, and dimension.' },
    ],
    objectives: [
      {
        key: 'obj-basis',
        milestoneKey: 'ms-vectors',
        order: 0,
        title: 'Determine basis and dimension',
        capability: 'Verify linear independence and construct bases from spanning sets.',
        estimatedMinutes: 45,
        depth: 'foundational',
        sourceAliases: ['src-oer-linalg'],
      },
    ],
    prerequisiteEdges: [],
    instructionalMaterials: [
      {
        materialId: 'mat-0001',
        objectiveKey: 'obj-basis',
        kind: 'reading_pointer',
        title: 'Basis and Dimension Guide',
        summary: 'Guided reading pointer over open-licensed linear algebra chapters.',
        mediaDescription: null,
        sourceAlias: 'src-oer-linalg',
        awardsMastery: false,
        disjointFromScoredAssessments: true,
      },
    ],
    sources: [
      {
        sourceAlias: 'src-oer-linalg',
        origin: 'oer_t0',
        title: 'Open Linear Algebra Notes',
        creator: 'Open Math Collective',
        publisher: 'Open Math Press',
        canonicalUrl: OER_URL,
        licenseId: 'CC-BY-4.0',
        licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
        licenseVersion: '4.0',
        attribution: 'Open Math Collective, CC-BY-4.0 via Open Math Press.',
        rightsStatus: 'permitted',
        rightsVerificationStatus: 'verified_t0',
        provenanceTier: 'T0',
        licenseEvidenceDigest: DIGEST_A,
        snapshotContentDigest: DIGEST_B,
        rightsDependent: true,
      },
    ],
    attributionChain: [
      {
        entryId: 'attr-creator-track-0001-r1',
        trackId,
        revisionNumber: 1,
        creatorDisplayName: 'Ada Reviewer',
        licenseId: 'CC-BY-4.0',
        licenseVersion: '4.0',
        attributionText: 'Authored by Ada Reviewer under CC-BY-4.0 using verified OER notes.',
        sourceCanonicalUrls: [OER_URL],
        inherited: false,
      },
    ],
  }
}

function buildPublishedRevision(trackId = 'creator_track_0001'): PublishedCreatorTrackRevision {
  const manifest = buildCleanManifest(trackId)
  const sourceDependencies = [
    {
      canonicalUrl: OER_URL,
      origin: 'oer_t0' as const,
      licenseId: 'CC-BY-4.0' as const,
      licenseVersion: '4.0',
      attribution: 'Open Math Collective, CC-BY-4.0 via Open Math Press.',
      inheritedFromTrackId: null,
    },
  ]
  const canonicalDigest = computeCreatorTrackCanonicalDigest({
    schemaVersion: BUDDS_CREATOR_TRACK_SCHEMA_VERSION,
    trackId,
    revisionNumber: 1,
    manifest,
    forkLineage: null,
    sourceDependencies,
  })
  return {
    schemaVersion: BUDDS_CREATOR_TRACK_SCHEMA_VERSION,
    revisionId: 'rev_pub_0001',
    trackId,
    revisionNumber: 1,
    status: 'published',
    publishedAtMs: BASE_NOW_MS - 60_000,
    canonicalDigest,
    manifest,
    forkLineage: null,
    sourceDependencies,
    suppressedReason: null,
  }
}

function buildDraft(): CreatorTrackDraft {
  return {
    status: 'draft',
    draftId: 'draft_0001',
    trackId: 'creator_track_0001',
    ownerWorkspaceRef: 'ws-ct-0001',
    privateAuthorNotes: null,
    basePublishedRevisionNumber: 1,
    forkLineage: null,
    manifest: buildCleanManifest('creator_track_0001'),
    updatedAtMs: BASE_NOW_MS - 30_000,
  }
}

function buildLiveDto(overrides: Partial<CreatorTrackStudioLiveStateDto> = {}): CreatorTrackStudioLiveStateDto {
  const rev = buildPublishedRevision()
  return {
    enabled: true,
    policyVersion: LEARN_M5_CREATOR_TRACK_POLICY_VERSION,
    schemaVersion: BUDDS_CREATOR_TRACK_SCHEMA_VERSION,
    capabilities: {
      openTrackSchema: true,
      trackForkAndPublish: true,
      paidCreatorCommerce: false,
    },
    creatorIdentity: {
      displayName: 'Ada Reviewer',
      handle: 'ada-reviewer',
      workspaceRef: 'ws-ct-0001',
    },
    withdrawalAuthority: { status: 'complete', withdrawnCanonicalUrls: [] },
    publishedRevisions: [rev],
    catalogProjections: [],
    suppressedSelectedTrack: null,
    activeDraft: buildDraft(),
    activeDraftRights: {
      t0Eligible: true,
      admittedT0SourceAliases: ['src-oer-linalg'],
      heldOutSourceAliases: [],
      reasons: [],
    },
    activeDraftWithdrawal: {
      withdrawn: false,
      totalCount: 0,
      inheritedTriggered: false,
      suppressionNotice: null,
    },
    enrolledTrackIds: [],
    enrollments: [],
    purchaseEntitlements: {},
    billingServiceAvailable: false,
    evaluatedAtMs: BASE_NOW_MS,
    ...overrides,
  }
}

interface FakeConvexHarness {
  readonly client: LiveCreatorTrackConvexClientLike
  readonly subscriptions: Array<{
    readonly fnName: string
    readonly args: Record<string, unknown>
    readonly emit: (payload: unknown) => void
    readonly fail: (error: unknown) => void
    readonly stopSpy: ReturnType<typeof vi.fn>
  }>
  readonly mutationCalls: Array<{ readonly fnName: string, readonly args: Record<string, unknown> }>
  readonly queryCalls: Array<{ readonly fnName: string, readonly args: Record<string, unknown> }>
  readonly setMutationHandler: (fn: (fnName: string, args: Record<string, unknown>) => Promise<unknown>) => void
  readonly setQueryHandler: (fn: (fnName: string, args: Record<string, unknown>) => Promise<unknown>) => void
}

function createFakeConvexHarness(): FakeConvexHarness {
  const subscriptions: FakeConvexHarness['subscriptions'] = []
  const mutationCalls: FakeConvexHarness['mutationCalls'] = []
  const queryCalls: FakeConvexHarness['queryCalls'] = []
  let mutationHandler: (fnName: string, args: Record<string, unknown>) => Promise<unknown> = async () => ({ ok: true, enabled: true })
  let queryHandler: (fnName: string, args: Record<string, unknown>) => Promise<unknown> = async () => ({ enabled: true })

  const client: LiveCreatorTrackConvexClientLike = {
    onUpdate(queryRef: FunctionReference<'query'>, args, onNext, onError) {
      const stopSpy = vi.fn()
      subscriptions.push({
        fnName: getFunctionName(queryRef),
        args,
        emit: payload => onNext(payload as never),
        fail: err => onError?.(err),
        stopSpy,
      })
      return stopSpy
    },
    async mutation(mutationRef: FunctionReference<'mutation'>, args) {
      const fnName = getFunctionName(mutationRef)
      mutationCalls.push({ fnName, args })
      return (await mutationHandler(fnName, args)) as never
    },
    async query(queryRef: FunctionReference<'query'>, args) {
      const fnName = getFunctionName(queryRef)
      queryCalls.push({ fnName, args })
      return (await queryHandler(fnName, args)) as never
    },
  }

  return {
    client,
    subscriptions,
    mutationCalls,
    queryCalls,
    setMutationHandler: (fn) => { mutationHandler = fn },
    setQueryHandler: (fn) => { queryHandler = fn },
  }
}

beforeEach(() => {
  accessSpyState.calls = 0
  m5CreatorFlags.openTrackSchema = false
  m5CreatorFlags.trackForkAndPublish = false
  m5CreatorFlags.paidCreatorCommerce = false
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('useLearnM5CreatorTracksLive', () => {
  it('enforces exact zero-read off-mode parity when all M5 creator track flags are false', async () => {
    const harness = createFakeConvexHarness()
    const Host = defineComponent({
      setup() {
        const live = useLearnM5CreatorTracksLive({ convexClient: harness.client })
        return { live }
      },
      render() {
        return h(CreatorTrackMonograph, this.live.monographProps.value)
      },
    })
    const wrapper = mount(Host)
    expect(accessSpyState.calls).toBe(0)
    expect(harness.subscriptions).toHaveLength(0)
    expect(wrapper.find('[data-testid="creator-track-monograph"]').exists()).toBe(false)

    const enrollRes = await wrapper.vm.live.enrollTrack('creator_track_0001')
    const saveRes = await wrapper.vm.live.saveDraft({
      draftId: 'draft_0001',
      trackId: 'creator_track_0001',
      manifestJson: '{}',
    })
    const productRes = await wrapper.vm.live.configureProduct({
      productId: 'prod_0001',
      trackId: 'creator_track_0001',
      priceCents: 1900,
      status: 'active',
    })
    const catRes = await wrapper.vm.live.fetchPublishedCatalog()

    expect(enrollRes).toEqual({ ok: false, reason: 'm5_creator_tracks_disabled' })
    expect(saveRes).toEqual({ ok: false, reason: 'm5_creator_tracks_disabled' })
    expect(productRes).toEqual({ ok: false, reason: 'm5_creator_tracks_disabled' })
    expect(catRes).toEqual({ ok: false, reason: 'm5_creator_tracks_disabled' })
    expect(harness.mutationCalls).toHaveLength(0)
    expect(harness.queryCalls).toHaveLength(0)
    wrapper.unmount()
  })

  it('handles missing Convex client (SSR / unset NUXT_PUBLIC_CONVEX_URL) fail-closed without throwing', async () => {
    m5CreatorFlags.openTrackSchema = true
    m5CreatorFlags.trackForkAndPublish = true

    const Host = defineComponent({
      setup() {
        const live = useLearnM5CreatorTracksLive({
          allowed: true,
          checkingAccess: false,
          convexClient: null,
        })
        return { live }
      },
      render() {
        return h(CreatorTrackMonograph, this.live.monographProps.value)
      },
    })
    const wrapper = mount(Host)
    expect(wrapper.vm.live.canSubscribe.value).toBe(false)
    expect(await wrapper.vm.live.enrollTrack('creator_track_0001')).toEqual({ ok: false, reason: 'convex_client_unavailable' })
    expect(await wrapper.vm.live.fetchPublishedTrack('creator_track_0001')).toEqual({ ok: false, reason: 'convex_client_unavailable' })
    wrapper.unmount()
  })

  it('keeps gated CTAs disabled while checkingAccess or initial subscription is pending, then hydrates and wires live mutations', async () => {
    m5CreatorFlags.openTrackSchema = true
    m5CreatorFlags.trackForkAndPublish = true
    const harness = createFakeConvexHarness()
    const checkingAccess = ref(true)

    const Host = defineComponent({
      setup() {
        const live = useLearnM5CreatorTracksLive({
          allowed: true,
          checkingAccess,
          convexClient: harness.client,
        })
        return { live }
      },
      render() {
        return h(CreatorTrackMonograph, {
          ...this.live.monographProps.value,
          onEnroll: (payload) => {
            void this.live.enrollTrack(payload.trackId, payload.revisionNumber)
          },
          onFork: (payload) => {
            void this.live.forkTrack({
              parentTrackId: payload.parentTrackId,
              newDraftId: payload.draft.draftId,
              newTrackId: payload.draft.trackId,
              newSlug: payload.draft.manifest.slug,
              newTitle: payload.draft.manifest.title,
            })
          },
        })
      },
    })

    const wrapper = mount(Host)
    expect(harness.subscriptions).toHaveLength(0)
    expect(wrapper.vm.live.effectiveCheckingAccess.value).toBe(true)
    expect(await wrapper.vm.live.enrollTrack('creator_track_0001')).toEqual({ ok: false, reason: 'access_pending_or_denied' })

    // Resolve access -> subscription starts in pending state (still checkingAccess until first snapshot).
    checkingAccess.value = false
    await nextTick()
    expect(harness.subscriptions).toHaveLength(1)
    expect(harness.subscriptions[0]!.fnName).toBe('learnM5CreatorTracks:getCreatorTrackStudioState')
    expect(wrapper.vm.live.effectiveCheckingAccess.value).toBe(true)

    // Emit server snapshot -> Monograph becomes ready with free public enrollment independent of paid commerce.
    harness.subscriptions[0]!.emit(buildLiveDto())
    await nextTick()
    expect(wrapper.vm.live.effectiveCheckingAccess.value).toBe(false)
    expect(wrapper.find('[data-testid="creator-track-monograph"]').attributes('data-lifecycle')).toBe('ready')
    expect(wrapper.find('[data-testid="creator-track-dossier-title"]').text()).toContain('Linear Algebra Foundations')

    const enrollBtn = wrapper.find('[data-testid="creator-track-enroll-cta"]')
    expect(enrollBtn.attributes('disabled')).toBeUndefined()
    await enrollBtn.trigger('click')
    await nextTick()
    expect(harness.mutationCalls).toContainEqual({
      fnName: 'learnM5CreatorTracks:enrollInPublishedTrack',
      args: { trackId: 'creator_track_0001', revisionNumber: 1 },
    })

    // Paid commerce mutations stay gated while paidCreatorCommerce === false.
    const paidRes = await wrapper.vm.live.configureProduct({
      productId: 'prod_0001',
      trackId: 'creator_track_0001',
      priceCents: 1500,
      status: 'active',
    })
    expect(paidRes).toEqual({ ok: false, reason: 'm5_paid_creator_commerce_disabled' })

    // Pre-DB client validator rejects malformed IDs before calling Convex mutation.
    const badRes = await wrapper.vm.live.enrollTrack('INVALID SPACE!')
    expect(badRes).toEqual({ ok: false, reason: 'invalid_track_id' })

    wrapper.unmount()
    expect(harness.subscriptions[0]!.stopSpy).toHaveBeenCalledTimes(1)
  })

  it('wipes hydrated state immediately on null/disabled payload, definitive refusal, or client-side Standard #20 violation', async () => {
    m5CreatorFlags.openTrackSchema = true
    m5CreatorFlags.trackForkAndPublish = true
    const harness = createFakeConvexHarness()

    const Host = defineComponent({
      setup() {
        const live = useLearnM5CreatorTracksLive({
          allowed: true,
          checkingAccess: false,
          convexClient: harness.client,
        })
        return { live }
      },
      render() {
        return h(CreatorTrackMonograph, this.live.monographProps.value)
      },
    })

    const wrapper = mount(Host)
    harness.subscriptions[0]!.emit(buildLiveDto())
    await nextTick()
    expect(wrapper.vm.live.liveState.value).not.toBeNull()

    // 1. Server sends null (capability rolled back) -> immediate client wipe.
    harness.subscriptions[0]!.emit(null)
    await nextTick()
    expect(wrapper.vm.live.liveState.value).toBeNull()
    expect(wrapper.find('[data-testid="creator-track-monograph"]').exists()).toBe(false)

    // 2. Re-hydrate, then mutation throws LearnAccessError -> immediate client wipe.
    harness.subscriptions[0]!.emit(buildLiveDto())
    await nextTick()
    expect(wrapper.vm.live.liveState.value).not.toBeNull()
    harness.setMutationHandler(async () => {
      const err = new Error('LearnAccessError: Access denied for account')
      err.name = 'LearnAccessError'
      throw err
    })
    const refused = await wrapper.vm.live.publishDraft('draft_0001')
    expect(refused).toEqual({ ok: false, reason: 'access_refused' })
    expect(wrapper.vm.live.liveState.value).toBeNull()

    // 3. Defense-in-depth #20 violation in server payload -> immediate wipe + error status.
    const leakedDto = buildLiveDto({
      publishedRevisions: [
        {
          ...buildPublishedRevision(),
          answerKey: 'SECRET_RUBRIC_LEAK',
        } as unknown as PublishedCreatorTrackRevision,
      ],
    })
    harness.subscriptions[0]!.emit(leakedDto)
    await nextTick()
    expect(wrapper.vm.live.liveState.value).toBeNull()
    expect(wrapper.vm.live.liveStatus.value).toBe('error')
    expect(wrapper.vm.live.liveError.value).toContain('Standard #20')

    wrapper.unmount()
  })

  it('prevents concurrent duplicate mutations and discards stale async responses after access revocation', async () => {
    m5CreatorFlags.openTrackSchema = true
    m5CreatorFlags.trackForkAndPublish = true
    const harness = createFakeConvexHarness()
    const allowed = ref(true)

    let resolvePendingMutation: ((value: unknown) => void) | null = null
    harness.setMutationHandler(() => new Promise((resolve) => {
      resolvePendingMutation = resolve
    }))

    const Host = defineComponent({
      setup() {
        const live = useLearnM5CreatorTracksLive({
          allowed,
          checkingAccess: false,
          convexClient: harness.client,
        })
        return { live }
      },
      render() {
        return h('div')
      },
    })
    const wrapper = mount(Host)
    harness.subscriptions[0]!.emit(buildLiveDto())
    await nextTick()

    const firstPromise = wrapper.vm.live.publishDraft('draft_0001')
    expect(wrapper.vm.live.submittingMutation.value).toBe(true)

    // Second concurrent mutation is rejected immediately without hitting Convex.
    const secondResult = await wrapper.vm.live.publishDraft('draft_0001')
    expect(secondResult).toEqual({ ok: false, reason: 'mutation_in_progress' })
    expect(harness.mutationCalls).toHaveLength(1)

    // Revoke access mid-flight -> stale epoch discards late resolution.
    allowed.value = false
    await nextTick()
    resolvePendingMutation?.({ ok: true, enabled: true })
    const firstResult = await firstPromise
    expect(firstResult).toEqual({ ok: false, reason: 'stale_epoch_discarded' })
    expect(wrapper.vm.live.liveState.value).toBeNull()

    wrapper.unmount()
  })

  it('surfaces fail-closed serverSuppressedState and incomplete_overflow unavailable state with zero withdrawn detail leaks', async () => {
    m5CreatorFlags.openTrackSchema = true
    m5CreatorFlags.trackForkAndPublish = true
    const harness = createFakeConvexHarness()

    const Host = defineComponent({
      setup() {
        const live = useLearnM5CreatorTracksLive({
          allowed: true,
          checkingAccess: false,
          convexClient: harness.client,
        })
        return { live }
      },
      render() {
        return h(CreatorTrackMonograph, this.live.monographProps.value)
      },
    })
    const wrapper = mount(Host)

    harness.subscriptions[0]!.emit(buildLiveDto({
      publishedRevisions: [],
      activeDraft: null,
      suppressedSelectedTrack: {
        suppressed: true,
        trackId: 'creator_track_0001',
        withdrawnSourceCount: 2,
        inheritedWithdrawalTriggered: true,
        suppressionTitle: CREATOR_TRACK_WITHDRAWN_SUPPRESSED_TITLE,
        suppressionNotice: CREATOR_TRACK_WITHDRAWN_SUPPRESSION_NOTICE,
      },
    }))
    await nextTick()
    expect(wrapper.vm.live.serverSuppressedState.value).toEqual({
      suppressed: true,
      source: 'selected_track',
      withdrawnSourceCount: 2,
      inheritedWithdrawalTriggered: true,
      suppressionTitle: CREATOR_TRACK_WITHDRAWN_SUPPRESSED_TITLE,
      suppressionNotice: CREATOR_TRACK_WITHDRAWN_SUPPRESSION_NOTICE,
    })

    // Authority overflow -> Monograph renders fail-closed unavailable panel.
    harness.subscriptions[0]!.emit(buildLiveDto({
      withdrawalAuthority: { status: 'incomplete_overflow', reason: 'catalog_revisions_overflow' },
      publishedRevisions: [],
      activeDraft: null,
    }))
    await nextTick()
    expect(wrapper.find('[data-testid="creator-track-unavailable-panel"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="creator-track-unavailable-panel"]').attributes('data-reason')).toBe('withdrawal_authority_unavailable')

    wrapper.unmount()
  })

  it('wires paid creator commerce mutations cleanly when paidCreatorCommerce is enabled', async () => {
    m5CreatorFlags.openTrackSchema = true
    m5CreatorFlags.trackForkAndPublish = true
    m5CreatorFlags.paidCreatorCommerce = true
    const harness = createFakeConvexHarness()

    const Host = defineComponent({
      setup() {
        const live = useLearnM5CreatorTracksLive({
          allowed: true,
          checkingAccess: false,
          convexClient: harness.client,
        })
        return { live }
      },
      render() {
        return h('div')
      },
    })
    const wrapper = mount(Host)
    harness.subscriptions[0]!.emit(buildLiveDto({
      capabilities: { openTrackSchema: true, trackForkAndPublish: true, paidCreatorCommerce: true },
      billingServiceAvailable: true,
    }))
    await nextTick()

    await wrapper.vm.live.configureProduct({
      productId: 'prod_0001',
      trackId: 'creator_track_0001',
      priceCents: 2900,
      status: 'active',
    })
    await wrapper.vm.live.recordPurchaseEntitlement({
      productId: 'prod_0001',
      idempotencyKey: 'idem-0001',
    })
    await wrapper.vm.live.transitionEntitlement({
      entitlementId: 'entitlement_0001',
      nextStatus: 'refunded',
      idempotencyKey: 'idem-0002',
    })
    await wrapper.vm.live.fetchPublishedCatalog({ discipline: 'data_and_math', searchQuery: 'linear' })
    await wrapper.vm.live.fetchPublishedTrack('creator_track_0001', 1)

    expect(harness.mutationCalls.map(c => c.fnName)).toEqual([
      'learnM5CreatorTracks:configureCreatorTrackProduct',
      'learnM5CreatorTracks:recordCreatorTrackPurchaseEntitlement',
      'learnM5CreatorTracks:transitionCreatorTrackEntitlement',
    ])
    expect(harness.queryCalls.map(c => c.fnName)).toEqual([
      'learnM5CreatorTracks:listPublishedCreatorTracks',
      'learnM5CreatorTracks:getPublishedCreatorTrack',
    ])

    wrapper.unmount()
  })

  it('[P2 #9] preserves in-flight mutationEpoch across search/discipline/selection filter changes and forwards parentRevisionNumber in onFork', async () => {
    m5CreatorFlags.openTrackSchema = true
    m5CreatorFlags.trackForkAndPublish = true
    const harness = createFakeConvexHarness()
    const searchQuery = ref<string | null>(null)
    const discipline = ref<'all' | 'data_and_math' | 'computer_science'>('all')
    const selectedTrackId = ref<string | null>('creator_track_0001')
    const draftId = ref<string | null>('draft_0001')

    let resolvePendingMutation: ((value: unknown) => void) | null = null
    harness.setMutationHandler(() => new Promise((resolve) => {
      resolvePendingMutation = resolve
    }))

    const rev3Base = buildPublishedRevision('creator_track_0001')
    const rev3Manifest = rev3Base.manifest
    const rev3: PublishedCreatorTrackRevision = {
      ...rev3Base,
      revisionId: 'rev_pub_0003',
      revisionNumber: 3,
      canonicalDigest: computeCreatorTrackCanonicalDigest({
        schemaVersion: BUDDS_CREATOR_TRACK_SCHEMA_VERSION,
        trackId: rev3Base.trackId,
        revisionNumber: 3,
        manifest: rev3Manifest,
        forkLineage: null,
        sourceDependencies: rev3Base.sourceDependencies,
      }),
    }

    const Host = defineComponent({
      setup() {
        const live = useLearnM5CreatorTracksLive({
          allowed: true,
          checkingAccess: false,
          searchQuery,
          discipline,
          selectedTrackId,
          draftId,
          convexClient: harness.client,
        })
        return { live }
      },
      render() {
        return h('div')
      },
    })

    const wrapper = mount(Host)
    expect(harness.subscriptions).toHaveLength(1)
    harness.subscriptions[0]!.emit(buildLiveDto({ publishedRevisions: [rev3] }))
    await nextTick()

    // 1. Start an in-flight mutation, then change search, discipline, selectedTrackId, and draftId filters.
    const inFlight = wrapper.vm.live.publishDraft('draft_0001')
    expect(wrapper.vm.live.submittingMutation.value).toBe(true)

    searchQuery.value = 'vector'
    discipline.value = 'data_and_math'
    selectedTrackId.value = 'creator_track_0002'
    draftId.value = 'draft_0002'
    await nextTick()

    // New subscription opened for updated filters, while in-flight mutation stays active (NOT discarded)!
    expect(harness.subscriptions.length).toBeGreaterThan(1)
    expect(wrapper.vm.live.submittingMutation.value).toBe(true)

    resolvePendingMutation?.({ ok: true, enabled: true, revision: rev3 })
    const result = await inFlight
    expect(result).toEqual({ ok: true, enabled: true, revision: rev3 })
    expect(wrapper.vm.live.submittingMutation.value).toBe(false)

    // 2. Re-hydrate latest subscription with rev3 and invoke controller.forkSelectedTrack() -> forwards parentRevisionNumber: 3!
    harness.setMutationHandler(async () => ({ ok: true, enabled: true }))
    harness.subscriptions[harness.subscriptions.length - 1]!.emit(buildLiveDto({ publishedRevisions: [rev3] }))
    await nextTick()

    const forkedDraft = wrapper.vm.live.controller.forkSelectedTrack()
    expect(forkedDraft).not.toBeNull()
    expect(forkedDraft?.forkLineage?.parentRevisionNumber).toBe(3)
    await Promise.resolve()
    await nextTick()
    expect(wrapper.vm.live.submittingMutation.value).toBe(false)

    const forkCall = harness.mutationCalls.find(c => c.fnName === 'learnM5CreatorTracks:forkPublishedCreatorTrack')
    expect(forkCall).toBeDefined()
    expect(forkCall?.args).toMatchObject({
      parentTrackId: 'creator_track_0001',
      parentRevisionNumber: 3,
      newDraftId: forkedDraft?.draftId,
      newTrackId: forkedDraft?.trackId,
      newSlug: forkedDraft?.manifest.slug,
    })

    // 3. Server disablement (`null` payload) mid-flight DOES bump mutationEpoch and discards late resolution!
    let resolveDisabledMutation: ((value: unknown) => void) | null = null
    harness.setMutationHandler(() => new Promise((resolve) => {
      resolveDisabledMutation = resolve
    }))
    const pendingBeforeDisable = wrapper.vm.live.publishDraft('draft_0001')
    harness.subscriptions[harness.subscriptions.length - 1]!.emit(null)
    await nextTick()
    resolveDisabledMutation?.({ ok: true, enabled: true })
    expect(await pendingBeforeDisable).toEqual({ ok: false, reason: 'stale_epoch_discarded' })

    wrapper.unmount()
  })

  it('[Fix Cycle 1 / P1 #5] replaces optimistic publications/enrollments on authoritative server snapshot and immediately purges optimistic state on structured refusal', async () => {
    m5CreatorFlags.openTrackSchema = true
    m5CreatorFlags.trackForkAndPublish = true
    const harness = createFakeConvexHarness()

    const revA = buildPublishedRevision('creator_track_0001')
    const draftB: CreatorTrackDraft = {
      status: 'draft',
      draftId: 'draft_b_0002',
      trackId: 'creator_track_0002',
      ownerWorkspaceRef: 'ws-ct-0001',
      privateAuthorNotes: null,
      basePublishedRevisionNumber: null,
      forkLineage: null,
      manifest: buildCleanManifest('creator_track_0002', 'optimistic-track-b'),
      updatedAtMs: BASE_NOW_MS - 10_000,
    }

    const Host = defineComponent({
      setup() {
        const live = useLearnM5CreatorTracksLive({
          allowed: true,
          checkingAccess: false,
          convexClient: harness.client,
        })
        return { live }
      },
      render() {
        return h(CreatorTrackMonograph, this.live.monographProps.value)
      },
    })

    const wrapper = mount(Host)
    harness.subscriptions[0]!.emit(buildLiveDto({
      publishedRevisions: [revA],
      activeDraft: draftB,
      enrolledTrackIds: [],
    }))
    await nextTick()

    // 1. Optimistically publish Track B locally via controller (while server push hasn't arrived yet).
    wrapper.vm.live.controller.setMode('publish_review')
    await nextTick()
    const optimisticPublished = wrapper.vm.live.controller.publishWorkingDraft()
    expect(optimisticPublished?.trackId).toBe('creator_track_0002')
    expect(wrapper.vm.live.controller.projectedCatalog.value.map(t => t.trackId)).toContain('creator_track_0002')

    // Authoritative server snapshot arrives suppressing/omitting Track B -> Track B MUST be immediately evicted (never survives via local merge!).
    harness.subscriptions[0]!.emit(buildLiveDto({
      publishedRevisions: [revA],
      activeDraft: null,
      suppressedSelectedTrack: {
        suppressed: true,
        trackId: 'creator_track_0002',
        withdrawnSourceCount: 1,
        inheritedWithdrawalTriggered: true,
        suppressionTitle: CREATOR_TRACK_WITHDRAWN_SUPPRESSED_TITLE,
        suppressionNotice: CREATOR_TRACK_WITHDRAWN_SUPPRESSION_NOTICE,
      },
    }))
    await nextTick()
    expect(wrapper.vm.live.controller.projectedCatalog.value.map(t => t.trackId)).toEqual(['creator_track_0001'])
    expect(wrapper.vm.live.controller.projectedCatalog.value.map(t => t.trackId)).not.toContain('creator_track_0002')
    expect(wrapper.vm.live.controller.activeTrack.value?.trackId).toBe('creator_track_0001')

    // 2. Structured mutation refusal on enroll -> immediately purges optimistic enrollment and exposes refusal cleanly!
    harness.subscriptions[0]!.emit(buildLiveDto({
      publishedRevisions: [revA],
      activeDraft: draftB,
      enrolledTrackIds: [],
    }))
    await nextTick()
    wrapper.vm.live.controller.setMode('catalog')
    await nextTick()

    harness.setMutationHandler(async () => ({
      ok: false,
      enabled: true,
      reason: 'source_withdrawn_suppressed',
      detail: CREATOR_TRACK_WITHDRAWN_SUPPRESSION_NOTICE,
    }))
    wrapper.vm.live.controller.enrollSelectedTrack()
    await Promise.resolve()
    await nextTick()
    await nextTick()
    expect(wrapper.vm.live.lastMutationReason.value).toBe('source_withdrawn_suppressed')
    expect(wrapper.vm.live.lastMutationRefusal.value).toEqual({
      reason: 'source_withdrawn_suppressed',
      detail: CREATOR_TRACK_WITHDRAWN_SUPPRESSION_NOTICE,
    })
    expect(wrapper.vm.live.monographProps.value.enrolledTrackIds).toEqual([])
    expect(wrapper.vm.live.controller.isSelectedTrackEnrolled.value).toBe(false)
    expect(wrapper.vm.live.controller.projectedCatalog.value.map(t => t.trackId)).not.toContain('creator_track_0001')
    expect(wrapper.vm.live.controller.actionError.value).toBe(CREATOR_TRACK_WITHDRAWN_SUPPRESSION_NOTICE)
    expect(wrapper.find('[data-testid="creator-track-action-error"]').text()).toContain(CREATOR_TRACK_WITHDRAWN_SUPPRESSION_NOTICE)

    // 3. Structured refusal on publish (e.g. standard20_isolation_suppressed / paid_commerce_confirmation_required) purges optimistic publication immediately!
    harness.subscriptions[0]!.emit(buildLiveDto({
      publishedRevisions: [revA],
      activeDraft: draftB,
      enrolledTrackIds: [],
    }))
    await nextTick()
    wrapper.vm.live.controller.setMode('publish_review')
    await nextTick()

    harness.setMutationHandler(async () => ({
      ok: false,
      enabled: true,
      reason: 'standard20_isolation_suppressed',
      detail: 'Publication blocked by Learn Standard #20 isolation.',
    }))
    wrapper.vm.live.controller.publishWorkingDraft()
    await Promise.resolve()
    await nextTick()
    expect(wrapper.vm.live.lastMutationReason.value).toBe('standard20_isolation_suppressed')
    expect(wrapper.vm.live.controller.projectedCatalog.value.map(t => t.trackId)).not.toContain('creator_track_0002')
    expect(wrapper.vm.live.controller.publishedSuccessRevision.value).toBeNull()
    expect(wrapper.vm.live.controller.actionError.value).toBe('Publication blocked by Learn Standard #20 isolation.')

    wrapper.unmount()
  })

  it('[Fix Cycle 1 / P2 #6] binds owner-only loadOwnerAssessmentPackage strictly isolated from public track state with zero reads when off', async () => {
    const harness = createFakeConvexHarness()
    const Host = defineComponent({
      setup() {
        const live = useLearnM5CreatorTracksLive({
          allowed: true,
          checkingAccess: false,
          convexClient: harness.client,
        })
        return { live }
      },
      render() {
        return h('div')
      },
    })

    // 1. Off-mode: zero reads when flags are false.
    const wrapperOff = mount(Host)
    const offRes = await wrapperOff.vm.live.loadOwnerAssessmentPackage('assess_0001')
    expect(offRes).toEqual({ ok: false, reason: 'm5_creator_tracks_disabled', data: null })
    expect(harness.queryCalls).toHaveLength(0)
    wrapperOff.unmount()

    // 2. Enabled: validates ID pre-DB, queries getOwnerTrackAssessmentPackage, isolates result from public state, and returns null for non-owners.
    m5CreatorFlags.openTrackSchema = true
    m5CreatorFlags.trackForkAndPublish = true
    const wrapperOn = mount(Host)
    harness.subscriptions[0]!.emit(buildLiveDto())
    await nextTick()

    expect(await wrapperOn.vm.live.loadOwnerAssessmentPackage('INVALID ID!')).toEqual({
      ok: false,
      reason: 'invalid_assessment_package_id',
      data: null,
    })
    expect(harness.queryCalls).toHaveLength(0)

    // Non-owner receives null cleanly.
    harness.setQueryHandler(async () => null)
    const nonOwnerRes = await wrapperOn.vm.live.loadOwnerAssessmentPackage('assess_other_owner')
    expect(nonOwnerRes).toEqual({ ok: true, data: null })
    expect(harness.queryCalls[0]).toEqual({
      fnName: 'learnM5CreatorTracks:getOwnerTrackAssessmentPackage',
      args: { assessmentPackageId: 'assess_other_owner' },
    })

    // Owner receives private #20 package while public liveState / monographProps / controller stay 100% isolated!
    const secretPayload = {
      enabled: true as const,
      policyVersion: LEARN_M5_CREATOR_TRACK_POLICY_VERSION,
      assessmentPackageId: 'assess_0001',
      trackId: 'creator_track_0001',
      revisionNumber: 1,
      status: 'authorized' as const,
      heldOutItemCount: 1,
      items: [{
        itemId: 'item_0001',
        prompt: 'Owner private exam prompt',
        expectedAnswer: 'OWNER_ONLY_HELD_OUT_SECRET',
        rubricCriteria: ['Strict owner grading criterion'],
      }],
      rubricCommitHash: DIGEST_A,
      authorizedAtMs: BASE_NOW_MS,
      updatedAt: BASE_NOW_MS,
    }
    harness.setQueryHandler(async () => secretPayload)
    const ownerRes = await wrapperOn.vm.live.loadOwnerAssessmentPackage('assess_0001')
    expect(ownerRes).toEqual({ ok: true, data: secretPayload })

    const serializedPublic = JSON.stringify({
      liveState: wrapperOn.vm.live.liveState.value,
      monographProps: wrapperOn.vm.live.monographProps.value,
      catalog: wrapperOn.vm.live.controller.projectedCatalog.value,
    })
    expect(serializedPublic).not.toContain('OWNER_ONLY_HELD_OUT_SECRET')
    expect(serializedPublic).not.toContain('assess_0001')

    // [Stage 0 Cycle 1] forkTrack source_withdrawn_suppressed refusal immediately suppresses parentTrackId from catalog props.
    harness.setMutationHandler(async () => ({
      ok: false,
      enabled: true,
      reason: 'source_withdrawn_suppressed',
      detail: CREATOR_TRACK_WITHDRAWN_SUPPRESSION_NOTICE,
    }))
    const forkRefusal = await wrapperOn.vm.live.forkTrack({
      parentTrackId: 'creator_track_0001',
      newDraftId: 'draft_fork_0002',
      newTrackId: 'creator_track_0002',
      newSlug: 'creator-track-fork-2',
    })
    expect(forkRefusal).toMatchObject({ ok: false, reason: 'source_withdrawn_suppressed' })
    await nextTick()
    expect(wrapperOn.vm.live.monographProps.value.liveSync?.suppressedTrackIds).toContain('creator_track_0001')
    expect(wrapperOn.vm.live.controller.projectedCatalog.value.some(t => t.trackId === 'creator_track_0001')).toBe(false)

    wrapperOn.unmount()
  })

  it('[Fix Cycle 2 / Finding #3] parent withdrawal refusal immediately suppresses cached published descendants (fork + grandchild) before any new live snapshot arrives', async () => {
    m5CreatorFlags.openTrackSchema = true
    m5CreatorFlags.trackForkAndPublish = true
    const harness = createFakeConvexHarness()

    const parentRev = buildPublishedRevision('creator_track_parent_1')
    const forkDraft = deriveForkedTrackDraft(parentRev, {
      newDraftId: 'draft_fork_1',
      newTrackId: 'creator_track_fork_1',
      newSlug: 'linear-algebra-fork-1',
      ownerWorkspaceRef: 'ws-ct-0001',
      newCreatorDisplayName: 'Ada Reviewer',
      newCreatorHandle: 'ada-reviewer',
      updatedAtMs: BASE_NOW_MS,
      withdrawalAuthority: { status: 'complete', withdrawnCanonicalUrls: [] },
    })
    const forkRev = publishCreatorTrackDraft(forkDraft, {
      revisionId: 'rev-creator_track_fork_1-1',
      revisionNumber: 1,
      publishedAtMs: BASE_NOW_MS,
      parentPublishedRevision: parentRev,
      withdrawalAuthority: { status: 'complete', withdrawnCanonicalUrls: [] },
    })
    const childDraft = deriveForkedTrackDraft(forkRev, {
      newDraftId: 'draft_fork_child',
      newTrackId: 'creator_track_draft_child',
      newSlug: 'linear-algebra-fork-child',
      ownerWorkspaceRef: 'ws-ct-0001',
      newCreatorDisplayName: 'Ada Reviewer',
      newCreatorHandle: 'ada-reviewer',
      updatedAtMs: BASE_NOW_MS,
      withdrawalAuthority: { status: 'complete', withdrawnCanonicalUrls: [] },
    })
    const unrelatedRev = buildPublishedRevision('creator_track_unrelated_1')

    const Host = defineComponent({
      setup() {
        const live = useLearnM5CreatorTracksLive({
          allowed: true,
          checkingAccess: false,
          convexClient: harness.client,
        })
        return { live }
      },
      render() {
        return h('div')
      },
    })
    const wrapper = mount(Host)

    // Hydrate cached snapshot containing parent + published descendant fork + descendant draft + unrelated clean track.
    harness.subscriptions[0]!.emit(buildLiveDto({
      publishedRevisions: [parentRev, forkRev, unrelatedRev],
      enrolledTrackIds: [parentRev.trackId, forkRev.trackId, unrelatedRev.trackId],
      activeDraft: childDraft,
    }))
    await nextTick()
    expect(wrapper.vm.live.controller.projectedCatalog.value.map(t => t.trackId)).toEqual([
      'creator_track_parent_1',
      'creator_track_fork_1',
      'creator_track_unrelated_1',
    ])

    // Server refuses mutation on parent with source_withdrawn_suppressed WITHOUT emitting a new snapshot yet!
    harness.setMutationHandler(async () => ({
      ok: false,
      enabled: true,
      reason: 'source_withdrawn_suppressed',
      detail: CREATOR_TRACK_WITHDRAWN_SUPPRESSION_NOTICE,
    }))
    const enrollRefusal = await wrapper.vm.live.enrollTrack('creator_track_parent_1')
    expect(enrollRefusal).toMatchObject({ ok: false, reason: 'source_withdrawn_suppressed' })
    await nextTick()

    // BOTH parent AND cached published descendant fork (plus descendant draft & enrollments) MUST be suppressed immediately,
    // while unrelated clean track remains visible!
    expect(wrapper.vm.live.monographProps.value.liveSync?.suppressedTrackIds).toEqual(
      expect.arrayContaining(['creator_track_parent_1', 'creator_track_fork_1']),
    )
    expect(wrapper.vm.live.monographProps.value.publishedRevisions.map(r => r.trackId)).toEqual(['creator_track_unrelated_1'])
    expect(wrapper.vm.live.monographProps.value.enrolledTrackIds).toEqual(['creator_track_unrelated_1'])
    expect(wrapper.vm.live.monographProps.value.draft).toBeNull()
    expect(wrapper.vm.live.controller.projectedCatalog.value.map(t => t.trackId)).toEqual(['creator_track_unrelated_1'])

    wrapper.unmount()

    // Direct standalone controller check (no live wrapper prefiltering): in catalog mode, when parent is in
    // liveSync.suppressedTrackIds, suppressed descendant drafts MUST clear workingDraft.value === null while
    // keeping unrelated clean catalog entries visible!
    const standalone = useLearnM5CreatorTracks({
      enabled: true,
      checkingAccess: false,
      capabilities: { openTrackSchema: true, trackForkAndPublish: true, paidCreatorCommerce: false },
      publishedRevisions: [parentRev, forkRev, unrelatedRev],
      draft: childDraft,
      withdrawalAuthority: { status: 'complete', withdrawnCanonicalUrls: [] },
      enrolledTrackIds: [parentRev.trackId, forkRev.trackId, unrelatedRev.trackId],
      creatorIdentity: { displayName: 'Ada Reviewer', handle: 'ada-reviewer', workspaceRef: 'ws-ct-0001' },
      initialMode: 'catalog',
      nowMs: BASE_NOW_MS,
      liveSync: {
        authoritative: true,
        generation: 1,
        suppressedTrackIds: ['creator_track_parent_1'],
      },
    })
    expect(standalone.projectedCatalog.value.map(t => t.trackId)).toEqual(['creator_track_unrelated_1'])
    expect(standalone.isSelectedTrackEnrolled.value).toBe(true)
    expect(standalone.workingDraft.value).toBeNull()
    expect(standalone.draftRights.value).toBeNull()
    expect(standalone.allowlistedPayloadJson.value).toBe('')
  })
})
